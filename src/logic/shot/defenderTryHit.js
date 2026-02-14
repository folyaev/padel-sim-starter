// src/logic/shot/defenderTryHit.js
// Pick nearest defender on the receiving half and attempt a hit (unless serve phase).

import { dist2 } from "../../utils/math.js";
import { tryHit as tryHitCore } from "./tryHit.js";

export function applyDefenderTryHit(state, cfg, events, isTopBall) {
  if (!state || !cfg) return;
  if (state.phase === "serve") return;

  const P = state.players || [];
  const B = state.ball;
  if (!B || !Array.isArray(P) || P.length < 4) return;

  const topIdx = state.teamTopIdxs || [0, 1];
  const botIdx = state.teamBotIdxs || [2, 3];
  const defPair = isTopBall ? topIdx : botIdx;
  const defendTeam = isTopBall ? 'top' : 'bottom';
  if (state.lockTeam === defendTeam) return;

  // filter only valid player indexes
  const valid = defPair.filter(i => Number.isInteger(i) && P[i]);
  if (!valid.length) return;

  // Try both defenders in nearest-first order.
  // This avoids "watching the ball" when the closest player fails contact checks
  // but partner could still reach in the same frame.
  const order = valid
    .slice()
    .sort(
      (i, j) =>
        dist2(P[i].x, P[i].y, B.x, B.y) -
        dist2(P[j].x, P[j].y, B.x, B.y)
    );

  for (const cand of order) {
    if (cand == null || !P[cand]) continue;
    const beforeLen = Array.isArray(events) ? events.length : 0;
    const beforeCooldown = state?.ball?.hitCooldown ?? 0;
    const beforeLock = state?.lockTeam ?? null;
    try {
      tryHitCore(state, cfg, events, P[cand], cand);
    } catch (e) {
      console.error("applyDefenderTryHit error:", e);
      continue;
    }
    const afterLen = Array.isArray(events) ? events.length : 0;
    const appended = Array.isArray(events) ? events.slice(beforeLen, afterLen) : [];
    const didHit = appended.some(e => e && e.type === "hit")
      || ((state?.ball?.hitCooldown ?? 0) > beforeCooldown)
      || (state?.lockTeam !== beforeLock);
    if (didHit) break;
  }
}
