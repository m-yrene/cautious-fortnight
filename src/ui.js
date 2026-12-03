// DOM side: HUD, tools, inspector, company panel, dialogs, tooltips and input.
import {
  BUILDING, SWITCHES, POWER, PON, MEDIA, HUB_UPLINK, TOWER_GEN, CO_COST, CAB_COST, EXT_COST, BLOCK, EXT_CAP,
  PALETTE, LOAN_STEP, HZ, END_MONTH, C,
} from './config.js';
import { money, pct, dateStr, mbps, nines, bytes, yearOf, curve } from './util.js';
import {
  nodeById, linkMbps, hubUplinkMbps, parentFeeder, feederChain, NODE_LABEL, octPath, pathLength, pathLinks,
} from './network.js';
import { buildingAt, idx } from './world.js';
import {
  quoteNode, buildNode, quoteLink, buildLink, upgradeOptions, applyUpgrade, borrow, repay, payBonds, setPrice, setAds,
  creditLimit, loanRate, resolveDialog, capexCap,
} from './actions.js';
import { REASON_TEXT } from './events.js';
import { utilColor, satColor } from './render.js';

const $ = (sel) => document.querySelector(sel);
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const TOOLS = [
  { id: 'select', ico: '⌖', name: 'Select', key: 'V' },
  { id: 'co', ico: '▣', name: 'Central Office', key: 'C', cost: CO_COST },
  { id: 'cab', ico: '▪', name: 'Cabinet', key: 'B', cost: CAB_COST },
  { id: 'ext', ico: '◦', name: 'Long Loop', key: 'L', cost: EXT_COST },
  { id: 'run', ico: '╱', name: 'Run cable', key: 'R' },
  { id: 'demolish', ico: '✕', name: 'Demolish', key: 'X' },
];
const OVERLAYS = [
  ['none', 'Map'], ['coverage', 'Service blocks'], ['hazard', 'Hazards'], ['load', 'Load'], ['sat', 'Satisfaction'], ['cable', 'Cable TV'],
];

export class UI {
  constructor(game, renderer) {
    this.game = game; // { s, speed, setSpeed(), newGame(), save(), load() }
    this.r = renderer;
    this.view = { tool: 'select', overlay: 'none', sel: null, hover: null, preview: null, runFrom: null, flip: false, media: 'copper', fxStart: {} };
    this.tab = 'inspect';
    this.seenNews = 0;
    this.confirmDemo = null;
    this.buildTools();
    this.buildOverlays();
    this.bindInput();
    for (const b of document.querySelectorAll('#tabs button')) b.onclick = () => this.setTab(b.dataset.tab);
    for (const b of document.querySelectorAll('#speed button')) b.onclick = () => this.game.setSpeed(Number(b.dataset.speed));
    $('#menu-btn').onclick = () => this.showMenu();
    $('#panel-btn').onclick = () => this.togglePanel();
  }
  get s() { return this.game.s; }

  // ------------------------------------------------------------------ tools
  buildTools() {
    const el = $('#tools');
    el.innerHTML = '';
    for (const t of TOOLS) {
      const b = document.createElement('button');
      b.className = 'tool';
      b.dataset.tool = t.id;
      b.title = `${t.name} (${t.key})`;
      b.innerHTML = `<span class="key">${t.key}</span><span class="ico">${t.ico}</span>${t.name}${t.cost ? `<span class="price">${money(t.cost)}</span>` : ''}`;
      b.onclick = () => this.setTool(t.id);
      el.appendChild(b);
      if (t.id === 'run') {
        const m = document.createElement('div');
        m.className = 'media-toggle';
        m.innerHTML = `<button data-m="copper" class="on" title="Lay copper">Copper</button><button data-m="fiber" title="Lay fiber">Fiber</button>`;
        for (const mb of m.querySelectorAll('button')) mb.onclick = () => { this.view.media = mb.dataset.m; this.refreshTools(); };
        el.appendChild(m);
      }
    }
    const sep = document.createElement('div');
    sep.className = 'tool-sep';
    el.appendChild(sep);
    const fit = document.createElement('button');
    fit.className = 'tool';
    fit.innerHTML = '<span class="ico">⤢</span>Fit map';
    fit.title = 'Fit the map (H)';
    fit.onclick = () => { this.r.manual = false; };
    el.appendChild(fit);
    this.refreshTools();
  }
  refreshTools() {
    const y = yearOf(this.s.month);
    for (const b of document.querySelectorAll('.tool[data-tool]')) b.classList.toggle('on', b.dataset.tool === this.view.tool);
    for (const b of document.querySelectorAll('.media-toggle button')) {
      b.classList.toggle('on', b.dataset.m === this.view.media);
      if (b.dataset.m === 'fiber') {
        b.disabled = y < MEDIA.fiber.year;
        b.title = y < MEDIA.fiber.year ? 'Fiber arrives in 1986' : `Fiber: ${money(curve(C.fiberTile, y))}/tile`;
      }
    }
    const fiberBtn = document.querySelector('.media-toggle button[data-m="fiber"]');
    if (fiberBtn?.disabled && this.view.media === 'fiber') this.view.media = 'copper';
  }
  setTool(id) {
    this.view.tool = id;
    this.view.runFrom = null;
    this.view.preview = null;
    this.confirmDemo = null;
    $('#tip').hidden = true;
    this.refreshTools();
    if (id !== 'select') this.hint(TOOL_HINTS[id]);
  }
  buildOverlays() {
    const el = $('#overlays');
    for (const [id, name] of OVERLAYS) {
      const b = document.createElement('button');
      b.textContent = name;
      b.dataset.ov = id;
      b.onclick = () => { this.view.overlay = id; this.refreshOverlays(); };
      el.appendChild(b);
    }
    this.refreshOverlays();
  }
  refreshOverlays() {
    for (const b of document.querySelectorAll('#overlays button')) b.classList.toggle('on', b.dataset.ov === this.view.overlay);
  }
  togglePanel(open = !$('#side').classList.contains('open')) {
    $('#side').style.top = $('#hud').offsetHeight + 'px';
    $('#side').classList.toggle('open', open);
    $('#panel-btn').classList.toggle('on', open);
  }
  setTab(t) {
    this.tab = t;
    for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('on', b.dataset.tab === t);
    this.renderPanel();
  }

