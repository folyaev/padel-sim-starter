// src/logic/gameplay/failContext.js
// Small helper to expose fail-mode touch context across subsystems.
export function getFailModeContext(state, cfg){
  if (!state || !(cfg?.experimental?.failRestart)) return null;
  const hitsTop = state.failModeHits?.top ?? 0;
  const hitsBottom = state.failModeHits?.bottom ?? 0;
  const minTouches = Math.max(0, cfg.failMode?.minTouchesPerSide ?? 10);
  const riskUnlock = cfg.failMode?.riskUnlockTouches ?? Math.max(minTouches + 2, 12);
  const smashUnlockHits = cfg.failMode?.smashUnlockHits ?? riskUnlock;
  const safeWindow = Math.min(hitsTop, hitsBottom) < minTouches;
  const allowHighRisk = (hitsTop >= riskUnlock) && (hitsBottom >= riskUnlock);
  return {
    enabled: true,
    hitsTop,
    hitsBottom,
    minTouches,
    riskUnlock,
    smashUnlockHits,
    safeWindow,
    allowHighRisk,
    extraLobChance: cfg.failMode?.safeWindowExtraLobChance ?? 0.35,
    dropChance: cfg.failMode?.dropChance ?? 0.12,
    speedMul: cfg.failMode?.safeWindowSpeedMul ?? 0.9,
  };
}
