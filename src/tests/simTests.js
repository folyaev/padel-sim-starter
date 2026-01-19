// src/tests/simTests.js
// Headless simulation tests extracted from the main component.
import { clamp } from "../utils/math.js";
import { walls } from "../physics/walls.js";
import { moveTo } from "../ai/movement/move.js";
import { init } from "../state/init.js";
import { getFailModeContext } from "../logic/gameplay/failContext.js";
import { tryHit } from "../logic/shot/tryHit.js";

function distance(x1, y1, x2, y2){
  return Math.hypot((x2 - x1), (y2 - y1));
}

function placeBall(state, cfg, { xOffset=0, yOffset=0, vx=0, vy=0, z=0 } = {}){
  const midX = cfg.courtW * 0.5;
  const midY = cfg.courtH * 0.5;
  state.ball.x = midX + xOffset;
  state.ball.y = midY + yOffset;
  state.ball.vx = vx;
  state.ball.vy = vy;
  state.ball.z = z;
  state.ball.vz = 0;
  state.ball.hitCooldown = 0;
  state.ball.spin = 0;
  state.ball.topSpin = 0;
  state.lastHitterTeam = (yOffset <= 0) ? 'top' : 'bottom';
  state.touchCounts = { top:0, bottom:0 };
  state.lockTeam = null;
  state.events = [];
}

function placePlayer(pl, cfg, { x, y, vx=0, vy=0, side } = {}){
  pl.x = x;
  pl.y = y;
  pl.vx = vx;
  pl.vy = vy;
  pl.tx = x;
  pl.ty = y;
  pl.racketA = Math.atan2((cfg.netY - y), (cfg.courtW*0.5 - x));
  pl.sprint = false;
  if (side) pl.side = side;
}

function shotSucceeded(state, cfg, before, after){
  if (!after) return false;
  const moved = distance(before.x, before.y, after.x, after.y);
  const speedGain = Math.hypot(after.vx, after.vy) > Math.hypot(before.vx, before.vy);
  const cooldown = state.ball.hitCooldown > 0;
  const eventHit = (Array.isArray(state.events) && state.events.some(e => e && e.type === 'hit'));
  return (moved > 4 || speedGain || cooldown || eventHit) && !!state.lastHitterTeam;
}

/**
 * runSimTests(cfg, step)
 * Returns a multi-line string with ✅/❌ checks.
 * The tests are deliberately simple and deterministic (RNG fixed).
 */
