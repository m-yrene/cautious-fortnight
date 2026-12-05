// First-game tutorial: wire one home and watch the crew do it, then drag-wire a street, then choose
// manual wiring or the auto-wiring rule. A non-blocking coach card: the map stays fully playable.
// Progress lives in sim.state.flags.tutorial so it survives save/load:
//   undefined (old saves: never shown) · {step, target, job, ...} in progress · 'done' · 'skipped'.
import { h, icon, setText } from './dom.js';

const STEPS = ['intro', 'tool', 'click', 'watch', 'dialtone', 'drag', 'choice'];
const STAGES = [
  ['setup', 'Set up', 'The crew parks the truck at the nearest point of your network and sets up.'],
  ['cable', 'Street cable', 'Stringing street cable along the power poles, pole by pole, toward the house.'],
  ['drop', 'Drop to the house', 'Installing the drop: a wire from the pole to the house, and a jack inside.'],
];
const STAGE_TEXT = {
  trench: 'This street has underground power, so the crew trenches the cable in instead of using poles.',
  setup: STAGES[0][2], cable: STAGES[1][2], drop: STAGES[2][2],
};
const stageIdx = s => s === 'setup' ? 0 : s === 'cable' || s === 'trench' ? 1 : s === 'drop' ? 2 : 0;

