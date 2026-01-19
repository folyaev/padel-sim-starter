// src/logic/receive/index.js
// Orchestrates all receive-side behaviour: net-cross resets, hunter/cover, anchors.

import { logEvent } from "../../utils/logger.js";
import { decision, intention, perception } from "../../render/hud/emitters.js";
import { enforcePairLinkForTeam } from "../strategy/pairLink.js";

export function applyReceiveOrchestrator(state, cfg, events, B, isTopBall, dt){
  // === Guards ===
  if (!state || !cfg) return;
  const P = state.players || [];
  if (!Array.isArray(P) || P.length < 4) return;
  if (!state.events) state.events = events || [];

  // === Config Fallbacks ===
  const courtW = Number.isFinite(cfg.courtW) ? cfg.courtW : 1000;
  const courtH = Number.isFinite(cfg.courtH) ? cfg.courtH : 2000;
  const netY   = Number.isFinite(cfg.netY)   ? cfg.netY   : (courtH * 0.5);
  const midX   = courtW * 0.5;

  // === CoverAnchorForce ===
  state.coverAnchorForce ||= { top:0, bottom:0, idxTop:null, idxBottom:null };
  state.coverAnchorForce.top    = Math.max(0, (state.coverAnchorForce.top || 0)    - (dt || 0));
  state.coverAnchorForce.bottom = Math.max(0, (state.coverAnchorForce.bottom || 0) - (dt || 0));

  const idxTop = state.coverAnchorForce.idxTop;
  const idxBottom = state.coverAnchorForce.idxBottom;
  if (state.coverAnchorForce.top > 0 && Number.isInteger(idxTop)) {
    const p = P[idxTop];
    const a = state.backAnchor?.top;
    if (p && a) {
      p.tx = a.x; p.ty = a.y;
      p.anchorHoldT = Math.max(p.anchorHoldT || 0, state.coverAnchorForce.top);
      p.anchorX = a.x; p.anchorY = a.y;
    }
  }
  if (state.coverAnchorForce.bottom > 0 && Number.isInteger(idxBottom)) {
    const p = P[idxBottom];
    const a = state.backAnchor?.bottom;
    if (p && a) {
      p.tx = a.x; p.ty = a.y;
      p.anchorHoldT = Math.max(p.anchorHoldT || 0, state.coverAnchorForce.bottom);
      p.anchorX = a.x; p.anchorY = a.y;
    }
  }

  // === NetCrossHandling ===
  if (state.prevIsTopBall == null) state.prevIsTopBall = isTopBall;
  if (isTopBall !== state.prevIsTopBall) {
    // Reset per-side touch counters and contact flags
    state.touchCounts ||= { top:0, bottom:0 };
    state.touchCounts.top = 0; state.touchCounts.bottom = 0;
    state.lockTeam = null;
    state.sideContactSinceNet ||= { top:false, bottom:false };
    state.sideContactSinceNet.top = false; state.sideContactSinceNet.bottom = false;

    // Optional counters in experimental modes
    if (cfg.experimental?.serveBounce || cfg.experimental?.failRestart) {
      state.groundBounces ||= { top:0, bottom:0 };
      state.groundBounces.top = 0; state.groundBounces.bottom = 0;
    }

    // Early-rally discipline for the RECEIVING side so not both rush the tape
    state.halfFirstHold ||= { top:0, bottom:0 };
    const recvTeam = isTopBall ? 'top' : 'bottom';
    const holdDur = Number.isFinite(cfg?.receive?.halfFirstHold) ? cfg.receive.halfFirstHold : 0.18;
    state.halfFirstHold[recvTeam] = Math.max(state.halfFirstHold[recvTeam] || 0, holdDur);
    try {
      // safe emit
      const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
      const key = recvTeam === 'top' ? '_lastHalfFirstTop' : '_lastHalfFirstBot';
      if (!state[key] || (now - state[key]) > 350) {
        intention(recvTeam, 'half-first-hold', 0.75, 'short');
        state[key] = now;
      }
    } catch (_) {}

    // Reset hunter-lock on side change (receiving side only)
    state.hunterLock  ||= { top:null, bottom:null };
    state.hunterLockT ||= { top:0,    bottom:0    };
    state.hunterLock[recvTeam]  = null;
    state.hunterLockT[recvTeam] = 0;

    // Rule: only enforce floor-first after serve phase
    if (state.phase === 'serve') {
      state.floorLatched = false;
      state.awaitLandingTeam = recvTeam;
      state.firstContact = null; // 'floor' | 'wall'
    } else {
      // In rally, clear any leftover awaiting state
      state.awaitLandingTeam = null;
      state.floorLatched = true;
    }
    try {
      // safe emit
      const primary = (state.phase === 'serve') ? 'awaitLanding:set' : 'floorLatched:true';
      decision(recvTeam, 'receive', { primary }, 0.7);
    } catch (_) {}

    // Split-step for receiving side
    const sDur = Number.isFinite(cfg?.split?.durationCross) ? cfg.split.durationCross : 0.08;
    if (isTopBall) { state.splitStepTop = Math.max(state.splitStepTop || 0, sDur); }
    else           { state.splitStepBot = Math.max(state.splitStepBot || 0, sDur); }
    try {
      // safe emit
      const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
      const k = isTopBall ? '_lastSplitInitTop' : '_lastSplitInitBot';
      if (!state[k] || (now - state[k]) > 320) {
        perception(isTopBall ? 'top' : 'bottom', 'split:init', sDur, 0.6);
        state[k] = now;
      }
    } catch (_) {}
    if (state && state.events) state.events.push({ type:'split_step', team: (isTopBall?'top':'bottom'), dur: sDur, trigger:'cross' });

    // --- Приём: кто охотится, кто страхует глубоко ---
    const recvSide = ((B?.x ?? midX) < midX) ? 'L' : 'R';
    try {
      // safe emit
      decision(recvTeam, 'positioning', { primary: `receive:assign:${recvSide}` }, 0.8);
    } catch (_) {}

    // Лочим hunter на короткое окно — гонится только принимающий с этой стороны
    const lockSec = Number.isFinite(cfg?.decisions?.receive?.holdSec) ? cfg.decisions.receive.holdSec : 0.70;
    state.hunterLock[recvTeam]  = recvSide;
    state.hunterLockT[recvTeam] = Math.max(state.hunterLockT[recvTeam] || 0, lockSec);
    try {
      // safe emit
      decision(recvTeam, 'positioning', { primary: `receive:lock:${recvSide}`, factors:[{factor:'holdSec',weight:1,value:lockSec}] }, 0.8);
    } catch (_) {}
    if (state && state.events) {
      state.events.push({ type:'role_assign', team: recvTeam, hunterSide: recvSide, lockSec });
    }

    // Определяем индексы пары надёжно (учитываем явные индексы в state, если заданы)
    const pairIdx = isTopBall ? (state.teamTopIdxs || [0,1]) : (state.teamBotIdxs || [2,3]);
    let idxL = pairIdx.find(i => P[i]?.side === 'L');
    let idxR = pairIdx.find(i => P[i]?.side === 'R');
    if (!Number.isInteger(idxL) || !Number.isInteger(idxR)) {
      // фолбэк: просто возьмём два существующих индекса пары
      const existing = pairIdx.filter(i => Number.isInteger(i) && P[i]);
      idxL = existing[0]; idxR = existing[1];
    }
    const hunterIdx = (recvSide === 'L') ? idxL : idxR;
    const coverIdx  = (recvSide === 'L') ? idxR : idxL;
    if (!Number.isInteger(hunterIdx) || !Number.isInteger(coverIdx)) return;

    // Партнёра паркуем у задней/боковой
    state.backAnchor ||= {};
    state.backAnchorHold ||= { top:0, bottom:0 };
    const sidePad = Number.isFinite(cfg?.decisions?.receive?.sidePad) ? cfg.decisions.receive.sidePad : 100;
    const backPad = Number.isFinite(cfg?.decisions?.receive?.backPad) ? cfg.decisions.receive.backPad : 120;
    const sideMargin = Number.isFinite(cfg.sideMargin) ? cfg.sideMargin : 0;
    const playerR = Number.isFinite(cfg.playerR) ? cfg.playerR : 16;
    const anchorX = (recvSide === 'L')
      ? (sideMargin + playerR + sidePad)
      : (courtW - (sideMargin + playerR + sidePad));
    const anchorY = (recvTeam === 'top')
      ? (playerR + backPad)
      : (courtH - (playerR + backPad));

    const coverPid = P[coverIdx]?.id || P[coverIdx]?.label || P[coverIdx]?.name || P[coverIdx]?.side || `${recvTeam}-cover`;
    state.backAnchor[recvTeam] = { x: anchorX, y: anchorY };
    state.backAnchorHold[recvTeam] = Math.max(state.backAnchorHold[recvTeam] || 0, 1.0);
    try {
      // safe emit
      decision(coverPid, 'positioning', { primary: 'anchor:set', factors:[{factor:'x,y',weight:1,value:{x:Math.round(anchorX),y:Math.round(anchorY)}}] }, 0.75);
      intention(coverPid, 'anchor:receive', 0.8, 'short');
    } catch (_) {}

    // На короткое время фиксируем прикрывающего на якоре
    state.coverAnchorForce ||= { top:0, bottom:0, idxTop:null, idxBottom:null };
    if (recvTeam === 'top') {
      state.coverAnchorForce.top = Math.max(state.coverAnchorForce.top || 0, lockSec + 0.15);
      state.coverAnchorForce.idxTop = coverIdx;
    } else {
      state.coverAnchorForce.bottom = Math.max(state.coverAnchorForce.bottom || 0, lockSec + 0.15);
      state.coverAnchorForce.idxBottom = coverIdx;
    }
    try {
      // safe emit
      const v = state.coverAnchorForce[recvTeam] || 0;
      perception(recvTeam, 'coverAnchorForce', v, 0.6);
    } catch (_) {}

    // Легко назначим цели прикрывающему сразу (чтобы не ждать следующего кадра)
    const anch = state.backAnchor[recvTeam];
    if (anch) {
      const PC = P[coverIdx];
      if (PC) {
        PC.tx = anch.x;
        PC.ty = anch.y;
      }
    }

    // Принудительное «разлипание» пары на входе: если hunter/cover слишком близко —
    // отправляем cover в центр/глубже на якорь
    {
      const PH = P[hunterIdx];
      const PC = P[coverIdx];
      if (PH && PC) {
        const minPx = Math.max(160, Math.min(200, cfg?.receive?.unclumpMinPx ?? 180));
        const d = Math.hypot((PH.x||0)-(PC.x||0), (PH.y||0)-(PC.y||0));
        if (d < minPx) {
          const into = state.backAnchor?.[recvTeam] || { x: (midX), y: (recvTeam==='top' ? (state.courtTopY||0) + 200 : (state.courtBotY||courtH) - 200) };
          PC.tx = into.x; PC.ty = into.y;
          PC.anchorHoldT = Math.max(PC.anchorHoldT||0, 0.45);
          PC.anchorX = into.x; PC.anchorY = into.y;
          try { decision(recvTeam, 'positioning', { primary: 'unclump:cover', factors:[{factor:'minPx',weight:1,value:minPx}] }, 0.8); } catch(_){}
          if (state && state.events) state.events.push({ type:'unclump_cover', team: recvTeam, minPx });
        }
      }
    }

    // Debug события
    try {
      // safe emit
      logEvent(state, "ANCHOR", {
        team: recvTeam,
        coverIdx,
        hunterAssigned: recvSide,
        coverAnchorForce: state.coverAnchorForce[recvTeam],
        backAnchor: state.backAnchor?.[recvTeam]
      });
    } catch (e) { /* do not break sim */ }
    if (events) {
      const coverSideLabel = (recvSide === 'L') ? 'R' : 'L';
      events.push({ type:'dbg_anchor', team: recvTeam, coverSide: coverSideLabel, x: anchorX, y: anchorY, t: (state.coverAnchorForce[recvTeam] || 0) });
    }

    state.prevIsTopBall = isTopBall;

    // Serve rule: allow everyone to move after first cross
    if (state.frozenIdx && typeof state.frozenIdx.clear === 'function') state.frozenIdx.clear();
  }
  enforcePairLinkForTeam(state, cfg, 'top', { ball: B, useTargets: true });
  enforcePairLinkForTeam(state, cfg, 'bottom', { ball: B, useTargets: true });

  // --- End of orchestrator step ---
}

export { applyStrictReceiveDiscipline } from "./discipline.js";
export { applyReceiveDiscipline } from "./discipline.js";
export { applyReceiveFrameGuards } from "./frameGuards.js";
export { applyServeReceive } from "./serveReceive.js";
export { tryHit } from "../shot/tryHit.js";
