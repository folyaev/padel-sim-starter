// src/logic/strategy/callouts.js
// Generates lightweight tactical callouts (mine-up / both-up / lob-escape) for shot logic & positioning.
import { clamp } from "../../utils/math.js";

function netDistance(p, netY){
  if (!p) return Infinity;
  return Math.abs((p.y ?? netY) - netY);
}

function sideDistance(p, cfg){
  if (!p) return Infinity;
  const sidePad = (cfg.sideMargin || 40) + (cfg.playerR || 22);
  const courtW = cfg.courtW || 1000;
  const left = sidePad;
  const right = courtW - sidePad;
  const x = p.x ?? (courtW * 0.5);
  return Math.min(Math.abs(x - left), Math.abs(x - right));
}

export function setCallout(state, team, type, payload, now, durationFrames){
  if (!state.callout) state.callout = { top:null, bottom:null };
  const until = (now ?? 0) + (durationFrames ?? 90);
  const existing = state.callout[team];
  if (existing && existing.type === type){
    existing.until = Math.max(existing.until ?? until, until);
    if (payload) existing.payload = { ...(existing.payload||{}), ...payload };
    return;
  }
  state.callout[team] = { type, payload: payload || null, until };
}

function clearExpired(state, now){
  if (!state.callout) state.callout = { top:null, bottom:null };
  for (const team of ['top','bottom']){
    const co = state.callout[team];
    if (!co) continue;
    const deadline = co.until;
    if (deadline != null && now >= deadline){
      state.callout[team] = null;
    }
  }
}

export function updateTacticalCallouts(state, cfg, B){
  if (!state || !cfg) return;
  if (!state.callout) state.callout = { top:null, bottom:null };
  const now = state.t ?? 0;
  clearExpired(state, now);

  const courtH = Number.isFinite(cfg.courtH) ? cfg.courtH : 2000;
  const netY = Number.isFinite(cfg.netY) ? cfg.netY : (courtH * 0.5);
  const ballY = Number.isFinite(B?.y) ? B.y : netY;
  const ballVy = Number.isFinite(B?.vy) ? B.vy : 0;
  const ballSpeed = Math.hypot(B?.vx||0, B?.vy||0);
  const midX = Number.isFinite(cfg.courtW) ? cfg.courtW * 0.5 : 500;

  const players = state.players || [];
  const topIdx = state.teamTopIdxs || [0,1];
  const botIdx = state.teamBotIdxs || [2,3];

  function teamPlayers(team){
    const idxs = team === 'top' ? topIdx : botIdx;
    return idxs.map(i => players[i]).filter(Boolean);
  }

  const ballOnTop = ballY < netY;
  const ballTeam = ballOnTop ? 'top' : 'bottom';
  const defendingTeam = ballTeam;
  const attackingTeam = ballTeam === 'top' ? 'bottom' : 'top';

  // Defensive escape: ball deep near fence, opponents at net → advise lob escape
  {
    const defenders = teamPlayers(defendingTeam);
    const opponents = teamPlayers(attackingTeam);
    if (defenders.length && opponents.length){
      const sideDist = Math.min(...defenders.map(p => sideDistance(p, cfg)));
      const oppNetProx = opponents.map(p => netDistance(p, netY));
      const oppNetCount = oppNetProx.filter(d => d < 140).length;
      const defendersBehind = defenders.filter(p => netDistance(p, netY) > 220).length;
      if (sideDist < 140 && oppNetCount >= 2 && defendersBehind >= 1){
        setCallout(state, defendingTeam, 'lob_escape', null, now, 90);
      }
    }
  }

  // Glass hug: ball on our half heading fast towards back wall → call hunter to glass
  {
    const defenders = teamPlayers(defendingTeam);
    if (defenders.length){
      const vy = Number.isFinite(B?.vy) ? B.vy : 0;
      const towardBack = defendingTeam === 'top' ? (vy < 0) : (vy > 0);
      const distBack = defendingTeam === 'top' ? Math.abs((B?.y ?? netY) - ((cfg.sideMargin ?? 40) + (cfg.ballR ?? 14)))
                                              : Math.abs((B?.y ?? netY) - ((cfg.courtH ?? 2000) - (cfg.sideMargin ?? 40) - (cfg.ballR ?? 14)));
      const speed = Math.abs(vy);
      if (towardBack && speed > 2.0 && distBack < 520){
        const side = (B?.x ?? midX) < midX ? 'left' : 'right';
        setCallout(state, defendingTeam, 'glass_hug', { side }, now, 90);
      }
    }
  }

  // Offensive follow-up after lob or soft ball
  const lobTeam = state.lastHitterTeam;
  if (lobTeam){
    const oppTeam = lobTeam === 'top' ? 'bottom' : 'top';
    const lobbers = teamPlayers(lobTeam);
    const opponents = teamPlayers(oppTeam);
    const oppNetProx = opponents.map(p => netDistance(p, netY));
    const oppDeepCount = oppNetProx.filter(d => d > 230).length;
    const oppNetCount = oppNetProx.filter(d => d < 140).length;
    const ballOnOppHalf = lobTeam === 'top' ? (ballY > netY) : (ballY < netY);
    const easyHeight = Math.abs(ballVy) < 2.6 && Math.abs(ballY - (lobTeam === 'top' ? courtH - 180 : 180)) < 220;

    if (ballOnOppHalf && (state.afterLob ?? 0) > 0.45 && easyHeight && oppDeepCount >= 1){
      const leftOpen = opponents.every(p => p.x > midX + 40);
      const rightOpen = opponents.every(p => p.x < midX - 40);
      const aim = leftOpen ? 'line_left' : rightOpen ? 'line_right' : 'auto';
      setCallout(state, lobTeam, 'mine_up', { aim }, now, 90);
    } else if (ballOnOppHalf && oppDeepCount >= 2){
      setCallout(state, lobTeam, 'both_up', { target:'center' }, now, 120);
    } else if (oppNetCount >= 2 && ballSpeed < 9){
      setCallout(state, lobTeam, 'both_down', { target:'middle' }, now, 120);
    }
  }
}

export function clearCallout(state, team){
  if (!state?.callout) return;
  if (team) state.callout[team] = null;
  else {
    state.callout.top = null;
    state.callout.bottom = null;
  }
}