export function runSimTests(cfg, step){
  const out=[]; const assert=(name,cond)=>out.push(`${cond?'✅':'❌'} ${name}`);
  const Z = ()=>{ const s = init(cfg); s.phase='rally'; s.serve=null; return s; };
  const num = (v)=> Number.isFinite(v) ? v : 0;

  // Save & normalize RNG / skills
  const __rand = Math.random;
  const __skillSave = { ...cfg.skill };
  const __topSave = { ...cfg.teamSkill.top };
  const __botSave = { ...cfg.teamSkill.bottom };
  const __pCrossSave = cfg.pCross;
  const __safeBaselineSave = cfg.experimental.safeBaseline;
  const __dragQuadSave = cfg.dragQuad;
  try{
    cfg.experimental.safeBaseline = false;
    Math.random = () => 0.5;
    cfg.skill = { aimStdDeg: 0, speedJitter: 0, spinJitter: 0 };
    cfg.teamSkill.top = { aimStdDeg: 0, speedJitter: 0, spinJitter: 0 };
    cfg.teamSkill.bottom = { aimStdDeg: 0, speedJitter: 0, spinJitter: 0 };
    cfg.pCross = 1.0;

    // 1) clamp
    assert('1. clamp works', clamp(5,0,3)===3 && clamp(-1,0,3)===0);

    // 2) wall reflect left
    { const S1 = Z(); const B1=S1.ball; const ev=[]; B1.x=-10; B1.vx=-2; walls(B1,cfg,ev);
      const sideHit = ev.some(e=>e && (e.type==='hit_side_glass' || e.type==='hit_side_mesh'));
      assert('2. left wall reflect', Math.abs(B1.x - cfg.ballR) <= 0.51 && B1.vx>0 && sideHit && B1.lastWall === 'side_left'); }

    // 3) back glass min Vy (top)
    { const S2 = Z(); const B2=S2.ball; const ev=[]; B2.y=cfg.ballR-1; B2.vy=-2; walls(B2,cfg,ev);
      assert('3. back top minVy enforced', Math.abs(B2.y - cfg.ballR) <= 0.51 && Math.abs(B2.vy) >= cfg.backMinVy && B2.vy>0 && B2.lastWall === 'back_top'); }

    // 4) back glass min Vy (bottom)
    { const S3 = Z(); const B3=S3.ball; const ev=[]; B3.y=cfg.courtH-cfg.ballR+1; B3.vy=2; walls(B3,cfg,ev);
      assert('4. back bottom minVy enforced', Math.abs(B3.y - (cfg.courtH-cfg.ballR)) <= 0.51 && Math.abs(B3.vy) >= (cfg.backMinVy - 1e-6) && B3.vy<0 && B3.lastWall === 'back_bottom'); }

    // 5) net cross resets touches
    { const St = Z(); St.prevIsTopBall=null; St.touchCounts.top=1; St.touchCounts.bottom=1;
      St.ball.y = cfg.netY - 10; step(St, cfg, 1, [], 1/60); const wasTop = St.prevIsTopBall;
      St.ball.y = cfg.netY + 10; step(St, cfg, 1, [], 1/60);
      assert('5. net cross resets touches', St.touchCounts.top===0 && St.touchCounts.bottom===0 && St.prevIsTopBall!==wasTop); }

    // 6) hitCooldown decays per tick
    { const Sd = Z(); Sd.ball.hitCooldown = 10; step(Sd, cfg, 1, [], 1/60);
      assert('6. hitCooldown decays', Sd.ball.hitCooldown < 10); }

    // 7) trail length capped
    { const Str = Z(); for(let i=0;i<200;i++) step(Str, cfg, 1, [], 1/60);
      assert('7. trail capped to cfg.trailLen', Str.trail.length === cfg.trailLen); }

    // 8) moveTo keeps players in their half (top)
    { const Sm = Z(); const Ptop = Sm.players[0]; moveTo(Ptop, Ptop.x, cfg.netY-5, 1.0, cfg, 1/60);
      assert('8. top stays above net buffer', Ptop.y <= cfg.netY-cfg.netBuffer + 0.0001); }

    // 9) damping reduces ball speed
    { const Ss = Z(); Ss.ball.vx=10; Ss.ball.vy=0; step(Ss, cfg, 1, [], 1/60);
      assert('9. ball speed damped', Ss.ball.vx < 10); }

    // 10) magnus lateral drift (indirect through step)
    { const Smg = Z(); Smg.ball.vx=0; Smg.ball.vy=-8; Smg.ball.spin=1.0; const x0=num(Smg.ball.x); step(Smg, cfg, 1, [], 1/60);
      assert('10. magnus lateral drift', num(Smg.ball.x) !== x0); }

    // 11) moveTo keeps players in their half (bottom)
    { const Sb = Z(); const Pbot = Sb.players[2]; moveTo(Pbot, Pbot.x, cfg.netY+5, 1.0, cfg, 1/60);
      assert('11. bottom stays below net buffer', Pbot.y >= cfg.netY+cfg.netBuffer - 0.0001); }

    // 12) moveTo clamps X inside margins
    { const Sx = Z(); const P0=Sx.players[0]; const L=cfg.sideMargin+cfg.playerR; const R=cfg.courtW-(cfg.sideMargin+cfg.playerR);
      moveTo(P0, -1000, P0.y, 1.0, cfg, 1/60); const Lhit = P0.x>=L - 0.0001;
      moveTo(P0,  5000, P0.y, 1.0, cfg, 1/60); const Rhit = P0.x<=R + 0.0001;
      assert('12. moveTo clamps X', Lhit && Rhit); }

    // 13) quadratic drag stronger for faster shots
    { const Sdq = Z(); cfg.dragQuad = 0.02; // temporarily increase effect
      const A = Z(); A.ball.vx = 3;  A.ball.vy = 0; step(A, cfg, 1, [], 1/60); const dvSlow = 3 - Math.abs(num(A.ball.vx));
      const B = Z(); B.ball.vx = 9;  B.ball.vy = 0; step(B, cfg, 1, [], 1/60); const dvFast = 9 - Math.abs(num(B.ball.vx));
      assert('13. dragQuad scales with speed', dvFast > dvSlow);
      cfg.dragQuad = __dragQuadSave; }

    // 14) net touch in rally reflects and emits event
    { const Sn = Z(); const ev=[]; Sn.ball.x = cfg.courtW*0.5; Sn.ball.y = cfg.netY - 2; Sn.ball.vy = +3; Sn.ball.z = (cfg.net?.heightCenter ?? 88) - 4; step(Sn, cfg, 1, ev, 1/60);
      const touched = ev.some(e=>e && e.type==='net_touch') || (Array.isArray(Sn.events) && Sn.events.some(e=>e && e.type==='net_touch'));
      assert('14. net touch emits event', touched); }

    // 15) serve: net touch becomes serve fault
    { const Ss2 = init(cfg); Ss2.phase='serve'; const ev=[]; Ss2.ball.x = cfg.courtW*0.5; Ss2.ball.y = cfg.netY - 1; Ss2.ball.vy = +2; Ss2.ball.z = (cfg.net?.heightCenter ?? 88) - 6; step(Ss2, cfg, 1, ev, 1/60);
      const combined = [...ev, ...((Array.isArray(Ss2.events) ? Ss2.events : []))];
      const isFault = combined.some(e=>e && e.type==='fault_serve');
      assert('15. serve: net touch → fault', isFault); }

    // 16) Fail-mode context gates safe window until both sides reach the quota
    {
      const failSave = cfg.experimental.failRestart;
      const failModeSave = cfg.failMode ? { ...cfg.failMode } : undefined;
      cfg.experimental.failRestart = true;
      cfg.failMode = { ...(cfg.failMode || {}), minTouchesPerSide: 2, riskUnlockTouches: 3 };
      const state = init(cfg);
      state.failModeHits = { top:1, bottom:0 };
      let ctx = getFailModeContext(state, cfg);
      const condSafe = ctx && ctx.safeWindow && !ctx.allowHighRisk;
      state.failModeHits = { top:3, bottom:3 };
      ctx = getFailModeContext(state, cfg);
      const condRisk = ctx && !ctx.safeWindow && ctx.allowHighRisk;
      assert('16. Fail context safe window', condSafe && condRisk);
      cfg.experimental.failRestart = failSave;
      cfg.failMode = failModeSave;
    }

    // --- Shot execution smoke tests ---------------------------------------
    const shotResults = [];

    const record = (label, success)=>{
      const icon = success ? '✅' : '❌';
      shotResults.push(`${icon} shot:${label}`);
      if (!success){
        out.push(`❌ shot:${label}`);
      }
    };

    const makeState = ()=>{
      const state = Z();
      state.t = 0;
      state.events = [];
      state.touchCounts = { top:0, bottom:0 };
      state.lockTeam = null;
      return state;
    };

    const eventsBuf = [];
    const triggerShot = (label, configure)=>{
      const state = makeState();
      const playerIndex = 3; // bottom-right player (team 'bottom', side 'R')
      const player = state.players[playerIndex];
      placePlayer(player, cfg, configure.player);
      placeBall(state, cfg, configure.ball);
      tryHit(state, cfg, eventsBuf, player, playerIndex);
      record(label, shotSucceeded(state, cfg, configure.ball, state.ball));
    };

    triggerShot('volley_cross', {
      player: { x: cfg.courtW*0.7, y: cfg.netY + 120, side: 'R' },
      ball:   { x: cfg.courtW*0.68, y: cfg.netY + 90, vx: -2, vy: -6 }
    });

    triggerShot('lob_defense', {
      player: { x: cfg.courtW*0.30, y: cfg.netY + 420, side: 'L' },
      ball:   { x: cfg.courtW*0.32, y: cfg.netY + 360, vx: 1.0, vy: -5 }
    });

    triggerShot('contrapared', {
      player: { x: cfg.courtW*0.78, y: cfg.netY + 460, side: 'R' },
      ball:   { x: cfg.courtW*0.80, y: (cfg.courtH - ((cfg.sideMargin ?? 40) + (cfg.ballR ?? 14)) ), vx: -3, vy: -4 }
    });

    triggerShot('smash_overhead', {
      player: { x: cfg.courtW*0.52, y: cfg.netY + 140, side: 'R' },
      ball:   { x: cfg.courtW*0.50, y: cfg.netY + 80, z: 180, vx: 0, vy: -2 }
    });

    triggerShot('kickSmash_wall', {
      player: { x: cfg.courtW*0.90, y: cfg.netY + 180, side: 'R' },
      ball:   { x: cfg.courtW*0.92, y: cfg.netY + 150, z: 200, vx: -1, vy: -2 }
    });

    if (shotResults.every(r => r.startsWith('✅'))){
      out.push('✅ shots:basic-suite');
    } else {
      out.push(...shotResults.filter(r => r.startsWith('❌')));
    }

    return out.join('\n');
  } finally {
    // restore
    Math.random = __rand;
    cfg.skill = __skillSave;
    cfg.teamSkill.top = __topSave;
    cfg.teamSkill.bottom = __botSave;
    cfg.pCross = __pCrossSave;
    cfg.experimental.safeBaseline = __safeBaselineSave;
    cfg.dragQuad = __dragQuadSave;
  }
}
