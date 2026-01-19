// src/state/timers.js
/**
 * Centralized decay and normalization of transient timers/state each frame
 */
// Collects scattered per-tick decays & guards into one place
export function decayStateTimers(state, cfg, dt){
  // Helper to ensure paired top/bottom timers exist and decay
  const ensurePair = (key) => {
    if(!state[key]) state[key] = { top:0, bottom:0 };
    state[key].top    = Math.max(0, (state[key].top||0) - dt);
    state[key].bottom = Math.max(0, (state[key].bottom||0) - dt);
  };

  // --- Urgent chase ---
  if (!state.forceChaseCurrent) state.forceChaseCurrent = { top:0, bottom:0 };
  state.forceChaseCurrent.top    = Math.max(0, (state.forceChaseCurrent.top||0)    - dt);
  state.forceChaseCurrent.bottom = Math.max(0, (state.forceChaseCurrent.bottom||0) - dt);

  // --- Defense streak ---
  // Ensure defenseStreak exists (do not decay here — logic handles it)
  if(!state.defenseStreak) state.defenseStreak = { top:0, bottom:0 };

  // --- Player timers ---
  for(const p of state.players){
    if(!Number.isFinite(p.x)) p.x = cfg.courtW*0.5;
    if(!Number.isFinite(p.y)) {
      p.y = (p.team==='top'? cfg.courtH*0.18 : cfg.courtH*0.82);
    }
    if(!Number.isFinite(p.vx)) p.vx = 0;
    if(!Number.isFinite(p.vy)) p.vy = 0;
    p.midCD = Math.max(0, (p.midCD||0) - dt);
    p.anchorHoldT = Math.max(0, (p.anchorHoldT||0) - dt);
  }

  // --- Team reaction ---
  state.reactTop = Math.max(0, (state.reactTop||0) - dt);
  state.reactBot = Math.max(0, (state.reactBot||0) - dt);

  // --- Split-step timers ---
  state.splitStepTop = Math.max(0, (state.splitStepTop||0) - dt);
  state.splitStepBot = Math.max(0, (state.splitStepBot||0) - dt);

  // --- Receive/role latches ---
  ensurePair("receiveHold");
  ensurePair("dropBackHold");
  ensurePair("coverMidHold");
  ensurePair("backAnchorHold");
  ensurePair("backStep");
  ensurePair("halfFirstHold");
  ensurePair("hunterLockT");

  // Normalize hunterLock based on hunterLockT timers
  if(!state.hunterLock) state.hunterLock = { top:null, bottom:null };
  if(state.hunterLockT.top<=0)    state.hunterLock.top = null;
  if(state.hunterLockT.bottom<=0) state.hunterLock.bottom = null;

  // --- Shot HUD timer ---
  if(state.shotHUD && state.shotHUD.timer!=null) {
    state.shotHUD.timer = Math.max(0, Math.floor(state.shotHUD.timer - dt*60));
  }

  // --- Transient chiquita plan ---
  if (state.__planChiquita){
    state.__planChiquita.ttl = Math.max(0, (state.__planChiquita.ttl||0) - dt);
    if (state.__planChiquita.ttl <= 0) state.__planChiquita = null;
  }

  // --- Post-serve micro-freeze ---
  if(state.freeze && state.freeze.t>0){
    state.freeze.t = Math.max(0, state.freeze.t - dt);
    if(state.freeze.t<=0) state.freeze = null;
  }

  // --- Z-gate grace ---
  if(state.zGateGrace>0) state.zGateGrace = Math.max(0, state.zGateGrace - dt*60);
}