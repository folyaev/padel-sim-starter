// src/logic/strategy/moveFrame.js
import { clamp } from "../../utils/math.js";
import { movePair as movePairCore } from "./movePair.js";
import { enforcePairLinkForTeam } from "./pairLink.js";
import { assignHunterCoverTargets } from "./roles.js";
import { separate } from "../../ai/movement/move.js";
import { decision, playerMove } from "../../utils/logger.js";

/**
 * Apply separation between both pairs multiple times for stability.
 * @param {object} state
 * @param {object} cfg
 * @param {number} times number of passes (default 2)
 */
function applySeparationPasses(state, cfg, times = 2){
  const P = state.players;
  const top = state?.teamTopIdxs || [0,1];
  const bot = state?.teamBotIdxs || [2,3];
  for (let i = 0; i < times; i++){
    separate(P[top[0]], P[top[1]], cfg);
    separate(P[bot[0]], P[bot[1]], cfg);
  }
}

/**
 * Final tiny nudge to ensure a minimal X-separation between partners in each pair.
 * Non-invasive: only adjusts target X (tx) if present, otherwise current X.
 */
function finalSeparationNudge(state, cfg){
  const P = state.players;
  const minSep = (cfg?.pairMinSep ?? Math.max(90, (cfg?.playerR ?? 22) * 3.5));
  const minGapY = (cfg?.coverage?.minGapY ?? 260);

  function nudgePair(iA, iB){
    const A = P[iA]; const B = P[iB];
    if (!A || !B) return;
    const ax = (A.tx ?? A.x); const bx = (B.tx ?? B.x);
    const dx = ax - bx; const adx = Math.abs(dx);
    if (adx < minSep){
      const push = 0.6 * (minSep - adx);
      if (dx >= 0){
        A.tx = ax + push; B.tx = bx - push;
      } else {
        A.tx = ax - push; B.tx = bx + push;
      }
    }

    const ay = (A.ty ?? A.y); const by = (B.ty ?? B.y);
    const dy = ay - by; const ady = Math.abs(dy);
    if (ady < minGapY){
      const pushY = 0.45 * (minGapY - ady);
      const dir = Math.sign(dy || ((A.team === 'top') ? -1 : 1));
      A.ty = ay + dir * pushY;
      B.ty = by - dir * pushY;
    }
  }

  const top = state?.teamTopIdxs || [0,1];
  const bot = state?.teamBotIdxs || [2,3];
  nudgePair(top[0], top[1]);
  nudgePair(bot[0], bot[1]);
}

/** Center X of the court */
function courtCenterX(cfg){
  return (cfg?.courtW ?? 1000) * 0.5;
}

function safeNum(v, d){ return Number.isFinite(v) ? v : d; }
function safeCfg(cfg){
  return {
    courtW: safeNum(cfg?.courtW, 1000),
    courtH: safeNum(cfg?.courtH, 2000),
    sideMargin: safeNum(cfg?.sideMargin, 40),
    playerR: safeNum(cfg?.playerR, 22)
  };
}
function getPairIdx(state, isTop){
  const top = state?.teamTopIdxs || [0,1];
  const bot = state?.teamBotIdxs || [2,3];
  return isTop ? top : bot;
}

// --- Role lock helpers for hunter selection ---
function ensureRoleLockContainers(state){
  state._roleLock = state._roleLock || { top:{t:0,side:null}, bot:{t:0,side:null} };
  state.hunterLock = state.hunterLock || { top:null, bottom:null };
}

function lockHunterForTeam(state, teamKey, side, frames){
  ensureRoleLockContainers(state);
  const slot = state._roleLock[teamKey];
  slot.side = side;
  slot.t = Math.max(slot.t|0, frames|0);
  state.hunterLock[teamKey] = side; // expose for roles.js
}

