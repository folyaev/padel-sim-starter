// src/utils/logger.js
// Tiny rally logger with structured reasons + decorators

export function ensureRallyLog(state){
  if (!state) return null;
  state.debug = state.debug || {};
  state.debug.rally = state.debug.rally || { frames: 0, entries: [] };
  return state.debug.rally;
}

export function clearRallyLog(state){
  const rl = ensureRallyLog(state);
  if (rl){ rl.frames = 0; rl.entries.length = 0; }
}

export function logEvent(state, kind, payload = {}){
  const rl = ensureRallyLog(state);
  if (!rl) return;
  rl.entries.push({ t: rl.frames, kind, ...payload });
  try {
    if (typeof window !== 'undefined') {
      if (kind === 'DECISION' && payload?.name) {
        window.lastDecisionName = payload.name;
      }
      if (kind === 'FRAME') {
        window.lastFrameState = payload;
      }
    }
  } catch(_) { /* ignore */ }
}

export function nextFrame(state){
  const rl = ensureRallyLog(state);
  if (!rl) return;
  rl.frames += 1;
}

export function startRally(state){
  clearRallyLog(state);
  logEvent(state, "GAME_RESTARTED", {});
}

export function ballMove(state, B, from, to){
  logEvent(state, "BALL_MOVE", { from, to, vx: B?.vx, vy: B?.vy, z: B?.z });
}

export function playerMove(state, label, role, from, to, why){
  logEvent(state, "PLAYER_MOVE", { who: label, role, from, to, why });
}

export function decision(state, name, why){
  logEvent(state, "DECISION", { name, ...why });
}

// ---- decorators -------------------------------------------------

// Wrap a decision/adjust function and auto-log inputs/outputs + reasons
export function traceDecision(cfg, state, name, fn){
  const enabled = !!cfg?.debug?.rallyLog;
  if (!enabled) return fn;
  return function traced(...args){
    const before = snapshotArgs(args);
    const out = fn.apply(this, args);
    const after  = snapshotArgs(args);
    decision(state, name, { before, after });
    return out;
  };
}

function snapshotArgs(args){
  // keep it small: prune functions, keep only serializable bits
  return args.map(a => {
    if (a==null) return a;
    if (typeof a !== 'object') return a;
    // Shallow prune for frequent structs
    if (a.players && Array.isArray(a.players)){
      return {
        players: a.players.map(p => ({ x:p.x, y:p.y, tx:p.tx, ty:p.ty, side:p.side, team:p.team })),
      };
    }
    if (a.vx!==undefined && a.vy!==undefined && a.x!==undefined && a.y!==undefined){
      return { x:a.x, y:a.y, vx:a.vx, vy:a.vy, z:a.z };
    }
    return a;
  });
}
// ---- pretty print & JSON download -----------------------------------------

export function dumpRallyToConsole(state){
  const rl = ensureRallyLog(state);
  if (!rl) return;
  console.groupCollapsed(`Rally log (${rl.entries?.length||0} records)`);
  for (const e of (rl.entries||[])){
    console.log(`[t=${e.t}]`, e.kind, e);
  }
  console.groupEnd();
}

function makeTimestamp(){
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}__${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

export function downloadRallyJSON(state, prefix = 'rally'){
  const rl = ensureRallyLog(state);
  const payload = rl ? { frames: rl.frames, entries: rl.entries } : { frames: 0, entries: [] };
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const name = `${prefix}_${makeTimestamp()}.json`;
  if (typeof window !== 'undefined' && typeof document !== 'undefined'){
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }
  return name;
}

// Optional: auto-download at rally end when cfg.debug.rallyLogAutoDownload is true.
// The additional cfg parameter is optional, so existing calls remain compatible.
export function endRally(state, reason, extra = {}, cfg){
  logEvent(state, "GAME_ENDED", { reason, ...extra });
  if (cfg?.debug?.rallyLogAutoDownload){
    const prefix = cfg?.debug?.rallyLogPrefix || 'rally';
    try { downloadRallyJSON(state, prefix); } catch(_) { /* ignore */ }
  }
}