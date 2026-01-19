// src/ai/prediction/glass.js
// Back/side/corner glass bounce predictors and volley cleanliness test.

// ---------- local helpers (module-scoped, без глобальных зависимостей) ----------
function __clamp(v, a, b){ return v < a ? a : v > b ? b : v; }

export function approachPocketFor(p, target, cfg = {}){
  if (!p || !target) return { x:0, y:0 };
  const courtW = +cfg.courtW || 1000;
  const courtH = +cfg.courtH || 2000;
  const ballR  = +cfg.ballR  || 14;

  const sideBase = (cfg.sideMargin||0) + (cfg.playerR||0);
  const sidePad  = sideBase + (cfg.decisions?.receive?.sidePad ?? 100);
  const backPad  = (cfg.playerR||0) + (cfg.decisions?.receive?.backPad ?? 120);

  const mid = courtW * 0.5;
  const tx = (typeof target.x === 'number' && Number.isFinite(target.x)) ? target.x : mid;
  const ty = (typeof target.y === 'number' && Number.isFinite(target.y)) ? target.y : courtH * 0.5;
  const x = (tx < mid) ? sidePad : (courtW - sidePad);

  let y;
  if (p.team === 'top') {
    const yMax = backPad; // расстояние от верхнего заднего стекла
    y = __clamp(ty, 0 + ballR, yMax);
  } else {
    const yMin = courtH - backPad;
    y = __clamp(ty, yMin, courtH - ballR);
  }
  return { x: __clamp(x, sideBase, courtW - sideBase), y };
}

// ---------- API ----------

// A "clean" volley: внутри Z-окна, недалеко от кармана и есть чуть-чуть времени выровняться.
export function canCleanVolley(p, B, cfg = {}){
  if (!p || !B) return false;
  const hitZ = (cfg.ballZ && cfg.ballZ.hitZ) || { volleyMax:110, smashMin:160, maxReach:360 };
  const zNow = (typeof B.z === 'number') ? B.z : 0;

  // допускаем очень низко (воллей) либо очень высоко (смэш)
  const inZGate = zNow <= (hitZ.volleyMax ?? 110) || zNow >= (hitZ.smashMin ?? 160);

  if (!Number.isFinite(B.x) || !Number.isFinite(B.y)) return false;
  const pocket = approachPocketFor(p, { x:B.x, y:B.y }, cfg);
  const d = Math.hypot((pocket.x - p.x), (pocket.y - p.y));
  const nearEnough = d < 90; // см

  // прикидываем время на выравнивание по Y (в секундах)
  const vy = (B.vy || 1e-6);
  const ttb = Math.max(1/60, Math.abs((B.y - p.y) / Math.max(1e-6, vy)) / 60);
  const timeOK = ttb > 0.10;

  return !!(inZGate && nearEnough && timeOK);
}

// --- Predict after BACK-glass bounce (для якорения у заднего стекла) ---
export function predictAfterBackBounce(B, cfg = {}){
  if (!B) return { x:0,y:0,vx:0,vy:0 };
  const courtH = +cfg.courtH || 2000;
  const ballR  = +cfg.ballR  || 14;
  const w = cfg.wall || { corBack: 0.83, mu: 0.06 };

  const goingTop = (B.vy || 0) < 0; // летим к верхнему стеклу?
  const wallY = goingTop ? ballR : (courtH - ballR);
  const dy = wallY - B.y;
  let vy = B.vy || (goingTop ? -0.01 : 0.01);
  if (vy === 0) vy = goingTop ? -0.01 : 0.01;

  // не летим к задней стене — вернём текущее состояние
  if ((goingTop && vy>=0) || (!goingTop && vy<=0)) {
    return { x:B.x, y:B.y, vx:B.vx, vy:B.vy };
  }

  const tToWall = Math.max(0, dy / vy); // в секундах (наши скорости — «на тик», ниже умножаем на 60)
  // позиция в момент контакта
  const xAt = B.x + (B.vx || 0) * (tToWall * 60);

  // отскок: отражаем vy с COR, слегка гасим vx трением
  const vyIn = vy;
  const vxIn = B.vx || 0;
  const cor  = (w.corBack ?? 0.83);
  let vyOut  = -Math.sign(vyIn) * Math.abs(vyIn) * cor;

  // минимальная вертикальная скорость после заднего стекла
  if (Math.abs(vyOut) < (cfg.backMinVy || 0)) {
    vyOut = (goingTop ? +1 : -1) * (cfg.backMinVy || 0);
  }
  const vxOut = vxIn * (1 - (w.mu ?? 0.06));

  // небольшой lookahead после отскока (~0.22s)
  const tAhead = 0.22 * 60; // кадры
  const xNext = xAt  + vxOut * tAhead;
  const yNext = wallY + vyOut * tAhead;

  return { x:xNext, y:yNext, vx:vxOut, vy:vyOut };
}

