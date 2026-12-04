// Outside plant rendering: the power company's poles and lines, our street cable, drops, planned routes.
// (stub — filled in by the plant renderer)
export function createPoles(sim, U, terrain, group, opts = {}) {
  return {
    sync(dt, layer) {},       // called every frame; rebuild when G._rev.buildings / plant / work / network change
    setLayer(layer) {},
    setShadows(on) {},
    setNight(v) {},
    dispose() {},
  };
}
