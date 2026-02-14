// src/config/failModeTuning.js
// Applies and reverts extensive tuning when Fail mode is toggled.
function clone(obj){
  return obj ? JSON.parse(JSON.stringify(obj)) : obj;
}

function ensureStore(cfg){
  if (!cfg._failModeTuning){
    cfg._failModeTuning = { enabled: false, backup: null };
  }
  return cfg._failModeTuning;
}

function makeBackup(cfg){
  return {
    baseBallSpeed: cfg.baseBallSpeed,
    hitBoost: cfg.hitBoost,
    ballSpeedMul: cfg.ballSpeedMul,
    minVyAfterHit: cfg.minVyAfterHit,
    maxSpeed: cfg.maxSpeed,
    maxAccel: cfg.maxAccel,
    pursuit: clone(cfg.pursuit),
    react: clone(cfg.react),
    stamina: clone(cfg.stamina),
    coverage: clone(cfg.coverage),
    laneBias: clone(cfg.laneBias),
    ai: clone({
      sideNearDist: cfg.ai?.sideNearDist,
      sideMinVx: cfg.ai?.sideMinVx,
      hunterLockTFrames: cfg.ai?.hunterLockTFrames,
    }),
    decisions: clone({
      defense: { tBackLobMs: cfg.decisions?.defense?.tBackLobMs },
      receive: {
        forceDriveT: cfg.decisions?.receive?.forceDriveT,
        holdSec: cfg.decisions?.receive?.holdSec,
      }
    }),
    skill: clone(cfg.skill),
    teamSkill: clone(cfg.teamSkill),
    shots: clone({
      smash: { spMul: cfg.shots?.smash?.spMul },
      bandeja: { spMul: cfg.shots?.bandeja?.spMul },
      vibora: { spMul: cfg.shots?.vibora?.spMul },
      kickSmash: { spMul: cfg.shots?.kickSmash?.spMul },
      volley: { spMul: cfg.shots?.volley?.spMul },
      lob: { spMul: cfg.shots?.lob?.spMul },
      drop: { spMul: cfg.shots?.drop?.spMul },
      chiquita: { spMul: cfg.shots?.chiquita?.spMul },
      contrapared: { spMul: cfg.shots?.contrapared?.spMul },
    }),
    shotsProb: clone(cfg.shotsProb),
    net: clone({
      clearanceMargin: cfg.net?.clearanceMargin
    }),
    failMode: clone(cfg.failMode)
  };
}

