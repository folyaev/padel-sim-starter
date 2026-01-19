// src/logic/receive/discipline.js
import { decision as trackDecision, intention, perception } from "../../render/hud/emitters.js";

// --- helpers ---------------------------------------------------------------
function _etaToFloorSeconds(B){
  if (!B || !Number.isFinite(B.z) || !Number.isFinite(B.vz)) return Infinity;
  if (B.vz >= 0) return Infinity;
  const vz = Math.abs(B.vz);
  return (B.z || 0) / (vz || 1e-6);
}
function _isBallGoingDeeper(B, team){
  if (!B || !team) return false;
  // Для top глубже = к меньшим Y; для bottom глубже = к большим Y
  return team === 'top' ? (B.vy || 0) < 0 : (B.vy || 0) > 0;
}

// --- ETA based hunter/cover helpers -----------------------------------------
const HYSTERESIS_MS = 220;   // keep locked hunter at least this long
const ETA_CLEAR_MS  = 160;   // require advantage to switch hunter
const SHADOW_BACK   = 140;   // how far cover stays behind hunter target
const SHADOW_SIDE   = 110;   // lateral offset for cover
const MIN_PAIR_SEP  = 130;   // minimum separation between pair targets

function _etaMs(p, tx, ty, vFallback){
  if (!p) return Infinity;
  const dx = tx - (p.x || 0), dy = ty - (p.y || 0);
  const dist = Math.hypot(dx, dy);
  const v = Math.max(80, p.maxSpeed || vFallback || 320);
  return (dist / v) * 1000;
}
function _perp(x, y){ return { x: -y, y: x }; }

function _lockHunter(state, team, idx){
  state.teamLocks ||= {};
  const now = (state.t || 0) * 1000;
  state.teamLocks[team] = { idx, until: now + HYSTERESIS_MS };
}
function _currentHunter(state, team){
  const now = (state.t || 0) * 1000;
  const lock = state.teamLocks && state.teamLocks[team];
  return (lock && lock.until > now) ? lock.idx : null;
}

