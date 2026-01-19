// src/logic/core/netUnlock.js
// Unlock same-team hit lock only after ball clearly passes the net by a margin.
// Adds safety guards and sensible fallbacks for cfg.
export function applyNetHysteresisUnlock(state, cfg){
  // Safety checks to ensure required objects exist
  if (!state || !state.ball || !cfg) return;

  // Use provided config or fallback defaults
  const courtH = Number.isFinite(cfg.courtH) ? cfg.courtH : 2000;
  const netY = Number.isFinite(cfg.netY) ? cfg.netY : (courtH * 0.5);
  const rawMargin = Number.isFinite(cfg.netCrossUnlock) ? cfg.netCrossUnlock : 20;
  const margin = Math.max(6, rawMargin * 0.35);

  // Only unlock if the ball has clearly crossed the net by the margin
  if (state.lockTeam === 'top' && state.ball.y > netY + margin){
    state.lockTeam = null;
    if (state.touchCounts) state.touchCounts.top = 0;
    if (state.events) state.events.push({ type: 'net_unlock', who: 'top', y: state.ball.y });
  }
  if (state.lockTeam === 'bottom' && state.ball.y < netY - margin){
    state.lockTeam = null;
    if (state.touchCounts) state.touchCounts.bottom = 0;
    if (state.events) state.events.push({ type: 'net_unlock', who: 'bottom', y: state.ball.y });
  }
}
