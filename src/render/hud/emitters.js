// src/render/hud/emitters.js
// Collects per-frame UI updates (HUD possession, fault banner, debug logs) into one helper.

// Node ESM requires explicit extension; bundlers also handle it
import { decisionTracker } from '../../ai/decision-tracking/DecisionTracker.js';

// --- HUD state bridge + fan-out helpers ------------------------------------
let __getState = null;

// Monolith registers a fn that returns the latest simulation state
export function registerStateBridge(fn){ __getState = fn; }

function teamPlayerIds(team){
  const s = __getState?.();
  if(!s || !Array.isArray(s.players)) return [];
  // prefer explicit p.team if present, otherwise infer by index
  return s.players
    .map((p, i) => ({ p, i }))
    .filter(x => (x.p?.team ?? (x.i < 2 ? 'top' : 'bottom')) === team)
    .map(x => x.i);
}

function fanOutId(rawId, cb){
  // If explicit team id → duplicate to both players of that team
  if(rawId === 'top' || rawId === 'bottom'){
    const ids = teamPlayerIds(rawId);
    if(ids.length){ ids.forEach(cb); return; }
  }
  // Convenience alias used in receive guards
  if(rawId === 'receive-team'){
    const s = __getState?.();
    const t = s?.awaitLandingTeam; // which team is currently awaiting landing
    if(t === 'top' || t === 'bottom'){
      const ids = teamPlayerIds(t);
      if(ids.length){ ids.forEach(cb); return; }
    }
  }
  // Otherwise pass through as-is (player index or object understood by tracker)
  cb(rawId);
}

/**
 * @param {Object} args
 * @param {Array}  args.ev - events emitted by the physics/logic step this frame
 * @param {Object} args.state - current simulation state
 * @param {Object} args.cfg - config (unused for now, reserved)
 * @param {number} args.now - performance.now() timestamp
 * @param {Object} args.possTsRef - ref-like { current:number } throttling timestamp
 * @param {Function} args.setPoss - React setState for possession HUD
 * @param {Function} args.setFaultHUD - React setState for transient fault banner
 * @param {Function} args.setTestLog - React setState for test/debug log
 * @param {Object} args.playersTsRef              // optional throttle for players snapshot
 * @param {Function} args.setHudPlayers           // optional setter for per-player HUD rows
 * @param {Object} args.ballTsRef                 // optional throttle for ball snapshot
 * @param {Function} args.setHudBall              // optional setter for ball HUD (speed,z)
 */
