// src/logic/frame/step.js
import { applyPreFrameBookkeeping } from "./preFrame.js";
import { applyReceiveOrchestrator } from "../receive/index.js";
import { applyReceiveFrameGuards } from "../receive/frameGuards.js";
import { applyMidFrameOrchestration } from "./midFrame.js";
import { applyLateFrame } from "./lateFrame.js";
import { applyGlassDecisions } from "../../ai/prediction/glass.js";
import { applyBackWallUrgency, applyAutoHunterLock } from "../../ai/perception/urgency.js";
import { enforceFailModeGuard } from "../gameplay/failGuard.js";
import { startRally, endRally, nextFrame, ballMove } from "../../utils/logger.js";

export function step(state, cfgRef, speedMul, events = [], dt = 1/60){
  if (!state) return state;
  const cfg = (cfgRef && cfgRef.current) ? cfgRef.current : (cfgRef || {});
  const B = state.ball;
  if (!B) return state;

  // Stable netY fallback
  const courtH = Number.isFinite(cfg.courtH) ? cfg.courtH : 2000;
  const netY = Number.isFinite(cfg.netY) ? cfg.netY : (courtH * 0.5);

  // Rally logging: start once per restart
  try {
    if (cfg?.debug?.rallyLog && state.justRestarted) {
      startRally(state);
      state.justRestarted = false; // prevent restarting every frame
    }
  } catch(_) {}

  const fromBall = { x: B.x, y: B.y };

  // --- Pre-frame bookkeeping
  try { applyPreFrameBookkeeping(state, cfg, events, dt); } catch(err){ /* keep sim alive */ }

  // Which side owns the ball for this tick
  const isTopBall = (B.y < netY);

  // --- Receive orchestration & perception
  try { applyReceiveOrchestrator(state, cfg, events, B, isTopBall, dt); } catch(_) {}
  try { applyGlassDecisions(state, cfg, events, B); } catch(_) {}
  try { applyAutoHunterLock(state, cfg, B); } catch(_) {}
  try { applyBackWallUrgency(state, cfg, B); } catch(_) {}

  // --- Frame guards & mid-frame tactics
  try { applyReceiveFrameGuards(state, cfg, events, B, dt, isTopBall); } catch(_) {}
  try { applyMidFrameOrchestration(state, cfg, events, B, dt, isTopBall); } catch(_) {}

  // --- Late frame (physics + integrate + orientation + tryHit)
  try { applyLateFrame(state, cfg, events, dt, isTopBall); } catch(_) {}

  try { enforceFailModeGuard(state, cfg, events); } catch(_) {}

  // Rally logging: per-frame bookkeeping and end detection
  try {
    if (cfg?.debug?.rallyLog){
      const toBall = { x: B.x, y: B.y };
      if (fromBall.x !== toBall.x || fromBall.y !== toBall.y){
        ballMove(state, B, fromBall, toBall);
      }
      nextFrame(state);
      const end = events.find(e => [
        'point','fault','let','serveFault','doubleBounce','out','deadBall'
      ].includes(e.type));
      if (end){ endRally(state, end.type, end, cfg); }
    }
  } catch(_) {}

  return state;
}
