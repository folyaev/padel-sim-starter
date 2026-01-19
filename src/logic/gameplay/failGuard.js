// src/logic/gameplay/failGuard.js
// Ensures fail-mode rallies last through the safe-window touch quota by replaying early endings.
import { getFailModeContext } from "./failContext.js";
import { setupServeFrom, setupServeLite } from "./serve.js";

const FINISH_TYPES = new Set([
  'point',
  'fault',
  'fail_double_bounce',
  'fault_wall_before_bounce',
  'fault_mesh_before_bounce',
  'out',
  'deadBall'
]);

export function enforceFailModeGuard(state, cfg, events){
  if (!cfg?.experimental?.failRestart) return;
  const ctx = getFailModeContext(state, cfg);
  if (!ctx || !ctx.safeWindow) return;
  if (!Array.isArray(events) || events.length === 0) return;

  const hasEarlyFinish = events.some(e => e && FINISH_TYPES.has(e.type));
  if (!hasEarlyFinish) return;

  const filtered = events.filter(e => !(e && FINISH_TYPES.has(e.type)));
  events.length = 0;
  events.push(...filtered);
  events.push({
    type: 'let',
    reason: 'fail_guard',
    hits: { top: ctx.hitsTop, bottom: ctx.hitsBottom },
    minTouches: ctx.minTouches
  });

  const replay = state.lastServeReplay;
  if (replay && replay.team){
    setupServeFrom(state, cfg, replay.team, replay.side, false);
  } else {
    setupServeLite(state, cfg);
  }
}
