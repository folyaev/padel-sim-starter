import React, { useEffect, useMemo, useState } from "react";

/**
 * DetailedHUD — тонкая нижняя лента решений/намерений/восприятия.
 *  - 4 колонки игроков + центральная тактика
 *  - собирает события из window.decisionTracker.getRecent(focusMs)
 *  - сворачивается/разворачивается клавишей "H"
 */
export default function DetailedHUD({ focusMs = 8000, players = [], panelHeight = 120, offsetBottom = 32, frameIndex = 0, maxRowsPerPlayer = 8 }) {
  const [tick, setTick] = useState(0);
  // Гладкий планировщик перерисовок, чтобы не мигало от частых событий
  const lastUpdateRef = React.useRef(0);
  const pendingTimerRef = React.useRef(null);
  const REFRESH_MIN_MS = 140; // минимальный интервал между апдейтами HUD

  const scheduleBatchedUpdate = React.useCallback(() => {
    const nowT = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const elapsed = nowT - (lastUpdateRef.current || 0);
    if (elapsed >= REFRESH_MIN_MS) {
      lastUpdateRef.current = nowT;
      setTick(t => (t + 1) % 1e9);
    } else if (!pendingTimerRef.current) {
      const wait = Math.max(10, REFRESH_MIN_MS - elapsed);
      pendingTimerRef.current = setTimeout(() => {
        pendingTimerRef.current = null;
        lastUpdateRef.current = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        setTick(t => (t + 1) % 1e9);
      }, wait);
    }
  }, []);

  // Лёгкий таймер для редких обновлений (старение бейджей/времени)
  useEffect(() => {
    const id = setInterval(() => scheduleBatchedUpdate(), 500);
    return () => clearInterval(id);
  }, [scheduleBatchedUpdate]);

  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('hud.collapsed') === '1'; } catch(_){ return false; }
  });

  // Горячая клавиша: H — скрыть/показать
  useEffect(() => {
    function onKey(e){
      if ((e.key === 'h' || e.key === 'H') && !e.repeat) setCollapsed(v => !v);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    try { localStorage.setItem('hud.collapsed', collapsed ? '1' : '0'); } catch(_){/* noop */}
  }, [collapsed]);

  // Подписка на поток событий DecisionTracker: обновляем HUD по приходу событий
  useEffect(() => {
    let off = null;
    try {
      const dt = (typeof window !== 'undefined') ? window.decisionTracker : null;
      if (dt && typeof dt.subscribe === 'function') {
        off = dt.subscribe(() => scheduleBatchedUpdate());
      }
    } catch(_) {}
    return () => { try { off && off(); } catch(_) {} };
  }, [scheduleBatchedUpdate]);

  useEffect(() => () => { try { if (pendingTimerRef.current) { clearTimeout(pendingTimerRef.current); pendingTimerRef.current = null; } } catch(_){} }, []);

  // Безопасно читаем события
  const recent = useMemo(() => {
    try {
      if (typeof window !== 'undefined' && window.decisionTracker && typeof window.decisionTracker.getRecent === 'function') {
        return window.decisionTracker.getRecent(focusMs) || [];
      }
    } catch(_){}
    return [];
  }, [focusMs, tick]);

  const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

  // Нормализуем ключ игрока
  const keyOf = (p) => (p?.id || p?.name || p?.label || p?.side || String(p?.idx ?? ''));
  const playerKeys = players.map(keyOf);

  // Группируем по игрокам и собираем «командные/тактические» события отдельно
  const { byPlayer, teamTop, teamBot, tactics } = useMemo(() => {
    const map = new Map();
    // Seed buckets for each player with multiple keys (string id, numeric index)
    players.forEach((p, i) => {
      const k = keyOf(p);
      map.set(k, []);
      map.set(i, []);
      map.set(String(i), []);
    });

    const top = [];
    const bot = [];

    // Если у трекера есть getTactics — забираем тактику напрямую за то же окно
    let tact = [];
    let hasDtTactics = false;
    try {
      const dt = (typeof window !== 'undefined') ? window.decisionTracker : null;
      if (dt && typeof dt.getTactics === 'function') {
        tact = dt.getTactics(focusMs) || [];
        hasDtTactics = true;
      }
    } catch(_) {}

    for (const e of recent) {
      const pidRaw = e.playerId ?? e.pid ?? e.player;
      const pidStr = (pidRaw == null) ? undefined : String(pidRaw);
      const team = e.team;
      if (pidRaw != null && (map.has(pidRaw) || map.has(pidStr))) {
        const bucket = map.get(map.has(pidRaw) ? pidRaw : pidStr);
        bucket.push(e);
      } else if (team === 'top') {
        top.push(e);
      } else if (team === 'bottom') {
        bot.push(e);
      } else {
        // если нет getTactics — складываем neutral-события в локальный tact
        if (!hasDtTactics) tact.push(e);
      }
    }
    return { byPlayer: map, teamTop: top, teamBot: bot, tactics: tact };
  }, [recent, players, focusMs]);

  // Extract latest perceptions per player for compact badges
  const latestPerception = useMemo(() => {
    const acc = new Map();
    const push = (i, key, val) => {
      if (!acc.has(i)) acc.set(i, {});
      acc.get(i)[key] = val;
    };
    players.forEach((p, i) => {
      const k = keyOf(p);
      const arr = (byPlayer.get(k) || []).concat(byPlayer.get(i) || []).concat(byPlayer.get(String(i)) || []);
      for (let j = arr.length - 1; j >= 0; j--) {
        const e = arr[j];
        const kind = e.kind || (e.intention ? 'intention' : e.decisionType ? 'decision' : 'perception');
        if (kind !== 'perception') continue;
        const what = e.what || e.reasoning?.what;
        if (!what) continue;
        const v = (e.value != null) ? e.value : e.reasoning?.value;
        // distance: support canonical 'dist' and legacy 'distBall'
        if (what === 'dist' || what === 'distBall') { push(i, 'dist', v); }
        // eta: support canonical 'eta' and legacy 'etaMs' / 'etaPocket'
        else if (what === 'eta' || what === 'etaMs' || what === 'etaPocket') { push(i, 'eta', v); }
        else if (what === 'netProximity') { push(i, 'net', v); }
        else if (what === 'targetDist') { push(i, 'tgt', v); }
        // stop early if we have all 3–4
        if (acc.get(i) && acc.get(i).dist != null && acc.get(i).eta != null && acc.get(i).net != null) break;
      }
    });
    return acc;
  }, [byPlayer, players]);

  // Форматирование времени события
  const fmtAgo = (ts) => {
    const d = Math.max(0, now - (ts || now));
    if (d >= 1000) return (d/1000).toFixed(1) + 's';
    return Math.round(d) + 'ms';
  };

  // Формат ETA с ограничением и безопасными фолбэками
  const fmtEta = (eta) => {
    if (eta == null || Number.isNaN(eta)) return '—';
    let n = (typeof eta === 'string') ? parseFloat(eta) : eta;
    if (!Number.isFinite(n)) return '—';
    // Heuristic: small numbers likely seconds; large — milliseconds
    if (n > 300) {
      // looks like ms already
    } else if (n > 0 && n < 60) {
      // seconds → ms
      n = n * 1000;
    }
    if (n > 15000) return '>15s';
    if (n >= 1000) return (n/1000).toFixed(1) + 's';
    return Math.round(n) + 'ms';
  };

  const kindOf = (e) => e.kind || (e.intention ? 'intention' : e.decisionType ? 'decision' : 'perception');

  // Рендер одной строки события (компактная «пилюля»)
  const Row = ({ e }) => {
    const kind = kindOf(e);
    const primary = e?.reasoning?.primary || e?.intention || e?.what || e?.primary || e?.decisionType || 'event';
    const conf = (e.confidence != null) ? ` · ${Math.round(e.confidence*100)}%` : '';
    return (
      <div className="mb-[2px] whitespace-nowrap overflow-hidden text-ellipsis">
        <span className="opacity-60 mr-1">{fmtAgo(e.ts || e.t || e.time)}</span>
        {kind === 'decision' && <span className="px-1 rounded bg-blue-500/20 text-blue-200 mr-1">🧭</span>}
        {kind === 'intention' && <span className="px-1 rounded bg-green-500/20 text-green-200 mr-1">🎯</span>}
        {kind === 'perception' && <span className="px-1 rounded bg-yellow-500/20 text-yellow-200 mr-1">👁</span>}
        <span className="opacity-90" title={primary}>{primary}</span>
        <span className="opacity-60">{conf}</span>
      </div>
    );
  };

  const Badge = ({ title, children }) => (
    <span
      className="inline-flex items-center gap-1 text-[10px] px-1.5 py-[2px] rounded bg-white/10 border border-white/20 mr-1"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: '2px 6px',
        borderRadius: 6,
        background: 'rgba(255,255,255,0.12)',
        border: '1px solid rgba(255,255,255,0.2)',
        marginRight: 6,
      }}
    >
      <span className="opacity-70" style={{opacity:0.7, marginRight: 4}}>{title}</span>
      <span className="font-semibold" style={{fontWeight:600}}>{children}</span>
    </span>
  );

  const hasDT = (() => { try { return !!(window && window.decisionTracker); } catch(_){ return false; } })();

  if (collapsed) {
    return (
      <div className="absolute left-0 right-0 bottom-0 flex justify-center z-[6000] pointer-events-none">
        <div className="mb-1 text-[11px] bg-black/70 text-white font-semibold px-2 py-[3px] rounded pointer-events-auto" title="Нажми H, чтобы развернуть" onClick={() => setCollapsed(false)}>
          Decisions hidden · press H to show
        </div>
      </div>
    );
  }

  return (
    <div className="absolute left-0 right-0 bottom-0 mx-auto w-full pointer-events-none z-[6000]" style={{ position:'absolute', left:0, right:0, bottom: offsetBottom, zIndex: 6000, background: 'linear-gradient(to top, rgba(0,0,0,0.55), rgba(0,0,0,0.0))' }}>
      <div className="px-2 pb-2" style={{ height: panelHeight }}>
        <div className="hud-panel p-2 grid grid-cols-4 gap-2 text-white h-full">
          {players.length > 0 ? (
            <>
              {/* 4 игрока */}
              {players.map((p, i) => {
                const k = keyOf(p);
                let list = ((byPlayer.get(k) || []).concat(byPlayer.get(i) || []).concat(byPlayer.get(String(i)) || [])).slice(-18);
                // приоритет: intention > decision > perception, затем по свежести
                const prio = (e) => (e.kind==='intention' || e.intention ? 0 : (e.kind==='decision' || e.decisionType ? 1 : 2));
                list = list.sort((a,b) => {
                  const pa = prio(a), pb = prio(b);
                  if (pa !== pb) return pa - pb;
                  const ta = a.ts || a.t || a.time || 0;
                  const tb = b.ts || b.t || b.time || 0;
                  return tb - ta; // свежее выше
                });
                // Схлопываем почти одинаковые события внутри небольшого окна времени
                const lastByKey = new Map();
                const DEDUPE_MS = 160;
                const filtered = [];
                for (const e of list) {
                  const kind = kindOf(e);
                  const primary = e?.reasoning?.primary || e?.intention || e?.what || e?.primary || e?.decisionType || 'event';
                  const key = kind + '|' + primary;
                  const ts = e.ts || e.t || e.time || 0;
                  const prev = lastByKey.get(key);
                  if (!prev || (prev.ts == null) || (ts + DEDUPE_MS <= prev.ts)) {
                    filtered.push(e);
                    lastByKey.set(key, { ts });
                  }
                }
                list = filtered.slice(0, maxRowsPerPlayer);
                return (
                  <div key={k} className={`min-h-[72px] hud-card pointer-events-auto ${p.role==='hunter' ? 'ring-1 ring-blue-400/30' : p.role==='cover' ? 'ring-1 ring-emerald-400/30' : ''}` }>
                    <div className="text-[12px] opacity-80 mb-1 truncate flex items-center gap-2 flex-wrap">
                      <span className="inline-block w-2 h-2 rounded-full" style={{background:p.role==='hunter'? '#3b82f6' : p.role==='cover'? '#10b981':'#aaa'}}></span>
                      <span>{p.name || p.id || `P${i+1}`}</span>
                      {(() => { const m = latestPerception.get(i) || {}; const distVal = (m.dist != null ? m.dist : m.distBall); return (
                        <span className="inline-flex gap-1 ml-1" style={{display:'inline-flex', gap:4, marginLeft:4}}>
                          {distVal != null && <Badge title="dist">{Math.round(distVal)}</Badge>}
                          {m.eta != null && <Badge title="eta">{fmtEta(typeof m.eta === 'number' && m.eta < 50 ? Math.round(m.eta*1000) : m.eta)}</Badge>}
                          {m.net != null && <Badge title="net">{Math.round((m.net||0)*100)}%</Badge>}
                          {m.tgt != null && <Badge title="tgt">{Math.round(m.tgt)}</Badge>}
                        </span>
                      ); })()}
                    </div>
                    <div className={`overflow-y-auto pr-1 text-[11px] leading-tight custom-scrollbar ${list.length > 1 ? 'border-t border-white/10 mt-1 pt-1' : ''}`} style={{ maxHeight: panelHeight - 36 }}>
                      {list.length ? list.map((e, idx) => <Row key={idx} e={e} />) : (
                        <div className="opacity-50">—</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </>
          ) : (
            <>
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="min-h-[72px] hud-card pointer-events-auto">
                  <div className="text-[12px] opacity-80 mb-1">P{i + 1}</div>
                  <div className="overflow-y-auto pr-1 text-[11px] leading-tight custom-scrollbar" style={{ maxHeight: panelHeight - 36 }}>
                    <div className="opacity-50">—</div>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
        <div className="flex items-center justify-between text-[10px] text-white/80 mt-[2px] select-none">
          <div className="px-2 py-[2px] bg-black/40 rounded-full flex items-center gap-2">
            <span>Frame {frameIndex}</span>
            {!hasDT && <span className="text-[9px] opacity-70">(no DecisionTracker)</span>}
          </div>
          <div className="px-3 py-[2px] bg-black/50 rounded-full pointer-events-auto hover:bg-white/20 transition-colors cursor-pointer" title="Свернуть (H)" onClick={() => setCollapsed(true)}>hide (H)</div>
        </div>
      </div>
    </div>
  );
}