// --- Predict after SIDE-glass bounce ---
export function predictAfterSideBounce(B, cfg = {}){
  if (!B) return { x:0,y:0,vx:0,vy:0 };
  const courtW = +cfg.courtW || 1000;
  const ballR  = +cfg.ballR  || 14;
  const w = cfg.wall || { corSide: 0.87, mu: 0.06 };

  const vx0 = (B.vx || 0);
  const goingRight = vx0 > 0;
  const wallX = goingRight ? (courtW - ballR) : ballR;
  const dx = wallX - B.x;
  const vx = vx0 || (goingRight ? +0.01 : -0.01);

  if ((goingRight && vx<=0) || (!goingRight && vx>=0)) {
    return { x:B.x, y:B.y, vx:B.vx, vy:B.vy };
  }

  const tToWall = Math.max(0.001, dx / vx);
  const yAt = B.y + (B.vy || 0) * (tToWall * 60);

  const cor  = (w.corSide ?? 0.87);
  const vxOut = -Math.sign(vx) * Math.abs(vx) * cor;
  const vyOut = (B.vy || 0) * (1 - (w.mu ?? 0.06));

  const tAhead = (cfg.ai?.sideLookahead ?? 0.18) * 60;
  const xNext = wallX + vxOut * tAhead;
  const yNext = yAt   + vyOut * tAhead;

  return { x:xNext, y:yNext, vx:vxOut, vy:vyOut };
}

// --- Predict after CORNER (back → side ИЛИ side → back) ---
export function predictAfterCornerBounce(B, cfg = {}){
  if (!B) return { x:0,y:0,vx:0,vy:0 };
  const courtW    = +cfg.courtW    || 1000;
  const ballR     = +cfg.ballR     || 14;
  const sideMargin= +cfg.sideMargin|| 0;
  const playerR   = +cfg.playerR   || 0;
  const nearDist  = (cfg.ai?.sideNearDist || 140);

  // сначала предсказываем заднее стекло
  const postBack = predictAfterBackBounce(B, cfg);

  // решаем, попадём ли вскоре в боковое
  const nearLeft  = postBack.x < (sideMargin + playerR + nearDist);
  const nearRight = postBack.x > (courtW - (sideMargin + playerR + nearDist));
  const willHitSide = (nearLeft && postBack.vx<0) || (nearRight && postBack.vx>0);
  if (!willHitSide) return postBack;

  // применим боковой отскок к postBack и немного заглянем вперёд
  const w = cfg.wall || { corSide: 0.87, mu: 0.06 };
  const cor  = (w.corSide ?? 0.87);
  const vxOut = -Math.sign(postBack.vx || 0) * Math.abs(postBack.vx || 0) * cor;
  const vyOut = (postBack.vy || 0) * (1 - (w.mu ?? 0.06));
  const wallX = nearRight ? (courtW - ballR) : ballR;
  const tAhead = (cfg.ai?.sideLookahead ?? 0.18) * 60;
  const xNext = wallX + vxOut * tAhead;
  const yNext = postBack.y + vyOut * tAhead;

  return { x:xNext, y:yNext, vx:vxOut, vy:vyOut };
}

// --- Lightweight forward prediction (без ударов), ~0.1..0.6s ---
export function predictBallForward(B0, cfg = {}, sec){
  if (!B0) return { x:0,y:0,vx:0,vy:0,spin:0,topSpin:0 };
  // клоняем минимум
  const Bp = { x:B0.x, y:B0.y, vx:B0.vx, vy:B0.vy, spin:B0.spin||0, topSpin:(B0.topSpin||0) };
  const steps = Math.max(1, Math.floor((sec||0.3) * 60));

  for (let i=0; i<steps; i++){
    if (!Number.isFinite(Bp.vx) || !Number.isFinite(Bp.vy)) break;
    // боковой Магнус + лёгкое затухание спина
    if (Bp.spin){
      const v = Math.hypot(Bp.vx, Bp.vy) || 0;
      const magMul = 0.4 + 0.6 * Math.min(1, v/12);
      Bp.vx += Bp.spin * (cfg.spinCoeff||0.06) * magMul;
      Bp.spin *= (cfg.spinDecay||0.992);
    }
    // вертикальный Магнус от top/back-spin
    if (Bp.topSpin){
      const v = Math.hypot(Bp.vx, Bp.vy) || 0;
      const magMulV = 0.4 + 0.6 * Math.min(1, v/12);
      Bp.vy += -Math.sign(Bp.topSpin) * Math.min(0.20, Math.abs(Bp.topSpin)) * (cfg.spinCoeffV||0.08) * magMulV;
      Bp.topSpin *= (cfg.topSpinDecay||0.992);
    }
    // квадратичное сопротивление
    const v2 = Math.hypot(Bp.vx, Bp.vy) || 0;
    const drag = (cfg.drag||0.002) * v2;
    const f = Math.max(0, 1 - drag);
    Bp.vx *= f; Bp.vy *= f;

    // интеграция позиции в тиках 60 Гц
    Bp.x += Bp.vx;
    Bp.y += Bp.vy;
  }
  return Bp;
}

