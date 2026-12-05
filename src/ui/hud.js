// Top HUD bar: VFD clock, speed controls, money, network stats, reliability, panel buttons.
import { h, icon, setText, setTone, money, signedMoney, fmtNum, speedSteps, monthDial } from './dom.js';

const GRADE_TIP = 'Reliability grade\nShare of call attempts that connected (all-time). 99.9% = win (B), 99.99% = bonus (A), 99.999% = S+ (five nines). Your final score is data moved × the grade multiplier.';

export function createHud(ui) {
  const { sim } = ui;
  const cell = (label, tip, cls = '') => {
    const v = h('div.hud-val' + cls);
    const el = h('div.hud-cell', { tip }, h('div.hud-lab', { text: label }), v);
    el.v = v;
    return el;
  };

  // clock
  // month + year, then a dial and the day of the month showing how far through the month we are
  const date = h('span.vfd-date'), time = h('span.vfd-time'), sunMoon = h('span.vfd-ico');
  const dial = h('span.vfd-dial');
  const era = h('div.vfd-era');
  const clock = h('div.vfd', { tip: 'Date\nThe dial shows how far through the month we are. The busy hour is in the evening for homes and mid-morning for offices.' },
    h('div.vfd-row', date, h('span.vfd-sep'), sunMoon, dial, time), era);

  // speed
  const spBtn = (sp, label, key) => {
    const b = h('button.sp-btn', { tip: (sp === 0 ? 'Pause' : `Speed ${label}`) + ` (${key})`, 'aria-label': sp === 0 ? 'Pause' : 'Speed ' + label, onclick: () => ui.setSpeed(sp) },
      sp === 0 ? icon('pause') : label);
    b.sp = sp; return b;
  };
  const speedBtns = [spBtn(0, '', 'Space'), ...speedSteps().map(st => spBtn(st.v, st.label, st.key))];
  const autoBadge = h('div.auto-badge', { text: 'AUTO-PAUSED', tip: 'Paused by an event\nResolve the card to carry on at your previous speed, or press Space.' });
  autoBadge.hidden = true;
  const speed = h('div.hud-speed', speedBtns, autoBadge);

  const cCash = cell('Cash', 'Cash on hand\nRed when you are overdrawn. Contractors are paid from cash, then from the credit line.');
  const cNet = cell('Net / mo', 'Last month\'s revenue minus costs');
  const cDebt = cell('Debt', 'Borrowed money\nInterest is charged monthly. Borrow and repay in the Company panel.');
  const cLines = cell('Lines', 'Phone lines in service');
  const cWait = cell('Waiting', 'Households waiting for a line\nEveryone who wants a line must get one (Universal Service). Waiting customers complain to the regulator.');
  const cBb = cell('Broadband', 'Our broadband subscribers (DSL, FTTN, fiber)');
  const grade = h('span.grade');
  const cRel = cell('Reliability', GRADE_TIP);
  cRel.v.append(h('span.rel-num'), grade);
  const cCmp = cell('Complaints', 'Complaints index\nComplaints per 1,000 lines per month. The regulator\'s limit is 10: above it come letters, then fines.');
  const regime = h('span.regime');
  const cReg = h('div.hud-cell.hud-regime', { tip: 'Regulatory regime\nRate-of-Return: building pays. Price Cap: efficiency pays. Bondholders: they control your capital budget.' }, h('div.hud-lab', { text: 'Regime' }), h('div.hud-val', regime));
  const cCrews = cell('Crews', 'Line crews busy / total\nEach line crew works one project at a time: wiring jobs, cable, cabinets, upgrades. Queued projects wait for a free crew. Repair crews go to damage on their own. Click for the list of trucks: what each crew is doing, where it is going.');
  cCrews.classList.add('hud-crews');
  cCrews.addEventListener('click', () => { if (ui.crewList) ui.crewList.toggle(cCrews); else ui.togglePanel('company'); });
  cCrews.setAttribute('role', 'button'); cCrews.tabIndex = 0;
  cCrews.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); cCrews.click(); } });
  const crewQ = h('span.crew-q');
  cCrews.v.append(h('span.crew-n'), crewQ);
  const godBadge = h('button.god-badge', { tip: 'God mode is on (testing)\nCtrl+Shift+G opens the god panel.', onclick: () => ui.god && ui.god.toggle() }, icon('bolt'), h('span.god-badge-t', { text: 'GOD' }));
  godBadge.hidden = true;
  const cScore = cell('Score', 'Score so far\nTerabytes of data moved × your reliability grade multiplier.');

  const pBtn = (id, label, ic, key) => h('button.hud-btn', { tip: `${label}${key ? ' (' + key + ')' : ''}`, 'aria-label': label, onclick: () => id === 'save' ? ui.saveGame(true) : ui.togglePanel(id) },
    icon(ic), h('span.hud-btn-lab', { text: label }));
  const btns = {
    company: pBtn('company', 'Company', 'company'), rules: pBtn('rules', 'Rules', 'rules'), reports: pBtn('reports', 'Reports', 'reports'),
    finance: pBtn('finance', 'Finance', 'finance'), glossary: pBtn('glossary', 'Glossary', 'glossary', 'G'), settings: pBtn('settings', 'Settings', 'settings'),
    help: pBtn('help', 'How to play', 'help', 'H'), save: pBtn('save', 'Save', 'save'),
  };

  const el = h('header.hud.panel',
    h('div.hud-brand', { tip: 'Party Line: Traffic Engineer' }, icon('phone')),
    clock, speed, godBadge,
    h('div.hud-stats', cCash, cNet, cDebt, h('div.hud-div'), cLines, cWait, cBb, h('div.hud-div'), cCrews, h('div.hud-div'), cRel, cCmp, cReg, cScore),
    h('div.hud-btns', Object.values(btns)));
  ui.layer.appendChild(el);

  function update() {
    const s = sim.summary();
    const md = monthDial(s.year);
    setText(date, md.label.toUpperCase());
    setText(time, String(md.day).padStart(2, '0'));
    const deg = Math.round(md.frac * 360);
    if (dial._deg !== deg) { dial._deg = deg; dial.style.setProperty('--p', deg + 'deg'); }
    if (clock.dataset.tip !== md.tip) clock.dataset.tip = `${md.tip}\nThe dial shows how far through the month we are. The busy hour is in the evening for homes and mid-morning for offices.`;
    const vh = sim.visualHour ? sim.visualHour() : s.hour;
    const day = vh >= 6 && vh < 18.5;
    if (sunMoon._day !== day) { sunMoon._day = day; sunMoon.replaceChildren(icon(day ? 'sun' : 'moon')); }
    setText(era, s.era);
    for (const b of speedBtns) b.classList.toggle('on', s.paused ? b.sp === 0 : b.sp === s.speed);
    if (speed._over !== !!s.over) { speed._over = !!s.over; for (const b of speedBtns) b.disabled = !!s.over; } // a finished game: no clock to run
    autoBadge.hidden = !(s.paused && ui.autoPaused && !s.over);
    setText(cCash.v, money(s.cash)); setTone(cCash.v, s.cash < 0 ? 'bad' : '');
    setText(cNet.v, signedMoney(s.netMo)); setTone(cNet.v, s.netMo > 0 ? 'good' : s.netMo < 0 ? 'bad' : '');
    setText(cDebt.v, money(s.debt)); setTone(cDebt.v, s.debt > 0 ? 'warn' : '');
    setText(cLines.v, fmtNum(s.lines));
    setText(cWait.v, fmtNum(s.waiting)); setTone(cWait.v, s.waiting > 0 ? 'warn' : '');
    setText(cBb.v, fmtNum(s.bbSubs));
    setText(cRel.v.firstChild, s.availText);
    setText(grade, s.grade);
    grade.className = 'grade g-' + s.grade.replace('+', 'p');
    const ci = s.complaintIndex || 0;
    setText(cCmp.v, ci.toFixed(1) + ' / 10'); setTone(cCmp.v, ci >= 10 ? 'bad' : ci >= 6 ? 'warn' : '');
    setText(regime, s.regime);
    regime.className = 'regime ' + (s.regime === 'Bondholders' ? 'r-bond' : s.regime === 'Price Cap' ? 'r-cap' : 'r-ror');
    setText(cScore.v, fmtNum(s.score));
    for (const k in btns) btns[k].classList.toggle('on', ui.panelId === k);
    cCrews.classList.toggle('on', !!(ui.crewList && ui.crewList.open));
    const G = sim.state;
    let wv = null;
    try { wv = sim.workView ? sim.workView() : null; } catch (e) { wv = null; }
    if (wv) {
      const busy = wv.busy.line, total = G.crews.line, rBusy = wv.busy.repair; // wv.crews also lists parked trucks
      setText(cCrews.v.children[0], `${busy}/${total}`);
      setText(crewQ, wv.queued.length ? `+${wv.queued.length}` : '');
      setTone(cCrews.v.children[0], busy >= total && wv.queued.length ? 'warn' : '');
      if (ui.crewList && ui.crewList.open) delete cCrews.dataset.tip; else cCrews.dataset.tip = `Line crews: ${busy} busy of ${total}${wv.queued.length ? ` · ${wv.queued.length} project${wv.queued.length > 1 ? 's' : ''} queued` : ''}\nRepair crews: ${rBusy} out of ${G.crews.repair} on a job.\nEach line crew works one project at a time: wiring jobs, cable, cabinets, upgrades. Queued projects wait for a free crew. Click for the list of trucks (hire more in the Company panel).`;
    }
    godBadge.hidden = !G.god;
  }
  return { el, update };
}