function tickRoleLocks(state){
  ensureRoleLockContainers(state);
  for (const k of ['top','bot']){
    const slot = state._roleLock[k];
    slot.t = Math.max(0, (slot.t|0) - 1);
    if (slot.t === 0){
      slot.side = null; // keep hunterLock value; roles.js may fallback when needed
    }
  }
}

/**
 * Pull defending pair slightly toward midline when ball is near a side.
 * Softens overcommitment to the wall and reduces pair "sticking".
 */
function cornerAttackMidPriorityAdjust(state, cfg, B, isTopBall){
  const P = state.players; if (!P) return;
  const centerX = courtCenterX(cfg);
  const sideZone = cfg?.defense?.cornerZone ?? 120;
  const nearSide = (B.x < (cfg.sideMargin + sideZone)) || (B.x > (cfg.courtW - cfg.sideMargin - sideZone));
  if (!nearSide) return;

  const idx = getPairIdx(state, isTopBall);
  const A = P[idx[0]], C = P[idx[1]]; if (!A || !C) return;
  const pull = cfg?.defense?.cornerMidPull ?? 22;
  // Nudge the one farther from center more strongly
  const aDx = Math.abs((A.tx ?? A.x) - centerX);
  const cDx = Math.abs((C.tx ?? C.x) - centerX);
  if (aDx >= cDx){
    A.tx = (A.tx ?? A.x) + ((A.x < centerX) ? pull : -pull);
  } else {
    C.tx = (C.tx ?? C.x) + ((C.x < centerX) ? pull : -pull);
  }
}

/**
 * Keep one defender latched near middle to avoid both collapsing to one lane.
 * Works only while defending (ball on this half).
 */
function coverMiddleLatchAdjust(state, cfg, isTopBall){
  const P = state.players; if (!P) return;
  const centerX = courtCenterX(cfg);
  const latchRadius = cfg?.defense?.coverMiddleLatchRadius ?? 140;
  const idx = getPairIdx(state, isTopBall);
  const A = P[idx[0]], C = P[idx[1]]; if (!A || !C) return;

  // Do NOT center‑latch during receive half‑first hold or while awaiting first bounce
  const team = isTopBall ? 'top' : 'bottom';
  const inReceiveHold = (state.halfFirstHold && (state.halfFirstHold[team]||0) > 0) || (state.awaitLandingTeam === team);
  if (inReceiveHold) return;

  // Choose the closer-to-center player as provisional "cover"
  const aDx = Math.abs((A.tx ?? A.x) - centerX);
  const cDx = Math.abs((C.tx ?? C.x) - centerX);
  const cover = (aDx <= cDx) ? A : C;
  const cx = cover.tx ?? cover.x;
  if (Math.abs(cx - centerX) > latchRadius){
    // pull halfway toward the boundary of latch radius
    const dir = (cx < centerX) ? 1 : -1;
    const target = centerX + dir * latchRadius;
    cover.tx = 0.5 * cx + 0.5 * target;
  }
}

/**
 * Extra midline discipline while defending: if both targets drift to same side,
 * gently spread them across the midline (pre-separation pass helper).
 */
function extraMidlineDisciplineAdjust(state, cfg, isTopBall){
  const P = state.players; if (!P) return;
  const centerX = courtCenterX(cfg);
  const idx = getPairIdx(state, isTopBall);
  const A = P[idx[0]], C = P[idx[1]]; if (!A || !C) return;

  const ax = A.tx ?? A.x; const cx = C.tx ?? C.x;
  // both to left
  if (ax < centerX && cx < centerX){
    const delta = (cfg?.defense?.midlineSpread ?? 18);
    // push farther one more
    if (ax <= cx){
      A.tx = ax - delta; C.tx = cx + delta;
    } else {
      A.tx = ax + delta; C.tx = cx - delta;
    }
  }
  // both to right
  if (ax > centerX && cx > centerX){
    const delta = (cfg?.defense?.midlineSpread ?? 18);
    if (ax >= cx){
      A.tx = ax + delta; C.tx = cx - delta;
    } else {
      A.tx = ax - delta; C.tx = cx + delta;
    }
  }
}

