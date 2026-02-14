// src/logic/shot/tryHit.js
// Performs contact logic and applies the chosen shot to the ball.
import { clamp, dist, lerp } from "../../utils/math.js";
import { isBajadaOpportunity } from "../../ai/prediction/glass.js";
import { decision } from "../../utils/logger.js";
import { decision as trackDecision, intention, perception } from "../../render/hud/emitters.js";
import { getFailModeContext } from "../gameplay/failContext.js";
import { chiquitaAimAtFeet } from "../strategy/tactics.js";
import { setCallout } from "../strategy/callouts.js";
// --- local helpers ---------------------------------------------------------
function _isGoingDeeperForTeam(B, team){
  if (!B || !team) return false;
  return team === 'top' ? (B.vy||0) < 0 : (B.vy||0) > 0;
}
function _timeToBackWallSec(B, cfg, team){
  if (!B || !cfg || !team) return Infinity;
  const vy = B.vy||0; if (vy === 0) return Infinity;
  const pad = (cfg.sideMargin ?? 40) + (cfg.ballR ?? 14);
  const backY = team === 'top' ? pad : (cfg.courtH - pad);
  const dy = backY - (B.y||0);
  const along = (dy * (vy>0?1:-1)) < 0 ? -1 : +1; // if opposite direction → ignore
  if (along < 0) return Infinity;
  const sp = Math.abs(vy);
  return Math.abs(dy) / Math.max(1, sp); // seconds (sim units consistent with vy)
}

// Pressure heuristic: we're deep on our half and at least one opponent is near the net,
// or time-to-back-wall is short. Encourages safe/defensive replies (e.g., contrapared).
function _isUnderPressure(state, cfg, pl){
  try{
    if (!state || !cfg || !pl) return false;
    const netY = cfg.netY || (cfg.courtH ? cfg.courtH*0.5 : 0);
    const nearNetThresh = (cfg.netZone || 260) * 0.60;
    const myTeam = pl.team;
    const oppTeam = (myTeam === 'top') ? 'bottom' : 'top';
    const opp = (state.players||[]).filter(p => p && p.team === oppTeam);
    const oppNetPresence = opp.filter(p => Math.abs((p.y||0) - netY) < nearNetThresh).length;
    const deepOwn = (myTeam==='top') ? (pl.y < netY - 420) : (pl.y > netY + 420);
    const tBack = _timeToBackWallSec(state.ball, cfg, myTeam);
    const shortToBack = (tBack*1000) < 750;
    return (deepOwn && (oppNetPresence >= 1)) || shortToBack;
  }catch(_){ return false; }
}

// --- evaluation helpers ----------------------------------------------------
const SHOT_TYPES = [
  'smash','kickSmash','bandeja','vibora','lob','drop','chiquita','contrapared','cross','line'
];

function clamp01(v){
  return clamp(v, 0, 1);
}

function safeNumber(v, fallback=0){
  return Number.isFinite(v) ? v : fallback;
}

function noteFailDiag(state, team, kind, reason, extra = {}){
  if (!state || !team) return;
  if (!state.failDiag){
    state.failDiag = { blocks: {}, skips: {}, lastFailure: null, lastSuccess: null };
  }
  const fd = state.failDiag;
  if (kind === 'block'){
    fd.blocks[reason] = (fd.blocks[reason] || 0) + 1;
  } else if (kind === 'skip'){
    fd.skips[reason] = (fd.skips[reason] || 0) + 1;
  }
  fd.lastFailure = {
    kind,
    reason,
    team,
    t: state.t ?? 0,
    ...extra
  };
}

function getShotProfile(cfg, shot){
  const shots = cfg?.shots || {};
  switch(shot){
    case 'lob':
      return shots.lob || null;
    case 'drop':
    case 'chiquita':
      return shots.chiquita || null;
    case 'contrapared':
      return shots.contrapared || null;
    case 'kickSmash':
      return shots.kickSmash || null;
    case 'smash':
      return shots.smash || null;
    case 'bandeja':
      return shots.bandeja || null;
    case 'vibora':
      return shots.vibora || null;
    default:
      return shots.volley || null;
  }
}

function calcPlayerSpeedEstimate(pl, cfg){
  if (!pl || !cfg) return 0;
  const base = safeNumber(cfg.maxSpeed, 6);
  const speedMul = safeNumber(pl.speedMul, 1);
  const fatigue = clamp01(pl.fatigue ?? 0);
  const fatiguePenalty = 1 - 0.35 * fatigue;
  const stamina = clamp01((pl.stamina ?? 100) / safeNumber(pl.staminaMax ?? cfg?.stamina?.max ?? 100, 100));
  const staminaBonus = 0.1 * (stamina - 0.5); // ±5%
  return Math.max(0.1, base * speedMul * fatiguePenalty * (1 + staminaBonus));
}

function projectPosition(p, dt){
  if (!p) return { x: 0, y: 0 };
  const vx = safeNumber(p.vx, 0);
  const vy = safeNumber(p.vy, 0);
  return {
    x: safeNumber(p.x, 0) + vx * dt,
    y: safeNumber(p.y, 0) + vy * dt,
  };
}

function estimateBallFlightTime(B, cfg, aimX, aimY, spMul){
  const dx = safeNumber(aimX, 0) - safeNumber(B?.x, 0);
  const dy = safeNumber(aimY, 0) - safeNumber(B?.y, 0);
  const distance = Math.hypot(dx, dy);
  const baseSpeed = safeNumber(cfg?.baseBallSpeed, 6.2);
  const hitBoost = safeNumber(cfg?.hitBoost, 7.2);
  const ballSpeedMul = safeNumber(cfg?.ballSpeedMul, 1);
  const nominalSpeed = (baseSpeed + hitBoost * 0.95) * ballSpeedMul * safeNumber(spMul, 1);
  return distance / Math.max(1e-3, nominalSpeed);
}

function computeCoverageScore(ctx, aimX, aimY, spMul){
  const { opponents, cfg, B } = ctx;
  if (!Array.isArray(opponents) || opponents.length === 0){
    return 0.35; // free court
  }
  const flightTime = estimateBallFlightTime(B, cfg, aimX, aimY, spMul);
  let bestLead = -Infinity;
  for (const opp of opponents){
    if (!opp) continue;
    const effectiveSpeed = calcPlayerSpeedEstimate(opp, cfg);
    const proj = projectPosition(opp, flightTime);
    const distToTarget = dist(proj.x, proj.y, aimX, aimY);
    const eta = distToTarget / Math.max(0.1, effectiveSpeed);
    const lead = eta - flightTime; // >0 → мы раньше
    if (lead > bestLead){
      bestLead = lead;
    }
  }
  return clamp(bestLead, -1.5, 1.5);
}

function scoreRiskPreference(ctx, shot){
  const { fatigue, failCtx, pressure } = ctx;
  const safeWindow = !!failCtx?.safeWindow;
  const allowHighRisk = !failCtx || !!failCtx.allowHighRisk;
  let score = 0;
  const fatiguePenalty = fatigue > 0 ? fatigue * 0.6 : 0;
  const highRiskShots = ['smash','kickSmash','line'];
  const lowRiskShots = ['lob','contrapared','cross'];
  if (highRiskShots.includes(shot)){
    score -= fatiguePenalty;
    if (safeWindow) score -= 0.7;
    if (!allowHighRisk) score -= 0.5;
  }
  if (lowRiskShots.includes(shot)){
    score += 0.25 * (safeWindow ? 1 : 0);
    score += pressure ? 0.15 : 0;
  }
  if (shot === 'drop' || shot === 'chiquita'){
    score -= fatiguePenalty * 0.5;
    if (pressure) score -= 0.25;
  }
  return score;
}

function gaussianRandom(){
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
}

function sampleGaussian(mean, sigma, min, max){
  const m = safeNumber(mean, 0);
  const s = Math.max(1e-3, safeNumber(sigma, 1));
  let val = m + s * gaussianRandom();
  if (Number.isFinite(min)) val = Math.max(min, val);
  if (Number.isFinite(max)) val = Math.min(max, val);
  return val;
}

function getPlayerSkillProfile(pl, cfg){
  const base = cfg?.skill || {};
  const teamSkill = (cfg?.teamSkill && pl?.team) ? (cfg.teamSkill[pl.team] || {}) : {};
  const profiles = cfg?.playerProfiles || {};
  const styleKey = pl?.playstyle || pl?.style || pl?.role;
  const styleProfile = styleKey ? (profiles[styleKey] || {}) : {};
  return {
    aimStdDeg: safeNumber(styleProfile.aimStdDeg, safeNumber(teamSkill.aimStdDeg, safeNumber(base.aimStdDeg, 2.0))),
    speedJitter: safeNumber(styleProfile.speedJitter, safeNumber(teamSkill.speedJitter, safeNumber(base.speedJitter, 0.05))),
    spinJitter: safeNumber(styleProfile.spinJitter, safeNumber(teamSkill.spinJitter, safeNumber(base.spinJitter, 0.10))),
  };
}

function projectBallPosition(ctx, aimX, aimY, t, totalTime){
  const B = ctx.B;
  const dirX = aimX - safeNumber(B?.x, 0);
  const dirY = aimY - safeNumber(B?.y, 0);
  const travel = Math.hypot(dirX, dirY) || 1;
  const nx = dirX / travel;
  const ny = dirY / travel;
  const dist = (travel * (t / Math.max(1e-3, totalTime)));
  return {
    x: safeNumber(B?.x, 0) + nx * dist,
    y: safeNumber(B?.y, 0) + ny * dist,
  };
}

function deriveShotZone(pl, cfg){
  if (!pl || !cfg) return null;
  const courtH = safeNumber(cfg.courtH, 2000);
  const courtW = safeNumber(cfg.courtW, 1000);
  const netY = safeNumber(cfg.netY, courtH * 0.5);
  const sideMargin = safeNumber(cfg.sideMargin, 40);
  const playerR = safeNumber(cfg.playerR, 22);
  const pad = sideMargin + playerR;
  const team = pl.team || 'top';
  const y = safeNumber(pl.y, team === 'top' ? pad : courtH - pad);
  const x = safeNumber(pl.x, courtW * 0.5);
  const distBackRaw = team === 'top' ? (y - pad) : ((courtH - pad) - y);
  const distBack = Math.max(0, distBackRaw);
  const distNet = Math.abs(y - netY);
  const sideLeft = pad;
  const sideRight = courtW - pad;
  const distSide = Math.min(Math.abs(x - sideLeft), Math.abs(sideRight - x));

  const zones = cfg.shotZones || {};
  const contrMax = Math.max(40, safeNumber(zones.contraparedMax, 180));
  const bajadaMax = Math.max(contrMax + 40, safeNumber(zones.bajadaMax, 360));
  const bandejaMax = Math.max(bajadaMax + 40, safeNumber(zones.bandejaMax, 520));
  const sideWidth = Math.max(60, safeNumber(zones.sideWidth, 150));

  const zone = {
    distBack,
    distNet,
    distSide,
    isContrapared: distBack <= contrMax,
    isBajada: false,
    isBandeja: false,
    isFlatSmash: false,
    isSide: distSide <= sideWidth,
    side: x < courtW * 0.5 ? 'left' : 'right'
  };

  if (!zone.isContrapared && distBack <= bajadaMax){
    zone.isBajada = true;
  } else if (!zone.isContrapared && distBack <= bandejaMax){
    zone.isBandeja = true;
  } else if (!zone.isContrapared){
    zone.isFlatSmash = true;
  }

  zone.label = zone.isContrapared
    ? 'contrapared'
    : zone.isBajada
      ? 'bajada'
      : zone.isBandeja
        ? 'bandeja'
        : 'flatSmash';

  return zone;
}

