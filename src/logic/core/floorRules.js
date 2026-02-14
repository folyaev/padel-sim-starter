// src/logic/floorRules.js
import { pointInRect } from "./geom.js";

/**
 * Применяем НЕ-физические правила, которые срабатывают на отскоке от пола.
 * Вся физика (скорости/спин) — в physics/floor.js; судейство держим здесь.
 */
export function applyFloorBounceRules(state, cfg, events, ball, handlers){
  const { serveFault, resetRally } = handlers || {};
  if (!state || !cfg || !ball) return;
  const netY = (cfg.netY != null) ? cfg.netY : ((cfg.courtH ? cfg.courtH * 0.5 : 0));

  // 1) Double-bounce fail (по половине), если включено cfg.experimental.failRestart
  if (!state.groundBounces) state.groundBounces = { top:0, bottom:0 };
  const half = (ball.y < netY) ? 'top' : 'bottom';
  state.groundBounces[half] = (state.groundBounces[half]||0) + 1;
  if (cfg.experimental?.failRestart && state.groundBounces[half] >= 2) {
    if (events) events.push({ type:'fail_double_bounce', half });
    if (state?.pendingReset == null) state.pendingReset = { type: 'fail_double_bounce', half };
    if (!cfg.experimental?.failRestart && typeof resetRally === 'function') resetRally(state, cfg);
    return; // дальше правила не обрабатываем на этот отскок
  }

  // 2) Serve judge: первый отскок должен попасть в правильный сервис-бокс/половину
  if (state.serveJudge){
    const recvHalf = state.serveJudge.recv; // 'top' | 'bottom'
    if (!state.serveJudge.landed){
      // Если первый отскок не на стороне принимающих — это сразу fault
      if (half !== recvHalf){
        if (typeof serveFault === 'function') serveFault(state, cfg, events, 'serve_wrong_half');
        state.serveJudge = null; // снять надзор подачи
        return;
      }
      // Допуск по линии: считаем касание линии как «в бокс»
      const tol = (cfg.lineTolerance ?? (cfg.ballR ?? 6));
      const ok = pointInRect(ball.x, ball.y, state.serveJudge.box, Math.max(0, tol));
      if (!ok){
        if (typeof serveFault === 'function') serveFault(state, cfg, events, 'serve_out_box');
        state.serveJudge = null; // снять надзор подачи (розыгрыш перезапущен внутри serveFault)
        return;
      }
      state.serveJudge.landed = true; // корректный первый отскок
      if (events) events.push({ type: 'serve_box_ok', half: recvHalf });
    } else {
      // второй отскок на стороне принимающих до удара — снимаем надзор подачи
      state.serveJudge = null;
    }
  }

  // 3) Пометка «первый контакт» когда ждали приземления на конкретной половине
  if (state.awaitLandingTeam && state.firstContact == null){
    if (half === state.awaitLandingTeam){
      state.firstContact = 'floor';
      state.floorLatched = true;
    }
  }
}
