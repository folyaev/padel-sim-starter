// src/state/init.js
// Standalone initializer: builds players/ball/state and seeds a serve
export function init(cfg){
  /*
   * mk builds a player object with:
   * - position and movement: x, y, vx, vy, tx, ty
   * - facing and racket orientation: faceX, faceY, racketA
   * - stamina-related fields and role assignment
   */
  const mk = (x,y,team,side,faceY,id)=>({
    id,
    name: `P${id}`,
    // position and movement
    x, y, vx:0, vy:0,
    tx: x, ty: y,
    // facing and racket orientation
    faceX: 0, faceY,
    racketA: Math.atan2(faceY, 0),
    stance: 'neutral', stanceT: 0,
    // stamina-related fields
    stamina: 100,
    sprint: false,
    sprintCD: 0,
    regenHold: 0,
    midCD: 0,
    staminaMax: 100,
    role: (side==='L' ? 'H' : (side==='R' ? 'C' : 'unknown')),
    playstyle: (side==='L' ? 'aggressive' : 'defensive'),
    team,
    side,
  });
  const players = [
    mk(cfg.courtW*0.30, cfg.courtH*0.18, 'top',    'L',  1, 1),
    mk(cfg.courtW*0.70, cfg.courtH*0.18, 'top',    'R',  1, 2),
    mk(cfg.courtW*0.30, cfg.courtH*0.82, 'bottom', 'L', -1, 3),
    mk(cfg.courtW*0.70, cfg.courtH*0.82, 'bottom', 'R', -1, 4),
  ];
  const ball = { x: cfg.courtW*0.5, y: cfg.courtH*0.72, vx: 2.0, vy: -6.2, vz: 0, z: 0, hitCooldown: 0, spin: 0, topSpin: 0 };
  const state = {
    // Core
    players, ball, trail: [],
    rallyCount: 0,
    // Counters
    defenseStreak: { top:0, bottom:0 },
    touchCounts:{top:0,bottom:0},
    groundBounces:{top:0,bottom:0},
    failModeHits: { top:0, bottom:0 },
    glassChaseTarget: { top:null, bottom:null },
    callout: { top:null, bottom:null },
    rallyHitCount: 0,
    _serveRecvPrimeKey: null,
    // Locks & roles
    prevIsTopBall: null,
    lockTeam: null,
    hunterLock:   { top: null, bottom: null },
    hunterLockT:  { top: 0,    bottom: 0    },
    lastHitterTeam: null,
    // Phase/timing
    splitStepTop: 0,
    splitStepBot: 0,
    halfFirstHold: { top: 0, bottom: 0 },
    // Visual flags
    ballHitFlash: 0,
    zGateGrace: 0,
    deadBallT: 0,
    frozenIdx: new Set(),
    floorLatched: false,
    forceChaseCurrent: { top: 0, bottom: 0 },
    reactTop: 0, reactBot: 0,
    shotHUD:{ text:"", team:null, timer:0 },
    sideContactSinceNet:{ top:false, bottom:false },
    // Defaults for phase and landing team
    phase: 'init',
    awaitLandingTeam: null,
  };

  // Seed an initial serve inline (lightweight copy of setupServeLite)
  (function seedServe(){
    const team = Math.random()<0.5 ? 'top' : 'bottom';
    const side = Math.random()<0.5 ? 'R'   : 'L';
    const isTop = team==='top';
    const second = false;

    const topServeY = Math.max(cfg.ballR+cfg.playerR, cfg.netY - cfg.serviceDY - 40);
    const botServeY = Math.min(cfg.courtH-cfg.ballR-cfg.playerR, cfg.netY + cfg.serviceDY + 40);
    const mateOffsetFirst = 140, mateOffsetSecond = 210, mateXBias = 0.06;
    const netNearTopY = cfg.netY - (second ? mateOffsetSecond : mateOffsetFirst);
    const netNearBotY = cfg.netY + (second ? mateOffsetSecond : mateOffsetFirst);
    const recvTopY = cfg.netY - cfg.serviceDY - 20;
    const recvBotY = cfg.netY + cfg.serviceDY + 20;
    const xDeuce = cfg.courtW*0.72, xAd = cfg.courtW*0.28;
    const mateCenterR = cfg.courtW*(0.50 - mateXBias);
    const mateCenterL = cfg.courtW*(0.50 + mateXBias);
    const mateShift = (side==='R' ? -1 : +1) * (second ? 40 : 90);
    const midL = cfg.courtW*0.38, midR = cfg.courtW*0.62;

    const ix = {
      server:  isTop ? (side==='R'?1:0) : (side==='R'?3:2),
      mate:    isTop ? (side==='R'?0:1) : (side==='R'?2:3),
      recv:    isTop ? (side==='R'?2:3) : (side==='R'?0:1),
      recvMate:isTop ? (side==='R'?3:2) : (side==='R'?1:0),
    };
    state.frozenIdx = new Set([ix.mate]);
    const setP=(p,x,y)=>{ p.x=x; p.y=y; p.vx=0; p.vy=0; p.tx=x; p.ty=y; };
    // Optional: Australian formation (flagged off by default)
    function shouldUseAustralianFormation(state, cfg){
      return !!(cfg?.australianFormation?.enabled && Math.random() < (cfg.australianFormation.chance ?? 0.2));
    }
    const useAustralian = shouldUseAustralianFormation(state, cfg);

    if(isTop){
      setP(state.players[ix.server],  side==='R'? xDeuce : xAd,     topServeY);
      if (useAustralian){
        setP(state.players[ix.mate], side==='R' ? xDeuce : xAd, netNearTopY);
      } else {
        const jx=(Math.random()-0.5)*18; const mx=(side==='R'?mateCenterR:mateCenterL)+mateShift+jx; setP(state.players[ix.mate], mx, netNearTopY);
      }
      setP(state.players[ix.recv],     side==='R'? xAd   : xDeuce,  recvBotY);
      setP(state.players[ix.recvMate], side==='R'? midR  : midL,    recvBotY);
    }else{
      setP(state.players[ix.server],  side==='R'? xDeuce : xAd,     botServeY);
      if (useAustralian){
        setP(state.players[ix.mate], side==='R' ? xDeuce : xAd, netNearBotY);
      } else {
        const jx=(Math.random()-0.5)*18; const mx=(side==='R'?mateCenterR:mateCenterL)+mateShift+jx; setP(state.players[ix.mate], mx, netNearBotY);
      }
      setP(state.players[ix.recv],     side==='R'? xAd   : xDeuce,  recvTopY);
      setP(state.players[ix.recvMate], side==='R'? midR  : midL,    recvTopY);
    }

    const S = state.players[ix.server];
    const a = S.racketA || Math.atan2(S.faceY|| (isTop?1:-1), 0);
    const dirX = Math.cos(a), dirY = Math.sin(a);
    const headOff = cfg.playerR * cfg.racket.offset;
       const headR   = cfg.playerR * cfg.racket.headRRatio;
    const placeR  = headOff + headR + cfg.ballR * 0.15;
    const bx = S.x + dirX * placeR, by = S.y + dirY * placeR;
    state.ball.x = bx; state.ball.y = by; state.ball.vx = 0; state.ball.vy = 0; state.ball.z = 0; state.ball.vz = 0;
    state.ball.spin = 0; state.ball.topSpin = 0; state.ball.hitCooldown = 0;

    state.touchCounts = { top:0, bottom:0 };
    state.lockTeam = team; state.touchCounts[team] = 1; state.lastHitterTeam = team;
    state.servePlan = { team, side, mode: 'T', second };
    state.prevIsTopBall = null;
    state.groundBounces = { top:0, bottom:0 };
    state.floorLatched = false;
    state.phase = 'serve';
    state.awaitLandingTeam = null;
    state.firstContact = null;
    state.serve = {
      team, side,
      serverIdx: ix.server, receiverIdx: ix.recv,
      receiverMateIdx: ix.recvMate,
      recvMateBase: { x: state.players[ix.recvMate].x, y: state.players[ix.recvMate].y },
      t: 0.35, t0: 0.35, second,
      freezeIdx: ix.server, freezeT: 0.35,
      holdBall: true
    };
    state.zGateGrace = 42;
  })();

  return state;
}
