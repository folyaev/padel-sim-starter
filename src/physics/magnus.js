// src/physics/magnus.js
// Centralized Magnus & spin-air effects

function safeNum(v, d=0){ return Number.isFinite(v) ? v : d; }

export function applyMagnus(B, cfg, dt){
  if (!B || !cfg) return;
  const tick = safeNum(dt, 1/60) * 60; // legacy-per-tick feel

  const vx = safeNum(B.vx, 0), vy = safeNum(B.vy, 0);
  const spin = safeNum(B.spin, 0), topSpin = safeNum(B.topSpin, 0);

  // Lateral Magnus from side spin (B.spin)
  if (Math.abs(spin) > 1e-6){
    const v = Math.hypot(vx, vy);
    const magMul = 0.4 + 0.6 * Math.min(1, v/12);
    const coeff = safeNum(cfg.spinCoeff, 0.06);
    B.vx = vx + spin * coeff * magMul * tick;
    // small lateral spin decay per frame
    B.spin = spin * safeNum(cfg.spinDecay, 0.992);
  }

  // Vertical Magnus-like dip from top/back spin (B.topSpin)
  if (Math.abs(topSpin) > 1e-6){
    const vMag = Math.hypot(vx, vy);
    const magMulV = 0.4 + 0.6 * Math.min(1, vMag/12);
    const coeffV = safeNum(cfg.spinVertK, 0.04);
    B.vy = vy - topSpin * coeffV * tick * magMulV;
    // slow air decay of vertical component
    B.topSpin = topSpin * safeNum(cfg.spinDecayAir, 0.998);
  }
}