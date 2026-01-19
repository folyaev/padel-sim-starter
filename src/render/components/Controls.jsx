// src/render/components/Controls.jsx
import React from "react";
import AIKnobs from "./AIKnobs.jsx";

export default function Controls({
  running,
  onToggleRunning,
  onReset,
  sfx,
  onToggleSfx,
  hud,
  onToggleHud,
  knobsOpen,
  onToggleKnobs,
  onRunTests,
  speed,
  onSpeedChange,
  cfg,
  forceUI,
}) {
  return (
    <>
      <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[9999] w-full max-w-[900px] flex flex-wrap items-center gap-3 hud-panel">
        <button onClick={onToggleRunning} className="hud-btn hud-btn--primary">
          {running ? "Pause" : "Play"}
        </button>

        <button onClick={onReset} className="hud-btn hud-btn--muted">
          Reset
        </button>

        <button onClick={onToggleSfx} className="hud-btn hud-btn--accent">
          Sound: {sfx ? "On" : "Off"}
        </button>

        <button onClick={onToggleKnobs} className="hud-btn hud-btn--accent">
          AI knobs
        </button>

        <label className="flex items-center gap-2 ml-auto text-sm opacity-95 text-white select-none">
          <input
            type="checkbox"
            checked={hud}
            onChange={(e) => onToggleHud(e.target.checked)}
          />
          <span>HUD</span>
        </label>

        <label className="flex items-center gap-2 text-sm opacity-95 text-white select-none">
          <input
            type="checkbox"
            checked={!!cfg.experimental.failRestart}
            onChange={(e) => {
              cfg.experimental.failRestart = !!e.target.checked;
              forceUI((x) => x + 1);
            }}
          />
          <span>Fail</span>
        </label>

        <div className="flex items-center gap-2">
          <button onClick={onRunTests} className="hud-btn hud-btn--primary">
            Run tests
          </button>
        </div>

        <div className="flex items-center gap-2">
          <label className="text-sm opacity-95 text-white">Speed</label>
          <input
            type="range"
            min={0.5}
            max={2}
            step={0.01}
            value={speed}
            onChange={(e) => onSpeedChange(parseFloat(e.target.value))}
            className="accent-emerald-400"
          />
          <span className="w-10 text-right tabular-nums">{speed.toFixed(2)}×</span>
        </div>
      </div>

      {knobsOpen && (
        <AIKnobs cfg={cfg} forceUI={forceUI} />
      )}
    </>
  );
}
