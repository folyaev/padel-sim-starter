// src/physics/floor.js
import { clamp, lerp } from "../utils/math.js";

/**
 * Чистая физика контакта с полом.
 * НИКАКИХ правил (serve judge / double-bounce / reset) здесь нет —
 * это останется в основном цикле или в rules.
 */
export function floorBounce(ball, cfg, events) {
  const fb = cfg.floorBounce || { cor: 0.95, friction: 0.10, spinInfluence: 0.16, spinDecay: 0.65 };

  // Подняли мяч на поверхность
  ball.z = 0;

  // Вертикальный отскок
  const vzIn = ball.vz || 0;
  const topSpin = ball.topSpin || 0;
  const topK = 1 - Math.max(0, topSpin * 0.08) + Math.max(0, -topSpin) * 0.05;
  ball.vz = Math.max(220, Math.abs(vzIn) * (fb.cor ?? 0.95) * topK);

  // Тангенциальное трение + спин в поступательную
  const sp = Math.hypot(ball.vx || 0, ball.vy || 0);
  if (sp > 0.0001) {
    const ux = ball.vx / sp, uy = ball.vy / sp;
    const spinInfluence = (fb.spinInfluence ?? 0.16) * (1 + Math.min(0.6, Math.abs(topSpin) * 0.35));
    const fwdBoost = topSpin * spinInfluence;
    const sideKick = (ball.spin || 0) * spinInfluence * 1.2;
    const frictionMul = 1 - (fb.friction ?? 0.10);
    const sliceAdjust = 1 - Math.sign(topSpin || 0) * 0.08 * Math.min(1, Math.abs(topSpin));
    const newFwd = Math.max(0, sp * frictionMul * sliceAdjust + fwdBoost);
    ball.vx = ux * newFwd - uy * sideKick;
    ball.vy = uy * newFwd + ux * sideKick;
  }

  // Затухание спина
  if (ball.spin) ball.spin *= (fb.spinDecay ?? 0.65) * (0.94 + Math.min(0.1, Math.abs(ball.spin) * 0.08));
  if (ball.topSpin) ball.topSpin *= (fb.spinDecay ?? 0.65) * (0.96 + Math.min(0.08, Math.abs(ball.topSpin) * 0.06));

  // Минимальная горизонтальная скорость после отскока, чтобы мяч не «лип»
  const minVy = cfg.minVyAfterHit ?? 5.0;
  const vySign = Math.sign(ball.vy || 0) || 1;
  ball.vy = Math.abs(ball.vy) < minVy ? vySign * minVy : ball.vy;

  // Немного визуала
  ball.hitCooldown = Math.max(0, (ball.hitCooldown || 0) - 1);
  if (typeof ball.ballHitFlash === "number") ball.ballHitFlash = 12;

  if (events) {
    const pan = Math.max(-1, Math.min(1, (ball.x / cfg.courtW) * 2 - 1));
    events.push({ type: "bounce_floor", pan, y: ball.y });
  }
}
