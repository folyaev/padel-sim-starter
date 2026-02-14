// src/logic/receive/frameGuards.js
// Groups all per-frame receive-side guards & helpers into a single call.
import { clampReceiveLineDuringServe } from "../core/rules.js";
import { softClampReceiveTargets, applyReceiveIdleMotion } from "./serveReceive.js";
import { applyStrictReceiveDiscipline } from "./discipline.js";
import { applyServeEnforcement, applyPostServeMeshAfterBounce } from "../gameplay/faults.js";
import { approachPocketFor as glassPocketFor, predictAfterBackBounce } from "../../ai/prediction/glass.js";
import { setCallout } from "../strategy/callouts.js";
import { decision } from "../../utils/logger.js";
import { decision as trackDecision, intention, perception } from "../../render/hud/emitters.js";
import { clamp } from "../../utils/math.js";

function midSign(x, midX){
  if (!Number.isFinite(x)) return 0;
  if (!Number.isFinite(midX)) midX = 0;
  const dx = x - midX;
  if (Math.abs(dx) < 1e-6) return 0;
  return dx > 0 ? 1 : -1;
}

// Keep both receivers disciplined along the midline while waiting for the legal first bounce.
// - prevents crossing to partner's half pre-bounce
// - ensures a minimal X-separation to avoid "merging" visuals
function clampMidlineOnReceive(state, cfg, recvTop){
  const P = state?.players || [];
  // Callers pass explicit receiving side (`recvTop`), not ball-half.
  const recvTeam = recvTop ? 'top' : 'bottom';
  const teamIdx = (recvTeam === 'top')
    ? (state.teamTopIdxs || [0,1])
    : (state.teamBotIdxs || [2,3]);
  const a = P[teamIdx[0]]; const b = P[teamIdx[1]];
  if (!a || !b) return;
  const pidA = a.id || a.label || a.name || a.side || (recvTeam === 'top' ? 'top-0' : 'bot-2');
  const pidB = b.id || b.label || b.name || b.side || (recvTeam === 'top' ? 'top-1' : 'bot-3');

  // use real court midline (courtW/2) instead of x=0
  const courtW = Number.isFinite(cfg?.courtW) ? cfg.courtW : 1000;
  const midX = courtW * 0.5;

  // 1) do not cross partner half before first legal bounce
  // pull target X back toward current X if it flips side
  for (const p of [a,b]){
    if (!p) continue;
    const sx = midSign(p.x, midX);
    const tx = p.tx ?? p.x;
    const sxT = midSign(tx, midX);
    if (sx !== 0 && sxT !== 0 && sx !== sxT){
      // pull 95% toward current side (softer, less braking on first step)
      p.tx = 0.95 * p.x + 0.05 * tx;
      try {
        const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
        if (!p._lastRecvMidClampTs || (now - p._lastRecvMidClampTs) > 250) {
          const id = (p===a) ? pidA : pidB;
          trackDecision(id, "positioning", { primary: "recv:mid-cross-prevent" }, 0.75);
          p._lastRecvMidClampTs = now;
        }
      } catch(_){}
    }
  }

  // If contact is imminent, do NOT enforce min separation — let players attack the ball
  const etaMinSep = state?.ball?.etaToFloor;
  if (typeof etaMinSep === 'number' && etaMinSep < 0.65) {
    return decision(state, "clampMidlineOnReceive", {
      reason: { skipMinSep: true, eta: etaMinSep },
      before: { a:{x:a.x,y:a.y,tx:a.tx,ty:a.ty}, b:{x:b.x,y:b.y,tx:b.tx,ty:b.ty} },
      after: { a:{x:a.x,y:a.y,tx:a.tx,ty:a.ty}, b:{x:b.x,y:b.y,tx:b.tx,ty:b.ty} }
    });
  }

  // 2) maintain minimal separation in X between receivers (targets)
  const sep = (cfg?.receive?.minSepOnReceive ?? 110);
  const ax = a.tx ?? a.x; const bx = b.tx ?? b.x;
  const dx = ax - bx;
  if (Math.abs(dx) < sep){
    const push = 0.5 * (sep - Math.abs(dx));
    if (dx >= 0){
      a.tx = ax + push;
      b.tx = bx - push;
    } else {
      a.tx = ax - push;
      b.tx = bx + push;
    }
  }
  try {
    if (Math.abs(dx) < sep) {
      trackDecision(recvTeam, "positioning", { primary: "recv:min-sep", factors:[{factor:"sep",weight:1,value:sep}] }, 0.7);
    }
  } catch(_){}

  // 3) Explicit split across halves before first bounce.
  // If both targets ended up on the same side of mid, nudge them to their own halves
  // within the lane slack. This prevents the visual "merge" when both gravitate to mid.
  {
    const slack = (cfg?.laneBias?.crossSlack ?? 70);
    const sidePad = (cfg?.sideMargin ?? 40) + (cfg?.playerR ?? 22);
    const halfWidth = (cfg?.courtW ?? 1000) * 0.5 - sidePad;
    const minHalfPad = Math.max(slack + 40, Math.min(halfWidth * 0.38, 180)); // extra buffer vs mid to avoid jitter
    const bothLeft  = (ax <= midX) && (bx <= midX);
    const bothRight = (ax >= midX) && (bx >= midX);
    if (bothLeft){
      if (a.side === 'R') a.tx = Math.max(a.tx ?? a.x, midX + slack);
      if (b.side === 'R') b.tx = Math.max(b.tx ?? b.x, midX + slack);
    } else if (bothRight){
      if (a.side === 'L') a.tx = Math.min(a.tx ?? a.x, midX - slack);
      if (b.side === 'L') b.tx = Math.min(b.tx ?? b.x, midX - slack);
    }

    // Stronger box-centering on own halves (even if not both on the same side):
    // push L to the left box, R to the right box by at least minHalfPad from mid.
    if (a.side === 'L') a.tx = Math.min(a.tx ?? a.x, midX - minHalfPad);
    if (a.side === 'R') a.tx = Math.max(a.tx ?? a.x, midX + minHalfPad);
    if (b.side === 'L') b.tx = Math.min(b.tx ?? b.x, midX - minHalfPad);
    if (b.side === 'R') b.tx = Math.max(b.tx ?? b.x, midX + minHalfPad);

    // If they are physically overlapped near mid, break symmetry with a tiny immediate nudge.
    // This avoids a visual "merge" when both had identical x and zero vx.
    const posDx = (a.x ?? ax) - (b.x ?? bx);
    if (Math.abs(posDx) < 6 && Math.abs((a.tx ?? a.x) - (b.tx ?? b.x)) > 30){
      a.x -= 6; b.x += 6; // small, single-frame split
    }

    // Vertical staggering (receive coverage): ensure hunter a bit closer to net than cover.
    // Determine hunter side by ball X vs mid; assign roles by player.side to make it deterministic here.
    const by = (state?.ball && Number.isFinite(state.ball.y)) ? state.ball.y : (cfg?.netY ?? 1000);
    const bxNow = (state?.ball && Number.isFinite(state.ball.x)) ? state.ball.x : midX;
    const hunterSide = (bxNow < midX) ? 'L' : 'R';
    const H = (a.side === hunterSide) ? a : (b.side === hunterSide ? b : a);
    const C = (H === a) ? b : a;
    const minGapY = (cfg?.receive?.minGapYOnReceive ?? 160);
    const netY = Number.isFinite(cfg?.netY) ? cfg.netY : (cfg?.courtH ? cfg.courtH * 0.5 : 1000);
    const isTopRecv = (recvTeam === 'top');
    // read target Y first (fallback to current)
    const hty = H.ty ?? H.y; const cty = C.ty ?? C.y;
    const lerpY = (cur, tgt)=> cur + (tgt - cur) * 0.35; // smooth to avoid visible jitter
    if (isTopRecv) {
      if (!Number.isFinite(H.ty)) H.ty = hty;
      if (!Number.isFinite(C.ty)) C.ty = cty;
      const have = (H.ty - C.ty);
      const wantC = have >= minGapY ? C.ty : Math.max(C.ty - (minGapY - have), (C?.playerR || 22) + 60);
      const wantH = Math.min(H.ty, netY - 1);
      C.ty = lerpY(C.ty, wantC);
      H.ty = lerpY(H.ty, wantH);
    } else {
      if (!Number.isFinite(H.ty)) H.ty = hty;
      if (!Number.isFinite(C.ty)) C.ty = cty;
      const have = (C.ty - H.ty);
      const wantC = have >= minGapY ? C.ty : Math.min(C.ty + (minGapY - have), (cfg?.courtH ?? 2000) - ((C?.playerR || 22) + 60));
      const wantH = Math.max(H.ty, netY + 1);
      C.ty = lerpY(C.ty, wantC);
      H.ty = lerpY(H.ty, wantH);
    }
    try {
      if (bothLeft || bothRight) {
        trackDecision(recvTeam, "positioning", { primary: "recv:split-halves", factors:[{factor:"slack",weight:1,value:slack}] }, 0.7);
      }
    } catch(_){}
  }
  decision(state, "clampMidlineOnReceive", {
    reason: { minSepOnReceive: sep, midX },
    before: { a:{x:a.x,y:a.y,tx:a.tx,ty:a.ty}, b:{x:b.x,y:b.y,tx:b.tx,ty:b.ty} },
    after: { a:{x:a.x,y:a.y,tx:a.tx,ty:a.ty}, b:{x:b.x,y:b.y,tx:b.tx,ty:b.ty} }
  });
}

