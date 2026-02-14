// src/logic/strategy/pairLink.js
// Centralises pair-link (tandem) heuristics so positioning modules keep the
// cooperative "green lane" between partners most of the rally.

import { clamp } from "../../utils/math.js";

const EPS = 1e-5;

function safeNum(v, d){ return Number.isFinite(v) ? v : d; }

function buildCfg(cfg){
  const courtH = safeNum(cfg?.courtH, 2000);
  return {
    courtW:    safeNum(cfg?.courtW, 1000),
    courtH,
    netY:      safeNum(cfg?.netY, courtH * 0.5),
    netBuffer: safeNum(cfg?.netBuffer, 110),
    sideMargin:safeNum(cfg?.sideMargin, 36),
    playerR:   safeNum(cfg?.playerR, 22),
    sepBase:   safeNum(cfg?.sepBase, 340),
    sepMin:    safeNum(cfg?.sepMin, 240),
    sepMax:    safeNum(cfg?.sepMax, 420),
    link:      cfg?.teamLink || {}
  };
}

function isBallApproaching(ball, topSide){
  if (!ball) return false;
  const vy = safeNum(ball.vy, 0);
  const vyThresh = 0.35;
  return topSide ? (vy < -vyThresh) : (vy > vyThresh);
}

function normalise(x, y){
  const len = Math.hypot(x, y);
  if (len < EPS) return { x: 0, y: 0, len };
  return { x: x / len, y: y / len, len };
}

function computeQuality(dist, targetSep, distWarnLow, distWarnHigh, alignDot, incoming){
  const distScore = clamp((dist - distWarnLow) / Math.max(1, (targetSep - distWarnLow)), 0, 1);
  const distOver = clamp((distWarnHigh - dist) / Math.max(1, distWarnHigh - targetSep), 0, 1);
  const distanceQuality = Math.min(distScore, distOver);

  const alignScore = clamp((alignDot + 1) * 0.5, 0, 1); // dot -1..1 → 0..1
  const incomingBonus = incoming ? 0.15 : 0.0;

  return clamp(0.20 + distanceQuality * 0.55 + alignScore * 0.25 + incomingBonus, 0, 1);
}

function bounds(cfg){
  const left  = cfg.sideMargin + cfg.playerR;
  const right = cfg.courtW - (cfg.sideMargin + cfg.playerR);
  return { left, right };
}

