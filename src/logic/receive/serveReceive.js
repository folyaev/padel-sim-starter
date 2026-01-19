// src/logic/receive/serveReceive.js
import { clamp } from "../../utils/math.js";
import { decision as trackDecision, intention, perception } from "../../render/hud/emitters.js";

// --- Soft target clamp for receivers during serve phase ---
// Пока идёт судейство подачи (до 1-го легального отскока),
// аккуратно подрезаем ИХ ЦЕЛИ (ty), чтобы они не тянулись через линию.
export function softClampReceiveTargets(state, cfg){
  const netY = Number.isFinite(cfg?.netY) ? cfg.netY : (cfg?.courtH ? cfg.courtH * 0.5 : 1000);
  const serviceDY = Number.isFinite(cfg?.serviceDY) ? cfg.serviceDY : 140;
  const sj = state.serveJudge;
  if (!sj || sj.landed) return;

  try {
    const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    if (!state._lastSrvClampPercTs || (now - state._lastSrvClampPercTs) > 350) {
      perception(sj.recv, "srv:clamp:active", 1, 0.5);
      state._lastSrvClampPercTs = now;
    }
  } catch(_){}

  const recv = sj.recv; // 'top' | 'bottom'
  const idxs  = (recv === 'top') ? [0,1] : [2,3];
  const lineY = (recv === 'top') ? (netY - serviceDY)
                                 : (netY + serviceDY);
  const lineYVal = lineY;

  for (const i of idxs){
    const p = state.players[i];
    if (!p) continue;

    const pid = p.id || p.label || p.name || p.side || `${sj.recv}-${i}`;

    if (recv === 'top'){
      // держим цель миллиметром «за» линией своей половины
      if (p.ty == null) p.ty = p.y;
      if (p.ty > lineY - 1) {
        p.ty = lineY - 1;
        try {
          const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
          if (!p._lastSrvClampLogTs || (now - p._lastSrvClampLogTs) > 250) {
            trackDecision(pid, "positioning", { primary: "srv:clampY", factors:[{factor:"lineY", weight:1, value: Math.round(lineYVal)}] }, 0.7);
            p._lastSrvClampLogTs = now;
          }
        } catch(_){}
      }
    } else {
      if (p.ty == null) p.ty = p.y;
      if (p.ty < lineY + 1) {
        p.ty = lineY + 1;
        try {
          const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
          if (!p._lastSrvClampLogTs || (now - p._lastSrvClampLogTs) > 250) {
            trackDecision(pid, "positioning", { primary: "srv:clampY", factors:[{factor:"lineY", weight:1, value: Math.round(lineYVal)}] }, 0.7);
            p._lastSrvClampLogTs = now;
          }
        } catch(_){}
      }
    }
  }
}

// --- Receive idle motion (естественное преддвижение на приёме подачи) ---
export function applyReceiveIdleMotion(state, cfg, dt){
  const netY = Number.isFinite(cfg?.netY) ? cfg.netY : (cfg?.courtH ? cfg.courtH * 0.5 : 1000);
  const serviceDY = Number.isFinite(cfg?.serviceDY) ? cfg.serviceDY : 140;
  const sj = state.serveJudge; if(!sj || sj.landed) return;

  try {
    const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    if (!state._lastRecvIdlePercTs || (now - state._lastRecvIdlePercTs) > 400) {
      const idle = cfg.receiveIdle || {};
      perception(sj.recv, "recv:sway", { swayX: idle.swayX ?? 18, swayY: idle.swayY ?? 6, speed: idle.swaySpeed ?? 2.0 }, 0.4);
      state._lastRecvIdlePercTs = now;
    }
  } catch(_){}

  const idle = cfg.receiveIdle || {};
  const recv = sj.recv; // 'top' | 'bottom'
  const idxs = (recv === 'top') ? [0,1] : [2,3];
  const lineY = (recv === 'top') ? (netY - serviceDY) : (netY + serviceDY);
  const swayX = idle.swayX ?? 18;
  const swayY = idle.swayY ?? 6;
  const speed = idle.swaySpeed ?? 2.0;
  const padY  = idle.padY ?? 6;

  for(const i of idxs){
    const p = state.players[i]; if(!p) continue;

    const pid = p.id || p.label || p.name || p.side || `${sj.recv}-${i}`;

    if(p.idlePhase == null) p.idlePhase = Math.random() * Math.PI * 2;

    // немного рассинхроним фазы, чтобы они не качались одинаково
    p.idlePhase += dt * speed * (0.9 + 0.2 * ((i%2)?1:-1));
    const dx = Math.sin(p.idlePhase) * swayX;
    const dy = Math.cos(p.idlePhase) * swayY; // положит. = дальше от сетки

    // Боковой sway: аккуратно двигаем цель X (в пределах бортов)
    const sidePad = cfg.sideMargin + cfg.playerR;
    const tx0 = (p.tx ?? p.x);
    const txSway = tx0 + dx * 0.08; // небольшой вес, чтобы не спорить с ИИ
    p.tx = clamp(txSway, sidePad, cfg.courtW - sidePad);

    try {
      const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
      if (!p._lastSwayLogTs || (now - p._lastSwayLogTs) > 220) {
        trackDecision(pid, "positioning", { primary: "recv:swayX", factors:[{factor:"tx",weight:1,value:Math.round(p.tx)}] }, 0.55);
        p._lastSwayLogTs = now;
      }
    } catch(_){}

    // По Y: позволяем чутка «качнуться» назад, но НЕ ближе к сетке, чем line±pad
    const ty0 = (p.ty ?? p.y);
    if(recv === 'top'){
      const limit = lineY - padY - Math.max(0, dy);
      p.ty = Math.min(limit, ty0);
      try {
        const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
        if (!p._lastSwayYLogTs || (now - p._lastSwayYLogTs) > 240) {
          trackDecision(pid, "positioning", { primary: "recv:swayY", factors:[{factor:"ty",weight:1,value:Math.round(p.ty)}] }, 0.55);
          p._lastSwayYLogTs = now;
        }
      } catch(_){}
    }else{
      const limit = lineY + padY + Math.max(0, dy);
      p.ty = Math.max(limit, ty0);
      try {
        const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
        if (!p._lastSwayYLogTs || (now - p._lastSwayYLogTs) > 240) {
          trackDecision(pid, "positioning", { primary: "recv:swayY", factors:[{factor:"ty",weight:1,value:Math.round(p.ty)}] }, 0.55);
          p._lastSwayYLogTs = now;
        }
      } catch(_){}
    }
  }
}

// --- Backward compatible default API (old code may import default) ---
// Previously we had a single `applyServeReceive(state, cfg, dt)` function.
// Keep a tiny wrapper so default imports continue to work.
export function applyServeReceive(state, cfg, dt) {
  // keep the order: first clamp targets, then apply idle sway
  softClampReceiveTargets(state, cfg);
  applyReceiveIdleMotion(state, cfg, dt);
}

export default applyServeReceive;