  // ------------------------------------------------------------------ per-month refresh
  onMonth() {
    this.renderHUD();
    this.renderPanel();
    this.refreshTools();
    this.flushNews();
  }
  renderHUD() {
    const s = this.s, L = s.last;
    $('#h-date').innerHTML = `<b>${dateStr(Math.min(s.month, END_MONTH - 1))}</b>${s.mode === 'bondholder' ? '<span class="sub">BONDHOLDERS</span>' : ''}`;
    $('#h-date').className = 'stat' + (s.mode === 'bondholder' ? ' bad' : '');
    const net = L?.net ?? 0;
    $('#h-cash').innerHTML = `<b>${money(s.cash)}</b><span class="sub">${net >= 0 ? '+' : ''}${money(net)}/mo</span>`;
    $('#h-cash').className = 'stat' + (s.cash < 0 ? ' bad' : s.cash < 150000 ? ' warn' : '');
    const debt = s.loans.reduce((t, l) => t + l.principal, 0);
    $('#h-debt').innerHTML = `Debt <b>${money(debt)}</b>`;
    const avg = s.score.months ? s.score.availSum / s.score.months : 1;
    const month = L?.avail ?? 1;
    $('#h-avail').innerHTML = `Uptime <b>${pct(avg, 3)}</b><span class="sub">this mo ${pct(month, 2)}</span>`;
    $('#h-avail').className = 'stat' + (avg >= 0.9999 ? ' good' : avg >= 0.999 ? '' : avg >= 0.995 ? ' warn' : ' bad');
    const heat = s.reg.heat / Math.max(1, s.reg.threshold);
    $('#h-reg').innerHTML = `Regulator <span class="heatbar"><i style="width:${Math.min(100, heat * 100)}%;background:${heat > 0.8 ? '#d8453b' : heat > 0.5 ? '#e0a02c' : '#12a88c'}"></i></span>${s.reg.strikes ? `<span class="sub">${'✖'.repeat(s.reg.strikes)}</span>` : ''}`;
    $('#h-score').innerHTML = `Data moved <b>${bytes(s.score.bits / 8)}</b>`;
    for (const b of document.querySelectorAll('#speed button')) b.classList.toggle('on', Number(b.dataset.speed) === this.game.speed);
  }
  flushNews() {
    const s = this.s;
    for (; this.seenNews < s.news.length; this.seenNews++) {
      const n = s.news[this.seenNews];
      if (['bad', 'warn', 'era', 'good', 'opp'].includes(n.k)) this.toast(n.t, n.k === 'era' || n.k === 'opp' ? '' : n.k);
    }
    if (s.news.length > 400) { s.news.splice(0, s.news.length - 300); this.seenNews = s.news.length; }
    const last = s.news[s.news.length - 1];
    if (last) $('#ticker').innerHTML = `<span class="d">${dateStr(last.m)}</span><span class="${last.k}">${esc(last.t)}</span>`;
  }
  toast(t, k = '') {
    const el = document.createElement('div');
    el.className = 'toast ' + k;
    el.textContent = t;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), 3300);
    while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  }
  hint(t) { if (t) this.toast(t); }

  // ------------------------------------------------------------------ side panel
  renderPanel() {
    const el = $('#panel');
    const scroll = el.scrollTop;
    if (this.tab === 'inspect') el.innerHTML = this.inspectHTML();
    else if (this.tab === 'company') el.innerHTML = this.companyHTML();
    else if (this.tab === 'charts') { el.innerHTML = this.chartsHTML(); this.drawCharts(); }
    else el.innerHTML = this.newsHTML();
    el.scrollTop = scroll;
    this.bindPanel();
  }
  bindPanel() {
    for (const b of document.querySelectorAll('#panel [data-up]')) {
      b.onclick = () => {
        const ent = this.selected();
        if (!ent) return;
        if (b.dataset.up === 'demolish' && this.confirmDemo !== ent) { this.confirmDemo = ent; this.toast('Click again to confirm demolition', 'warn'); return; }
        const r = applyUpgrade(this.s, ent, b.dataset.up);
        if (!r.ok) this.toast(r.reason, 'bad');
        else if (b.dataset.up === 'demolish') this.view.sel = null;
        this.confirmDemo = null;
        this.afterAction();
      };
    }
    const on = (id, fn) => { const e = document.getElementById(id); if (e) e.onclick = fn; };
    on('borrow', () => { const r = borrow(this.s, LOAN_STEP); if (!r.ok) this.toast(r.reason, 'bad'); this.afterAction(); });
    on('repay', () => { const r = repay(this.s, LOAN_STEP); if (!r.ok) this.toast(r.reason, 'bad'); this.afterAction(); });
    on('paybonds', () => { payBonds(this.s, 250000); this.afterAction(); });
    for (const inp of document.querySelectorAll('#panel input[data-price]')) {
      inp.oninput = () => { setPrice(this.s, inp.dataset.price, Number(inp.value)); inp.previousElementSibling.querySelector('b').textContent = pct(Number(inp.value), 0); };
      inp.onchange = () => this.afterAction();
    }
    const ad = document.querySelector('#panel input[data-ads]');
    if (ad) {
      ad.oninput = () => { setAds(this.s, Number(ad.value)); ad.previousElementSibling.querySelector('b').textContent = money(this.s.adBudget) + '/mo'; };
      ad.onchange = () => this.afterAction();
    }
    for (const a of document.querySelectorAll('#panel [data-goto]')) {
      a.onclick = () => { const [k, id] = a.dataset.goto.split(':'); this.view.sel = { kind: k, id: Number(id) }; this.renderPanel(); };
    }
  }
  afterAction() {
    this.game.refresh?.();
    this.renderHUD();
    this.renderPanel();
  }
  selected() {
    const sel = this.view.sel, s = this.s;
    if (!sel) return null;
    if (sel.kind === 'node') return nodeById(s, sel.id);
    if (sel.kind === 'link') return s._.linkById.get(sel.id);
    if (sel.kind === 'building') return s._.bById.get(sel.id);
    return null;
  }

  inspectHTML() {
    const ent = this.selected();
    if (!ent) return this.overviewHTML();
    if (this.view.sel.kind === 'building') return this.buildingHTML(ent);
    if (this.view.sel.kind === 'link') return this.linkHTML(ent);
    return this.nodeHTML(ent);
  }

  overviewHTML() {
    const s = this.s, L = s.last;
    const reasons = Object.entries(L?.reasons || {}).filter(([, v]) => v > 0.5).sort((a, b) => b[1] - a[1]);
    const T = PALETTE.tech;
    const held = s.buildings.filter((b) => b.svc?.held > 0).length;
    return `
      <h2>${dateStr(Math.min(s.month, END_MONTH - 1))}</h2>
      <div class="sub">Click any office, cabinet, cable run or block of homes to inspect it.</div>
      <div class="kv">
        <span>Homes & businesses</span><span>${(L?.units ?? 0).toLocaleString()}</span>
        <span>Your phone lines</span><span>${Math.round(L?.lines ?? 0).toLocaleString()}</span>
        <span>Your dial-up subs</span><span>${Math.round(L?.ownDial ?? 0).toLocaleString()}</span>
        <span>Your broadband subs</span><span>${Math.round(L?.bb ?? 0).toLocaleString()}</span>
        <span>Held orders (no dial tone)</span><span>${Math.round(L?.held ?? 0)} ${held ? `<span class="chip bad">${held} blocks</span>` : ''}</span>
        <span>Busy-hour traffic</span><span>${mbps(L?.mbps ?? 0)}</span>
      </div>
      <h3>What customers are complaining about</h3>
      ${reasons.length ? reasons.map(([k, v]) => `<div class="chip bad">${esc(REASON_TEXT[k] || k)} · ${v.toFixed(1)}</div>`).join(' ') : '<p class="sub">Nothing much. Enjoy it.</p>'}
      <h3>Map legend</h3>
      <div class="legend">
        <span><i style="background:${T.copper}"></i>Copper</span><span><i style="background:${T.noisy}"></i>Noisy line</span>
        <span><i style="background:${T.dsl}"></i>DSL</span><span><i style="background:${T.fttn}"></i>FTTN</span>
        <span><i style="background:${T.fttp}"></i>Fiber (FTTP)</span><span><i style="background:#fff;border:2px solid ${T.held}"></i>Waiting for service</span>
        <span><i style="background:${T.none}"></i>No service</span><span><i style="background:${T.held};border-radius:50%"></i>Complaining</span>
      </div>
      <div class="legend">
        <span><i style="background:${MEDIA.copper.color}"></i>Copper run</span><span><i style="background:${MEDIA.t1.color}"></i>T1</span>
        <span><i style="background:${MEDIA.t3.color}"></i>T3</span><span><i style="background:${MEDIA.fiber.color}"></i>Fiber</span>
      </div>
      <h3>How it works</h3>
      <p>Every home in a <b>service block</b> (the rectangles) can get a line. <b>Central Offices</b> serve a 9×9 block; <b>Cabinets</b> 5×5 (clear if within your CO's power reach); <b>Long Loops</b> 3×3 but noisy.</p>
      <p>Each CO must reach the <b>Toll Point</b> through <b>trunk runs</b>. Watch switch load, trunk load, and the toll trunk. Busy signals and outages cost you uptime and make customers complain.</p>
      <p><kbd>C</kbd> CO · <kbd>B</kbd> Cabinet · <kbd>L</kbd> Long Loop · <kbd>R</kbd> Run cable (<kbd>F</kbd> flips the bend) · <kbd>X</kbd> Demolish · <kbd>Esc</kbd> cancel · <kbd>Space</kbd> pause · wheel zoom, right-drag pan, <kbd>H</kbd> fit.</p>`;
  }

  buildingHTML(b) {
    const s = this.s, svc = b.svc || {};
    const def = BUILDING[b.type];
    const n = svc.node ? nodeById(s, svc.node) : null;
    const reasons = Object.keys(b.reasons || {});
    const y = yearOf(s.month);
    const demand = curve(C.demandMbps, y, true);
    const cable = s.month >= b.cableAt;
    const hz = s.map.hazard[idx(b.x, b.y)];
    return `
      <h2>${def.name}</h2>
      <div class="sub">Tile ${b.x},${b.y} · ${b.units} ${b.type === 'biz' ? 'businesses' : 'households'}${b.units < b.full ? ` (building out to ${b.full})` : ''}
      ${hz & HZ.FIRE ? '<span class="chip warn">fire zone</span>' : ''}${hz & HZ.FLOOD ? '<span class="chip warn">flood plain</span>' : ''}${hz & HZ.FAULT ? '<span class="chip warn">on the fault</span>' : ''}</div>
      <h3>Satisfaction</h3>
      <div class="meter"><i style="width:${b.sat}%;background:${satColor(b.sat)}"></i></div>
      ${reasons.length ? reasons.map((k) => `<span class="chip bad">${esc(REASON_TEXT[k] || k)}</span>`).join('') : '<span class="chip good">Happy</span>'}
      <h3>Service</h3>
      <div class="kv">
        <span>Served by</span><span>${n ? `<a href="#" data-goto="node:${n.id}">${esc(n.name)}</a>` : '<b style="color:#d8453b">nobody</b>'}</span>
        <span>Technology</span><span>${TECH_NAME[svc.tech] || '—'}${svc.coiled ? ' (load-coiled)' : ''}</span>
        <span>Loop length</span><span>${svc.loop != null ? svc.loop.toFixed(1) + ' tiles' : '—'}</span>
        <span>Lines wanted / served</span><span>${svc.want ?? 0} / ${svc.served ?? 0}</span>
        ${svc.held ? `<span>Held orders</span><span style="color:#d8453b">${svc.held}${b.heldSince >= 0 ? ` for ${s.month - b.heldSince} mo` : ''}</span>` : ''}
        <span>Your voice share</span><span>${pct(b.vShare, 0)}${b.une > 0.01 ? ` (${pct(b.une, 0)} leased to CLECs)` : ''}</span>
        <span>Online households</span><span>${Math.round(b.online || 0)}${y >= 1999 ? ` · want ${mbps(demand)}` : ''}</span>
        <span>Your dial-up subs</span><span>${(b.ownDial || 0).toFixed(1)}</span>
        <span>Your broadband</span><span>${(b.bbSubs || 0).toFixed(1)} subs · ${svc.speed ? mbps(b.effSpeed || svc.speed) : 'not offered'}</span>
        <span>Your broadband share</span><span>${pct(b.bShare || 0, 0)}</span>
        <span>Cable company</span><span>${cable ? (y >= 1999 ? `here · ${mbps(curve(C.cableSpeed, y) * 0.6)} real` : 'TV only (for now)') : 'not here'}</span>
        <span>Copper age</span><span>${b.copperAge != null && svc.tech !== 'fttp' ? Math.round(b.copperAge) + ' yrs' : '—'}</span>
      </div>
      ${!n ? '<p class="sub">Universal service: everyone who wants a line must get one. Put this tile inside a service block (CO, cabinet or long loop) with spare capacity.</p>' : ''}`;
  }

  linkHTML(l) {
    const s = this.s;
    const a = nodeById(s, l.a), b = nodeById(s, l.b);
    const cap = linkMbps(l);
    const feeder = l.kind === 'feeder';
    const u = l._util || 0;
    return `
      <h2>${esc(KIND_NAME[l.kind])}</h2>
      <div class="sub"><a href="#" data-goto="node:${a.id}">${esc(a.name)}</a> ↔ <a href="#" data-goto="node:${b.id}">${esc(b.name)}</a></div>
      <div class="kv">
        <span>Media</span><span>${esc(MEDIA[l.media].name)}${l.coils ? ' · load coils' : ''}${l.buried ? ' · buried' : ' · aerial'}</span>
        <span>Length</span><span>${l.len.toFixed(1)} tiles (${Math.round(l.len * 1500).toLocaleString()} ft)</span>
        ${feeder && l.media === 'copper' ? `<span>Pairs</span><span>${l.pairs}</span>` : `<span>Capacity</span><span>${mbps(cap)}${!feeder ? ` (${Math.floor(cap / 0.064)} voice circuits)` : ''}</span>`}
        <span>${feeder && l.media === 'copper' ? 'Pairs in use' : 'Busy-hour load'}</span><span>${feeder && l.media === 'copper' ? Math.round(l._load || 0) : mbps(l._load || 0)}</span>
        ${l.cut > 0 ? `<span>Status</span><span style="color:#d8453b">CUT — ${Math.ceil(l.cut)} days to repair</span>` : ''}
      </div>
      <div class="meter"><i style="width:${Math.min(100, u * 100)}%;background:${utilColor(u)}"></i></div>
      ${u > 0.85 ? '<p class="chip bad">Running hot — calls are being blocked / data slowed.</p>' : ''}
      <h3>Upgrades</h3>${this.upgradesHTML(l)}`;
  }

  nodeHTML(n) {
    const s = this.s;
    let body = '';
    if (n.type === 'co') {
      const a = n._agg || {};
      const sw = SWITCHES[n.sw];
      const served = s.buildings.filter((b) => b.svc?.co === n.id);
      const noisy = served.filter((b) => b.svc.tech === 'noisy' && nodeById(s, b.svc.node)?.type === 'cab').length;
      const lines = served.reduce((t, b) => t + b.svc.served, 0);
      const path = s._.route ? pathLinks(s, s._.route, n.id) : n._path;
      body = `
        <div class="kv">
          <span>Switch</span><span>${esc(sw.name)}</span>
          <span>Line ports used</span><span>${Math.round(lines).toLocaleString()} / ${n.ports.toLocaleString()}</span>
        </div>
        <div class="meter"><i style="width:${Math.min(100, (lines / n.ports) * 100)}%;background:${utilColor(lines / n.ports)}"></i></div>
        <div class="kv">
          <span>Switch load (busy hour)</span><span>${pct(a.swUtil || 0, 0)} · blocking ${pct(a.swBlock || 0, 2)}</span>
        </div>
        <div class="meter"><i style="width:${Math.min(100, (a.swUtil || 0) * 100)}%;background:${utilColor(a.swUtil || 0)}"></i></div>
        <div class="kv">
          <span>To the toll point</span><span>${path ? `${path.length} hop${path.length > 1 ? 's' : ''} · ${mbps(a.trunk || 0)}` : '<b style="color:#d8453b">NOT CONNECTED</b>'}</span>
          <span>Trunk blocking</span><span>${pct(a.pathBlock || 0, 2)}</span>
          <span>Power plant</span><span>${esc(POWER[n.power].name)} (reach ${POWER[n.power].reach})</span>
          ${n.modems ? `<span>Dial-up modems</span><span>${n.modems} · ${pct(a.modemUtil || 0, 0)} busy · ${pct(a.modemBlock || 0, 1)} blocked</span>` : ''}
          <span>DSLAM</span><span>${n.dslam ? 'yes' : 'no'}</span>
          <span>OLT</span><span>${n.olt ? PON[n.olt].name : 'none'}</span>
          ${n.fttp ? `<span>Fiber area</span><span>${pct(n.fttp.progress, 0)} built${n.fttp.retired ? ' · copper retired' : ''}${n.fttp.ontBatt ? ' · ONT batteries' : ''}</span>` : ''}
          <span>Copper plant age</span><span>${Math.round(yearOf(s.month) - n.copperBuilt)} yrs</span>
          <span>Hardening</span><span>${[n.gen && 'generator', n.hardened && 'seismic', n.sealed && 'flood', n.eew && 'ShakeAlert'].filter(Boolean).join(', ') || 'none'}</span>
          ${n.down > 0 || n.pspsDays > 0 ? `<span>Status</span><span style="color:#d8453b">DOWN</span>` : ''}
        </div>
        ${!path ? '<p class="chip bad">No trunk to the toll point: no long distance, no internet. Draw a run (R) to another CO or the Toll Point.</p>' : ''}
        ${noisy ? `<p class="chip warn">${noisy} blocks have noisy lines. Boost the power plant, add load coils, or go fiber.</p>` : ''}`;
    } else if (n.type === 'cab' || n.type === 'ext') {
      const fc = feederChain(s, n);
      const f = parentFeeder(s, n);
      const used = s.buildings.reduce((t, b) => t + (b.svc?.node === n.id ? b.svc.served : 0), 0);
      const cap = n.type === 'ext' ? EXT_CAP : f ? (f.media === 'fiber' ? Infinity : f.pairs) : 0;
      const reach = fc.co ? POWER[fc.co.power].reach : 0;
      const loop = fc.loop + BLOCK[n.type];
      body = `
        <div class="kv">
          <span>Fed from</span><span>${fc.co ? `<a href="#" data-goto="node:${fc.co.id}">${esc(fc.co.name)}</a>` : '<b style="color:#d8453b">NOTHING</b>'}</span>
          <span>Feeder</span><span>${f ? `${esc(MEDIA[f.media].name)}, ${f.len.toFixed(1)} tiles${f.coils ? ', load-coiled' : ''}` : '—'}</span>
          <span>Lines</span><span>${Math.round(used)} / ${cap === Infinity ? '∞' : cap}</span>
          <span>Longest loop</span><span>${loop.toFixed(1)} tiles (power reach ${reach})</span>
          ${n.type === 'cab' ? `<span>Electronics</span><span>${n.dsl === 'vdsl' ? 'FTTN / VDSL' : n.dsl === 'adsl' ? 'Remote DSLAM' : f?.media === 'fiber' ? 'Remote terminal (powered)' : 'Passive (no power)'}</span>` : ''}
          ${n.fttp ? `<span>Fiber area</span><span>${pct(n.fttp.progress, 0)} built${n.fttp.retired ? ' · copper retired' : ''}${n.fttp.ontBatt ? ' · ONT batteries' : ''}</span>` : ''}
          <span>Hardening</span><span>${[n.battery && 'battery', n.hardened && 'hardened', n.sealed && 'flood-sealed'].filter(Boolean).join(', ') || 'none'}</span>
          ${n.down > 0 || n.pspsDays > 0 ? `<span>Status</span><span style="color:#d8453b">DOWN</span>` : ''}
        </div>
        ${cap !== Infinity ? `<div class="meter"><i style="width:${Math.min(100, (used / Math.max(1, cap)) * 100)}%;background:${utilColor(used / Math.max(1, cap))}"></i></div>` : ''}
        ${n.type === 'ext' ? '<p class="sub">Long loops are noisy: fine for voice, miserable for modems, and no DSL.</p>' : ''}
        ${n.type === 'cab' && loop > reach && f?.media === 'copper' && !f.coils ? '<p class="chip warn">Beyond power reach: lines are noisy. Boost CO power, add load coils (kills DSL forever), or run fiber.</p>' : ''}`;
    } else if (n.type === 'hub') {
      const cap = hubUplinkMbps(n);
      body = `
        <div class="kv">
          <span>Long-distance line</span><span>${esc(HUB_UPLINK[n.uplink].name)}</span>
          <span>Capacity</span><span>${mbps(cap)}</span>
          <span>Busy-hour load</span><span>${mbps(n._load || 0)}</span>
          <span>Meet-Me Room</span><span>${n.meetme ? 'yes' : 'no'}${n.ix ? ' + IX' : ''}${n.cdn ? ' + CDN' : ''}</span>
          <span>Transit sold</span><span>${mbps(s.last?.transit || 0)} · ${money(s.last?.rev?.transit || 0)}/mo</span>
        </div>
        <div class="meter"><i style="width:${Math.min(100, (n._util || 0) * 100)}%;background:${utilColor(n._util || 0)}"></i></div>
        <p class="sub">Every call and every bit that leaves town goes through here to the National Telco. Sell transit to ISPs once you have a Meet-Me Room.</p>`;
    } else if (n.type === 'tower') {
      const g = TOWER_GEN[n.gen];
      const l = s.links.find((x) => x.a === n.id || x.b === n.id);
      body = `
        <div class="kv">
          <span>Generation</span><span>${esc(g.name)}</span>
          <span>Backhaul needed</span><span>${mbps(g.need)}${g.fiberOnly ? ' (fiber only)' : ''}</span>
          <span>Your backhaul</span><span>${l ? `${esc(MEDIA[l.media].name)} · ${pct(n._ratio || 0, 0)} of need` : 'none'}</span>
          <span>Pays you</span><span>${n.lost ? 'nothing (they left)' : money(g.rev * (n._ratio || 0)) + '/mo'}</span>
        </div>
        <p class="sub">${n.lost ? 'This carrier built its own microwave after you failed to keep up. They may come back for the next generation.' : 'Run a link from a CO or the Toll Point to sell backhaul. Wireless also steals your voice — and later broadband — customers.'}</p>`;
    } else if (n.type === 'isp') {
      const linked = s.links.some((x) => x.a === n.id || x.b === n.id);
      body = `
        <div class="kv">
          <span>Status</span><span>${n.alive ? 'in business' : 'closed'}</span>
          <span>Dial-up subscribers</span><span>${Math.round(n.subs || 0)}</span>
          <span>Transit link</span><span>${linked ? 'connected' : 'none'}</span>
        </div>
        <p class="sub">Connect ISPs to your Toll Point (needs a Meet-Me Room) or a CO to sell them IP transit. They compete with your own dial-up service.</p>`;
    }
    return `
      <h2>${esc(n.name)}</h2>
      <div class="sub">${esc(NODE_LABEL[n.type])} · tile ${n.x},${n.y}${n.type !== 'tower' && n.type !== 'isp' ? ` · built ${n.built < 0 ? 'long ago' : dateStr(n.built)}` : ''}</div>
      ${body}
      ${['co', 'cab', 'ext', 'hub'].includes(n.type) ? `<h3>Upgrades</h3>${this.upgradesHTML(n)}` : ''}`;
  }

  upgradesHTML(ent) {
    const opts = upgradeOptions(this.s, ent);
    if (!opts.length) return '<p class="sub">Nothing to upgrade.</p>';
    return opts
      .map((o) => `<button class="up${o.locked ? ' locked' : ''}${o.danger ? ' danger' : ''}" data-up="${o.key}" ${o.ok ? '' : 'disabled'}>
        <div class="row"><span>${esc(o.label)}</span><span class="cost">${money(o.cost)}</span></div>
        <div class="desc">${esc(o.desc || '')}</div>${o.reason ? `<div class="why">${esc(o.reason)}</div>` : ''}</button>`)
      .join('');
  }

  companyHTML() {
    const s = this.s, L = s.last;
    const rev = L?.rev || {}, cost = L?.cost || {};
    const row = (k, v) => (Math.abs(v) >= 1 ? `<span>${k}</span><span>${money(v)}</span>` : '');
    const loans = s.loans.map((l) => `<span>${l.kind === 'bond' ? 'Bondholders' : 'Bank loan'} @ ${(l.rate * 100).toFixed(1)}%</span><span>${money(l.principal)}</span>`).join('');
    const d = s.reg.decree;
    const caf = s.cafAccepted;
    return `
      <h2>Your telco</h2>
      <div class="sub">${s.mode === 'bondholder' ? '<span class="chip bad">Bondholders in control</span> capex capped at ' + money(capexCap(s)) + '/mo, upgrades cost 25% more, no ads, no new loans.' : 'Independent and solvent. For now.'}</div>
      <h3>Last month</h3>
      <div class="kv">
        ${row('Local service', rev.local)}${row('Long distance', rev.ld)}${row('Wholesale loops (CLECs)', rev.wholesale)}
        ${row('Collocation', rev.colo)}${row('Your dial-up ISP', rev.dialup)}${row('Broadband', rev.broadband)}
        ${row('Cell backhaul', rev.towers)}${row('IP transit', rev.transit)}${row('Universal Service Fund', rev.usf)}
        <span><b>Revenue</b></span><span><b>${money(L?.revenue || 0)}</b></span>
        ${row('Outside plant upkeep', -cost.plant)}${row('Central offices', -cost.offices)}${row('Network & toll', -cost.network)}
        ${row('Staff', -cost.staff)}${row('Taxes & franchise fees', -cost.taxes)}${row('Cabinet power', -cost.power)}${row('Advertising', -cost.ads)}${row('Interest', -cost.interest)}
        <span><b>Net</b></span><span><b style="color:${(L?.net || 0) >= 0 ? '#12a88c' : '#d8453b'}">${money(L?.net || 0)}</b></span>
        ${row('Capex this month', -(L?.capex || 0))}
      </div>
      <h3>Debt</h3>
      <div class="kv">${loans || '<span>None</span><span></span>'}</div>
      <div class="btnrow">
        <button class="btn" id="borrow" ${s.mode === 'bondholder' || creditLimit(s) < LOAN_STEP ? 'disabled' : ''}>Borrow ${money(LOAN_STEP)} @ ${(loanRate(s) * 100).toFixed(1)}%</button>
        <button class="btn" id="repay" ${s.loans.some((l) => l.kind !== 'bond') ? '' : 'disabled'}>Repay ${money(LOAN_STEP)}</button>
        ${s.mode === 'bondholder' ? '<button class="btn" id="paybonds">Pay bondholders $250k</button>' : ''}
      </div>
      <div class="sub">Credit available: ${money(creditLimit(s))}</div>
      <h3>Pricing & marketing</h3>
      <div class="slider-row"><label>Phone service price <b>${pct(s.prices.voice, 0)}</b></label><input type="range" min="0.8" max="1.4" step="0.05" value="${s.prices.voice}" data-price="voice"></div>
      <div class="slider-row"><label>Internet price <b>${pct(s.prices.bb, 0)}</b></label><input type="range" min="0.8" max="1.4" step="0.05" value="${s.prices.bb}" data-price="bb"></div>
      <div class="slider-row"><label>Advertising <b>${money(s.adBudget)}/mo</b></label><input type="range" min="0" max="150000" step="5000" value="${s.adBudget}" data-ads ${s.mode === 'bondholder' ? 'disabled' : ''}></div>
      <p class="sub">Customers are fickle once they have a choice (1996+). Money talks: price cuts and ads win share; high prices breed complaints.</p>
      <h3>Regulator</h3>
      <div class="kv">
        <span>Complaint heat</span><span>${Math.round(s.reg.heat)} / ${Math.round(s.reg.threshold)}</span>
        <span>Strikes</span><span>${s.reg.strikes} of 3</span>
        <span>Fines paid</span><span>${money(s.reg.finesPaid)}</span>
        ${d ? `<span>Consent decree</span><span>${money(d.spent)} / ${money(d.amount)} by ${dateStr(d.due)}</span>` : ''}
        ${caf ? `<span>CAF II</span><span>${money(caf.monthly)}/mo until ${dateStr(caf.until)}</span>` : ''}
      </div>
      ${d ? `<div class="meter"><i style="width:${Math.min(100, (d.spent / d.amount) * 100)}%;background:#c9971c"></i></div><p class="sub">Any construction or upgrade inside the gold rectangle counts.</p>` : ''}
      <h3>Scorecard</h3>
      <div class="kv">
        <span>Lifetime uptime</span><span>${pct(s.score.months ? s.score.availSum / s.score.months : 1, 4)} (${nines(s.score.months ? s.score.availSum / s.score.months : 1).toFixed(2)} nines)</span>
        <span>Data moved</span><span>${bytes(s.score.bits / 8)}</span>
        <span>Months to go</span><span>${END_MONTH - s.month}</span>
      </div>`;
  }

  chartsHTML() {
    return `
      <h3>Cash</h3><canvas class="spark" data-series="cash"></canvas>
      <h3>Monthly uptime</h3><canvas class="spark" data-series="avail"></canvas>
      <h3>Phone lines vs broadband subs</h3><canvas class="spark" data-series="lines,bb"></canvas>
      <h3>Revenue vs net</h3><canvas class="spark" data-series="revenue,net"></canvas>
      <h3>Complaints / month</h3><canvas class="spark" data-series="complaints"></canvas>
      <h3>Busy-hour traffic (log)</h3><canvas class="spark" data-series="mbps" data-log="1"></canvas>`;
  }
  drawCharts() {
    const h = this.s.history;
    const colors = ['#24303f', '#12a88c'];
    for (const c of document.querySelectorAll('canvas.spark')) {
      const dpr = window.devicePixelRatio || 1;
      const W = c.clientWidth, H = c.clientHeight;
      c.width = W * dpr; c.height = H * dpr;
      const g = c.getContext('2d');
      g.scale(dpr, dpr);
      const keys = c.dataset.series.split(',');
      const log = !!c.dataset.log;
      const tr = (v) => (log ? Math.log10(Math.max(0.001, v)) : v);
      let lo = Infinity, hi = -Infinity;
      for (const k of keys) for (const v of h[k]) { lo = Math.min(lo, tr(v)); hi = Math.max(hi, tr(v)); }
      if (keys[0] === 'avail') { lo = Math.min(lo, 0.99); hi = 1; }
      if (!isFinite(lo)) continue;
      if (lo === hi) hi = lo + 1;
      const n = Math.max(2, h[keys[0]].length);
      if (lo < 0 && hi > 0) {
        const zy = H - 4 - ((0 - lo) / (hi - lo)) * (H - 8);
        g.strokeStyle = '#e2ddd1'; g.beginPath(); g.moveTo(0, zy); g.lineTo(W, zy); g.stroke();
      }
      keys.forEach((k, i) => {
        g.strokeStyle = colors[i];
        g.lineWidth = 1.5;
        g.beginPath();
        h[k].forEach((v, j) => {
          const x = (j / (n - 1)) * (W - 4) + 2;
          const y = H - 4 - ((tr(v) - lo) / (hi - lo)) * (H - 8);
          j ? g.lineTo(x, y) : g.moveTo(x, y);
        });
        g.stroke();
      });
      const last = h[keys[0]][h[keys[0]].length - 1];
      g.fillStyle = '#6b7280';
      g.font = '10px system-ui';
      g.fillText(keys[0] === 'avail' ? pct(last ?? 1, 2) : keys[0] === 'mbps' ? mbps(last ?? 0) : keys[0] === 'cash' || keys[0] === 'revenue' ? money(last ?? 0) : Math.round(last ?? 0).toLocaleString(), 4, 11);
    }
  }
  newsHTML() {
    return this.s.news.slice(-150).reverse().map((n) => `<div class="news-item ${n.k}"><span class="d">${dateStr(n.m)}</span>${esc(n.t)}</div>`).join('');
  }

  // ------------------------------------------------------------------ dialogs
  showDialog(d) {
    const m = $('#modal');
    m.hidden = false;
    m.innerHTML = `<div class="dialog"><div class="kicker">${dateStr(this.s.month)}</div><h2>${esc(d.title)}</h2><p>${esc(d.body)}</p>
      <div class="opts">${d.options.map((o, i) => `<button class="btn ${i === 0 ? 'primary' : ''}" data-i="${i}">${esc(o.label)}</button>`).join('')}</div></div>`;
    for (const b of m.querySelectorAll('[data-i]')) b.onclick = () => {
      resolveDialog(this.s, Number(b.dataset.i));
      m.hidden = true;
      this.afterAction();
      this.flushNews();
    };
  }
  modal(html, bind) {
    const m = $('#modal');
    m.hidden = false;
    m.innerHTML = `<div class="dialog">${html}</div>`;
    bind?.(m);
  }
  closeModal() { $('#modal').hidden = true; }
  modalOpen() { return !$('#modal').hidden; }

  showMenu() {
    this.game.setSpeed(0);
    this.modal(`<h2>Menu</h2>
      <div class="opts">
        <button class="btn primary" id="m-resume">Resume</button>
        <button class="btn" id="m-save">Save game</button>
        <button class="btn" id="m-load">Load saved game</button>
        <button class="btn" id="m-help">How to play</button>
        <button class="btn" id="m-new">New game</button>
      </div>`, (m) => {
      m.querySelector('#m-resume').onclick = () => this.closeModal();
      m.querySelector('#m-save').onclick = () => { this.toast(this.game.save() ? 'Saved' : 'Could not save', 'good'); this.closeModal(); };
      m.querySelector('#m-load').onclick = () => { if (!this.game.load()) this.toast('No saved game', 'bad'); this.closeModal(); };
      m.querySelector('#m-help').onclick = () => this.showHelp();
      m.querySelector('#m-new').onclick = () => { this.closeModal(); this.game.newGame(); };
    });
  }
  showTitle(hasSave) {
    this.modal(`<div class="title-screen">
      <div class="kicker">1984 — 2025</div>
      <h1>☎ Party Line: Traffic Engineer</h1>
      <div class="tag">You run a tiny independent phone company in a booming Southern California suburb. Keep the phones ringing — then keep the packets flowing — for forty-two years.</div>
      <ul>
        <li><b>Universal service:</b> everyone who wants a line must get one.</li>
        <li><b>Win:</b> survive to 2025. 99.9% uptime wins, 99.99% is a bonus, five nines is S+.</li>
        <li><b>Score:</b> how much data your network moves. Every call is at least 64 kbit/s.</li>
      </ul>
      <div class="opts">
        ${hasSave ? '<button class="btn primary" id="t-cont">Continue saved game</button>' : ''}
        <button class="btn ${hasSave ? '' : 'primary'}" id="t-new">New franchise</button>
        <button class="btn" id="t-help">How to play</button>
      </div></div>`, (m) => {
      m.querySelector('#t-cont')?.addEventListener('click', () => { this.game.load(); this.closeModal(); this.game.setSpeed(1); });
      m.querySelector('#t-new').onclick = () => { this.closeModal(); this.game.newGame(); this.game.setSpeed(1); };
      m.querySelector('#t-help').onclick = () => this.showHelp(() => this.showTitle(hasSave));
    });
  }
  showHelp(back) {
    this.modal(`<h2>How to play</h2>
      <p><b>Build.</b> Place a <b>Central Office</b> (<kbd>C</kbd>, serves a 9×9 block), <b>Cabinets</b> (<kbd>B</kbd>, 5×5) or cheap, noisy <b>Long Loops</b> (<kbd>L</kbd>, 3×3). New sites auto-connect to the nearest parent; draw your own runs with <kbd>R</kbd> (click two sites, <kbd>F</kbd> flips the bend). Runs are 45°/90° only.</p>
      <p><b>Connect.</b> Every CO needs trunk runs back to the <b>Toll Point</b>, which carries everything to the National Telco. Upgrade runs copper → T1 → T3 → fiber as traffic grows. Build rings: a second path survives a backhoe.</p>
      <p><b>Reach.</b> Passive cabinets are clear only within your CO’s power reach. Past it, lines are noisy — boost CO power, or install <b>load coils</b> (clear voice, but DSL is blocked on that run until you replace it with fiber).</p>
      <p><b>Eras.</b> Dial-up (1991+) floods your switches with hours-long calls: add ports, modems, trunks. 1996 brings unbundling. Cable modems arrive in 1999 — answer with DSL. 2001+: fiber-to-the-premises (BPON → GPON → XGS-PON) is expensive but wins; FTTN is cheaper up front. Cell sites want backhaul (and steal your customers).</p>
      <p><b>Disasters.</b> Faults, fire hills and the flood plain are on the <i>Hazards</i> overlay. Red-flag and storm warnings come a month early. Harden, seal, bury, and add batteries — fiber ONTs and powered cabinets die in blackouts.</p>
      <p><b>The regulator.</b> Complaints build heat. Past the threshold you get a docket: sign a consent decree (invest in the area) or pay a fine. Three strikes and your bondholders take over: hard mode until you pay them back.</p>
      <p>Controls: <kbd>Space</kbd> pause, <kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> speed, <kbd>Esc</kbd> cancel, wheel zoom, right-drag pan, <kbd>H</kbd> fit map.</p>
      <div class="opts"><button class="btn primary" id="h-ok">${back ? 'Back' : 'Got it'}</button></div>`, (m) => {
      m.querySelector('#h-ok').onclick = () => (back ? back() : this.closeModal());
    });
  }
  showEnd() {
    const s = this.s, r = s.result;
    const why = { survived: 'You made it to 2025.', franchise: 'The state handed your franchise to a competitor.', bankrupt: 'Your bondholders liquidated the company.' }[r.why];
    this.modal(`<div class="kicker">${dateStr(Math.min(r.month, END_MONTH - 1))}</div>
      <h2>${esc(why)}</h2>
      <div class="grade">${r.grade}</div>
      <div class="kv">
        <span>Lifetime uptime</span><span>${pct(r.avail, 4)} (${nines(r.avail).toFixed(2)} nines)</span>
        <span>Data moved (score)</span><span><b>${bytes(r.bits / 8)}</b></span>
        <span>Cash</span><span>${money(r.cash)}</span>
        <span>Debt</span><span>${money(s.loans.reduce((t, l) => t + l.principal, 0))}</span>
        <span>Fines paid</span><span>${money(s.reg.finesPaid)}</span>
        <span>Times bailed out</span><span>${s.bondEntries || 0}</span>
      </div>
      <p class="sub">99.9% is a win (A), 99.99% a bonus (S), five nines S+.</p>
      <div class="opts"><button class="btn primary" id="e-new">New franchise</button><button class="btn" id="e-look">Look around</button></div>`, (m) => {
      m.querySelector('#e-new').onclick = () => { this.closeModal(); this.game.newGame(); this.game.setSpeed(1); };
      m.querySelector('#e-look').onclick = () => this.closeModal();
    });
  }

  // ------------------------------------------------------------------ input
  bindInput() {
    const c = this.r.c;
    let drag = null;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('mousedown', (e) => {
      if (e.button === 2 || e.button === 1) drag = { x: e.clientX, y: e.clientY, moved: false, cx: this.r.cam.cx, cy: this.r.cam.cy };
    });
    window.addEventListener('mouseup', (e) => {
      if (drag && !drag.moved && e.button === 2) this.cancel();
      drag = null;
    });
    c.addEventListener('mousemove', (e) => {
      const rect = c.getBoundingClientRect();
      const px = e.clientX - rect.left, py = e.clientY - rect.top;
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
        if (drag.moved) {
          this.r.manual = true;
          this.r.target.cx = this.r.cam.cx = drag.cx - dx / this.r.cam.z;
          this.r.target.cy = this.r.cam.cy = drag.cy - dy / this.r.cam.z;
        }
      }
      this.mouse = { px, py };
      this.view.hover = this.r.toTile(px, py);
      this.updatePreview();
      this.updateTip(px, py);
    });
    c.addEventListener('mouseleave', () => { $('#tip').hidden = true; this.view.hover = null; });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const f = Math.exp(-e.deltaY * 0.0015);
      this.r.manual = true;
      const rect = c.getBoundingClientRect();
      const px = e.clientX - rect.left, py = e.clientY - rect.top;
      const wx = (px - this.r.W / 2) / this.r.cam.z + this.r.cam.cx, wy = (py - this.r.H / 2) / this.r.cam.z + this.r.cam.cy;
      const z = Math.max(8, Math.min(90, this.r.cam.z * f));
      this.r.cam.z = this.r.target.z = z;
      this.r.cam.cx = this.r.target.cx = wx - (px - this.r.W / 2) / z;
      this.r.cam.cy = this.r.target.cy = wy - (py - this.r.H / 2) / z;
    }, { passive: false });
    c.addEventListener('click', (e) => {
      const rect = c.getBoundingClientRect();
      this.click(e.clientX - rect.left, e.clientY - rect.top);
    });
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT') return;
      if (this.modalOpen()) return;
      const k = e.key.toLowerCase();
      const tool = TOOLS.find((t) => t.key.toLowerCase() === k);
      if (tool) { this.setTool(tool.id); return; }
      if (k === ' ') { e.preventDefault(); this.game.setSpeed(this.game.speed ? 0 : this.game.lastSpeed || 1); }
      else if (k === '1' || k === '2' || k === '3') this.game.setSpeed([1, 2, 4][Number(k) - 1]);
      else if (k === 'escape') this.cancel();
      else if (k === 'f') { this.view.flip = !this.view.flip; this.updatePreview(); }
      else if (k === 'h') this.r.manual = false;
      else if (k === 'o') { const i = OVERLAYS.findIndex((o) => o[0] === this.view.overlay); this.view.overlay = OVERLAYS[(i + 1) % OVERLAYS.length][0]; this.refreshOverlays(); }
    });
    window.addEventListener('resize', () => { this.r.resize(); $('#side').style.top = window.innerWidth <= 900 ? $('#hud').offsetHeight + 'px' : ''; });
  }
  cancel() {
    if (this.view.runFrom) { this.view.runFrom = null; this.view.preview = null; return; }
    if (this.view.tool !== 'select') { this.setTool('select'); return; }
    this.view.sel = null;
    this.renderPanel();
  }

  nodeAt(x, y) { return this.s.nodes.find((n) => n.x === x && n.y === y); }
  linkNear(px, py) {
    const s = this.s;
    let best = null, bd = 0.35;
    const [wx, wy] = [(px - this.r.W / 2) / this.r.cam.z + this.r.cam.cx - 0.5, (py - this.r.H / 2) / this.r.cam.z + this.r.cam.cy - 0.5];
    for (const l of s.links) {
      for (let i = 1; i < l.path.length; i++) {
        const d = segDist(wx, wy, l.path[i - 1], l.path[i]);
        if (d < bd) { bd = d; best = l; }
      }
    }
    return best;
  }

  updatePreview() {
    const v = this.view, s = this.s;
    if (!v.hover) return;
    const [x, y] = v.hover;
    if (['co', 'cab', 'ext'].includes(v.tool)) {
      const q = quoteNode(s, v.tool, x, y, v.flip);
      v.preview = { type: v.tool, x, y, block: BLOCK[v.tool], ok: q.ok, path: q.auto?.path, cost: q.cost, reason: q.reason, media: 'copper' };
    } else if (v.tool === 'run' && v.runFrom) {
      const a = nodeById(s, v.runFrom);
      const t = this.nodeAt(x, y);
      if (t && t.id !== a.id) {
        const q = quoteLink(s, a.id, t.id, v.flip, v.media);
        v.preview = { path: q.path || octPath(a.x, a.y, t.x, t.y, v.flip), ok: q.ok, cost: q.cost, reason: q.reason, media: v.media };
      } else {
        const path = octPath(a.x, a.y, x, y, v.flip);
        v.preview = { path, ok: true, cost: Math.round(pathLength(path) * (v.media === 'fiber' ? curve(C.fiberTile, yearOf(s.month)) : MEDIA.copper.tile)), media: v.media, floating: true };
      }
    } else v.preview = null;
  }

  updateTip(px, py) {
    const tip = $('#tip');
    const v = this.view, s = this.s;
    let html = '';
    if (v.preview && v.preview.cost != null && v.tool !== 'select') {
      html = v.preview.ok ? `<b>${money(v.preview.cost)}</b>${v.preview.floating ? '<div class="m">Click a site to connect</div>' : ''}` : `<b>${money(v.preview.cost || 0)}</b><div class="m">${esc(v.preview.reason || '')}</div>`;
      if (v.tool === 'run' && !v.runFrom) html = '';
    }
    if (!html && v.tool === 'run' && !v.runFrom) html = '<span class="m">Click a site to start a run</span>';
    if (!html && v.tool === 'select' && v.hover) {
      const [x, y] = v.hover;
      const n = this.nodeAt(x, y);
      const b = buildingAt(s, x, y);
      if (n) html = `<b>${esc(n.name)}</b><div class="m">${esc(NODE_LABEL[n.type])}</div>`;
      else if (b) {
        const svc = b.svc || {};
        const reasons = Object.keys(b.reasons || {}).map((k) => REASON_TEXT[k] || k);
        html = `<b>${BUILDING[b.type].name}</b> · ${b.units} ${b.type === 'biz' ? 'businesses' : 'homes'}<div class="m">${svc.served ? `${TECH_NAME[svc.tech]} · ${svc.served} lines` : 'No service'}${svc.held ? ` · <span style="color:#fca5a5">${svc.held} waiting</span>` : ''}</div><div class="m">Satisfaction ${Math.round(b.sat)}${reasons.length ? ' — ' + esc(reasons.join(', ')) : ''}</div>`;
      } else {
        const l = this.linkNear(px, py);
        if (l) html = `<b>${KIND_NAME[l.kind]}</b> · ${MEDIA[l.media].name}<div class="m">${l.kind === 'feeder' ? '' : 'Load ' + pct(l._util || 0, 0)}</div>`;
      }
    }
    if (!html) { tip.hidden = true; return; }
    tip.hidden = false;
    tip.innerHTML = html;
    const r = tip.getBoundingClientRect();
    tip.style.left = Math.min(px + 14, this.r.W - r.width - 6) + 'px';
    tip.style.top = Math.min(py + 14, this.r.H - r.height - 6) + 'px';
  }

  click(px, py) {
    const v = this.view, s = this.s;
    if (s.over) return;
    const [x, y] = this.r.toTile(px, py);
    if (v.tool === 'select') {
      const n = this.nodeAt(x, y);
      const b = buildingAt(s, x, y);
      const l = this.linkNear(px, py);
      if (n) v.sel = { kind: 'node', id: n.id };
      else if (b) v.sel = { kind: 'building', id: b.id };
      else if (l) v.sel = { kind: 'link', id: l.id };
      else v.sel = null;
      this.setTab('inspect');
      if (v.sel && window.innerWidth <= 900) this.togglePanel(true);
      return;
    }
    if (['co', 'cab', 'ext'].includes(v.tool)) {
      const r = buildNode(s, v.tool, x, y, v.flip);
      if (!r.ok) this.toast(r.reason, 'bad');
      else { this.toast(`Built ${r.node.name} for ${money(r.cost)}`, 'good'); v.sel = { kind: 'node', id: r.node.id }; }
      this.afterAction();
      this.updatePreview();
      return;
    }
    if (v.tool === 'run') {
      const n = this.nodeAt(x, y);
      if (!n) return;
      if (!v.runFrom) { v.runFrom = n.id; this.updatePreview(); return; }
      if (n.id === v.runFrom) { v.runFrom = null; return; }
      const r = buildLink(s, v.runFrom, n.id, v.flip, v.media);
      if (!r.ok) this.toast(r.reason, 'bad');
      else { this.toast(`Laid ${r.link.len.toFixed(1)} tiles of ${MEDIA[r.link.media].name.toLowerCase()} for ${money(r.cost)}`, 'good'); v.runFrom = null; v.preview = null; v.sel = { kind: 'link', id: r.link.id }; }
      this.afterAction();
      return;
    }
    if (v.tool === 'demolish') {
      const n = this.nodeAt(x, y);
      const ent = n || this.linkNear(px, py);
      if (!ent) return;
      if (this.confirmDemo !== ent) { this.confirmDemo = ent; this.toast(`Click again to demolish ${ent.name || 'this run'}`, 'warn'); return; }
      const r = applyUpgrade(s, ent, 'demolish');
      if (!r.ok) this.toast(r.reason, 'bad');
      this.confirmDemo = null;
      this.afterAction();
    }
  }
}

const TOOL_HINTS = {
  co: 'Central Office: serves a 9×9 block and needs a trunk to the Toll Point (auto-connected to the nearest CO). Esc to stop.',
  cab: 'Cabinet: serves a 5×5 block off a copper feeder from the nearest CO. Clear within power reach.',
  ext: 'Long Loop: a cheap, noisy 3×3 extension. Modems hate it.',
  run: 'Click a site, then another. F flips the bend. Use the Copper/Fiber toggle for media.',
  demolish: 'Click a site or run twice to remove it.',
};
const TECH_NAME = { copper: 'Copper', noisy: 'Noisy copper', dsl: 'ADSL', fttn: 'FTTN / VDSL', fttp: 'Fiber (FTTP)', none: '—' };
const KIND_NAME = { feeder: 'Feeder run', trunk: 'Interoffice trunk', backhaul: 'Cell backhaul', transit: 'ISP transit link' };

function segDist(px, py, a, b) {
  const [ax, ay] = a, [bx, by] = b;
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