function evaluateIntercept(ctx, aimX, aimY, totalTime){
  const samples = 6;
  let margin = Infinity;
  let interceptor = null;
  const opponents = ctx.opponents || [];
  for (let i=1;i<=samples;i++){
    const t = (totalTime * i) / samples;
    const pos = projectBallPosition(ctx, aimX, aimY, t, totalTime);
    for (const opp of opponents){
      if (!opp) continue;
      const effSpeed = Math.max(0.1, calcPlayerSpeedEstimate(opp, ctx.cfg));
      const projected = projectPosition(opp, t);
      const d = dist(projected.x, projected.y, pos.x, pos.y);
      const eta = d / effSpeed;
      const slack = eta - t;
      if (slack < margin){
        margin = slack;
        interceptor = opp;
      }
    }
  }
  return { margin, interceptor };
}

function computeDepthScore(plan, ctx){
  const aimY = plan.aimY;
  const netY = ctx.netY;
  const courtH = ctx.cfg?.courtH ?? 2000;
  const team = ctx.team;
  const backPad = (ctx.cfg?.sideMargin ?? 40) + (ctx.cfg?.ballR ?? 14);
  const backTarget = team === 'top' ? backPad : (courtH - backPad);
  const depth = Math.min(1, Math.abs(aimY - netY) / Math.abs(backTarget - netY));
  return clamp(depth, 0, 1);
}

function simulateShotRollout(plan, ctx){
  const variants = Array.isArray(plan.variants) && plan.variants.length ? plan.variants : [{ label:'base', aimX: plan.aimX, aimY: plan.aimY }];
  const spMul = plan.effectiveSpMul || plan.spMul || 1;

  const evalVariant = (variant)=>{
    const flightTime = Math.max(0.05, estimateBallFlightTime(ctx.B, ctx.cfg, variant.aimX, variant.aimY, spMul));
    const coverageLead = computeCoverageScore(ctx, variant.aimX, variant.aimY, spMul);
    const intercept = evaluateIntercept(ctx, variant.aimX, variant.aimY, flightTime);
    const depthScore = computeDepthScore({ ...plan, aimX: variant.aimX, aimY: variant.aimY }, ctx);
    const pressureRelief = ctx.pressure ? clamp(coverageLead + depthScore * 0.5, -1, 1) : coverageLead * 0.5;
    const interceptPenalty = intercept.margin < 0 ? Math.min(1.5, Math.abs(intercept.margin) * 6) : Math.max(0, 0.25 - intercept.margin) * 0.4;
    const expectedValue = coverageLead * 0.55 + depthScore * 0.25 + pressureRelief * 0.20 - interceptPenalty;
    return {
      label: variant.label,
      aimX: variant.aimX,
      aimY: variant.aimY,
      flightTime,
      coverageLead,
      depthScore,
      pressureRelief,
      interceptMargin: intercept.margin,
      interceptor: intercept.interceptor,
      expectedValue,
    };
  };

  let best = null;
  const assessments = [];
  for (const variant of variants){
    const result = evalVariant(variant);
    assessments.push(result);
    if (!best || result.expectedValue > best.expectedValue){
      best = result;
    }
  }
  if (best){
    plan.metadata.bestVariant = { label: best.label, aimX: best.aimX, aimY: best.aimY };
  }
  plan.metadata.variantAssessments = assessments;
  return best || assessments[0];
}

function styleShotBias(ctx, shot){
  const style = ctx.style || 'balanced';
  const stamina = ctx.stamina;
  const fatigue = ctx.fatigue;
  const pressure = ctx.pressure;
  let bias = 0;
  if (style === 'aggressive'){
    if (['smash','kickSmash','line','vibora'].includes(shot)) bias += 0.18;
    if (['lob','contrapared'].includes(shot)) bias -= 0.10;
  } else if (style === 'defensive'){
    if (['lob','contrapared','cross','drop','chiquita'].includes(shot)) bias += 0.18;
    if (['smash','kickSmash','line'].includes(shot)) bias -= 0.22;
  } else if (style === 'counter'){ // seek aggressive after pressure
    if (pressure && ['vibora','line'].includes(shot)) bias += 0.12;
    if (!pressure && ['lob','contrapared'].includes(shot)) bias -= 0.08;
  }
  if (stamina < 0.35 && ['smash','kickSmash','line','vibora'].includes(shot)) bias -= 0.30;
  if (fatigue > 0.55 && ['smash','kickSmash','line'].includes(shot)) bias -= 0.25;
  return bias;
}

function estimateFootworkReadiness(ctx){
  const B = ctx.B;
  const pl = ctx.pl;
  const cfg = ctx.cfg;
  const dx = safeNumber(B?.x, 0) - safeNumber(pl?.x, 0);
  const dy = safeNumber(B?.y, 0) - safeNumber(pl?.y, 0);
  const distToBall = Math.hypot(dx, dy);
  const playerSpeed = Math.max(0.1, calcPlayerSpeedEstimate(pl, cfg));
  const timeToAdjust = (Math.max(0, distToBall - (cfg.playerR || 46) * 0.65)) / playerSpeed;
  const ballSpeed = Math.hypot(safeNumber(B?.vx,0), safeNumber(B?.vy,0));
  let ballApproachTime = Infinity;
  if (ballSpeed > 0.05){
    const rel = (dx * safeNumber(B?.vx,0) + dy * safeNumber(B?.vy,0)) / Math.max(1e-3, ballSpeed * ballSpeed);
    if (rel > 0){
      ballApproachTime = rel;
    } else {
      ballApproachTime = distToBall / ballSpeed;
    }
  }
  const readiness = clamp((ballApproachTime - timeToAdjust) / Math.max(0.05, ballApproachTime + 0.01), -1, 1);
  const shouldLetBounce = readiness < -0.25 && ballApproachTime < 0.55;
  return { readiness, timeToAdjust, ballApproachTime, shouldLetBounce };
}

function updateShotLearning(state, team, shot, sample){
  if (!state) return;
  state.shotLearning = state.shotLearning || { perTeam:{ top:{}, bottom:{} }, decay:0.98 };
  const perTeam = state.shotLearning.perTeam;
  if (!perTeam[team]) perTeam[team] = {};
  const entry = perTeam[team][shot] || { bias:0, samples:0 };
  const lerpK = 0.22;
  const decay = state.shotLearning.decay ?? 0.98;
  const expected = clamp(sample?.expectedValue ?? 0, -1.5, 1.5);
  const pressure = clamp(sample?.pressure ?? 0, 0, 1);
  const adjusted = expected + pressure * 0.08;
  entry.bias = lerp(entry.bias * decay, adjusted, lerpK);
  entry.samples = Math.min(2000, (entry.samples || 0) + 1);
  entry.last = { expected, coverage: sample?.coverage ?? 0, depth: sample?.depth ?? 0, intercept: sample?.intercept ?? 0 };
  perTeam[team][shot] = entry;
  state.shotLearning.trace = state.shotLearning.trace || [];
  state.shotLearning.trace.push({ team, shot, expected, coverage: sample?.coverage ?? 0, ts: Date.now() });
  if (state.shotLearning.trace.length > 60) state.shotLearning.trace.shift();
  state.shotLearning.pending = state.shotLearning.pending || { top:null, bottom:null };
  state.shotLearning.pending[team] = {
    shot,
    expected,
    coverage: sample?.coverage ?? 0,
    depth: sample?.depth ?? 0,
    intercept: sample?.intercept ?? 0,
    pressure,
    ts: Date.now()
  };
}

const OUTCOME_TYPES = new Set([
  'point','fault_serve','fault_wall_before_bounce','fault_mesh_before_bounce','fail_double_bounce',
  'doubleBounce','out','deadBall','fault_wall_before_bounce','fault_mesh_before_bounce'
]);

function oppositeTeam(team){
  return team === 'top' ? 'bottom' : 'top';
}

function adjustOpponentCounters(data, team, shot, delta){
  if (!data) return;
  data.counters = data.counters || { top:{ punished:{} }, bottom:{ punished:{} } };
  if (!data.counters[team]) data.counters[team] = { punished:{} };
  const bucket = data.counters[team];
  const current = bucket.punished?.[shot] ?? 0;
  const next = clamp(current + delta, 0, 3);
  bucket.punished = bucket.punished || {};
  if (next <= 0.01) delete bucket.punished[shot];
  else bucket.punished[shot] = next;
}

function adjustStyleState(data, team, reward){
  data.styleState = data.styleState || { top:{}, bottom:{} };
  const now = Date.now();
  const entry = data.styleState[team] = data.styleState[team] || { consecutiveWins:0, consecutiveLosses:0, override:null, until:0 };
  const cooldown = 6000; // ms window to hold overrides
  if (reward > 0){
    entry.consecutiveWins = (entry.consecutiveWins || 0) + 1;
    entry.consecutiveLosses = 0;
    if (entry.consecutiveWins >= 3){
      entry.override = 'aggressive';
      entry.until = now + cooldown;
    }
  } else if (reward < 0){
    entry.consecutiveLosses = (entry.consecutiveLosses || 0) + 1;
    entry.consecutiveWins = 0;
    if (entry.consecutiveLosses >= 2){
      entry.override = 'defensive';
      entry.until = now + cooldown;
    }
  }
  if (entry.override && entry.until && now > entry.until){
    entry.override = null;
  }
}

function applyOutcomeForTeam(state, team, reward, meta){
  if (!state?.shotLearning) return;
  const data = state.shotLearning;
  if (!data.pending || !data.pending[team]) return;
  const pending = data.pending[team];
  const shot = pending.shot;
  if (!shot) return;
  const perTeam = data.perTeam?.[team];
  if (!perTeam || !perTeam[shot]){
    data.pending[team] = null;
    return;
  }
  const entry = perTeam[shot];
  const target = clamp(reward, -1, 1);
  const expected = pending.expected ?? 0;
  const diff = target - expected;
  entry.bias = clamp(entry.bias + diff * 0.28, -1.5, 1.5);
  entry.lastOutcome = {
    reward: target,
    diff: +diff.toFixed(3),
    expected: +expected.toFixed(3),
    reason: meta.reason,
    ts: Date.now()
  };
  perTeam[shot] = entry;
  const opponent = oppositeTeam(team);
  if (target < 0){
    adjustOpponentCounters(data, opponent, shot, 0.25 + Math.abs(diff) * 0.2);
  } else {
    adjustOpponentCounters(data, opponent, shot, -0.18);
  }
  adjustStyleState(data, team, target);
  data.pending[team] = null;
}

function determineOutcomeTeams(state, event){
  const reason = event?.reason || event?.type;
  let winner = event?.winner || null;
  let loser = event?.loser || null;
  const lastHitter = state?.lastHitterTeam;
  if (event?.type === 'point'){
    if (!winner){
      if (event?.team){
        winner = event.team;
      } else if (reason && /net|fault/.test(reason)){
        loser = lastHitter || null;
      } else {
        winner = lastHitter || null;
      }
    }
  } else if (event?.type === 'fault_serve'){
    loser = event.team || lastHitter || null;
  } else if (event?.type === 'fault_wall_before_bounce' || event?.type === 'fault_mesh_before_bounce'){
    loser = event.recv || null;
  } else if (event?.type === 'fail_double_bounce'){
    loser = event.half || null;
  } else if (event?.type === 'doubleBounce'){
    loser = event.team || lastHitter || null;
  } else if (event?.type === 'out' || event?.type === 'deadBall'){
    loser = event.team || lastHitter || null;
  }

  if (!winner && loser){
    winner = oppositeTeam(loser);
  }
  if (!loser && winner){
    loser = oppositeTeam(winner);
  }
  if (!winner){
    winner = lastHitter || null;
    loser = winner ? oppositeTeam(winner) : null;
  }
  if (!winner || !loser) return null;
  if (winner !== 'top' && winner !== 'bottom'){
    winner = winner < 0 ? 'top' : 'bottom';
  }
  if (loser !== 'top' && loser !== 'bottom'){
    loser = loser < 0 ? 'top' : 'bottom';
  }
  return { winner, loser, reason };
}

