// Browser entry point: wires the sim, renderer and UI into a game loop.
import { newGame, saveLocal, loadLocal, hasSave } from './game.js';
import { stepMonth, refreshService } from './sim.js';
import { reindex } from './network.js';
import { Renderer } from './render.js';
import { UI } from './ui.js';

const MS_PER_MONTH = 2200;

const game = {
  s: newGame(),
  speed: 0,
  lastSpeed: 1,
  setSpeed(v) {
    if (v > 0) this.lastSpeed = v;
    this.speed = v;
    ui.renderHUD();
  },
  newGame(seed) {
    this.s = newGame(seed);
    reset();
  },
  save() { return saveLocal(this.s); },
  refresh() { refreshService(this.s); },
  load() {
    const s = loadLocal();
    if (!s) return false;
    this.s = s;
    reset();
    return true;
  },
};

const renderer = new Renderer(document.getElementById('map'));
const ui = new UI(game, renderer);

function reset() {
  reindex(game.s);
  ui.view.sel = null;
  ui.view.runFrom = null;
  ui.seenNews = 0;
  renderer.manual = false;
  renderer.fit(game.s);
  Object.assign(renderer.cam, renderer.target);
  refreshService(game.s); // so the map isn't blank before the first month ticks
  ui.onMonth();
  ui.seenNews = Math.max(0, game.s.news.length - 1);
}

let acc = 0;
let last = performance.now();
let endShown = false;
function frame(now) {
  const dt = Math.min(250, now - last);
  last = now;
  const s = game.s;
  const blocked = ui.modalOpen() || s.over;
  if (!blocked && s.dialogs.length) {
    game.setSpeed(0);
    ui.showDialog(s.dialogs[0]);
  } else if (!blocked && game.speed > 0) {
    acc += dt * game.speed;
    if (acc >= MS_PER_MONTH) {
      acc = 0;
      stepMonth(s);
      ui.onMonth();
      if (s.month % 12 === 0) saveLocal(s);
    }
  }
  if (s.over && !endShown && !ui.modalOpen()) { endShown = true; ui.onMonth(); ui.showEnd(); }
  if (!s.over) endShown = false;
  renderer.draw(s, ui.view, now);
  requestAnimationFrame(frame);
}

reset();
ui.showTitle(hasSave());
window.addEventListener('beforeunload', () => { if (!game.s.over && game.s.month > 0) saveLocal(game.s); });
window.__game = game; // handy for debugging in the console
window.__ui = ui;
requestAnimationFrame(frame);
