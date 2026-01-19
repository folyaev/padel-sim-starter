// src/logic/strategy/chiquitaPlan.js
import { chiquitaAimAtFeet } from "./tactics.js";

// Pre-plan a soft chiquita aim when opponents camp the tape and the ball is low.
export function planOpportunisticChiquita(state, cfg){
  // Guards
  if (!state || !cfg) return;
  const B = state.ball; if (!B) return;
  const P = state.players || []; if (!Array.isArray(P) || P.length < 4) return;

  // Safe cfg fallbacks
  const courtH = Number.isFinite(cfg.courtH) ? cfg.courtH : 2000;
  const netY   = Number.isFinite(cfg.netY)   ? cfg.netY   : (courtH * 0.5);

  const isTopBall = Number.isFinite(B.y) ? (B.y < netY) : false;
  const team = isTopBall ? 'top' : 'bottom';

  // Opponent indices — prefer explicit mapping from state
  const topIdx = state.teamTopIdxs || [0,1];
  const botIdx = state.teamBotIdxs || [2,3];
  const oppIdxs = isTopBall ? botIdx : topIdx;

  // Opponents near the tape?
  const netRefBase = (cfg.opponentPressure?.netDistRef ?? 260);
  const netRef = Math.max(60, netRefBase * 0.6);
  const nearTape = oppIdxs.some(i => {
    const p = P[i];
    return p && Number.isFinite(p.y) && Math.abs(p.y - netY) < netRef;
  });
  if (!nearTape) return;

  // Low ball window (volley window in pseudo-Z if enabled)
  let lowZ = true;
  if (cfg.ballZ?.enabled) {
    const vMax = cfg.ballZ?.hitZ?.volleyMax ?? 110;
    lowZ = Number.isFinite(B.z) ? (B.z <= vMax) : true;
  }
  if (!lowZ) return;

  // Delegate aim to tactics helper (guarding against misconfig)
  const aim = (typeof chiquitaAimAtFeet === 'function') ? chiquitaAimAtFeet(state, cfg, team) : null;
  if (!aim) return;

  // Keep longest TTL within a small window to avoid flicker
  const prev = state.__planChiquita || { ttl: 0 };
  const ttl = Math.max(prev.ttl || 0, 0.50);
  state.__planChiquita = { team, aim, ttl };
}