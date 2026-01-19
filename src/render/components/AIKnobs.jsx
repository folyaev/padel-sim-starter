// src/render/components/AIKnobs.jsx
import React from "react";

const SHOT_ORDER = [
  "smash",
  "kickSmash",
  "bandeja",
  "vibora",
  "lob",
  "drop",
  "chiquita",
  "contrapared",
  "cross",
  "line",
];

const SHOT_LABELS = {
  smash: "Flat Smash",
  kickSmash: "Kick Smash",
  bandeja: "Bandeja",
  vibora: "Víbora",
  lob: "Lob",
  drop: "Drop Shot",
  chiquita: "Chiquita",
  contrapared: "Contrapared",
  cross: "Drive Cross",
  line: "Drive Down the Line",
};

const SHOT_HINTS = {
  smash: "Finisher when deep inside the flat-smash zone",
  kickSmash: "Side-wall kick smash from wide contact",
  bandeja: "Control overhead from the bandeja strip",
  vibora: "Aggressive slice overhead out of the side lane",
  lob: "Reset lob over the opponents",
  drop: "Soft drop into the front court",
  chiquita: "Chiquita at opponents' feet",
  contrapared: "Glass-rebound reset (contrapared)",
  cross: "Topspin cross-court drive",
  line: "Flat drive down the line",
};

function ensureToggles(cfg){
  if (!cfg.shotToggles) cfg.shotToggles = {};
  for (const shot of SHOT_ORDER){
    if (typeof cfg.shotToggles[shot] !== "boolean") {
      cfg.shotToggles[shot] = true;
    }
  }
  return cfg.shotToggles;
}

export default function AIKnobs({ cfg, forceUI }) {
  const toggles = ensureToggles(cfg);

  const setAll = (value) => {
    for (const shot of SHOT_ORDER){
      toggles[shot] = !!value;
    }
    forceUI((x) => x + 1);
  };

  const handleToggle = (shot) => (event) => {
    toggles[shot] = !!event.target.checked;
    forceUI((x) => x + 1);
  };

  return (
    <div className="w-full max-w-[900px] p-4 hud-panel flex flex-col gap-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="text-lg font-semibold tracking-tight">Shot Palette</div>
          <div className="text-xs opacity-70">Toggle which shots the AI is allowed to use during rally play.</div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setAll(true)}
            className="hud-btn hud-btn--muted text-xs"
          >
            Enable all
          </button>
          <button
            onClick={() => setAll(false)}
            className="hud-btn hud-btn--muted text-xs"
          >
            Disable all
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {SHOT_ORDER.map((shot) => (
          <label key={shot} className="flex items-start gap-2 text-sm text-white/90 bg-white/5 rounded-lg px-3 py-2 border border-white/10 hover:border-emerald-400/60 transition">
            <input
              type="checkbox"
              checked={toggles[shot] !== false}
              onChange={handleToggle(shot)}
              className="mt-1 accent-emerald-400"
            />
            <span className="flex-1 leading-tight">
              <span className="font-semibold block">{SHOT_LABELS[shot] || shot}</span>
              <span className="text-xs opacity-70">{SHOT_HINTS[shot] || ""}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
