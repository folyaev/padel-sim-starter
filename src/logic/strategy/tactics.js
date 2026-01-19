// src/logic/strategy/tactics.js

// Detailed components of possession for HUD/telemetry
export function possessionBreakdown(state, cfg, B){
  const P = state.players || [];
  const courtH = Number.isFinite(cfg?.courtH) ? cfg.courtH : 2000;
  const netY   = Number.isFinite(cfg?.netY)   ? cfg.netY   : (courtH * 0.5);

  const topIdx = state.teamTopIdxs || [0,1];
  const botIdx = state.teamBotIdxs || [2,3];
  const top = topIdx.map(i=>P[i]).filter(Boolean);
  const bot = botIdx.map(i=>P[i]).filter(Boolean);

  const isTopBall = Number.isFinite(B?.y) ? (B.y < netY) : false;
  const teamOur = isTopBall ? 'top' : 'bottom';
  const ours = (teamOur === 'top') ? top : bot;
  const opps = (teamOur === 'top') ? bot : top;

  const clamp01 = (v)=> (v<0?0:(v>1?1:v));
  const netDist = (p)=> Math.max(0, Math.abs((p?.y ?? netY) - netY));

  const ourNetPresence = ours.length ? (1 - clamp01((ours.reduce((s,p)=>s+netDist(p),0) / (ours.length*400)))) : 0;
  const oppNetPresence = opps.length ? (1 - clamp01((opps.reduce((s,p)=>s+netDist(p),0) / (opps.length*400)))) : 0;

  const vSpd = Math.hypot(B?.vx||0, B?.vy||0);
  const lowBall = isTopBall ? ( (B?.vy<0) ? 0.7 : 0.3 )
                            : ( (B?.vy>0) ? 0.7 : 0.3 );
  const ballQuality = clamp01(0.6*lowBall + 0.4*(1 - clamp01(vSpd/12)));

  const afterLobEdge = clamp01(Math.max(0, Math.min(1, state.afterLob || 0)));

  const W = cfg?.possession?.weights || {};
  const wOur = Number.isFinite(W.ourNetPresence) ? W.ourNetPresence : 0.9;
  const wOpp = Number.isFinite(W.oppNetPresence) ? W.oppNetPresence : 1.0;
  const wBall= Number.isFinite(W.ballQuality)    ? W.ballQuality    : 0.5;
  const wLob = Number.isFinite(W.afterLob)       ? W.afterLob       : 0.8;

  const score = Math.max(-1, Math.min(1, (+wOur*ourNetPresence) + (+wBall*ballQuality) + (+wLob*afterLobEdge) - (wOpp*oppNetPresence)));
  return { isTopBall, ourNetPresence, oppNetPresence, ballQuality, afterLobEdge, score };
}

// --- Possession-driven tactic helpers -------------------------------------
export function computePossession(state, cfg, B){
  const br = possessionBreakdown(state, cfg, B);
  return br.score;
}

export function applyTacticTarget(state, cfg, target, dt){
  const toVal = (target==='attack') ? 1 : (target==='defend' ? 0 : 0.5);
  const stepFrames = (Number.isFinite(dt) ? dt : 1/60) * 60; // оставляем «покадровую» инерцию

  ['top','bottom'].forEach(team => {
    const cur = (state.tacticAlpha?.[team] ?? 0);
    let next = cur;
    if (target === 'attack') {
      next = cur + Math.sign(toVal - cur) * (cfg.tacticInertia?.attackRise||0.12) * stepFrames;
    } else if (target === 'defend') {
      next = cur + Math.sign(toVal - cur) * (cfg.tacticInertia?.defendRise||0.10) * stepFrames;
    } else { // neutral → тянем к 0.5 «падением»
      const mid = 0.5;
      const fall = (cur > mid) ? (cfg.tacticInertia?.attackFall||0.06)
                               : (cfg.tacticInertia?.defendFall||0.08);
      next = cur + Math.sign(mid - cur) * fall * stepFrames;
    }
    next = Math.max(0, Math.min(1, next));
    if (!state.tacticAlpha) state.tacticAlpha = { top:0, bottom:0 };
    if (Math.abs(next - cur) > 1e-4) state.tacticAlpha[team] = next;
    if (!state.tactic) state.tactic = { top:'defend', bottom:'defend' };
    state.tactic[team] = target;
  });
}

// --- Additional tactical utilities (moved from monolith) ---
export function tacticTargetScalar(team, state, cfg, B){
  const netY = Number.isFinite(cfg?.netY) ? cfg.netY : (Number.isFinite(cfg?.courtH) ? cfg.courtH*0.5 : 1000);
  const vy = Number.isFinite(B?.vy) ? B.vy : 0;
  const y  = Number.isFinite(B?.y)  ? B.y  : netY;
  // Map: defend=0, neutral=0.5, attack=1
  const teamHasBall = state.lastHitterTeam === team;
  const nearNetBand = Math.abs(y - netY) < 260;
  const slow = Math.abs(vy) < 2.8;
  // по умолчанию: владеем инициативой → attack, иначе defend
  let t = teamHasBall ? 1.0 : 0.0;
  // когда мяч «залип» у сетки и скорость маленькая — нейтраль
  if (nearNetBand && slow) t = 0.5;
  return t;
}