/** Y of the net */
function netY(cfg){
  return (cfg?.courtH ?? 2000) * 0.5;
}

/**
 * Small forward micro-step for defenders when a fast ball heads to their back glass.
 * Uses net direction so it works for both top and bottom pairs without sign mistakes.
 */
function backGlassMicroStep(state, cfg, B, isTopBall){
  const P = state.players; if (!P) return;
  const ny = netY(cfg);
  const idx = getPairIdx(state, isTopBall);
  const A = P[idx[0]], C = P[idx[1]]; if (!A || !C) return;

  // Ball is on defending half and moving toward the back wall of that half
  const onDefHalf = isTopBall ? (B.y < ny) : (B.y > ny);
  const towardBack = isTopBall ? (B.vy < 0) : (B.vy > 0);
  if (!onDefHalf || !towardBack) return;

  const speedY = Math.abs(B.vy);
  const minVy = cfg?.defense?.backGlassVyMin ?? 2.2; // trigger only if ball is brisk
  if (speedY < minVy) return;

  const step = cfg?.defense?.backGlassMicroStep ?? 10;
  const dirA = Math.sign(ny - A.y); // +1 means towards net for this player
  const dirC = Math.sign(ny - C.y);

  // Only adjust target Y if present to avoid fighting with current velocity integrator
  if (A.ty == null) A.ty = A.y;
  if (C.ty == null) C.ty = C.y;
  A.ty += dirA * step;
  C.ty += dirC * step;
}

/**
 * Gentle lob insurance: when ball is approaching defender back zone,
 * push both a bit toward center X and deepen cover by a small Y shift.
 */
function lobInsuranceAdjust(state, cfg, B, isTopBall){
  const P = state.players; if (!P) return;
  const ny = netY(cfg);
  const idx = getPairIdx(state, isTopBall);
  const A = P[idx[0]], C = P[idx[1]]; if (!A || !C) return;

  // Estimate defender back Y for current half
  const backY = isTopBall ? (cfg?.topBackY ?? (cfg?.sideMargin ?? 40))
                          : (cfg?.botBackY ?? ((cfg?.courtH ?? 2000) - (cfg?.sideMargin ?? 40)));
  const distToBack = Math.abs(B.y - backY);
  const nearBack = distToBack < (cfg?.defense?.lobBackZone ?? 220);
  const movingTowardBack = isTopBall ? (B.vy < 0) : (B.vy > 0);
  if (!(nearBack && movingTowardBack)) return;

  const centerX = courtCenterX(cfg);
  const pullCenter = cfg?.defense?.lobCenterPull ?? 14;
  const deepen = cfg?.defense?.lobDeepen ?? 24;

  // Nudge both toward center X a bit
  for (const p of [A,C]){
    const px = p.tx ?? p.x;
    p.tx = px + ((px < centerX) ? pullCenter : -pullCenter);
  }

  // Deepen the one currently closer to net (acts like cover fallback)
  const netDistA = Math.abs((A.y) - ny);
  const netDistC = Math.abs((C.y) - ny);
  const deepenPlayer = (netDistA < netDistC) ? A : C;
  if (deepenPlayer.ty == null) deepenPlayer.ty = deepenPlayer.y;
  // deepen = move away from net toward back glass
  deepenPlayer.ty += (isTopBall ? -deepen : deepen);
}

function snapshotPair(state, indices){
  const P = state.players;
  return indices.map(i => {
    const p = state.players[i];
    return p ? { i, x:p.x, y:p.y, tx:p.tx, ty:p.ty } : { i, x:NaN, y:NaN, tx:NaN, ty:NaN };
  });
}

