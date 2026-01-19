// src/config/useConfig.js
import { useRef } from "react";
import { createConfig } from "./defaults.js";

/**
 * Internal: build the config once, keep a legacy bridge, allow light overrides.
 * Also HMR-safe in dev (Vite) — reuses the same object on hot reload.
 */
function initConfig(overrides) {
  // Reuse cached cfg during HMR to avoid losing runtime tweaks
  if (import.meta?.env?.DEV && window.__cfgRef?.current) {
    return window.__cfgRef.current;
  }

  const cfg = createConfig();

  // --- Legacy AI bridge (one-time, without per-render mutation) ---
  // Expose cfg.decisions on cfg.ai.decisions, staying in sync both ways.
  cfg.ai = cfg.ai || {};
  try {
    Object.defineProperty(cfg.ai, "decisions", {
      configurable: true,
      get: () => cfg.decisions,
      set: (v) => { cfg.decisions = v; },
    });
  } catch (_) {
    // Fallback in very old engines
    cfg.ai.decisions = cfg.decisions;
  }

  // --- Optional lightweight overrides for debugging / URL knobs ---
  if (overrides && typeof overrides === "object") {
    Object.assign(cfg, overrides);
    if (overrides.ai && typeof overrides.ai === "object") {
      Object.assign(cfg.ai, overrides.ai);
    }
  }

  // Expose for HMR + console inspection
  if (import.meta?.env?.DEV) {
    window.__cfgRef = { current: cfg };
  }

  return cfg;
}

/**
 * One-time config creation with a legacy AI bridge preserved.
 * Returns a ref-like object { current, patch } where `patch(partial)` mutates
 * the existing config without changing the reference (good for React deps).
 *
 * @param {object=} overrides – optional runtime tweaks for debug
 * @returns {{ current: any, patch: (partial:object)=>void }}
 */
export function useConfig(overrides) {
  const cfgRef = useRef(null);
  if (!cfgRef.current) {
    cfgRef.current = initConfig(overrides);
  }

  // Tiny helper: patch in-place without breaking identity
  const patch = (partial) => {
    if (partial && typeof partial === "object") {
      Object.assign(cfgRef.current, partial);
    }
  };

  // Keep the same API shape as useRef, but with a friendly patch helper
  return Object.assign(cfgRef, { patch });
}