export function processUiEvents({ ev, state, cfg, now, possTsRef, setPoss, setFaultHUD, setTestLog, playersTsRef, setHudPlayers, ballTsRef, setHudBall }){
  const safeFind = (pred) => (Array.isArray(ev) ? ev.find(pred) : null);
  // 1) Possession HUD (throttled)
  try{
    const ps = state?.__possSmooth ?? state?.__possession ?? 0;
    if (Number.isFinite(ps)){
      if ((now - (possTsRef.current||0)) > 80){
        possTsRef.current = now;
        setPoss(ps);
      }
    }
  }catch(_){/* noop */}

  // 2) Fault banner + consolidate in TestLog
  const faultEv = safeFind(e => e && typeof e.type === 'string' && e.type.startsWith('fault_'))
               || safeFind(e => e && e.type === 'fail_double_bounce');
  if (faultEv) {
    let text = 'Fault';
    if (faultEv.type === 'fault_wall_before_bounce') text = 'Fault: wall before bounce';
    else if (faultEv.type === 'fault_mesh_before_bounce') text = 'Fault: mesh before bounce';
    else if (faultEv.type === 'fail_double_bounce') text = 'Fault: double bounce';
    else if (faultEv.type === 'fault_serve'){
      const r = faultEv.reason || 'serve';
      const map = {
        serve_out_box: 'Serve fault: out (service box)',
        serve_wall_before_bounce: 'Serve fault: wall before bounce',
        serve_fence_after_bounce: 'Serve fault: fence after first bounce',
        serve_foot_fault: 'Serve fault: foot fault (position)'
      };
      text = map[r] || ('Serve fault');
    }

    const fh = { text, until: Date.now() + 900 };
    setFaultHUD(fh);
    try { if (typeof window !== 'undefined') window.faultHUD = fh; } catch(_) {}

    setTestLog(prev => {
      const lines = (prev || '').split('\n').filter(Boolean);
      const nonFault = lines.filter(l => !/^ℹ️\s*Fault:/i.test(l) && !/^Fault:/i.test(l));
      return (nonFault.length ? nonFault.join('\n') + '\n' : '') + `ℹ️ ${text}`;
    });
  }

  // 2.5) Fail diagnostics (safe-window replay reason)
  const failDiag = safeFind(e => e && e.type === 'fail_diag');
  if (failDiag?.summary) {
    const s = failDiag.summary;
    const f = s.finish || {};
    const lf = s.lastFailure || {};
    const fr = s.frame || {};
    const line =
      `ℹ️ failDiag: end=${f.type || 'n/a'}:${f.reason || 'n/a'} ` +
      `block=${lf.reason || 'n/a'} ` +
      `dist=${Number.isFinite(fr.nearestDist) ? Math.round(fr.nearestDist) : 'n/a'} ` +
      `eta=${Number.isFinite(fr.nearestEta) ? fr.nearestEta.toFixed(2) : 'n/a'} ` +
      `lock=${fr.lockTeam || 'none'} hits=${s.hits?.top ?? 0}/${s.hits?.bottom ?? 0}`;
    setTestLog(prev => {
      const lines = (prev || '').split('\n').filter(Boolean);
      const nonFail = lines.filter(l => !/^ℹ️\s*failDiag:/i.test(l));
      return (nonFail.length ? nonFail.join('\n') + '\n' : '') + line;
    });
  }

  // 3) Debug: anchor activations
  const dbgAnchor = safeFind(e => e && e.type === 'dbg_anchor');
  if (dbgAnchor) {
    const { team, coverSide, x, y, t } = dbgAnchor;
    setTestLog(prev => {
      const lines = (prev || '').split('\n').filter(Boolean);
      const nonAnchor = lines.filter(l => !/^ℹ️\s*anchor:/i.test(l));
      const line = `ℹ️ anchor: team ${String(team).toUpperCase()} cover=${coverSide} t=${(t||0).toFixed(2)} @ (${Math.round(x)},${Math.round(y)})`;
      return (nonAnchor.length ? nonAnchor.join('\n') + '\n' : '') + line;
    });
  }

  // 4) Debug: defense patience streak updates
  const dbgDP = safeFind(e => e && e.type === 'dbg_defense_streak');
  if (dbgDP) {
    const { team, streak } = dbgDP;
    setTestLog(prev => {
      const lines = (prev || '').split('\n').filter(Boolean);
      const nonDP = lines.filter(l => !/^ℹ️\s*dp:/i.test(l));
      const line = `ℹ️ dp: team ${String(team).toUpperCase()} streak=${Math.round(streak*100)/100}`;
      return (nonDP.length ? nonDP.join('\n') + '\n' : '') + line;
    });
  }

  // 4.5) Last DECISION for this frame (for HUD)
  let lastDecisionName = '';
  try {
    if (Array.isArray(ev)){
      for (let i = ev.length - 1; i >= 0; i--) {
        const e = ev[i];
        if (e && e.kind === 'DECISION' && typeof e.name === 'string') { lastDecisionName = e.name; break; }
        if (e && e.type === 'DECISION' && typeof e.name === 'string') { lastDecisionName = e.name; break; }
      }
    }
  } catch(_) { /* ignore */ }
  if (!lastDecisionName && typeof window !== 'undefined' && window.lastDecisionName) {
    lastDecisionName = window.lastDecisionName;
  }

  try {
    if (lastDecisionName && typeof window !== 'undefined') {
      window.lastDecisionName = lastDecisionName;
    }
  } catch(_) { /* ignore */ }

  // 5) Per-player HUD snapshot (throttled ~120ms)
  if (typeof setHudPlayers === 'function') {
    const tRef = playersTsRef || possTsRef; // fallback на общий троттлер
    if ((now - (tRef?.current || 0)) > 120) {
      if (tRef) tRef.current = now; // безопасно, если ref есть
      try{
        const P = state?.players || [];
        // Heuristic HUD marker: if cover is ≥25% closer than current hunter, mark team as 'SWAP'
        let swapTeam = null;
        try {
          const B = state?.ball || {}; const bx = B.x ?? 0, by = B.y ?? 0;
          const byTeam = { top:[], bottom:[] };
          for (let i=0;i<P.length;i++){
            const p = P[i] || {};
            const team = (p.team === 'top' || p.team === 'bottom') ? p.team : (i < 2 ? 'top' : 'bottom');
            const side = (p.side === 'L' || p.side === 'R') ? p.side : (i % 2 === 0 ? 'L' : 'R');
            byTeam[team].push({ i, side, x: p.x||0, y: p.y||0 });
          }
          const hl = state?.hunterLock || { top:null, bottom:null };
          for (const team of ['top','bottom']){
            const arr = byTeam[team]; if (!arr || arr.length < 2) continue;
            const left  = arr.find(a => a.side==='L') || arr[0];
            const right = arr.find(a => a.side==='R') || arr[1];
            const idxL = left.i, idxR = right.i;
            const dL = Math.hypot((P[idxL]?.x||0) - bx, (P[idxL]?.y||0) - by);
            const dR = Math.hypot((P[idxR]?.x||0) - bx, (P[idxR]?.y||0) - by);
            const hunterSide = hl[team];
            const hunterIdx  = hunterSide === 'L' ? idxL : hunterSide === 'R' ? idxR : null;
            const coverIdx   = hunterIdx === idxL ? idxR : hunterIdx === idxR ? idxL : null;
            if (hunterIdx != null && coverIdx != null){
              const dh = (hunterIdx === idxL) ? dL : dR;
              const dc = (coverIdx === idxL) ? dL : dR;
              if (dc < dh * 0.75) swapTeam = team; // only mark; no mutation
            }
          }
        } catch(_) { /* ignore */ }
        const out = P.map((p, idx) => {
          const speed = Math.hypot(p?.vx || 0, p?.vy || 0);
          const distToNet = Math.abs((p?.y ?? 0) - (cfg?.netY ?? 0));
          const role = p?.role || ((idx % 2 === 0) ? 'H' : 'C');
          const stamina = Number.isFinite(p?.stamina) ? p.stamina : 0;
          const staminaMax = Number.isFinite(p?.staminaMax) ? p.staminaMax : 100;
          const staminaPct = Math.round((staminaMax ? (stamina / staminaMax) : 0) * 100);
          const teamEff = p?.team || ((idx < 2) ? 'top' : 'bottom');
          const note = (swapTeam && (teamEff === swapTeam)) ? 'SWAP' : '';
          return {
            id: p?.name || `P${idx + 1}`,
            name: p?.name || `P${idx + 1}`,
            sprint: !!p?.sprint,
            x: Math.round(p?.x ?? 0),
            y: Math.round(p?.y ?? 0),
            speed: Math.round(speed * 10) / 10,
            distToNet: Math.round(distToNet),
            stamina: stamina,
            staminaMax: staminaMax,
            staminaPct: staminaPct,
            role,
            team: p?.team || ((idx < 2) ? 'top' : 'bottom'),
            side: p?.side || ((idx % 2) === 0 ? 'L' : 'R'),
            note,
            affect: lastDecisionName || '',
            anchor: Math.round((p?.anchorHoldT || 0) * 100) / 100,
          };
        });
        setHudPlayers(out);
      }catch(_){ /* ignore snapshot errors */ }
    }
  }

  // 6) Ball snapshot (speed + z), throttled ~120ms
  if (typeof setHudBall === 'function') {
    const tRef = ballTsRef || possTsRef;
    if ((now - (tRef?.current || 0)) > 120) {
      if (tRef) tRef.current = now;
      try{
        const B = state?.ball || {};
        const speed = Math.hypot(B.vx||0, B.vy||0);
        const z = B.z || 0;
        setHudBall({ speed, z });
      }catch(_){ /* ignore */ }
    }
  }
}

// === Decision/HUD stream helpers (bridge to DecisionTracker) ===
export function decision(playerIndex, decisionType, reasoning = {}, confidence = 1) {
  try {
    fanOutId(playerIndex, pid => decisionTracker.trackDecision(pid, decisionType, reasoning, confidence));
  } catch (_) {}
}
export function intention(playerIndex, intent, priority = 0.5, timeframe = 'now') {
  try {
    fanOutId(playerIndex, pid => decisionTracker.trackIntention(pid, intent, priority, timeframe));
  } catch (_) {}
}
export function perception(playerIndex, what, value, importance = 0.5) {
  try {
    fanOutId(playerIndex, pid => decisionTracker.trackPerception(pid, what, value, importance));
  } catch (_) {}
}
// Back-compat: short text “mind” bubble -> store as intention
export function mind(playerIndex, text, tone = 'default', ttlMs = 2500) {
  try {
    const pr = tone === 'bad' ? 0.2 : tone === 'warn' ? 0.5 : 0.8;
    fanOutId(playerIndex, pid => decisionTracker.trackIntention(pid, text, pr, { ttlMs }));
  } catch (_) {}
}
