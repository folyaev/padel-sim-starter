// src/logic/strategy/roles.js
// Assign per-tick targets for Hunter and Cover on each team.
// Extracted from PadelLivelyRallyV121.jsx with behaviour preserved.
import { clamp, lerp } from "../../utils/math.js";
import { calculateCoverPosition, laneDisciplineAdjust, midlineCooldownAdjust } from "./cover.js";
import { enforcePairLinkForTeam } from "./pairLink.js";
import { canCleanVolley, predictAfterCornerBounce, predictAfterSideBounce, predictAfterBackBounce, approachPocketFor as glassPocketFor } from "../../ai/prediction/glass.js";
import { strikePocketFor } from "../../ai/aim/strikePocket.js";
import { logEvent } from "../../utils/logger.js";

function safeNum(v, d){ return Number.isFinite(v) ? v : d; }
function safeCfg(cfg){
  return {
    courtW: safeNum(cfg?.courtW, 1000),
    courtH: safeNum(cfg?.courtH, 2000),
    netY:   safeNum(cfg?.netY, (safeNum(cfg?.courtH, 2000)*0.5)),
    sideMargin: safeNum(cfg?.sideMargin, 40),
    playerR:    safeNum(cfg?.playerR, 22),
    netBuffer:  safeNum(cfg?.netBuffer, 110),
    coverage:   cfg?.coverage || {},
    laneBias:   cfg?.laneBias || { crossSlack: 70 },
    backNearDist: safeNum(cfg?.backNearDist, 360),
    backPredictMul: safeNum(cfg?.backPredictMul, 0.65),
    ai: cfg?.ai || {}
  };
}

const FOCUS_PRIORITY = {
  press: 5,
  attack: 4,
  rescue: 4,
  support: 3,
  center: 3,
  defend: 2,
  shield: 2,
  recover: 1,
  neutral: 0
};
function getPairIdx(state, isTop){
  const top = state?.teamTopIdxs || [0,1];
  const bot = state?.teamBotIdxs || [2,3];
  return isTop ? top : bot;
}