function logPairDelta(state, label, before, after){
  for (let k=0; k<before.length; k++){
    const b = before[k];
    const a = after[k];
    const from = { x: b.tx ?? b.x, y: b.ty ?? b.y };
    const to   = { x: a.tx ?? a.x, y: a.ty ?? a.y };
    if (from.x !== to.x || from.y !== to.y){
      playerMove(state, `P${a.i}`, label, from, to, { via: label });
    }
  }
}

// --- Intercept latch: give hunter a hard target when the ball is imminently reachable
function interceptLatchAdjust(state, cfg, B, isTopBall){
  const P = state.players; if (!P) return {locked:false};
  // feature flag: disable intercept logic when turned off in config
  if (!cfg?.ai?.intercept?.enabled) return { locked:false };
  const idx = getPairIdx(state, isTopBall);
  const A = P[idx[0]], C = P[idx[1]]; if (!A || !C) return {locked:false};

  const tH  = cfg?.ai?.intercept?.horizon ?? 0.55;
  const dtp = cfg?.ai?.intercept?.probeDt ?? 0.03;
  const maxDx = cfg?.ai?.intercept?.maxDx ?? 420;
  const maxDy = cfg?.ai?.intercept?.maxDy ?? 520;
  const ny  = netY(cfg);
  const topHalf = isTopBall;

  let best = null; // { x,y,t,score, plIndex }

  function tryPlayer(pl, plIndex){
    for (let t=0; t<=tH; t+=dtp){
      const px = B.x + B.vx*t;
      const py = B.y + B.vy*t;
      const onOurHalf = topHalf ? (py < ny) : (py > ny);
      if (!onOurHalf) continue;
      const baseX = pl.tx ?? pl.x;
      const baseY = pl.ty ?? pl.y;
      const dx = px - baseX;
      const dy = py - baseY;
      if (Math.abs(dx) > maxDx || Math.abs(dy) > maxDy) continue;
      // Prefer closer and sooner intercepts
      const score = Math.abs(dy) + 0.5*Math.abs(dx) + t*20;
      if (!best || score < best.score){
        best = { x:px, y:py, t, score, plIndex };
      }
    }
  }

  tryPlayer(A, idx[0]);
  tryPlayer(C, idx[1]);

  if (!best) return {locked:false};

  // Choose real hunter by proximity to the chosen intercept target
  const hunterIndex = best.plIndex;
  const coverIndex = (hunterIndex === idx[0]) ? idx[1] : idx[0];
  const H = P[hunterIndex];
  const Cover = P[coverIndex];

  // Lock hunter to intercept target; gently bias cover toward center
  H.tx = best.x; H.ty = best.y;
  const centerX = courtCenterX(cfg);
  Cover.tx = (Cover.tx ?? Cover.x) + ((Cover.x < centerX) ? 20 : -20);

  // Mark that we should skip separation for this pair this frame
  state._skipSeparationForPair = state._skipSeparationForPair || { top:false, bot:false };
  if (isTopBall) state._skipSeparationForPair.top = true; else state._skipSeparationForPair.bot = true;

  decision(state, "interceptLatchAdjust", {
    reason: { horizon:tH, probeDt:dtp, maxDx, maxDy },
    target: { x: best.x, y: best.y, t: best.t },
    hunterIndex
  });
  // persist target for cooldown frames
  const key = isTopBall ? 'top' : 'bot';
  state._interceptInfo = state._interceptInfo || { top:null, bot:null };
  state._interceptInfo[key] = { index: hunterIndex, x: best.x, y: best.y, t: best.t };
  return {locked:true, target:best, hunterIndex};
}

/**
 * Orchestrates per-frame movement of both pairs:
 * - assigns hunter/cover roles
 * - moves pair towards predictive X
 * - applies separation twice for spacing
 */
