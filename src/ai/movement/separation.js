// src/ai/separation.js

function hasActiveIntercept(p){
  return p && p.intent === 'interceptEarly' && p.intentPos && (p.intentPos.until||0) > Date.now();
}

export function enforcePairSeparation(state, cfg){
  if (!state || !state.players || !Array.isArray(state.players)) return;
  cfg = cfg || {};
  // Hunter-safe separation: когда роли известны (state.hunterLock),
  // не двигаем охотника, корректируем только прикрывающего.
  const P = state.players;
  if (!P || P.length < 4) return;

  const mid = (cfg.courtW || 1000) * 0.5;
  const lanePad = 10; // см, буфер чтобы L/R не боролись за центр
  const antiK  = (cfg.coverage && cfg.coverage.antiClusterK) || 0.30;
  const minSep = (cfg.coverage?.minSepX ?? 220);
  const minGapY= (cfg.coverage?.minGapY ?? 260);

  const adjustTeamSmart = (idxL, idxR, teamName)=>{
    if (!state.ball) return;
    const L = P[idxL], R = P[idxR]; if(!L||!R) return;

    const L_emg = hasActiveIntercept(L);
    const R_emg = hasActiveIntercept(R);

    const hunterSide = (state.hunterLock && state.hunterLock[teamName]) || null; // 'L' | 'R' | null
    const hunterIdx  = hunterSide === 'L' ? idxL : hunterSide === 'R' ? idxR : null;
    const coverIdx   = hunterIdx === idxL ? idxR : hunterIdx === idxR ? idxL : null;

    // --- Hunter override heuristic ---
    if (hunterIdx != null && coverIdx != null) {
      const hunter = P[hunterIdx];
      const cover = P[coverIdx];
      const bx = state.ball?.x ?? 0, by = state.ball?.y ?? 0;
      const dh = Math.hypot((hunter?.x||0) - bx, (hunter?.y||0) - by);
      const dc = Math.hypot((cover?.x||0) - bx, (cover?.y||0) - by);
      if (dc < dh * 0.75) {
        // Cover is at least 25% closer than hunter → swap roles
        state.hunterLock[teamName] = (coverIdx === idxL) ? 'L' : 'R';
        return adjustTeamSmart(idxL, idxR, teamName); // re-run with swapped hunter
      }
    }

    // fallback = текущие позиции
    let Lx = Number.isFinite(L.tx) ? L.tx : L.x;
    let Ly = Number.isFinite(L.ty) ? L.ty : L.y;
    let Rx = Number.isFinite(R.tx) ? R.tx : R.x;
    let Ry = Number.isFinite(R.ty) ? R.ty : R.y;

    let hunterPocketCommitted = false;

    const teamUrgent = (state.forceChaseCurrent && (state.forceChaseCurrent[teamName]||0) > 0);

    // Corner commit: если мяч летит к заднему стеклу ИЛИ угрожает углу (быстрый боковой у задней зоны)
    if (hunterIdx != null) {
      // do not override emergency intercept intent for the hunter
      const hunterIsL = (hunterIdx === idxL);
      const hunterHasEmg = hunterIsL ? L_emg : R_emg;
      if (!hunterHasEmg) {
        const backNear = (cfg.backNearDist || 180) + (cfg.ballR || 14);
        const sidePad = (cfg.decisions?.receive?.sidePad ?? 100);
        const backPad = (cfg.decisions?.receive?.backPad ?? 120);
        const netY = cfg.netY || (cfg.courtH ? cfg.courtH * 0.5 : 0);
        const courtH = cfg.courtH || 2000;
        const onOurHalf = (teamName==='top') ? (state.ball.y < netY) : (state.ball.y > netY);
        const towardBack = (teamName==='top') ? (state.ball.vy < 0) : (state.ball.vy > 0);
        const nearBack = (teamName==='top')
          ? (state.ball.y <= backNear)
          : (state.ball.y >= (courtH - backNear));
        // side-threat near corner: near side wall, notable lateral speed, and deep zone
        const nearDist = (cfg.ai?.sideNearDist ?? 140) + (cfg.ballR || 14);
        const nearLeft  = state.ball.x < ( (cfg.sideMargin || 40) + (cfg.playerR || 22) + nearDist );
        const nearRight = state.ball.x > ( (cfg.courtW || 1000) - ((cfg.sideMargin || 40) + (cfg.playerR || 22) + nearDist) );
        const fastLat   = Math.abs(state.ball.vx || 0) > (cfg.ai?.sideMinVx ?? 4.0);
        const deepZone  = (teamName==='top') ? (state.ball.y < netY - 260) : (state.ball.y > netY + 260);
        const cornerThreat = (nearLeft || nearRight) && fastLat && deepZone;

        if (onOurHalf && ( (towardBack && (nearBack || teamUrgent)) || cornerThreat)) {
          const leftSide = state.ball.x < mid;
          const px = leftSide ? sidePad : (cfg.courtW - sidePad);
          const py = (teamName==='top')
            ? ( (cfg.ballR||14) + backPad )
            : ( cfg.courtH - ( (cfg.ballR||14) + backPad ) );
          if (hunterIdx === idxL) { Lx = px; Ly = py; } else { Rx = px; Ry = py; }
          hunterPocketCommitted = true;
        }
      }
    }

    // Urgency boost
    if (teamUrgent && hunterIdx != null) {
      const hp = (hunterIdx === idxL) ? L : R;
      hp.sprint = true; // no stamina side-effects here — stamina module owns that
    }

    // во время urgency охотник гонится за текущим мячом
    if (!hunterPocketCommitted && hunterIdx!=null && ((cfg.ai && cfg.ai.hunterChaseCurrent) || teamUrgent)){
      const hunterIsL = (hunterIdx === idxL);
      const hunterHasEmg = hunterIsL ? L_emg : R_emg;
      if (!hunterHasEmg){
        const bx = state.ball.x, by = state.ball.y;
        if (hunterIdx === idxL) { Lx = bx; Ly = by; } else { Rx = bx; Ry = by; }
      }
    }

    // Клампы по линиям (если это не охотник с urgency)
    if (!(teamUrgent && hunterIdx === idxL) && !L_emg) {
      Lx = Math.min(Lx, mid - lanePad);
    }
    if (!(teamUrgent && hunterIdx === idxR) && !R_emg) {
      Rx = Math.max(Rx, mid + lanePad);
    }

    // Вектор L→R
    let dx = Lx - Rx, dy = Ly - Ry;
    let d  = Math.hypot(dx, dy) || 1;

    // Антикластер: если слишком близко — двигаем только прикрывающего
    if (d < minSep){
      const push = (minSep - d) * antiK;
      const nx = dx / d, ny = dy / d;
      if (hunterIdx === idxL) {
        if (!R_emg) { Rx += -push * nx; Ry += -push * ny; }
      } else if (hunterIdx === idxR) {
        if (!L_emg) { Lx +=  push * nx; Ly +=  push * ny; }
      } else {
        if (!L_emg) { Lx +=  0.5 * push * nx; Ly +=  0.5 * push * ny; }
        if (!R_emg) { Rx += -0.5 * push * nx; Ry += -0.5 * push * ny; }
      }
    }

    // Вертикальный зазор
    const gapY = Math.abs(Ly - Ry);
    if (gapY < minGapY){
      const sign = (Ly < Ry) ? -1 : 1;
      const pg = (minGapY - gapY) * antiK;
      if (hunterIdx === idxL) {
        if (!R_emg) { Ry += -pg * sign; }
      } else if (hunterIdx === idxR) {
        if (!L_emg) { Ly +=  pg * sign; }
      } else {
        if (!L_emg) { Ly +=  0.5 * pg * sign; }
        if (!R_emg) { Ry += -0.5 * pg * sign; }
      }
    }

    // записываем обратно
    L.tx = Lx; L.ty = Ly;
    R.tx = Rx; R.ty = Ry;
  };

  const topL = P.findIndex(p=>p.team==='top' && p.side==='L');
  const topR = P.findIndex(p=>p.team==='top' && p.side==='R');
  const botL = P.findIndex(p=>p.team==='bottom' && p.side==='L');
  const botR = P.findIndex(p=>p.team==='bottom' && p.side==='R');

  if (topL>=0 && topR>=0) adjustTeamSmart(topL, topR, 'top');
  if (botL>=0 && botR>=0) adjustTeamSmart(botL, botR, 'bottom');
}
