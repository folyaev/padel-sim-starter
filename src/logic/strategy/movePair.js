// src/logic/strategy/movePair.js
// Extracted from PadelLivelyRallyV121.jsx. Behaviour preserved.
import { clamp, lerp } from "../../utils/math.js";
import { moveTo } from "../../ai/movement/move.js";
import { calculateCoverPosition, laneDisciplineAdjust, midlineCooldownAdjust } from "./cover.js";
import { enforcePairLinkTargets } from "./pairLink.js";
import { timeToNet } from "../../ai/perception/netTiming.js";
import { predictBallForward, approachPocketFor } from "../../ai/prediction/glass.js";
import { decision, intention, perception } from "../../render/hud/emitters.js";

// --- Safe helpers ---
function safeNum(v, d){ return Number.isFinite(v) ? v : d; }
function safeCfg(cfg){
  return {
    courtW: safeNum(cfg?.courtW, 1000),
    courtH: safeNum(cfg?.courtH, 2000),
    netY:   safeNum(cfg?.netY, (safeNum(cfg?.courtH, 2000) * 0.5)),
    netBuffer: safeNum(cfg?.netBuffer, 110),
    sideMargin: safeNum(cfg?.sideMargin, 40),
    playerR:    safeNum(cfg?.playerR, 22),
    maxSpeed:   safeNum(cfg?.maxSpeed, 6.0)
  };
}

// --- Micro-threshold helpers & HUD/log deduplication ---
function updTxTy(p, x, y, eps=1.5){
  const curTX = Number.isFinite(p?.tx) ? p.tx : p?.x;
  const curTY = Number.isFinite(p?.ty) ? p.ty : p?.y;
  if (!p) return;
  if (!Number.isFinite(curTX) || !Number.isFinite(curTY)){ p.tx = x; p.ty = y; return; }
  if (Math.abs(x - curTX) > eps || Math.abs(y - curTY) > eps){ p.tx = x; p.ty = y; }
}
function updTxTyCoverRespectAnchor(p, x, y, eps=1.5){
  if (!p) return; if ((p.anchorHoldT||0) > 0) return; updTxTy(p, x, y, eps);
}
function pulseDistEta(p, pid, B, etaSec){
  try {
    const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    const pulseEvery = 250; // ms
    if (!p._lastDistPulseTs || (now - p._lastDistPulseTs) > pulseEvery ||
        !p._lastEtaPulseTs  || (now - p._lastEtaPulseTs)  > pulseEvery) {
      const d = Math.hypot((B?.x ?? p.x) - p.x, (B?.y ?? p.y) - p.y);
      const etaMs = Math.max(0, Math.round(Math.max(0, +etaSec) * 1000));
      perception(pid, 'dist', Math.round(d), 0.45);
      perception(pid, 'eta',  etaMs,           0.45);
      // Legacy aliases — оставляем на время миграции
      perception(pid, 'distBall', Math.round(d), 0.25);
      perception(pid, 'etaPocket', etaMs,        0.25);
      p._lastDistPulseTs = now; p._lastEtaPulseTs = now;
    }
  } catch(_){}
}
function logRole(pid, p, role, conf=0.75){
  try {
    const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    if (!p._lastRoleLogTs || (now - p._lastRoleLogTs) > 200){
      intention(pid, `role:${role}`, conf, 'rally');
      p._lastRoleLogTs = now;
    }
  } catch(_){}
}

// --- Optional formation: One Up, One Back (flagged off by default) ---
function shouldUseOneUpOneBackFormation(state, cfg, team){
  if (!cfg?.oneUpOneBack?.enabled) return false;
  const opp = (team==='top') ? 'bottom' : 'top';
  const oppPlayers = (state.players||[]).filter(p=>p&&p.team===opp);
  if (oppPlayers.length<2) return false;
  const thr = cfg.oneUpOneBack.oppDeepThreshold ?? 1200;
  const allDeep = oppPlayers.every(p => (team==='top' ? (p.y > thr) : (p.y < (cfg.courtH - thr))));
  const weHaveBall = state.lastHitterTeam === team;
  const B = state.ball || {}; const nearNet = (team==='top') ? (B.y < cfg.netY + 300) : (B.y > cfg.netY - 300);
  return !!(weHaveBall && allDeep && nearNet);
}

function determineNetPlayer(state, cfg, team){
  const ps = (state.players||[]).filter(p=>p&&p.team===team);
  if (ps.length<2) return ps[0]||null;
  return ps.reduce((best,cur)=> Math.abs(cur.y - cfg.netY) < Math.abs(best.y - cfg.netY) ? cur : best, ps[0]);
}