export function stepTacticAlpha(alpha, target, dt, cfg){
  // piecewise скорости в зависимости от стороны от нейтрали (0.5)
  const ti = cfg.tacticInertia || { attackRise:0.12, attackFall:0.06, defendRise:0.10, defendFall:0.08 };
  const up = target > alpha;
  let rate;
  if (alpha < 0.5) rate = up ? (ti.defendRise||0.10) : (ti.defendFall||0.08);
  else             rate = up ? (ti.attackRise||0.12) : (ti.attackFall||0.06);
  const maxStep = rate * dt; // альфа-единиц в секунду
  const delta = Math.max(-maxStep, Math.min(maxStep, target - alpha));
  return Math.max(0, Math.min(1, alpha + delta));
}

export function tacticBlendOffsetFor(team, state, cfg){
  const ta = (state.tacticAlpha && typeof state.tacticAlpha[team] === 'number') ? state.tacticAlpha[team] : 0;
  const offA = cfg.attackNetOffset || 50;
  const offN = cfg.neutralNetOffset || 310;
  const offD = cfg.defendNetOffset || 210;
  // две линейки: [0..0.5] D→N, [0.5..1] N→A
  if (ta <= 0.5){
    const k = ta / 0.5; // 0..1
    return offD + (offN - offD) * k;
  } else {
    const k = (ta - 0.5) / 0.5; // 0..1
    return offN + (offA - offN) * k;
  }
}

export function updateTacticsAlpha(state, cfg, dt, B){
  if (!state.tacticAlpha) state.tacticAlpha = { top:0, bottom:0 };
  const safeDt = Number.isFinite(dt) ? dt : 1/60;
  const tTop = tacticTargetScalar('top', state, cfg, B);
  const tBot = tacticTargetScalar('bottom', state, cfg, B);
  state.tacticAlpha.top    = stepTacticAlpha(state.tacticAlpha.top,    tTop, safeDt, cfg);
  state.tacticAlpha.bottom = stepTacticAlpha(state.tacticAlpha.bottom, tBot, safeDt, cfg);
}

// --- Orchestrator: possession → tactic target, with smoothing and after-lob edge
export function updateTactics(state, cfg, B, dt, events){
  const br = possessionBreakdown(state, cfg, B);
  const possession = br.score;
  state.__possession = possession; // raw
  // Smoothed possession for HUD (EMA)
  state.__possSmooth = (state.__possSmooth==null)
    ? possession
    : (state.__possSmooth*0.85 + possession*0.15);
  // Expose components for HUD
  state.__possDetail = {
    ourNet: br.ourNetPresence,
    oppNet: br.oppNetPresence,
    ballQ:  br.ballQuality,
    lobEdge: br.afterLobEdge,
    smooth: state.__possSmooth
  };

  // Decay the after-lob possession edge over ~1.0s
  if (state.afterLob == null) state.afterLob = 0; else state.afterLob = Math.max(0, state.afterLob - (Number.isFinite(dt)?dt:1/60) * 1.0);

  // Decide tactic target by threshold tau
  const tauRaw = cfg?.possession?.tau;
  const tau = (Number.isFinite(tauRaw) ? tauRaw : 0.22);
  let tacticTarget = 'neutral';
  if (possession > +tau) tacticTarget = 'attack';
  else if (possession < -tau) tacticTarget = 'defend';

  // Apply gradual tactic change with inertia, per team
  applyTacticTarget(state, cfg, tacticTarget, dt);

  // If a lob was struck this frame, grant a brief possession edge
  if (Array.isArray(events) && events.some(e => e && e.type==='hit' && (e.shot==='lob' || e.label==='lob'))) {
    state.afterLob = 1.0;
  }
}

// Мишень «чикиты»: мягкий дроп у ног ближайшего соперника (state-aware)
export function chiquitaAimAtFeet(state, cfg, team){
  if (!state || !cfg || !team) return null;
  const B = state.ball; const P = state.players || [];
  if (!B || !Array.isArray(P) || P.length < 2) return null;

  // Safe cfg fallbacks
  const courtW = Number.isFinite(cfg.courtW) ? cfg.courtW : 1000;
  const courtH = Number.isFinite(cfg.courtH) ? cfg.courtH : 2000;
  const netY   = Number.isFinite(cfg.netY)   ? cfg.netY   : (courtH * 0.5);
  const sideMargin = Number.isFinite(cfg.sideMargin) ? cfg.sideMargin : 0;
  const ballR = Number.isFinite(cfg.ballR) ? cfg.ballR : 14;

  const oppTeam = team === 'top' ? 'bottom' : 'top';
  const topIdx = state.teamTopIdxs || [0,1];
  const botIdx = state.teamBotIdxs || [2,3];
  const idxs = oppTeam === 'top' ? topIdx : botIdx;

  let best = null, bestD = 1e12;
  for (const i of idxs){
    const p = P[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const dx = (p.x - (B.x||0));
    const dy = (p.y - (B.y||0));
    const d2 = dx*dx + dy*dy;
    if (d2 < bestD){ bestD = d2; best = p; }
  }
  if(!best) return null;

  // Чуть внутрь по X, чтобы приземлялось к ногам, а не в корпус
  const dx = (best.x - (B.x||best.x));
  const signX = Math.sign(dx) || 1;
  const xRaw = best.x - signX * 24;

  // ~40 см за лентой на их половине — но с фолбэком по netY
  const aimY = (oppTeam==='top') ? (netY - 40) : (netY + 40);

  const xMin = sideMargin + ballR;
  const xMax = courtW - xMin;
  const x = Math.max(xMin, Math.min(xMax, xRaw));
  return { x, y: aimY };
}