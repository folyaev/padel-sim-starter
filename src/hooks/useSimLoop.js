// src/hooks/useSimLoop.js
import { useEffect, useRef } from "react";
import { draw } from "../render/draw/draw.js";
import { processUiEvents } from "../render/hud/emitters.js";
import { playSound } from "../audio/sfx.js";

/**
 * Runs the simulation RAF loop with fixed-step physics (default 60Hz physics),
 * minimal re-subscriptions, and lightweight perf stats.
 */
export function useSimLoop({
  canvasRef,
  stateRef,
  cfg,
  speed,
  running,
  hud,
  sfx,
  step,
  possTsRef,
  setPoss,
  setFaultHUD,
  setTestLog,
  playersTsRef,
  setHudPlayers,
  ballTsRef,
  setHudBall
}){
  const rafRef = useRef(0);

  // Keep latest props in refs to avoid tearing & needless effect restarts
  const cfgRef  = useRef(cfg);  useEffect(()=>{ cfgRef.current = cfg; }, [cfg]);
  const hudRef  = useRef(hud);  useEffect(()=>{ hudRef.current = hud; }, [hud]);
  const sfxRef  = useRef(sfx);  useEffect(()=>{ sfxRef.current = sfx; }, [sfx]);
  const stepRef = useRef(step); useEffect(()=>{ stepRef.current = step; }, [step]);

  // Perf stats (exposed to window for HUD/console)
  const statsRef = useRef({ fps: 0, dropped: 0, frames: 0, lastTs: 0, stepOverflows: 0 });

  useEffect(()=>{
    const c = canvasRef.current; if(!c) return;
    const ctx = c.getContext('2d');

    let lastTime = performance.now();
    let acc = 0; // accumulated ms
    let droppedBacklog = 0;

    // fps meter
    let fpsFrames = 0;
    let fpsT0 = lastTime;

    const loop = (t)=>{
      const now = t || performance.now();
      const raw = now - lastTime;
      const delta = Math.min(raw, 100); // cap long tab switches to 100ms
      const eff = Number.isFinite(speed) ? Math.max(0, speed) : 1;
      acc += delta * eff; // speed slider (>=0)
      lastTime = now;

      // Auto-detect refresh rate once if cfg.sim.hz not provided
      if (!cfgRef.current?.sim?.hz && typeof window !== "undefined") {
        if (!window._autoHzChecked) {
          window._autoHzChecked = true;
          let rafCount = 0;
          let start = performance.now();
          const measure = (t) => {
            rafCount++;
            if (t - start < 500) { // measure for half a second
              requestAnimationFrame(measure);
            } else {
              const estHz = Math.round((rafCount * 1000) / (t - start));
              window._detectedHz = estHz;
              try {
                if (!window._autoHzLogged) {
                  window._autoHzLogged = true;
                  console.info(`[sim] display refresh ≈ ${estHz} Hz (auto-detected)`);
                }
              } catch(_) {}
            }
          };
          requestAnimationFrame(measure);
        }
      }

      // Allow runtime change of physics Hz via cfg.sim.hz (default 60 or auto-detected if followDisplay)
      const useDisplayHz = !!(cfgRef.current?.sim?.followDisplay);
      const hz = Math.max(
        1,
        Math.min(240, cfgRef.current?.sim?.hz || (useDisplayHz ? (window._detectedHz || 60) : 60))
      );
      try {
        const src = (cfgRef.current?.sim?.hz
          ? 'config'
          : (useDisplayHz
              ? (window._detectedHz ? 'auto' : 'default')
              : 'default'));
        if (!window._hzChoiceLogged || window._hzChoiceLoggedVal !== hz || window._hzChoiceLoggedSrc !== src) {
          window._hzChoiceLogged = true;
          window._hzChoiceLoggedVal = hz;
          window._hzChoiceLoggedSrc = src;
          console.info(`[sim] physics Hz = ${hz} (${src})`);
        }
      } catch(_) {}

      const fixedDtMs = 1000 / hz;
      const fixedDtSec = fixedDtMs / 1000;

      const ev = [];
      let steps = 0;
      const maxSteps = 5; // avoid spiral-of-death catchup
      while (acc >= fixedDtMs && steps++ < maxSteps) {
        try{
          // step(state, cfg, speedMul=1, events, dtSeconds)
          stepRef.current?.(stateRef.current, cfgRef.current, 1, ev, fixedDtSec);
        }catch(err){
          setTestLog(prev => (prev ? prev + "\n" : "") + "⚠️ step error: " + (err?.message || String(err)));
        }
        acc -= fixedDtMs;
      }
      if (steps >= maxSteps && acc >= fixedDtMs) {
        // drop backlog; we'll catch up visually next frames
        acc = 0;
        droppedBacklog++;
      }

      // Draw with the latest HUD/cfg
      try {
        draw(ctx, stateRef.current, cfgRef.current, c, hudRef.current);
      } catch(_) { /* keep loop alive */ }

      // HUD/state bridging & UI events
      try {
        processUiEvents({
          ev,
          state: stateRef.current,
          cfg: cfgRef.current,
          now,
          possTsRef,
          setPoss,
          setFaultHUD,
          setTestLog,
          playersTsRef,
          setHudPlayers,
          ballTsRef,
          setHudBall
        });
        if (typeof window !== 'undefined') {
          const s = stateRef.current || {};
          const tVal = s.t ?? s.tick ?? s.frame ?? s.clock?.frame ?? s.clock?.t ?? 0;
          window.lastFrameState = {
            t: tVal,
            phase: s.phase,
            halfFirstHold: s.halfFirstHold,
            awaitLandingTeam: s.awaitLandingTeam,
            floorLatched: s.floorLatched,
            splitStepTop: s.splitStepTop,
            splitStepBot: s.splitStepBot,
            hunterLock: s.hunterLock,
            coverAnchorForce: s.coverAnchorForce,
          };
        }
      } catch(_) { /* never break the sim */ }

      // SFX
      if (sfxRef.current && ev.length){
        try { ev.forEach(e => playSound(e.type, e)); } catch(_) { /* ignore */ }
      }

      // FPS meter update once per ~1s
      fpsFrames++;
      const dtMeter = now - fpsT0;
      if (dtMeter >= 1000) {
        const fps = Math.round((fpsFrames * 1000) / Math.max(1, dtMeter));
        statsRef.current = { fps, dropped: droppedBacklog, frames: fpsFrames, lastTs: now, stepOverflows: droppedBacklog };
        if (typeof window !== 'undefined') window.fpsStats = statsRef.current;
        fpsFrames = 0; fpsT0 = now; droppedBacklog = 0;
      }

      if (running) {
        rafRef.current = requestAnimationFrame(loop);
      }
    };

    if (running) rafRef.current = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(rafRef.current); rafRef.current = 0; };
  // Intentionally keep deps minimal; cfg/hud/sfx/step are read via refs
  }, [canvasRef, stateRef, speed, running, possTsRef, setPoss, setFaultHUD, setTestLog, playersTsRef, setHudPlayers, ballTsRef, setHudBall]);
}
