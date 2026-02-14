// src/physics/integrate.js
// Ball integration (movement, drag, Z, walls, faults) — Magnus handled elsewhere.
import { walls } from "./walls.js";
import { floorBounce } from "./floor.js";
import { applyFloorBounceRules } from "../logic/core/floorRules.js";
import { setupServeLite, resetRally, serveFault } from "../logic/gameplay/serve.js";

function safeNum(v, d){ return Number.isFinite(v) ? v : d; }
function clamp(v, a, b){ return v < a ? a : (v > b ? b : v); }
function safeCfg(cfg){
  return {
    courtW:  safeNum(cfg?.courtW, 1000),
    courtH:  safeNum(cfg?.courtH, 2000),
    netY:    safeNum(cfg?.netY, (safeNum(cfg?.courtH, 2000) * 0.5)),
    damping: safeNum(cfg?.damping, 0.005),
    dragQuad: safeNum(cfg?.dragQuad, 0),
    trailLen: Math.max(0, Math.floor(safeNum(cfg?.trailLen, 48))),
    experimental: cfg?.experimental || {},
    ballZ: cfg?.ballZ || null
  };
}

export function integrateBall(state, cfgIn, events, dt){
  if (!state || !state.ball) return;
  const cfg = safeCfg(cfgIn || {});
  const B = state.ball;
  const scale = safeNum(dt, 1/60) * 60; // keep legacy per-tick feel
  const prevY = safeNum(B.y, cfg.netY);
  const prevX = safeNum(B.x, cfg.courtW*0.5);

  // Ensure arrays/objects that we mutate exist
  const ev = Array.isArray(events) ? events : (state.events = state.events || []);
  if (!state.trail) state.trail = [];
  if (!state.sideContactSinceNet) state.sideContactSinceNet = { top:false, bottom:false };

  // During serve toss hold, the ball is attached to the racket and must not be
  // integrated as a free body (prevents phantom floor bounces/fault cascades).
  if (state.phase === "serve" && state.serve?.holdBall){
    B.vx = 0; B.vy = 0; B.vz = 0;
    if (cfg.ballZ?.enabled) B.z = Math.max(0, safeNum(B.z, 0));
    state.trail.push({ x: safeNum(B.x, 0), y: safeNum(B.y, 0), z: safeNum(B.z, 0) });
    const maxTrail = Math.max(0, safeNum(cfg.trailLen, 48));
    if (state.trail.length > maxTrail) state.trail.splice(0, state.trail.length - maxTrail);
    return;
  }

  // Quadratic air drag (small) — reduces very fast shots more (sign‑safe)
  if (cfg.dragQuad){
    const q = cfg.dragQuad * scale;
    // v' = v - v*|v|*q (symmetrically damps towards 0)
    B.vx = safeNum(B.vx, 0) - safeNum(B.vx, 0) * Math.abs(safeNum(B.vx, 0)) * q;
    B.vy = safeNum(B.vy, 0) - safeNum(B.vy, 0) * Math.abs(safeNum(B.vy, 0)) * q;
  }

  // Integrate XY early so bounce/rules judge contact on the actual landed half this tick.
  B.x = safeNum(B.x, cfg.courtW * 0.5) + safeNum(B.vx, 0) * scale;
  B.y = safeNum(B.y, cfg.netY)         + safeNum(B.vy, 0) * scale;

  // Integrate pseudo-Z (height)
  let prevZ = 0, prevVz = 0, g = 0;
  if (cfg.ballZ && cfg.ballZ.enabled){
    g = safeNum(cfg.ballZ.g, -980); // cm/s^2
    prevZ  = safeNum(B.z, 0);
    prevVz = safeNum(B.vz, 0);
    const dtSec = safeNum(dt, 1/60);
    B.vz = prevVz + g * dtSec;
    B.z  = prevZ + prevVz * dtSec + 0.5 * g * dtSec * dtSec;

    if (B.z <= 0){
      B.z = 0;
      B.vz = Math.abs(safeNum(B.vz, 0));
      // Floor bounce + rules
      floorBounce(B, cfgIn || cfg, ev);
      applyFloorBounceRules(state, cfgIn || cfg, ev, B, { serveFault, resetRally });
      // Rules may restart the point (setupServeFrom); stop processing this stale tick.
      if (state.phase === "serve" && state.serve?.holdBall){
        return;
      }

      // Optional experimental double-bounce end
      if (cfg.experimental?.serveBounce && state.phase === 'rally') {
        const side = (safeNum(B.y, cfg.netY) < cfg.netY) ? 'top' : 'bottom';
        if (!state.groundBounces) state.groundBounces = { top:0, bottom:0 };
        state.groundBounces[side] = (state.groundBounces[side] || 0) + 1;
        if (state.groundBounces[side] >= 2) {
          resetRally(state, cfgIn || cfg);
          return; // restart only when flagged
        }
      }
    }
  } else {
    // pseudo-Z disabled
    B.z = 0; B.vz = 0;
  }

  // Net collision (simple Z‑aware model): if crossing netY and Z below local net height
  if (cfgIn?.ballZ?.enabled && cfgIn?.net){
    const netY = cfg.netY;
    const crossed = (prevY < netY && B.y >= netY) || (prevY > netY && B.y <= netY); // strict cross
    if (crossed){
      const cx = cfg.courtW * 0.5;
      // interpolate X at the exact crossing moment for accurate net height
      const tCross = clamp((netY - prevY) / Math.max(1e-6, (B.y - prevY)), 0, 1);
      const xAtNet = prevX + (B.x - prevX) * tCross;
      const xNorm = Math.abs(xAtNet - cx) / Math.max(1, cx); // 0 center..1 edges
      const hC = cfgIn.net.heightCenter ?? 88;
      const hS = cfgIn.net.heightSide   ?? 92;
      const netH = hC + (hS - hC) * (xNorm * xNorm);
      // compute Z at crossing within this frame
      const dtSec = safeNum(dt, 1/60) * tCross;
      const zCross = prevZ + prevVz * dtSec + 0.5 * g * dtSec * dtSec;
      if (zCross < netH){
        // Serve window = active serveJudge awaiting first legal bounce
        const inServeWindow = !!(state.serveJudge && !state.serveJudge.landed);
        // Serve-phase: touch → fault always (unless explicitly disabled)
        if (inServeWindow && (cfgIn?.net?.faultOnTouchServe !== false)){
          if (events) events.push({ type:'fault_serve', reason:'serve_net_touch' });
          serveFault(state, cfgIn || cfg, events, 'serve_net_touch');
          return; // rally restarted
        }
        // Rally: any physical contact with net → point ends (no "net-like" bounce)
        if (events){
          const pan = Math.max(-1, Math.min(1, (B.x / cfg.courtW) * 2 - 1));
          events.push({ type:'net_touch', pan, y:B.y });
          events.push({ type:'point', reason:'net_touch_rally' });
        }
        if (cfg.experimental?.failRestart){
          state.pendingReset = { type: 'point', reason: 'net_touch_rally' };
        } else {
          resetRally(state, cfgIn || cfg);
        }
        return; // stop processing this tick
      }
    }
  }

  // Walls & net
  walls(B, cfgIn || cfg, ev);

  // Fault: after net cross, if first contact on receiving half is wall → point ends
  if (state.awaitLandingTeam && state.firstContact == null) {
    const hadWall = ev && ev.some(e => e && (e.type === 'wall_back' || e.type === 'wall_side' || e.type === 'wall') && e.half === state.awaitLandingTeam);
    if (hadWall) {
      state.firstContact = 'wall';
      ev.push({ type:'fault_wall_before_bounce', team: state.awaitLandingTeam });
      if (cfg.experimental?.failRestart){
        state.pendingReset = { type: 'fault_wall_before_bounce', team: state.awaitLandingTeam };
      } else {
        setupServeLite(state, cfgIn || cfg); // restart rally
      }
      return; // stop further processing this tick
    }
  }

  // Track side glass contacts since last net cross (для корректного воллея)
  if (Array.isArray(ev)){
    for(const e of ev){
      if(e && e.type==='wall'){
        if(e.wallSide==='top'    && safeNum(B.y, cfg.netY) < cfg.netY) state.sideContactSinceNet.top    = true;
        if(e.wallSide==='bottom' && safeNum(B.y, cfg.netY) > cfg.netY) state.sideContactSinceNet.bottom = true;
      }
    }
  }

  // Cooldowns & damping
  if (B.hitCooldown) B.hitCooldown = Math.max(0, B.hitCooldown - 1 * scale);
  const dampMul = clamp(1 - safeNum(cfg.damping, 0.005) * scale, 0, 1);
  B.vx = safeNum(B.vx, 0) * dampMul;
  B.vy = safeNum(B.vy, 0) * dampMul;

  // Anti-stick near net: if the ball lingers close to net plane with tiny Vy, push it away
  try{
    const nearNet = Math.abs(B.y - cfg.netY) < (cfgIn?.ballR || 14) * 0.9;
    const lowVy   = Math.abs(B.vy) < 1.8;
    if (!state._netStickC) state._netStickC = 0;
    if (nearNet && lowVy){ state._netStickC++; } else { state._netStickC = 0; }
    if (state._netStickC >= 3){
      const dir = (B.y < cfg.netY) ? -1 : +1; // away from net toward the respective half
      B.vy = dir * 6.0;
      B.y  = cfg.netY + dir * Math.max((cfgIn?.ballR || 14) * 1.2, 8);
      B.vz = Math.max(60, Math.abs(B.vz||0));
      if (events) events.push({ type:'net_unstick', y:B.y });
      state._netStickC = 0;
    }
  }catch(_){ /* keep sim running */ }

  // Trail (cap length defensively)
  state.trail.push({ x: safeNum(B.x, 0), y: safeNum(B.y, 0), z: safeNum(B.z, 0) });
  const maxTrail = Math.max(0, safeNum(cfg.trailLen, 48));
  if (state.trail.length > maxTrail) state.trail.splice(0, state.trail.length - maxTrail);
}
