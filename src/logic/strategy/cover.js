// src/logic/strategy/cover.js
import { clamp, lerp } from "../../utils/math.js";
import { predictBallForward } from "../../ai/prediction/glass.js";
import { decisionTracker } from "../../ai/decision-tracking/DecisionTracker.js";

// ---- Safe helpers ----------------------------------------------------------
function safeNum(v, d){ return Number.isFinite(v) ? v : d; }
function safeCfg(cfg){
  return {
    courtW:     safeNum(cfg?.courtW, 1000),
    courtH:     safeNum(cfg?.courtH, 2000),
    netY:       safeNum(cfg?.netY, (safeNum(cfg?.courtH, 2000) * 0.5)),
    sideMargin: safeNum(cfg?.sideMargin, 40),
    playerR:    safeNum(cfg?.playerR, 22),
    laneBias:   cfg?.laneBias || { k: 0.18, crossSlack: 60, coolSec: 0.80 },
    decisions:  cfg?.decisions || {},
    ai:         cfg?.ai || {},
    attackNetOffset:  safeNum(cfg?.attackNetOffset, 50),
    neutralNetOffset: safeNum(cfg?.neutralNetOffset, 310),
    defendNetOffset:  safeNum(cfg?.defendNetOffset, 210)
  };
}

// Локальная копия tacticBlendOffsetFor, чтобы не плодить зависимости.
function tacticBlendOffsetFor(team, state, cfg){
  const ta = (state.tacticAlpha && typeof state.tacticAlpha[team] === 'number') ? state.tacticAlpha[team] : 0;
  const offA = safeNum(cfg.attackNetOffset, 50);
  const offN = safeNum(cfg.neutralNetOffset, 310);
  const offD = safeNum(cfg.defendNetOffset, 210);
  if (ta <= 0.5){
    const k = ta / 0.5; // 0..1, D→N
    return offD + (offN - offD) * k;
  } else {
    const k = (ta - 0.5) / 0.5; // 0..1, N→A
    return offN + (offA - offN) * k;
  }
}

