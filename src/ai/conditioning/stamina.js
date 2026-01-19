// src/ai/conditioning/stamina.js
// Простая, предсказуемая модель стамины [0..100] + спринт-буст.
// Ничего не мутирует вне игроков: только p.stamina / p.staminaPct / p.speedMul / p.sprint.

import { decision as trackDecision, perception } from "../../render/hud/emitters.js";

function _pid(p, i){
  return p?.id || p?.label || p?.name || p?.hudId || p?.panelId || (Number.isFinite(i) ? `P${i+1}` : (p?.side || 'P1'));
}

function clamp01(x){ return x < 0 ? 0 : (x > 1 ? 1 : x); }
function clamp100(x){ return x < 0 ? 0 : (x > 100 ? 100 : x); }

// Безопасно читаем текущую «скорость» игрока.
// Порядок приоритета: p.speed → p.spd → гипотенуза из векторов → 0
function readSpeed(p){
  if (typeof p?.speed === 'number') return Math.max(0, p.speed);
  if (typeof p?.spd   === 'number') return Math.max(0, p.spd);
  const vx = typeof p?.vx === 'number' ? p.vx : 0;
  const vy = typeof p?.vy === 'number' ? p.vy : 0;
  return Math.hypot(vx, vy);
}

/**
 * Применить модель стамины на dt секунд.
 * - Инициализирует p.stamina=100, если поле отсутствует.
 * - Дренаж:
 *    • движение: kMove * speed
 *    • спринт:   kSprint  (пока активен p.sprint)
 * - Реген:
 *    • стоим/идем медленно (speed < idleThresh) и не спринтуем: regenIdle
 * - Выставляет:
 *    • p.stamina (0..100)
 *    • p.staminaPct (для HUD)
 *    • p.speedMul (мультипликатор для движения, если код движения его читает)
 *    • если стамина < sprintFloor — принудительно снимает p.sprint
 */