export function applyMoveFrame(state, cfg, B, dt, predX, isTopBall){
  const P = state.players;
  const CFG = safeCfg(cfg);

  // Initialize role lock containers and previous-half tracking
  ensureRoleLockContainers(state);
  state._prevIsTopBall = (state._prevIsTopBall === undefined) ? isTopBall : state._prevIsTopBall;

  const cdKey = isTopBall ? 'top' : 'bot';
  const interceptEnabled = !!cfg?.ai?.intercept?.enabled;
  let latchActive = false;
  let info = null;
  if (interceptEnabled) {
    // Evaluate intercept early and persist it for a few frames (cooldown)
    const latchNow = interceptLatchAdjust(state, cfg, B, isTopBall);
    const cdFrames = cfg?.ai?.intercept?.cooldownFrames ?? 6;
    state._interceptCooldown = state._interceptCooldown || { top:0, bot:0 };
    if (latchNow.locked) state._interceptCooldown[cdKey] = cdFrames;
    // Mirror intercept to hunter role lock for a short window
    if (latchNow.locked){
      const teamKey = isTopBall ? 'top' : 'bot';
      const idxFromInfo = latchNow.hunterIndex;
      const side = (state.players[idxFromInfo]?.side) || ((idxFromInfo % 2) ? 'R' : 'L');
      const minFrames = Math.max((cfg?.ai?.intercept?.cooldownFrames ?? 6) + 6, ((cfg?.ai?.hunterLockTFrames ?? 48) * 0.25)|0);
      lockHunterForTeam(state, teamKey, side, minFrames);
      decision(state, 'roleLock:intercept', { team:teamKey, side, frames:minFrames });
    }
    latchActive = (state._interceptCooldown[cdKey]||0) > 0;
    if (latchActive) state._interceptCooldown[cdKey]--;
    info = (state._interceptInfo || {})[cdKey] || null;
  } else {
    // ensure cooldown/info cleared when disabled
    if (state._interceptCooldown) state._interceptCooldown[cdKey] = 0;
    if (state._interceptInfo) state._interceptInfo[cdKey] = null;
  }

  // Set a hunter role lock when the ball enters a defending half
  const justCrossed = (state._prevIsTopBall !== isTopBall);
  if (justCrossed){
    const defTeam = isTopBall ? 'top' : 'bot';
    const pairIdx = getPairIdx(state, isTopBall);
    const midX = courtCenterX(cfg);
    const centerSlack = (cfg?.ai?.centerCorridor ?? 70);
    // pick left/right indices by player.side, fallback by position
    let iL = pairIdx[0], iR = pairIdx[1];
    if (state.players[pairIdx[0]].side === 'R' || state.players[pairIdx[1]].side === 'L'){
      for (const i of pairIdx){
        if (state.players[i].side === 'L') iL = i;
        if (state.players[i].side === 'R') iR = i;
      }
    }
    let side;
    if (Math.abs(B.x - midX) <= centerSlack){
      side = (cfg?.ai?.centerOwner ?? 'L');
    } else {
      const predX = clamp(
        B.x + B.vx*0.15,
        CFG.sideMargin + CFG.playerR,
        CFG.courtW - (CFG.sideMargin + CFG.playerR)
      );
      const Lp = state.players[iL], Rp = state.players[iR];
      const dL = Math.hypot((predX - (Lp.tx ?? Lp.x)), (B.y - (Lp.ty ?? Lp.y)));
      const dR = Math.hypot((predX - (Rp.tx ?? Rp.x)), (B.y - (Rp.ty ?? Rp.y)));
      side = (dL <= dR) ? 'L' : 'R';
    }
    const frames = (cfg?.ai?.hunterLockTFrames ?? 48); // ~0.8s @60fps
    lockHunterForTeam(state, defTeam, side, frames);
    decision(state, 'roleLock:newHalf', { team:defTeam, side, frames, centerSlack });
  }

  assignHunterCoverTargets(state, cfg, B);

  const movePair = (indices, targetX, topSide) =>
    movePairCore(state, cfg, B, dt, indices, targetX, topSide);

  const topIdx = getPairIdx(state, true);
  const botIdx = getPairIdx(state, false);

  const snapTopBefore = snapshotPair(state, topIdx);
  const snapBotBefore = snapshotPair(state, botIdx);

  // Opposite pair always drifts
  const predXOpp = clamp(
    B.x + B.vx*0.35,
    CFG.sideMargin + CFG.playerR,
    CFG.courtW - (CFG.sideMargin + CFG.playerR)
  );
  movePair(isTopBall?botIdx:topIdx, predXOpp, !isTopBall);

  // Defending pair: run movePair to keep inertia/steering, but preserve hunter's latched target when active
  if (!(interceptEnabled && latchActive && info)){
    movePair(isTopBall?topIdx:botIdx, predX, isTopBall);
  } else {
    const pairIdx = isTopBall ? topIdx : botIdx;
    const H = P[info.index];
    const keep = { x: info.x, y: info.y };
    // Ensure hunter has a target to preserve
    if (H){ H.tx = H.tx ?? H.x; H.ty = H.ty ?? H.y; }
    // Run movePair (may try to overwrite targets)
    const steerX = clamp(
      info.x,
      CFG.sideMargin + CFG.playerR,
      CFG.courtW - (CFG.sideMargin + CFG.playerR)
    );
    movePair(pairIdx, steerX, isTopBall);
    // Restore hunter's latched target so drift/discipline won't pull him off
    if (H){ H.tx = keep.x; H.ty = keep.y; }
    // Small direct dash toward intercept to ensure he actually goes, not just "looks"
    if (H){
      const dashGain = cfg?.ai?.intercept?.dashGain ?? 0.18; // fraction toward target per frame
      const maxStep  = cfg?.ai?.intercept?.dashMaxStep ?? 36; // px per frame cap
      const dx = keep.x - H.x;
      const dy = keep.y - H.y;
      const dist = Math.hypot(dx, dy) || 1;
      const step = Math.min(maxStep, dist * dashGain);
      H.x += (dx / dist) * step;
      H.y += (dy / dist) * step;
    }
    // Light center bias for cover (the other player in the pair)
    const coverIndex = (info.index === pairIdx[0]) ? pairIdx[1] : pairIdx[0];
    const Cover = P[coverIndex];
    const cx = courtCenterX(cfg);
    if (Cover){ Cover.tx = (Cover.tx ?? Cover.x) + ((Cover.x < cx) ? 10 : -10); }
  }

  const snapTopAfterMove = snapshotPair(state, topIdx);
  const snapBotAfterMove = snapshotPair(state, botIdx);
  logPairDelta(state, "movePair", snapTopBefore, snapTopAfterMove);
  logPairDelta(state, "movePair", snapBotBefore, snapBotAfterMove);

  // Defensive discipline before separation (with logs)
  if (!(interceptEnabled && latchActive)) {
    const legacyDiscipline = !!cfg?.movement?.legacyDiscipline;
    if (legacyDiscipline){
      {
        const before = snapshotPair(state, isTopBall?topIdx:botIdx);
        cornerAttackMidPriorityAdjust(state, cfg, B, isTopBall);
        const after = snapshotPair(state, isTopBall?topIdx:botIdx);
        decision(state, "cornerAttackMidPriorityAdjust", {
          reason: {
            sideZone: cfg?.defense?.cornerZone ?? 120,
            pull: cfg?.defense?.cornerMidPull ?? 22,
            courtW: cfg.courtW,
          },
          before, after,
        });
      }
      {
        const before = snapshotPair(state, isTopBall?topIdx:botIdx);
        coverMiddleLatchAdjust(state, cfg, isTopBall);
        const after = snapshotPair(state, isTopBall?topIdx:botIdx);
        decision(state, "coverMiddleLatchAdjust", {
          reason: { latchRadius: cfg?.defense?.coverMiddleLatchRadius ?? 140 },
          before, after,
        });
      }
      {
        const before = snapshotPair(state, isTopBall?topIdx:botIdx);
        extraMidlineDisciplineAdjust(state, cfg, isTopBall);
        const after = snapshotPair(state, isTopBall?topIdx:botIdx);
        decision(state, "extraMidlineDisciplineAdjust", {
          reason: { midlineSpread: cfg?.defense?.midlineSpread ?? 18 },
          before, after,
        });
      }
    }
    {
      const before = snapshotPair(state, isTopBall?topIdx:botIdx);
      backGlassMicroStep(state, cfg, B, isTopBall);
      const after = snapshotPair(state, isTopBall?topIdx:botIdx);
      decision(state, "backGlassMicroStep", {
        reason: { minVy: cfg?.defense?.backGlassVyMin ?? 2.2, step: cfg?.defense?.backGlassMicroStep ?? 10 },
        before, after,
      });
    }
    {
      const before = snapshotPair(state, isTopBall?topIdx:botIdx);
      lobInsuranceAdjust(state, cfg, B, isTopBall);
      const after = snapshotPair(state, isTopBall?topIdx:botIdx);
      decision(state, "lobInsuranceAdjust", {
        reason: {
          lobBackZone: cfg?.defense?.lobBackZone ?? 220,
          lobCenterPull: cfg?.defense?.lobCenterPull ?? 14,
          lobDeepen: cfg?.defense?.lobDeepen ?? 24,
        },
        before, after,
      });
    }
  } else {
    decision(state, "disciplineSkipped", { reason: "interceptLatched" });
  }

  // Separation passes (twice for stability), but skip if intercept latched
  const skipTop = state._skipSeparationForPair?.top;
  const skipBot = state._skipSeparationForPair?.bot;
  const sepPasses = 2;

  if (!skipTop && !skipBot){
    applySeparationPasses(state, cfg, sepPasses);
    finalSeparationNudge(state, cfg);
  } else {
    if (!skipTop){
      separate(state.players[0], state.players[1], cfg);
      separate(state.players[0], state.players[1], cfg);
    }
    if (!skipBot){
      separate(state.players[2], state.players[3], cfg);
      separate(state.players[2], state.players[3], cfg);
    }
    finalSeparationNudge(state, cfg);
  }

  state._skipSeparationForPair = { top:false, bot:false };
  if (state._interceptCooldown){
    state._interceptCooldown.top = Math.max(0, state._interceptCooldown.top|0);
    state._interceptCooldown.bot = Math.max(0, state._interceptCooldown.bot|0);
  }

  // Clear intercept info when cooldown ends
  if (interceptEnabled && !((state._interceptCooldown||{})[cdKey] > 0)){
    if (state._interceptInfo){ state._interceptInfo[cdKey] = null; }
  }

  // tick down role locks and remember half for next frame
  tickRoleLocks(state);
  state._prevIsTopBall = isTopBall;

  enforcePairLinkForTeam(state, cfg, 'top', { ball: B });
  enforcePairLinkForTeam(state, cfg, 'bottom', { ball: B });

  {
    const afterTop = snapshotPair(state, topIdx);
    const afterBot = snapshotPair(state, botIdx);
    const topAx = afterTop[0].tx ?? afterTop[0].x;
    const topBx = afterTop[1].tx ?? afterTop[1].x;
    const botAx = afterBot[0].tx ?? afterBot[0].x;
    const botBx = afterBot[1].tx ?? afterBot[1].x;
    const topDistX = Math.abs(topAx - topBx);
    const botDistX = Math.abs(botAx - botBx);
    decision(state, "separation", {
      reason: { passes: sepPasses, minSep: cfg?.pairMinSep ?? Math.max(90, (cfg?.playerR ?? 22) * 3.5) },
      top: { before: snapTopBefore, after: afterTop, distX: topDistX },
      bot: { before: snapBotBefore, after: afterBot, distX: botDistX },
    });
  }
}
