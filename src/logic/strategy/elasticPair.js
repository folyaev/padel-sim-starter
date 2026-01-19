// src/logic/strategy/elasticPair.js
// When hunter is locked, steer partner (cover) to a smart point: center bias + deeper under pressure.

function safeNum(v, d){ return Number.isFinite(v) ? v : d; }
function safeCfg(cfg){
  return {
    courtW: safeNum(cfg?.courtW, 1000),
    courtH: safeNum(cfg?.courtH, 2000),
    netY:   safeNum(cfg?.netY, (safeNum(cfg?.courtH, 2000) * 0.5)),
    sideMargin: safeNum(cfg?.sideMargin, 40),
    playerR:    safeNum(cfg?.playerR, 22),
    laneBias:   cfg?.laneBias || { crossSlack: 70 },
    opponentPressure: cfg?.opponentPressure || { depthMax:120, narrowK:0.10 },
    defendNetOffset: safeNum(cfg?.defendNetOffset, 210)
  };
}
function getPairIdx(state, isTop){
  const top = state?.teamTopIdxs || [0,1];
  const bot = state?.teamBotIdxs || [2,3];
  return isTop ? top : bot;
}

export function applyElasticPair(state, cfg, B){
  if (!state || !cfg) return;
  const P = state.players || [];
  if (!Array.isArray(P) || P.length < 2) return;
  const ball = B || state.ball; if (!ball) return;

  const CFG = safeCfg(cfg);
  const midX = CFG.courtW * 0.5;
  const isTopBall = Number.isFinite(ball.y) ? (ball.y < CFG.netY) : false;
  const teamA = isTopBall ? 'top' : 'bottom';

  if (!(state.hunterLock && state.hunterLock[teamA])) return;

  // Identify pair indices & hunter/cover by side letter
  const idxs = getPairIdx(state, isTopBall);
  const sideH = state.hunterLock[teamA]; // 'L' | 'R'
  const iL = idxs.find(i => Number.isInteger(i) && P[i] && P[i].side==='L');
  const iR = idxs.find(i => Number.isInteger(i) && P[i] && P[i].side==='R');
  const hunterIdx = (sideH==='L') ? iL : iR;
  const coverIdx  = (sideH==='L') ? iR : iL;
  const cover = Number.isInteger(coverIdx) ? P[coverIdx] : null;
  if (!cover) return;
  // If cover is currently anchored (receive discipline), do not override its target
  if ((cover.anchorHoldT || 0) > 0) return;

  // Opponents' net presence → how deep should cover sit
  const oppIdxs = getPairIdx(state, !isTopBall);
  const opps = oppIdxs.map(i => (Number.isInteger(i) ? P[i] : null)).filter(Boolean);
  const netDist = (p)=> Math.abs(safeNum(p?.y, CFG.netY) - CFG.netY);
  let oppNetPresence = 0; // 0..1
  if (opps.length){
    const avgNetDist = opps.reduce((s,p)=> s + netDist(p), 0) / opps.length; // ~0..400+
    oppNetPresence = 1 - Math.max(0, Math.min(1, avgNetDist / 400));
  }
  const depthMax = safeNum(CFG.opponentPressure.depthMax, 120);
  const extraDepth = depthMax * oppNetPresence; // 0..depthMax

  // Target depth line for cover (defend stripe + extra under pressure)
  const defendBase = CFG.defendNetOffset; // e.g. ~210
  const targetY = isTopBall ? (CFG.netY - (defendBase + extraDepth))
                            : (CFG.netY + (defendBase + extraDepth));

  // Target X biased toward middle; keep small lane discipline
  const laneSlack = safeNum(CFG.laneBias.crossSlack, 70);
  const coverSide = cover.side || 'L';
  const sideSign = (coverSide==='L') ? -1 : +1;
  let targetX = midX + sideSign * Math.max(0, laneSlack - 20); // sit nearer to middle

  // Adaptive narrowing: pull cover toward center more when ball is fast
  const sp = Math.hypot(safeNum(ball.vx,0), safeNum(ball.vy,0));
  const spNorm = Math.max(0, Math.min(1, (sp - 3) / 7)); // normalize ~3..10
  const nkBase = safeNum(CFG.opponentPressure.narrowK, 0.10);
  const narrowK = nkBase * spNorm; // 0..nkBase
  targetX = targetX*(1 - narrowK) + midX * narrowK;

  // Clamp inside court margins
  const left  = CFG.sideMargin + CFG.playerR;
  const right = CFG.courtW - (CFG.sideMargin + CFG.playerR);
  targetX = Math.max(left, Math.min(right, targetX));
  const tyMin = CFG.playerR, tyMax = CFG.courtH - CFG.playerR;
  const targetYClamped = Math.max(tyMin, Math.min(tyMax, targetY));

  const curTX = Number.isFinite(cover.tx) ? cover.tx : cover.x;
  const curTY = Number.isFinite(cover.ty) ? cover.ty : cover.y;
  const dTX = Math.abs(targetX - curTX);
  const dTY = Math.abs(targetYClamped - curTY);
  // Only update when change is meaningful to avoid 1px jitter
  if (dTX > 1.5 || dTY > 1.5){
    cover.tx = targetX;
    cover.ty = targetYClamped;
  }
}