// Strict Hunter/Cover split applied right after a cross onto the receiving half
export function applyStrictReceiveDiscipline(state, cfg, events, isTopBall, B){
  // Guards
  if (!state || !cfg || !Array.isArray(state.players)) return;
  const players = state.players;
  if (players.length < 4) return;

  try{
    const recvTeam2 = isTopBall ? 'top' : 'bottom';
    const idxL = players.findIndex(p => p && p.team === recvTeam2 && p.side === 'L');
    const idxR = players.findIndex(p => p && p.team === recvTeam2 && p.side === 'R');
    if (idxL < 0 || idxR < 0) return;

    const pidL = players[idxL]?.id || players[idxL]?.label || players[idxL]?.name || players[idxL]?.side || `${recvTeam2}-L`;
    const pidR = players[idxR]?.id || players[idxR]?.label || players[idxR]?.name || players[idxR]?.side || `${recvTeam2}-R`;

    // Midline & hunter side detection (use passed B if provided)
    const midX = (Number.isFinite(cfg.courtW) ? cfg.courtW : 1000) * 0.5;
    const ballX = (B && Number.isFinite(B.x)) ? B.x : (state.ball?.x ?? midX);
    const hunterSide = (ballX < midX) ? 'L' : 'R';
    const hunterIdx = (hunterSide === 'L') ? idxL : idxR;
    const coverIdx  = (hunterSide === 'L') ? idxR : idxL;

    const pidCover = (hunterSide === 'L') ? pidR : pidL;
    const etaToFloor = _etaToFloorSeconds(B);   // сек до касания пола
    const goingDeep  = _isBallGoingDeeper(B, recvTeam2);

    // Emit intentions + decision
    try {
      const pidH = (hunterSide === 'L') ? pidL : pidR;
      const pidC = (hunterSide === 'L') ? pidR : pidL;
      intention(pidH, "role:hunter", 0.9, "receive");
      intention(pidC, "role:cover",  0.8, "receive");
      trackDecision(recvTeam2, "positioning", { primary: `receive:assign:${hunterSide}` }, 0.85);
    } catch(_) {}

    // Lock hunter role for a short window
    let holdSec = (cfg.decisions?.receive?.holdSec ?? 1.2);
    if (state.phase === 'serve') {
      holdSec = holdSec * 0.5;
    }
    state.hunterLock  ||= { top:null, bottom:null };
    state.hunterLockT ||= { top:0,   bottom:0    };
    state.hunterLock[recvTeam2] = hunterSide;
    state.hunterLockT[recvTeam2] = holdSec;
    try {
      trackDecision(recvTeam2, "positioning", { primary: `receive:lock:${hunterSide}`, factors:[{ factor:"holdSec", weight:1, value:holdSec }] }, 0.8);
    } catch(_) {}

    // Park cover at a safe rear/side anchor and give it priority via coverAnchorForce
    state.coverAnchorForce ||= { top:0, bottom:0, idxTop:null, idxBottom:null };
    const cover = players[coverIdx];
    if (!cover) return; // safety guard

    const sidePad = (cfg.decisions?.receive?.sidePad ?? 100);
    const backPad = (cfg.decisions?.receive?.backPad ?? 120);
    const sideMargin = Number.isFinite(cfg.sideMargin) ? cfg.sideMargin : 0;
    const playerR = Number.isFinite(cfg.playerR) ? cfg.playerR : 16;
    const courtW  = Number.isFinite(cfg.courtW) ? cfg.courtW : 1000;
    const courtH  = Number.isFinite(cfg.courtH) ? cfg.courtH : 2000;

    const anchorX = (cover.side === 'L')
      ? (sideMargin + playerR + sidePad)
      : (courtW - (sideMargin + playerR + sidePad));
    const anchorY = (cover.team === 'top')
      ? (playerR + backPad)
      : (courtH - (playerR + backPad));

    if (state.phase === 'serve') {
      // During serve phase keep cover anchored softly but explicitly set anchor target
      const hold = holdSec * 0.5;
      cover.anchorHoldT = Math.max(cover.anchorHoldT||0, hold);
      cover.anchorX = anchorX; cover.anchorY = anchorY;
      // Set initial target to anchor to avoid "sticking" with hunter
      const dx0 = (cover.tx ?? cover.x) - anchorX;
      const dy0 = (cover.ty ?? cover.y) - anchorY;
      if (!Number.isFinite(dx0) || !Number.isFinite(dy0) || Math.hypot(dx0, dy0) > 6){
        cover.tx = anchorX; cover.ty = anchorY;
      }
      try {
        const pidC = (hunterSide === 'L') ? pidR : pidL;
        intention(pidC, "anchor:receive", 0.8, "short");
        trackDecision(coverIdx, "positioning", { primary: "anchor:hold", factors:[{ factor:"holdSec", weight:1, value:hold }] }, 0.5);
      } catch(_) {}

      // Early break: if deep and hot ETA — drop anchor for intercept
      if (goingDeep && etaToFloor < 0.62) {
        cover.anchorHoldT = 0;
        try {
          intention(pidCover, "interceptEarly", 0.9, "break-anchor");
          trackDecision(recvTeam2, "positioning", { primary: "anchor:break", factors:[{ factor:"etaToFloor", weight:1, value: Math.round(etaToFloor*1000) }] }, 0.75);
        } catch(_) {}
      }
    } else {
      // Only set target if we are not already anchoring or target drifted notably
      const dx = (cover.tx ?? cover.x) - anchorX;
      const dy = (cover.ty ?? cover.y) - anchorY;
      const needSet = !Number.isFinite(dx) || !Number.isFinite(dy) || (Math.abs(dx) > 2 || Math.abs(dy) > 2) || (cover.anchorHoldT ?? 0) <= 0;
      if (needSet){
        cover.tx = anchorX;
        cover.ty = anchorY;
        try {
          const pidC = (hunterSide === 'L') ? pidR : pidL;
          intention(pidC, "anchor:receive", 0.8, "short");
          trackDecision(coverIdx, "positioning", { primary: "anchor:set", factors:[{ factor:"x,y", weight:1, value:{ x:Math.round(anchorX), y:Math.round(anchorY) } }] }, 0.75);
        } catch(_) {}
      }

      const forceDuration = holdSec;
      if (cover.team === 'top') {
        state.coverAnchorForce.top = forceDuration; state.coverAnchorForce.idxTop = coverIdx;
      } else {
        state.coverAnchorForce.bottom = forceDuration; state.coverAnchorForce.idxBottom = coverIdx;
      }
      try { perception(recvTeam2, "coverAnchorForce", forceDuration, 0.6); } catch(_) {}

      // Per-player anchor hold bookkeeping
      cover.anchorHoldT = forceDuration;
      cover.anchorX = anchorX; cover.anchorY = anchorY;
      try {
        const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
        cover._anchorStartTs ||= now; // remember the first time we anchored
        const totalSec = holdSec;
        const elapsed = (now - cover._anchorStartTs) / 1000;
        const remainSec = Math.max(0, totalSec - elapsed);
        if (!cover._lastAnchorHoldLogTs || (now - cover._lastAnchorHoldLogTs) > 250) {
          // prefer indexing by coverIdx so HUD binds to the exact player card
          trackDecision(coverIdx, "positioning", { primary: "anchor:hold", factors:[{ factor:"remain", weight:1, value:`${Math.round(remainSec*1000)}ms` }] }, 0.7);
          cover._lastAnchorHoldLogTs = now;
        }
      } catch(_) {}

      state.backAnchor ||= { top:null, bottom:null };
      state.backAnchor[cover.team] = { x: anchorX, y: anchorY };

      // Break anchor in hot scenarios during rally too
      if (goingDeep && etaToFloor < 0.55) {
        cover.anchorHoldT = 0;
        if (cover.team === 'top') { state.coverAnchorForce.top = 0; state.coverAnchorForce.idxTop = null; }
        else { state.coverAnchorForce.bottom = 0; state.coverAnchorForce.idxBottom = null; }
        try {
          intention(pidCover, "interceptEarly", 0.9, "break-anchor");
          trackDecision(recvTeam2, "positioning", { primary: "anchor:break", factors:[{ factor:"etaToFloor", weight:1, value: Math.round(etaToFloor*1000) }] }, 0.80);
        } catch(_) {}
      }
    }

    // Debug event
    if (Array.isArray(events)) {
      events.push({ type:'dbg_anchor', team: cover.team, coverSide:'receive', x: anchorX, y: anchorY, t: holdSec });
      try { trackDecision(recvTeam2, "debug", { primary: "emit:dbg_anchor" }, 0.5); } catch(_) {}
    }
  } catch(_) { /* noop */ }
}