export function enforcePairLinkTargets({
  hx,
  hy,
  cx,
  cy,
  topSide,
  teamSide,
  cfg,
  state,
  hunter,
  cover,
  ball,
  mid
}){
  if (!cfg || !state || !hunter || !cover) return { hx, hy, cx, cy, quality: 0.5 };
  // Respect anchors (serve receive, etc.)
  if ((hunter.anchorHoldT||0) > 0 || (cover.anchorHoldT||0) > 0) {
    return { hx, hy, cx, cy, quality: 0.5 };
  }

  const CFG = buildCfg(cfg);
  const { left, right } = bounds(CFG);
  const midX = safeNum(mid?.x, (hx + cx) * 0.5);
  const midY = safeNum(mid?.y, (hy + cy) * 0.5);

  let vx = safeNum(hx, 0) - safeNum(cx, 0);
  let vy = safeNum(hy, 0) - safeNum(cy, 0);
  let dist = Math.hypot(vx, vy);

  const weHaveBall = state?.lastHitterTeam === teamSide;
  const nowTick = state?.t ?? state?.tick ?? 0;
  const chaseTarget = state?.glassChaseTarget?.[teamSide];
  const chaseActive = !!(chaseTarget && (!Number.isFinite(chaseTarget.until) || chaseTarget.until > nowTick));
  const hunterChasing = (hunter?._glassChaseUntil || 0) > nowTick;
  const coverChasing = (cover?._glassChaseUntil || 0) > nowTick;
  const cornerCfg = cfg?.cornerDefense || {};
  const sideDepth = safeNum(cornerCfg.sideDepth, 180);
  const backDepth = safeNum(cornerCfg.backDepth, 260);
  const ballLeft  = Number.isFinite(ball?.x) && (ball.x < (left + sideDepth));
  const ballRight = Number.isFinite(ball?.x) && (ball.x > (right - sideDepth));
  const ballDeepTop = Number.isFinite(ball?.y) && (ball.y < backDepth);
  const ballDeepBot = Number.isFinite(ball?.y) && (ball.y > (CFG.courtH - backDepth));
  const ballDeep = topSide ? ballDeepTop : ballDeepBot;
  const ballCornerMatch = (!weHaveBall && ballDeep && ((hunter.side === 'L' && ballLeft) || (hunter.side === 'R' && ballRight)));
  const cornerMode = !!(chaseActive || hunterChasing || coverChasing || ballCornerMatch);

  let targetSep = clamp(
    safeNum(CFG.link?.targetSep, CFG.sepBase * 0.92),
    CFG.sepMin + 35,
    CFG.sepMax - 25
  );

  if (cornerMode) {
    const sepMul = clamp(safeNum(cornerCfg.sepMul, 0.92), 0.6, 1.1);
    targetSep = clamp(targetSep * sepMul, CFG.sepMin * 0.8, CFG.sepMax);
  }

  let cornerRef = null;
  if (cornerMode) {
    const sidePad = safeNum(cornerCfg.sidePad, 48);
    const backPad = safeNum(cornerCfg.backPad, 72);
    const netPad = safeNum(cornerCfg.netPad, 90);
    const diagT = clamp(safeNum(cornerCfg.diagT, 0.38), 0.18, 0.65);
    const centreCornerBlend = clamp(safeNum(cornerCfg.centreBlend, 0.78), 0.25, 0.95);
    const chaseBlend = clamp(safeNum(cornerCfg.chaseBlend, 0.55), 0, 1);

    const baseCornerX = hunter.side === 'L'
      ? (left + sidePad)
      : (right - sidePad);
    const baseCornerY = topSide
      ? Math.max(backPad, CFG.playerR + 8)
      : Math.min(CFG.courtH - backPad, CFG.courtH - (CFG.playerR + 8));

    let cornerX = baseCornerX;
    let cornerY = baseCornerY;
    if (chaseActive && chaseTarget){
      const targetX = clamp(chaseTarget.x, left, right);
      const targetY = topSide
        ? Math.max(chaseTarget.y, CFG.playerR)
        : Math.min(chaseTarget.y, CFG.courtH - CFG.playerR);
      cornerX = cornerX + (targetX - cornerX) * chaseBlend;
      cornerY = cornerY + (targetY - cornerY) * chaseBlend;
    } else if (ballCornerMatch && Number.isFinite(ball?.x) && Number.isFinite(ball?.y)) {
      cornerX = cornerX + (clamp(ball.x, left, right) - cornerX) * 0.35;
      cornerY = cornerY + (ball.y - cornerY) * 0.35;
    }

    const netTargetY = topSide
      ? Math.max(cornerY + 40, CFG.netY - netPad)
      : Math.min(cornerY - 40, CFG.netY + netPad);
    const rawX = midX - cornerX;
    const rawY = netTargetY - cornerY;
    const diagLenRaw = Math.hypot(rawX, rawY);
    let orientX = rawX;
    let orientY = rawY;
    if (diagLenRaw < EPS * 10) {
      orientX = hunter.side === 'L' ? -1 : 1;
      orientY = topSide ? 1 : -1;
    }
    const orientNorm = Math.hypot(orientX, orientY) || 1;
    orientX /= orientNorm;
    orientY /= orientNorm;
    const diagLen = Math.max(diagLenRaw, 1);
    const centreTargetX = cornerX + orientX * (diagLen * diagT);
    const centreTargetY = cornerY + orientY * (diagLen * diagT);

    cornerRef = {
      cornerX,
      cornerY,
      orientationX: orientX,
      orientationY: orientY,
      centreTargetX,
      centreTargetY,
      centreBlend: centreCornerBlend,
      diagLen
    };
  }

  if (dist < EPS) {
    vx = 0;
    vy = topSide ? -targetSep : targetSep;
    dist = Math.hypot(vx, vy);
  }

  const scale = clamp(targetSep / Math.max(dist, EPS), 0.65, 1.35);
  vx *= scale; vy *= scale; dist = Math.hypot(vx, vy);

  const incoming = isBallApproaching(ball, topSide);
  const effectiveIncoming = incoming || cornerMode;
  let alignDot = 0;
  if (ball) {
    let dirX = safeNum(ball.vx, 0);
    let dirY = safeNum(ball.vy, topSide ? -1 : 1);
    if (cornerRef) {
      dirX = cornerRef.orientationX;
      dirY = cornerRef.orientationY;
    } else if (!cornerMode && (!incoming || Math.hypot(dirX, dirY) < EPS * 10)){
      // fallback: use vector from ball to mid anchor on this half
      dirX = midX - safeNum(ball.x, midX);
      const refY = topSide ? (CFG.netY - 40) : (CFG.netY + 40);
      dirY = refY - safeNum(ball.y, refY);
    }
    const nDir = normalise(dirX, dirY);
    const nPair = normalise(vx, vy);
    alignDot = clamp(nDir.x * nPair.x + nDir.y * nPair.y, -1, 1);
    const misAlign = Math.max(0, 1 - alignDot);
    const blend = cornerMode
      ? clamp(misAlign * safeNum(cornerCfg.alignAggression, 0.85), 0, 0.95)
      : (effectiveIncoming ? clamp(misAlign * 0.55, 0, 0.85) : clamp(misAlign * 0.25, 0, 0.45));
    const blended = normalise(
      nPair.x * (1 - blend) + nDir.x * blend,
      nPair.y * (1 - blend) + nDir.y * blend
    );
    vx = blended.x * dist;
    vy = blended.y * dist;
    alignDot = clamp(nDir.x * blended.x + nDir.y * blended.y, -1, 1);
  } else if (cornerRef) {
    vx = cornerRef.orientationX * dist;
    vy = cornerRef.orientationY * dist;
    alignDot = 1;
  }

  // Blend pair centre toward structural mid to avoid drift
  const blendMid = effectiveIncoming ? 0.35 : 0.22;
  let centreX = (safeNum(hx, 0) + safeNum(cx, 0)) * 0.5;
  let centreY = (safeNum(hy, 0) + safeNum(cy, 0)) * 0.5;
  let centreTargetX = midX;
  let centreTargetY = midY;
  let centreBlend = blendMid;
  if (cornerRef) {
    centreTargetX = cornerRef.centreTargetX;
    centreTargetY = cornerRef.centreTargetY;
    centreBlend = cornerRef.centreBlend;
  }
  centreX += (centreTargetX - centreX) * centreBlend;
  centreY += (centreTargetY - centreY) * centreBlend;

  let hxNew = centreX + vx * 0.5;
  let hyNew = centreY + vy * 0.5;
  let cxNew = centreX - vx * 0.5;
  let cyNew = centreY - vy * 0.5;

  // Respect team lanes softly so partners don't switch halves unintentionally
  const laneSlack = safeNum(cfg?.laneBias?.crossSlack, 60) * 0.6;
  const midCourtX = CFG.courtW * 0.5;
  if (hunter.side === 'L') hxNew = Math.min(hxNew, midCourtX - laneSlack);
  if (hunter.side === 'R') hxNew = Math.max(hxNew, midCourtX + laneSlack);
  if (cover.side === 'L')  cxNew = Math.min(cxNew, midCourtX - laneSlack);
  if (cover.side === 'R')  cxNew = Math.max(cxNew, midCourtX + laneSlack);

  hxNew = clamp(hxNew, left, right);
  cxNew = clamp(cxNew, left, right);
  hyNew = topSide ? Math.min(hyNew, CFG.netY - CFG.netBuffer)
                  : Math.max(hyNew, CFG.netY + CFG.netBuffer);
  cyNew = topSide ? Math.min(cyNew, CFG.netY - CFG.netBuffer)
                  : Math.max(cyNew, CFG.netY + CFG.netBuffer);

  const distWarnLow  = Math.max(110, CFG.sepMin - 60);
  const distWarnHigh = CFG.sepMax + 40;
  const quality = computeQuality(dist, targetSep, distWarnLow, distWarnHigh, alignDot, incoming);

  if (!state._pairLinkQuality) state._pairLinkQuality = { top: { quality: 0.5 }, bottom: { quality: 0.5 } };
  state._pairLinkQuality[teamSide] = {
    quality,
    dist,
    targetSep,
    align: alignDot,
    incoming,
    updatedAt: state.t ?? state.tick ?? Date.now()
  };

  hunter._linkQuality = quality;
  cover._linkQuality = quality;

  return { hx: hxNew, hy: hyNew, cx: cxNew, cy: cyNew, quality, dist, align: alignDot };
}

