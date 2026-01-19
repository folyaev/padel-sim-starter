// src/logic/geom.js
// Geometry helpers used across simulation and rules

/**
 * Compute service box rectangle for a receiving team half.
 * @param {'top'|'bottom'} team  – receiving team half
 * @param {'L'|'R'} side         – which service box on that half
 * @param {object} cfg           – court config { courtW, courtH?, netY?, serviceDY }
 * @returns {{x1:number,x2:number,y1:number,y2:number}}
 */
export function serviceBoxRect(team, side, cfg){
  cfg = cfg || {};
  const courtW = Number.isFinite(cfg.courtW) ? cfg.courtW : 1000;
  const courtH = Number.isFinite(cfg.courtH) ? cfg.courtH : 2000;
  const netY   = Number.isFinite(cfg.netY)   ? cfg.netY   : (courtH * 0.5);
  const servDY = Number.isFinite(cfg.serviceDY) ? cfg.serviceDY : 800; // safe fallback

  let x1 = (side === 'L') ? 0 : (courtW * 0.5);
  let x2 = (side === 'L') ? (courtW * 0.5) : courtW;
  let y1 = (team === 'top') ? (netY - servDY) : netY;
  let y2 = (team === 'top') ? netY : (netY + servDY);

  // Normalize just in case (ensure x1<=x2, y1<=y2)
  if (x1 > x2) { const t = x1; x1 = x2; x2 = t; }
  if (y1 > y2) { const t = y1; y1 = y2; y2 = t; }
  return { x1, x2, y1, y2 };
}

/**
 * Inclusive point-in-rect with optional margin m (>=0) to expand the rect slightly.
 * Keeps backward compatibility: third param is rect; the 4th is optional margin.
 */
export function pointInRect(x, y, rc, m = 0){
  if (!rc) return false;
  const x1 = Math.min(rc.x1, rc.x2) - m;
  const x2 = Math.max(rc.x1, rc.x2) + m;
  const y1 = Math.min(rc.y1, rc.y2) - m;
  const y2 = Math.max(rc.y1, rc.y2) + m;
  return (x >= x1 && x <= x2 && y >= y1 && y <= y2);
}

/**
 * Convenience: center of a rect (useful for serve targets / HUD labels).
 */
export function rectCenter(rc){
  if (!rc) return { x: 0, y: 0 };
  return { x: (rc.x1 + rc.x2) * 0.5, y: (rc.y1 + rc.y2) * 0.5 };
}