// src/ai/aim/strikePocket.js
// Compute the player "strike pocket" — where the player's CENTER should stand
// so the racket head reaches the desired contact point.
// This helper is robust to missing values and supports optional lateral
// offsets for handedness / forehand-backhand bias.

/** Infer shot side ('forehand'|'backhand') from player→target geometry and handedness. */
export function inferShotSide(pl, target){
  const px = Number(pl?.x) || 0, py = Number(pl?.y) || 0;
  const tx = Number(target?.x),    ty = Number(target?.y);
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) return undefined;
  const ax = tx - px, ay = ty - py; const L = Math.hypot(ax, ay) || 1;
  const nx = ax / L, ny = ay / L; // facing toward target
  // perpendicular to forward
  const perpX = -ny, perpY = nx;
  const dot = ax * perpX + ay * perpY; // lateral sign
  const righty = (pl?.handed === 'R');
  // For a right‑handed player: +dot → forehand, −dot → backhand. For a lefty invert.
  const isFH = righty ? (dot >= 0) : (dot <= 0);
  return isFH ? 'forehand' : 'backhand';
}

/**
 * @param {{x:number,y:number, handed?:'L'|'R', index?:number, idx?:number}} pl
 * @param {{x:number,y:number}} target             // desired contact point (2D)
 * @param {{
 *   playerR?: number,                             // player base radius (center→contact arm length base)
 *   racket?: { offset?: number, lateralOffset?: number }, // forward & lateral multipliers
 *   shotSide?: 'forehand'|'backhand',             // optional hint for lateral bias
 *   autoShotSide?: boolean,                        // if true and shotSide not provided, infer from geometry
 *   bounds?: { minX?:number, maxX?:number, minY?:number, maxY?:number }, // optional clamp
 * }} cfg
 * @returns {{x:number,y:number}}
 */
export function strikePocketFor(pl, target, cfg = {}){
  const px = Number(pl?.x) || 0;
  const py = Number(pl?.y) || 0;
  const tx = Number(target?.x);
  const ty = Number(target?.y);

  // If target is invalid, stay where we are (safe fallback)
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) return { x: px, y: py };

  const playerR   = Math.max(0, Number(cfg.playerR ?? 0));
  const fwdMul    = Number(cfg?.racket?.offset ?? 1.2);
  const fwdOffset = playerR * fwdMul;

  // Direction from player to target (normalized)
  const ax = tx - px, ay = ty - py;
  const L  = Math.hypot(ax, ay);
  if (L < 1e-6) return { x: px, y: py }; // avoid NaN when player==target
  const nx = ax / L, ny = ay / L; // facing toward target

  // Optional lateral bias: perpendicular to forward (−ny, nx)
  const lateralBase = Number(cfg?.racket?.lateralOffset ?? 0);
  const handed  = (pl?.handed === 'L' || pl?.handed === 'R') ? pl.handed : null;
  // 'forehand' | 'backhand' | undefined
  let shot = cfg?.shotSide;
  if (!shot && lateralBase) {
    const auto = (cfg?.autoShotSide !== false); // default ON
    if (auto) shot = inferShotSide(pl, target);
  }

  let lx = 0, ly = 0;
  if (lateralBase) {
    const perpX = -ny, perpY = nx;
    // Convention: +perp for right‑hand forehand, invert for lefty/backhand
    const sign = (handed === 'R' ? 1 : -1) * (shot === 'backhand' ? -1 : 1);
    lx = perpX * lateralBase * sign;
    ly = perpY * lateralBase * sign;
  }

  let x = tx - nx * fwdOffset + lx;
  let y = ty - ny * fwdOffset + ly;

  ({ x, y } = clampToBounds({ x, y }, cfg?.bounds));
  return { x, y };
}

function clampToBounds(p, bounds){
  if (!bounds) return p;
  const { minX = -Infinity, maxX = Infinity, minY = -Infinity, maxY = Infinity } = bounds;
  return {
    x: Math.min(maxX, Math.max(minX, p.x)),
    y: Math.min(maxY, Math.max(minY, p.y)),
  };
}