/**
 * ETA-based receive discipline that keeps a stable hunter (with hysteresis)
 * and places the cover into a "shadow" behind & aside of the hunter target.
 * This function complements applyStrictReceiveDiscipline and can be called
 * every frame during receive/rally.
 *
 * @param {Object} state  - sim state
 * @param {Object} cfg    - config
 * @param {'top'|'bottom'} team - receiving team
 * @param {number} idxL   - index of left defender of the team
 * @param {number} idxR   - index of right defender of the team
 * @param {Function} predict - () => {x,y,tMs} predicted next landing
 */
export function applyReceiveDiscipline(state, cfg, team, idxL, idxR, predict){
  try{
    if (!state || !cfg || !Array.isArray(state.players)) return;
    const P = state.players;
    const A = P[idxL], B = P[idxR];
    if (!A || !B) return;

    const pred = (typeof predict === 'function') ? predict() : null;
    if (!pred || !Number.isFinite(pred.x) || !Number.isFinite(pred.y)) return;

    const vBase = cfg.player?.baseSpeed || 320;
    const etaA = _etaMs(A, pred.x, pred.y, vBase);
    const etaB = _etaMs(B, pred.x, pred.y, vBase);

    // who is currently locked
    let locked = _currentHunter(state, team);
    if (locked === idxL || locked === idxR){
      // allow switching only if clear advantage appears
      const betterA = (etaB - etaA) > ETA_CLEAR_MS;
      const betterB = (etaA - etaB) > ETA_CLEAR_MS;
      if (locked === idxL && betterB) locked = null;
      if (locked === idxR && betterA) locked = null;
    }

    let hIdx, cIdx;
    if (locked == null){
      // pick by ETA and lock
      if (etaA <= etaB){ hIdx = idxL; cIdx = idxR; } else { hIdx = idxR; cIdx = idxL; }
      _lockHunter(state, team, hIdx);
      try { trackDecision(team, "positioning", { primary:`receive:hunterLock:${hIdx===idxL?'L':'R'}`, factors:[{factor:'eta', weight:1, value:{L:Math.round(etaA), R:Math.round(etaB)}}] }, 0.85);} catch {}
    } else {
      hIdx = locked;
      cIdx = (locked === idxL) ? idxR : idxL;
    }

    const H = P[hIdx], C = P[cIdx];

    // mark roles for movement layer
    H.isHunter = 1; C.isHunter = 0;
    H.mateIdx = cIdx; C.mateIdx = hIdx;

    // hunter goes to predicted landing
    H.tx = pred.x; H.ty = pred.y;

    // cover goes to shadow: a bit back and to side from hunter->target
    const dirX = pred.x - H.x, dirY = pred.y - H.y;
    const len = Math.hypot(dirX, dirY) || 1;
    const ux = dirX / len, uy = dirY / len;
    const pv = _perp(ux, uy);
    // keep lateral offset so the pair keeps width (choose side by relative x)
    const sideSign = (C.x < H.x ? -1 : 1);

    let shadowX = pred.x - ux * SHADOW_BACK + pv.x * SHADOW_SIDE * sideSign;
    let shadowY = pred.y - uy * SHADOW_BACK + pv.y * SHADOW_SIDE * sideSign;

    // anti‑slip: keep minimum separation between pair targets
    const dtx = shadowX - H.tx, dty = shadowY - H.ty;
    const d = Math.hypot(dtx, dty);
    if (d < MIN_PAIR_SEP){
      const k = (MIN_PAIR_SEP - d) / (d || 1);
      shadowX += pv.x * k * sideSign;
      shadowY += pv.y * k * sideSign;
    }

    C.tx = shadowX; C.ty = shadowY;

    // HUD breadcrumbs
    try{
      intention(H.id || hIdx, "role:hunter", 0.9, "receive");
      intention(C.id || cIdx, "role:cover", 0.8, "receive");
      trackDecision(team, "positioning", { primary:"receive:setTargets", factors:[
        { factor:"hunter", weight:1, value:{ idx:hIdx, tx:Math.round(H.tx), ty:Math.round(H.ty), eta:Math.round(Math.min(etaA,etaB)) } },
        { factor:"cover",  weight:1, value:{ idx:cIdx, tx:Math.round(C.tx), ty:Math.round(C.ty) } }
      ] }, 0.75);
    }catch{}
  }catch{}
}