// Вычисляет структурную позицию cover-игрока (Y по тактике, X — к центру, со своей половиной)
export function calculateCoverPosition(topSide, B, hunter, cover, cfg, state){
  // Guards
  if (!cfg || !state || !cover || !hunter) return null;
  const CFG = safeCfg(cfg);
  const midX = CFG.courtW * 0.5;
  const teamSide = topSide ? 'top' : 'bottom';
  const coverId = cover?.id || cover?.label || cover?.name || cover?.side || `${teamSide}-cover`;
  const weHaveBall = state.lastHitterTeam === teamSide;

  // blended offset из defend↔neutral↔attack по tacticAlpha
  let netOff = tacticBlendOffsetFor(teamSide, state, CFG);

  // Лёгкий троттл на перцепции
  try {
    const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    if (!state._lastNetOffLogTs || (now - state._lastNetOffLogTs) > 300) {
      decisionTracker.trackPerception(teamSide, "netOffset", netOff, 0.5);
      state._lastNetOffLogTs = now;
    }
  } catch(_){/*noop*/}

  // ранний сдвиг глубже при высоком риске лоба (сверх blended)
  const pred = (typeof predictBallForward === 'function') ? predictBallForward(B || state.ball || {}, cfg, 0.30) : null;
  const vyRef = Number.isFinite(pred?.vy) ? pred.vy : (Number.isFinite(B?.vy) ? B.vy : 0);
  const fFloat = 1 - clamp(Math.abs(vyRef)/9.0, 0, 1);
  const farFromNet = topSide ? ((B?.y ?? state.ball?.y ?? CFG.netY) < CFG.netY - 240)
                              : ((B?.y ?? state.ball?.y ?? CFG.netY) > CFG.netY + 240);
  const LRsrc = CFG?.ai?.decisions?.lobRisk || { base:0.45, floatK:0.25, farFromNetK:0.15, vulnK:0.35 };
  const baseRisk = safeNum(LRsrc.base,0.45) + safeNum(LRsrc.floatK,0.25)*fFloat + safeNum(LRsrc.farFromNetK,0.15)*(farFromNet?1:0);
  const lobRisk = clamp(baseRisk, 0, 1);
  try { decisionTracker.trackPerception(teamSide, "lobRisk", lobRisk, 0.7); } catch(_){/*noop*/}
  if (lobRisk > 0.6 && !weHaveBall) {
    netOff = Math.max(netOff, safeNum(CFG.defendNetOffset,210) + 120);
    try { decisionTracker.trackDecision(teamSide, "tactical", { primary: "depth+ due lob", factors:[{factor:"lobRisk",weight:1,value:+lobRisk.toFixed(2)}] }, 0.7); } catch(_){/*noop*/}
  }

  // Бонус к глубине: если охотник сильно уходит в край, cover становится чуть глубже
  {
    const left  = CFG.sideMargin + CFG.playerR;
    const right = CFG.courtW    - (CFG.sideMargin + CFG.playerR);
    const sideSpan = Math.max(1, (right - left) * 0.5);
    const dxH = Number.isFinite(hunter.x) ? Math.abs(hunter.x - midX) / sideSpan : 0; // 0..1
    const deepBonus = 80 * dxH; // до ~80 см глубже при сильном уходе в угол
    netOff = clamp(netOff + deepBonus, 0, 600);
    try { if (deepBonus > 1) decisionTracker.trackDecision(teamSide, "positioning", { primary: "cover:deepBonus", factors:[{factor:"dxH",weight:1,value:dxH}] }, 0.6); } catch(_){/*noop*/}
  }
  let cy = topSide ? (CFG.netY - netOff) : (CFG.netY + netOff);

  // X — динамический сдвиг к центру: чем дальше охотник в сторону, тем сильнее тянем cover к midX
  let cx = Number.isFinite(cover.x) ? cover.x : midX;
  {
    const left  = CFG.sideMargin + CFG.playerR;
    const right = CFG.courtW    - (CFG.sideMargin + CFG.playerR);
    const sideSpan = Math.max(1, (right - left) * 0.5);
    const dxH = Number.isFinite(hunter.x) ? Math.abs(hunter.x - midX) / sideSpan : 0; // 0..1
    const baseK = 0.40;        // базовая сила притяжения к центру
    const extraK = 0.25 * dxH; // добавка до +0.25 при сильном уходе охотника в край
    const k = clamp(baseK + extraK, 0, 1);
    cx = lerp(cx, midX, k);
    try { decisionTracker.trackDecision(coverId, "positioning", { primary: "cover:pullToMid", factors:[{factor:"k",weight:1,value:k}] }, 0.6); } catch(_){/*noop*/}
  }

  // Если мяч у соперников и они глубоко, расширяем диапазон: cover держит половину шире
  const ballY = Number.isFinite(B?.y) ? B.y : state.ball?.y;
  const ballDeepOnUs = topSide ? (ballY != null && ballY < CFG.netY - 260) : (ballY != null && ballY > CFG.netY + 260);
  if (!weHaveBall && ballDeepOnUs){
    const expand = (CFG.coverage?.minSepX ?? 220) * 0.35;
    if (cover.side === 'L') cx = Math.min(cx, midX - expand);
    if (cover.side === 'R') cx = Math.max(cx, midX + expand);
    cy = topSide ? Math.min(cy, CFG.netY - (CFG.defendNetOffset ?? 210) - 40)
                 : Math.max(cy, CFG.netY + (CFG.defendNetOffset ?? 210) + 40);
  }

  // If pair-link quality is suffering, softly nudge cover toward the structural mid
  const linkQ = state?._pairLinkQuality?.[teamSide]?.quality;
  if (Number.isFinite(linkQ)) {
    const pull = clamp(1 - linkQ, 0, 1);
    if (pull > 0) {
      cx = lerp(cx, midX, 0.22 * pull);
      // Sit a touch closer to hunter (shallower) when link is poor to tighten the seam
      const shallowBias = (CFG.defendNetOffset ?? 210) * 0.35 * pull;
      cy = topSide ? Math.min(cy, (CFG.netY - Math.max(60, shallowBias)))
                   : Math.max(cy, (CFG.netY + Math.max(60, shallowBias)));
    }
    cover._linkQuality = linkQ;
  }

  // держим свою половину
  try { decisionTracker.trackIntention(coverId, "keep-half", 0.7, "rally"); } catch(_){/*noop*/}
  const slack = (CFG.laneBias?.crossSlack) ?? 70;
  if (cover.side==='L' && cx > midX - slack) cx = midX - slack;
  if (cover.side==='R' && cx < midX + slack) cx = midX + slack;

  // Границы корта и высоты цели
  const left  = CFG.sideMargin + CFG.playerR;
  const right = CFG.courtW - (CFG.sideMargin + CFG.playerR);
  cx = clamp(cx, left, right);
  cy = clamp(cy, CFG.playerR, CFG.courtH - CFG.playerR);

  // Троттлим лог цели, чтобы HUD не спамился
  try {
    const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    if (!cover._lastCoverTargetTs || (now - cover._lastCoverTargetTs) > 180) {
      decisionTracker.trackDecision(coverId, "positioning", { primary: "cover:target", factors:[{factor:"cx,cy",weight:1,value:{ x: Math.round(cx), y: Math.round(cy) }}] }, 0.7);
      cover._lastCoverTargetTs = now;
    }
  } catch(_){/*noop*/}

  return {cx, cy};
}

