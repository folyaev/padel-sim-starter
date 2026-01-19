// src/ai/movement/orientAll.js
// Orient all rackets towards current ball direction/target.
import { orientRacket } from "./move.js";

export function orientAllRackets(state, B, cfg){
  if (!state || !Array.isArray(state.players)) return;
  if (!B) return;
  cfg = cfg || {};

  const P = state.players;
  for (let i = 0; i < P.length; i++) {
    if (P[i]) orientRacket(P[i], B, cfg);
  }
}