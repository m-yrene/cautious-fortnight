// Glue: Sim + Renderer + UI, one requestAnimationFrame loop.
import { createSim } from './sim/index.js';
import { createRenderer } from './render/index.js';
import { createUI } from './ui/index.js';

const sim = createSim();
// A world must exist before the renderer/UI start; the UI's title screen can start a new one.
let saved = '';
try { saved = localStorage.getItem('partyline.save') || ''; } catch (e) { saved = ''; } // storage may be blocked (sandboxed viewers)
if (!sim.load(saved)) sim.newGame({ seed: 'party-line' });

const canvas = document.getElementById('world');
const renderer = createRenderer(canvas, sim);
const ui = createUI(document.getElementById('ui'), sim, renderer);
window.__partyline = { sim, renderer, ui }; // handy for debugging & tests

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  try {
    sim.update(dt);
    renderer.frame(dt);
    ui.frame(dt);
  } catch (e) { console.error(e); }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
addEventListener('resize', () => renderer.resize());
