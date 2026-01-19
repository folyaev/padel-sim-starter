// src/logic/frame/lateFrame.js
// Packs late-frame physics + movement into one call.
import { predictDefenseAnchorX } from "../../ai/prediction/defenseAnchor.js";
import { applyMagnus } from "../../physics/magnus.js";
import { applyMoveFrame } from "../strategy/moveFrame.js";
import { orientAllRackets } from "../../ai/movement/orientAll.js";
import { applyDefenderTryHit } from "../shot/defenderTryHit.js";
import { applyPostServeMeshAfterBounce } from "../gameplay/faults.js";
import { integrateBall } from "../../physics/integrate.js";
import { logEvent } from "../../utils/logger.js";
import { processShotOutcomeFeedback } from "../shot/tryHit.js";

/**
 * Applies all late-frame physics & AI updates in proper order.
 * Called once per simulation tick, after mid-frame updates.
 */
export function applyLateFrame(state, cfg, events, dt, isTopBall){
  if (!state || !cfg) return;
  const B = state.ball;
  if (!B) return;

  try {
    // Defensive anchor prediction (anticipatory positioning)
    const predX = predictDefenseAnchorX(state, cfg, B, isTopBall);

    // Physics & movement updates
    applyMagnus(B, cfg, dt);
    applyMoveFrame(state, cfg, B, dt, predX, isTopBall);
    orientAllRackets(state, B, cfg);
    applyDefenderTryHit(state, cfg, events, isTopBall);
    integrateBall(state, cfg, events, dt);
    // After physics (ball-wall events populated), enforce serve mesh/fence rule
    try { applyPostServeMeshAfterBounce(state, cfg, events, B); } catch(_){}
    try { processShotOutcomeFeedback(state, events); } catch(_){}

    // Robust timestamp for HUD/logs
    const tVal =
      state.t ??
      state.tick ??
      state.frame ??
      state.clock?.frame ??
      state.clock?.t ??
      0;

    logEvent(state, "FRAME", {
      t: tVal,
      phase: state.phase || null,
      halfFirstHold: state.halfFirstHold ?? null,
      awaitLandingTeam: state.awaitLandingTeam ?? null,
      floorLatched: state.floorLatched ?? false,
      splitStepTop: state.splitStepTop ?? 0,
      splitStepBot: state.splitStepBot ?? 0,
      hunterLock: state.hunterLock ?? null,
      coverAnchorForce: state.coverAnchorForce ?? null,
    });
  } catch (err) {
    // Logging must not break sim
    console.warn("applyLateFrame error:", err);
  }
}
