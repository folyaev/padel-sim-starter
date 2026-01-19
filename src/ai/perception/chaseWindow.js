// src/ai/perception/chaseWindow.js
// After a first bounce on a half, urge that team to chase current ball before a 2nd bounce.
export function applyChaseWindow(state, cfg){
  if (!state || !state.ball || !cfg) return;
  const netY = cfg.netY ?? (cfg.courtH ? cfg.courtH * 0.5 : 0);
  const teamHalf = (state.ball.y > netY) ? 'bottom' : 'top';
  const bounces = state.groundBounces?.[teamHalf] ?? 0;
  if (bounces >= 1) {
    const ETA_WINDOW_S = 0.70; // seconds of urgency window
    if (!state.forceChaseCurrent) {
      state.forceChaseCurrent = { top: 0, bottom: 0 };
    }
    const prev = state.forceChaseCurrent[teamHalf] ?? 0;
    state.forceChaseCurrent[teamHalf] = Math.max(prev, ETA_WINDOW_S);
  }
}
