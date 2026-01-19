import { clamp, lerp, dist, dist2 } from "../utils/math.js";

const safe = (v, d=0) => (Number.isFinite(v) ? v : d);

export function walls(B,cfg,events){ // glass + back-wall assist + proper wall physics (2-pass for corners)
  // Safe netY (fallback to half of courtH) and half detector
  const netY = Number.isFinite(cfg?.netY) ? cfg.netY : (Number.isFinite(cfg?.courtH) ? cfg.courtH * 0.5 : 1000);
  const halfByY = (y) => (y < netY ? 'top' : 'bottom');

  // Unified emitters for HUD/SFX/rules
  const emitSide = (y, side, material) => {
    if (!events) return;
    const pan = Math.max(-1, Math.min(1, (B.x / cfg.courtW) * 2 - 1));
    const half = halfByY(y);
    if (material === 'glass') {
      events.push({ type: 'hit_side_glass', side, half, pan, y });
    } else {
      events.push({ type: 'hit_side_mesh', side, half, pan, y });
    }
  };
  const emitBack = (y, back) => {
    if (!events) return;
    const pan = Math.max(-1, Math.min(1, (B.x / cfg.courtW) * 2 - 1));
    const half = halfByY(y);
    events.push({ type: 'hit_back_glass', back, half, pan, y });
  };
  // angle-aware COR: more loss on head-on hits, less on glancing blows, + speed compression
  const angCor = (vn, vt, base) => {
    const a = Math.atan2(Math.abs(vn), Math.max(1e-6, Math.abs(vt))); // 0=glancing, pi/2=head-on
    const s = Math.sin(a); // 0..1 (head-on -> 1)
    const kAng = 0.75; // extra loss at head-on
    const v = Math.hypot(vn, vt);
    const kV = clamp(cfg.corSpeedK || 0, 0, 0.6);
    const speedLoss = 1 - kV * clamp(v/14, 0, 1); // reduce COR up to ~kV at very high speed
    return base * (1 - (1 - kAng) * s * s) * speedLoss;
  };
  const cornerEps = 6; // cm: if, after back-glass, the ball is within this of a side => apply side bounce too
  // micro randomness for glass: ±3% jitter on COR and μ per contact
  const j = (val, rel=0.03) => val * (1 + (Math.random()*2 - 1) * rel);

  // --- physics tuning (safe fallbacks) ---------------------------------------
  const phys = cfg.physics || {};
  const minVyBack = (phys.minVyAfterBackGlass ?? cfg.backMinVy ?? 260); // px/s
  const sideRestN = (phys.sideRestN ?? 1.0);   // multiplier for normal COR on side walls
  const backRestN = (phys.backRestY ?? 1.0);   // multiplier for normal COR on back walls
  const nudge = 0.5; // tiny offset away from wall after contact to avoid sticking

  // --- material-aware profiles for side vs back walls (glass near corners, mesh in middle) ---
  const sideGlassLen = Math.floor((cfg.wall?.sideGlassLenRatio ?? 0.20) * cfg.courtH);
  const isSideGlassY = (y) => (y <= sideGlassLen) || (y >= cfg.courtH - sideGlassLen);
  const sideProfAtY = (y) => {
    const wl = cfg.wall || {};
    if (isSideGlassY(y)){
      return {
        cor: (wl.sideGlass?.cor ?? wl.corSide ?? 0.87),
        mu:  (wl.sideGlass?.mu  ?? wl.mu      ?? 0.06),
        spinWallK: (wl.sideGlass?.spinK ?? wl.spinWallK ?? 0.18),
        material: 'glass'
      };
    } else {
      return {
        cor: (wl.sideMesh?.cor ?? wl.corSide ?? 0.84),
        mu:  (wl.sideMesh?.mu  ?? wl.mu      ?? 0.09),
        spinWallK: (wl.sideMesh?.spinK ?? wl.spinWallK ?? 0.25),
        material: 'mesh'
      };
    }
  };
  const backProf = {
    cor: (cfg.wall?.backGlass?.cor ?? cfg.wall?.corBack ?? 0.83),
    mu:  (cfg.wall?.backGlass?.mu  ?? cfg.wall?.mu      ?? 0.06),
    spinWallK: (cfg.wall?.backGlass?.spinK ?? cfg.wall?.spinWallK ?? 0.19),
    material: 'glass'
  };

  // Run collision response twice to catch sequential corner hits in one tick
  for(let pass=0; pass<2; pass++){
    // LEFT wall (x = ballR) — side material depends on Y (glass near corners, mesh in middle)
    if(B.x < cfg.ballR){
      B.x = cfg.ballR;
      B.x += nudge;
      const prof = sideProfAtY(B.y);
      const muBase = prof.mu;
      const spinK = 1 + 0.12 * Math.min(1, Math.abs(B.spin||0)/2.5);
      const muJ = j(muBase * spinK);
      const cor = angCor(B.vx, B.vy, j(prof.cor) * sideRestN);
      B.vx = Math.abs(B.vx) * cor; // reflect normal with angle-aware COR
      B.vy = B.vy * (1 - muJ);     // tangential friction (jittered)
      // Tiny angle-dependent variation for side glass (LEFT)
      if (prof && prof.material === 'glass') {
        try{
          const sp = Math.hypot(B.vx, B.vy) || 1;
          const tx = B.vx / sp; // tangential proportion along wall
          const glancing = Math.abs(tx); // 0..1
          const varK = 1 - 0.02 * (0.5 + 0.5*glancing); // up to ~2% extra loss
          B.vx *= varK; B.vy *= varK;
        }catch(_){/*noop*/}
      }
      // Mesh jitter: small random deflection + extra speed loss (side mesh only)
      if ((cfg.wall && cfg.wall.meshNoise) && prof.material === 'mesh') {
        try{
          const MN = cfg.wall.meshNoise;
          const a0 = (MN.angDeg && MN.angDeg[0]) || 3;
          const a1 = (MN.angDeg && MN.angDeg[1]) || 6;
          const s0 = (MN.speedLoss && MN.speedLoss[0]) || 0.04;
          const s1 = (MN.speedLoss && MN.speedLoss[1]) || 0.07;
          const ang = ((Math.random()<0.5? -1: 1) * (a0 + Math.random()*(a1 - a0))) * Math.PI/180;
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const vx0 = B.vx, vy0 = B.vy;
          B.vx = vx0*ca - vy0*sa;
          B.vy = vx0*sa + vy0*ca;
          const loss = 1 - (s0 + Math.random()*(s1 - s0));
          B.vx *= loss; B.vy *= loss;
        }catch(_){ /* keep bounce robust */ }
      }
      // Rare shank on heavy glancing contact
      if(Math.random() < 0.03){
        const ang = Math.atan2(B.vy, B.vx) + (Math.random()*2-1)*0.10; // ±~6°
        const len = Math.hypot(B.vx, B.vy) * (0.92 + Math.random()*0.08); // 0.92..1.00
        B.vx = Math.cos(ang)*len; B.vy = Math.sin(ang)*len;
        B.spin *= (0.90 + Math.random()*0.15); // 0.90..1.05
      }
      // side-wall slip → side-spin (stronger for glancing hits)
      {
        const vt = B.vy, vn = B.vx;
        const aWall = Math.atan2(Math.abs(vn), Math.max(1e-6, Math.abs(vt))); // 0=glancing
        const sAng = Math.sin(aWall); const gl = 1 - sAng*sAng;
        B.spin += (-Math.sign(vt||1)) * Math.abs(vt) * (prof.spinWallK||0.18) * 0.0008 * (0.6 + 0.4*gl);
      }
      B.lastWall = 'side_left';
      emitSide(B.y, 'left', prof.material);
    }

    // RIGHT wall (x = courtW - ballR) — side material depends on Y (glass near corners, mesh in middle)
    if(B.x > cfg.courtW - cfg.ballR){
      B.x = cfg.courtW - cfg.ballR;
      B.x -= nudge;
      const prof = sideProfAtY(B.y);
      const muBase = prof.mu;
      const spinK = 1 + 0.12 * Math.min(1, Math.abs(B.spin||0)/2.5);
      const muJ = j(muBase * spinK);
      const cor = angCor(B.vx, B.vy, j(prof.cor) * sideRestN);
      B.vx = -Math.abs(B.vx) * cor;
      B.vy = B.vy * (1 - muJ);
      // Tiny angle-dependent variation for side glass (RIGHT)
      if (prof && prof.material === 'glass') {
        try{
          const sp = Math.hypot(B.vx, B.vy) || 1;
          const tx = B.vx / sp;
          const glancing = Math.abs(tx);
          const varK = 1 - 0.02 * (0.5 + 0.5*glancing);
          B.vx *= varK; B.vy *= varK;
        }catch(_){/*noop*/}
      }
      // Mesh jitter: small random deflection + extra speed loss (side mesh only)
      if ((cfg.wall && cfg.wall.meshNoise) && prof.material === 'mesh') {
        try{
          const MN = cfg.wall.meshNoise;
          const a0 = (MN.angDeg && MN.angDeg[0]) || 3;
          const a1 = (MN.angDeg && MN.angDeg[1]) || 6;
          const s0 = (MN.speedLoss && MN.speedLoss[0]) || 0.04;
          const s1 = (MN.speedLoss && MN.speedLoss[1]) || 0.07;
          const ang = ((Math.random()<0.5? -1: 1) * (a0 + Math.random()*(a1 - a0))) * Math.PI/180;
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const vx0 = B.vx, vy0 = B.vy;
          B.vx = vx0*ca - vy0*sa;
          B.vy = vx0*sa + vy0*ca;
          const loss = 1 - (s0 + Math.random()*(s1 - s0));
          B.vx *= loss; B.vy *= loss;
        }catch(_){ /* keep bounce robust */ }
      }
      if(Math.random() < 0.03){
        const ang = Math.atan2(B.vy, B.vx) + (Math.random()*2-1)*0.10;
        const len = Math.hypot(B.vx, B.vy) * (0.92 + Math.random()*0.08);
        B.vx = Math.cos(ang)*len; B.vy = Math.sin(ang)*len;
        B.spin *= (0.90 + Math.random()*0.15);
      }
      {
        const vt = B.vy, vn = B.vx;
        const aWall = Math.atan2(Math.abs(vn), Math.max(1e-6, Math.abs(vt)));
        const sAng = Math.sin(aWall); const gl = 1 - sAng*sAng;
        B.spin += (-Math.sign(vt||1)) * Math.abs(vt) * (prof.spinWallK||0.18) * 0.0008 * (0.6 + 0.4*gl);
      }
      B.lastWall = 'side_right';
      emitSide(B.y, 'right', prof.material);
    }

    // TOP back glass (y = ballR)
    if(B.y < cfg.ballR){
      B.y = cfg.ballR;
      B.y += nudge;
      const prof = backProf;
      const muBase = prof.mu;
      const spinK = 1 + 0.12 * Math.min(1, Math.abs(B.spin||0)/2.5);
      const muJ = j(muBase * spinK);
      const cor = angCor(B.vy, B.vx, j(prof.cor) * backRestN);
      B.vy = Math.abs(B.vy) * cor;   // reflect normal with COR
      // Kick-smash boost (Por Tres): push harder out of back glass
      try { if ((B.lastShot||'') === 'kickSmash') B.vy *= 1.20; } catch(_){ }
      if (Math.abs(B.vy) < minVyBack) B.vy = Math.sign(B.vy||1) * minVyBack;
      B.vx = B.vx * (1 - muJ);
      const topSpin = safe(B.topSpin, 0);
      if (topSpin){
        const spinBoost = clamp(topSpin, -0.6, 0.6) * (cfg.spinBounceK ?? 0.06) * 0.5;
        B.vy *= (1 + spinBoost);
        B.topSpin = topSpin * (cfg.spinDecayBounce ?? 0.88);
      }
      if(Math.random() < 0.03){
        const ang = Math.atan2(B.vy, B.vx) + (Math.random()*2-1)*0.10;
        const len = Math.hypot(B.vx, B.vy) * (0.92 + Math.random()*0.08);
        B.vx = Math.cos(ang)*len; B.vy = Math.sin(ang)*len;
        B.spin *= (0.90 + Math.random()*0.15);
      }
      B.spin += (Math.sign(B.vy||1)) * B.vx * (prof.spinWallK||0.19) * 0.0006;
      B.lastWall = 'back_top';
      emitBack(B.y, 'top');
      // Minimal corner guarantee (top -> side in same tick)
      if (B.x <= cfg.ballR + cornerEps && B.vx < 0) {
        const sprof = sideProfAtY(B.y);
        const muBase = sprof.mu;
        const spinK = 1 + 0.12 * Math.min(1, Math.abs(B.spin||0)/2.5);
        const muJ = j(muBase * spinK);
        const corS = angCor(B.vx, B.vy, j(sprof.cor));
        B.x = cfg.ballR; B.vx = Math.abs(B.vx) * corS; B.vy *= (1 - muJ);
        if(Math.random() < 0.03){
          const ang = Math.atan2(B.vy, B.vx) + (Math.random()*2-1)*0.10;
          const len = Math.hypot(B.vx, B.vy) * (0.92 + Math.random()*0.08);
          B.vx = Math.cos(ang)*len; B.vy = Math.sin(ang)*len; B.spin *= (0.90 + Math.random()*0.15);
        }
        {
          const vt = B.vy, vn = B.vx;
          const aWall = Math.atan2(Math.abs(vn), Math.max(1e-6, Math.abs(vt)));
          const sAng = Math.sin(aWall); const gl = 1 - sAng*sAng;
          B.spin += (-Math.sign(vt||1)) * Math.abs(vt) * (sprof.spinWallK||0.18) * 0.0012 * (0.6 + 0.4*gl);
        }
        emitSide(B.y, 'left', sprof.material);
      } else if (B.x >= cfg.courtW - cfg.ballR - cornerEps && B.vx > 0) {
        const sprof = sideProfAtY(B.y);
        const muBase = sprof.mu;
        const spinK = 1 + 0.12 * Math.min(1, Math.abs(B.spin||0)/2.5);
        const muJ = j(muBase * spinK);
        const corS = angCor(B.vx, B.vy, j(sprof.cor));
        B.x = cfg.courtW - cfg.ballR; B.vx = -Math.abs(B.vx) * corS; B.vy *= (1 - muJ);
        if(Math.random() < 0.03){
          const ang = Math.atan2(B.vy, B.vx) + (Math.random()*2-1)*0.10;
          const len = Math.hypot(B.vx, B.vy) * (0.92 + Math.random()*0.08);
          B.vx = Math.cos(ang)*len; B.vy = Math.sin(ang)*len; B.spin *= (0.90 + Math.random()*0.15);
        }
        {
          const vt = B.vy, vn = B.vx;
          const aWall = Math.atan2(Math.abs(vn), Math.max(1e-6, Math.abs(vt)));
          const sAng = Math.sin(aWall); const gl = 1 - sAng*sAng;
          B.spin += (-Math.sign(vt||1)) * Math.abs(vt) * (sprof.spinWallK||0.18) * 0.0012 * (0.6 + 0.4*gl);
        }
        emitSide(B.y, 'right', sprof.material);
      }
    }

    // BOTTOM back glass (y = courtH - ballR)
    if(B.y > cfg.courtH - cfg.ballR){
      B.y = cfg.courtH - cfg.ballR;
      B.y -= nudge;
      const prof = backProf;
      const muBase = prof.mu;
      const spinK = 1 + 0.12 * Math.min(1, Math.abs(B.spin||0)/2.5);
      const muJ = j(muBase * spinK);
      const cor = angCor(B.vy, B.vx, j(prof.cor) * backRestN);
      B.vy = -Math.abs(B.vy) * cor;
      // Kick-smash boost (Por Tres): push harder out of back glass
      try { if ((B.lastShot||'') === 'kickSmash') B.vy *= 1.20; } catch(_){ }
      if (Math.abs(B.vy) < minVyBack) B.vy = -minVyBack;
      B.vx = B.vx * (1 - muJ);
      const topSpin = safe(B.topSpin, 0);
      if (topSpin){
        const spinBoost = clamp(topSpin, -0.6, 0.6) * (cfg.spinBounceK ?? 0.06) * 0.5;
        B.vy *= (1 - spinBoost);
        B.topSpin = topSpin * (cfg.spinDecayBounce ?? 0.88);
      }
      if(Math.random() < 0.03){
        const ang = Math.atan2(B.vy, B.vx) + (Math.random()*2-1)*0.10;
        const len = Math.hypot(B.vx, B.vy) * (0.92 + Math.random()*0.08);
        B.vx = Math.cos(ang)*len; B.vy = Math.sin(ang)*len;
        B.spin *= (0.90 + Math.random()*0.15);
      }
      B.spin += (Math.sign(B.vy||-1)) * B.vx * (prof.spinWallK||0.19) * 0.0006;
      B.lastWall = 'back_bottom';
      emitBack(B.y, 'bottom');
      // Minimal corner guarantee (bottom -> side in same tick)
      if (B.x <= cfg.ballR + cornerEps && B.vx < 0) {
        const sprof = sideProfAtY(B.y);
        const muBase = sprof.mu;
        const spinK = 1 + 0.12 * Math.min(1, Math.abs(B.spin||0)/2.5);
        const muJ = j(muBase * spinK);
        const corS = angCor(B.vx, B.vy, j(sprof.cor));
        B.x = cfg.ballR; B.vx = Math.abs(B.vx) * corS; B.vy *= (1 - muJ);
        if(Math.random() < 0.03){
          const ang = Math.atan2(B.vy, B.vx) + (Math.random()*2-1)*0.10;
          const len = Math.hypot(B.vx, B.vy) * (0.92 + Math.random()*0.08);
          B.vx = Math.cos(ang)*len; B.vy = Math.sin(ang)*len; B.spin *= (0.90 + Math.random()*0.15);
        }
        {
          const vt = B.vy, vn = B.vx;
          const aWall = Math.atan2(Math.abs(vn), Math.max(1e-6, Math.abs(vt)));
          const sAng = Math.sin(aWall); const gl = 1 - sAng*sAng;
          B.spin += (-Math.sign(vt||1)) * Math.abs(vt) * (sprof.spinWallK||0.18) * 0.0012 * (0.6 + 0.4*gl);
        }
        emitSide(B.y, 'left', sprof.material);
      } else if (B.x >= cfg.courtW - cfg.ballR - cornerEps && B.vx > 0) {
        const sprof = sideProfAtY(B.y);
        const muBase = sprof.mu;
        const spinK = 1 + 0.12 * Math.min(1, Math.abs(B.spin||0)/2.5);
        const muJ = j(muBase * spinK);
        const corS = angCor(B.vx, B.vy, j(sprof.cor));
        B.x = cfg.courtW - cfg.ballR; B.vx = -Math.abs(B.vx) * corS; B.vy *= (1 - muJ);
        if(Math.random() < 0.03){
          const ang = Math.atan2(B.vy, B.vx) + (Math.random()*2-1)*0.10;
          const len = Math.hypot(B.vx, B.vy) * (0.92 + Math.random()*0.08);
          B.vx = Math.cos(ang)*len; B.vy = Math.sin(ang)*len; B.spin *= (0.90 + Math.random()*0.15);
        }
        {
          const vt = B.vy, vn = B.vx;
          const aWall = Math.atan2(Math.abs(vn), Math.max(1e-6, Math.abs(vt)));
          const sAng = Math.sin(aWall); const gl = 1 - sAng*sAng;
          B.spin += (-Math.sign(vt||1)) * Math.abs(vt) * (sprof.spinWallK||0.18) * 0.0012 * (0.6 + 0.4*gl);
        }
        emitSide(B.y, 'right', sprof.material);
      }
    }
  }
}
