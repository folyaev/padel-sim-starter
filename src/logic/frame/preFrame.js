// src/logic/frame/preFrame.js
// Packs early-frame bookkeeping into a single call.
import { decayStateTimers } from "../../state/timers.js";
import { planOpportunisticChiquita } from "../strategy/chiquitaPlan.js";
import { applyDefensePatienceDecay } from "../strategy/defensePatience.js";
import { applyChaseWindow } from "../../ai/perception/chaseWindow.js";
import { runServePhase } from "../gameplay/servePhase.js";
import { applySlowBallRescue } from "../../ai/prediction/glass.js";

export function applyPreFrameBookkeeping(state, cfg, events, dt){
  if (!state || !cfg) return;
  try {
    // Timers / small decays
    decayStateTimers(state, cfg, dt);
    if (Number.isFinite(state.zGateGrace) && state.zGateGrace > 0) {
      state.zGateGrace = Math.max(0, state.zGateGrace - dt * 60);
    }

    // Light strategic/planning passes
    planOpportunisticChiquita(state, cfg);
    applyDefensePatienceDecay(state, cfg, dt, events);
    applyChaseWindow(state, cfg);

    // Serve phase management
    runServePhase(state, cfg, events, dt);

    // Edge case: if ball stalls on a half, send nearest to rescue
    applySlowBallRescue(state, cfg);

    // Ownership fallback
    const B = state.ball;
    if (B && !state.lastHitterTeam) {
      const netY = Number.isFinite(cfg.netY) ? cfg.netY : (cfg.courtH ? cfg.courtH / 2 : 1000);
      state.lastHitterTeam = (B.y < netY) ? "top" : "bottom";
    }

    // Debug event for HUD/logging
    if (state.events) {
      const tVal = state.t ?? state.tick ?? 0;
      state.events.push({
        type: "PRE_FRAME",
        t: tVal,
        zGateGrace: state.zGateGrace ?? null,
        phase: state.phase ?? null
      });
    }
  } catch (err) {
    console.warn("applyPreFrameBookkeeping error:", err);
  }
}
