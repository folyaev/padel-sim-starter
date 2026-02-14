// src/ai/move.js

import { clamp, lerp } from "../../utils/math.js";
import { logEvent } from "../../utils/logger.js";
import { decision, intention, perception } from "../../render/hud/emitters.js";
import { DecisionTracker } from "../../ai/decision-tracking/DecisionTracker.js";

// Normalized HUD id resolver: always maps player to panel key (P1..P4) when explicit id absent
function _pid(pl){
  if (!pl) return 'P1';
  const direct = pl.id || pl.label || pl.name || pl.hudId || pl.panelId;
  if (direct) return direct;
  const idx = (Number.isFinite(pl.index) ? pl.index
             : Number.isFinite(pl.idx) ? pl.idx
             : Number.isFinite(pl.i) ? pl.i
             : Number.isFinite(pl._i) ? pl._i
             : undefined);
  if (Number.isFinite(idx)) return `P${idx + 1}`;
  // last‑resort guess (keeps old behavior but maps to a concrete panel)
  if (pl.side === 'L') return 'P1';
  if (pl.side === 'R') return 'P2';
  return 'P1';
}

// Перемещает игрока к цели tx/ty с учётом скорости, выносливости и ограничений корта
export function moveTo(pl, tx, ty, gain, cfg, dt){
  cfg = cfg || {};
  cfg.stamina = cfg.stamina || {};
  cfg.orient = cfg.orient || {};
  // Emergency intercept intent: override target while active
  const now = Date.now();
  // debug/log helpers
  const lastLog = pl._movelogTs || 0;
  const prevSprint = !!pl.sprint;
  const pid = _pid(pl);
  const linkQ = Number.isFinite(pl?._linkQuality) ? pl._linkQuality : null;

  if (pl._glassChaseUntil && (cfg?.state?.t ?? 0) > pl._glassChaseUntil) {
    pl._glassChaseUntil = 0;
  }

  if (!pl._decisionTracker) {
    pl._decisionTracker = new DecisionTracker();
  }

  let emergency = false;
  if (pl && pl.intent === 'interceptEarly' && pl.intentPos && (pl.intentPos.until||0) > now){
    if (Number.isFinite(pl.intentPos.x)) tx = pl.intentPos.x;
    if (Number.isFinite(pl.intentPos.y)) ty = pl.intentPos.y;
    emergency = true;
    pl.sprint = true; // force sprint during urgent intercept
    // track urgent intercept override
    try {
      intention(pid, "interceptEarly", 1.0, "next-hit");
      decision(pid, "movement", {
        primary: "override: interceptEarly target",
        factors: [ { factor: "intentPos", weight: 1, value: { x: pl.intentPos.x, y: pl.intentPos.y } } ],
        urgency: 1,
        risk: 0.3
      }, 0.9);
    } catch(_){}
  } else if (pl && pl.intent === 'interceptEarly' && pl.intentPos && (pl.intentPos.until||0) <= now){
    try { intention(pid, "interceptEarly:clear", 0, "immediate"); } catch(_){}
    // window expired — drop intent
    pl.intent = null;
    pl.intentPos = null;
  }

  // Hard override: if this player is anchored (receive cover), stick to the anchor target
  // EXCEPT when we have an emergency intercept intent active
  if (!emergency && Number.isFinite(pl.anchorHoldT) && (pl.anchorHoldT||0) > 0) {
    if (Number.isFinite(pl.anchorX)) tx = pl.anchorX;
    if (Number.isFinite(pl.anchorY)) ty = pl.anchorY;
    try {
      if ((pl._lastAnchorLogTs||0) + 250 < now) {
        decision(pid, "positioning", {
          primary: "anchorHold",
          factors: [ { factor: "anchorXY", weight: 1, value: { x: pl.anchorX, y: pl.anchorY } } ],
          urgency: 0.35,
          risk: 0.1
        }, 0.7);
        pl._lastAnchorLogTs = now;
      }
    } catch(_){}
  }

  // Wrong-half recovery: if a player drifts too far into partner's lane,
  // bias target back to own side and damp velocity in the wrong direction.
  if (!emergency && (pl.anchorHoldT||0) <= 0 && (pl.side === 'L' || pl.side === 'R')) {
    const midX = (cfg?.courtW ?? 1000) * 0.5;
    const laneSlack = Math.max(48, cfg?.laneBias?.crossSlack ?? 70);
    const wrongHalfThreshold = Math.max(16, cfg?.movement?.wrongHalfThreshold ?? 40);
    const laneTargetX = (pl.side === 'L')
      ? (midX - laneSlack - 24)
      : (midX + laneSlack + 24);
    const wrongOver = (pl.side === 'L')
      ? (pl.x - (midX - laneSlack))
      : ((midX + laneSlack) - pl.x);

    if (wrongOver > wrongHalfThreshold) {
      tx = (pl.side === 'L') ? Math.min(tx, laneTargetX) : Math.max(tx, laneTargetX);
      const smBlend = Math.min(1, 0.45 + wrongOver / 240);
      if (Number.isFinite(pl._smTx)) pl._smTx = pl._smTx + (tx - pl._smTx) * smBlend;
      if ((pl.side === 'L' && (pl.vx || 0) > 0) || (pl.side === 'R' && (pl.vx || 0) < 0)) {
        pl.vx *= 0.35;
      }
      pl.sprint = true;
    }
  }

  // --- Target smoothing (low-pass) to avoid snap turns and high‑freq jitter ---
  const stateT = cfg?.state?.t ?? 0;
  const glassChasing = (pl._glassChaseUntil || 0) > stateT;
  const focus = pl.focus || 'neutral';
  let tSmooth = Math.max(0, Math.min(1, cfg.targetSmooth ?? 0.18)); // 0..1 per tick (0.12..0.22 recommended)
  if (focus === 'press' || focus === 'attack'){
    tSmooth = Math.max(0.05, Math.min(1, tSmooth * 0.82));
  } else if (focus === 'recover'){
    tSmooth = Math.max(0.05, Math.min(1, tSmooth * 1.18));
  } else if (focus === 'shield' || focus === 'defend'){
    tSmooth = Math.max(0.05, Math.min(1, tSmooth * 1.05));
  }
  if (linkQ != null) {
    if (linkQ < 0.45) {
      tSmooth = Math.max(0.04, Math.min(1, tSmooth * 0.70));
    } else if (linkQ < 0.65) {
      tSmooth = Math.max(0.05, Math.min(1, tSmooth * 0.82));
    }
  }
  if (glassChasing){
    pl._smTx = tx;
    pl._smTy = ty;
  } else {
    // Deadband tiny target jitter to reduce visible shaking
    const jb = cfg?.movement?.jitterBand ?? 5.0;
    if (pl._smTx != null && Math.abs(tx - pl._smTx) < jb){
      tx = pl._smTx + (tx - pl._smTx) * 0.25;
    }
    if (pl._smTy != null && Math.abs(ty - pl._smTy) < jb){
      ty = pl._smTy + (ty - pl._smTy) * 0.25;
    }
    if (pl._smTx == null) { pl._smTx = tx; }
    if (pl._smTy == null) { pl._smTy = ty; }
    pl._smTx = pl._smTx + (tx - pl._smTx) * tSmooth;
    pl._smTy = pl._smTy + (ty - pl._smTy) * tSmooth;
  }
  tx = pl._smTx; ty = pl._smTy;

  // PD-наведение к цели
  const kp = cfg.kp || 1.0;
  const kd = cfg.kd || 0.6;
  const dx = (tx - pl.x), dy = (ty - pl.y);
  const _dx = Number.isFinite(dx) ? dx : 0;
  const _dy = Number.isFinite(dy) ? dy : 0;
  const dist = Math.hypot(_dx, _dy);

  pl._decisionTracker.trackPerception(pid, "targetDist", dist, 0.6);

  // perception: distance to current target (throttled)
  try {
    if ((pl._lastPerceptLogTs||0) + 200 < now) {
      perception(pid, "targetDist", dist, 0.6);
      pl._lastPerceptLogTs = now;
    }
  } catch(_){}

  // perception: proximity to net (helps explain volley/no-volley decisions)
  try {
    if ((pl._lastNetProxTs||0) + 300 < now) {
      const netY = (cfg?.netY ?? 0);
      const netZone = (cfg?.netZone ?? 260);
      const prox = Math.max(0, Math.min(1, 1 - Math.min(1, Math.abs((pl.y||0) - netY) / Math.max(1, Math.abs(netZone)||1))));
      // 0..1, where 1 means "right at the net"
      perception(pid, "netProximity", prox, 0.4);
      pl._lastNetProxTs = now;
    }
  } catch(_){}

  // perception: distance to BALL if available in cfg.ball (fallback: to current target)
  try {
    if ((pl._lastDistBallTs||0) + 300 < now) {
      let dForHud = dist; // fallback — до цели
      const bx = (cfg && cfg.ball && Number.isFinite(cfg.ball.x)) ? cfg.ball.x : undefined;
      const by = (cfg && cfg.ball && Number.isFinite(cfg.ball.y)) ? cfg.ball.y : undefined;
      if (bx !== undefined && by !== undefined) {
        dForHud = Math.hypot(bx - pl.x, by - pl.y);
      }
      perception(pid, 'dist', Math.round(dForHud), 0.45);
      // legacy alias for back-compat
      perception(pid, 'distBall', Math.round(dForHud), 0.25);
      pl._lastDistBallTs = now;
    }
  } catch(_){}

  // perception: very rough ETA to current target based on current velocity projection
  try {
    if ((pl._lastEtaMsTs||0) + 500 < now) {
      const toX = tx - pl.x, toY = ty - pl.y;
      const speed = Math.hypot(pl.vx||0, pl.vy||0);
      const along = (pl.vx||0)*toX + (pl.vy||0)*toY; // движение в сторону цели?
      if (speed > 0.1 && along > 0) {
        const eta = dist / (speed + 1e-6); // сек
        const etaMs = Math.max(0, Math.round(eta*1000));
        perception(pid, 'eta',   etaMs, 0.40);
        // legacy alias for back-compat
        perception(pid, 'etaMs', etaMs, 0.25);
      }
      pl._lastEtaMsTs = now;
    }
  } catch(_){}

  const vxErr = dx * kp - pl.vx * kd;
  const vyErr = dy * kp - pl.vy * kd;

  // Параметры погони/спринта
  const P = cfg.pursuit || { d1:240, d2:560, accelMulMax:1.8, speedMulMax:1.35, brakeD:160, brakeK:0.55 };
  let accelMul = 1.0;
  let speedMul = 1.0;

  // Include external multiplier from conditioning (stamina)
  speedMul *= (pl.speedMul || 1);

  // Micro‑boost for early receive window (e.g., ~0.4s after floor touch)
  const simT = cfg?.state?.t;
  const receiveBoostUntil = cfg?.state?.receiveBoostUntil;
  if (receiveBoostUntil != null && simT != null && simT < receiveBoostUntil) {
    speedMul *= 1.12; // +12% only while the window is active
  }

  // Decide if sprint is desired, then apply recovery hold suppression
  let wantSprint = dist > (P.d1||240) && (pl.stamina||0) > 0;
  if (focus === 'press' || focus === 'rescue') wantSprint = true;
  if (focus === 'recover') wantSprint = dist > Math.max(120, (P.d1||240) * 0.7);
  if ((focus === 'shield' || focus === 'defend') && dist < Math.max(80, (P.d1||240) * 0.55)) wantSprint = false;
  if (linkQ != null && linkQ < 0.45){
    wantSprint = true;
    speedMul *= 1.05;
  }
  // Recovery hold: calm down briefly after serve input — only for the server, short window
  const recoveryHoldUntil = pl.recoveryHoldUntil;
  if (pl?.isServer) {
    if (recoveryHoldUntil != null && simT != null && simT < recoveryHoldUntil) {
      // Cap hold to at most 0.18s
      const tLeft = recoveryHoldUntil - simT;
      if (tLeft > 0.18) {
        pl.recoveryHoldUntil = simT + 0.18;
      }
      wantSprint = false; // no sprint during recovery hold (server only)
    }
  }

  if (focus === 'press' || focus === 'attack'){
    accelMul *= 1.05;
    speedMul *= 1.04;
  } else if (focus === 'recover'){
    accelMul *= 0.9;
    speedMul *= 0.92;
  }

  if (wantSprint){
    const t = Math.min(1, (dist - P.d1) / Math.max(1, (P.d2 - P.d1)));
    accelMul = 1 + t * ((P.accelMulMax||1.8) - 1);
    speedMul = 1 + t * ((P.speedMulMax||1.35) - 1);
    pl.sprint = true;
    if (emergency){
      // Slight extra boost for urgent intercepts
      accelMul *= 1.25;
      speedMul *= 1.15;
    }
    // Emergency micro-boost for hunter when ETA is short ("hot" ball)
    const hunterEtaS = Math.max(0.2, Math.min(3.0, cfg?.movement?.hunterStartEtaSec ?? 1.40));
    const hunterBoost = Math.max(1.0, Math.min(1.35, cfg?.movement?.hunterEmergencyBoost ?? 1.14));
    if (pl?.role === 'hunter'){
      const roughEta = dist / Math.max(0.01, (cfg?.maxSpeed || 6.0));
      if (roughEta < hunterEtaS){
        accelMul *= (1.0 + (hunterBoost - 1.0) * 0.75);
        speedMul *= hunterBoost;
        try {
          decision(pid, "movement", { primary: "hunter:emergency-boost", factors:[{factor:"eta",weight:1,value:Math.round(roughEta*1000)}] }, 0.85);
        } catch(_){}
      }
    }
  } else {
    pl.sprint = emergency ? true : false;
  }

  // log sprint toggles only when state changes
  try {
    if (!!pl.sprint !== prevSprint) {
      decision(pid, "movement", {
        primary: pl.sprint ? "sprint:on" : "sprint:off",
        factors: [ { factor: "targetDist", weight: 0.8, value: dist } ],
        urgency: pl.sprint ? 0.9 : 0.3,
        risk: 0.2
      }, pl.sprint ? 0.8 : 0.6);

      pl._decisionTracker.trackDecision(pid, "movement", {
        primary: pl.sprint ? "sprint:on" : "sprint:off",
        factors: [ { factor: "targetDist", weight: 0.8, value: dist } ],
        urgency: pl.sprint ? 0.9 : 0.3,
        risk: 0.2
      }, pl.sprint ? 0.8 : 0.6);
    }
  } catch(_){}

  // Стамина: расход/кд/реген
  if (pl.sprint){
    pl.stamina   = Math.max(0, (pl.stamina||0) - (cfg.stamina?.sprintDrain||35) * dt);
    pl.regenHold = Math.max(pl.regenHold||0, cfg.stamina?.regenDelayAfterDrain||0.6);
  } else {
    if ((pl.regenHold||0) > 0) pl.regenHold = Math.max(0, pl.regenHold - dt);
    const canRegen = (pl.regenHold||0) <= 0 && (pl.sprintCD||0) <= 0;
    if (canRegen){
      pl.stamina = Math.min(cfg.stamina?.max||100, (cfg.stamina?.regen||12) * dt + (pl.stamina||0));
    }
  }
  if ((pl.stamina||0) <= 0 && (pl.sprintCD||0) <= 0) pl.sprintCD = cfg.stamina?.cooldownT || 0.8;
  if ((pl.sprintCD||0) > 0) pl.sprintCD = Math.max(0, pl.sprintCD - dt);

  // Ограничения с учётом спринта
  const maxSpd = (cfg.maxSpeed||6.0) * speedMul;
  const maxAcc = (cfg.maxAccel||0.45) * accelMul;

  // --- Speed envelope: smooth ramp up/down based on distance & time ---
  // Desired portion of full speed: far → 1.0, near target → lower (but not zero)
  const brakeD = (P.brakeD||160);
  const wantK = (dist < brakeD)
    ? Math.max(0.35, dist / Math.max(1, brakeD))   // keep at least 35% to avoid sticking
    : 1.0;
  const accelSmooth = Math.max(0.1, cfg.accelSmooth ?? 10.0);    // how fast envelope reaches target (~1/s)
  const ramp = Math.max(0.02, Math.min(1.0, accelSmooth * dt));
  if (pl._spdK == null) pl._spdK = wantK;
  const deltaK = wantK - pl._spdK;
  const stepK  = Math.sign(deltaK) * Math.min(Math.abs(deltaK), ramp);
  pl._spdK += stepK;

  const envKSpd = 0.35 + 0.65 * pl._spdK;   // cap lower bound for speed
  const envKAcc = 0.50 + 0.50 * pl._spdK;   // stronger damping for acceleration near target
  const maxSpdEnv = maxSpd * envKSpd;
  const maxAccEnv = maxAcc * envKAcc;

  // Мягкое торможение вдоль направления на цель при подлёте
  if (dist < (P.brakeD||160)){
    const alongX = (dist > 1e-6) ? dx/dist : 0;
    const alongY = (dist > 1e-6) ? dy/dist : 0;
    const vAlong = pl.vx*alongX + pl.vy*alongY;
    const bleed  = (P.brakeK||0.55) * vAlong;
    pl.vx -= bleed * alongX;
    pl.vy -= bleed * alongY;
  }

  // Шаг ускорения (ограниченный)
  const ax = clamp(vxErr, -maxAccEnv, maxAccEnv);
  const ay = clamp(vyErr, -maxAccEnv, maxAccEnv);
  pl.vx += ax * (dt*60);
  pl.vy += ay * (dt*60);

  // Кэп скорости
  const sp = Math.hypot(pl.vx, pl.vy);
  if (sp > maxSpdEnv){
    const k = maxSpdEnv / (sp || 1);
    pl.vx *= k; pl.vy *= k;
  }

  // log significant target changes (positioning update)
  try {
    const lastTx = pl._lastDbgTx, lastTy = pl._lastDbgTy;
    const changed = (Number.isFinite(lastTx) && Number.isFinite(lastTy)) ? (Math.hypot((tx-lastTx)||0, (ty-lastTy)||0) > 40) : true;
    if (changed && (now - lastLog > 120)) {
      decision(pid, "positioning", {
        primary: "target:update",
        factors: [ { factor: "tx,ty", weight: 1, value: { x: Math.round(tx), y: Math.round(ty) } } ],
        urgency: Math.min(1, dist/400),
        risk: 0.15
      }, 0.7);

      pl._decisionTracker.trackDecision(pid, "positioning", {
        primary: "target:update",
        factors: [ { factor: "tx,ty", weight: 1, value: { x: Math.round(tx), y: Math.round(ty) } } ],
        urgency: Math.min(1, dist/400),
        risk: 0.15
      }, 0.7);
      pl._movelogTs = now;
    }
    pl._lastDbgTx = tx; pl._lastDbgTy = ty;
  } catch(_){}

  // Переход
  pl.x += pl.vx * (dt*60) * (gain||1);
  pl.y += pl.vy * (dt*60) * (gain||1);

  // Settle players when they are essentially at the target to kill jitter
  const settleCfg = cfg?.movement || {};
  const settleDist = Number.isFinite(settleCfg.settleDist) ? settleCfg.settleDist : 4.0;
  const settleSpeed = Number.isFinite(settleCfg.settleSpeed) ? settleCfg.settleSpeed : 0.55;
  const settleDrift = Number.isFinite(settleCfg.settleDrift) ? clamp(settleCfg.settleDrift, 0.08, 0.25) : 0.12;
  const restDx = (tx ?? pl.x) - pl.x;
  const restDy = (ty ?? pl.y) - pl.y;
  const restDist = Math.hypot(restDx, restDy);
  const curSpeed = Math.hypot(pl.vx||0, pl.vy||0);
  if (restDist <= settleDist && curSpeed <= settleSpeed){
    if (Number.isFinite(tx) && Number.isFinite(ty)){
      const driftK = Math.max(0, 1 - restDist / Math.max(1e-3, settleDist));
      const blend = 0.5 + 0.4 * driftK;
      pl.x = lerp(pl.x, tx, blend);
      pl.y = lerp(pl.y, ty, blend);
      if (!glassChasing){
        pl._smTx = tx;
        pl._smTy = ty;
      }
    }
    pl.vx *= settleDrift;
    pl.vy *= settleDrift;
    if (Math.hypot(pl.vx, pl.vy) < 0.025) {
      pl.vx = 0;
      pl.vy = 0;
    }
    pl._spdK = Math.max(pl._spdK ?? 0, 0.35);
  }
}

