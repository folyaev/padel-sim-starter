// src/logic/rules.js

// Запрещаем принимающим пересекать свою сервисную линию до первого легального отскока
export function clampReceiveLineDuringServe(state, cfg) {
  // Guards
  if (!state || !cfg || !Array.isArray(state.players)) return;
  const sj = state.serveJudge;
  // работаем только в окне "после удара по подаче → до 1-го отскока о пол"
  if (!sj || sj.landed) return;

  const recv = sj.recv; // 'top' | 'bottom'
  if (recv !== 'top' && recv !== 'bottom') return;

  // Safe fallbacks
  const courtH = Number.isFinite(cfg.courtH) ? cfg.courtH : 2000;
  const netY   = Number.isFinite(cfg.netY)   ? cfg.netY   : (courtH * 0.5);
  const sDY    = Number.isFinite(cfg.serviceDY) ? cfg.serviceDY : 800;
  const damp   = (cfg.receiveIdle?.dampTowardNet ?? 0.35);
  const epsY   = Math.max(1e-4, cfg.rules?.epsY ?? 5e-4);

  // Принимающие индексы: используем явные, если есть, иначе по умолчанию
  const teamIdxs = (recv === 'top')
    ? (state.teamTopIdxs || [0, 1])
    : (state.teamBotIdxs || [2, 3]);

  const lineY = (recv === 'top') ? (netY - sDY) : (netY + sDY);

  for (const i of teamIdxs) {
    const p = state.players[i];
    if (!p) continue;

    let clamped = false;

    if (recv === 'top') {
      // не пускать ниже (к сетке)
      if (Number.isFinite(p.y) && p.y > lineY - epsY) {
        p.y = lineY - epsY; clamped = true;
        if (Number.isFinite(p.vy) && p.vy > 0) p.vy *= damp;
      }
      if (p.ty == null || !Number.isFinite(p.ty)) p.ty = p.y;
      if (p.ty > lineY - 1) p.ty = lineY - 1;
    } else {
      // не пускать выше (к сетке)
      if (Number.isFinite(p.y) && p.y < lineY + epsY) {
        p.y = lineY + epsY; clamped = true;
        if (Number.isFinite(p.vy) && p.vy < 0) p.vy *= damp;
      }
      if (p.ty == null || !Number.isFinite(p.ty)) p.ty = p.y;
      if (p.ty < lineY + 1) p.ty = lineY + 1;
    }

    // Информативное событие для HUD/логов (не критично, но полезно)
    if (clamped && state.events) {
      state.events.push({ type: 'receive_line_clamp', team: recv, idx: i, y: p.y, lineY });
    }
  }
}