function applyTuning(cfg, backup){
  cfg.baseBallSpeed = backup.baseBallSpeed * 0.80;
  cfg.hitBoost = backup.hitBoost * 0.82;
  cfg.ballSpeedMul = backup.ballSpeedMul * 0.90;
  cfg.minVyAfterHit = backup.minVyAfterHit * 0.80;

  cfg.maxSpeed = backup.maxSpeed * 1.26;
  cfg.maxAccel = backup.maxAccel * 1.32;
  if (cfg.pursuit){
    cfg.pursuit.d1 = (backup.pursuit?.d1 ?? cfg.pursuit.d1) * 0.72;
    cfg.pursuit.d2 = (backup.pursuit?.d2 ?? cfg.pursuit.d2) * 0.84;
    cfg.pursuit.accelMulMax = (backup.pursuit?.accelMulMax ?? cfg.pursuit.accelMulMax) * 1.16;
    cfg.pursuit.speedMulMax = (backup.pursuit?.speedMulMax ?? cfg.pursuit.speedMulMax) * 1.18;
  }

  if (cfg.react){
    cfg.react.base = (backup.react?.base ?? cfg.react.base) * 0.62;
    cfg.react.netBonus = (backup.react?.netBonus ?? cfg.react.netBonus) * 0.75;
  }

  if (cfg.stamina){
    cfg.stamina.regen = (backup.stamina?.regen ?? cfg.stamina.regen) * 1.2;
    cfg.stamina.sprintDrain = (backup.stamina?.sprintDrain ?? cfg.stamina.sprintDrain) * 0.7;
    cfg.stamina.regenDelayAfterDrain = (backup.stamina?.regenDelayAfterDrain ?? cfg.stamina.regenDelayAfterDrain) * 0.6;
    cfg.stamina.autoStartDist = (backup.stamina?.autoStartDist ?? cfg.stamina.autoStartDist) * 0.82;
    cfg.stamina.autoStopDist = (backup.stamina?.autoStopDist ?? cfg.stamina.autoStopDist) * 0.85;
    cfg.stamina.cooldownT = (backup.stamina?.cooldownT ?? cfg.stamina.cooldownT) * 0.7;
    cfg.stamina.sprintSpeedMul = (backup.stamina?.sprintSpeedMul ?? cfg.stamina.sprintSpeedMul) * 1.08;
    cfg.stamina.sprintAccelMul = (backup.stamina?.sprintAccelMul ?? cfg.stamina.sprintAccelMul) * 1.05;
    cfg.stamina.kMove = (backup.stamina?.kMove ?? cfg.stamina.kMove) * 0.75;
    cfg.stamina.kSprint = (backup.stamina?.kSprint ?? cfg.stamina.kSprint) * 0.8;
    cfg.stamina.regenIdle = (backup.stamina?.regenIdle ?? cfg.stamina.regenIdle) * 1.15;
    if (cfg.stamina.fatigue && backup.stamina?.fatigue){
      cfg.stamina.fatigue.accumPerSec = backup.stamina.fatigue.accumPerSec * 0.75;
      cfg.stamina.fatigue.decayPerSec = backup.stamina.fatigue.decayPerSec * 1.25;
      cfg.stamina.fatigue.debuffMax = backup.stamina.fatigue.debuffMax * 0.8;
    }
  }

  if (cfg.coverage){
    cfg.coverage.guardK = (backup.coverage?.guardK ?? cfg.coverage.guardK) * 1.3;
    cfg.coverage.antiClusterK = (backup.coverage?.antiClusterK ?? cfg.coverage.antiClusterK) * 1.1;
    cfg.coverage.minSepX = Math.max(140, Math.round((backup.coverage?.minSepX ?? cfg.coverage.minSepX) * 0.85));
    cfg.coverage.minGapY = Math.max(120, Math.round((backup.coverage?.minGapY ?? cfg.coverage.minGapY) * 0.9));
  }

  if (cfg.laneBias){
    cfg.laneBias.crossSlack = Math.max(40, Math.round((backup.laneBias?.crossSlack ?? cfg.laneBias.crossSlack) * 0.85));
  }

  if (cfg.ai){
    if (backup.ai){
      if (backup.ai.sideNearDist != null) cfg.ai.sideNearDist = backup.ai.sideNearDist * 1.1;
      if (backup.ai.sideMinVx != null) cfg.ai.sideMinVx = backup.ai.sideMinVx * 0.8;
      if (backup.ai.hunterLockTFrames != null) cfg.ai.hunterLockTFrames = Math.round(backup.ai.hunterLockTFrames * 1.2);
    }
  }

  if (cfg.decisions){
    if (cfg.decisions.defense && backup.decisions?.defense){
      cfg.decisions.defense.tBackLobMs = Math.round((backup.decisions.defense.tBackLobMs ?? cfg.decisions.defense.tBackLobMs) * 1.15);
    }
    if (cfg.decisions.receive && backup.decisions?.receive){
      cfg.decisions.receive.forceDriveT = (backup.decisions.receive.forceDriveT ?? cfg.decisions.receive.forceDriveT) * 0.7;
      cfg.decisions.receive.holdSec = (backup.decisions.receive.holdSec ?? cfg.decisions.receive.holdSec) * 1.25;
    }
  }

  if (cfg.skill && backup.skill){
    cfg.skill.aimStdDeg = (backup.skill.aimStdDeg ?? cfg.skill.aimStdDeg) * 0.65;
    cfg.skill.speedJitter = (backup.skill.speedJitter ?? cfg.skill.speedJitter) * 0.8;
    cfg.skill.spinJitter = (backup.skill.spinJitter ?? cfg.skill.spinJitter) * 0.8;
  }

  if (cfg.teamSkill && backup.teamSkill){
    if (cfg.teamSkill.top && backup.teamSkill.top){
      cfg.teamSkill.top.aimStdDeg = (backup.teamSkill.top.aimStdDeg ?? cfg.teamSkill.top.aimStdDeg) * 0.8;
      cfg.teamSkill.top.speedJitter = (backup.teamSkill.top.speedJitter ?? cfg.teamSkill.top.speedJitter) * 0.85;
      cfg.teamSkill.top.spinJitter = (backup.teamSkill.top.spinJitter ?? cfg.teamSkill.top.spinJitter) * 0.85;
    }
    if (cfg.teamSkill.bottom && backup.teamSkill.bottom){
      cfg.teamSkill.bottom.aimStdDeg = (backup.teamSkill.bottom.aimStdDeg ?? cfg.teamSkill.bottom.aimStdDeg) * 0.75;
      cfg.teamSkill.bottom.speedJitter = (backup.teamSkill.bottom.speedJitter ?? cfg.teamSkill.bottom.speedJitter) * 0.8;
      cfg.teamSkill.bottom.spinJitter = (backup.teamSkill.bottom.spinJitter ?? cfg.teamSkill.bottom.spinJitter) * 0.8;
    }
  }

  if (cfg.shots && backup.shots){
    if (cfg.shots.smash && backup.shots.smash) cfg.shots.smash.spMul = backup.shots.smash.spMul * 0.85;
    if (cfg.shots.bandeja && backup.shots.bandeja) cfg.shots.bandeja.spMul = backup.shots.bandeja.spMul * 0.92;
    if (cfg.shots.vibora && backup.shots.vibora) cfg.shots.vibora.spMul = backup.shots.vibora.spMul * 0.92;
    if (cfg.shots.kickSmash && backup.shots.kickSmash) cfg.shots.kickSmash.spMul = backup.shots.kickSmash.spMul * 0.9;
    if (cfg.shots.volley && backup.shots.volley) cfg.shots.volley.spMul = backup.shots.volley.spMul * 0.9;
    if (cfg.shots.lob && backup.shots.lob) cfg.shots.lob.spMul = backup.shots.lob.spMul * 1.05;
    if (cfg.shots.drop && backup.shots.drop) cfg.shots.drop.spMul = backup.shots.drop.spMul * 0.85;
    if (cfg.shots.chiquita && backup.shots.chiquita) cfg.shots.chiquita.spMul = backup.shots.chiquita.spMul * 0.85;
    if (cfg.shots.contrapared && backup.shots.contrapared) cfg.shots.contrapared.spMul = backup.shots.contrapared.spMul * 0.92;
  }

  if (cfg.shotsProb && backup.shotsProb){
    cfg.shotsProb.smash = Math.max(0, backup.shotsProb.smash * 0.55);
    cfg.shotsProb.bandeja = Math.min(1, backup.shotsProb.bandeja * 1.1);
    cfg.shotsProb.vibora = Math.min(1, backup.shotsProb.vibora * 1.05);
    cfg.shotsProb.lobBase = Math.min(1, backup.shotsProb.lobBase * 1.2);
    cfg.shotsProb.cross = Math.min(1, backup.shotsProb.cross * 1.05);
  }
  if (cfg.net){
    const baseClear = backup.net?.clearanceMargin ?? cfg.net.clearanceMargin ?? 8;
    cfg.net.clearanceMargin = Math.min(28, baseClear + 8);
  }

  cfg.failMode = {
    minTouchesPerSide: 0,
    enforcePerSide: false,
    safeWindowExtraLobChance: 0.35,
    safeWindowSpeedMul: 0.72,
    riskUnlockTouches: 1,
    dropChance: 0.05,
    smashUnlockHits: 4,
    safeWindowLobSpeedMul: 1.12,
    safeWindowLobMinMul: 1.0,
    safeWindowLobDepth: 260,
  };
}