export function processShotOutcomeFeedback(state, events){
  if (!state || !events || !events.length) return;
  const outcomeEvent = events.find(e => OUTCOME_TYPES.has(e.type));
  if (!outcomeEvent) return;
  const result = determineOutcomeTeams(state, outcomeEvent);
  if (!result) return;
  const { winner, loser, reason } = result;
  applyOutcomeForTeam(state, winner, 1, { reason });
  applyOutcomeForTeam(state, loser, -1, { reason });
  if (state.shotLearning){
    const counters = state.shotLearning.counters;
    if (counters){
      for (const teamKey of ['top','bottom']){
        const bucket = counters[teamKey];
        if (!bucket || !bucket.punished) continue;
        for (const key of Object.keys(bucket.punished)){
          bucket.punished[key] *= 0.97;
          if (bucket.punished[key] < 0.01) delete bucket.punished[key];
        }
      }
    }
    state.shotLearning.lastOutcome = { winner, loser, reason, ts: Date.now() };
  }
}

function buildShotContext(state, cfg, pl, idx, failCtx, callCtx, rallyCount){
  const B = state.ball || {};
  const toTop = idx >= 2;
  const team = pl?.team || 'top';
  const opponentTeam = team === 'top' ? 'bottom' : 'top';
  const opponents = (state.players || []).filter(p => p && p.team === opponentTeam);
  const netY = Number.isFinite(cfg?.netY) ? cfg.netY : ((cfg?.courtH ?? 2000) * 0.5);
  const midX = Number.isFinite(cfg?.courtW) ? cfg.courtW * 0.5 : 500;
  const z = cfg?.ballZ?.enabled ? safeNumber(B.z, 0) : 0;
  const H = cfg?.ballZ?.hitZ || {};
  const distNet = Math.abs(safeNumber(pl?.y, netY) - netY);
  const nearNetDist = cfg?.aim?.nearNetDist ?? 180;
  const farNetDist = cfg?.aim?.farNetDist ?? 360;
  const nearNet = distNet < nearNetDist;
  const farNet = distNet > farNetDist;
  const v2 = safeNumber(B.vx, 0) * safeNumber(B.vx, 0) + safeNumber(B.vy, 0) * safeNumber(B.vy, 0);
  const fastIn = v2 > ((cfg?.aim?.fastV2 ?? (12 * 12)));
  const fatigue = clamp01(pl?.fatigue ?? 0);
  const stamina = clamp01((pl?.stamina ?? 100) / safeNumber(pl?.staminaMax ?? cfg?.stamina?.max ?? 100, 100));
  const earlyRally = (rallyCount ?? 0) < 4;
  const goingDeep = _isGoingDeeperForTeam(state.ball, team);
  const tBack = _timeToBackWallSec(state.ball, cfg, team);
  const topBack = (cfg?.sideMargin ?? 40) + (cfg?.ballR ?? 14);
  const botBack = (cfg?.courtH ?? 2000) - (cfg?.sideMargin ?? 40) - (cfg?.ballR ?? 14);
  const dTop = Math.abs(safeNumber(B.y, topBack) - topBack);
  const dBot = Math.abs(safeNumber(B.y, botBack) - botBack);
  const nearBackZone = Math.min(dTop, dBot) < (cfg?.ai?.slowBallBackZone ?? 220);
  const lastWall = state.ball?.lastWall;
  const fromBackGlass = !!(lastWall && ((team === 'top' && lastWall === 'back_top') || (team === 'bottom' && lastWall === 'back_bottom')));
  const fromSideGlass = !!(lastWall && (lastWall === 'side_left' || lastWall === 'side_right'));
  const bounceCountTeam = (state.groundBounces && state.groundBounces[team]) || 0;
  const afterFirstBounce = bounceCountTeam >= 1;
  const sidePad = (cfg?.sideMargin ?? 40) + (cfg?.ballR ?? 14);
  const dSideL = Math.abs(safeNumber(B.x, sidePad) - sidePad);
  const dSideR = Math.abs(((cfg?.courtW ?? 1000) - sidePad) - safeNumber(B.x, sidePad));
  const nearSideWall = Math.min(dSideL, dSideR) < (cfg?.ai?.sideNearDist ?? 140);
  const nearBackWall = Math.min(Math.abs(safeNumber(B.y, topBack) - topBack), Math.abs(safeNumber(B.y, botBack) - botBack)) < (cfg?.backNearDist ?? 180);
  const nearAnyWall = nearSideWall || nearBackWall;
  const pressure = _isUnderPressure(state, cfg, pl);
  const call = callCtx?.type || null;
  const callAim = callCtx?.payload?.aim || null;
  const fatigueState = { fatigue, stamina };
  const fail = failCtx || null;
  const safeWindow = !!fail?.safeWindow;
  const allowHighRisk = !fail || !!fail.allowHighRisk;
  const dropClamp = fail ? (fail.dropChance ?? 0.12) : 0.12;
  const extraSafeLob = fail ? (safeWindow ? (fail.extraLobChance ?? 0.35) : Math.max(0, (fail.extraLobChance ?? 0.35) * 0.5)) : 0;
  const smashUnlockHits = fail?.smashUnlockHits ?? fail?.riskUnlock ?? fail?.minTouches ?? 8;
  const teamHits = fail?.teamHits ?? 0;
  const oppHits = fail?.oppHits ?? 0;
  const smashAllowed = !fail || allowHighRisk || (teamHits >= smashUnlockHits && oppHits >= smashUnlockHits);

  const guardLine = (() => {
    const sameSideOpp = opponents.find(p => {
      if (!p || !Number.isFinite(p.x)) return false;
      return (pl?.side === 'L') ? (p.x < midX) : (p.x > midX);
    });
    if (!sameSideOpp) return false;
    const dNetOpp = Math.abs(safeNumber(sameSideOpp.y, netY) - netY);
    const dXOpp = Math.abs(safeNumber(sameSideOpp.x, midX) - safeNumber(pl?.x, midX));
    return (dNetOpp < 140) && (dXOpp < 200);
  })();
  const oppNetCount = opponents.filter(p => Math.abs(safeNumber(p?.y, netY) - netY) < (cfg?.netZone || 260) * 0.6).length;
  const oppAvgY = opponents.length ? opponents.reduce((acc, p) => acc + safeNumber(p?.y, netY), 0) / opponents.length : netY;
  const oppDeep = opponents.filter(p => {
    const dy = team === 'top' ? (safeNumber(p?.y, netY) > netY + 260) : (safeNumber(p?.y, netY) < netY - 260);
    return dy;
  }).length;
  const defaultDrive = guardLine ? 'cross' : 'line';
  const lobMsThr = (cfg?.decisions?.defense?.tBackLobMs ?? 800);
  const deepThreat = goingDeep && (tBack * 1000 < lobMsThr);
  let style = pl?.playstyle || pl?.style || (pl?.role === 'H' ? 'aggressive' : pl?.role === 'C' ? 'defensive' : 'balanced');
  const styleState = state.shotLearning?.styleState?.[team];
  if (styleState){
    const now = Date.now();
    if (styleState.override && styleState.until && now > styleState.until){
      styleState.override = null;
    }
    if (styleState.override){
      style = styleState.override;
    }
  }
  const motion = estimateFootworkReadiness({ B, pl, cfg });
  const learning = ((state.shotLearning?.perTeam || {})[team]) || null;
  const opponentCounters = state.shotLearning?.counters?.[opponentTeam] || null;
  const shotZone = deriveShotZone(pl, cfg);

  return {
    state,
    cfg,
    pl,
    idx,
    failCtx,
    callCtx,
    rallyCount,
    B,
    toTop,
    team,
    opponentTeam,
    opponents,
    netY,
    midX,
    z,
    H,
    distNet,
    nearNet,
    farNet,
    fastIn,
    fatigue,
    stamina,
    earlyRally,
    goingDeep,
    tBack,
    nearBackZone,
    fromBackGlass,
    fromSideGlass,
    afterFirstBounce,
    nearSideWall,
    nearBackWall,
    nearAnyWall,
    pressure,
    call,
    callAim,
    guardLine,
    defaultDrive,
    deepThreat,
    oppNetCount,
    oppAvgY,
    oppDeep,
    style,
    failCtx: fail,
    safeWindow,
    allowHighRisk,
    dropClamp,
    extraSafeLob,
    smashAllowed,
    teamHits,
    oppHits,
    motion,
    learning,
    opponentCounters,
    shotZone,
  };
}

