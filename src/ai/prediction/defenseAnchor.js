// src/ai/prediction/defenseAnchor.js
// Predict X target for pair movement on the defending half, anticipating back/side glass if configured.
import { clamp } from "../../utils/math.js";
import { predictAfterCornerBounce, predictAfterSideBounce, predictAfterBackBounce } from "./glass.js";

/**
 * Returns X-coordinate where the defending pair should drift while the ball
 * travels toward (or along) their half. Uses simple time-to-defend line and
 * optional anticipation of back/side wall bounces.
 */
export function predictDefenseAnchorX(state, cfg, B, isTopBall){
  // Guards and safe defaults
  if (!state || !cfg || !B) return 0;
  if (!Number.isFinite(B.x) || !Number.isFinite(B.y)) return 0;

  // Config fallbacks
  const netY = cfg.netY ?? (cfg.courtH ? cfg.courtH * 0.5 : 0);
  const defendY = isTopBall ? (netY - 210) : (netY + 210);

  const vy = B.vy ?? 0;
  const baseT = Math.max(0.001, Math.abs(defendY - (B.y ?? 0)) / Math.max(0.01, Math.abs(vy)));

  const courtH = cfg.courtH ?? 2000;
  const backNearDist = cfg.backNearDist ?? 180;
  const backPredictMul = cfg.backPredictMul ?? 1.0;
  const backDist = isTopBall ? (B.y ?? 0) : (courtH - (B.y ?? 0));
  let tDef = baseT * (backDist < backNearDist ? backPredictMul : 1.0);

  let predX;
  const headingToBack = (isTopBall && vy < 0) || (!isTopBall && vy > 0);
  if (headingToBack && backDist < (backNearDist * 1.6)) {
    const post = (cfg.ai?.anticipateCorner) ? predictAfterCornerBounce(B, cfg) : predictAfterBackBounce(B, cfg);
    predX = clamp(
      post.x,
      (cfg.sideMargin ?? 0) + (cfg.playerR ?? 0),
      (cfg.courtW ?? 1000) - ((cfg.sideMargin ?? 0) + (cfg.playerR ?? 0))
    );
  } else {
    predX = clamp(
      (B.x ?? 0) + (B.vx ?? 0) * tDef,
      (cfg.sideMargin ?? 0) + (cfg.playerR ?? 0),
      (cfg.courtW ?? 1000) - ((cfg.sideMargin ?? 0) + (cfg.playerR ?? 0))
    );
  }

  if (cfg.ai?.anticipateSide) {
    const sideNearDist = cfg.ai?.sideNearDist ?? 140;
    const sideMinVx = cfg.ai?.sideMinVx ?? 4.0;
    const courtW = cfg.courtW ?? 1000;
    const sideMargin = cfg.sideMargin ?? 0;
    const playerR = cfg.playerR ?? 0;
    const nearLeft  = (B.x ?? 0) < (sideMargin + playerR + sideNearDist);
    const nearRight = (B.x ?? 0) > (courtW - (sideMargin + playerR + sideNearDist));
    const fastLat   = Math.abs(B.vx ?? 0) > sideMinVx;
    if (fastLat && ((nearLeft && (B.vx ?? 0) < 0) || (nearRight && (B.vx ?? 0) > 0))) {
      const postS = predictAfterSideBounce(B, cfg);
      predX = clamp(
        postS.x,
        sideMargin + playerR,
        courtW - (sideMargin + playerR)
      );
    }
  }

  return predX;
}