function restoreFromBackup(cfg, backup){
  if (!backup) return;
  cfg.baseBallSpeed = backup.baseBallSpeed;
  cfg.hitBoost = backup.hitBoost;
  cfg.ballSpeedMul = backup.ballSpeedMul;
  cfg.minVyAfterHit = backup.minVyAfterHit;
  cfg.maxSpeed = backup.maxSpeed;
  cfg.maxAccel = backup.maxAccel;
  if (backup.pursuit) cfg.pursuit = clone(backup.pursuit);
  if (backup.react) cfg.react = clone(backup.react);
  if (backup.stamina) cfg.stamina = clone(backup.stamina);
  if (backup.coverage) cfg.coverage = clone(backup.coverage);
  if (backup.laneBias) cfg.laneBias = clone(backup.laneBias);
  if (cfg.ai && backup.ai){
    if (backup.ai.sideNearDist != null) cfg.ai.sideNearDist = backup.ai.sideNearDist;
    if (backup.ai.sideMinVx != null) cfg.ai.sideMinVx = backup.ai.sideMinVx;
    if (backup.ai.hunterLockTFrames != null) cfg.ai.hunterLockTFrames = backup.ai.hunterLockTFrames;
  }
  if (cfg.decisions && backup.decisions){
    if (cfg.decisions.defense && backup.decisions.defense){
      cfg.decisions.defense.tBackLobMs = backup.decisions.defense.tBackLobMs;
    }
    if (cfg.decisions.receive && backup.decisions.receive){
      cfg.decisions.receive.forceDriveT = backup.decisions.receive.forceDriveT;
      cfg.decisions.receive.holdSec = backup.decisions.receive.holdSec;
    }
  }
  if (backup.skill) cfg.skill = clone(backup.skill);
  if (backup.teamSkill) cfg.teamSkill = clone(backup.teamSkill);
  if (cfg.shots && backup.shots){
    for (const key of Object.keys(backup.shots)){
      if (cfg.shots[key] && backup.shots[key]){
        cfg.shots[key].spMul = backup.shots[key].spMul;
      }
    }
  }
  if (backup.shotsProb) cfg.shotsProb = clone(backup.shotsProb);
  if (cfg.net && backup.net){
    cfg.net.clearanceMargin = backup.net.clearanceMargin;
  }
  cfg.failMode = backup.failMode ? clone(backup.failMode) : undefined;
}

export function applyFailModeTuning(cfg, enabled){
  if (!cfg) return;
  const store = ensureStore(cfg);
  const want = !!enabled;
  if (want === store.enabled) return;

  if (want){
    if (!store.backup){
      store.backup = makeBackup(cfg);
    }
    applyTuning(cfg, store.backup);
    store.enabled = true;
  } else {
    restoreFromBackup(cfg, store.backup);
    store.enabled = false;
  }
}