function resolvePairIndices(state, teamSide){
  const fallbackTop = state?.teamTopIdxs || [0, 1];
  const fallbackBot = state?.teamBotIdxs || [2, 3];
  return teamSide === 'top' ? fallbackTop : fallbackBot;
}

function deriveSide(player, cfg){
  if (!player) return null;
  if (player.side) return player.side;
  const mid = safeNum(cfg?.courtW, 1000) * 0.5;
  const x = Number.isFinite(player.x) ? player.x : mid;
  return x <= mid ? 'L' : 'R';
}

function chooseRoles(state, cfg, teamSide, players, ball){
  const [A, C] = players;
  if (!A || !C) return { hunter: A, cover: C };
  const lock = state?.hunterLock?.[teamSide];
  const sideA = deriveSide(A, cfg);
  const sideC = deriveSide(C, cfg);

  let hunter = null;
  let cover = null;

  if (lock === sideA){ hunter = A; cover = C; }
  else if (lock === sideC){ hunter = C; cover = A; }

  if (!hunter) {
    if (A.role === 'hunter' || C.role === 'cover'){ hunter = A; cover = C; }
    else if (C.role === 'hunter' || A.role === 'cover'){ hunter = C; cover = A; }
  }

  if (!hunter){
    const bx = safeNum(ball?.x, safeNum(cfg?.courtW, 1000) * 0.5);
    const by = safeNum(ball?.y, safeNum(cfg?.courtH, 2000) * 0.5);
    const distA = Math.hypot(bx - safeNum(A?.x, bx), by - safeNum(A?.y, by));
    const distC = Math.hypot(bx - safeNum(C?.x, bx), by - safeNum(C?.y, by));
    hunter = distA <= distC ? A : C;
    cover = hunter === A ? C : A;
  }

  if (!cover) cover = hunter === A ? C : A;

  return { hunter, cover };
}