// Drive a pair (indices) toward their targets with all spacing/discipline rules.
// indices: [i1, i2]; targetX: helper cone X; topSide: boolean for which half this pair defends.
export function movePair(state, cfgRef, B, dt, indices, targetX, topSide){
  // Canonical HUD ids: prefer explicit id/label/name; otherwise fallback to panel key P{index+1}
  const pidA = state.players[indices[0]]?.id || state.players[indices[0]]?.label || state.players[indices[0]]?.name || `P${indices[0] + 1}`;
  const pidC = state.players[indices[1]]?.id || state.players[indices[1]]?.label || state.players[indices[1]]?.name || `P${indices[1] + 1}`;
  const teamSide = topSide ? 'top' : 'bottom';
  const cfg = cfgRef.current || cfgRef; const { players:P } = state;
  const CFG = safeCfg(cfg);
  const LEFT  = CFG.sideMargin + CFG.playerR;
  const RIGHT = CFG.courtW - (CFG.sideMargin + CFG.playerR);
  if (!B) return; // guard: no ball state
  const [i1,i2]=indices; const A=P[i1], C=P[i2];
  if (!A || !C) return;
  const isMicroFrozen = (pl)=> state.freeze && state.freeze.t>0 && (pl === P[state.freeze.idx]);
  const isServeFrozen = (idx)=> state.frozenIdx && state.frozenIdx.has(idx);
  const frozenA = isMicroFrozen(A) || isServeFrozen(i1);
  const frozenC = isMicroFrozen(C) || isServeFrozen(i2);
  if(frozenA && frozenC){ moveTo(A, A.x, A.y, 0.0, cfg, dt); moveTo(C, C.x, C.y, 0.0, cfg, dt); return; }
  const delay = topSide ? (state.reactTop||0) : (state.reactBot||0);
  if(delay > 0){ moveTo(A, A.x, A.y, 0.2, cfg, dt); moveTo(C, C.x, C.y, 0.2, cfg, dt); return; }

  // --- SAFETY BASELINE (optional) ---
  if (cfg.experimental?.safeBaseline) {
    const sMax = Math.max(0.01, CFG.maxSpeed);
    const tgt = { x:B.x, y:B.y };
    const pocketA = approachPocketFor(A, tgt, cfg);
    const pocketC = approachPocketFor(C, tgt, cfg);
    let etaA = Math.hypot(pocketA.x - A.x, pocketA.y - A.y) / sMax;
    let etaC = Math.hypot(pocketC.x - C.x, pocketC.y - C.y) / sMax;
    const centerX = CFG.courtW*0.5;
    const goingLeft  = (B.x < centerX && B.vx <= 0);
    const goingRight = (B.x > centerX && B.vx >= 0);
    if(goingLeft){ if(A.side==='L') etaA -= 0.10; if(C.side==='L') etaC -= 0.10; }
    if(goingRight){ if(A.side==='R') etaA -= 0.10; if(C.side==='R') etaC -= 0.10; }
    let hunter = (etaA <= etaC) ? A : C;
    let cover  = (hunter===A) ? C : A;
    // assign roles for downstream movement/HUD
    if (hunter) hunter.role = 'hunter';
    if (cover)  cover.role  = 'cover';

    // HUD pulses: distance to ball + ETA-to-pocket for both players (throttled)
    pulseDistEta(A, pidA, B, etaA);
    pulseDistEta(C, pidC, B, etaC);

    // log role assignment (throttled per player)
    logRole((hunter===A)?pidA:pidC, hunter, 'hunter', 0.8);
    logRole((cover===A)?pidA:pidC,  cover,  'cover',  0.7);

    // Serve-receive hunter lock (strict by side)
    {
      const team = topSide ? 'top' : 'bottom';
      const want = state.hunterLock && state.hunterLock[team];
      const lockOn = !!(state.hunterLockT && state.hunterLockT[team] > 0 && want);
      if (lockOn){
        try { decision(teamSide, "positioning", { primary: `lock:hunter:${want}` }, 0.8); } catch(_){}
        const iL = (A.side==='L') ? i1 : (C.side==='L' ? i2 : i1);
        const iR = (A.side==='R') ? i1 : (C.side==='R' ? i2 : i2);
        const mustIdx  = (want==='L') ? iL : iR;
        const otherIdx = (want==='L') ? iR : iL;
        hunter = state.players[mustIdx];
        cover  = state.players[otherIdx];
      }
    }

    const netY     = cfg.netY;
    const netOff   = (cfg.defendNetOffset || 210);
    const midX     = cfg.courtW * 0.5;
    const sepX     = clamp(cfg.sepBase, cfg.sepMin, cfg.sepMax) * 0.45;
    const cSign    = (cover.side==='L') ? -1 : +1;
    let hx = (hunter===A ? pocketA.x : pocketC.x);
    let hy = (hunter===A ? pocketA.y : pocketC.y);
    let cx = midX + cSign * sepX;
    let cy = topSide ? (netY - netOff) : (netY + netOff);

    // Conservative cover (structure over chase)
    {
      const {cx: cStructX, cy: cStructY} = calculateCoverPosition(topSide, B, hunter, cover, cfg, state);
      const sMax = Math.max(0.01, cfg.maxSpeed||6.0);
      const tToCover  = Math.hypot((B.x - cover.x),  (B.y - cover.y))  / sMax;
      const tToHunter = Math.hypot((B.x - hunter.x), (B.y - hunter.y)) / sMax;
      const imminent = tToCover < 0.22 && tToCover < tToHunter;
      if (!imminent) { cx = cStructX; cy = cStructY; }
      try {
        if (!imminent) {
          decision((cover===A)?pidA:pidC, "positioning", { primary: "cover:structure", factors:[{factor:"cStruct",weight:1,value:{x:Math.round(cStructX),y:Math.round(cStructY)}}] }, 0.7);
        } else {
          decision((cover===A)?pidA:pidC, "positioning", { primary: "cover:imminent-chase" }, 0.7);
        }
      } catch(_){}
    }

    ({ hx, hy, cx, cy } = enforcePairLinkTargets({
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
      ball: B,
      mid: { x: (hx + cx) * 0.5, y: (hy + cy) * 0.5 }
    }));

    hx = clamp(hx, LEFT, RIGHT); cx = clamp(cx, LEFT, RIGHT);
    hy = topSide ? Math.min(hy, CFG.netY-CFG.netBuffer) : Math.max(hy, CFG.netY+CFG.netBuffer);
    cy = topSide ? Math.min(cy, CFG.netY-CFG.netBuffer) : Math.max(cy, CFG.netY+CFG.netBuffer);

    // Обновляем HUD‑цели только если заметно изменились (и не спорим с якорем приёма)
    updTxTy(hunter, hx, hy, 1.5);
    updTxTyCoverRespectAnchor(cover, cx, cy, 1.5);
    const hunterFrozen = (state.freeze && state.freeze.t>0 && (hunter===P[state.freeze.idx])) || (state.frozenIdx && state.frozenIdx.has( (hunter===A)? i1 : i2 ));
    const coverFrozen  = (state.freeze && state.freeze.t>0 && (cover ===P[state.freeze.idx]))  || (state.frozenIdx && state.frozenIdx.has(  (cover===A)? i1 : i2 ));
    const splitT = topSide ? (state.splitStepTop||0) : (state.splitStepBot||0);
    const splitBias = splitT > 0 ? 0.6 : 1.0;
    if (splitT > 0) {
      const sDur = Number.isFinite(cfg?.split?.durationCross) ? cfg.split.durationCross : 0.22;
      const f = Math.max(0, Math.min(1, splitT / Math.max(1e-3, sDur)));
      const j = 6 * f; const dirY = topSide ? -1 : +1;
      hx += (hunter.side==='L' ? -j*0.25 : +j*0.25);
      hy += dirY * j*0.15;
      cx = lerp(cx, CFG.courtW*0.5, 0.08*f) + (cover.side==='L' ? -j*0.10 : +j*0.10);
      cy += dirY * j*0.10;
      try {
        const key = topSide ? '_lastSplitLogTop' : '_lastSplitLogBot';
        const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
        if (!state[key] || (now - state[key]) > 250) {
          perception(teamSide, "splitStep", splitT, 0.6);
          state[key] = now;
        }
      } catch(_){}
    }
    if(!hunterFrozen) moveTo(hunter, hx, hy, 1.05*splitBias, cfg, dt); else moveTo(hunter, hunter.x, hunter.y, 0.0, cfg, dt);
    if(!coverFrozen)  moveTo(cover,  cx, cy, 1.00*splitBias, cfg, dt);  else moveTo(cover,  cover.x,  cover.y, 0.0, cfg, dt);
    return;
  }

  // --- Advanced path ---
  const sMax = Math.max(0.01, CFG.maxSpeed);
  const tgt = { x:B.x, y:B.y };
  const pocketA = approachPocketFor(A, tgt, cfg);
  const pocketC = approachPocketFor(C, tgt, cfg);
  let etaA = Math.hypot(pocketA.x - A.x, pocketA.y - A.y) / sMax;
  let etaC = Math.hypot(pocketC.x - C.x, pocketC.y - C.y) / sMax;
  const centerX = CFG.courtW*0.5;
  const goingLeft  = (B.x < centerX && B.vx <= 0);
  const goingRight = (B.x > centerX && B.vx >= 0);
  if(goingLeft){ etaA += (A.side==='L' ? -0.12 : +0.06); etaC += (C.side==='L' ? -0.12 : +0.06); }
  else if(goingRight){ etaA += (A.side==='R' ? -0.12 : +0.06); etaC += (C.side==='R' ? -0.12 : +0.06); }
  let hunter = (etaA <= etaC) ? A : C;
  let cover  = (hunter===A) ? C : A;
  if (hunter) hunter.role = 'hunter';
  if (cover)  cover.role  = 'cover';

  // HUD pulses: distance to ball + ETA-to-pocket for both players (throttled)
  pulseDistEta(A, pidA, B, etaA);
  pulseDistEta(C, pidC, B, etaC);

  // log role assignment (throttled per player)
  logRole((hunter===A)?pidA:pidC, hunter, 'hunter', 0.8);
  logRole((cover===A)?pidA:pidC,  cover,  'cover',  0.7);

  // Serve-receive hunter lock
  {
    const team = topSide ? 'top' : 'bottom';
    const want = state.hunterLock && state.hunterLock[team];
    const lockOn = !!(state.hunterLockT && state.hunterLockT[team] > 0 && want);
    if (lockOn){
      try { decision(teamSide, "positioning", { primary: `lock:hunter:${want}` }, 0.8); } catch(_){}
      const iL = (A.side==='L') ? i1 : (C.side==='L' ? i2 : i1);
      const iR = (A.side==='R') ? i1 : (C.side==='R' ? i2 : i2);
      const mustIdx  = (want==='L') ? iL : iR;
      const otherIdx = (want==='L') ? iR : iL;
      hunter = state.players[mustIdx];
      cover  = state.players[otherIdx];
      if (hunter) hunter.role = 'hunter';
      if (cover)  cover.role  = 'cover';
    }
  }
  // Advanced lock re-assert
  if (state.hunterLockT && state.hunterLockT[topSide ? 'top' : 'bottom'] > 0) {
    const want = state.hunterLock && state.hunterLock[topSide ? 'top' : 'bottom'];
    if (want) {
      try { decision(teamSide, "positioning", { primary: `lock:reassert:${want}` }, 0.75); } catch(_){}
      const idxL = (A.side === 'L') ? i1 : i2;
      const idxR = (A.side === 'R') ? i1 : i2;
      const mustIdx  = (want === 'L') ? idxL : idxR;
      const otherIdx = (want === 'L') ? idxR : idxL;
      const Puse = state.players;
      hunter = Puse[mustIdx];
      cover  = Puse[otherIdx];
      if (hunter) hunter.role = 'hunter';
      if (cover)  cover.role  = 'cover';
    }
  }

  // teamSide already defined above; reuse it here
  if(cfg.experimental?.teamRoles){
    if(!state.hunterLock)  state.hunterLock  = { top:null, bottom:null };
    if(!state.hunterLockT) state.hunterLockT = { top:0,    bottom:0    };
    const lockIdx = state.hunterLock[teamSide];
    const lockSec = (cfg.decisions?.hunterLockSec ?? 0.60);
    if(lockIdx !== i1 && lockIdx !== i2){
      state.hunterLock[teamSide]  = (hunter===A) ? i1 : i2;
      state.hunterLockT[teamSide] = lockSec;
    } else {
      if(lockIdx === i1){ hunter = A; cover = C; } else { hunter = C; cover = A; }
    }
  }

  // Lob ownership guard
  {
    const z  = (state.ball && state.ball.z) || 0;
    const H  = (cfg.ballZ && cfg.ballZ.hitZ) || {};
    const zHigh = (cfg.ballZ && cfg.ballZ.enabled) ? (z >= (H.overheadMin ?? 140)) : false;
    const slowVert = Math.abs(B.vy) < 4.0;
    const isTopBall = B.y < cfg.netY;
    const thisSideBall = (isTopBall && topSide) || (!isTopBall && !topSide);
    if (thisSideBall && zHigh && slowVert){
      const netY = cfg.netY;
      const depthA = topSide ? (netY - A.y) : (A.y - netY);
      const depthC = topSide ? (netY - C.y) : (C.y - netY);
      const deeper = (depthA > depthC) ? A : C;
      if (hunter !== deeper){
        try { decision(teamSide, "tactical", { primary: "swap:lob-depth" }, 0.7); } catch(_){}
        const tmp = hunter; hunter = cover; cover = tmp;
      }
    }
  }

  // Tactic inertia → netOffset blend
  if(!state.tacticAlpha) state.tacticAlpha = { top:0, bottom:0 };
  const a = state.tacticAlpha[teamSide] || 0;
  let netOffset = lerp((cfg.defendNetOffset||210), (cfg.attackNetOffset||120), a);

  // Cone X at defend stripe
  const defendY = topSide ? (CFG.netY - netOffset) : (CFG.netY + netOffset);
  const coneX = lineXAtY(B.x, B.y, CFG.courtW*0.5, topSide ? 0 : CFG.courtH, defendY);
  const mix = cfg.coverageMix || 0.5;

  // Opponent pressure: deeper/narrower when they camp the tape
  let __pressCenter = 0;
  {
    const oppIdx = topSide ? [2,3] : [0,1];
    const OA = P[oppIdx[0]], OB = P[oppIdx[1]]; const netY = cfg.netY;
    const dOA = Math.abs(OA.y - netY), dOB = Math.abs(OB.y - netY);
    const dAvg = (dOA + dOB) * 0.5; const ref = (cfg.opponentPressure?.netDistRef) ?? 260;
    const prox = 1 - clamp(dAvg / ref, 0, 1);
    const depthMax = (cfg.opponentPressure?.depthMax) ?? 120; const narrowK  = (cfg.opponentPressure?.narrowK) ?? 0.10;
    const addDepth = depthMax * prox; netOffset = clamp(netOffset + addDepth, 0, 600); __pressCenter = prox * narrowK;
    try {
      perception(teamSide, "oppPressure", prox, 0.7);
      if (addDepth > 0) decision(teamSide, "tactical", { primary: "press:depth+", factors:[{factor:"addDepth",weight:1,value:Math.round(addDepth)}] }, 0.65);
    } catch(_){}
  }

  let __midX = lerp(targetX, coneX, mix);
  if (__pressCenter > 0){ __midX = lerp(__midX, CFG.courtW*0.5, __pressCenter); }
  const mid={x: __midX, y: defendY};

  // Base targets
  let hx = (hunter===A ? pocketA.x : pocketC.x);
  let hy = (hunter===A ? pocketA.y : pocketC.y);
  let cx = (cover===A  ? pocketA.x : pocketC.x);
  let cy = (cover===A  ? pocketA.y : pocketC.y);
  cover.tx = undefined; cover.ty = undefined;

  const isTopBall = B.y < cfg.netY; const teamOwnsBall = ((isTopBall && topSide) || (!isTopBall && !topSide));
  if(cfg.experimental?.teamRoles && !teamOwnsBall){
    const txm=mid.x-B.x, tym=mid.y-B.y; const tlm=Math.hypot(txm,tym)||1; const ux=-tym/tlm, uy=txm/tlm;
    const baseSep=0.5*clamp(cfg.sepBase,cfg.sepMin,cfg.sepMax);
    const cSign = (cover.side==='L')?-1:1;
    const cxHold = clamp(mid.x + ux*baseSep*cSign*1.00, LEFT, RIGHT);
    const cyHold = topSide ? Math.min(mid.y + uy*baseSep*cSign*1.00, CFG.netY-CFG.netBuffer)
                          : Math.max(mid.y + uy*baseSep*cSign*1.00, CFG.netY+CFG.netBuffer);
    cover.tx = cxHold; cover.ty = cyHold;
  }

  // Half-first discipline
  {
    const weHaveBall = state.lastHitterTeam === teamSide;
    const opponentHasBallHF = !weHaveBall;
    const tToN = timeToNet(B, cfg);
    const holdT = (state.halfFirstHold && state.halfFirstHold[teamSide]) || 0;
    const etaF = (typeof B?.etaToFloor === 'number') ? B.etaToFloor : Number.POSITIVE_INFINITY;
    const distHB0 = Math.hypot((hunter.x - B.x), (hunter.y - B.y));
    // Hold only very early: while timer is active, ball not imminent (eta/net), and hunter is not already close
    const etaBreak = (cfg?.decisions?.defense?.prepInterceptEtaS ?? 0.70);
    const shouldHold = opponentHasBallHF && (holdT > 0) && (tToN > 0.25) && (etaF > etaBreak) && (distHB0 > 200);
    if (shouldHold){
      const tx=mid.x-B.x, ty=mid.y-B.y; const tl=Math.hypot(tx,ty)||1; const ux=-ty/tl, uy=tx/tl;
      const baseSep=0.5*clamp(cfg.sepBase,cfg.sepMin,cfg.sepMax);
      // Use actual roles for lateral signs, not fixed A/C indices
      const hSign=(hunter.side==='L')?-1:1, cSign=(cover.side==='L')?-1:1;
      let hxHold = clamp(mid.x + ux*baseSep*hSign*0.85, LEFT, RIGHT);
      let hyHold = topSide ? Math.min(mid.y + uy*baseSep*hSign*0.85, CFG.netY-CFG.netBuffer)
                           : Math.max(mid.y + uy*baseSep*hSign*0.85, CFG.netY+CFG.netBuffer);
      let cxHold = clamp(mid.x + ux*baseSep*cSign*1.00, LEFT, RIGHT);
      let cyHold = topSide ? Math.min(mid.y + uy*baseSep*cSign*1.00, CFG.netY-CFG.netBuffer)
                           : Math.max(mid.y + uy*baseSep*cSign*1.00, CFG.netY+CFG.netBuffer);

      // Ensure the pair splits across the court center during receive hold.
      const midX = CFG.courtW*0.5; const slack = (cfg.laneBias?.crossSlack) ?? 70;
      const bothLeftStrict  = (hxHold < midX - slack) && (cxHold < midX - slack);
      const bothRightStrict = (hxHold > midX + slack) && (cxHold > midX + slack);
      const bothLeftAny     = (hxHold <= midX) && (cxHold <= midX);
      const bothRightAny    = (hxHold >= midX) && (cxHold >= midX);
      if (bothLeftStrict){
        // push cover to the right half edge to protect glass return
        cxHold = Math.max(cxHold, midX + slack);
      } else if (bothRightStrict){
        cxHold = Math.min(cxHold, midX - slack);
      } else if (bothLeftAny){
        cxHold = Math.max(cxHold, midX + slack);
      } else if (bothRightAny){
        cxHold = Math.min(cxHold, midX - slack);
      }

      // Guarantee minimal X separation in hold phase too
      const minSepX = (cfg.coverage?.minSepX ?? 220);
      if (Math.abs(hxHold - cxHold) < minSepX){
        const push = 0.5 * (minSepX - Math.abs(hxHold - cxHold)) * Math.sign((hxHold - cxHold) || 1);
        hxHold += push; cxHold -= push;
        hxHold = clamp(hxHold, LEFT, RIGHT); cxHold = clamp(cxHold, LEFT, RIGHT);
      }

      // Ensure a vertical gap so they don't stack in Y (rational coverage: one deeper, one closer)
      const holdGapY = 140; // cm
      if (topSide){
        // On top half: deeper = smaller Y (further from net)
        if ((hyHold - cyHold) < holdGapY){
          const delta = holdGapY - (hyHold - cyHold);
          cyHold = Math.max(cyHold - delta, CFG.playerR + 60);
        }
      } else {
        // Bottom half: deeper = larger Y
        if ((cyHold - hyHold) < holdGapY){
          const delta = holdGapY - (cyHold - hyHold);
          cyHold = Math.min(cyHold + delta, CFG.courtH - (CFG.playerR + 60));
        }
      }
      const isFrozen = (pl,idx)=> (state.freeze && state.freeze.t>0 && (pl===P[state.freeze.idx])) || (state.frozenIdx && state.frozenIdx.has(idx));
      try { intention(teamSide, "half-first-hold", 0.75, "immediate"); } catch(_){}
      // Respect receive anchors if they are active (cover stays on its back/side anchor)
      let tAx = (A===hunter?hxHold:cxHold); let tAy = (A===hunter?hyHold:cyHold);
      let tCx = (C===hunter?hxHold:cxHold); let tCy = (C===hunter?hyHold:cyHold);
      const useAnchor = (p)=> (p && (p.anchorHoldT||0) > 0 && Number.isFinite(p.anchorX) && Number.isFinite(p.anchorY));
      if (useAnchor(A)) { tAx = A.anchorX; tAy = A.anchorY; }
      if (useAnchor(C)) { tCx = C.anchorX; tCy = C.anchorY; }
      // Expose intended targets to downstream separation passes to prevent vertical stacking
      A.tx = tAx; A.ty = tAy;
      C.tx = tCx; C.ty = tCy;
      if(!isFrozen(A, i1)) moveTo(A, tAx, tAy, 1.0, cfg, dt); else moveTo(A, A.x, A.y, 0.0, cfg, dt);
      if(!isFrozen(C, i2)) moveTo(C, tCx, tCy, 1.0, cfg, dt); else moveTo(C, C.x, C.y, 0.0, cfg, dt);
      return;
    }
  }

  // Anticipation
  const distHB = Math.hypot(hunter.x - B.x, hunter.y - B.y) || 1;
  const tLook = clamp(distHB / Math.max(0.01, CFG.maxSpeed*0.85), 0.18, 0.60);
  const pred = predictBallForward(B, cfg, tLook);
  let meetX = clamp(pred.x, LEFT, RIGHT);
  let meetY = topSide ? Math.min(pred.y, CFG.netY - CFG.netBuffer) : Math.max(pred.y, CFG.netY + CFG.netBuffer);
  const pocket = approachPocketFor(hunter, {x:meetX, y:meetY}, cfg);

  // Cover spacing around mid
  let tx=mid.x-B.x, ty=mid.y-B.y; const tl=Math.hypot(tx,ty)||1; tx/=tl; ty/=tl;
  const nx=-ty, ny=tx; const baseSep=0.5*clamp(cfg.sepBase,cfg.sepMin,cfg.sepMax);
  const hSign=(hunter.side==='L')?-1:1, cSign=(cover.side==='L')?-1:1;

  // remove per-frame jitter; moveTo() already smooths target and motion
  hx = clamp(pocket.x, LEFT, RIGHT);
  hy = topSide ? Math.min(pocket.y, CFG.netY-CFG.netBuffer)
               : Math.max(pocket.y, CFG.netY+CFG.netBuffer);

  const sideK = Math.min(1, Math.abs(B.x - centerX) / (centerX - LEFT));
  let coverSep = baseSep * (0.9 + 0.3*sideK);
  {
    const vLat = Math.abs(B.vx); const v2Tot = B.vx*B.vx + B.vy*B.vy;
    if(vLat > 7.5) coverSep *= 1.10;
    if(v2Tot < 36.0 && sideK < 0.25) coverSep *= 0.92;
  }
  const outwardBonus = ((B.x < centerX && cSign<0) || (B.x > centerX && cSign>0)) ? (1 + 0.18*sideK) : (1 - 0.08*sideK);
  coverSep *= outwardBonus;

  cx = clamp(mid.x+nx*coverSep*cSign, LEFT, RIGHT);
  cy = topSide ? Math.min(mid.y+ny*coverSep*cSign, CFG.netY-CFG.netBuffer)
               : Math.max(mid.y+ny*coverSep*cSign, CFG.netY+CFG.netBuffer);

  // remove per-frame jitter for cover as well
  cx = clamp(cx, LEFT, RIGHT);
  cy = topSide ? Math.min(cy, CFG.netY-CFG.netBuffer)
               : Math.max(cy, CFG.netY+CFG.netBuffer);

  // Defensive zone coverage: when we don't own the ball and it's not about to hit,
  // bias each player toward holding their half-lane to cover more court instead of pure chase.
  {
    const weOwnBall = state.lastHitterTeam === teamSide;
    const farFromNet = Math.abs(B.y - CFG.netY) > (CFG.netBuffer + 120);
    const defending = !weOwnBall && farFromNet && state.phase === 'rally';
    if (defending){
      const laneSpan = Math.max((cfg.coverage?.minSepX ?? 220) * 0.55, 140);
      const leftAnchor  = clamp(centerX - laneSpan, LEFT, RIGHT);
      const rightAnchor = clamp(centerX + laneSpan, LEFT, RIGHT);
      const hAnchor = (hunter.side === 'L') ? leftAnchor : rightAnchor;
      const cAnchor = (cover.side === 'L')  ? leftAnchor : rightAnchor;
      // Quarter coverage: pull each toward its lane center on own half
      const halfW = centerX - LEFT;
      const qSpan = Math.max((cfg.coverage?.quarterSpan ?? halfW * 0.48), 150);
      const qLeft  = clamp(centerX - qSpan, LEFT, RIGHT);
      const qRight = clamp(centerX + qSpan, LEFT, RIGHT);
      const hQ = (hunter.side === 'L') ? qLeft : qRight;
      const cQ = (cover.side === 'L')  ? qLeft : qRight;

      // Hunter still leans to ball, cover holds more lane
      hx = lerp(hx, hAnchor, 0.20);
      cx = lerp(cx, cAnchor, 0.36);
      hx = lerp(hx, hQ, 0.18);
      cx = lerp(cx, cQ, 0.38);

      // Push cover a bit deeper to widen coverage cone
      const depthBias = Math.max(60, (cfg.coverage?.depthBias ?? 90));
      if (topSide){
        cy = Math.min(cy, CFG.netY - (CFG.netBuffer + depthBias));
      } else {
        cy = Math.max(cy, CFG.netY + (CFG.netBuffer + depthBias));
      }

      // Enforce a slightly larger vertical gap while defending
      const minGapYDef = (cfg.coverage?.minGapY ?? 260) + 20;
      if (Math.abs(hy - cy) < minGapYDef){
        const push = 0.5 * (minGapYDef - Math.abs(hy - cy)) * Math.sign((hy - cy) || 1);
        hy += push; cy -= push;
        hy = topSide ? Math.min(hy, CFG.netY - CFG.netBuffer) : Math.max(hy, CFG.netY + CFG.netBuffer);
        cy = topSide ? Math.min(cy, CFG.netY - CFG.netBuffer) : Math.max(cy, CFG.netY + CFG.netBuffer);
      }

      // Enforce stronger lateral separation while defending (keep quarter ownership)
      const minSepXDef = Math.max((cfg.coverage?.minSepX ?? 220), qSpan * 0.90);
      if (Math.abs(hx - cx) < minSepXDef){
        const push = 0.5 * (minSepXDef - Math.abs(hx - cx)) * Math.sign((hx - cx) || 1);
        hx += push; cx -= push;
        hx = clamp(hx, LEFT, RIGHT);
        cx = clamp(cx, LEFT, RIGHT);
      }
    }
  }

  // Home-quarter bias: keep each player anchored to their nominal quarter so they don't collapse into one lane.
  {
    const weOwnBall = state.lastHitterTeam === teamSide;
    const zoneBiasOwn = cfg.coverage?.zoneBiasOwn ?? 0.10;
    const zoneBiasDef = cfg.coverage?.zoneBias ?? 0.32;
    const zoneBias = weOwnBall ? zoneBiasOwn : zoneBiasDef;
    if (zoneBias > 0){
      const quarterSpan = cfg.coverage?.quarterAnchorSpan ?? (CFG.courtW * 0.22);
      const zoneDepth = cfg.coverage?.zoneDepth ?? 160;
      const hZx = clamp(centerX + (hunter.side === 'L' ? -quarterSpan : quarterSpan), LEFT, RIGHT);
      const cZx = clamp(centerX + (cover.side  === 'L' ? -quarterSpan : quarterSpan), LEFT, RIGHT);
      const zYBase = topSide ? (CFG.netY - (cfg.defendNetOffset || 240)) : (CFG.netY + (cfg.defendNetOffset || 240));
      const hZy = topSide ? Math.min(zYBase - zoneDepth * 0.5, CFG.netY - CFG.netBuffer)
                          : Math.max(zYBase + zoneDepth * 0.5, CFG.netY + CFG.netBuffer);
      const cZy = topSide ? Math.min(zYBase - zoneDepth * 0.35, CFG.netY - CFG.netBuffer)
                          : Math.max(zYBase + zoneDepth * 0.35, CFG.netY + CFG.netBuffer);
      const ballOnLeft = B.x < centerX;
      const hunterOnBallSide = (hunter.side === 'L') === ballOnLeft;
      const coverOnBallSide  = (cover.side  === 'L') === ballOnLeft;
      const hBias = hunterOnBallSide ? zoneBias * 0.85 : zoneBias;
      const cBias = coverOnBallSide  ? zoneBias * 0.65 : zoneBias * 1.05;
      hx = lerp(hx, hZx, hBias);
      cx = lerp(cx, cZx, cBias);
      hy = lerp(hy, hZy, hBias * 0.55);
      cy = lerp(cy, cZy, cBias * 0.70);
    }
  }

  // Allow external adjuster chain (if you wire it in state.logicPositioningAdjusters)
  ({hx,hy,cx,cy} = state.logicPositioningAdjusters
    ? state.logicPositioningAdjusters(hx,hy,cx,cy, topSide, state, cfg, B, hunter, cover)
    : {hx,hy,cx,cy});

  ({ hx, hy, cx, cy } = enforcePairLinkTargets({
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
    ball: B,
    mid
  }));

  // If opponents have ball and net is not imminent, bias toward mid
  {
    const weHaveBall = state.lastHitterTeam === teamSide; const opponentHasBallHF = !weHaveBall;
    const tToN = timeToNet(B, cfg);
    if (opponentHasBallHF && tToN > 0.15){ hx = lerp(hx, mid.x, 0.25); cx = lerp(cx, mid.x, 0.25); }
  }

  // Final lane & cooldown discipline
  ({hx,hy,cx,cy} = laneDisciplineAdjust(hx,hy,cx,cy, topSide, cfg, (B.y < CFG.netY), hunter, cover, B));
  ({hx,hy,cx,cy} = midlineCooldownAdjust(hx,hy,cx,cy, (state.lastHitterTeam !== teamSide), cfg, hunter, cover, B));

  // Hard separation & bounds
  const cov = cfg.coverage || { minSepX:220, minGapY:220 };
  const minGapY = cov.minGapY ?? 220; const minSepX = cov.minSepX ?? 220;
  let dxHC = hx - cx, dyHC = hy - cy;
  if (Math.abs(dyHC) < minGapY){ const push = (minGapY - Math.abs(dyHC)) * 0.5 * Math.sign(dyHC || 1); hy += push; cy -= push; }
  if (Math.abs(dxHC) < minSepX){ const push = (minSepX - Math.abs(dxHC)) * 0.5 * Math.sign(dxHC || 1); hx += push; cx -= push; }
  hx = clamp(hx, LEFT, RIGHT); cx = clamp(cx, LEFT, RIGHT);
  hy = topSide ? Math.min(hy, CFG.netY-CFG.netBuffer) : Math.max(hy, CFG.netY+CFG.netBuffer);
  cy = topSide ? Math.min(cy, CFG.netY-CFG.netBuffer) : Math.max(cy, CFG.netY+CFG.netBuffer);

  // Split-step micro-jitter & speeds
  const splitT = topSide ? (state.splitStepTop||0) : (state.splitStepBot||0);
  const splitBias = splitT > 0 ? 0.6 : 1.0;
  if (splitT > 0) {
    const sDur = Number.isFinite(cfg?.split?.durationCross) ? cfg.split.durationCross : 0.22;
    const f = Math.max(0, Math.min(1, splitT / Math.max(1e-3, sDur))); const j = 6 * f; const dirY = topSide ? -1 : +1;
    hx += (hunter.side==='L' ? -j*0.25 : +j*0.25); hy += dirY * j*0.15;
    cx = lerp(cx, CFG.courtW*0.5, 0.08*f) + (cover.side==='L' ? -j*0.10 : +j*0.10); cy += dirY * j*0.10;
    try {
      const key = topSide ? '_lastSplitLogTop' : '_lastSplitLogBot';
      const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
      if (!state[key] || (now - state[key]) > 250) {
        perception(teamSide, "splitStep", splitT, 0.6);
        state[key] = now;
      }
    } catch(_){}
  }

  // Обновляем HUD‑tx/ty с микропорогом, уважая якорь приёма у cover
  updTxTy(hunter, hx, hy, 1.5);
  updTxTyCoverRespectAnchor(cover, cx, cy, 1.5);
  // Move
  const hunterFrozen = (state.freeze && state.freeze.t>0 && (hunter===P[state.freeze.idx])) || (state.frozenIdx && state.frozenIdx.has( (hunter===A)? i1 : i2 ));
  const coverFrozen  = (state.freeze && state.freeze.t>0 && (cover ===P[state.freeze.idx]))  || (state.frozenIdx && state.frozenIdx.has(  (cover===A)? i1 : i2 ));
  if(!hunterFrozen) moveTo(hunter, hx, hy, 1.0*splitBias, cfg, dt); else moveTo(hunter, hunter.x, hunter.y, 0.0, cfg, dt);
  if(!coverFrozen)  moveTo(cover,  cx, cy, 1.0*splitBias, cfg, dt);  else moveTo(cover,  cover.x,  cover.y, 0.0, cfg, dt);
}

function lineXAtY(x1, y1, x2, y2, yTarget){
  if (y2 === y1) return (x1 + x2) * 0.5;
  const dy = y2 - y1; const t = (yTarget - y1) / dy; const tt = Math.max(0, Math.min(1, t));
  return x1 + (x2 - x1) * tt;
}
