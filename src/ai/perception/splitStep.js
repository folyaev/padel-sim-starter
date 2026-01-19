// src/ai/perception/splitStep.js
// Briefly limit receivers' movement just after serve/net-cross and add micro-footwork wiggle
export function applySplitStepDampener(state, cfg, dt){
  if (!state || !Array.isArray(state.players) || !cfg) return;
  dt = dt || 0;

  const dampTop = (state.splitStepTop||0) > 0;
  const dampBot = (state.splitStepBot||0) > 0;
  if (!(dampTop || dampBot)) return;

  const dMax    = Math.max(0, Math.min(1, cfg.split?.dampMax ?? 0.55));
  const jMax    = Math.max(0, cfg.split?.nudgeMax ?? 6);
  const durBase = Math.max(1e-3, cfg.split?.durationCross ?? 0.22);

  for (const p of state.players){
    if (!p) continue;
    const active = (p.team==='top' && dampTop) || (p.team==='bottom' && dampBot);
    if (!active) continue;

    // fraction of time left in split window (0..1)
    const tLeft = (p.team==='top' ? (state.splitStepTop||0) : (state.splitStepBot||0));
    const f = Math.max(0, Math.min(1, (durBase > 0 ? (tLeft / durBase) : 1)));

    // velocity damping scales with remaining time: early → strong (≈dMax), late → weak (→1.0)
    const k = 1 - (1 - dMax) * f; // linear blend
    if (Number.isFinite(p.vx)) p.vx *= k;
    if (Number.isFinite(p.vy)) p.vy *= k;

    // Micro-nudge only if not anchor-held (avoid jitter on fixed cover anchors)
    const anchored = (p.anchorHoldT||0) > 0;
    if (!anchored && Number.isFinite(p.tx)){
      const nudge = (p.side==='L' ? -1 : +1) * (jMax * f);
      if (Number.isFinite(p.tx)) {
        p.tx += nudge;
      }
    }
  }
}