export function enforcePairLinkForTeam(state, cfg, teamSide, options = {}){
  if (!state || !cfg) return null;
  const players = state.players || [];
  const idxs = resolvePairIndices(state, teamSide);
  const teamIndices = players.map((p, idx) => (p && p.team === teamSide ? idx : null)).filter((v) => v != null);
  let idxA = idxs[0];
  let idxB = idxs[1];
  if (!Number.isInteger(idxA) || !players[idxA]) idxA = teamIndices[0];
  if (!Number.isInteger(idxB) || !players[idxB] || idxB === idxA) idxB = teamIndices.find((i) => i !== idxA);
  if (!Number.isInteger(idxA) || !Number.isInteger(idxB)) return null;
  const first = players[idxA];
  const second = players[idxB];
  if (!first || !second) return null;
  const ball = options.ball ?? state.ball ?? null;
  const { hunter, cover } = chooseRoles(state, cfg, teamSide, [first, second], ball);
  if (!hunter || !cover) return null;

  const useTargets = options.useTargets !== false;
  const hx0 = useTargets && Number.isFinite(hunter.tx) ? hunter.tx : hunter.x;
  const hy0 = useTargets && Number.isFinite(hunter.ty) ? hunter.ty : hunter.y;
  const cx0 = useTargets && Number.isFinite(cover.tx) ? cover.tx : cover.x;
  const cy0 = useTargets && Number.isFinite(cover.ty) ? cover.ty : cover.y;

  const res = enforcePairLinkTargets({
    hx: hx0,
    hy: hy0,
    cx: cx0,
    cy: cy0,
    topSide: teamSide === 'top',
    teamSide,
    cfg,
    state,
    hunter,
    cover,
    ball,
    mid: options.mid
  });

  if (!res) return null;

  const { hx, hy, cx, cy } = res;
  const updateRoles = options.updateRoleTargets !== false;
  const baseDeadband = Math.max(0, safeNum(cfg?.movement?.pairLinkDeadband, 4));
  const etaHot = Number.isFinite(ball?.etaToFloor)
    ? ball.etaToFloor < ((cfg?.decisions?.defense?.prepInterceptEtaS ?? 0.70) * 0.8)
    : false;
  const deadbandX = etaHot ? 0 : baseDeadband;
  const deadbandY = etaHot ? 0 : Math.max(1.5, baseDeadband * 1.25);
  const needUpdate = (cur, next, eps) => !Number.isFinite(cur) || Math.abs(next - cur) > eps;

  if (Number.isFinite(hx) && needUpdate(hunter.tx, hx, deadbandX)) {
    hunter.tx = hx;
    if (updateRoles && Number.isFinite(hunter._roleTx)) hunter._roleTx = hx;
  }
  if (Number.isFinite(hy) && needUpdate(hunter.ty, hy, deadbandY)) {
    hunter.ty = hy;
    if (updateRoles && Number.isFinite(hunter._roleTy)) hunter._roleTy = hy;
  }
  if (Number.isFinite(cx) && needUpdate(cover.tx, cx, deadbandX)) {
    cover.tx = cx;
    if (updateRoles && Number.isFinite(cover._roleTx)) cover._roleTx = cx;
  }
  if (Number.isFinite(cy) && needUpdate(cover.ty, cy, deadbandY)) {
    cover.ty = cy;
    if (updateRoles && Number.isFinite(cover._roleTy)) cover._roleTy = cy;
  }

  return res;
}
