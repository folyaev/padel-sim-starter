// src/render/components/AdvancedHUD.jsx
import React from "react";

// мини-утилы
const n2 = (v) => (Math.round(Number(v || 0) * 100) / 100).toFixed(2);
const pct = (v) => Math.max(0, Math.min(100, Math.round((Number(v||0))*100)));
const fmtEta = (eta) => {
  if (eta == null || Number.isNaN(eta)) return '—';
  let n = (typeof eta === 'string') ? parseFloat(eta) : eta;
  if (!Number.isFinite(n)) return '—';
  // Heuristic: small numbers likely seconds; large — milliseconds
  if (n > 300) {
    // looks like ms already
  } else if (n > 0 && n < 60) {
    n = n * 1000; // seconds → ms
  }
  if (n > 15000) return '>15s';
  if (n >= 1000) return (n/1000).toFixed(1) + 's';
  return Math.round(n) + 'ms';
};

const hasAnchor = (p) => (p?.anchor || 0) > 0.01 || (p?.anchorHoldT || 0) > 0.01;

const roleTone = (p) => {
  const anchor = hasAnchor(p);
  const roleStr = String(p?.role || "").toLowerCase();
  const isHunter = roleStr.includes("hunter") || roleStr === "h";
  if (isHunter) return { bg: "rgba(16,185,129,0.95)", ring: "rgba(16,185,129,0.6)", label: "H" };   // emerald
  if (anchor)  return { bg: "rgba(245,158,11,0.95)", ring: "rgba(245,158,11,0.6)", label: "C*" };   // amber (anchored)
  return { bg: "rgba(156,163,175,0.95)", ring: "rgba(156,163,175,0.6)", label: "C" };               // gray
};
const RoleDot = ({ p }) => {
  const t = roleTone(p);
  return (
    <span
      title={t.label}
      style={{ display: "inline-block", width: 10, height: 10, borderRadius: 999, background: t.bg, boxShadow: `0 0 0 1px ${t.ring}` }}
    />
  );
};
const Pill = ({ children, tone = "default" }) => (
  <span
    className={
      "hud-chip text-[10px] " +
      (tone === "ok" ? "hud-chip--ok" : tone === "warn" ? "hud-chip--warn" : tone === "bad" ? "hud-chip--err" : "")
    }
  >{children}</span>
);

