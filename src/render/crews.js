// Crew trucks with progress bars (line crews on projects, repair crews on damage, idle crews at the depot).
// (stub — filled in by the crew renderer)
export function createCrews(sim, U, terrain, group, opts = {}) {
  return {
    update(dt, time, env) {}, // called every frame; reads sim.workView()
    setShadows(on) {},
    dispose() {},
  };
}