function hasActiveIntercept(p){
  return p && p.intent === 'interceptEarly' && p.intentPos && (p.intentPos.until||0) > Date.now();
}

export function applyReceiveFrameGuards(state, cfg, events, B, dt, isTopBall){
  const t = state?.t || 0;
  // Run guards only during real serve/receive phases
  const sj = state?.serveJudge;
  const inServePhase = state?.phase === 'serve' || state?.phase === 'post-serve';
  const awaiting = !!state?.awaitLandingTeam; // orchestrator sets this for receiving side on cross
  const receiveActive = (sj && sj.active && !sj.landed) || inServePhase || awaiting;
  if (!receiveActive) return; // do nothing mid-rally

  // --- Serve receive prep: mark awaiting team, enable split-step, drop anchors ---
  (function serveReceivePrep(){
    // During active serve-judge (pre‑bounce on serve), refresh helpers for recv team only.
    if (sj && sj.active && !sj.landed) {
      const serveTeam = state.serveTeam || (isTopBall ? 'top' : 'bottom');
      const recvTeam  = (serveTeam === 'top') ? 'bottom' : 'top';

      // who is awaiting first legal bounce — set only in strict serve window
      state.awaitLandingTeam = recvTeam;

      const serveKey = `${recvTeam}:${state.serve?.team ?? ''}:${state.serve?.side ?? ''}:${state.serve?.t ?? 0}:${state.serve?.second ? 2 : 1}`;
      if (state._serveRecvPrimeKey !== serveKey){
        state._serveRecvPrimeKey = serveKey;
        const P = state.players || [];
        const idxs = recvTeam === 'top' ? (state.teamTopIdxs || [0,1]) : (state.teamBotIdxs || [2,3]);
        const leftIdx = idxs.find(i => P[i] && P[i].side === 'L') ?? idxs[0] ?? null;
        const rightIdx = idxs.find(i => P[i] && P[i].side === 'R') ?? idxs[(idxs.length>1)?1:0] ?? null;
        const courtW = cfg.courtW || 1000;
        const courtH = cfg.courtH || 2000;
        const netY = cfg.netY || (courtH * 0.5);
        const recvCfg = cfg.receive || {};
        const sideMargin = cfg.sideMargin || 40;
        const playerR = cfg.playerR || 22;
        const serveSidePad = recvCfg.serveSidePad ?? 60;
        const serveBackPad = recvCfg.serveBackPad ?? 80;
        const serveDepthBase = recvCfg.serveDepth ?? 420;
        const serveDepthSecond = recvCfg.secondServeDepth ?? (serveDepthBase + 40);
        const serveDepth = (state.serve?.second ? serveDepthSecond : serveDepthBase);
        const serveOffset = recvCfg.serveOffsetY ?? 130;
        const splitPrimeDur = recvCfg.splitPrimeDuration ?? 0.45;
        const glassPrimeY = recvCfg.glassPrimeY ?? 115;
        const ballR = cfg.ballR || 14;
        const baseXL = sideMargin + playerR + serveSidePad;
        const baseXR = courtW - baseXL;
        const glassYTop = Math.max(ballR + 12, glassPrimeY);
        const glassYBot = Math.min(courtH - (ballR + 12), courtH - glassPrimeY);
        const depthYTop = Math.max(glassYTop + serveBackPad, netY - serveDepth);
        const depthYBot = Math.min(glassYBot - serveBackPad, netY + serveDepth);

        function primePlayer(pl, x, y, sprint=true){
          if (!pl) return;
          pl.anchorX = x;
          pl.anchorY = y;
          pl.anchorHoldT = Math.max(pl.anchorHoldT || 0, 0.85);
          pl.tx = x; pl.ty = y;
          if (sprint) pl.sprint = true;
        }

        if (leftIdx != null){
          const yL = recvTeam === 'top' ? glassYTop : glassYBot;
          primePlayer(P[leftIdx], baseXL, yL);
        }
        if (rightIdx != null){
          const midShift = (recvTeam === 'top') ? -serveSidePad * 0.25 : serveSidePad * 0.25;
          const xR = clamp((courtW * 0.5) + midShift, baseXL + 30, baseXR - 30);
          const yR = recvTeam === 'top' ? depthYTop : depthYBot;
          primePlayer(P[rightIdx], xR, yR);
        }

        if (recvTeam === 'top') state.splitStepTop = Math.max(state.splitStepTop || 0, splitPrimeDur);
        else state.splitStepBot = Math.max(state.splitStepBot || 0, splitPrimeDur);

        try {
          setCallout(state, recvTeam, 'glass_hug', { side: 'left', source: 'serve_prime' }, now, Math.max(90, Math.round(splitPrimeDur * (state.simHz||60))));
        } catch(_){}
      }

      // loosen anchors for receive team
      state.coverAnchorForce = state.coverAnchorForce || { top:0, bottom:0 };
      state.coverAnchorForce[recvTeam] = 0.0;

      state.backAnchorHold = state.backAnchorHold || {};
      state.backAnchorHold[recvTeam] = 0;

      state.halfFirstHold = state.halfFirstHold || {};
      state.halfFirstHold[recvTeam] = 0.0;

      // ~0.4s boost, scaled by simHz if present
      const hz = state.simHz || 60;
      const boostFrames = Math.max(1, Math.round(0.40 * hz));
      state.receiveBoostUntil = Math.max(state.receiveBoostUntil || 0, t + boostFrames);
    }
  })();

  (function serveBackUrgency(){
    if (!(sj && sj.active && !sj.landed)) return;
    const recvTeam = state.awaitLandingTeam || (sj.recv ?? ((state.serveTeam === 'top') ? 'bottom' : 'top'));
    if (!recvTeam) return;
    if (!state.ball) return;
    const Bcur = state.ball;
    const netY = Number.isFinite(cfg?.netY) ? cfg.netY : ((cfg?.courtH ?? 2000) * 0.5);
    const courtW = cfg?.courtW ?? 1000;
    const courtH = cfg?.courtH ?? 2000;
    const ballR = cfg?.ballR ?? 14;
    const onHalf = (recvTeam === 'top') ? (Bcur.y < netY) : (Bcur.y > netY);
    if (!onHalf) {
      if (state.glassChaseTarget && state.glassChaseTarget[recvTeam]?.source === 'serve') {
        state.glassChaseTarget[recvTeam] = null;
      }
      return;
    }
    const vy = Bcur.vy || 0;
    const towardBack = (recvTeam === 'top') ? (vy < 0) : (vy > 0);
    if (!towardBack) {
      if (state.glassChaseTarget && state.glassChaseTarget[recvTeam]?.source === 'serve') {
        state.glassChaseTarget[recvTeam] = null;
      }
      return;
    }
    const backY = (recvTeam === 'top') ? ballR : (courtH - ballR);
    const dist = Math.max(ballR, Math.abs(Bcur.y - backY));
    const sp   = Math.max(0.001, Math.abs(vy));
    const tToBack = (dist / sp) / 60;
    if (tToBack > 1.4) return;
    if (!state.forceChaseCurrent) state.forceChaseCurrent = { top:0, bottom:0 };
    const boost = Math.max(1.0, 1.5 - Math.min(0.7, tToBack));
    state.forceChaseCurrent[recvTeam] = Math.max(state.forceChaseCurrent[recvTeam] || 0, boost);

    const sideBase = (cfg.sideMargin || 40) + (cfg.playerR || 22);
    const chasePad = (cfg.receive?.serveSidePad ?? 60);
    const baseX = (Bcur.x < (courtW * 0.5)) ? (sideBase + chasePad) : (courtW - (sideBase + chasePad));
    const candidate = predictAfterBackBounce(Bcur, cfg);
    const pocket = glassPocketFor({ team: recvTeam }, { x: candidate?.x ?? baseX, y: candidate?.y ?? ((recvTeam === 'top') ? ballR : (courtH - ballR)) }, cfg);
    let targetX = clamp(pocket?.x ?? baseX, sideBase, courtW - sideBase);
    targetX = 0.85 * targetX + 0.15 * baseX;
    const targetY = (recvTeam === 'top') ? (ballR + 28) : (courtH - (ballR + 28));
    const simHz = state.simHz || 60;
    const expire = (state.t || 0) + Math.round(simHz * Math.min(1.6, Math.max(1.0, tToBack * 1.4)));
    if (!state.glassChaseTarget) state.glassChaseTarget = { top:null, bottom:null };
    state.glassChaseTarget[recvTeam] = { x: targetX, y: targetY, until: expire, source: 'serve' };
    try {
      setCallout(state, recvTeam, 'glass_hug', { side: targetX < (cfg.courtW*0.5) ? 'left' : 'right' }, now, Math.max(90, expire - simT));
    } catch(_){}

    const idxs = recvTeam === 'top' ? (state.teamTopIdxs || [0,1]) : (state.teamBotIdxs || [2,3]);
    for (const idx of idxs){
      const pl = state.players[idx];
      if (!pl) continue;
      pl.sprint = true;
      if (pl.anchorHoldT) pl.anchorHoldT = 0;
    }
  })();

  // 1) Жёсткий запрет пересечения сервисной линии до первого легального отскока
  clampReceiveLineDuringServe(state, cfg);

  // 2) Естественное преддвижение принимающих — это безопасно всегда
  applyReceiveIdleMotion(state, cfg, dt);

  // 3) Если есть аварийный перехват (intent='interceptEarly') —
  //    НЕ тянем игроков назад softClamp/discipline в этот кадр.
  const P = state?.players || [];
  const teamIdx = isTopBall ? (state?.teamTopIdxs || [0,1]) : (state?.teamBotIdxs || [2,3]);

  // --- HUD heartbeat for receivers: dist & eta to BALL ---
  try {
    const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    for (const i of teamIdx) {
      const p = P[i];
      if (!p) continue;
      if (!p._hudGuardPulseTs || (now - p._hudGuardPulseTs) > 240) {
        const bx = (B && Number.isFinite(B.x)) ? B.x : (state?.ball?.x ?? 0);
        const by = (B && Number.isFinite(B.y)) ? B.y : (state?.ball?.y ?? 0);
        const dx = bx - (p.x ?? 0);
        const dy = by - (p.y ?? 0);
        const dist = Math.hypot(dx, dy);
        // rough ETA only if moving toward the ball
        const vx = p.vx || 0, vy = p.vy || 0;
        const along = vx * dx + vy * dy; // скалярная проекция
        const speed = Math.hypot(vx, vy);
        const pid = p.id || p.label || p.name || p.side || (isTopBall ? 'top' : 'bottom');
        perception(pid, 'dist', Math.round(dist), 0.35);
        if (speed > 0.1 && along > 0) {
          const eta = dist / (speed + 1e-6); // сек
          perception(pid, 'eta', Math.round(eta * 1000), 0.30);
          p._hudEtaCleared = false;
        } else if (!p._hudEtaCleared) {
          // явный сигнал HUD: сейчас прямой ETA не считаем
          perception(pid, 'eta', null, 0.20);
          p._hudEtaCleared = true;
        }
        p._hudGuardPulseTs = now;
      }
    }
  } catch(_){/* no-op */}

  let emergency = teamIdx.some(i => hasActiveIntercept(P[i]));

  // Promote to emergency when ETA is short or hunter is already closest
  const team = isTopBall ? 'top' : 'bottom';
  const hunterPidGuess = state?.roles?.[team]?.hunterPid ?? teamIdx.reduce((best, i) => {
    const pi = P[i];
    const d = Math.hypot((B?.x ?? 0) - (pi?.x ?? 0), (B?.y ?? 0) - (pi?.y ?? 0));
    const db = Math.hypot((B?.x ?? 0) - (P[best]?.x ?? 0), (B?.y ?? 0) - (P[best]?.y ?? 0));
    return d < db ? i : best;
  }, teamIdx[0]);
  const hp = P[hunterPidGuess];
  const eta = typeof B?.etaToFloor === 'number' ? B.etaToFloor : Number.POSITIVE_INFINITY;
  const distHunter = hp ? Math.hypot((B?.x ?? 0) - hp.x, (B?.y ?? 0) - hp.y) : Number.POSITIVE_INFINITY;
  const etaTrigger = eta < 0.55 || distHunter < 220;

  if (!emergency && eta < 0.70 && distHunter > 200) {
    try {
      const pid = hp?.id || hp?.label || hp?.name || hp?.side || team;
      intention(pid, 'prepareIntercept', 0.6, 'soon');
    } catch(_){}
  }

  // Promote to a real intercept intent when ETA is short or the nearest defender is close.
  if (!emergency && etaTrigger && hp){
    const until = Date.now() + 380; // short latch window (~0.38s)
    hp.intent = 'interceptEarly';
    hp.intentPos = { x: B.x, y: B.y, until };
    // make sure anchors won't fight the dash
    hp.anchorHoldT = 0;
    try {
      const pid = hp.id || hp.label || hp.name || hp.side || team;
      intention(pid, 'interceptEarly', 0.9, 'immediate');
      trackDecision(team, 'receive', { primary: 'intercept:latch', factors:[{factor:'eta',weight:1,value:Math.round((eta||0)*1000)}] }, 0.85);
    } catch(_){}
    emergency = true;
  }

  if (emergency) {
    if (!hp._lastInterceptTs || t - hp._lastInterceptTs > 12) {
      hp._lastInterceptTs = t;
    } else {
      emergency = false;
    }
  }

  if (emergency){
    // Дополнительно снимаем якорь у тех, кто бежит на перехват —
    // чтобы якорь не подменял intent-цель в движке.
    for (const i of teamIdx){
      const p = P[i];
      if (hasActiveIntercept(p)){
        p.anchorHoldT = 0;
        try {
          const pid = p.id || p.label || p.name || p.side || (isTopBall ? 'top' : 'bottom');
          intention(pid, 'intercept:unlock-anchor', 0.85, 'immediate');
        } catch(_){}
      }
    }
    try { trackDecision(isTopBall ? 'top' : 'bottom', 'receive', { primary: 'emergency' }, 0.8); } catch(_){}
    decision(state, "applyReceiveFrameGuards", {
      reason: { emergency:true, eta, distHunter },
      players: teamIdx.map(i => ({i, x:P[i].x, y:P[i].y, tx:P[i].tx, ty:P[i].ty, intent:P[i].intent}))
    });
  } else {
    // 4) Обычные мягкие клампы и дисциплина приёма
    // During serve, keep only a very soft midline guard; skip discipline/softClamp to avoid braking first step.
    const awaitTeam = state.awaitLandingTeam; // set by orchestrator on cross or by serve prep
    const hasAwait = awaitTeam === 'top' || awaitTeam === 'bottom';
    if (state.phase === 'serve') {
      const recvTop = (state.serveTeam === 'bottom');
      clampMidlineOnReceive(state, cfg, recvTop);
      try { applyStrictReceiveDiscipline(state, cfg, events, recvTop, B); } catch(_){}
    } else if (hasAwait) {
      const recvTop = (awaitTeam === 'top');
      clampMidlineOnReceive(state, cfg, recvTop);
      softClampReceiveTargets(state, cfg);
      // Apply strict discipline only for the actual awaiting team right after cross
      try { applyStrictReceiveDiscipline(state, cfg, events, recvTop, B); } catch(_){}
    }
    try { trackDecision(isTopBall ? 'top' : 'bottom', 'receive', { primary: 'routine' }, 0.7); } catch(_){ }
    decision(state, "applyReceiveFrameGuards", {
      reason: { emergency:false, phase: state.phase, eta, distHunter },
      players: teamIdx.map(i => ({i, x:P[i].x, y:P[i].y, tx:P[i].tx, ty:P[i].ty}))
    });
  }

  // 5) Штрафы и сетка после подачи
  applyServeEnforcement(state, cfg, events, B);
  applyPostServeMeshAfterBounce(state, cfg, events, B);
}
