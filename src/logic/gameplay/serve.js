// src/logic/serve.js
import { serviceBoxRect } from "../core/geom.js";

const _num = (v, d) => (Number.isFinite(v) ? v : d);

// Lightweight default serve setup used for new points
export function setupServeLite(state, cfg){
  const team = Math.random()<0.5 ? 'top' : 'bottom';
  const side = Math.random()<0.5 ? 'R'   : 'L';
  setupServeFrom(state, cfg, team, side, false);
}

// Precise serve setup (supports second serve)
export function setupServeFrom(state, cfg, team, side, second=false){
  // Safe court/config values
  const courtW = _num(cfg?.courtW, 1000);
  const courtH = _num(cfg?.courtH, 2000);
  const netY   = _num(cfg?.netY, courtH * 0.5);
  const serviceDY = _num(cfg?.serviceDY, 800);
  const ballR  = _num(cfg?.ballR, 6);
  const playerR = _num(cfg?.playerR, 16);

  const isTop = team==='top';
  state.rallyHitCount = 0;
  if (!state.callout) state.callout = { top:null, bottom:null };
  else {
    state.callout.top = null;
    state.callout.bottom = null;
  }
  state._serveRecvPrimeKey = null;
  const topServeY = Math.max(ballR+playerR, netY - serviceDY - 40);
  const botServeY = Math.min(courtH-ballR-playerR, netY + serviceDY + 40);
  const mateOffsetFirst = 140, mateOffsetSecond = 210, mateXBias = 0.06;
  const netNearTopY = netY - (second ? mateOffsetSecond : mateOffsetFirst);
  const netNearBotY = netY + (second ? mateOffsetSecond : mateOffsetFirst);
  const recvTopY = netY - serviceDY - 20;
  const recvBotY = netY + serviceDY + 20;
  const xDeuce = courtW*0.72, xAd = courtW*0.28;
  const mateCenterR = courtW*(0.50 - mateXBias);
  const mateCenterL = courtW*(0.50 + mateXBias);
  const mateShift = (side==='R' ? -1 : +1) * (second ? 40 : 90);
  const midL = courtW*0.38, midR = courtW*0.62;

  const ix = {
    server:  isTop ? (side==='R'?1:0) : (side==='R'?3:2),
    mate:    isTop ? (side==='R'?0:1) : (side==='R'?2:3),
    recv:    isTop ? (side==='R'?2:3) : (side==='R'?0:1),
    recvMate:isTop ? (side==='R'?3:2) : (side==='R'?1:0),
  };

  if (!state.glassChaseTarget) state.glassChaseTarget = { top:null, bottom:null };
  state.glassChaseTarget.top = null;
  state.glassChaseTarget.bottom = null;

  state.lastServeReplay = { team, side };

  const P = state.players || [];
  state.frozenIdx = new Set([ix.mate]);
  const clampX = (x)=> Math.max(ballR+playerR, Math.min(courtW-ballR-playerR, x));
  const clampY = (y)=> Math.max(ballR+playerR, Math.min(courtH-ballR-playerR, y));
  const setP=(p,x,y)=>{ if(!p) return; p.x=clampX(x); p.y=clampY(y); p.vx=0; p.vy=0; p.tx=p.x; p.ty=p.y; };
  if(isTop){
    setP(P[ix.server],  side==='R'? xDeuce : xAd,     topServeY);
    { const jx=(Math.random()-0.5)*18; const mx=(side==='R'?mateCenterR:mateCenterL)+mateShift+jx; setP(P[ix.mate], mx, netNearTopY); }
    setP(P[ix.recv],     side==='R'? xAd   : xDeuce,  recvBotY);
    setP(P[ix.recvMate], side==='R'? midR  : midL,    recvBotY);
  }else{
    setP(P[ix.server],  side==='R'? xDeuce : xAd,     botServeY);
    { const jx=(Math.random()-0.5)*18; const mx=(side==='R'?mateCenterR:mateCenterL)+mateShift+jx; setP(P[ix.mate], mx, netNearBotY); }
    setP(P[ix.recv],     side==='R'? xAd   : xDeuce,  recvTopY);
    setP(P[ix.recvMate], side==='R'? midR  : midL,    recvTopY);
  }

  const S = P[ix.server];
  if (S){
    const a = S.racketA || Math.atan2(S.faceY || (isTop?1:-1), 0);
    const dirX = Math.cos(a), dirY = Math.sin(a);
    const headOff = playerR * (cfg?.racket?.offset ?? 1.0);
    const headR   = playerR * (cfg?.racket?.headRRatio ?? 0.7);
    const placeR  = headOff + headR + ballR * 0.15;
    const bx = S.x + dirX * placeR, by = S.y + dirY * placeR;
    state.ball.x = clampX(bx); state.ball.y = clampY(by);
  }
  state.ball.vx = 0; state.ball.vy = 0; state.ball.z = 0; state.ball.vz = 0;
  state.ball.spin = 0; state.ball.topSpin = 0; state.ball.hitCooldown = 0;

  state.touchCounts = { top:0, bottom:0 };
  state.lockTeam = team; state.touchCounts[team] = 1; state.lastHitterTeam = team;
  state.servePlan = { team, side, mode: 'T', second };
  state.prevIsTopBall = null;
  state.groundBounces = { top:0, bottom:0 };
  if (cfg?.experimental?.failRestart){
    state.failModeHits = { top:0, bottom:0 };
  } else if (state.failModeHits){
    state.failModeHits.top = 0; state.failModeHits.bottom = 0;
  }
  state.floorLatched = false;
  state.phase = 'serve';
  state.awaitLandingTeam = null; // will be set to recvTeam below for serve-phase rules
  state.firstContact = null;
  state.serve = {
    team, side,
    serverIdx: ix.server, receiverIdx: ix.recv,
    receiverMateIdx: ix.recvMate,
    recvMateBase: { x: P[ix.recvMate]?.x ?? 0, y: P[ix.recvMate]?.y ?? 0 },
    t: 0.35, t0: 0.35, second,
    freezeIdx: ix.server, freezeT: 0.35,
    holdBall: true
  };
  state.zGateGrace = 42;

  // Serve judge: define receiving half and service box (used by floorRules/receive rules)
  const recvTeam = isTop ? 'bottom' : 'top';
  // Opposite box: server hits cross-court (R→L, L→R)
  const recvBoxSide = (side === 'R') ? 'L' : 'R';
  const box = serviceBoxRect(recvTeam, recvBoxSide, { courtW, courtH, netY, serviceDY });
  state.serveJudge = {
    recv: recvTeam,
    box,
    landed: false,
    attempt: second ? 2 : 1,
    serverTeam: team,
    serverSide: side
  };
  // Explicitly indicate which team we expect the first landing on
  state.awaitLandingTeam = recvTeam;
  // --- serve-phase priming: reset guards/anchors for a clean start ---
  state.splitStepTop = 0;
  state.splitStepBottom = 0;
  state.halfFirstHold = state.halfFirstHold || {};
  state.halfFirstHold.top = 0;
  state.halfFirstHold.bottom = 0;
  state.coverAnchorForce = state.coverAnchorForce || { top:0, bottom:0 };
  state.coverAnchorForce.top = 0; state.coverAnchorForce.bottom = 0;
  state.backAnchorHold = state.backAnchorHold || { top:0, bottom:0 };
  state.backAnchorHold.top = 0; state.backAnchorHold.bottom = 0;
  state.receiveBoostUntil = 0; // будет выставлен при касании пола/guards
  // Mark restart for rally logger/HUD
  state.justRestarted = true;

  // Log serve start for HUD/analysis
  if (!state.events) state.events = [];
  state.events.push({
    type: 'serve_started',
    team,
    side,
    attempt: second ? 2 : 1,
    recv: recvTeam,
    box
  });
}

export function serveFault(state, cfg, events, reason){
  const sj = state.serveJudge || {};
  const attempt = sj.attempt || 1;
  const team = sj.serverTeam || (state.serve?.team);
  const side = sj.serverSide || (state.serve?.side);
  if(events) events.push({ type:'fault_serve', reason, attempt, team, side });
  state.serveJudge = null;
  if(attempt <= 1 && team && side){
    setupServeFrom(state, cfg, team, side, true);
  }else{
    resetRally(state, cfg);
  }
}

export function resetRally(state, cfg){
  setupServeLite(state, cfg);
}
