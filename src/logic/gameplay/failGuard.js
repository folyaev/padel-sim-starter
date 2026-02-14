// src/logic/gameplay/failGuard.js
// Ensures fail-mode rallies last through the safe-window touch quota by replaying early endings.
import { getFailModeContext } from "./failContext.js";
import { setupServeFrom, setupServeLite } from "./serve.js";
import { logEvent } from "../../utils/logger.js";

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
  if (!Array.isArray(events) || events.length === 0) return;

  const hasEarlyFinish = events.some(e => e && FINISH_TYPES.has(e.type));
  if (!hasEarlyFinish) return;
  if (!ctx) return;

  if (!ctx.safeWindow){
    state.pendingReset = null;
    const replay = state.lastServeReplay;
    if (replay && replay.team){
      setupServeFrom(state, cfg, replay.team, replay.side, false);
    } else {
      setupServeLite(state, cfg);
    }
    return;
  }

  const finish = events.find(e => e && FINISH_TYPES.has(e.type)) || null;
  const fd = state.failDiag || {};
  const summary = {
    finish: finish ? { type: finish.type, reason: finish.reason || null } : null,
    safeWindow: true,
    hits: { top: ctx.hitsTop, bottom: ctx.hitsBottom, minTouches: ctx.minTouches },
    lastFailure: fd.lastFailure || null,
    lastSuccess: fd.lastSuccess || null,
    frame: fd.lastFrame || null,
    blocks: fd.blocks || {},
    skips: fd.skips || {},
    emergencyFrames: fd.emergencyFrames || 0,
    minNearestDistEmergency: Number.isFinite(fd.minNearestDistEmergency) ? fd.minNearestDistEmergency : null,
    minNearestEtaEmergency: Number.isFinite(fd.minNearestEtaEmergency) ? fd.minNearestEtaEmergency : null,
  };

  const filtered = events.filter(e => !(e && FINISH_TYPES.has(e.type)));
  events.length = 0;
  events.push(...filtered);
  events.push({
    type: 'fail_diag',
    summary
  });
  events.push({
    type: 'let',
    reason: 'fail_guard',
    hits: { top: ctx.hitsTop, bottom: ctx.hitsBottom },
    minTouches: ctx.minTouches
  });
  try { logEvent(state, "FAIL_DIAG", summary); } catch(_) {}

  const replay = state.lastServeReplay;
  if (replay && replay.team){
    setupServeFrom(state, cfg, replay.team, replay.side, false);
  } else {
    setupServeLite(state, cfg);
  }
  state.pendingReset = null;
}
