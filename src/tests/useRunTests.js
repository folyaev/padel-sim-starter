// src/tests/useRunTests.js

/**
 * Hook-like helper to expose `runSimTests` to the HUD overlay.
 * Provides a stable callback to run simulation tests and update the HUD log.
 */
import { runSimTests } from "./simTests.js";

/**
 * Returns a stable callback to run simulation tests and push results to the HUD overlay.
 */
export function useRunTests(cfgRef, step, setTestLog){
  const prefixLog = (msg) => setTestLog(`[SimTests] ${msg}`);
  return ()=>{
    prefixLog('Running tests…');
    try{
      let text = runSimTests(cfgRef.current || cfgRef, step);
      text = text.trim().replace(/\r\n|\r|\n/g, '\n');
      prefixLog(text);
    }catch(e){
      let errMsg = '❌ Tests crashed:\n' + (e?.message || String(e));
      if (e?.stack) errMsg += '\n' + e.stack;
      prefixLog(errMsg);
    }
  };
}