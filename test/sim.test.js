import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newGame, serialize, deserialize } from '../src/game.js';
import { stepMonth, refreshService } from '../src/sim.js';
import { buildNode, buildLink, applyUpgrade, upgradeOptions, resolveDialog, borrow } from '../src/actions.js';
import { octPath, pathLength, inBlock, parentFeeder } from '../src/network.js';
import { erlangB, monthOf } from '../src/util.js';
import { END_MONTH } from '../src/config.js';
import { playGame } from '../tools/bot.js';

const run = (s, months, each) => {
  for (let i = 0; i < months && !s.over; i++) {
    stepMonth(s);
    while (s.dialogs.length) resolveDialog(s, 0);
    each?.(s);
  }
};

test('runs are octilinear (45°/90° only)', () => {
  for (let i = 0; i < 200; i++) {
    const a = [Math.floor(Math.random() * 60), Math.floor(Math.random() * 40)];
    const b = [Math.floor(Math.random() * 60), Math.floor(Math.random() * 40)];
    for (const flip of [false, true]) {
      const p = octPath(a[0], a[1], b[0], b[1], flip);
      assert.deepEqual(p[0], a);
      assert.deepEqual(p[p.length - 1], b);
      for (let k = 1; k < p.length; k++) {
        const dx = Math.abs(p[k][0] - p[k - 1][0]), dy = Math.abs(p[k][1] - p[k - 1][1]);
        assert.ok(dx === 0 || dy === 0 || dx === dy, `segment ${dx},${dy} is not octilinear`);
      }
      const dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1]);
      assert.ok(Math.abs(pathLength(p) - (Math.min(dx, dy) * Math.SQRT2 + Math.abs(dx - dy))) < 0.11);
    }
  }
});

test('service areas are rectangular blocks, not radii', () => {
  const co = { type: 'co', x: 10, y: 10 };
  assert.ok(inBlock(co, 14, 14)); // corner of the 9×9 block
  assert.ok(!inBlock(co, 15, 10));
  const cab = { type: 'cab', x: 10, y: 10 };
  assert.ok(inBlock(cab, 12, 8));
  assert.ok(!inBlock(cab, 13, 10));
});

test('Erlang-B behaves', () => {
  assert.equal(erlangB(0, 10), 0);
  assert.ok(Math.abs(erlangB(10, 10) - 0.2146) < 0.001);
  assert.ok(erlangB(300, 240) > 0.15);
});

test('new games are deterministic per seed', () => {
  const a = newGame(42), b = newGame(42);
  run(a, 60); run(b, 60);
  assert.equal(serialize(a), serialize(b));
});

test('save/load mid-game continues identically', () => {
  const a = newGame(7);
  run(a, 100);
  const b = deserialize(serialize(a));
  run(a, 50); run(b, 50);
  assert.equal(serialize(a), serialize(b));
});

test('a passive cabinet beyond reach is noisy; load coils clear voice but block DSL forever', () => {
  const s = newGame(3);
  s.cash = 50e6;
  const co = s.nodes.find((n) => n.type === 'co');
  const r = buildNode(s, 'cab', co.x + 9, co.y + 1);
  assert.ok(r.ok, r.reason);
  const cab = r.node;
  const feeder = parentFeeder(s, cab);
  assert.ok(feeder.len > 7);
  s.month = monthOf(1999, 6);
  applyUpgrade(s, co, 'dslam');
  refreshService(s);
  // put a building there and look at what it gets
  const tech = () => s.buildings.filter((b) => b.svc?.node === cab.id).map((b) => b.svc.tech);
  const desc = () => { refreshService(s); return [...new Set(tech())]; };
  // force a building into the cabinet block
  s.buildings.push({ id: 99999, x: cab.x + 1, y: cab.y, type: 'house', units: 20, full: 20, born: 0, cableAt: 99999, vShare: 1, bShare: 0, dShare: 0, une: 0, sat: 80, complaints: 0, heldSince: -1 });
  s.bAt[cab.y * s.map.w + cab.x + 1] = 99999;
  assert.deepEqual(desc(), ['noisy']);
  assert.ok(applyUpgrade(s, feeder, 'coils').ok);
  assert.deepEqual(desc(), ['copper'], 'coiled loop is clear voice but no DSL');
  // more CO power does not undo coils
  applyUpgrade(s, co, 'power'); applyUpgrade(s, co, 'power');
  assert.deepEqual(desc(), ['copper']);
  assert.ok(!upgradeOptions(s, feeder).some((o) => o.key === 'coils'), 'coils cannot be reinstalled/removed');
  // only fiber clears them
  assert.ok(applyUpgrade(s, feeder, 'fiber').ok);
  assert.equal(feeder.coils, false);
  assert.ok(applyUpgrade(s, cab, 'adsl').ok);
  assert.deepEqual(desc(), ['dsl']);
});

test('an idle player loses the franchise', () => {
  const s = newGame(11);
  run(s, END_MONTH);
  assert.ok(s.over);
  assert.notEqual(s.result.why, 'survived');
  assert.ok(s.month < monthOf(2005));
});

test('runs and feeders follow the topology rules', () => {
  const s = newGame(5);
  s.cash = 10e6;
  const co = s.nodes.find((n) => n.type === 'co');
  const hub = s.nodes.find((n) => n.type === 'hub');
  const place = (type, x, y) => {
    for (let r = 0; r < 6; r++)
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          const q = buildNode(s, type, x + dx, y + dy);
          if (q.ok) return q.node;
        }
    throw new Error('no spot for ' + type);
  };
  const cab = place('cab', co.x - 5, co.y);
  assert.ok(!buildLink(s, cab.id, hub.id).ok, 'cabinets cannot connect to the toll point');
  assert.ok(!buildLink(s, cab.id, co.id).ok, 'already connected');
  const co2 = place('co', co.x, co.y + 8);
  assert.ok(!buildLink(s, cab.id, co2.id).ok, 'one feeder per cabinet');
  assert.ok(buildLink(s, co2.id, hub.id).ok, 'ring back to the toll point');
});

test('the bot survives 1984–2025 on several seeds with sane numbers', () => {
  for (const seed of [1984, 2, 99]) {
    const s = newGame(seed);
    const res = playGame(s, {
      onMonth(st) {
        assert.ok(Number.isFinite(st.cash), 'cash is finite');
        assert.ok(st.last.avail >= 0 && st.last.avail <= 1, 'availability in range');
      },
    });
    assert.equal(res.why, 'survived', `seed ${seed}: ${res.why}`);
    assert.ok(res.avail > 0.99, `seed ${seed}: availability ${res.avail}`);
    assert.ok(res.bits > 1e17, 'moved a meaningful amount of data');
  }
});

test('borrowing respects the credit limit and bondholder mode', () => {
  const s = newGame(9);
  assert.ok(borrow(s).ok);
  s.mode = 'bondholder';
  assert.ok(!borrow(s).ok);
});
