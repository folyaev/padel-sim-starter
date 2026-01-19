// src/render/components/Overlays.jsx
import React, { useEffect, useRef, useState } from "react";

export default function Overlays({ faultHUD, testLog, onCloseTestLog, legacyHUD = false }) {
  const s = typeof window !== 'undefined' ? (window.lastFrameState || null) : null;
  const lastDecision = typeof window !== 'undefined' ? (window.lastDecisionName || '') : '';
  const showFrame = !!(legacyHUD && s && (typeof window === 'undefined' ? false : (window.showFrameOverlay ?? true)));

  // Local UI state for Test Log window (draggable + collapsible)
  const [logPos, setLogPos] = useState({ x: 24, y: 24 });
  const [logCollapsed, setLogCollapsed] = useState(false);
  const draggingRef = useRef(null);

  useEffect(() => {
    function onKey(e){
      if ((e.key === 'f' || e.key === 'F') && !e.repeat) {
        try {
          if (typeof window !== 'undefined') {
            window.showFrameOverlay = !window.showFrameOverlay;
          }
        } catch(_){}
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    function onMove(e){
      const d = draggingRef.current; if (!d) return;
      const nx = Math.max(8, Math.min((e.clientX - d.dx), (window.innerWidth - 200)));
      const ny = Math.max(8, Math.min((e.clientY - d.dy), (window.innerHeight - 80)));
      setLogPos({ x: nx, y: ny });
    }
    function onUp(){ draggingRef.current = null; }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }, []);

  function startDrag(e){
    const box = e.currentTarget.parentElement.getBoundingClientRect();
    draggingRef.current = { dx: e.clientX - box.left, dy: e.clientY - box.top };
  }

  // Small helpers for pretty pills/rows
  const Pill = ({ children, tone = 'default' }) => (
    <span
      className={
        'hud-chip text-[10px] ' +
        (tone === 'ok' ? 'hud-chip--ok' : tone === 'warn' ? 'hud-chip--warn' : tone === 'bad' ? 'hud-chip--err' : '')
      }
    >{children}</span>
  );

  const Row = ({ label, children }) => (
    <div className="flex items-center gap-2"><span className="opacity-70 text-white font-mono">{label}</span>{children}</div>
  );

  const RolePill = ({ team = 'top', hunter }) => {
    const c = team === 'top' ? 'from-sky-400/25 to-sky-600/25' : 'from-violet-400/25 to-violet-600/25';
    const h = hunter || '-';
    const cover = h === 'L' ? 'R' : h === 'R' ? 'L' : '-';
    return (
      <div className={`inline-flex items-center gap-2 px-2 py-[3px] rounded-lg bg-gradient-to-br ${c} border border-white/15 shadow`}> 
        <span className="text-[10px] font-semibold opacity-80">{team.toUpperCase()}</span>
        <span className="text-[11px]">H:{h}</span>
        <span className="text-[11px] opacity-80">C:{cover}</span>
      </div>
    );
  };

  const num = (v) => {
    const n = Number(v || 0);
    return (Math.round(n * 100) / 100).toFixed(2);
  };

  return (
    <>
      {/* Fault banner (center) */}
      {faultHUD && Date.now() < (faultHUD.until || 0) && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="px-6 py-3 rounded-2xl text-white text-lg font-bold testlog">
            {faultHUD.text}
          </div>
        </div>
      )}

      {/* FRAME overlay – compact, pretty, and non-blocking */}
      {showFrame && (
        <div className="fixed top-16 left-4 pointer-events-none z-[9999] text-white">
          <div className="hud-panel p-3 min-w-[320px] max-w-[92vw]">
            <div className="flex items-center justify-between mb-1">
              <div className="font-semibold text-xs tracking-wide font-mono">Frame {s.t ?? 0} <span className="opacity-60">(F to toggle)</span></div>
              {lastDecision ? (
                <span className="inline-flex items-center gap-1 px-2 py-[2px] rounded-full bg-emerald-500/20 border border-emerald-400/40 text-[10px] text-emerald-100">
                  last: {lastDecision}
                </span>
              ) : <span />}
            </div>

            {/* Roles row */}
            <div className="flex items-center gap-2 mb-2">
              <RolePill team="top" hunter={(s.hunterLock && s.hunterLock.top) || '-'} />
              <RolePill team="bottom" hunter={(s.hunterLock && s.hunterLock.bottom) || '-'} />
            </div>

            {/* Status grid */}
            <div className="grid grid-cols-2 gap-1 text-[11px]">
              <Row label="phase"><Pill>{String(s.phase || '-')}</Pill></Row>
              <Row label="await"><Pill tone={s.awaitLandingTeam? 'warn':'default'}>{s.awaitLandingTeam || '-'}</Pill></Row>
              <Row label="floor"><Pill tone={s.floorLatched? 'ok':'bad'}>{String(!!s.floorLatched)}</Pill></Row>
              <Row label="splitTop"><Pill>{num(s.splitStepTop)}</Pill></Row>
              <Row label="splitBot"><Pill>{num(s.splitStepBot)}</Pill></Row>
              <Row label="anchorTop"><Pill>{num(s.coverAnchorForce?.top)}</Pill></Row>
              <Row label="anchorBot"><Pill>{num(s.coverAnchorForce?.bottom)}</Pill></Row>
            </div>
          </div>
        </div>
      )}

      {/* Test log window (top-right) */}
      {testLog && (
        <div className="fixed z-[9999] testlog text-xs rounded-xl max-w-[90vw] max-h-[60vh] overflow-hidden pointer-events-auto" style={{ top: logPos.y, left: logPos.x }}>
          <div className="flex items-center justify-between px-3 py-2 testlog__header cursor-move select-none" onMouseDown={startDrag}>
            <span className="font-semibold text-white">Test results</span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setLogCollapsed(v=>!v)}
                className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white transition"
                title="Collapse/Expand"
              >{logCollapsed ? 'Expand' : 'Collapse'}</button>
              <button
                onClick={() => { try { navigator.clipboard?.writeText?.(testLog); } catch(_){} }}
                className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white transition"
                title="Copy to clipboard"
              >Copy</button>
              <button
                onClick={() => { try { const blob = new Blob([testLog], {type:'text/plain'}); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = 'test-results.txt'; a.click(); setTimeout(()=>URL.revokeObjectURL(url), 1000); } catch(_){} }}
                className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white transition"
                title="Download as file"
              >Download</button>
              <button
                onClick={onCloseTestLog}
                className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white transition"
                title="Close"
              >×</button>
            </div>
          </div>
          {!logCollapsed && (
          <pre className="p-2 overflow-auto whitespace-pre-wrap leading-tight">{testLog}</pre>
          )}
        </div>
      )}
    </>
  );
}