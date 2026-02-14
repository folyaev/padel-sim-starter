// src/config/defaults.js
export function createConfig(){
  return {
    courtW: 1000, courtH: 2000, netY: 1000, serviceDY: 695, line: 5,

    // Ball
    ballR: 14.0,
    baseBallSpeed: 6.2,
    hitBoost: 7.2,
    ballSpeedMul: 0.94,
    minVyAfterHit: 5.0,
    damping: 0.00035,
    wallDampX: 0.90,
    wallDampY: 0.88,
    spinDecay: 0.992,
    spinCoeff: 0.06,
    spinDecayAir: 0.998,
    spinAirK: 0.10,
    spinAirAsym: { pos: 1.0, neg: 0.985 },
    spinTempoK: 0.09,
    wall: {
      sideGlassLenRatio: 0.20,
      sideGlass: { cor: 0.90, mu: 0.05, spinK: 0.16 },
      sideMesh:  { cor: 0.82, mu: 0.11, spinK: 0.25 },
      backGlass: { cor: 0.83, mu: 0.06, spinK: 0.19 },
      meshNoise: { angDeg:[3,6], speedLoss:[0.04,0.07] },
      corSide: 0.87, corBack: 0.83, mu: 0.06, spinWallK: 0.19
    },
    corSpeedK: 0.22,
    dragQuad:  0.000018,

    // Players / movement
    playerR: 46,
    maxSpeed: 6.0,
    maxAccel: 0.45,
    kp: 1.0,
    kd: 0.6,
    targetSmooth: 0.18,
    accelSmooth: 10.0,
    pursuit: { d1:240, d2:560, accelMulMax:1.8, speedMulMax:1.35, brakeD:160, brakeK:0.55 },
    movement: {
      settleDist: 4.0,
      settleSpeed: 0.55,
      settleDrift: 0.12,
      focusHoldFrames: 36,
      jitterBand: 3.0,
      legacyDiscipline: false,
      roleBlend: 0.38,
      roleDeadband: 2.6,
      roleMaxStep: 26,
      roleUpdateInterval: 6,
      pairLinkDeadband: 4.0,
      wrongHalfThreshold: 40
    },
    sideMargin: 36,
    netBuffer: 110,
    netCrossUnlock: 40,
    net: {
      heightCenter: 88,   // cm at center
      heightSide:   92,   // cm at posts (slightly higher)
      cor: 0.65,          // energy return on net touch
      mu: 0.15,           // tangential damping
      spinDecay: 0.75,    // decay for spin/topSpin on touch
      clearanceMargin: 14, // extra Z clearance when auto-lifting shots over net
      faultOnTouchServe: true
    },
    homeTopY: 360,
    homeBotY: 1640,
    sepBase: 340, sepMin: 240, sepMax: 420,
    // Stronger anti-cluster for pair spacing (used by finalSeparationNudge when present)
    pairMinSep: 320,

    racket: { headRRatio: 0.565, offset: 1.20, lateralOffset: 12, handleLRatio: 1.413, handleWRatio: 0.17 },
    racketSmooth: 0.18,
    orient: {
      bodyLeadK: 0.6,        // weight of movement heading vs ball direction when far
      ballLockDist: 160,     // within this distance face the net (ready stance)
      bodySmooth: 0.22,      // smoothing for body (face) rotation per tick
      racketNearBoost: 0.20, // extra tracking speed for racket when close to the ball
    },
    stanceOffset: 0.34,
    stanceNear: 260,
    stanceHysteresis: 10,

    pCross: 0.68, pLob: 0.18, pDrop: 0.14, netZone: 260,

    shots: {
      smash:   { spMul: 1.35, spin: [0.30,0.90], side:false, aimBiasY:-0.06 },
      bandeja: { spMul: 0.95, spin: [-0.20,-0.45], side:false, aimBiasY:-0.02 },
      vibora:  { spMul: 1.10, spin: [0.15,0.70], side:true, aimBiasY:-0.02 },
      chiquita:{ spMul: 0.60, spin: [-0.10,-0.30], side:false, aimBiasY:0.02, targetBiasY:-0.15 },
      contrapared: { spMul: 0.70, spin: [-0.15,-0.35], side:false, aimBiasY:0.03 },
      kickSmash: { spMul: 1.45, spin: [0.40,0.95], side:true, aimBiasY:-0.08 },
      volley:  { spMul: 0.90, spin: [-0.10,-0.30], side:false, aimBiasY:-0.01 },
      lob:     { spMul: 0.85, spin: [0.10,0.30], side:false, aimBiasY:0.06 },
    },

    shotToggles: {
      smash: true,
      kickSmash: true,
      bandeja: true,
      vibora: true,
      lob: true,
      drop: true,
      chiquita: true,
      contrapared: true,
      cross: true,
      line: true,
    },

    shotZones: {
      contraparedMax: 190,
      bajadaMax: 360,
      bandejaMax: 540,
      sideWidth: 150
    },

    topSpinProfiles: {
      smash:   [0.25,0.55],
      bandeja: [-0.18,-0.05],
      vibora:  [0.18,0.40],
      chiquita:[-0.05,0.12],
      contrapared: [-0.10,0.05],
      kickSmash: [0.50,0.80],
      volley:  [-0.05,0.15],
      lob:     [-0.35,-0.12],
      drop:    [-0.10,0.10],
      cross:   [0.05,0.20],
      line:    [0.05,0.20],
    },

    playerProfiles: {
      aggressive: { aimStdDeg: 2.6, speedJitter: 0.06, spinJitter: 0.12 },
      defensive: { aimStdDeg: 1.6, speedJitter: 0.04, spinJitter: 0.08 },
      counter:   { aimStdDeg: 2.1, speedJitter: 0.05, spinJitter: 0.11 }
    },

    skill: { aimStdDeg: 2.0, speedJitter: 0.05, spinJitter: 0.10, bajadaNetDist: 400 },
    react: { base: 0.20, netBonus: -0.04 },
    teamSkill: {
      top:    { aimStdDeg: 1.2, speedJitter: 0.04, spinJitter: 0.08 },
      bottom: { aimStdDeg: 2.8, speedJitter: 0.07, spinJitter: 0.12 },
    },
    // Optional stylistic/realism knobs
    teamSex: { top: 'men', bottom: 'men' },
    shotsProb: { lobBase: 0.35, bandeja: 0.60, vibora: 0.50, smash: 0.45, cross: 0.65 },

    error: { netProb: 0.06, longProb: 0.04, scale: 0.12 },
    ai: {
      anticipateSide: true,
      sideNearDist: 140,
      sideMinVx: 4.0,
      sideLookahead: 0.18,
      anticipateCorner: true,
      hunterChaseCurrent: true,
      intercept: {
        enabled: false,       // 🔴 kill-switch, off by default
        horizon: 0.45,        // shorter lookahead horizon
        probeDt: 0.03,
        cooldownFrames: 3,    // fewer frames to hold latch
        dashGain: 0.12,       // gentler dash multiplier
        dashMaxStep: 24       // smaller step per frame cap
      },
      hunterLockTFrames: 48,   // ~0.8s @60fps: duration to hold hunter role after entry
      centerOwner: 'L',        // who owns central balls by default ('L' or 'R')
      centerCorridor: 70,      // half-width of central corridor in cm
    },
    serve: {
      // Лёгкое «смягчение» подачи по умолчанию (используется в serve/index.js)
      vyMul: 0.92,         // уменьшение глубины первой подачи
      topSpinAdd: 0.60,    // добавочный топспин для более «мягкого» первого отскока
      speedMul: 1.00,       // общий множитель скорости подачи (vx и vy)
      sideSpinMul: 1.00,    // множитель бокового спина (сайд-спин)
      jitterMul: 1.00,      // множитель разброса цели подачи (1.0 = как было)
      serverRecoveryHoldMs: 300 // сколько мс сервер «успокаивается» после ввода мяча
    },
    decisions: {
      receive: { holdSec:0.85, sidePad:100, backPad:120, 
        lobCutFirst: 0.75,   // reduce lob probability on first/receive phase (0..1)
        forceDriveT: 0.70,   // seconds window to bias drive over lob
      },
      defense: {
        // Лоб в глубокой обороне: если до задней стены мало времени — чаще поднимать свечу
        tBackLobMs: 800,      // порог, мс до задней стены, когда усиливаем шанс lоб
        breakAnchorEtaSServe: 0.62, // при подаче: если ETA до пола < 0.62s — можно ломать anchor
        breakAnchorEtaSRally: 0.55,  // в розыгрыше: ETA < 0.55s — можно ломать anchor
        prepInterceptEtaS: 0.70      // при ETA < 0.70s — готовимся к перехвату (prepareIntercept)
      },
      dropBackHoldSec:1.75,
      coverMidHoldSec:0.50,
      thirdBallCompress: { tK:0.22, yStep:80 },
      opponentCornerMidBias:0.30,
      lobRisk: { base:0.45, floatK:0.25, farFromNetK:0.15, vulnK:0.35 }
    },
    split: {
      durationCross: 0.08, // split-step duration after cross-net (60–90ms)
      durationBleed: 0.12, // bleed duration after hit
      dampMax: 0.55,       // maximum damping multiplier
      nudgeMax: 6,         // maximum micro-nudge in cm
    },
    spinVertK: 0.022,
    spinBounceK: 0.06,
    spinDecayBounce: 0.88,
    floorBounce: { cor:0.95, friction:0.10, spinInfluence:0.16, spinDecay:0.65 },

    teamColors: { top: "#fff", bottom: "#000" },
    hudColors: { top: "#ff3b3b", bottom: "#00e0ff" },
    trailLen: 16,
    experimental: { teamRoles:false, serveBounce:false, safeBaseline:false, failRestart:false, smartShots:false },

    ballZ: { enabled:true, g:-980, scaleK:0.0022, maxScale:1.8,
      hitZ:{ maxReach:360, volleyMax:110, overheadMin:140, overheadMax:300, smashMin:160, smashMax:360 } },

    backMinVy:3.6, backNearDist:180, backPredictMul:0.6,
    attackNetOffset:150, defendNetOffset:260, neutralNetOffset:310,
    tacticInertia: { attackRise:0.12, attackFall:0.06, defendRise:0.10, defendFall:0.08 },
    coverageMix:0.5,
    coverage: {
      guardK:0.60,
      antiClusterK:0.46,
      minSepX:340,
      minGapY:260,
      zoneBias:0.20,
      zoneBiasOwn:0.06,
      quarterAnchorSpan:220,
      zoneDepth:160
    },
    laneBias: { k:0.22, crossSlack:70 },
    midline: { slack:80, cooldown:0.9 },
    opponentPressure: { depthMax:120, narrowK:0.10, netDistRef:260 },
    possession: { weights:{ ourNetPresence:0.95, oppNetPresence:1.05, ballQuality:0.65, afterLob:0.85 }, tau:0.18 },
    defensePatience: { streakTarget:3, lobBonus:0.25, centerBias:0.20, decayOnNeutral:0.5 },
    oneUpOneBack: { enabled: false, oppDeepThreshold: 1200 },
    australianFormation: { enabled: false, chance: 0.2 },
    stamina: {
      // legacy movement parameters (used by move.js drains)
      max:100, regen:16, sprintDrain:12, sprintAccelMul:1.6, sprintSpeedMul:1.25,
      autoStartDist:320, autoStopDist:140, cooldownT:0.8, regenDelayAfterDrain:0.5,

      // conditioning module (HUD-friendly)
      emit: true,            // включить пульсы в HUD
      kMove: 0.002,          // базовая цена за движение (в 2x медленнее дренаж)
      kSprint: 3.0,          // цена за спринт (в 2x медленнее)
      regenIdle: 16.0,       // реген на покое — быстрее возвращается запас
      idleThresh: 0.30,      // что считаем покоем (скорость)
      sprintFloor: 1.0,      // раньше позволяем снова нажимать спринт

      // усталость (fatigue)
      fatigue: {
        enabled: true,
        emit: true,          // слать в HUD метрики усталости
        accumPerSec: 0.16,   // медленнее накапливаем усталость
        decayPerSec: 0.12,   // быстрее восстанавливаемся
        debuffMax: 0.28,     // помягче урезание базы спринта
        highThresh: 0.60,    // порог «высокая усталость»
        lowThresh: 0.30      // порог «восстановился»
      }
    },
    receiveIdle: { swayX:24, swayY:9, swaySpeed:2.6, padY:6, dampTowardNet:0.38 },
    receiveFeint: { enabled:true, triggerBeforeS:0.20, dy:60, dx:24 },
    // Receive positioning helpers (guards)
    receive: {
      minSepOnReceive: 110,
      minGapYOnReceive: 140,
      staggerY: 90,
      serveSidePad: 60,
      serveBackPad: 80,
      serveDepth: 420,
      serveOffsetY: 130,
      secondServeDepth: 460,
      splitPrimeDuration: 0.45,
      glassPrimeY: 115
    },
    shotPower: {
      glassBoost: 1.22,
      sideGlassBoost: 1.14,
      floorBoost: 1.18,
      floorEarlyBoost: 1.10
    },

    debug: {
      rallyLog: true,
      rallyLogAutoDownload: false,
      rallyLogPrefix: "rally"
    }
  };
}
