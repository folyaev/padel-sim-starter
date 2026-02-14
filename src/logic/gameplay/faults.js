// src/logic/gameplay/faults.js
// Serve / FAIL-mode fault enforcement extracted from monolith
import { serveFault, resetRally, setupServeFrom } from "./serve.js";

function isOnRecvHalfFactory(cfg, B, recv){
  return (e = {})=>{
    const y = (e && typeof e.y === "number") ? e.y : (B?.y ?? 0);
    const netY = Number.isFinite(cfg?.netY) ? cfg.netY : 1000;
    return (y < netY ? "top" : "bottom") === recv;
  };
}

// FAIL mode: wall before floor on receiving side (glass or mesh)
export function applyFailModeFaults(state, cfg, events, B){
  if (!state || !cfg || !events) return;
  if (!(cfg.experimental?.failRestart && state.awaitLandingTeam)) return;

  const recv = state.awaitLandingTeam; // "top" | "bottom"
  const isOnRecvHalf = isOnRecvHalfFactory(cfg, B, recv);

  const hitGlass = events.some(e =>
    (e.type === "hit_back_glass" || e.type === "hit_side_glass") && isOnRecvHalf(e)
  );
  const hitMesh = events.some(e =>
    e.type === "hit_side_mesh" && isOnRecvHalf(e)
  );

  if (!state.floorLatched){
    if (hitGlass){
      events.push({ type: "fault_wall_before_bounce", recv });
      state.pendingReset = state.pendingReset || { type: "fault_wall_before_bounce", recv };
    } else if (hitMesh){
      events.push({ type: "fault_mesh_before_bounce", recv });
      state.pendingReset = state.pendingReset || { type: "fault_mesh_before_bounce", recv };
    }
  }
}

// Serve enforcement regardless of FAIL toggle
export function applyServeEnforcement(state, cfg, events, B){
  if (!state || !cfg || !events) return;
  if (!(state.serveJudge && state.awaitLandingTeam)) return;

  const recv = state.serveJudge.recv;
  const isOnRecvHalf = isOnRecvHalfFactory(cfg, B, recv);

  if (!state.serveJudge.landed){
    const hitGlass = events.some(e =>
      (e.type === "hit_back_glass" || e.type === "hit_side_glass") && isOnRecvHalf(e)
    );
    const hitMesh = events.some(e =>
      e.type === "hit_side_mesh" && isOnRecvHalf(e)
    );
    if (hitGlass || hitMesh){
      serveFault(state, cfg, events, "serve_wall_before_bounce");
    }
  }
}

// After a legal first bounce: fence contact on receiving side before return is a fault
export function applyPostServeMeshAfterBounce(state, cfg, events, B){
  if (!state || !cfg || !events) return;
  if (!(state.serveJudge && state.serveJudge.landed)) return;

  const recv = state.serveJudge.recv;
  const netY = Number.isFinite(cfg?.netY) ? cfg.netY : 1000;
  const meshOnRecv = events.some(
    e => e.type === "hit_side_mesh" && ((e.y < netY ? "top" : "bottom") === recv)
  );

  if (meshOnRecv){
    // In FAIL-restart mode, treat fence-after-bounce on serve as a LET (replay same attempt)
    if (cfg?.experimental?.failRestart && state.serveJudge){
      const sj = state.serveJudge;
      // Emit a dedicated event so HUD can explain the replay
      events && events.push({ type: 'let', reason: 'serve_fence_after_bounce', attempt: sj.attempt, team: sj.serverTeam, side: sj.serverSide });
      setupServeFrom(state, cfg, sj.serverTeam, sj.serverSide, !!(sj.attempt >= 2));
      return;
    }
    // Default (official) behaviour: it's a serve fault
    serveFault(state, cfg, events, "serve_fence_after_bounce");
    return;
  }

  // clear serve judge as soon as receiving team hits
  const hitByRecv = events.some(e => e.type === "hit" && e.team === recv);
  if (hitByRecv) state.serveJudge = null;
}