// --- Lane & midline discipline helpers (extracted from monolith) ---
export function laneDisciplineAdjust(hx,hy,cx,cy, topSide, cfg, isTopBall, hunter, cover, B){
  const CFG = safeCfg(cfg);
  const teamSideLD = topSide ? 'top' : 'bottom';
  const pidH = (hunter?.id || hunter?.label || hunter?.name || hunter?.side || `${teamSideLD}-H`);
  const pidC = (cover?.id  || cover?.label  || cover?.name  || cover?.side  || `${teamSideLD}-C`);
  const mid = CFG.courtW * 0.5;
  const lb = CFG.laneBias || { k: 0.18, crossSlack: 60 };
  const slack = lb.crossSlack || 60;
  let kLane = lb.k || 0.18;
  const anchorL = mid - slack - 60; // soft anchor inside the left half
  const anchorR = mid + slack + 60; // soft anchor inside the right half

  // Urgent cross conditions: ball near a side or moving fast laterally → relax lane tugging
  // Also treat short ETA-to-floor as urgent so receivers don't just "watch" central drops
  const nearDist = (CFG?.ai?.sideNearDist ?? 140);
  const bx = Number.isFinite(B?.x) ? B.x : mid;
  const vx = Number.isFinite(B?.vx) ? B.vx : 0;
  const etaF = Number.isFinite(B?.etaToFloor) ? B.etaToFloor : Number.POSITIVE_INFINITY;
  const etaUrgent = etaF < (CFG?.decisions?.defense?.prepInterceptEtaS ?? 0.70);
  const nearLeft  = bx < (CFG.sideMargin + CFG.playerR + nearDist);
  const nearRight = bx > (CFG.courtW - (CFG.sideMargin + CFG.playerR + nearDist));
  const urgentCross = nearLeft || nearRight || (Math.abs(vx) > (CFG?.ai?.sideMinVx ?? 4.0)) || etaUrgent;
  if (urgentCross) kLane *= 0.25; // much softer pull to own halves

  // pull hunter and cover back toward their natural halves (relaxed when urgentCross)
  const tug = (x, anchor) => x*(1-kLane) + anchor*kLane;
  if (hunter && hunter.side === 'L' && hx > mid + slack) hx = tug(hx, anchorL);
  if (hunter && hunter.side === 'R' && hx < mid - slack) hx = tug(hx, anchorR);
  if (cover  && cover.side  === 'L' && cx > mid + slack)  cx = tug(cx, anchorL);
  if (cover  && cover.side  === 'R' && cx < mid - slack)  cx = tug(cx, anchorR);

  // If both ended up on the same side of mid, push cover back across mid within slack
  // Previous behaviour only triggered when both were already outside the slack band.
  // This extension handles the case when both targets sit inside the mid-corridor too
  // (typical "both watch the ball" case near the center).
  const bothLeft  = (hx <  mid - slack) && (cx <  mid - slack);
  const bothRight = (hx >  mid + slack) && (cx >  mid + slack);
  const bothLeftAny  = (hx <= mid) && (cx <= mid);
  const bothRightAny = (hx >= mid) && (cx >= mid);
  if (!urgentCross){
    if (bothLeft){ cx = Math.min(cx, mid - slack); }
    else if (bothRight){ cx = Math.max(cx, mid + slack); }
    else if (bothLeftAny){ cx = Math.min(cx, mid - slack); }
    else if (bothRightAny){ cx = Math.max(cx, mid + slack); }
  } else {
    // During urgent side plays, force split across halves for floor coverage
    if (bothLeft){ cx = Math.max(cx, mid + slack); }
    else if (bothRight){ cx = Math.min(cx, mid - slack); }
    else if (bothLeftAny){ cx = Math.max(cx, mid + slack); }
    else if (bothRightAny){ cx = Math.min(cx, mid - slack); }
  }

  // keep within side margins
  const left  = CFG.sideMargin + CFG.playerR;
  const right = CFG.courtW - (CFG.sideMargin + CFG.playerR);
  hx = clamp(hx, left, right);
  cx = clamp(cx, left, right);

  try {
    const changed = (Math.abs(hx-(hunter?.x ?? hx)) + Math.abs(cx-(cover?.x ?? cx))) > 0.5;
    const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    if (changed) {
      if (hunter && (!hunter._lastLaneLogTs || (now - hunter._lastLaneLogTs) > 250)) {
        decisionTracker.trackDecision(pidH, "positioning", { primary: "laneDiscipline" }, 0.65);
        hunter._lastLaneLogTs = now;
      }
      if (cover && (!cover._lastLaneLogTs || (now - cover._lastLaneLogTs) > 250)) {
        decisionTracker.trackDecision(pidC, "positioning", { primary: "laneDiscipline" }, 0.65);
        cover._lastLaneLogTs = now;
      }
    }
  } catch(_){/*noop*/}

  return {hx,hy,cx,cy};
}

