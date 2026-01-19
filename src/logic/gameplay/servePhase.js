// src/logic/gameplay/servePhase.js
import { launchServe } from "./serveLaunch.js";
import { clampReceiveLineDuringServe } from "../core/rules.js";
import { moveTo, orientRacket } from "../../ai/movement/move.js";

export function runServePhase(state, cfg, events, dt){
  // Guards: only in serve phase and with valid serve object
  if (!state || !cfg || state.phase !== 'serve' || !state.serve) return;

  // Ensure events array exists for HUD/logging
  if (!state.events) state.events = [];

  // Safe cfg numbers
  const courtW = Number.isFinite(cfg.courtW) ? cfg.courtW : 1000;
  const courtH = Number.isFinite(cfg.courtH) ? cfg.courtH : 2000;
  const netY   = Number.isFinite(cfg.netY)   ? cfg.netY   : (courtH * 0.5);
  const sDY    = Number.isFinite(cfg.serviceDY) ? cfg.serviceDY : 800;
  const ballR  = Number.isFinite(cfg.ballR) ? cfg.ballR : 6;
  const playerR= Number.isFinite(cfg.playerR) ? cfg.playerR : 16;

  // Helpers to keep objects inside court
  const clampX = (x)=> Math.max(ballR+playerR, Math.min(courtW-ballR-playerR, x));
  const clampY = (y)=> Math.max(ballR+playerR, Math.min(courtH-ballR-playerR, y));

  // One-time enter marker (useful for HUD timelines)
  if (!state._servePhaseEntered) {
    state._servePhaseEntered = true;
    state.events.push({ type: 'serve_phase_enter', team: state.serve.team, side: state.serve.side, attempt: state.serve.second ? 2 : 1 });
  }

  // Safe countdown (in seconds); cap overshoot to avoid huge negative values
  const t0    = Number.isFinite(state.serve.t0) ? state.serve.t0 : 0.35;
  const tPrev = Number.isFinite(state.serve.t)  ? state.serve.t  : t0;
  state.serve.t = Math.max(-0.5, tPrev - (Number.isFinite(dt) ? dt : 0));

  // Throttled countdown tick for HUD (every ~0.1s while ball is held)
  if (state.serve.holdBall) {
    const acc = (state.serve._emitAcc || 0) + (Number.isFinite(dt) ? dt : 0);
    if (acc >= 0.1) {
      state.serve._emitAcc = acc - 0.1;
      state.events.push({ type: 'serve_countdown_tick', t: Math.max(0, state.serve.t), team: state.serve.team, side: state.serve.side });
    } else {
      state.serve._emitAcc = acc;
    }
  } else {
    state.serve._emitAcc = 0;
  }

  // Iterate players
  state.players.forEach((pl, i)=>{
    if (!pl) return;
    orientRacket(pl, state.ball, cfg);

    if (i === state.serve.serverIdx){
      // keep the server still so the ball leaves first
      pl.vx = 0; pl.vy = 0;
      pl.tx = pl.x; pl.ty = pl.y;

      // Keep the ball stuck to the server's racket head before launch
      if (state.serve.holdBall){
        const rk = cfg.racket || { offset: 1.0, headRRatio: 0.7 };
        const headOff = playerR * (rk.offset ?? 1.0);
        const headR   = playerR * (rk.headRRatio ?? 0.7);
        const a = pl.racketA || 0;
        const tNorm = Math.max(0, Math.min(1, 1 - (state.serve.t / (t0 || 1))))
        const wag = 0.06 * Math.sin(tNorm * Math.PI * 1.25);
        const wx = Math.cos(a + wag), wy = Math.sin(a + wag);
        const placeR = headOff + headR + ballR * 0.15;
        state.ball.x = clampX(pl.x + wx * placeR);
        state.ball.y = clampY(pl.y + wy * placeR);
        state.ball.vx = 0; state.ball.vy = 0;
      }
    } else {
      // Pre-serve feint for receiver's partner
      if (state.serve && i === state.serve.receiverMateIdx && (cfg.receiveFeint?.enabled)) {
        const trig  = Math.max(0, cfg.receiveFeint.triggerBeforeS || 0);
        const tLeft = Math.max(0, state.serve.t || 0);
        if (trig > 0 && tLeft > 0 && tLeft <= trig) {
          const base = state.serve.recvMateBase || { x: (pl.tx ?? pl.x), y: (pl.ty ?? pl.y) };
          const k  = 1 - (tLeft / trig);
          const dy = (cfg.receiveFeint.dy || 0) * k;
          const dx = (cfg.receiveFeint.dx || 0) * k;
          const midX = courtW * 0.5;
          const dirX = Math.sign(midX - base.x) || 1;
          const towardCenter = clampX(base.x + dirX * Math.min(Math.abs(midX - base.x), Math.abs(dx)));
          const signY = (pl.team === 'top') ? +1 : -1;
          const towardNet = clampY(base.y + signY * Math.abs(dy));
          pl.tx = towardCenter;
          pl.ty = towardNet;
          state.events.push({ type: 'receive_feint', idx: i, to: { x: pl.tx, y: pl.ty } });
        } else if (state.serve.recvMateBase) {
          pl.tx = state.serve.recvMateBase.x;
          pl.ty = state.serve.recvMateBase.y;
        }
      }
      const tx = (pl.tx ?? pl.x), ty = (pl.ty ?? pl.y);
      moveTo(pl, tx, ty, 0.4, cfg, dt);

      // Pre-serve: keep RECEIVERS behind their service line
      if (state.serve && i !== state.serve.serverIdx) {
        const recvTeamPS = (state.serve.team === 'top') ? 'bottom' : 'top';
        if (pl.team === recvTeamPS){
          const lineY = (recvTeamPS === 'top') ? (netY - sDY) : (netY + sDY);
          if (recvTeamPS === 'top'){
            if (pl.y > lineY - 0.0001){ pl.y = lineY - 0.0001; if (pl.vy > 0) pl.vy = 0; }
            if (pl.ty == null) pl.ty = pl.y;
            if (pl.ty > lineY - 1) pl.ty = lineY - 1;
          } else {
            if (pl.y < lineY + 0.0001){ pl.y = lineY + 0.0001; if (pl.vy < 0) pl.vy = 0; }
            if (pl.ty == null) pl.ty = pl.y;
            if (pl.ty < lineY + 1) pl.ty = lineY + 1;
          }
        }
      }
    }
  });

  // Clamp receive line once per tick (central rule handler)
  clampReceiveLineDuringServe(state, cfg);

  // Launch exactly once
  if (state.serve && state.serve.t <= 0 && !state.serve.launched){
    // Copy a stable reference in case launchServe clears state.serve
    const serve = state.serve;
    const team  = serve.team;
    const side  = serve.side;
    const srvIdx = serve.serverIdx;

    // Mark as launched BEFORE we call launchServe, because that function
    // may switch phase and clear state.serve.
    serve.launched = true;

    // Perform the actual serve launch
    launchServe(state, cfg, events);

    // HUD event using cached values (state.serve may be null now)
    if (state && state.events) {
      state.events.push({ type: 'serve_launched', team, side });
    }

    // Server recovery hold: brief delay after serve input so server
    // doesn't immediately crash the net for a second touch.
    const pl = Number.isInteger(srvIdx) ? state.players[srvIdx] : null;
    if (pl) {
      // Clamp hold to a short window (120–180ms)
      const rawMs = (cfg?.serve?.serverRecoveryHoldMs ?? 300);
      const ms = Math.max(120, Math.min(180, rawMs));
      const nowMs = Date.now();
      pl.recoveryHoldUntilMs = nowMs + Math.max(0, ms);
      // Mark explicit role for downstream movement gating
      pl.isServer = true;

      const hz = state.simHz || 60;
      const frames = Math.max(1, Math.round((Math.max(0, ms) / 1000) * hz));
      const t = Number.isFinite(state.t) ? state.t : null;
      if (t != null) pl.recoveryHoldUntil = t + frames;

      if (state && state.events) state.events.push({ type: 'server_recovery_hold', idx: srvIdx, ms });
    }
  }
}