export function createTutorial(ui) {
  const { sim, renderer } = ui;
  const R = (fn, ...a) => { try { return renderer && renderer[fn] ? renderer[fn](...a) : undefined; } catch (e) { return undefined; } };

  // ---------- coach card ----------
  const kicker = h('span.coach-step');
  const title = h('h2');
  const text = h('p.coach-text');
  const extra = h('div.coach-extra');
  const btns = h('div.btn-row.coach-btns');
  const el = h('aside.coach.panel', { role: 'complementary', 'aria-label': 'Tutorial', 'aria-live': 'polite' },
    h('div.panel-head', icon('wire'), title, kicker, h('button.icon-btn', { 'aria-label': 'Skip tutorial', tip: 'Skip the tutorial', onclick: () => skip() }, icon('close'))),
    h('div.coach-body', text, extra, btns));
  el.hidden = true;
  ui.layer.appendChild(el);
  // pulsing ring over the house to wire (positioned from the renderer's camera every frame)
  const ring = h('div.coach-ring', h('span'));
  ring.hidden = true;
  ui.layer.appendChild(ring);

  let T = null;            // current progress object (same object as flags.tutorial)
  let built = null;        // step whose card is rendered
  let follow = { x: NaN, z: NaN, stage: '' };
  let glowBtn = null;

  const flags = () => (sim.state.flags = sim.state.flags || {});
  const save = () => { flags().tutorial = T; };
  const target = () => (T && T.target != null && sim.bById ? sim.bById.get(T.target) : null);
  // a home the player can still wire (not one a crew, the auto-wiring rule or fiber already served)
  const open = b => !!b && !b.wired && !b.fiber;
  let tPick = 0;
  const btn = (label, fn, cls = '') => h('button.btn.btn-small' + cls, { onclick: fn }, label);
  const skipBtn = (label = 'Skip tutorial') => btn(label, () => skip(), '.btn-ghost');

  function go(step, patch) {
    if (!T) return;
    T.step = step;
    if (patch) Object.assign(T, patch);
    save();
    built = null;
  }
  function finish(value) {
    T = null; built = null;
    flags().tutorial = value;
    el.hidden = true; ring.hidden = true;
    setGlow(null);
    if (ui.onTutorialEnd) ui.onTutorialEnd(value);
  }
  function skip() { if (T) { finish('skipped'); ui.toast('Tutorial skipped. Replay it any time from How to Play.', 'info'); } }
  function setGlow(id) {
    if (glowBtn) glowBtn.classList.remove('coach-glow');
    glowBtn = null;
    if (!id || !ui.tools) return;
    for (const b of ui.tools.el.querySelectorAll('.tb-btn')) if (b._id === id) { glowBtn = b; b.classList.add('coach-glow'); }
  }
  // The first home should show the whole installation: a few tiles of street cable, then the drop.
  // Start from the sim's pick and, if its street already carries our cable, look for a nearby home
  // whose job (per sim.estimate) strings 3–8 tiles of cable.
  function pickTarget() {
    const t = sim.tutorialTarget();
    if (!t) return null;
    const e0 = sim.estimate('wire', { ids: [t.id] });
    if (e0.ok && e0.tiles && e0.tiles.length >= 3) return t.id;
    const co = sim.state.nodes.find(n => n.type === 'co');
    const ref = co || t;
    const d = b => Math.abs(b.x - ref.x) + Math.abs(b.y - ref.y);
    const cands = sim.state.buildings.filter(b => !b.wired && !b.fiber && !b.constructing && !b.biz).sort((a, b) => d(a) - d(b));
    let second = null;
    for (const b of cands) {
      const e = sim.estimate('wire', { ids: [b.id] });
      const n = e.ok && e.tiles ? e.tiles.length : 0;
      if (n >= 3 && n <= 8) return b.id;
      if (n >= 1 && n <= 16 && second == null) second = b.id;
    }
    return second != null ? second : t.id;
  }
  function pause() { if (!sim.state.time.paused) sim.state.time.paused = true; }
  function lookAt(x, y) { ui.focus(x, y, 1.6); }

  // ---------- step content ----------
  function render() {
    const step = T.step, n = STEPS.indexOf(step) + 1;
    setText(kicker, `${Math.max(1, n)} / ${STEPS.length}`);
    extra.replaceChildren(); extra.hidden = true;
    btns.replaceChildren();
    setGlow(null);
    const b = target();
    const who = b ? (b.biz ? 'this business' : 'this house') : 'a house';
    if (step === 'intro') {
      setText(title, 'Wiring a home');
      setText(text, `Every home needs a wire from your Central Office: street cable on the poles, then a drop to the house. ${open(b) ? 'The old town is already wired, but a few new homes at the edge of town are waiting for their first drop.' : 'Right now every home in town has one; new homes will need theirs as the town grows.'} You plan the job; a line crew installs it.`);
      btns.append(btn('Show me', () => go('tool'), '.btn-primary'), skipBtn());
      if (open(b)) lookAt(b.x, b.y);
    } else if (step === 'tool') {
      setText(title, 'Pick the Wire Homes tool');
      text.replaceChildren('Choose ', h('b', { text: 'Wire Homes' }), ' in the Cable group of the toolbar (or press ', h('kbd', { text: 'L' }), ').');
      btns.append(skipBtn());
      setGlow('wire');
    } else if (step === 'click' && !open(b)) {
      // nothing to practise on: every home is wired (a late replay, or the auto-wiring rule got there first)
      setText(title, 'No home is waiting');
      setText(text, 'Every home in town already has its drop, so there is nothing to wire right now. When new homes go up, pick Wire Homes and click one (or drag along its street): the cursor tip shows the price before you commit.');
      btns.append(btn('Next', () => go('choice'), '.btn-primary'), skipBtn());
    } else if (step === 'click') {
      setText(title, 'Click the house');
      text.replaceChildren(`Click ${who} under the ring. The cursor tip shows the price before you commit: street cable from the nearest point of your network, plus the drop.`);
      btns.append(btn(b ? 'Find the house' : 'Find a house', () => { const t = target() || sim.tutorialTarget(); if (t) lookAt(t.x, t.y); }), skipBtn());
      if (!ui.tools || !ui.tools.tool || ui.tools.tool.id !== 'wire') setGlow('wire');
    } else if (step === 'watch') {
      setText(title, 'The crew is on it');
      setText(text, 'Waiting for a free line crew…');
      const list = h('ol.coach-stages', STAGES.map(([k, label]) => h('li', { 'data-stage': k, class: k === 'cable' && T.noCable ? 'skip' : null, tip: k === 'cable' && T.noCable ? 'Your cable already runs along this street: only the drop is needed.' : null },
        h('span.cs-dot', icon('check')), h('span', { text: k === 'cable' && T.noCable ? 'Street cable (already there)' : label }))));
      const bar = h('div.coach-bar', h('span'));
      const pct = h('span.coach-pct.mono');
      extra.append(list, h('div.coach-prog', bar, pct));
      extra.hidden = false;
      // a real toggle: the camera follows the truck until switched off (and back on)
      const fb = btn('', () => { T.nofollow = !T.nofollow; follow = { x: NaN, z: NaN, stage: '' }; save(); label(); });
      const label = () => { setText(fb, T.nofollow ? 'Follow the crew' : 'Stop following'); fb.setAttribute('aria-pressed', T.nofollow ? 'false' : 'true'); };
      label();
      btns.append(fb, skipBtn());
    } else if (step === 'dialtone') {
      setText(title, 'Dial tone!');
      setText(text, `The drop is in and ${b && b.biz ? 'the business' : 'the family'} can make calls: one more line in service, one more monthly bill. Homes beside a street that already carries your cable only need a drop, so they are cheaper and faster.`);
      btns.append(btn('Next', () => go('drag'), '.btn-primary'), skipBtn());
      if (b) lookAt(b.x, b.y);
    } else if (step === 'drag') {
      setText(title, 'Wire a whole street');
      text.replaceChildren('With ', h('b', { text: 'Wire Homes' }), ' selected, press on a street and ', h('b', { text: 'drag along it' }), ': every unwired home beside the street gets a drop, in one job. Release to order it; Esc cancels.');
      btns.append(btn('Skip this step', () => go('choice')), skipBtn());
      // optional: the hand-routing tool (it also counts for this step: it is a wiring job too)
      extra.append(h('p.coach-tip', icon('route'), h('span', 'Tip: to pick the streets yourself, use ', h('b', { text: 'Route Cable' }), ' (', h('kbd', { text: 'K' }), '): click your cable, then click along the streets. It shows the cost and each home\'s loop length to the switch before you press ', h('kbd', { text: 'Enter' }), '.')));
      extra.hidden = false;
      const t = sim.tutorialTarget();
      if (t) lookAt(t.x, t.y);
      if (!ui.tools || !ui.tools.tool || ui.tools.tool.id !== 'wire') setGlow('wire');
    } else if (step === 'choice') {
      setText(title, 'Keep wiring, or automate?');
      setText(text, 'New homes keep going up all game. You can keep wiring them yourself at the base price, or let engineering order every wiring job automatically for 30% overhead. You can change this any time under Rules ("Crews wire new customers").');
      const pick = (value) => () => {
        const r = sim.act('rule', { key: 'autoConnect', value });
        ui.result(r);
        finish('done');
        ui.toast(value === 'auto' ? 'Crews will wire new customers automatically (+30%).' : 'You wire new homes yourself with Wire Homes (L).', 'ok', 5000);
      };
      btns.append(
        h('button.btn.coach-choice', { onclick: pick('off') }, h('b', { text: 'Keep wiring by hand' }), h('span', { text: 'Base price · you pick the jobs' })),
        h('button.btn.coach-choice', { onclick: pick('auto') }, h('b', { text: 'Automate' }), h('span', { text: 'Crews wire new customers · +30% overhead' })));
      btns.classList.add('coach-choices');
      return;
    }
    btns.classList.remove('coach-choices');
  }

  // ---------- events ----------
  // only the player's own actions count: a god-mode fast-forward's autopilot also acts through sim.act,
  // and so do the auto-wiring rule's jobs (args.auto / args.quiet: ordered by the sim, not the player)
  sim.on('acted', ({ name, args, r }) => {
    if (!T || ui.busy || (name !== 'wire' && name !== 'wireRoute') || !r || !r.ok) return;
    if (args && (args.auto || args.quiet)) return;
    if (T.step === 'intro' || T.step === 'tool' || T.step === 'click') {
      // accept any wiring job; follow the home we pointed at if it is in it
      const homes = (sim.state.projects.find(p => p.id === r.id) || {}).homes || (args.ids || []);
      const tgt = homes.includes(T.target) ? T.target : homes[0] != null ? homes[0] : T.target;
      const proj = sim.state.projects.find(p => p.id === r.id);
      go('watch', { job: r.id, target: tgt, noCable: !!(proj && proj.steps && !proj.steps.some(st => st[0] === 0)) });
      ui.setSpeed(1);
    } else if (T.step === 'drag') {
      go('choice');
      if (args.path && r.homes > 1) ui.toast(`Nice: ${r.homes} homes in one job. The crews will get to it.`, 'ok');
    }
  });
  sim.on('wired', ({ id }) => {
    if (T && !ui.busy && T.step === 'watch' && id === T.target) { go('dialtone'); }
  });
  sim.on('projectDone', p => {
    if (T && !ui.busy && T.step === 'watch' && p && p.id === T.job) go('dialtone');
  });

  // ---------- per frame ----------
  function frame() {
    if (!T) return;
    const blocked = ui.blocked();
    el.hidden = blocked;
    el.classList.toggle('shift', !!ui.panelId);
    const step = T.step;
    // the home we pointed at is gone or already wired: point at another one (looked for once a second)
    if ((step === 'intro' || step === 'tool' || step === 'click') && !open(target())) {
      const now = performance.now();
      if (now - tPick > 1000) { tPick = now; const t = sim.tutorialTarget(); const id = t ? t.id : null; if (id !== T.target && (id != null || T.target != null)) { T.target = id; save(); built = null; } }
    }
    const key = step + (step === 'click' && !open(target()) ? ':none' : '');
    if (built !== key) { built = key; render(); }
    // advance on tool choice
    const curTool = ui.tools && ui.tools.tool ? ui.tools.tool.id : null;
    if (step === 'tool' && curTool === 'wire') go('click');
    if ((step === 'click' || step === 'drag') && glowBtn && curTool === 'wire') setGlow(null);
    if ((step === 'click' || step === 'drag') && !glowBtn && curTool !== 'wire') setGlow('wire');
    // ring over the target house
    const b = (step === 'intro' || step === 'tool' || step === 'click') ? target() : null;
    if (b && !blocked && !b.wired) {
      const f = b.foot || 1, wx = b.x + f / 2, wz = b.y + f / 2;
      const p = R('worldToScreen', wx, (R('groundH', wx, wz) || 0) + 0.35, wz);
      if (p && Number.isFinite(p.x)) { ring.hidden = false; ring.style.transform = `translate(${p.x}px, ${p.y}px)`; } else ring.hidden = true;
    } else ring.hidden = true;
    if (step === 'watch') watch();
  }
  function watch() {
    let wv = null;
    try { wv = sim.workView(); } catch (e) { wv = null; }
    if (!wv) return;
    const crew = wv.crews.find(c => c.projectId === T.job);
    const exists = sim.state.projects.some(p => p.id === T.job);
    if (!exists) { const b = target(); if (!b || b.wired || b.fiber) go('dialtone'); return; }
    const list = extra.querySelector('.coach-stages'), bar = extra.querySelector('.coach-bar > span'), pct = extra.querySelector('.coach-pct');
    if (!crew) {
      const q = wv.queued.findIndex(p => p.projectId === T.job);
      setText(text, q > 0 ? `Waiting for a free line crew (${q} job${q > 1 ? 's' : ''} ahead). More crews: Company panel.` : 'Waiting for a free line crew…');
      return;
    }
    const si = stageIdx(crew.stage);
    setText(text, STAGE_TEXT[crew.stage] || `${crew.stageLabel}…`);
    if (list) [...list.children].forEach((li, i) => { li.classList.toggle('done', i < si); li.classList.toggle('on', i === si); });
    if (bar) bar.style.width = (crew.progress * 100).toFixed(1) + '%';
    if (pct) setText(pct, Math.round(crew.progress * 100) + '%');
    // follow the truck: re-centre when the stage changes or it has moved on
    if (!T.nofollow && (crew.stage !== follow.stage || !(Math.hypot(crew.x - follow.x, crew.z - follow.z) < 2.5))) {
      follow = { x: crew.x, z: crew.z, stage: crew.stage };
      ui.focus(crew.x - 0.5, crew.z - 0.5, 2.2);
    }
  }

  return {
    el,
    get active() { return !!T; },
    get step() { return T ? T.step : null; },
    // start from the top (new game, or Replay from the help panel)
    start() {
      T = { step: 'intro', target: pickTarget(), job: null };
      save(); built = null;
      pause();
      tPick = 0;
      ui.closePanel();
    },
    // after load: pick up an unfinished tutorial (string values = done / skipped / never)
    resume() {
      const f = sim.state.flags && sim.state.flags.tutorial;
      T = f && typeof f === 'object' && STEPS.includes(f.step) ? f : null;
      built = null; tPick = 0;
      if (!T) { el.hidden = true; ring.hidden = true; setGlow(null); }
    },
    hide() { T = null; built = null; el.hidden = true; ring.hidden = true; setGlow(null); },
    // end it for good (saved in flags.tutorial), without the skip toast: e.g. a god-mode jump
    end(value = 'skipped') { if (T) finish(value); },
    skip,
    frame,
  };
}