function computeShotPlan(shot, ctx, options={}){
  const {
    state, team,
    cfg, pl, callCtx, midX, netY, toTop, B,
    fromBackGlass, fromSideGlass, afterFirstBounce,
    callAim, guardLine, defaultDrive
  } = ctx;
  const jitter = options.jitter !== false;
  const preferredVariant = options.variant || null;
  const randSpan = (span) => {
    if (!span) return 0;
    return jitter ? (Math.random() - 0.5) * span : 0;
  };
  const clampX = (v) => clamp(v, 80, (cfg?.courtW ?? 1000) - 80);
  const plan = {
    shot,
    aimX: safeNumber(B?.x, (cfg?.courtW ?? 1000) * 0.5),
    aimY: safeNumber(B?.y, netY),
    spMul: 1,
    profile: getShotProfile(cfg, shot),
    nextCall: null,
    metadata: {}
  };

  const toTopBool = !!toTop;
  const baseCrossX = (pl?.side === 'L') ? (cfg?.courtW ?? 1000) * 0.72 : (cfg?.courtW ?? 1000) * 0.28;
  const baseLineX  = (pl?.side === 'L') ? (cfg?.courtW ?? 1000) * 0.28 : (cfg?.courtW ?? 1000) * 0.72;

  if (shot === 'lob'){
    plan.aimY = toTopBool ? (cfg?.courtH ?? 2000) * 0.14 : (cfg?.courtH ?? 2000) * 0.86;
    plan.aimX = clampX(((pl?.side === 'L') ? (cfg?.courtW ?? 1000) * 0.68 : (cfg?.courtW ?? 1000) * 0.32) + randSpan(140));
    if (callCtx?.type === 'lob_escape'){
      plan.aimX += randSpan(60);
      plan.metadata.callApplied = 'lob_escape';
    }
    plan.spMul = 0.88;
  } else if (shot === 'drop' || shot === 'chiquita'){
    if (shot === 'chiquita'){
      const pocket = chiquitaAimAtFeet(state, cfg, team);
      if (pocket){
        plan.aimX = clampX(pocket.x + randSpan(36));
        plan.aimY = pocket.y;
        plan.metadata.targetPocket = pocket;
      } else {
        plan.aimY = toTopBool ? netY - 150 : netY + 150;
        const base = (pl?.side === 'L') ? (cfg?.courtW ?? 1000) * 0.42 : (cfg?.courtW ?? 1000) * 0.58;
        plan.aimX = clampX(base + randSpan(80));
      }
      if (callCtx?.type === 'both_up'){
        const cageX = (safeNumber(B?.x, midX) < midX) ? (cfg?.courtW ?? 1000) * 0.78 : (cfg?.courtW ?? 1000) * 0.22;
        plan.aimX = clampX(cageX + randSpan(40));
        plan.aimY = toTopBool ? netY - 36 : netY + 36;
        plan.metadata.callApplied = 'both_up';
      }
      const targetSide = plan.aimX < midX ? 'left' : 'right';
      plan.nextCall = { type: 'cover_middle_net', payload: { targetSide, source: 'chiquita' }, duration: 110 };
    } else {
      plan.aimY = toTopBool ? netY - 160 : netY + 160;
      const base = (pl?.side === 'L') ? (cfg?.courtW ?? 1000) * 0.42 : (cfg?.courtW ?? 1000) * 0.58;
      plan.aimX = clampX(base + randSpan(90));
    }
    plan.spMul = 0.88;
  } else if (shot === 'contrapared'){
    const targetCornerX = (pl?.side === 'L') ? (cfg?.courtW ?? 1000) * 0.78 : (cfg?.courtW ?? 1000) * 0.22;
    plan.aimX = clampX(targetCornerX + randSpan(80) + ((pl?.side === 'L') ? 24 : -24));
    const baseY = toTopBool ? (cfg?.courtH ?? 2000) * (0.32 + (jitter ? Math.random() * 0.05 : 0.03)) : (cfg?.courtH ?? 2000) * (0.68 - (jitter ? Math.random() * 0.05 : 0.03));
    plan.aimY = baseY;
    plan.spMul = 0.90;
  } else if (shot === 'kickSmash'){
    plan.aimY = toTopBool ? (cfg?.courtH ?? 2000) * (0.18 + (jitter ? Math.random() * 0.04 : 0.02)) : (cfg?.courtH ?? 2000) * (0.82 - (jitter ? Math.random() * 0.04 : 0.02));
    const base = (pl?.side === 'L') ? (cfg?.courtW ?? 1000) * 0.70 : (cfg?.courtW ?? 1000) * 0.30;
    plan.aimX = clampX(base + randSpan(120));
    plan.spMul = 1.18;
  } else if (shot === 'smash' || shot === 'bandeja' || shot === 'vibora'){
    const pickX = (Math.random() < 0.65 ? baseCrossX : baseLineX) + randSpan(shot === 'smash' ? 110 : 90);
    plan.aimX = clampX(pickX);
    const padBack = 140;
    const padNet = 180;
    const yMinTop = (cfg?.ballR ?? 14) + padBack;
    const yMaxTop = netY - padNet;
    const yMinBot = netY + padNet;
    const yMaxBot = (cfg?.courtH ?? 2000) - ((cfg?.ballR ?? 14) + padBack);
    let targY = toTopBool ? (cfg?.courtH ?? 2000) * (0.18 + (jitter ? Math.random() * 0.03 : 0.02)) : (cfg?.courtH ?? 2000) * (0.82 - (jitter ? Math.random() * 0.03 : 0.02));
    targY = toTopBool ? clamp(targY, yMinTop, yMaxTop) : clamp(targY, yMinBot, yMaxBot);
    if (shot === 'smash'){
      const k = 0.10 + (jitter ? Math.random() * 0.08 : 0.04);
      targY = targY + (netY - targY) * k;
    }
    plan.aimY = targY;
    plan.spMul = shot === 'smash' ? 1.05 : (shot === 'vibora' ? 1.0 : 0.96);
  } else {
    const preferCross = (shot === 'cross') || (shot === 'line' && defaultDrive === 'cross');
    const baseTargetX = preferCross ? baseCrossX : baseLineX;
    const jitterSpan = preferCross ? 160 : 120;
    plan.aimX = clampX(baseTargetX + randSpan(jitterSpan));
    plan.aimY = toTopBool ? (cfg?.courtH ?? 2000) * (0.20 + (jitter ? Math.random() * 0.06 : 0.03)) : (cfg?.courtH ?? 2000) * (0.80 - (jitter ? Math.random() * 0.06 : 0.03));
    plan.spMul = shot === 'line' ? 1.06 : 1.0;
  }

  // Call-based adjustments for drives
  if ((shot === 'line' || shot === 'cross') && callCtx){
    if (callCtx.type === 'mine_up'){
      const lineTarget = callAim === 'line_left' ? (cfg?.courtW ?? 1000) * 0.26 : (callAim === 'line_right' ? (cfg?.courtW ?? 1000) * 0.74 : plan.aimX);
      if (shot === 'line'){
        plan.aimX = clampX(lineTarget + randSpan(40));
        plan.aimY = toTopBool ? Math.max(plan.aimY, netY - 120) : Math.min(plan.aimY, netY + 120);
      } else {
        const alt = plan.aimX < midX ? (cfg?.courtW ?? 1000) * 0.74 : (cfg?.courtW ?? 1000) * 0.26;
        plan.aimX = clampX(alt + randSpan(70));
      }
      plan.nextCall = plan.nextCall || { type: 'cover_middle_net', payload: { source: 'mine_up' }, duration: 110 };
      plan.metadata.callApplied = 'mine_up';
    } else if (callCtx.type === 'both_down'){
      plan.aimX = clamp((cfg?.courtW ?? 1000) * 0.5 + randSpan(60), 100, (cfg?.courtW ?? 1000) - 100);
      plan.aimY = toTopBool ? (cfg?.courtH ?? 2000) * (0.24 + (jitter ? Math.random() * 0.04 : 0.02)) : (cfg?.courtH ?? 2000) * (0.76 - (jitter ? Math.random() * 0.04 : 0.02));
      plan.metadata.callApplied = 'both_down';
    }
  }

  // Ensure profile exists
  if (!plan.profile){
    plan.profile = { spMul: 1, spin: [0, 0], side: false, aimBiasY: 0 };
  }
  plan.effectiveSpMul = plan.spMul * safeNumber(plan.profile?.spMul, 1);

  // Build aim variants for rollout evaluation
  const variants = [];
  const pushVariant = (label, aimX, aimY)=>{
    variants.push({ label, aimX: clampX(aimX), aimY });
  };
  pushVariant('base', plan.aimX, plan.aimY);
  const courtW = cfg?.courtW ?? 1000;
  const courtH = cfg?.courtH ?? 2000;
  if (shot === 'cross' || shot === 'line'){
    const centerShift = (shot === 'cross' ? (pl?.side === 'L' ? -1 : 1) : (pl?.side === 'L' ? 1 : -1));
    const bodyX = clampX(midX + centerShift * (courtW * 0.08));
    const bodyY = toTopBool ? netY - 110 : netY + 110;
    pushVariant('body', bodyX, bodyY);
    const deepX = clampX(plan.aimX + centerShift * (shot === 'cross' ? 40 : -40));
    const deepY = toTopBool ? courtH * 0.18 : courtH * 0.82;
    pushVariant('deep', deepX, deepY);
  } else if (shot === 'lob'){
    const deepCornerX = plan.aimX < midX ? clampX(courtW * 0.18) : clampX(courtW * 0.82);
    const bodyX = clampX(midX + (plan.aimX < midX ? -50 : 50));
    const safeY = toTopBool ? courtH * 0.10 : courtH * 0.90;
    pushVariant('corner', deepCornerX, plan.aimY);
    pushVariant('body', bodyX, safeY);
  } else if (shot === 'smash' || shot === 'bandeja' || shot === 'vibora'){
    const middleX = clampX(midX + (plan.aimX < midX ? -70 : 70));
    const dropY = toTopBool ? netY - 130 : netY + 130;
    pushVariant('middle', middleX, plan.aimY);
    pushVariant('drop', middleX, dropY);
  }
  plan.variants = variants;

  if (preferredVariant){
    const match = variants.find(v => v.label === preferredVariant.label) || variants[0];
    plan.aimX = match.aimX;
    plan.aimY = match.aimY;
  }

  // Afterglow metadata for evaluation
  plan.metadata.fromBackGlass = fromBackGlass;
  plan.metadata.fromSideGlass = fromSideGlass;
  plan.metadata.afterFirstBounce = afterFirstBounce;

  return plan;
}

function scoreShotCandidate(shot, ctx, plan){
  const {
    z, H, nearNet, farNet, fastIn, deepThreat,
    fromBackGlass, nearBackZone, afterFirstBounce,
    smashAllowed, safeWindow, allowHighRisk, pressure,
    call, callAim, defaultDrive, guardLine, earlyRally,
    extraSafeLob, failCtx, fatigue, oppNetCount, oppDeep, opponents, rallyCount,
    shotZone
  } = ctx;
  if (!plan) return -Infinity;
  const within = (val, min, max) => {
    const lo = (min === undefined || min === null) ? -Infinity : min;
    const hi = (max === undefined || max === null) ? Infinity : max;
    return val >= lo && val <= hi;
  };

  if (!plan.metadata) plan.metadata = {};
  let rollout = plan.metadata.rollout;
  if (!rollout){
    rollout = simulateShotRollout(plan, ctx);
    plan.metadata.rollout = rollout;
  }
  plan.metadata.coverageLead = rollout.coverageLead;
  const coverageLead = rollout.coverageLead;

  let score = 0;

  // Hard viability gates per shot type
  if (shot === 'smash'){
    if (!smashAllowed) return -Infinity;
    if (H && !within(z, H.smashMin ?? 150, H.smashMax ?? 360)) return -Infinity;
  } else if (shot === 'kickSmash'){
    if (!smashAllowed) return -Infinity;
    if (!ctx.nearSideWall) return -Infinity;
    if (H && !within(z, H.smashMin ?? 150, H.smashMax ?? 360)) return -Infinity;
  } else if (shot === 'bandeja' || shot === 'vibora'){
    if (H && !within(z, H.overheadMin ?? 110, H.overheadMax ?? 230)) return -Infinity;
  } else if (shot === 'lob' || shot === 'drop' || shot === 'chiquita' || shot === 'cross' || shot === 'line'){
    if (H && !within(z, 0, H.volleyMax ?? 110)) return -Infinity;
  } else if (shot === 'contrapared'){
    if (H && !within(z, 0, H.overheadMin ?? 140)) return -Infinity;
    if (!(fromBackGlass || (nearBackZone && afterFirstBounce))) {
      score -= 0.45; // strong penalty, but allow when all other shots disabled
    } else {
      score += 0.32;
    }
  }

  score += rollout.expectedValue * 0.65;
  score -= Math.max(0, -rollout.interceptMargin) * 1.8;
  score += (rollout.depthScore - 0.5) * 0.25;
  score += rollout.pressureRelief * 0.20;
  score += clamp(ctx.motion?.readiness ?? 0, -1, 1) * 0.12;

  // Base desirability per type
  switch(shot){
    case 'cross':
      score += 0.12;
      if (defaultDrive === 'cross') score += 0.10;
      if (guardLine) score += 0.18;
      break;
    case 'line':
      if (defaultDrive === 'line') score += 0.08;
      if (guardLine) score -= 0.20;
      break;
    case 'lob':
      score += 0.20;
      if (deepThreat) score += 0.60;
      if (pressure) score += 0.25;
      if (extraSafeLob) score += 0.15 + extraSafeLob * 0.4;
      if (oppNetCount >= 2) score += 0.25;
      if (oppDeep > 0) score -= 0.12;
      break;
    case 'contrapared':
      score += 0.45;
      if (fromBackGlass) score += 0.35;
      if (nearBackZone && afterFirstBounce) score += 0.20;
      if (pressure) score += 0.15;
      break;
    case 'drop':
    case 'chiquita':
      if (!nearNet) score -= 0.6;
      else score += 0.35;
      if (!fastIn) score += 0.15;
      if (oppDeep >= 2) score += 0.20;
      if (pressure) score -= 0.20;
      break;
    case 'smash':
      score += 0.12;
      if (!deepThreat) score -= 0.25;
      if ((rollout.coverageLead ?? 0) < 0.15) score -= 0.25;
      if (pressure) score -= 0.30;
      if (fatigue > 0.3) score -= 0.28;
      break;
    case 'kickSmash':
      score += 0.25;
      if (pressure) score -= 0.3;
      if (fatigue > 0.3) score -= 0.25;
      break;
    case 'bandeja':
      score += 0.28;
      if (pressure) score += 0.1;
      break;
    case 'vibora':
      score += allowHighRisk ? 0.30 : -0.10;
      break;
  }

  if (shotZone){
    if (shotZone.isContrapared){
      if (shot === 'contrapared') score += 0.95;
      if (shot === 'lob') score += 0.12;
      if (shot === 'cross') score += 0.06;
      if (shot === 'smash' || shot === 'kickSmash') score -= 0.45;
      if (shot === 'bandeja' || shot === 'vibora') score -= 0.28;
    } else if (shotZone.isBajada){
      if (shot === 'bandeja') score += 0.45;
      if (shot === 'vibora') score += shotZone.isSide ? 0.28 : 0.12;
      if (shot === 'smash') score += 0.12;
      if (shot === 'lob') score -= 0.22;
      if (shot === 'contrapared') score -= 0.35;
    } else if (shotZone.isBandeja){
      if (shot === 'bandeja') score += 0.32;
      if (shot === 'vibora' && shotZone.isSide) score += 0.30;
      if (shot === 'smash') score -= 0.12;
      if (shot === 'kickSmash') score -= 0.10;
      if (shot === 'lob') score -= 0.08;
    } else if (shotZone.isFlatSmash){
      if (shot === 'smash') score += 0.55;
      if (shot === 'kickSmash') score += shotZone.isSide ? 0.45 : 0.25;
      if (shot === 'vibora') score -= 0.18;
      if (shot === 'bandeja') score -= 0.28;
      if (shot === 'contrapared') score -= 0.60;
      if (shot === 'lob') score -= 0.30;
    }

    if (shotZone.isSide){
      if (shot === 'vibora') score += 0.45;
      if (shot === 'kickSmash') score += 0.10;
      if (shot === 'bandeja' && (shotZone.isBandeja || shotZone.isBajada)) score -= 0.05;
    } else if (shot === 'vibora'){
      score -= 0.12;
    }
  }

  // Call influence
  switch(call){
    case 'mine_up':
      score += shot === 'line' ? 0.55 : (shot === 'cross' ? 0.35 : 0);
      break;
    case 'both_up':
      if (shot === 'chiquita') score += 0.6;
      if (shot === 'lob') score += 0.2;
      break;
    case 'both_down':
      if (shot === 'line') score += 0.35;
      if (shot === 'lob') score += 0.25;
      break;
    case 'lob_escape':
      if (shot === 'lob') score += 0.9;
      break;
  }
  if (callAim){
    if ((callAim === 'line_left' || callAim === 'line_right') && shot === 'line') score += 0.45;
  }

  // Fatigue / fail mode risk adjustments
  score += scoreRiskPreference(ctx, shot);
  if (safeWindow && ['cross','lob'].includes(shot)) score += 0.1;
  if (safeWindow && ['smash','kickSmash','line','vibora'].includes(shot)) score -= 0.3;

  const rallyDepth = rallyCount ?? 0;
  if (earlyRally){
    if (shot === 'cross') score += 0.20;
    if (shot === 'line' || shot === 'smash' || shot === 'kickSmash') score -= 0.25;
    if (shot === 'lob') score -= 0.10;
  }
  if (rallyDepth < 6){
    if (shot === 'smash' || shot === 'kickSmash') score -= 0.45;
    if (shot === 'line') score -= 0.28;
  }
  if (rallyDepth < 10 && shot === 'vibora'){
    score -= 0.12;
  }
  if (rallyDepth >= 6 && shot === 'lob'){
    score += 0.18;
  }
  if (rallyDepth >= 8 && shot === 'cross'){
    score += 0.08;
  }

  // Coverage evaluation: positive when ball beats opponents to target
  score += coverageLead * 0.25;

  // Additional heuristics
  if (shot === 'line'){
    if (oppDeep < opponents.length) score += 0.1;
    if (pressure) score -= 0.1;
  }
  if (shot === 'cross'){
    if (oppNetCount >= 1) score += 0.1;
  }
  if (shot === 'drop' || shot === 'chiquita'){
    if (oppNetCount >= 2) score += 0.1;
  }
  if (shot === 'lob' && oppDeep >= 1) score -= 0.15;
  if (shot === 'smash' && !allowHighRisk) score -= 0.4;
  if ((shot === 'vibora' || shot === 'smash') && pressure) score -= 0.1;

  // Slight preference for variation when opponents expect same shot (heuristic)
  if (ctx.state?.lastShotType === shot) score -= 0.05;

  // Random micro-jitter to avoid perfect determinism
  score += (Math.random() - 0.5) * 0.04;

  score += styleShotBias(ctx, shot);

  const learningBias = ctx.learning && ctx.learning[shot] ? ctx.learning[shot].bias || 0 : 0;
  score += learningBias;

  const punished = ctx.opponentCounters?.punished?.[shot];
  if (Number.isFinite(punished)){
    score -= clamp(punished, 0, 2.0) * 0.35;
  }

  plan.metadata.learningBias = learningBias;

  return score;
}

