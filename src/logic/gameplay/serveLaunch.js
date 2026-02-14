// src/logic/gameplay/serveLaunch.js
import { serviceBoxRect } from "../core/geom.js";

// Launch the serve ball, validate foot-faults, and arm serve-judging.
// Mirrors the inline logic that used to live in PadelLivelyRallyV121.jsx.
export function launchServe(state, cfg, events){
  if (!state?.serve) return;
  const sCfg = (cfg && cfg.serve) || {};
  const vyMul       = (sCfg.vyMul ?? 1.0);
  const speedMul    = (sCfg.speedMul ?? 1.0);
  const topSpinAdd  = (sCfg.topSpinAdd ?? 0.0);
  const sideSpinMul = (sCfg.sideSpinMul ?? 1.0);
  const jitterMul   = (sCfg.jitterMul ?? 1.0);

  const { team, side } = state.serve;
  const isTop = (team === 'top');
  const toTop = !isTop; // the ball flies to the opposite half

  // --- Foot-fault validator (server behind own service line + correct lateral lane) ---
  {
    const S = state.players[state.serve.serverIdx];
    const lineY = isTop ? (cfg.netY - cfg.serviceDY) : (cfg.netY + cfg.serviceDY);
    const midX = cfg.courtW * 0.5;
    const tol = 2; // small tolerance to avoid float jitter

    // Hard-clamp server into a legal region just before strike
    if (isTop) {
      if (S.y > lineY - tol) S.y = lineY - tol;
    } else {
      if (S.y < lineY + tol) S.y = lineY + tol;
    }
    if (side === 'R' && S.x < midX + tol) S.x = midX + tol;
    if (side === 'L' && S.x > midX - tol) S.x = midX - tol;

    // Validate after clamping
    const behind = isTop ? (S.y <= lineY - tol) : (S.y >= lineY + tol);
    const correctSide = (side === 'R') ? (S.x >= midX + tol) : (S.x <= midX - tol);
    if (!behind || !correctSide){
      // Пусть внешний код вызовет serveFault; здесь лишь пометим событие
      events && events.push({ type: 'fault_serve', reason: 'serve_foot_fault' });
      return; // caller должен обработать fault
    }
  }

  // --- Target pick (T / body / corner), safer on 2nd serve ---
  const boxMidX = cfg.courtW * 0.50;
  const boxYTop = cfg.netY - 240;
  const boxYBot = cfg.netY + 240;
  const isSecond  = !!state.serve.second;
  // Softer mix: fewer extreme corners to avoid fence after bounce
  const pCorner   = isSecond ? 0.10 : 0.18;
  const pBody     = isSecond ? 0.56 : 0.46;
  const r = Math.random();
  let mode = 'T';
  if (r < pCorner) mode = 'corner'; else if (r < pCorner + pBody) mode = 'body';

  let targetX, targetY;
  const isDeuce = (side === 'R');
  if (mode === 'corner'){
    targetX = isDeuce ? (cfg.courtW * 0.29) : (cfg.courtW * 0.71);
  } else if (mode === 'body'){
    targetX = isDeuce ? (cfg.courtW * 0.44) : (cfg.courtW * 0.56);
  } else {
    targetX = boxMidX + (Math.random()-0.5) * (isSecond ? 24 : 42);
  }
  targetY = toTop ? boxYTop : boxYBot;
  targetX += (Math.random() - 0.5) * (isSecond ? 20 : 34) * jitterMul;
  targetY += (Math.random() - 0.5) * 26 * jitterMul;

  // --- Kinematics for launch ---
  const dx = targetX - state.ball.x;
  const dy = targetY - state.ball.y;
  const L  = Math.hypot(dx, dy) || 1;
  const sp = (cfg.baseBallSpeed + cfg.hitBoost * 0.8) * 0.95;

  state.ball.vx = (dx / L) * sp * speedMul;
  state.ball.vy = (dy / L) * sp * speedMul * vyMul; // scale forward component only
  state.ball.topSpin = (state.ball.topSpin || 0) + topSpinAdd;

  // Choose vz so z returns to 0 when y reaches the serve target (parabolic arc)
  const dyT = targetY - state.ball.y;
  const tFrames = Math.abs(dyT) / Math.max(1e-6, Math.abs(state.ball.vy)); // in 60Hz ticks
  const tSec = tFrames / 60;
  const gZ = (cfg.ballZ?.g ?? -980);
  state.ball.z  = 0;
  state.ball.vz = 0.5 * Math.abs(gZ) * tSec;

  // Ensure clearance over the net: compute z at the net crossing and lift vz if needed
  try {
    const netY = cfg.netY;
    const framesToNet = Math.abs((netY - state.ball.y) / Math.max(1e-6, Math.abs(state.ball.vy)));
    const tNet = framesToNet / 60; // seconds
    const cx = cfg.courtW * 0.5;
    const xNorm = Math.abs(state.ball.x - cx) / Math.max(1, cx);
    const hC = cfg.net?.heightCenter ?? 88;
    const hS = cfg.net?.heightSide ?? 92;
    const netH = hC + (hS - hC) * (xNorm * xNorm);
    const zMargin = cfg?.net?.clearanceMargin ?? 8; // cm clearance
    const zNeed = netH + zMargin;
    // z(t) = v0*t + 0.5*g*t^2, with g negative
    const zAtNet = state.ball.vz * tNet + 0.5 * gZ * tNet * tNet;
    if (zAtNet < zNeed){
      const v0min = (zNeed - 0.5 * gZ * tNet * tNet) / Math.max(1e-6, tNet);
      state.ball.vz = Math.max(state.ball.vz, v0min);
    }
  } catch(_) { /* safe */ }
  state.ball.hitCooldown = 8;
  state.ballHitFlash = 18;
  state.prevIsTopBall = state.ball.y < cfg.netY;

  const pan = Math.max(-1, Math.min(1, (state.ball.x / cfg.courtW) * 2 - 1));
  events && events.push({ type: 'serve', pan, y: state.ball.y });
  if (cfg?.experimental?.failRestart){
    state.failModeHits = state.failModeHits || { top: 0, bottom: 0 };
    state.failModeHits[team] = Math.max(1, state.failModeHits[team] || 0);
  }

  // --- Arm serve-judging (first bounce must land in opposite service box) ---
  const recvTeam = toTop ? 'top' : 'bottom';
  const recvBoxSide = (side === 'R') ? 'L' : 'R';
  state.serveJudge = {
    active: true,
    recv: recvTeam,
    box: serviceBoxRect(recvTeam, recvBoxSide, cfg),
    attempt: (state.serve?.second ? 2 : 1),
    serverTeam: team,
    serverSide: side,
    landed: false
  };

  // Split-step nudge for receivers (short + logged)
  {
    const sDur = Number.isFinite(cfg?.split?.durationCross) ? cfg.split.durationCross : 0.08;
    if (recvTeam === 'top') state.splitStepTop = Math.max(state.splitStepTop||0, sDur);
    else state.splitStepBot = Math.max(state.splitStepBot||0, sDur);
    if (state && state.events) state.events.push({ type:'split_step', team: recvTeam, dur: sDur, trigger:'serveLaunch' });
  }

  // Switch to rally phase and clear serve object; release the ball
  state.phase = 'rally';
  state.serve.holdBall = false;
  state.serve = null;
}