export function midlineCooldownAdjust(hx,hy,cx,cy, opponentHasBallHF, cfg, hunter, cover, B){
  const CFG = safeCfg(cfg);
  const teamSideMC = hunter?.team || cover?.team || (opponentHasBallHF ? 'def' : 'atk');
  const pidHM = (hunter?.id || hunter?.label || hunter?.name || hunter?.side || `${teamSideMC}-H`);
  const pidCM = (cover?.id  || cover?.label  || cover?.name  || cover?.side  || `${teamSideMC}-C`);

  // When opponents have the ball on our half, discourage both teammates from crossing mid repeatedly.
  // We use a short per-player cooldown `midCD` that also decays in the main step loop.
  const mid = CFG.courtW * 0.5;
  const slack = (CFG.laneBias?.crossSlack) ?? 70;
  const cool = (CFG.laneBias?.coolSec) ?? 0.80; // seconds to hold before allowing another cross

  const markCooldown = (p)=>{ if (p){ if (typeof p.midCD !== 'number') p.midCD = 0; p.midCD = Math.max(p.midCD, cool); } };
  const onLeft  = (x)=> x < mid - slack;
  const onRight = (x)=> x > mid + slack;

  // Relax midline cooldown if play is urgent near a side wall
  // or when ETA-to-floor is short (central fast drops during receive)
  const nearDist = (CFG?.ai?.sideNearDist ?? 140);
  const bx = Number.isFinite(B?.x) ? B.x : (CFG.courtW*0.5);
  const vx = Number.isFinite(B?.vx) ? B.vx : 0;
  const etaF = Number.isFinite(B?.etaToFloor) ? B.etaToFloor : Number.POSITIVE_INFINITY;
  const etaUrgent = etaF < (CFG?.decisions?.defense?.prepInterceptEtaS ?? 0.70);
  const nearLeft  = bx < (CFG.sideMargin + CFG.playerR + nearDist);
  const nearRight = bx > (CFG.courtW - (CFG.sideMargin + CFG.playerR + nearDist));
  const urgent = opponentHasBallHF && (nearLeft || nearRight || Math.abs(vx) > (CFG?.ai?.sideMinVx ?? 4.0) || etaUrgent);

  if (opponentHasBallHF && hunter && cover && !urgent){
    // If cover tries to cross mid while hunter is already on that side, apply a gentle correction + cooldown.
    const hunterLeft  = onLeft(hx),  hunterRight = onRight(hx);
    const coverLeft   = onLeft(cx),  coverRight  = onRight(cx);

    if (hunterLeft && coverLeft){
      markCooldown(hunter); markCooldown(cover);
      cx = Math.max(cx, mid - slack);
      try {
        const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
        if (!cover._lastMidCDLogTs || (now - cover._lastMidCDLogTs) > 350) {
          decisionTracker.trackIntention(pidCM, "midCD:hold", 0.75, "short");
          cover._lastMidCDLogTs = now;
        }
      } catch(_){/*noop*/}
    } else if (hunterRight && coverRight){
      markCooldown(hunter); markCooldown(cover);
      cx = Math.min(cx, mid + slack);
      try {
        const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
        if (!cover._lastMidCDLogTs || (now - cover._lastMidCDLogTs) > 350) {
          decisionTracker.trackIntention(pidCM, "midCD:hold", 0.75, "short");
          cover._lastMidCDLogTs = now;
        }
      } catch(_){/*noop*/}
    }

    // If cover is on cooldown, pin it to its own half boundary
    if ((cover.midCD||0) > 0){
      if (cover.side==='L' && cx > mid - slack) cx = mid - slack;
      if (cover.side==='R' && cx < mid + slack) cx = mid + slack;
      try {
        const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
        if (!cover._lastMidCDPercTs || (now - cover._lastMidCDPercTs) > 350) {
          decisionTracker.trackPerception(pidCM, "midCD", cover.midCD, 0.6);
          cover._lastMidCDPercTs = now;
        }
      } catch(_){/*noop*/}
    }
  }
  // If urgent, clear cooldown softly so cover can cross
  if (urgent && cover){ cover.midCD = Math.min(cover.midCD||0, 0.18); }

  // Clamp inside court margins just in case
  const left  = CFG.sideMargin + CFG.playerR;
  const right = CFG.courtW - (CFG.sideMargin + CFG.playerR);
  hx = clamp(hx, left, right);
  cx = clamp(cx, left, right);
  return {hx,hy,cx,cy};
}
