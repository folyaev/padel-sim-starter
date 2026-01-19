// src/ai/perception/netTiming.js
// Helpers around net-line timing perception (wake-up when ball is about to reach the tape)

// Approx seconds until the ball reaches the net line.
// If the ball is moving away from the net, returns Infinity.
export function timeToNet(B, cfg){
  if (!B || !cfg) return Infinity;
  const netY = cfg.netY ?? (cfg.courtH ? cfg.courtH * 0.5 : 0);
  const dy = (netY - (B.y ?? 0));
  const vy = B.vy ?? 0;
  if (!Number.isFinite(dy) || !Number.isFinite(vy)) return Infinity;
  if (vy * dy <= 0) return Infinity; // moving away or zero speed
  // velocities per 60Hz tick; convert to seconds
  return Math.abs(dy / Math.max(1e-6, vy)) / 60;
}

// Cut reaction delay for the team about to be engaged when the ball is net-imminent.
export function applyNetImminentWake(state, cfg, B){
  if (!state || !cfg || !B) return;
  const tNet = timeToNet(B, cfg); // seconds
  if (tNet >= 0.25) return; // ~250 ms to the tape
  const vy = B.vy ?? 0;
  if (vy < 0) {
    // heading toward TOP half → wake TOP sooner
    state.reactTop = Math.min(state.reactTop ?? 0, 0.06);
  } else if (vy > 0) {
    // heading toward BOTTOM half → wake BOTTOM sooner
    state.reactBot = Math.min(state.reactBot ?? 0, 0.06);
  }
}