export function assignHunterCoverTargets(state, cfg, B){
  const CFG = safeCfg(cfg);
  const movementCfg = cfg?.movement || {};
  const focusHoldFrames = Number.isFinite(movementCfg.focusHoldFrames) ? movementCfg.focusHoldFrames : 36;
  const roleBlend = clamp(Number.isFinite(movementCfg.roleBlend) ? movementCfg.roleBlend : 0.38, 0.05, 0.9);
  const roleDeadband = Number.isFinite(movementCfg.roleDeadband) ? Math.max(0, movementCfg.roleDeadband) : 2.6;
  const roleMaxStep = Number.isFinite(movementCfg.roleMaxStep) ? Math.max(4, movementCfg.roleMaxStep) : 26;
  const roleUpdateInterval = Number.isFinite(movementCfg.roleUpdateInterval) ? Math.max(1, movementCfg.roleUpdateInterval) : 6;
  const frameNow = Math.floor(state?.t ?? state?.tick ?? state?.frame ?? 0);

  function clearExpiredFocus(player){
    if (!player) return;
    if ((player._focusUntil ?? -Infinity) <= frameNow){
      player._focusPriority = -Infinity;
    }
  }

  function commitFocus(player, focus){
    if (!player) return;
    const priority = FOCUS_PRIORITY[focus] ?? 1;
    const currentPriority = player._focusPriority ?? -Infinity;
    const currentUntil = player._focusUntil ?? -Infinity;
    if (player.focus === focus){
      player._focusPriority = priority;
      player._focusUntil = frameNow + focusHoldFrames;
      return;
    }
    if (currentUntil > frameNow && currentPriority > priority){
      return;
    }
    player.focus = focus;
    player._focusPriority = priority;
    player._focusUntil = frameNow + focusHoldFrames;
  }

  function applyRoleTarget(player, x, y, opts={}){
    if (!player) return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    let immediate = !!opts.immediate;
    const blend = clamp(Number.isFinite(opts.blend) ? opts.blend : roleBlend, 0.05, 0.95);
    const deadband = Number.isFinite(opts.deadband) ? Math.max(0, opts.deadband) : roleDeadband;
    const maxStep = Number.isFinite(opts.maxStep) ? Math.max(1, opts.maxStep) : roleMaxStep;
    const minInterval = Number.isFinite(opts.interval) ? Math.max(1, opts.interval) : roleUpdateInterval;
    const prevX = Number.isFinite(player._roleTx) ? player._roleTx : (Number.isFinite(player.tx) ? player.tx : player.x);
    const prevY = Number.isFinite(player._roleTy) ? player._roleTy : (Number.isFinite(player.ty) ? player.ty : player.y);
    if (!Number.isFinite(prevX) || !Number.isFinite(prevY)) immediate = true;

    if (immediate){
      player.tx = x;
      player.ty = y;
      player._roleTx = x;
      player._roleTy = y;
      player._roleUpdateFrame = frameNow;
      return;
    }

    const deltaX = x - prevX;
    const deltaY = y - prevY;
    const deltaDist = Math.hypot(deltaX, deltaY);
    const lastFrame = player._roleUpdateFrame ?? -Infinity;
    if ((frameNow - lastFrame) < minInterval && deltaDist <= deadband * 3){
      return;
    }
    if (deltaDist <= deadband){
      player.tx = prevX;
      player.ty = prevY;
      player._roleTx = prevX;
      player._roleTy = prevY;
      return;
    }

    let targetX = prevX + deltaX * blend;
    let targetY = prevY + deltaY * blend;
    const stepX = targetX - prevX;
    const stepY = targetY - prevY;
    const stepDist = Math.hypot(stepX, stepY);
    if (stepDist > maxStep){
      const scale = maxStep / stepDist;
      targetX = prevX + stepX * scale;
      targetY = prevY + stepY * scale;
    }

    player._roleTx = targetX;
    player._roleTy = targetY;
    player.tx = targetX;
    player.ty = targetY;
    player._roleUpdateFrame = frameNow;
  }

  function lineXAtY(x1, y1, x2, y2, yTarget){
    if (y2 === y1) return (x1 + x2) * 0.5;
    const dy = y2 - y1;
    const t = (yTarget - y1) / dy;
    const tt = Math.max(0, Math.min(1, t));
    return x1 + (x2 - x1) * tt;
  }

  function computePredX(isTopBall){
    const defendY = isTopBall ? (CFG.netY-210) : (CFG.netY+210);
    const vy = safeNum(B.vy, 0);
    const by = safeNum(B.y, CFG.netY);
    const baseT = Math.max(0.001, Math.abs(defendY - by) / Math.max(0.01, Math.abs(vy)));
    const backDist = isTopBall ? by : (CFG.courtH - by);
    const tDef = baseT * (backDist < CFG.backNearDist ? CFG.backPredictMul : 1.0);
    let predX;
    const headingToBack = (isTopBall && vy < 0) || (!isTopBall && vy > 0);
    if(headingToBack && backDist < (CFG.backNearDist*1.6)){
      const post = (CFG.ai?.anticipateCorner) ? predictAfterCornerBounce(B, cfg) : predictAfterBackBounce(B, cfg);
      predX = clamp(post.x, CFG.sideMargin+CFG.playerR, CFG.courtW - (CFG.sideMargin+CFG.playerR));
    } else {
      predX = clamp(safeNum(B.x, CFG.courtW*0.5) + safeNum(B.vx,0) * tDef, CFG.sideMargin+CFG.playerR, CFG.courtW - (CFG.sideMargin+CFG.playerR));
    }
    if(CFG.ai?.anticipateSide){
      const nearLeft  = safeNum(B.x,0) < (CFG.sideMargin + CFG.playerR + (CFG.ai.sideNearDist||140));
      const nearRight = safeNum(B.x,CFG.courtW) > (CFG.courtW - (CFG.sideMargin + CFG.playerR + (CFG.ai.sideNearDist||140)));
      const fastLat   = Math.abs(safeNum(B.vx,0)) > (CFG.ai.sideMinVx||4.0);
      if(fastLat && ((nearLeft && B.vx<0) || (nearRight && B.vx>0))){
        const postS = predictAfterSideBounce(B, cfg);
        predX = clamp(postS.x, CFG.sideMargin+CFG.playerR, CFG.courtW - (CFG.sideMargin+CFG.playerR));
      }
    }
    return predX;
  }

  function assignForTeam(topSide){
    const teamKey = topSide ? 'top' : 'bottom';
    const pair = getPairIdx(state, topSide);
    const iL = pair.find(i => state.players[i] && state.players[i].side==='L');
    const iR = pair.find(i => state.players[i] && state.players[i].side==='R');
    if (iL==null || iR==null) return;

    const isTopBall = safeNum(B.y, CFG.netY) < CFG.netY;
    const midX = CFG.courtW * 0.5;
    let lock = state.hunterLock?.[teamKey];
    if (lock !== 'L' && lock !== 'R') {
      const centerSlack = (CFG?.ai?.centerCorridor ?? 70);
      if (Math.abs(B.x - midX) <= centerSlack){
        lock = (CFG?.ai?.centerOwner ?? 'L');
      } else {
        lock = (B.x < midX ? 'L' : 'R');
      }
    }
    const hunterIdx = (lock==='L') ? iL : iR;
    const coverIdx  = (lock==='L') ? iR : iL;

    const hunter = state.players[hunterIdx];
    const cover  = state.players[coverIdx];

    clearExpiredFocus(hunter);
    clearExpiredFocus(cover);
    if (hunter) hunter.half = teamKey;
    if (cover) cover.half = teamKey;

    const callCtx = state.callout?.[teamKey] || null;
    const callType = callCtx?.type || null;
    const callPayload = callCtx?.payload || {};
    const callAim = callPayload.aim || null;
    const callTargetSide = callPayload.targetSide || callPayload.side || null;

    const awaitingServe = state.awaitLandingTeam === teamKey;
    const weHaveBall = state.lastHitterTeam === teamKey;
    const baseSidePad = cfg?.decisions?.receive?.sidePad ?? 100;
    const baseBackPad = cfg?.decisions?.receive?.backPad ?? 120;
    const serveSidePad = cfg?.receive?.serveSidePad ?? Math.max(60, baseSidePad * 0.55);
    const serveBackPad = cfg?.receive?.serveBackPad ?? Math.max(50, baseBackPad * 0.55);
    const chaseSidePad = awaitingServe ? serveSidePad : baseSidePad;
    const chaseBackPad = awaitingServe ? serveBackPad : baseBackPad;
    const sideBase = CFG.sideMargin + CFG.playerR;
    if (awaitingServe){
      if (!state.forceChaseCurrent) state.forceChaseCurrent = { top:0, bottom:0 };
      state.forceChaseCurrent[teamKey] = Math.max(state.forceChaseCurrent[teamKey]||0, 1.25);
    }

    const ballVy = safeNum(B.vy, 0);
    const ballHeadingToBack = topSide ? (ballVy < 0 && isTopBall) : (ballVy > 0 && !isTopBall);
    let chaseTarget = state.glassChaseTarget?.[teamKey] || null;
    let chaseActive = false;
    const simT = state.t ?? 0;
    if (chaseTarget){
      if (Number.isFinite(chaseTarget.until) && simT > chaseTarget.until){
        state.glassChaseTarget[teamKey] = null;
        chaseTarget = null;
      } else {
        chaseActive = true;
      }
    }
    if (weHaveBall && chaseActive && !ballHeadingToBack){
      state.glassChaseTarget[teamKey] = null;
      chaseTarget = null;
      chaseActive = false;
    }

    let hunterFocus = weHaveBall ? 'attack' : 'defend';
    if (awaitingServe) hunterFocus = 'recover';
    if (chaseActive) hunterFocus = 'rescue';
    if (callType === 'mine_up' || callType === 'both_up') hunterFocus = 'press';
    commitFocus(hunter, hunterFocus);

    let coverFocus = weHaveBall ? 'support' : 'shield';
    if (awaitingServe) coverFocus = 'recover';
    if (callType === 'mine_up' || callType === 'both_up') coverFocus = 'press';
    if (!weHaveBall && Math.abs(safeNum(B.x, midX) - midX) < ((cfg?.ai?.centerCorridor ?? 70) * 0.6)) coverFocus = 'center';
    if (chaseActive && !weHaveBall) coverFocus = 'rescue';
    commitFocus(cover, coverFocus);
    if (cover) cover.centerLane = coverFocus === 'center';
    if (hunter) hunter.focusSide = lock;
    if (cover) cover.focusSide = lock === 'L' ? 'R' : 'L';

    const predX = computePredX(isTopBall);

    const defaultHy = topSide
      ? CFG.netY - (cfg.defendNetOffset ?? 210)
      : CFG.netY + (cfg.defendNetOffset ?? 210);

    // Hunter decision
    let hx = Number.isFinite(hunter?.tx) ? hunter.tx : (hunter?.x ?? midX);
    let hy = Number.isFinite(hunter?.ty) ? hunter.ty : (hunter?.y ?? defaultHy);
    let hunterImmediate = false;
    let hunterBlend = roleBlend;
    (function(){
      if (chaseActive && chaseTarget){
        hx = chaseTarget.x; hy = chaseTarget.y;
        hunterImmediate = true;
        hunterBlend = 0.75;
        const nowMs = Date.now();
        if (!hunter.intentPos || hunter.intent !== 'interceptEarly' || (hunter.intentPos.until||0) < nowMs){
          hunter.intent = 'interceptEarly';
          hunter.intentPos = { x: hx, y: hy, until: nowMs + 900 };
        }
        hunter.sprint = true;
        hunter._glassChaseUntil = chaseTarget.until ?? ((state.t ?? 0) + 90);
        return;
      }
      if (awaitingServe){
        const serveDepth = cfg?.receive?.serveDepth ?? 420;
        const serveOffset = cfg?.receive?.serveOffsetY ?? 130;
        const baseX = sideBase + chaseSidePad;
        const side = hunter?.side || 'L';
        hx = clamp(side === 'L' ? baseX : (CFG.courtW - baseX), sideBase, CFG.courtW - sideBase);
        const minTop = (cfg.ballR || 14) + serveOffset;
        const maxBot = (cfg.courtH || 2000) - ((cfg.ballR || 14) + serveOffset);
        hy = topSide ? Math.max(minTop, CFG.netY - serveDepth) : Math.min(maxBot, CFG.netY + serveDepth);
        return;
      }
      if (callType === 'mine_up' || callType === 'both_up' || callType === 'both_down' || callType === 'lob_escape'){
        const attackPad = cfg.attackNetOffset ?? 150;
        const defendPad = (cfg.defendNetOffset ?? 210) + 60;
        const leftBound = CFG.sideMargin + CFG.playerR;
        const rightBound = CFG.courtW - (CFG.sideMargin + CFG.playerR);
        const curHy = Number.isFinite(hunter?.y) ? hunter.y : (topSide ? CFG.netY - defendPad : CFG.netY + defendPad);
        const curHx = Number.isFinite(hunter?.x) ? hunter.x : midX;
        if (callType === 'mine_up'){
          if (topSide) hy = Math.max(hy ?? curHy, CFG.netY - attackPad);
          else         hy = Math.min(hy ?? curHy, CFG.netY + attackPad);
          if (callAim === 'line_left')      hx = clamp(sideBase + baseSidePad, leftBound, rightBound);
          else if (callAim === 'line_right')hx = clamp(CFG.courtW - (sideBase + baseSidePad), leftBound, rightBound);
          else hx = curHx;
          hunter.sprint = true;
          return;
        }
        if (callType === 'both_up'){
          if (topSide) hy = Math.max(hy ?? curHy, CFG.netY - attackPad - 20);
          else         hy = Math.min(hy ?? curHy, CFG.netY + attackPad + 20);
          hunter.sprint = true;
          return;
        }
        if (callType === 'both_down'){
          if (topSide) hy = Math.min(hy ?? curHy, CFG.netY - defendPad);
          else         hy = Math.max(hy ?? curHy, CFG.netY + defendPad);
          hx = curHx;
          hunter.sprint = true;
          return;
        }
        if (callType === 'lob_escape'){
          const retreat = (cfg.playerR || 22) + (baseBackPad * 0.95);
          if (topSide) hy = Math.min(hy ?? curHy, retreat);
          else         hy = Math.max(hy ?? curHy, CFG.courtH - retreat);
          hx = clamp(curHx + (B.x < midX ? -60 : 60), leftBound, rightBound);
          hunter.sprint = true;
          return;
        }
      }
      const clean = canCleanVolley(hunter, B, cfg);
      const goingTop = (B.vy||0) < 0;
      const headingToBack = topSide ? goingTop : !goingTop; // toward our back wall?
      if (clean) {
        const pocket = strikePocketFor(hunter, { x: predX, y: B.y }, cfg);
        hx = pocket.x; hy = pocket.y;
      } else if (headingToBack) {
        const post = predictAfterCornerBounce(B, cfg);
        const glassTgt = glassPocketFor(hunter, { x: post.x, y: post.y }, cfg);
        hx = glassTgt.x; hy = glassTgt.y;
        if (awaitingServe){
          const padX = sideBase + chaseSidePad;
          const targetX = (B.x < midX) ? padX : (CFG.courtW - padX);
          const padY = (cfg.playerR || 0) + chaseBackPad;
          if (topSide){
            hy = Math.min(hy, Math.max((cfg.ballR || 14), padY));
          } else {
            hy = Math.max(hy, CFG.courtH - Math.max((cfg.ballR || 14), padY));
          }
          hx = clamp(targetX, sideBase, CFG.courtW - sideBase);
          hunterBlend = 0.6;
          hunter.sprint = true;
        }
        if(!state.backAnchorHold) state.backAnchorHold = { top:0, bottom:0 };
        state.backAnchorHold[teamKey] = Math.max(state.backAnchorHold[teamKey]||0, 0.90);
      } else {
        const pocket = strikePocketFor(hunter, { x: predX, y: B.y }, cfg);
        hx = pocket.x; hy = pocket.y;
        if (awaitingServe){
          const padX = sideBase + chaseSidePad;
          const targetX = (B.x < midX) ? padX : (CFG.courtW - padX);
          hx = clamp(targetX, sideBase, CFG.courtW - sideBase);
          hunterBlend = 0.58;
        }
      }
    })();
    applyRoleTarget(hunter, hx, hy, { immediate: hunterImmediate, blend: hunterBlend });

    // Cover positioning
    const cov = calculateCoverPosition(topSide, B, hunter, cover, cfg, state);
    let cx = cov.cx, cy = cov.cy;
    let coverImmediate = false;
    let coverBlend = roleBlend;

    if (awaitingServe){
      const padX = sideBase + (serveSidePad * 0.95);
      const targetX = (cover.side === 'L') ? padX : (CFG.courtW - padX);
      cx = clamp(targetX, sideBase, CFG.courtW - sideBase);
      const serveDepth = cfg?.receive?.serveDepth ?? 420;
      const serveOffset = cfg?.receive?.serveOffsetY ?? 130;
      const minTop = (cfg.ballR || 14) + serveOffset;
      const maxBot = (cfg.courtH || 2000) - ((cfg.ballR || 14) + serveOffset);
      cy = topSide ? Math.max(minTop, CFG.netY - serveDepth + 40)
                   : Math.min(maxBot, CFG.netY + serveDepth - 40);
      cover.sprint = true;
      coverImmediate = true;
    } else if (chaseActive && chaseTarget){
      const offset = (cover.side === 'L') ? -55 : 55;
      cx = clamp(chaseTarget.x + offset, sideBase, CFG.courtW - sideBase);
      const buffer = (cfg.playerR || 0) + chaseBackPad * 0.55;
      cy = topSide ? Math.min(chaseTarget.y + buffer * 0.35, CFG.netY - 52)
                   : Math.max(chaseTarget.y - buffer * 0.35, CFG.netY + 52);
      cover.sprint = true;
      cover._glassChaseUntil = chaseTarget.until ?? ((state.t ?? 0) + 90);
      coverImmediate = true;
    } else if (callType === 'cover_middle_net'){
      cx = midX + (callTargetSide === 'left' ? -40 : callTargetSide === 'right' ? 40 : 0);
      cy = topSide ? Math.min(cy, CFG.netY - 90) : Math.max(cy, CFG.netY + 90);
      cover.sprint = true;
      coverBlend = 0.6;
    } else if (callType === 'mine_up' || callType === 'both_up'){
      cx = 0.6 * cx + 0.4 * midX;
      cy = topSide ? Math.min(cy, CFG.netY - 95) : Math.max(cy, CFG.netY + 95);
      cover.sprint = true;
      if (callType === 'mine_up' && callAim === 'line_left') cx = Math.min(cx, midX - 60);
      if (callType === 'mine_up' && callAim === 'line_right') cx = Math.max(cx, midX + 60);
      coverBlend = 0.58;
    } else if (callType === 'both_down'){
      const defendPad = (cfg.defendNetOffset ?? 210) + 50;
      cy = topSide ? Math.min(cy, CFG.netY - defendPad) : Math.max(cy, CFG.netY + defendPad);
      cx = 0.5 * cx + 0.5 * midX;
      coverBlend = 0.55;
    } else if (callType === 'lob_escape'){
      const retreat = (cfg.playerR || 22) + baseBackPad * 0.95;
      cy = topSide ? Math.min(cy, retreat + 30) : Math.max(cy, CFG.courtH - (retreat + 30));
      cx = 0.55 * cx + 0.45 * (midX + (B.x < midX ? -80 : 80));
      cover.sprint = true;
      coverImmediate = true;
    }

    const opponentHasBallHF = (isTopBall && !topSide) || (!isTopBall && topSide);
    ({hx,hy,cx,cy} = laneDisciplineAdjust(hx,hy,cx,cy, topSide, cfg, isTopBall, hunter, cover, B));
    ({hx,hy,cx,cy} = midlineCooldownAdjust(hx,hy,cx,cy, opponentHasBallHF, cfg, hunter, cover, B));

    // Min separation X/Y
    {
      const minX = (CFG.coverage?.minSepX ?? 200);
      const minY = (CFG.coverage?.minGapY ?? 220);
      let dx = hx - cx; let dy = hy - cy;
      if (Math.abs(dx) < minX) {
        const push = (minX - Math.abs(dx)) * 0.5 * Math.sign(dx || 1);
        hx += push; cx -= push;
      }
      if (Math.abs(dy) < minY) {
        const push = (minY - Math.abs(dy)) * 0.5 * Math.sign(dy || 1);
        hy += push; cy -= push;
      }
      const left  = CFG.sideMargin + CFG.playerR;
      const right = CFG.courtW - (CFG.sideMargin + CFG.playerR);
      hx = clamp(hx, left, right);
      cx = clamp(cx, left, right);
    }

    // Vertical gap by tactic
    const ta = (state.tacticAlpha && typeof state.tacticAlpha[teamKey]==='number') ? state.tacticAlpha[teamKey] : 0;
    const gapYDef = 180, gapYAtk = 80;
    const wantGapY = gapYDef + (gapYAtk - gapYDef) * ta;
    if (topSide) cy = Math.min(cy, hy - wantGapY);
    else         cy = Math.max(cy, hy + wantGapY);

    // Min X separation again (hard)
    const minSepX = (CFG.coverage?.minSepX) ?? 220;
    if (Math.abs(hx - cx) < minSepX){
      if (cover.side === 'L') cx = hx - minSepX; else cx = hx + minSepX;
    }

    // Anti-cluster diagonal push
    {
      const minDiag = 240;
      const dx = cx - hx, dy = cy - hy; const d = Math.hypot(dx, dy);
      if (d < minDiag){
        const need = (minDiag - d);
        const backY = topSide ? (CFG.playerR + 120) : (CFG.courtH - (CFG.playerR + 120));
        const dirX = (CFG.courtW*0.5 - cx) * 0.0015;
        const dirY = (backY - cy);
        const L = Math.hypot(dirX, dirY) || 1;
        cx += (dirX / L) * need;
        cy += (dirY / L) * need;
      }
    }

    // Keep inside half and lanes
    const midXb = CFG.courtW*0.5; const slack = (CFG.laneBias?.crossSlack) ?? 70;
    const xMin = CFG.sideMargin + CFG.playerR, xMax = CFG.courtW - (CFG.sideMargin + CFG.playerR);
    cx = Math.max(xMin, Math.min(xMax, cx));
    if (topSide) cy = Math.max(CFG.playerR + 60, Math.min(CFG.netY - (CFG.netBuffer||110), cy));
    else         cy = Math.max(CFG.netY + (CFG.netBuffer||110), Math.min(CFG.courtH - (CFG.playerR + 60), cy));
    if (cover.side==='L' && cx > midXb - slack) cx = midXb - slack;
    if (cover.side==='R' && cx < midXb + slack) cx = midXb + slack;

    // Apply with small jitter guard; do not fight receive-anchors
    if ((cover?.anchorHoldT||0) <= 0){
      applyRoleTarget(cover, cx, cy, { immediate: coverImmediate, blend: coverBlend });
    }

    // --- Fallback: if hunter failed to get a target, let cover chase the ball ---
    if ((!Number.isFinite(hx) || !Number.isFinite(hy)) && B && cover) {
      // If hunter has no valid target, reassign cover directly toward ball
      const fallbackX = clamp(safeNum(B.x, CFG.courtW*0.5), CFG.sideMargin+CFG.playerR, CFG.courtW - (CFG.sideMargin+CFG.playerR));
      const fallbackY = clamp(safeNum(B.y, CFG.netY), CFG.playerR, CFG.courtH - CFG.playerR);
      applyRoleTarget(cover, fallbackX, fallbackY, { immediate: true });
      cover.anchorHoldT = 0; // reset anchor so cover can actually move
    }

    // Log role status for debugging/analysis
    try {
      const teamKeyNow = topSide ? 'top' : 'bottom';
      const covForce = (state.coverAnchorForce && state.coverAnchorForce[teamKeyNow]) || 0;
      logEvent(state, "ROLE_STATUS", {
        team: teamKeyNow,
        lock,
        hunter: hunter?.label || hunter?.side || hunterIdx,
        cover: cover?.label || cover?.side || coverIdx,
        hunterTx: hx, hunterTy: hy,
        coverTx: cx, coverTy: cy,
        hunterLock: state.hunterLock?.[teamKeyNow] ?? null,
        coverAnchorHoldT: cover?.anchorHoldT || 0,
        coverAnchorForce: covForce
      });
    } catch (e) { /* safe-guard: logging must never break sim */ }

    if (state.glassChaseTarget && state.glassChaseTarget[teamKey]) {
      const target = state.glassChaseTarget[teamKey];
      const onHalf = topSide ? (safeNum(B.y, CFG.netY) < CFG.netY) : (safeNum(B.y, CFG.netY) > CFG.netY);
      if (!chaseActive || !onHalf || (Number.isFinite(target.until) && (state.t ?? 0) > target.until)) {
        state.glassChaseTarget[teamKey] = null;
      }
    }

    if (!chaseActive || !chaseTarget){
      if (hunter && hunter._glassChaseUntil) hunter._glassChaseUntil = 0;
      if (cover && cover._glassChaseUntil) cover._glassChaseUntil = 0;
    }
  }

  assignForTeam(true);
  assignForTeam(false);

  enforcePairLinkForTeam(state, cfg, 'top', { ball: B, useTargets: true });
  enforcePairLinkForTeam(state, cfg, 'bottom', { ball: B, useTargets: true });
}