// Ориентация ракетки: наводим на мяч или на направление движения
export function orientRacket(pl,B,cfg){
  // --- minimal body orientation & near-boost for racket ---
  const dx = (B.x - pl.x), dy = (B.y - pl.y);
  const dist = Math.hypot(dx, dy);
  const ballAng = Math.atan2(dy, dx);
  const moveAng = Math.atan2(pl.vy||0, pl.vx||0);
  const pid = _pid(pl);

  // Body (face) orientation: blend to movement when far; face net when close
  const bodyLeadK = cfg.orient?.bodyLeadK ?? 0.6;      // 0..1 toward movement when far
  const ballLockD = cfg.orient?.ballLockDist ?? 160;   // close zone: face the net
  const bodySmooth = cfg.orient?.bodySmooth ?? 0.22;   // per‑tick blend
  let faceTarget;
  if (dist > ballLockD && Number.isFinite(moveAng)){
    faceTarget = (Number.isFinite(pl.vx) || Number.isFinite(pl.vy))
      ? (moveAng * bodyLeadK + ballAng * (1 - bodyLeadK))
      : ballAng;
  } else {
    faceTarget = (pl.team === 'top') ? (Math.PI/2) : (-Math.PI/2);
  }
  if (pl.faceA == null) pl.faceA = faceTarget;
  let dFace = faceTarget - pl.faceA;
  while (dFace > Math.PI)  dFace -= 2*Math.PI;
  while (dFace < -Math.PI) dFace += 2*Math.PI;
  pl.faceA += dFace * bodySmooth;

  // Precompute near‑boost factor for racket tracking
  const nearK = Math.max(0, Math.min(1, (ballLockD - Math.min(dist, ballLockD)) / Math.max(1, ballLockD)));
  const racketNearBoost = cfg.orient?.racketNearBoost ?? 0.20;

  const a = ballAng;
  let da=a - (pl.racketA||0);
  while(da>Math.PI) da-=2*Math.PI; while(da<-Math.PI) da+=2*Math.PI;
  const step = da * ((cfg.racketSmooth ?? 0.18) + racketNearBoost * nearK);
  const cap = 0.25; // ≈14° за кадр максимум
  const clamped = Math.max(-cap, Math.min(cap, step));
  pl.racketA=(pl.racketA||0) + clamped;
  // Debug: log orientation (won't break sim if logger/state unavailable)
  try {
    logEvent(undefined, "ORIENT", {
      who: pid,
      team: pl.team,
      faceA: pl.faceA,
      racketA: pl.racketA
    });
  } catch(e) { /* keep silent if logger needs state */ }
}

