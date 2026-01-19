// src/ai/perception/urgency.js
// Urgency perceptions extracted from the monolith
import { clamp } from "../../utils/math.js";
import { predictAfterBackBounce, approachPocketFor as glassPocketFor } from "../prediction/glass.js";

// When the ball is heading to a team's back wall soon, open an urgency window
export function applyBackWallUrgency(state, cfg, B){
  if (!state || !cfg || !B) return;
  if (!Number.isFinite(B.y) || !Number.isFinite(B.vy)) return;
  try{
    const isTopBall = B.y < cfg.netY;
    const team = isTopBall ? 'top' : 'bottom';
    const towardBack = isTopBall ? (B.vy < 0) : (B.vy > 0);
    if (!towardBack){
      if (state.glassChaseTarget && state.glassChaseTarget[team]?.source === 'back'){
        state.glassChaseTarget[team] = null;
      }
      return;
    }
    const courtH = cfg.courtH ?? 2000;
    const ballR = cfg.ballR ?? 14;
    const yWall = isTopBall ? ballR : (courtH - ballR);
    const distY = Math.max(1, Math.abs(B.y - yWall));
    const spY = Math.max(0.001, Math.abs(B.vy));
    const tToBack = distY / spY / 60; // seconds (velocities are per-60Hz tick)
    const backNearDist = cfg.backNearDist ?? 180;
    const nearBack = isTopBall
      ? (B.y <= (backNearDist + ballR))
      : (B.y >= courtH - (backNearDist + ballR));
    if (tToBack < 0.9 || nearBack){
      if (!state.forceChaseCurrent) state.forceChaseCurrent = { top:0, bottom:0 };
      state.forceChaseCurrent[team] = Math.max(state.forceChaseCurrent[team]||0, 1.05);
      const sideBase = (cfg.sideMargin || 40) + (cfg.playerR || 22);
      const courtW = cfg.courtW ?? 1000;
      const basePad = (cfg.receive?.serveSidePad ?? 60);
      const baseX = (B.x < (courtW * 0.5)) ? (sideBase + basePad) : (courtW - (sideBase + basePad));
      const candidate = predictAfterBackBounce(B, cfg);
      const pocket = glassPocketFor({ team }, { x: candidate?.x ?? baseX, y: candidate?.y ?? (isTopBall ? ballR : (courtH - ballR)) }, cfg);
      let targetX = clamp(pocket?.x ?? baseX, sideBase, courtW - sideBase);
      targetX = 0.85 * targetX + 0.15 * baseX;
      const targetY = isTopBall ? (ballR + 26) : (courtH - (ballR + 26));
      const simHz = state.simHz || 60;
      const expire = (state.t || 0) + Math.round(simHz * Math.min(1.4, Math.max(0.9, (tToBack * 1.3))));
      if (!state.glassChaseTarget) state.glassChaseTarget = { top:null, bottom:null };
      state.glassChaseTarget[team] = { x: targetX, y: targetY, until: expire, source: 'back' };
    }
  }catch(_){/* noop */}
}

// Quickly lock a HUNTER on the ball's current half
export function applyAutoHunterLock(state, cfg, B){
  if (!state || !cfg || !B || !Array.isArray(state.players)) return;
  if (!Number.isFinite(B.x) || !Number.isFinite(B.y)) return;
  try{
    const isTop = B.y < cfg.netY;
    const team = isTop ? 'top' : 'bottom';
    const idxs = isTop ? [0,1] : [2,3];
    const iL = idxs[0], iR = idxs[1];
    const PL = state.players[iL], PR = state.players[iR]; if (!PL || !PR) return;
    const dL = Math.hypot((PL?.x ?? 0) - B.x, (PL?.y ?? 0) - B.y);
    const dR = Math.hypot((PR?.x ?? 0) - B.x, (PR?.y ?? 0) - B.y);
    const hunterSide = (dL <= dR) ? 'L' : 'R';
    if (!state.hunterLock)  state.hunterLock  = { top:null, bottom:null };
    if (!state.hunterLockT) state.hunterLockT = { top:0,    bottom:0    };
    state.hunterLock[team]  = hunterSide;
    state.hunterLockT[team] = Math.max(state.hunterLockT[team]||0, 1.2);
    if (!state.forceChaseCurrent) state.forceChaseCurrent = { top:0, bottom:0 };
    state.forceChaseCurrent[team] = Math.max(state.forceChaseCurrent[team]||0, 1.0);
  }catch(_){/* noop */}
}
