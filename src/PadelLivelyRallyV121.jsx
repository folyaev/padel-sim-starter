import React, { useRef, useState, useEffect } from "react";
import AdvancedHUD from "./render/components/AdvancedHUD.jsx";
import DetailedHUD from "./render/components/DetailedHUD.jsx";
import Overlays from "./render/components/Overlays.jsx";
import Controls from "./render/components/Controls.jsx";
import { registerStateBridge } from "./render/hud/emitters.js";
import { useConfig } from "./config/useConfig.js";
import { init } from "./state/init.js";
import { useRunTests } from "./tests/useRunTests.js";
import { ensureAudio } from "./audio/sfx.js";
import { useCanvasResize } from "./hooks/useCanvasResize.js";
import { useSimLoop } from "./hooks/useSimLoop.js";
import { step } from "./logic/frame/step.js";
import { applyGlassDecisions } from "./ai/prediction/glass.js";
import { applyStamina, resetStamina } from "./ai/conditioning/stamina.js";
import { downloadRallyJSON } from "./utils/logger.js";
import { applyFailModeTuning } from "./config/failModeTuning.js";

/**
 * Padel — Lively Rally (V12.1)
 * Quick fixes per feedback:
 * 1) Trail alpha restored and consistent.
 * 2) HUD with speeds (toggleable).
 * 3) Tests overlay has a Close (×) button.
 * 4) Players no longer "stall" after back-glass bounces: smarter prediction near back wall + min Vy after glass.
 */

export default function PadelLivelyRallyV121(){
  const canvasRef = useRef(null);
  const [running,setRunning] = useState(true);
  const [speed,setSpeed]   = useState(1);
  const [sfx,setSfx]       = useState(true);
  const [hud,setHud]       = useState(true);
  const [faultHUD,setFaultHUD] = useState(null); // { text:string, until:number }
  const [testLog,setTestLog] = useState("");
  const [knobsOpen, setKnobsOpen] = useState(false);
  const [, forceUI] = useState(0);
  // HUD: possession indicator state (throttled updates from RAF loop)
  const [poss, setPoss] = useState(0);
  const possTsRef = useRef(0);
  const [hudPlayers, setHudPlayers] = useState([]);
  const playersTsRef = useRef(0);
  const [hudBall, setHudBall] = useState({ speed: 0, z: 0 });
  const ballTsRef = useRef(0);

  const cfgRef = useConfig();
  const cfg = cfgRef.current; // keep local var for JSX props

  const failModeAppliedRef = useRef(null);
  const failEnabled = !!cfg?.experimental?.failRestart;
  if (failModeAppliedRef.current !== failEnabled){
    applyFailModeTuning(cfg, failEnabled);
    failModeAppliedRef.current = failEnabled;
  }

  const stateRef = useRef(init(cfg));

  useEffect(() => {
    try { if (stateRef.current) stateRef.current.justRestarted = true; } catch(_){}
  }, []);

  // Removed: stateRef.current.justRestarted = true;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.__hudDebug = {
        hudFlag: hud,
        hasAdvancedHUD: typeof AdvancedHUD === 'function',
        hasDetailedHUD: typeof DetailedHUD === 'function'
      };
    } catch(_){}
  }, [hud]);

  // Register HUD state bridge so team-level HUD events fan-out to player panels
  useEffect(() => {
    try { registerStateBridge(() => stateRef.current); } catch (_) {}
  }, []);

  const onRunTests = useRunTests(cfgRef, step, setTestLog);

  useCanvasResize(canvasRef);

  // Wrap core step with early-intercept decisions (no other files touched)
  const stepWithDecisions = (state, cfgLike, speedMul = 1, events = [], dt) => {
    const cfgResolved = (cfgLike && cfgLike.current) ? cfgLike.current : cfgLike;
    try {
      if (dt) applyStamina(state, cfgResolved, dt);
      const B = state?.ball || {};
      applyGlassDecisions(state, cfgResolved, events, B);
    } catch(_) { /* keep safe */ }
    return step(state, cfgLike, speedMul, events, dt);
  };

  useSimLoop({ canvasRef, stateRef, cfg, speed, running, hud, sfx, step: stepWithDecisions, possTsRef, setPoss, setFaultHUD, setTestLog, playersTsRef, setHudPlayers, ballTsRef, setHudBall });

  const frameIndex = stateRef.current?.t ?? 0;

  return (
    <div className="min-h-screen bg-neutral-900 text-neutral-100 flex flex-col items-center p-4 gap-4">
      <div className="flex-1 flex items-center justify-center w-full">
        <div className="w-full max-w-[900px] aspect-[1/2] rounded-2xl overflow-hidden shadow-xl bg-neutral-800 relative">
          <canvas ref={canvasRef} className="block w-full h-full" />
            {hud && (
              (
                <>
                  {/* Advanced HUD (primary) */}
                  <div className="absolute inset-0 pointer-events-none" style={{position:'absolute', inset:0, zIndex: 5000}}>
                    <AdvancedHUD
                      poss={poss}
                      hudPlayers={hudPlayers}
                      hudBall={hudBall}
                      showDownload={true}
                      onDownloadLog={() => {
                        try {
                          downloadRallyJSON(stateRef.current, cfg?.debug?.rallyLogPrefix || "rally");
                          setTestLog((s)=> (s? s+"\n" : "") + "[HUD] Rally JSON saved\n");
                        } catch(e){
                          const msg = (e && e.message) ? e.message : String(e);
                          setTestLog((s)=> (s? s+"\n" : "") + "[HUD] Failed to save rally JSON: " + msg + "\n");
                        }
                      }}
                      frameIndex={frameIndex}
                    />
                  </div>
                  {/* Detailed decisions panel (bottom overlay) */}
                  <div className="absolute inset-x-0 bottom-0 pointer-events-none" style={{ position:'absolute', left:0, right:0, bottom: 0, zIndex: 5001}}>
                    <DetailedHUD players={hudPlayers} panelHeight={120} offsetBottom={32} frameIndex={frameIndex} />
                  </div>
                </>
              )
            )}
          <Overlays faultHUD={faultHUD} testLog={testLog} onCloseTestLog={()=>setTestLog("")} legacyHUD={false} />
        </div>
      </div>
      <Controls
        running={running}
        onToggleRunning={()=>{ ensureAudio(); setRunning(v=>!v); }}
        onReset={()=>{ stateRef.current=init(cfg); stateRef.current.justRestarted = true; try{ resetStamina(stateRef.current); }catch(_){} ensureAudio(); }}
        sfx={sfx}
        onToggleSfx={()=>{ ensureAudio(); setSfx(v=>!v); }}
        hud={hud}
        onToggleHud={(v)=>setHud(!!v)}
        knobsOpen={knobsOpen}
        onToggleKnobs={()=>setKnobsOpen(v=>!v)}
        onRunTests={onRunTests}
        speed={speed}
        onSpeedChange={(val)=>setSpeed(val)}
        cfg={cfg}
        forceUI={forceUI}
      />
    </div>
  );
}