// -------------------------------------------------------------
// Compatibility layer for legacy ai/decision/* callers
// These functions compute glass predictions and stash lightweight
// hints in state.ai.pred so downstream logic can use them if needed.

// Simple opportunity check for an aggressive bajada after back wall
export function isBajadaOpportunity(ball, player, cfg){
  if (!ball || !player || !cfg) return false;
  if (!(cfg.ballZ?.enabled)) return false;
  const H = cfg.ballZ?.hitZ || {};
  const nearNetDist = cfg.skill?.bajadaNetDist ?? 400;
  const highEnough = (ball.z || 0) > (H.overheadMin ?? 140);
  const nearNet    = Math.abs((ball.y||0) - (cfg.netY||0)) < nearNetDist;
  return highEnough && nearNet;
}
// Safe no-ops if state structure is different.
// -------------------------------------------------------------

function ensurePred(state){
  if (!state) return null;
  state.ai = state.ai || {};
  state.ai.pred = state.ai.pred || {};
  return state.ai.pred;
}

/**
 * Legacy replacement for ai/decision/backGlassDecision.js
 * Computes a short lookahead after back-glass bounce and stores it under state.ai.pred.back.
 */
export function applyBackGlassDecision(state, cfg = {}, ev = [], B){
  if (!state || !B) return;
  if (!Number.isFinite(B.x) || !Number.isFinite(B.y)) return;
  const pred = ensurePred(state); if (!pred) return;
  try {
    pred.back = predictAfterBackBounce(B, cfg);
  } catch(_) { /* keep safe */ }
}

/**
 * Legacy replacement for ai/decision/sideGlassDecision.js
 * Computes a short lookahead after side-glass bounce and stores it under state.ai.pred.side.
 */
export function applySideGlassDecision(state, cfg = {}, ev = [], B){
  if (!state || !B) return;
  if (!Number.isFinite(B.x) || !Number.isFinite(B.y)) return;
  const pred = ensurePred(state); if (!pred) return;
  try {
    pred.side = predictAfterSideBounce(B, cfg);
  } catch(_) { /* keep safe */ }
}

/**
 * Legacy replacement for ai/decision/slowBallRescue.js
 * Detects slow/soft balls near the defender back zone and sets a rescue hint.
 */
export function applySlowBallRescue(state, cfg = {}, ev = [], B){
  if (!state || !B) return;
  if (!Number.isFinite(B.x) || !Number.isFinite(B.y)) return;
  const pred = ensurePred(state); if (!pred) return;
  try {
    const v = Math.hypot(B.vx||0, B.vy||0);
    const slowThresh = cfg?.ai?.slowBallSpeed ?? 1.1;
    const nearBackZone = (pos)=>{
      const topBack   = (cfg?.sideMargin ?? 40) + (cfg?.ballR ?? 14);
      const botBack   = (cfg?.courtH ?? 2000) - (cfg?.sideMargin ?? 40) - (cfg?.ballR ?? 14);
      const toTop     = Math.abs(pos - topBack);
      const toBot     = Math.abs(pos - botBack);
      return Math.min(toTop, toBot) < (cfg?.ai?.slowBallBackZone ?? 220);
    };
    pred.slowRescue = (v < slowThresh) && nearBackZone(B.y);
  } catch(_) { /* keep safe */ }
}

/**
 * Unified helper that runs all glass-related predictions in one call.
 * Safe to call every frame; each subroutine is cheap and internally guarded.
 */
export function applyGlassDecisions(state, cfg = {}, ev = [], B){
  applyBackGlassDecision(state, cfg, ev, B);
  applySideGlassDecision(state, cfg, ev, B);
  applySlowBallRescue(state, cfg, ev, B);
}
