// src/ai/decision-tracking/DecisionTracker.js

export class DecisionTracker {
  constructor() {
    this._events = [];            // глобальный буфер (все события)
    this._byPlayer = new Map();   // буферы по игрокам
    this._tactics = [];           // буфер командных/глобальных событий (без playerId)
    this._subs = new Set();       // живые подписчики на поток событий
    this._maxMs = 10_000;         // храним последние 10 секунд
  }

  _now() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  }

  _gc() {
    const cutoff = this._now() - this._maxMs;
    while (this._events.length && this._events[0].ts < cutoff) this._events.shift();
    for (const [, arr] of this._byPlayer) {
      while (arr.length && arr[0].ts < cutoff) arr.shift();
    }
    while (this._tactics.length && this._tactics[0].ts < cutoff) this._tactics.shift();
  }

  _push(e) {
    this._events.push(e);
    if (e.playerId == null) {
      this._tactics.push(e);
    } else {
      if (!this._byPlayer.has(e.playerId)) this._byPlayer.set(e.playerId, []);
      this._byPlayer.get(e.playerId).push(e);
    }
    // notify subscribers (try/catch per-callback)
    if (this._subs.size) {
      for (const cb of this._subs) {
        try { cb(e); } catch(_){}
      }
    }
    this._gc();
  }

  /** Generic recent filter */
  getRecentWhere(ms = 2000, fn = () => true) {
    const t0 = this._now() - ms;
    return this._events.filter(e => e.ts >= t0 && fn(e));
  }

  /** Recent by kind (e.g., 'decision' | 'perception' | 'intention') */
  getRecentByKind(ms = 2000, kind = 'decision') {
    return this.getRecentWhere(ms, e => e.kind === kind);
  }

  /** Recent events for player with optional kind filter */
  getByPlayer(playerId, ms = 4000, kinds = null) {
    const arr = this._byPlayer.get(playerId) || [];
    const t0 = this._now() - ms;
    if (!kinds) return arr.filter(e => e.ts >= t0);
    const set = new Set(Array.isArray(kinds) ? kinds : [kinds]);
    return arr.filter(e => e.ts >= t0 && set.has(e.kind));
  }

  /** Last event for player that matches predicate */
  lastByPlayer(playerId, predicate = () => true) {
    const arr = this._byPlayer.get(playerId) || [];
    for (let i = arr.length - 1; i >= 0; i--) {
      const e = arr[i];
      if (predicate(e)) return e;
    }
    return null;
  }

  /** Last perception value for a given key (e.g., 'dist', 'eta') */
  lastPerception(playerId, what) {
    return this.lastByPlayer(playerId, e => e.kind === 'perception' && (e.what === what)) || null;
  }

  /** Group recent by playerId; returns Map(playerId => events[]) */
  groupByPlayer(ms = 2000) {
    const grouped = new Map();
    const t0 = this._now() - ms;
    for (const e of this._events) {
      if (e.ts < t0) continue;
      const k = e.playerId;
      if (!grouped.has(k)) grouped.set(k, []);
      grouped.get(k).push(e);
    }
    return grouped;
  }

  /** Recent tactics/global events (without playerId). Optionally filter by team. */
  getTactics(ms = 2000, team = null) {
    const t0 = this._now() - ms;
    if (team == null) return this._tactics.filter(e => e.ts >= t0);
    return this._tactics.filter(e => e.ts >= t0 && e.team === team);
  }

  /** Group recent events by team (using e.team) */
  groupByTeam(ms = 2000) {
    const grouped = new Map();
    const t0 = this._now() - ms;
    for (const e of this._events) {
      if (e.ts < t0) continue;
      const k = e.team ?? 'unknown';
      if (!grouped.has(k)) grouped.set(k, []);
      grouped.get(k).push(e);
    }
    return grouped;
  }

  /** Subscribe to event stream; returns unsubscribe fn */
  subscribe(cb) {
    if (typeof cb !== 'function') return () => {};
    this._subs.add(cb);
    return () => { this._subs.delete(cb); };
  }

  /** Count events by kind in recent window */
  countByKind(ms = 2000) {
    const res = { decision: 0, perception: 0, intention: 0 };
    for (const e of this.getRecent(ms)) {
      if (e.kind in res) res[e.kind]++;
    }
    return res;
  }

  /** Rolling rate (events/sec) for a kind over window */
  rollingRate(kind = 'decision', ms = 2000) {
    const n = this.getRecentByKind(ms, kind).length;
    return n / (ms / 1000);
  }

  /** Aggregate top reasoning factors in recent decisions */
  topFactors(ms = 4000, limit = 5) {
    const acc = new Map();
    for (const e of this.getRecentByKind(ms, 'decision')) {
      const fs = (e.reasoning && Array.isArray(e.reasoning.factors)) ? e.reasoning.factors : [];
      for (const f of fs) {
        const key = f.factor ?? 'unknown';
        const add = Number(f.weight || 0);
        acc.set(key, (acc.get(key) || 0) + add);
      }
    }
    return Array.from(acc.entries())
      .sort((a,b) => b[1] - a[1])
      .slice(0, limit)
      .map(([factor, weight]) => ({ factor, weight }));
  }

  /** Export recent events for debugging/telemetry */
  exportRecent(ms = 10000) {
    return this.getRecent(ms).map(e => ({ ...e }));
  }

  /** Clear all buffers (useful in tests) */
  clear() {
    this._events.length = 0;
    this._byPlayer.clear();
  }

  /**
   * decision — решение ИИ
   * @param {number|string} playerId
   * @param {string} decisionType e.g. 'movement' | 'pair-assign' | 'hit'
   * @param {object} reasoning { primary, factors:[{factor, weight, value}], confidence, urgency, risk }
   * @param {number} confidence 0..1
   */
  trackDecision(playerId, decisionType, reasoning = {}, confidence = 1) {
    const ts = this._now();
    this._push({ kind: 'decision', ts, playerId, decisionType, reasoning, confidence });
  }

  /**
   * perception — восприятие (сигналы датчиков/оценки окружения)
   */
  trackPerception(playerId, what, value, importance = 0.5) {
    const ts = this._now();
    this._push({ kind: 'perception', ts, playerId, what, value, importance });
  }

  /**
   * intention — намерение (планы/цели)
   */
  trackIntention(playerId, intention, priority = 0.5, timeframe = 'now') {
    const ts = this._now();
    this._push({ kind: 'intention', ts, playerId, intention, priority, timeframe });
  }

  /**
   * История событий игрока за последние ms миллисекунд
   */
  getPlayerDecisionHistory(playerId, ms = 4000) {
    const arr = this._byPlayer.get(playerId) || [];
    const t0 = this._now() - ms;
    // arr уже по времени, но на всякий случай фильтруем
    return arr.filter(e => e.ts >= t0);
  }

  /** Возвращает все события за последние ms миллисекунд */
  getRecent(ms = 2000) {
    const t0 = this._now() - ms;
    return this._events.filter(e => e.ts >= t0);
  }

  /** Позволяет регулировать глубину памяти без пересоздания */
  setWindowMs(maxMs) { this._maxMs = Math.max(500, Number(maxMs||0)); this._gc(); }

  // Convenience aliases
  decision(playerId, decisionType, reasoning = {}, confidence = 1) {
    return this.trackDecision(playerId, decisionType, reasoning, confidence);
  }
  perception(playerId, what, value, importance = 0.5) {
    return this.trackPerception(playerId, what, value, importance);
  }
  intention(playerId, intention, priority = 0.5, timeframe = 'now') {
    return this.trackIntention(playerId, intention, priority, timeframe);
  }
}

export const decisionTracker = new DecisionTracker();
if (typeof window !== 'undefined') {
  window.decisionTracker = decisionTracker; // доступ для консоли и HUD
}