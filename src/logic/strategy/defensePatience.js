// src/logic/strategy/defensePatience.js
// Decays defense patience streaks when a team is not in deep defense context.
import { isDefTeamCtx } from "./defense.js";

function safeNum(v,d){ return Number.isFinite(v) ? v : d; }

export function applyDefensePatienceDecay(state, cfg, dt, events){
  if (!state || !cfg) return;
  const dp = cfg.defensePatience || {};
  for (const team of ['top','bottom']){
    const deepDef = (typeof isDefTeamCtx === 'function') ? isDefTeamCtx(state, cfg, team) : false;
    if (!deepDef){
      const streaks = state.defenseStreak || {};
      const before = safeNum(streaks[team], 0);
      const rate = safeNum(dp.decayOnNeutral, 0.5);
      const after = Math.max(0, before - rate * safeNum(dt, 1));
      streaks[team] = after;
      if (events && Math.abs(after - before) > 0.05){
        events.push({
          type:'dbg_defense_streak',
          team,
          streak: after,
          ts: state.t || 0
        });
      }
      state.defenseStreak = streaks;
    }
  }
}