export function applyStamina(state, cfg, dt){
  try{
    const P = state?.players;
    if (!Array.isArray(P)) return;

    // Настройки по умолчанию (можно перенастроить в cfg.stamina)
    const S = cfg?.stamina || {};
    // Fatigue (optional) — включена по умолчанию
    const F = S.fatigue || {};
    const fatigueOn      = (F.enabled !== false);
    const fatEmit        = (F.emit !== false);
    const fatAccumPerSec = Math.max(0, typeof F.accumPerSec === 'number' ? F.accumPerSec : 0.20); // прирост в сек при спринте
    const fatDecayPerSec = Math.max(0, typeof F.decayPerSec === 'number' ? F.decayPerSec : 0.10); // спад в сек на отдыхе
    const fatDebuffMax   = clamp01(typeof F.debuffMax === 'number' ? F.debuffMax : 0.35); // макс. урезание базы спринта
    const fatHighThresh  = clamp01(typeof F.highThresh === 'number' ? F.highThresh : 0.60);
    const fatLowThresh   = clamp01(typeof F.lowThresh  === 'number' ? F.lowThresh  : 0.30);

    const emitHUD    = (S.emit !== false); // по умолчанию включено

    const kMove      = clamp01(typeof S.kMove      === 'number' ? S.kMove      : 0.004) * 5; // normalized → scale
    const kSprint    = Math.max(0, typeof S.kSprint    === 'number' ? S.kSprint    : 6.0);
    const regenIdle  = Math.max(0, typeof S.regenIdle  === 'number' ? S.regenIdle  : 14.0);
    const idleThresh = Math.max(0, typeof S.idleThresh === 'number' ? S.idleThresh : 0.30);
    const sprintFloor= Math.max(0, typeof S.sprintFloor=== 'number' ? S.sprintFloor: 2.0);

    // Буст спринта: базовый + бонус от оставшейся стамины
    const sprintMultBase  = (typeof S.sprintMultBase  === 'number') ? S.sprintMultBase  : 1.35; // was 1.25 — быстрее при спринте
    const sprintMultBonus = (typeof S.sprintMultBonus === 'number') ? S.sprintMultBonus : 0.35; // was 0.25 — сильнее эффект при высокой стамине

    for (let i=0; i<P.length; i++){
      const p = P[i]; if (!p) continue;

      // Инициализация
      if (typeof p.stamina !== 'number') p.stamina = 100;
      if (typeof p.fatigue !== 'number') p.fatigue = 0; // [0..1]
      if (p._fatigueFlag === undefined) p._fatigueFlag = 'low'; // 'low' | 'high'

      const v = readSpeed(p);

      const prev = {
        stamina: typeof p.stamina === 'number' ? p.stamina : 100,
        sprint:  !!p.sprint,
      };

      // Дренаж/реген
      let delta = 0;
      // движение всегда слегка «стоит» выносливость
      delta -= kMove * v * dt;

      // спринт — сильный дренаж
      if (p.sprint) delta -= kSprint * dt;

      // отдых — регенерация
      if (!p.sprint && v < idleThresh) delta += regenIdle * dt;

      p.stamina = clamp100(p.stamina + delta);

      // Если стамины мало — запрещаем спринт
      if (p.stamina <= sprintFloor && p.sprint) {
        p.sprint = false;
        if (emitHUD) {
          try {
            const pid = _pid(p, i);
            trackDecision(pid, 'conditioning', {
              primary: 'sprint:auto-off:low-stamina',
              factors: [
                { factor: 'stamina', weight: 1, value: Math.round(p.stamina) },
                { factor: 'floor',   weight: 1, value: sprintFloor }
              ]
            }, 0.95);
          } catch(_){}
        }
      }

      // Fatigue model: аккумулируем при спринте, снижаем на отдыхе
      if (fatigueOn) {
        const accum = p.sprint ? (fatAccumPerSec * dt) : 0;
        const decay = (!p.sprint && v < idleThresh) ? (fatDecayPerSec * dt) : (fatDecayPerSec * 0.3 * dt); // медленнее спадает в движении
        const prevFat = clamp01(p.fatigue);
        const nextFat = clamp01(prevFat + accum - decay);
        p.fatigue = nextFat;

        // Переключение флагов высокого/низкого уровня усталости (с троттлингом)
        if (fatEmit) {
          const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
          if (!p._hudFatTs || (now - p._hudFatTs) > 360) {
            const pid = _pid(p, i);
            perception(pid, 'fatigue', Math.round(nextFat * 100), 0.35);
            const deb = +(nextFat * fatDebuffMax).toFixed(3);
            perception(pid, 'fatigueDebuff', deb, 0.25);
            p._hudFatTs = now;
          }
        }

        if (prevFat < fatHighThresh && nextFat >= fatHighThresh && fatEmit) {
          try { trackDecision(_pid(p,i), 'conditioning', { primary: 'fatigue:high', factors:[{factor:'fatigue', weight:1, value: Math.round(nextFat*100)}] }, 0.8); } catch(_){}
        }
        if (prevFat > fatLowThresh && nextFat <= fatLowThresh && fatEmit) {
          try { trackDecision(_pid(p,i), 'conditioning', { primary: 'fatigue:recovered', factors:[{factor:'fatigue', weight:1, value: Math.round(nextFat*100)}] }, 0.7); } catch(_){}
        }

        // Жёсткий стоп спринта при экстремальной усталости
        if (nextFat >= 0.98 && p.sprint) {
          p.sprint = false;
          if (emitHUD) {
            try { trackDecision(_pid(p,i), 'conditioning', { primary: 'sprint:auto-off:fatigue' }, 0.9); } catch(_){}
          }
        }
      }

      // Вычисляем мультипликатор скорости для движения (если ваш мотор его читает)
      // Чем больше стамины, тем сильнее эффект спринта.
      // Урезаем базу спринта пропорционально усталости
      const fatDebuff = fatigueOn ? (clamp01(p.fatigue) * fatDebuffMax) : 0;
      const effectiveBase = sprintMultBase * (1 - fatDebuff);
      const sprBonus = p.sprint ? (effectiveBase + sprintMultBonus * clamp01(p.stamina / 100)) : 1.0;
      p.speedMul = sprBonus;

      // Для HUD
      p.staminaPct = Math.round(p.stamina);

      if (emitHUD) {
        try {
          const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
          // Пульс стамины (раз в ~300–400 мс)
          if (!p._hudStaminaTs || (now - p._hudStaminaTs) > 360) {
            const pid = _pid(p, i);
            perception(pid, 'stamina', p.staminaPct, 0.35);
            perception(pid, 'speedMul', Number.isFinite(p.speedMul) ? +p.speedMul : 1.0, 0.25);
            p._hudStaminaTs = now;
          }

          // Лог смены статуса спринта (вниз/вверх), не чаще чем раз в 500 мс
          if (p._lastSprintState === undefined) p._lastSprintState = !!prev.sprint;
          if (p._lastSprintLogTs === undefined) p._lastSprintLogTs = 0;
          if (p._lastSprintState !== !!p.sprint) {
            const pid = _pid(p, i);
            const now2 = now;
            if (now2 - p._lastSprintLogTs > 500) {
              trackDecision(pid, 'conditioning', { primary: p.sprint ? 'sprint:on' : 'sprint:off' }, 0.7);
              p._lastSprintLogTs = now2;
            }
            p._lastSprintState = !!p.sprint;
          }
        } catch(_){}
      }
    }
  }catch(_){ /* безопасное молчание */ }
}

/**
 * Удобный сброс перед подачей/розыгрышем.
 * Можно вызывать в момент resetRally/serveStart.
 */
export function resetStamina(state){
  try{
    const P = state?.players;
    if (!Array.isArray(P)) return;
    for (const p of P){
      if (!p) continue;
      p.stamina = 100;
      p.staminaPct = 100;
    }
  }catch(_){}
}