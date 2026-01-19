// src/logic/strategy/defense.js

function safeNum(v, d){ return Number.isFinite(v) ? v : d; }
function getPairIdx(state, team){
  const top = state?.teamTopIdxs || [0,1];
  const bot = state?.teamBotIdxs || [2,3];
  return team === 'top' ? top : bot;
}

export function isDefTeamCtx(state, cfg, team){
  try{
    if (!state || !cfg || !team) return false;
    const P = state.players || [];
    const idxs = getPairIdx(state, team);
    const courtH = safeNum(cfg.courtH, 2000);

    // tactic alpha (0..1), <0.5 — ближе к защите
    const ta = (state.tacticAlpha && Number.isFinite(state.tacticAlpha[team])) ? state.tacticAlpha[team] : 0;

    // средняя «глубина» пары от заднего стекла на своей половине
    let acc = 0, n = 0;
    for (const i of idxs){
      const p = P[i];
      if (!p) continue;
      const y = safeNum(p.y, team==='top' ? 0 : courtH);
      acc += (team==='top') ? y : (courtH - y);
      n++;
    }
    if (n === 0) return false;
    const avgBackDist = acc / n;

    const deepThresh = safeNum(cfg?.defense?.deepBackDist, 420); // ~4.2м

    const linkQ = state?._pairLinkQuality?.[team]?.quality;
    const minLink = safeNum(cfg?.defense?.minLinkQuality, 0.42);
    if (Number.isFinite(linkQ) && linkQ < minLink) return false;

    return (ta < 0.5) && (avgBackDist < deepThresh);
  }catch(_){ return false; }
}

export function applyDefensePatienceToPLob(pLob, state, cfg, team){
  const base = safeNum(pLob, 0);
  const dp = cfg?.defensePatience || {};
  const st = (state?.defenseStreak && Number.isFinite(state.defenseStreak[team])) ? state.defenseStreak[team] : 0;
  const target = safeNum(dp.streakTarget, 3);
  const bonus  = safeNum(dp.lobBonus, 0.05);
  const maxCap = safeNum(dp.maxCap, 0.95);

  if (st >= target && isDefTeamCtx(state, cfg, team)){
    const out = Math.max(0, Math.min(maxCap, base + bonus));
    return out;
  }
  return Math.max(0, Math.min(maxCap, base));
}

export function centerBiasTargetX(x, cfg, bias){
  const courtW = safeNum(cfg?.courtW, 1000);
  const mid = courtW * 0.5;
  const b = Math.max(0, Math.min(1, safeNum(bias, 0)));
  const X = Number.isFinite(x) ? x : mid;
  return X + (mid - X) * b;
}
