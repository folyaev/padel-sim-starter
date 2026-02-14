// src/logic/frame/midFrame.js
// Packs mid-frame orchestration (faults, tactics, pair discipline) into one call.
import { applyFailModeFaults } from "../gameplay/faults.js";
import { applySplitStepDampener } from "../../ai/perception/splitStep.js";
import { enforcePairSeparation } from "../../ai/movement/separation.js";
import { applyNetHysteresisUnlock } from "../core/netUnlock.js";
import { updateTactics } from "../strategy/tactics.js";
import { updateTacticalCallouts } from "../strategy/callouts.js";
import { applyElasticPair } from "../strategy/elasticPair.js";
import { applyBackGlassDecision } from "../../ai/prediction/glass.js";
import { applyNetImminentWake } from "../../ai/perception/netTiming.js";
import { logEvent } from "../../utils/logger.js";

/**
 * Orchestrates all mid-frame AI/physics adjustments.
 * Called once per tick before late-frame physics.
 */
export function applyMidFrameOrchestration(state, cfg, events, B, dt, isTopBall){
  if (!state || !cfg) return;

  try {
    // Faults & guards
    applyFailModeFaults(state, cfg, events, B);

    // Micro perception tweaks (split-step damping etc.)
    applySplitStepDampener(state, cfg, dt);

    // Optional legacy spacing pass: disabled by default to avoid double-correcting
    if (state.phase === "rally" && cfg?.experimental?.midPairSeparation) {
      enforcePairSeparation(state, cfg);
    }

    // Net rules and tactics
    applyNetHysteresisUnlock(state, cfg);
    updateTactics(state, cfg, B, dt, events);
    applyElasticPair(state, cfg, B);
    updateTacticalCallouts(state, cfg, B);

    // Back-wall and net-timing perception
    applyBackGlassDecision(state, cfg, events, B);
    applyNetImminentWake(state, cfg, B);

    // Debug/analysis hook
    if (state.events) {
      const tVal = state.t ?? state.tick ?? 0;
      logEvent(state, "MID_FRAME", {
        t: tVal,
        phase: state.phase || null,
        ballY: B?.y ?? null,
        rally: state.phase === "rally",
      });
    }
  } catch (err) {
    console.warn("applyMidFrameOrchestration error:", err);
  }
}