// Lightweight, self-contained replacement for ai/decision/chooseShot.js
// Chooses among: 'smash','bandeja','vibora','lob','drop','cross','line'
function chooseSmartShot(ctx){
  const candidates = [];
  const toggles = ctx.cfg?.shotToggles || null;
  for (const shot of SHOT_TYPES){
    if (toggles && Object.prototype.hasOwnProperty.call(toggles, shot) && toggles[shot] === false) {
      continue;
    }
    const plan = computeShotPlan(shot, ctx, { jitter: false });
    const score = scoreShotCandidate(shot, ctx, plan);
    if (!Number.isFinite(score)) continue;
    candidates.push({ shot, plan, score });
  }

  if (!candidates.length){
    const fallbackShot = (function(){
      for (const alt of SHOT_TYPES){
        if (!toggles || toggles[alt] !== false) return alt;
      }
      return 'cross';
    })();
    const fallback = computeShotPlan(fallbackShot, ctx, { jitter: false });
    return { shot: fallbackShot, plan: fallback, candidates: [] };
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  return { shot: best.shot, plan: best.plan, candidates };
}

function adjustShotForFailMode(shot, failCtx){
  if (!failCtx) return shot;
  let next = shot;
  const safeWindow = !!failCtx.safeWindow;
  const allowHighRisk = !!failCtx.allowHighRisk;
  const extraLob = failCtx.extraLobChance ?? 0.0;
  const dropClamp = failCtx.dropChance ?? 0.12;

  if (safeWindow){
    if (next === 'smash' || next === 'kickSmash') next = 'bandeja';
    if (next === 'line' && Math.random() < 0.5) next = 'cross';
    if (next === 'drop' || next === 'chiquita') next = 'cross';
    if ((next === 'cross' || next === 'line') && Math.random() < Math.min(1, extraLob + 0.2)) next = 'lob';
  } else if (!allowHighRisk){
    if (next === 'smash' || next === 'kickSmash') next = 'bandeja';
    if ((next === 'drop' || next === 'chiquita') && Math.random() > dropClamp) next = 'cross';
  }

  if (next === 'line' && safeWindow && Math.random() < 0.35) next = 'cross';
  return next;
}

export function tryHit(state, cfg, events, pl, idx){
  const B = state.ball;
  const opponentTeam = pl?.team === 'top' ? 'bottom' : 'top';
  const failModeEnabled = !!cfg?.experimental?.failRestart;
  let failCtx = null;
  const opponents = (state.players||[]).filter(p => p && p.team === opponentTeam);
  const netY = Number.isFinite(cfg?.netY) ? cfg.netY : ((cfg?.courtH ?? 2000) * 0.5);
  const midX = Number.isFinite(cfg?.courtW) ? cfg.courtW * 0.5 : 500;
  let callCtx = state.callout?.[pl.team] || null;
  const rallyCount = state.rallyHitCount ?? 0;
  const lastWall = state.ball?.lastWall;
  const fromBackGlass = lastWall && (lastWall === 'back_top' || lastWall === 'back_bottom');
  const fromSideGlass = lastWall && (lastWall === 'side_left' || lastWall === 'side_right');
  const bounceCountTeam = (state.groundBounces && state.groundBounces[pl.team]) || 0;
  const afterFirstBounce = bounceCountTeam >= 1;
  const shotPowerCfg = cfg.shotPower || {};
  const contactPowerHint = Math.max(
    fromBackGlass ? (shotPowerCfg.glassBoost ?? 1.22) : 1,
    fromSideGlass ? (shotPowerCfg.sideGlassBoost ?? 1.14) : 1,
    afterFirstBounce ? (shotPowerCfg.floorBoost ?? 1.18) : 1
  );
  const angleTameHint = contactPowerHint > 1 ? (0.7 + 0.3/Math.min(contactPowerHint, 1.9)) : 1;
  const callAim = callCtx?.payload?.aim || null;
  let nextCall = null;
  if (failModeEnabled){
    if (!state.failModeHits) state.failModeHits = { top:0, bottom:0 };
    const baseCtx = getFailModeContext(state, cfg);
    if (baseCtx){
      const hitsMap = { top: baseCtx.hitsTop, bottom: baseCtx.hitsBottom };
      failCtx = {
        ...baseCtx,
        team: pl.team,
        oppTeam: opponentTeam,
        teamHits: hitsMap[pl.team] ?? 0,
        oppHits: hitsMap[opponentTeam] ?? 0,
      };
    }
  }
  // Resolve a stable player id for logging (must be before any early-returns)
  const pid = pl?.id || pl?.label || pl?.name || pl?.side || `${pl?.team||"?"}-${idx}`;
  events && events.push({ type:'hit_try', team: pl.team, idx, lock: state.lockTeam, touch: state.touchCounts?.[pl.team] ?? null, netY: cfg.netY, ballY: B.y });
  // Guard: enforce single touch per team until ball crosses the net again.
  state.touchCounts = state.touchCounts || { top:0, bottom:0 };
  if (state.lockTeam === pl.team) {
    events && events.push({ type:'hit_block', reason:'teamLock', team: pl.team, lock: state.lockTeam, touches: state.touchCounts[pl.team] ?? 0 });
    if (failModeEnabled) noteFailDiag(state, pl.team, 'block', 'teamLock', { lock: state.lockTeam, touches: state.touchCounts[pl.team] ?? 0 });
    return;
  }

  // Contact window (fallback: use player body radius to ensure swing when close)
  const headOff = cfg.playerR * cfg.racket.offset;
  const headR   = cfg.playerR * cfg.racket.headRRatio;
  const ballR   = cfg.ballR || 14;
  let contactSnap = null;
  const hx      = pl.x + Math.cos(pl.racketA || 0) * headOff;
  const hy      = pl.y + Math.sin(pl.racketA || 0) * headOff;
  const emergencySecondBounce = failModeEnabled && ((state.groundBounces?.[pl.team] || 0) >= 1);
  const safeWindowRescue = !!(failModeEnabled && failCtx?.safeWindow);
  if (state.ball.hitCooldown > 0){
    const allowEmergencySwing = (emergencySecondBounce || safeWindowRescue) && state.ball.hitCooldown <= 9;
    if (!allowEmergencySwing){
      events && events.push({ type:'hit_block', reason:'hitCooldown', team: pl.team, value: state.ball.hitCooldown });
      if (failModeEnabled) noteFailDiag(state, pl.team, 'block', 'hitCooldown', { cooldown: state.ball.hitCooldown });
      return;
    }
  }
  {
    const reachBoost = emergencySecondBounce ? 1.45 : (safeWindowRescue ? 1.18 : 1.0);
    const racketReach = (headR + ballR) * 1.18 * reachBoost;
    const bodyReach = ((cfg.playerR || 46) * 0.78 + ballR) * reachBoost;
    const dx = hx - B.x;
    const dy = hy - B.y;
    const distHead = Math.hypot(dx, dy);
    const distBody = Math.hypot(pl.x - B.x, pl.y - B.y);
    const leadFrames = emergencySecondBounce ? 4 : (safeWindowRescue ? 3 : 0);
    const bxLead = (B.x || 0) + (B.vx || 0) * leadFrames;
    const byLead = (B.y || 0) + (B.vy || 0) * leadFrames;
    const pxLead = (pl.x || 0) + (pl.vx || 0) * leadFrames;
    const pyLead = (pl.y || 0) + (pl.vy || 0) * leadFrames;
    const hxLead = pxLead + Math.cos(pl.racketA || 0) * headOff;
    const hyLead = pyLead + Math.sin(pl.racketA || 0) * headOff;
    const distHeadLead = Math.hypot(hxLead - bxLead, hyLead - byLead);
    const distBodyLead = Math.hypot(pxLead - bxLead, pyLead - byLead);
    const closeEnough = (distHead <= racketReach) || (distBody <= bodyReach) ||
      (distHeadLead <= racketReach) || (distBodyLead <= bodyReach);
    if (!closeEnough){
      events && events.push({ type:'hit_skip', reason:'reach', distHead, distBody, distHeadLead, distBodyLead, racketReach, bodyReach });
      if (failModeEnabled) noteFailDiag(state, pl.team, 'skip', 'reach', { distHead, distBody, distHeadLead, distBodyLead, racketReach, bodyReach });
      return;
    }
    const mode = (distHead <= racketReach || distHeadLead <= racketReach) ? 'racket' : 'body';

    if (mode === 'racket'){
      const d = distHead > 1e-4 ? distHead : 1;
      const ux = dx / d;
      const uy = dy / d;
      contactSnap = {
        mode,
        x: hx - ux * ballR,
        y: hy - uy * ballR,
      };
    } else {
      const bx = B.x - pl.x;
      const by = B.y - pl.y;
      const d = Math.hypot(bx, by) || 1;
      const reach = (cfg.playerR || 46) * 0.72; // keep body blocks near shoulders
      contactSnap = {
        mode,
        x: pl.x + (bx / d) * reach,
        y: pl.y + (by / d) * reach,
      };
    }

    events && events.push({ type:'hit_contact', mode, distHead, distBody, distHeadLead, distBodyLead, racketReach, bodyReach, leadFrames, snap: contactSnap });
  }

  // Record last hitter team before choosing shot
  state.lastHitterTeam = pl.team;

  // Service-line let-bounce heuristics temporarily disabled to restore baseline hitting

  // Z guard 1: if ball is too high overall, ignore hit, unless grace is active
  // Relax slightly when the ball is hugging a wall (side/back) to encourage glass plays.
  const sidePad = (cfg.sideMargin ?? 40) + (cfg.ballR ?? 14);
  const dSideL = Math.abs((state.ball?.x ?? 0) - sidePad);
  const dSideR = Math.abs((cfg.courtW - sidePad) - (state.ball?.x ?? 0));
  const dSide  = Math.min(dSideL, dSideR);
  const topBack   = (cfg?.sideMargin ?? 40) + (cfg?.ballR ?? 14);
  const botBack   = (cfg?.courtH ?? 2000) - (cfg?.sideMargin ?? 40) - (cfg?.ballR ?? 14);
  const dBack  = Math.min(Math.abs((state.ball?.y ?? 0) - topBack), Math.abs((state.ball?.y ?? 0) - botBack));
  const nearSideWall = dSide  < (cfg?.ai?.sideNearDist ?? 140);
  const nearBackWall = dBack  < (cfg?.backNearDist ?? 180);
  const nearAnyWall  = nearSideWall || nearBackWall;
  if(cfg.ballZ?.enabled && !(state.zGateGrace>0)){
    const maxReach0 = (cfg.ballZ.hitZ?.maxReach ?? 280);
    let maxReach = nearAnyWall ? (maxReach0 * 1.08) : maxReach0; // +8% allowance near walls
    if (safeWindowRescue) maxReach *= 1.24;
    if (emergencySecondBounce) maxReach *= 1.38;
    if (state.ball.z > maxReach) {
      try {
        perception(pid, "zTooHigh", state.ball.z, 0.9);
        trackDecision(pid, "tactical", { primary: "skip:too-high", factors:[{factor:"z",weight:1,value:state.ball.z}] , urgency:0.3, risk:0.1 }, 0.8);
      } catch(_){}
      events && events.push({ type:'hit_skip', reason:'zTooHigh', z: state.ball.z, maxReach });
      if (failModeEnabled) noteFailDiag(state, pl.team, 'skip', 'zTooHigh', { z: state.ball.z, maxReach });
      return;
    }
  }

  const toTop = idx >= 2;
  const shotCtx = buildShotContext(state, cfg, pl, idx, failCtx, callCtx, rallyCount);
  // NOTE: footwork-based let-bounce heuristics temporarily disabled to avoid skipping every volley
  let decisionPack = chooseSmartShot(shotCtx);
  let shot = decisionPack.shot;
  let basePlan = decisionPack.plan;
  shot = adjustShotForFailMode(shot, failCtx);
  if (shot !== decisionPack.shot){
    basePlan = computeShotPlan(shot, shotCtx, { jitter: false });
  }
  const toggles = cfg?.shotToggles || null;
  if (toggles && Object.prototype.hasOwnProperty.call(toggles, shot) && toggles[shot] === false){
    const candidateFallback = decisionPack.candidates?.find(c => toggles[c.shot] !== false);
    if (candidateFallback){
      shot = candidateFallback.shot;
      basePlan = candidateFallback.plan;
    } else {
      const defaultShot = (function(){
        for (const alt of SHOT_TYPES){
          if (!toggles || toggles[alt] !== false) return alt;
        }
        return 'cross';
      })();
      shot = defaultShot;
      basePlan = computeShotPlan(defaultShot, shotCtx, { jitter: false });
    }
  }
  if (rallyCount < 4 && !callCtx){
    if (shot === 'line' && Math.random() < 0.65) shot = 'cross';
    if ((shot === 'smash' || shot === 'kickSmash') && Math.random() < 0.8) shot = 'bandeja';
    if (shot === 'drop' && Math.random() < 0.55) shot = 'chiquita';
    if (shot === 'lob' && Math.random() < 0.2) shot = 'cross';
    basePlan = computeShotPlan(shot, shotCtx, { jitter: false });
  }
  // Log why this shot was chosen
  {
    const v2in = (B.vx||0)*(B.vx||0) + (B.vy||0)*(B.vy||0);
    const explain = {
      side: pl?.side,
      team: pl?.team,
      distNet: shotCtx.distNet,
      v2in,
      z: cfg.ballZ?.enabled ? shotCtx.z : undefined,
      nearBackZone: shotCtx.nearBackZone,
      deepThreat: shotCtx.deepThreat,
      goingDeep: shotCtx.goingDeep,
      tBack: shotCtx.tBack,
      fatigue: shotCtx.fatigue,
      pressure: shotCtx.pressure,
      coverageLead: basePlan?.metadata?.coverageLead,
      failMode: failCtx ? { safeWindow: failCtx.safeWindow, teamHits: failCtx.teamHits, oppHits: failCtx.oppHits } : undefined
    };
    explain.style = shotCtx.style;
    explain.motion = shotCtx.motion ? {
      readiness: +shotCtx.motion.readiness.toFixed(3),
      timeToAdjust: +shotCtx.motion.timeToAdjust.toFixed(3),
      ballApproach: +shotCtx.motion.ballApproachTime.toFixed(3)
    } : undefined;
    if (decisionPack?.candidates?.length){
      explain.candidates = decisionPack.candidates.slice(0, 4).map(c => ({
        shot: c.shot,
        score: +c.score.toFixed(3),
        coverage: +(c.plan?.metadata?.coverageLead ?? 0).toFixed(3)
      }));
    }
    if (basePlan?.metadata?.rollout){
      explain.rollout = {
        ev: +basePlan.metadata.rollout.expectedValue.toFixed(3),
        intercept: +basePlan.metadata.rollout.interceptMargin.toFixed(3),
        depth: +basePlan.metadata.rollout.depthScore.toFixed(2)
      };
    }
    decision(state, "chooseSmartShot", { chosen: shot, explain });
  }
  // Decision tracker for shot selection
  try {
    const B2 = state.ball || {};
    const z2 = cfg.ballZ?.enabled ? shotCtx.z : undefined;
    const v2in2 = (B2.vx||0)*(B2.vx||0) + (B2.vy||0)*(B2.vy||0);
    const factors = [
      { factor:"distNet", weight:0.35, value: shotCtx.distNet },
      { factor:"v2in",    weight:0.25, value: v2in2 },
      { factor:"z",       weight:0.20, value: z2 },
      { factor:"nearBack",weight:0.20, value: shotCtx.nearBackZone },
      { factor:"goingDeep", weight:0.15, value: !!shotCtx.goingDeep },
      { factor:"tBack(ms)", weight:0.30, value: Math.round((shotCtx.tBack ?? Infinity)*1000) },
      { factor:"coverageLead", weight:0.25, value: +(basePlan?.metadata?.coverageLead ?? 0).toFixed(3) }
    ];
    if (failCtx){
      factors.push({ factor:"failHits", weight:0.20, value: { ours: failCtx.teamHits, opp: failCtx.oppHits, safe: failCtx.safeWindow } });
    }
    if (shotCtx.fatigue){
      factors.push({ factor:"fatigue", weight:0.18, value: +shotCtx.fatigue.toFixed(2) });
    }
    intention(pid, `prepare:${shot}`, 0.8, 'immediate');
    trackDecision(pid, "tactical", {
      primary: `choose:${shot}`,
      factors,
      urgency: Math.min(1, (v2in2**0.5)/16),
      risk: shot==="smash" ? 0.55 : (shot==="lob"?0.35:0.40)
    }, 0.65);
  } catch(_){}

  // Assign a vertical spin (top/back) according to shot type
  {
    const topSpinProfilesMap = cfg.topSpinProfiles || {};
    const rng = (a,b)=> a + (b-a)*(Math.random());
    const prof = topSpinProfilesMap[shot];
    if (Array.isArray(prof) && prof.length===2){ state.ball.topSpin = rng(prof[0], prof[1]); }
    else { state.ball.topSpin = 0; }
  }

  // Update simple team tactics based on shot outcome
  if(!state.tactic) state.tactic = { top: 'defend', bottom: 'defend' };
  if(shot === 'lob'){ state.tactic[pl.team] = 'attack'; state.tactic[opponentTeam] = 'defend'; }
  else if(shot === 'drop' || shot === 'chiquita'){ state.tactic[pl.team] = 'defend'; state.tactic[opponentTeam] = 'attack'; }
  else if(shot === 'smash'){ state.tactic[pl.team] = 'attack'; }
  else if ((shot === 'cross' || shot === 'line') && (basePlan?.metadata?.coverageLead ?? 0) > 0.35){
    state.tactic[pl.team] = 'attack';
  }

  // Intention log for tactical posture
  try {
    const posture = state.tactic[pl.team];
    intention(pid, `posture:${posture}`, posture==="attack"?0.8:0.6, "next-rally-phase");
  } catch(_){}

  // Z guard 2: enforce realistic hit windows per shot type, unless grace is active
  if(cfg.ballZ?.enabled && !(state.zGateGrace>0)){
    const z = state.ball.z || 0; const H = cfg.ballZ.hitZ || {};
    const within = (min,max)=> (z >= (min??-Infinity) && z <= (max??Infinity));
    // Contextual relaxation: near the net we allow slightly wider windows
    const nearNetBall = Math.abs((state.ball?.y||0) - (cfg.netY||0)) < ((cfg.netZone||260)*0.6);
    let volleyMax = (H.volleyMax ?? 95);
    let overheadMin = (H.overheadMin ?? 110), overheadMax = (H.overheadMax ?? 230);
    let smashMin = (H.smashMin ?? 150), smashMax = (H.smashMax ?? 360);
    if (nearNetBall) {
      volleyMax   *= 1.10;    // +10% allowance for volleys close to net
      overheadMin *= 0.95;    // -5% lower bound for overhead touch
      overheadMax *= 1.05;    // +5% upper bound for overhead touch
      smashMin    *= 0.95;    // smidge earlier smash
      // keep smashMax as-is to avoid unrealistic very high contacts
    }
    // Additional relaxation near side/back walls to enable glass challenges
    if (nearAnyWall) {
      volleyMax   *= 1.18;    // allow higher volleys off glass
      overheadMin *= 0.92;    // a bit earlier overhead
      overheadMax *= 1.10;    // slightly higher overhead range
      smashMin    *= 0.92;    // slightly earlier smash near wall
    }
    if(shot==='lob' || shot==='drop' || shot==='cross' || shot==='line'){
      if(!within(0, volleyMax) && !safeWindowRescue && !emergencySecondBounce) {
        try { trackDecision(pid, "tactical", { primary: "skip:bad-z:volley-window" }, 0.8); } catch(_){}
        events && events.push({ type:'hit_skip', reason:'volleyWindow', z: state.ball.z, volleyMax });
        if (failModeEnabled) noteFailDiag(state, pl.team, 'skip', 'volleyWindow', { z: state.ball.z, volleyMax });
        return;
      } // too high for a clean volley/ground touch
    } else if(shot==='bandeja' || shot==='vibora'){
      if(!within(overheadMin, overheadMax) && !safeWindowRescue && !emergencySecondBounce) {
        try { trackDecision(pid, "tactical", { primary: "skip:bad-z:overhead-window" }, 0.8); } catch(_){}
        events && events.push({ type:'hit_skip', reason:'overheadWindow', z: state.ball.z, overheadMin, overheadMax });
        if (failModeEnabled) noteFailDiag(state, pl.team, 'skip', 'overheadWindow', { z: state.ball.z, overheadMin, overheadMax });
        return;
      } // needs medium-high ball
    } else if(shot==='smash'){
      if(!within(smashMin, smashMax) && !safeWindowRescue && !emergencySecondBounce) {
        try { trackDecision(pid, "tactical", { primary: "skip:bad-z:smash-window" }, 0.8); } catch(_){}
        events && events.push({ type:'hit_skip', reason:'smashWindow', z: state.ball.z, smashMin, smashMax });
        if (failModeEnabled) noteFailDiag(state, pl.team, 'skip', 'smashWindow', { z: state.ball.z, smashMin, smashMax });
        return;
      } // slightly wider smash window
    }
  }

  // HUMAN HUD label (kept for compatibility)
  const onVolley = (shot==='cross' || shot==='line') && !state.sideContactSinceNet[pl.team];
  const shotName = (
    shot==='smash'   ? 'Смэш' :
    shot==='bandeja' ? 'Бандеха' :
    shot==='vibora'  ? 'Вибора' :
    shot==='lob'     ? 'Свеча' :
    shot==='drop'    ? 'Дроп' :
    shot==='cross'   ? (onVolley ? 'Удар с лёта (диагональ)' : 'Удар по отскоку (диагональ)') :
    shot==='line'    ? (onVolley ? 'Удар с лёта (по линии)'  : 'Удар по отскоку (по линии)') :
                   'Удар'
  );

  const executionPlan = computeShotPlan(shot, shotCtx, { jitter: true, variant: basePlan?.metadata?.bestVariant });
  if (!executionPlan) return;
  if (!nextCall && executionPlan.nextCall) nextCall = { ...executionPlan.nextCall };
  if (basePlan?.metadata?.rollout){
    updateShotLearning(state, pl.team, shot, {
      expectedValue: basePlan.metadata.rollout.expectedValue,
      coverage: basePlan.metadata.rollout.coverageLead,
      depth: basePlan.metadata.rollout.depthScore,
      intercept: basePlan.metadata.rollout.interceptMargin,
      pressure: shotCtx.pressure ? 1 : 0
    });
  }

  // Capture incoming ball vector BEFORE we overwrite it with our shot
  const preVx = B.vx, preVy = B.vy;
  // Tempo-based spin: faster tangential incoming + bigger slice angle => more spin
  const rA = (pl.racketA||0); const nx = Math.cos(rA), ny = Math.sin(rA); const tx = -ny, ty = nx;
  const vTan = preVx*tx + preVy*ty; let relIn = Math.atan2(preVy, preVx) - rA; while(relIn>Math.PI) relIn-=2*Math.PI; while(relIn<-Math.PI) relIn+=2*Math.PI;
  const tempoSpinRaw = (cfg.spinTempoK||0) * (vTan/12) * Math.sin(relIn);
  const tempoSpin = tempoSpinRaw * (1 - shotCtx.fatigue * 0.35);

  // Aim selection driven by precomputed plan
  let prof = executionPlan.profile || getShotProfile(cfg, shot) || { spMul:1, spin:[0,0], side:false, aimBiasY:0 };
  let aimX = executionPlan.aimX;
  let aimY = executionPlan.aimY;
  let spMul = executionPlan.spMul ?? 1.0;

  {
    const dx = aimX - B.x;
    const dy = aimY - B.y;
    const distXY = Math.hypot(dx, dy) || 1;
    const dirX = dx / distXY;
    const dirY = dy / distXY;
    const plVx = safeNumber(pl.vx, 0);
    const plVy = safeNumber(pl.vy, 0);
    const speedEstimate = Math.max(0.1, calcPlayerSpeedEstimate(pl, cfg));
    const along = (plVx * dirX + plVy * dirY) / speedEstimate;
    const lateral = (plVx * -dirY + plVy * dirX) / speedEstimate;
    const fatiguePenalty = shotCtx.fatigue * (['smash','kickSmash'].includes(shot) ? 0.16 : 0.12);
    const staminaBonus = (shotCtx.stamina - 0.5) * 0.08;
    const approachBoost = clamp(along, -0.9, 0.9) * 0.20;
    const lateralPenalty = clamp(Math.abs(lateral) * 0.12, 0, 0.22);
    const pressurePenalty = shotCtx.pressure && ['smash','kickSmash','line'].includes(shot) ? 0.08 : 0;
    const movementScale = clamp(1 + approachBoost - lateralPenalty - fatiguePenalty + staminaBonus - pressurePenalty, 0.65, 1.35);
    spMul *= movementScale;
    executionPlan.metadata = executionPlan.metadata || {};
    executionPlan.metadata.movementScale = movementScale;
  }

  if (!nextCall){
    if (shot === 'lob'){
      const targetSide = aimX < shotCtx.midX ? 'left' : 'right';
      nextCall = { type:'cover_middle_net', payload:{ source:'lob_follow', press:true, targetSide }, duration:140 };
    } else if (shot === 'contrapared'){
      nextCall = { type:'cover_middle_net', payload:{ source:'contrapared_reset', anchor:'back' }, duration:120 };
    } else if (shot === 'smash' || shot === 'kickSmash'){
      const targetSide = aimX < shotCtx.midX ? 'left' : 'right';
      nextCall = { type:'cover_middle_net', payload:{ source:'overhead_press', targetSide }, duration:130 };
    } else if ((shot === 'cross' || shot === 'line') && (basePlan?.metadata?.coverageLead ?? 0) > 0.35){
      const targetSide = aimX < shotCtx.midX ? 'left' : 'right';
      nextCall = { type:'cover_middle_net', payload:{ source:'drive_press', targetSide }, duration:110 };
    }
  }

  // Special aim for overheads: keep within a safe landing box to avoid back glass
  if(shot==='smash' || shot==='bandeja' || shot==='vibora'){
    const baseCrossX = (pl.side==='L')? cfg.courtW*0.72 : cfg.courtW*0.28;
    const baseLineX  = (pl.side==='L')? cfg.courtW*0.28 : cfg.courtW*0.72;
    const pickX = (Math.random()<0.65 ? baseCrossX : baseLineX) + (Math.random()-0.5)*(shot==='smash'? 110: 90);
    aimX = clamp(pickX, 80, cfg.courtW-80);
    const padBack = 140; const padNet  = 180;
    const yMinTop = cfg.ballR + padBack; const yMaxTop = cfg.netY - padNet;
    const yMinBot = cfg.netY + padNet;  const yMaxBot = cfg.courtH - (cfg.ballR + padBack);
    let targY = toTop ? cfg.courtH*(0.18+Math.random()*0.03) : cfg.courtH*(0.82-Math.random()*0.03);
    targY = toTop ? clamp(targY, yMinTop, yMaxTop) : clamp(targY, yMinBot, yMaxBot);
    if (shot==='smash'){
      const k = 0.10 + Math.random()*0.08; const netY = cfg.netY; targY = targY + (netY - targY) * k;
    }
    aimY = targY;
  }

  // Apply profile speed multiplier and subtle vertical bias
  spMul *= (prof?.spMul || 1.0);
  if (rallyCount < 4 && !failCtx){
    spMul *= 0.94;
  }
  const baseSpMul = spMul;
  if (failCtx){
    if (failCtx.safeWindow){
      if (shot === 'lob'){
        const lobMul = cfg.failMode?.safeWindowLobSpeedMul ?? 1.08;
        const lobMin = cfg.failMode?.safeWindowLobMinMul ?? 0.95;
        spMul = Math.max(baseSpMul * lobMul, baseSpMul * lobMin);
      } else {
        spMul *= failCtx.speedMul ?? (cfg.failMode?.safeWindowSpeedMul ?? 0.9);
      }
    } else if (!failCtx.allowHighRisk){
      spMul *= Math.min(1, (failCtx.speedMul ?? 0.94));
    }
  }
  if (rallyCount < 4 && !failCtx){
    spMul *= 0.94;
  }
  let powerBoost = 1;
  {
    const powerCfg = cfg.shotPower || {};
    const backBoost = powerCfg.glassBoost ?? 1.18;
    const sideBoost = powerCfg.sideGlassBoost ?? 1.12;
    const floorBoost = powerCfg.floorBoost ?? 1.10;
    const shotAllowsBoost = !['lob'].includes(shot);
    if (shotAllowsBoost){
      if (fromBackGlass){
        spMul *= backBoost;
        powerBoost = Math.max(powerBoost, backBoost);
      } else if (fromSideGlass){
        spMul *= sideBoost;
        powerBoost = Math.max(powerBoost, sideBoost);
      }
      if (afterFirstBounce && !['drop'].includes(shot)){
        spMul *= floorBoost;
        powerBoost = Math.max(powerBoost, floorBoost);
      }
    }
  }
  aimY += (prof?.aimBiasY || 0) * (toTop? -cfg.courtH : cfg.courtH) * 0.02;
  if (failCtx && failCtx.safeWindow){
    if (shot === 'lob'){
      const netY = cfg.netY ?? ((cfg.courtH ?? 2000) * 0.5);
      const depth = cfg.failMode?.safeWindowLobDepth ?? 240;
      if (pl.team === 'top'){
        aimY = Math.max(aimY, netY + depth);
      } else {
        aimY = Math.min(aimY, netY - depth);
      }
    } else {
      const centerX = (cfg.courtW ?? 1000) * 0.5;
      aimX += (centerX - aimX) * 0.18;
      const safeYBias = (pl.team === 'top' ? -1 : 1) * 18;
      aimY += safeYBias;
    }
  }

  // Commit velocity
  if (contactSnap){
    const snapDx = (contactSnap.x || 0) - (B.x || 0);
    const snapDy = (contactSnap.y || 0) - (B.y || 0);
    const snapDist = Math.hypot(snapDx, snapDy);
    const maxSnap = emergencySecondBounce ? 42 : 26;
    if (snapDist > maxSnap && snapDist > 1e-6){
      const k = maxSnap / snapDist;
      B.x = (B.x || 0) + snapDx * k;
      B.y = (B.y || 0) + snapDy * k;
    } else {
      B.x = contactSnap.x;
      B.y = contactSnap.y;
    }
  }
  const dx=aimX-B.x, dy=aimY-B.y, L=Math.hypot(dx,dy)||1; const sp=(cfg.baseBallSpeed + cfg.hitBoost*(0.8+Math.random()*0.3))*cfg.ballSpeedMul*spMul;
  B.vx=(dx/L)*sp; let vy=(dy/L)*sp; if(Math.abs(vy)<cfg.minVyAfterHit) vy=Math.sign(vy||(toTop?-1:1))*cfg.minVyAfterHit; B.vy=vy;

  // micro sweet-spot: small loss if contact is near the rim (no spin/jitter changes)
  {
    const rx = Math.cos(pl.racketA||0), ry = Math.sin(pl.racketA||0);
    const hx = pl.x + rx*cfg.playerR*cfg.racket.offset, hy = pl.y + ry*cfg.playerR*cfg.racket.offset;
    const rDist = Math.hypot(B.x - hx, B.y - hy);
    const rimLoss = (rDist > (cfg.playerR*cfg.racket.headRRatio)*0.70) ? 0.96 : 1.0;
    B.vx *= rimLoss; B.vy *= rimLoss;
  }

  // Pseudo-Z: set vz per shot
  if(cfg.ballZ?.enabled){
    const topSpinVal = safeNumber(state.ball?.topSpin, 0);
    const profileMap = {
      lob:          { mean: 1035, sigma: 58, min: 900, max: 1180, spinK: 140 },
      bandeja:      { mean: 730,  sigma: 42, min: 600, max: 860,  spinK: 90  },
      vibora:       { mean: 690,  sigma: 46, min: 560, max: 840,  spinK: 80  },
      smash:        { mean: 620,  sigma: 44, min: 520, max: 760,  spinK: 70  },
      kickSmash:    { mean: 700,  sigma: 50, min: 580, max: 820,  spinK: 85  },
      drop:         { mean: 660,  sigma: 38, min: 540, max: 760,  spinK: 60  },
      chiquita:     { mean: 655,  sigma: 40, min: 520, max: 760,  spinK: 62  },
      contrapared:  { mean: 610,  sigma: 42, min: 500, max: 740,  spinK: 65  },
      volley:       { mean: 600,  sigma: 36, min: 500, max: 720,  spinK: 55  }
    };
    const key = shot === 'drop' ? 'drop' :
                shot === 'chiquita' ? 'chiquita' :
                ((shot === 'cross' || shot === 'line') ? 'volley' : shot);
    const vzProfile = profileMap[key] || profileMap.volley;
    const spinBias = clamp(topSpinVal, -0.6, 0.6) * (vzProfile.spinK || 60);
    const fatigueStretch = 1 + shotCtx.fatigue * 0.25;
    const sigma = vzProfile.sigma * fatigueStretch * (1 + Math.min(0.4, Math.abs(topSpinVal) * 0.35));
    const mean = vzProfile.mean - spinBias;
    B.vz = sampleGaussian(mean, sigma, vzProfile.min, vzProfile.max);
  }

  // Side/top spin: lateral model
  let addSpin = 0; if(prof){ const [s0,s1] = prof.spin; const r = Math.random(); addSpin = s0 + (s1 - s0) * r; addSpin *= (prof.side ? (pl.side==='L' ? 1 : -1) : 0.3); }
  B.spin = clamp((B.spin||0) + addSpin + tempoSpin, -2.5, 2.5);

  // Human-like jitter (rim-aware)
  const baseSkill = getPlayerSkillProfile(pl, cfg);
  const fatigueScale = 1 + shotCtx.fatigue * 0.65;
  const pressureScale = shotCtx.pressure ? 1.15 : 1.0;
  const movementScale = executionPlan?.metadata?.movementScale || 1.0;
  const movementPenalty = movementScale < 1 ? (1 + (1 - movementScale) * 0.6) : 1;
  const aimStdRad = safeNumber(baseSkill.aimStdDeg, 2.0) * fatigueScale * pressureScale * movementPenalty * Math.PI/180;
  const speedJitter = safeNumber(baseSkill.speedJitter, 0.05) * (1 + shotCtx.fatigue * 0.45) * movementPenalty;
  const spinJitter = safeNumber(baseSkill.spinJitter, 0.10) * (1 + Math.min(0.5, Math.abs(state.ball?.topSpin || 0) * 0.35));
  const ang = Math.atan2(B.vy, B.vx); const len = Math.hypot(B.vx, B.vy) || 1;
  let rimK = 1.0; {
    const rx = Math.cos(pl.racketA||0), ry = Math.sin(pl.racketA||0); const hx = pl.x + rx*cfg.playerR*cfg.racket.offset, hy = pl.y + ry*cfg.playerR*cfg.racket.offset;
    const rDist = Math.hypot(B.x - hx, B.y - hy); const rimR  = (cfg.playerR*cfg.racket.headRRatio) * 0.85;
    const rimness = clamp((rDist - rimR) / (rimR*0.35), 0, 1); rimK = 1 + 0.4*rimness;
  }
  const boostTame = powerBoost > 1 ? (1 / (0.65 + 0.35*Math.min(powerBoost, 1.6))) : 1;
  const speedTame = powerBoost > 1 ? (0.55 + 0.45/Math.min(powerBoost, 1.6)) : 1;
  const jitterAng = ((Math.random()*2-1) * aimStdRad) * rimK * boostTame;
  const jitterSpd = 1 + ((Math.random()*2-1) * speedJitter) * (0.7 + 0.3*rimK) * speedTame;
  const newAng = ang + jitterAng; const newLen = Math.max(0.01, len * jitterSpd);
  B.vx = Math.cos(newAng) * newLen; B.vy = Math.sin(newAng) * newLen; B.spin *= (1 + ((Math.random()*2-1) * spinJitter));

  // Extra spin from racket-face angle
  const relA = Math.atan2(B.vy, B.vx) - (pl.racketA||0); let a=relA; while(a>Math.PI) a-=2*Math.PI; while(a<-Math.PI) a+=2*Math.PI;
  B.spin = clamp((B.spin||0) + Math.sin(a)*0.5, -2.0, 2.0);

  // Net clearance assist: lift vz if the arc would clip the net plane
  (function ensureNetClearance(){
    if (!(cfg?.ballZ?.enabled && cfg?.net)) return;
    const netY = Number.isFinite(cfg.netY) ? cfg.netY : ((cfg.courtH ?? 2000) * 0.5);
    const vy = B.vy || 0;
    if (!vy) return;
    const towardNet = (vy < 0 && B.y > netY) || (vy > 0 && B.y < netY);
    if (!towardNet) return;
    const gZ = cfg.ballZ.g ?? -980;
    const ticksToNet = Math.abs((netY - B.y) / Math.max(1e-6, Math.abs(vy)));
    const dt = 1/60; // default sim tick
    const tCross = ticksToNet * dt;
    const cx = (cfg.courtW ?? 1000) * 0.5;
    const xNorm = Math.abs(B.x - cx) / Math.max(1, cx);
    const hC = cfg.net.heightCenter ?? 88;
    const hS = cfg.net.heightSide   ?? 92;
    const netH = hC + (hS - hC) * (xNorm * xNorm);
    const margin = (cfg.net.clearanceMargin ?? 8);
    const z0 = Number.isFinite(B.z) ? B.z : 0;
    const vz0 = Number.isFinite(B.vz) ? B.vz : 0;
    const zAtNet = z0 + vz0 * tCross + 0.5 * gZ * tCross * tCross;
    const need = netH + margin;
    if (zAtNet < need){
      const vzMin = (need - z0 - 0.5 * gZ * tCross * tCross) / Math.max(1e-6, tCross);
      B.vz = Math.max(vz0, vzMin);
    }
  })();

  // Log the final applied shot parameters
  decision(state, "applyShot", {
    shot,
    aimX, aimY,
    spMul,
    topSpin: state.ball?.topSpin,
    spin: B.spin,
    failMode: failCtx ? { safeWindow: failCtx.safeWindow, teamHits: failCtx.teamHits, oppHits: failCtx.oppHits } : undefined
  });

  // Decision tracker for final shot application
  try {
    intention(pid, `hit:${shot}`, 0.9, 'immediate');
    trackDecision(pid, "tactical", {
      primary: `apply:${shot}`,
      factors: [ { factor:"aim", weight:1, value:{ x: Math.round(aimX), y: Math.round(aimY) } } ],
      urgency: 0.7,
      risk: shot==="smash"?0.6:0.4
    }, 0.85);
  } catch(_){}

  // Locks & events
  if(state.touchCounts){ state.touchCounts[pl.team] = 1; }
  if (failModeEnabled){
    state.failDiag = state.failDiag || { blocks: {}, skips: {}, lastFailure: null, lastSuccess: null };
    state.failDiag.lastSuccess = {
      team: pl.team,
      shot,
      t: state.t ?? 0,
      x: B.x,
      y: B.y,
      bounceCount: (state.groundBounces?.[pl.team] || 0)
    };
  }
  state.lockTeam = pl.team; state.ballHitFlash=24; B.hitCooldown=12;
  // Remember last shot for wall physics (e.g., kickSmash → Por Tres)
  try { state.ball.lastShot = shot; state.lastShotType = shot; } catch(_){}
  events.push({type:'hit', shot, team: pl.team, pan: Math.max(-1, Math.min(1, (B.x / cfg.courtW)*2 - 1)), y:B.y});
  if (failCtx){
    state.failModeHits = state.failModeHits || { top:0, bottom:0 };
    state.failModeHits[pl.team] = (state.failModeHits[pl.team] || 0) + 1;
  }
  if (shot === 'contrapared'){
    if (state.glassChaseTarget) state.glassChaseTarget[pl.team] = null;
    if (state.forceChaseCurrent && state.forceChaseCurrent[pl.team]){
      state.forceChaseCurrent[pl.team] = Math.min(state.forceChaseCurrent[pl.team], 0.25);
    }
  }
  state.rallyHitCount = rallyCount + 1;
  if (!nextCall && callCtx){
    if (callCtx.type === 'mine_up' || callCtx.type === 'both_up'){
      nextCall = { type:'cover_middle_net', payload:{ source:callCtx.type, targetSide: (pl.side === 'L' ? 'right' : 'left') }, duration:120 };
    } else if (callCtx.type === 'both_down'){
      nextCall = { type:'cover_middle_net', payload:{ source:'defend' }, duration:110 };
    } else if (callCtx.type === 'lob_escape'){
      nextCall = { type:'cover_middle_net', payload:{ source:'escape' }, duration:100 };
    }
  }
  if (!nextCall && (basePlan?.metadata?.coverageLead ?? 0) < -0.28){
    nextCall = { type:'cover_middle_net', payload:{ source:'pressure_release', anchor:'back' }, duration:105 };
  }
  if (!nextCall && (basePlan?.metadata?.rollout?.interceptMargin ?? 1) < -0.05){
    nextCall = { type:'cover_middle_net', payload:{ source:'intercept_alert', anchor:'back' }, duration:120 };
  }
  if (callCtx && state.callout){
    const type = callCtx.type;
    if (['mine_up','both_up','both_down','lob_escape'].includes(type)){
      state.callout[pl.team] = null;
    }
  }
  if (nextCall){
    const duration = nextCall.duration ?? 100;
    setCallout(state, pl.team, nextCall.type, nextCall.payload, state.t ?? 0, duration);
  }

  // HUD banner
  if(!state.shotHUD) state.shotHUD = { text:"", team:null, timer:0 };
  state.shotHUD.text = shotName; state.shotHUD.team = pl.team; state.shotHUD.timer = 72;

  // Opponent reaction delay (human-like)
  const reactCfg = cfg.react || { base:0.20, netBonus:-0.04 };
  const nearNet = Math.abs(B.y - cfg.netY) < (cfg.netZone || 260);
  const coverageLead = Math.max(0, basePlan?.metadata?.coverageLead ?? 0);
  const coverageDelay = clamp(coverageLead * 0.06, -0.04, 0.12);
  const fatigueDelay = shotCtx.fatigue * 0.03;
  const tDelay = Math.max(0, (reactCfg.base || 0.2) + (nearNet ? (reactCfg.netBonus||0) : 0) + coverageDelay + fatigueDelay);
  if(toTop){ state.reactTop = Math.max(state.reactTop||0, tDelay); } else { state.reactBot = Math.max(state.reactBot||0, tDelay); }

  // Split-step bleed on receivers
  const recvTeam = toTop ? 'top' : 'bottom';
  const bleedT = cfg.split?.durationBleed ?? 0.12;
  const bleedK = cfg.split?.dampMax ?? 0.55;
  if(recvTeam==='top'){
    state.splitStepTop = Math.max(state.splitStepTop||0, bleedT);
    state.players[0].vx *= bleedK; state.players[0].vy *= bleedK;
    state.players[1].vx *= bleedK; state.players[1].vy *= bleedK;
  } else {
    state.splitStepBot = Math.max(state.splitStepBot||0, bleedT);
    state.players[2].vx *= bleedK; state.players[2].vy *= bleedK;
    state.players[3].vx *= bleedK; state.players[3].vy *= bleedK;
  }
}