export default function AdvancedHUD({
  poss,
  hudPlayers = [],
  hudBall = { speed: 0, z: 0 },
  showDownload,
  onDownloadLog,
}) {
  const lastDecision = (typeof window !== "undefined" && window.lastDecisionName) ? window.lastDecisionName : "";
  const frame = (typeof window !== "undefined" && window.lastFrameState) ? window.lastFrameState : null;
  const showBadge = (typeof window !== 'undefined') ? (window.SHOW_HUD_BADGE ?? true) : true;

  return (
    <div className="absolute inset-0 pointer-events-none text-white z-[5000]" style={{position:'absolute', inset:0, zIndex: 5000}}>
      {showBadge && (
        <div className="absolute top-1 right-1 bg-emerald-600 text-white text-[10px] px-1.5 py-[2px] rounded pointer-events-none select-none">
          HUD
        </div>
      )}
      {/* верхняя панель: possession + быстрый статус */}
      <div className="absolute left-2 right-2 flex items-start justify-between gap-2" style={{top:48}}>
        {/* Possession bar */}
        <div className="pointer-events-auto hud-panel w-[300px]">
          <div className="text-[12px] font-semibold opacity-90 mb-2">POSSESSION</div>
          <div className="relative w-full h-3 rounded bg-white/10 overflow-hidden border border-white/10">
            <div
              className="absolute left-0 top-0 bottom-0"
              style={{ width: `${Math.max(0, Math.min(100, (1 - (poss||0)) * 100))}%`, background: 'linear-gradient(90deg, rgba(16,185,129,0.85), rgba(16,185,129,0.65))' }}
              title="Bottom"
            />
            <div
              className="absolute right-0 top-0 bottom-0"
              style={{ width: `${Math.max(0, Math.min(100, (poss||0) * 100))}%`, background: 'linear-gradient(270deg, rgba(244,63,94,0.85), rgba(244,63,94,0.65))' }}
              title="Top"
            />
            <div className="absolute inset-0 flex items-center justify-between px-1 text-[10px] font-semibold text-white/80 mix-blend-luminosity select-none">
              <span>Bot {pct(1 - (poss||0))}%</span>
              <span>Top {pct(poss||0)}%</span>
            </div>
          </div>

          {/* список игроков */}
          <div className="mt-3 space-y-2 max-h-[150px] overflow-y-auto pr-1 custom-scrollbar">
            {hudPlayers.map((p, idx) => (
              <div key={p.id || p.name || idx} className="flex items-center justify-between gap-2 py-[6px] px-3 rounded-lg hud-card hover:bg-white/15 transition">
                <div className="flex items-center gap-2">
                  <RoleDot p={p} />
                  <div className="text-[12px] font-semibold" title={p.name || p.id}>{p.name || p.id}</div>
                  <span className="text-[10px] px-1 py-[1px] rounded bg-white/10 border border-white/10">{(String(p.role||"").toUpperCase().startsWith('H')?'H':'C')}</span>
                  <div className="text-[10px] opacity-60">{(p.speed!=null?`⚡ ${n2(p.speed)} m/s`:'' )}{(p.stamina!=null? (p.speed!=null?' • ':'')+`🔋 ${Math.round(p.stamina)}%`: '')}</div>
                  <div className="text-[11px] opacity-70">{p.side || ""}</div>
                </div>
                <div className="flex items-center gap-2">
                  {/* dist / eta (support both new and legacy keys) */}
                  {Number.isFinite(p.dist ?? p.distBall) && (
                    <Pill tone="ok">📏 {Math.round(p.dist ?? p.distBall)}cm</Pill>
                  )}
                  {Number.isFinite(p.eta ?? p.etaPocket) && (
                    <Pill>⏱ {fmtEta(p.eta ?? p.etaPocket)}</Pill>
                  )}
                  {/* affect бейдж */}
                  {p.affect ? (
                    <div className="max-w-[160px] truncate" title={String(p.affect)}><Pill>{p.affect}</Pill></div>
                  ) : null}
                  {/* якорь (если есть) */}
                  {hasAnchor(p) ? <Pill tone="warn">⛓ {n2(p.anchor || p.anchorHoldT)}s</Pill> : null}
                </div>
              </div>
            ))}
          </div>

          {/* нижняя строчка блока */}
          <div className="mt-3 flex items-center justify-between text-[11px] opacity-90 font-mono">
            <div>ball {n2(hudBall?.speed)} m/s • z {Math.round(hudBall?.z || 0)}cm</div>
            {showDownload ? (
              <button
                className="pointer-events-auto px-2.5 py-[3px] rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-[11px] text-emerald-100 transition"
                onClick={(e)=>{ e.stopPropagation(); onDownloadLog && onDownloadLog(); }}
              >
                JSON ⤓
              </button>
            ) : <span />}
          </div>
        </div>

        {/* правая карточка: состояние кадра */}
        {frame ? (
          <div className="hud-panel p-3 min-w-[280px] max-w-[380px] pointer-events-none">
            <div className="flex items-center justify-between mb-2 text-[12px] font-semibold">
              <div className="font-semibold font-mono">Frame {frame.t ?? 0}</div>
              {lastDecision ? <Pill>last: {lastDecision}</Pill> : <span />}
            </div>
            <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] leading-tight tracking-tight">
              <div><span className="opacity-70 font-mono">Top</span> — H:{String(frame.hunterLock?.top || "-")} / C:{String(frame.hunterLock?.top)==="L"?"R":String(frame.hunterLock?.top)==="R"?"L":"-"}</div>
              <div><span className="opacity-70 font-mono">Bot</span> — H:{String(frame.hunterLock?.bottom || "-")} / C:{String(frame.hunterLock?.bottom)==="L"?"R":String(frame.hunterLock?.bottom)==="R"?"L":"-"}</div>
              <div><span className="opacity-70 font-mono">await</span> {frame.awaitLandingTeam || "-"}</div>
              <div><span className="opacity-70 font-mono">phase</span> {String(frame.phase || '-')}</div>
              <div><span className="opacity-70 font-mono">floor</span> {String(!!frame.floorLatched)}</div>
              <div><span className="opacity-70 font-mono">splitT</span> {n2(frame.splitStepTop)}</div>
              <div><span className="opacity-70 font-mono">splitB</span> {n2(frame.splitStepBot)}</div>
              <div><span className="opacity-70 font-mono">anchorT</span> {n2(frame.coverAnchorForce?.top)}</div>
              <div><span className="opacity-70 font-mono">anchorB</span> {n2(frame.coverAnchorForce?.bottom)}</div>
            </div>
          </div>
        ) : <span />}
      </div>
    </div>
  );
}