// Gentle de-overlap to keep teammates from clipping into each other
export function separate(a, b, cfg){
  if (!a || !b || !cfg) return;
  const coverage = cfg.coverage || {};
  const desired = Math.max(2 * (cfg.playerR || 46) + 70, coverage.minSepX ? coverage.minSepX * 0.45 : 0);
  const sepSlack = Number.isFinite(coverage.sepSlack) ? Math.max(0, coverage.sepSlack) : 12;
  const ySlack = Number.isFinite(coverage.sepSlackY) ? Math.max(0, coverage.sepSlackY) : 16;
  const dx = (b.x - a.x), dy = (b.y - a.y);
  const dist = Math.hypot(dx, dy) || 1;
  if (dist < (desired - sepSlack)){
    const gap = (desired - dist);
    const base = gap * 0.09;
    const push = Math.max(4, Math.min(14, base));
    const ux = dx / dist, uy = dy / dist;
    a.x -= ux * push; a.y -= uy * push;
    b.x += ux * push; b.y += uy * push;
    if (Number.isFinite(a.tx)) a.tx -= ux * push;
    if (Number.isFinite(a.ty)) a.ty -= uy * push;
    if (Number.isFinite(b.tx)) b.tx += ux * push;
    if (Number.isFinite(b.ty)) b.ty += uy * push;
  }

  const minGapY = coverage.minGapY ?? 260;
  const absDy = Math.abs(dy);
  if (absDy < (minGapY - ySlack)){
    const needed = minGapY - absDy;
    const dirY = Math.sign(dy || ((a.team === 'top') ? -1 : 1));
    const pushY = Math.max(4, Math.min(16, needed * 0.14));
    a.y -= dirY * pushY;
    b.y += dirY * pushY;
    if (Number.isFinite(a.ty)) a.ty -= dirY * pushY;
    if (Number.isFinite(b.ty)) b.ty += dirY * pushY;
  }

  const courtH = cfg.courtH || 2000;
  const marginY = (cfg.playerR || 46) + 18;
  a.y = clamp(a.y, marginY, courtH - marginY);
  b.y = clamp(b.y, marginY, courtH - marginY);
}
