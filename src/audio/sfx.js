// src/audio/sfx.js
// Centralized short SFX playback with simple caching.

let _ctx = null;
function getCtx(){
  if (typeof window === 'undefined') return null;
  if (!_ctx){ const Ctx = window.AudioContext || window.webkitAudioContext; if(Ctx) _ctx = new Ctx(); }
  return _ctx;
}

const BUF_CACHE = new Map();

export async function ensureAudio(){
  try{
    if (typeof window === 'undefined') return;
    if (!_ctx){ const Ctx = window.AudioContext || window.webkitAudioContext; if(Ctx) _ctx = new Ctx(); }
    if (_ctx && _ctx.state === 'suspended') { await _ctx.resume(); }
  }catch(_){/* ignore */}
}

export async function loadBuffer(url){
  await ensureAudio();
  const ctx = getCtx(); if(!ctx || ctx.state !== 'running') return null;
  if (BUF_CACHE.has(url)) return BUF_CACHE.get(url);
  const res = await fetch(url); const arr = await res.arrayBuffer();
  const buf = await ctx.decodeAudioData(arr);
  BUF_CACHE.set(url, buf); return buf;
}

export async function playSound(kind, meta={}){
  try{
    await ensureAudio();
    const ctx = getCtx(); if(!ctx || ctx.state !== 'running') return;
    const SFX = {
      volley:    '/sfx/volley.wav',
      smash:     '/sfx/smash.wav',
      vibora:    '/sfx/vibora.wav',
      bandeja:   '/sfx/bandeja.wav',
      chiquita:  '/sfx/chiquita.wav',
      lob:       '/sfx/lob.wav',
      serve:     '/sfx/serve.wav',
      sidewall:  '/sfx/sidewall.wav',
      meshfence: '/sfx/meshfence.wav',
      backwall:  '/sfx/backwall.wav',
      ground:    '/sfx/floorbounce.wav' // court bounce (your file)
    };
    let key = null;
    // Normalized wall events from physics/walls.js
    if (kind === 'hit_side_glass') key = 'sidewall';
    else if (kind === 'hit_side_mesh') key = 'meshfence';
    else if (kind === 'hit_back_glass') key = 'backwall';
    else if(kind==='hit'){
      const s = meta?.shot;
      if(s==='smash') key='smash';
      else if(s==='vibora') key='vibora';
      else if(s==='bandeja') key='bandeja';
      else if(s==='lob') key='lob';
      else if(s==='drop') key='chiquita';
      else key='volley';
    } else if(kind==='wall'){
      const side = meta?.wallSide; const mat = meta?.wallMat;
      if(side==='top' || side==='bottom') key='backwall';
      else if(mat==='mesh') key='meshfence';
      else key='sidewall';
    } else if(kind==='serve') key='serve';
    else if (kind === 'serve_started' || kind === 'serve_launched') key = 'serve';
    // Court bounce (ground) — support several aliases from physics/meta
    else if (
      kind === 'bounce' || kind === 'ground' || kind === 'floor' || kind === 'bounce_floor' ||
      meta?.surface === 'court' || meta?.surface === 'ground' || meta?.surface === 'floor' ||
      meta?.event === 'groundBounce' || meta?.event === 'floorBounce' || meta?.event === 'floorbounce' || meta?.event === 'bounce_floor' ||
      meta?.kind === 'ground' || meta?.kind === 'floor'
    ) {
      key = 'ground';
    }

    const url = key ? SFX[key] : null; if(!url) return;
    const buf = await loadBuffer(url); if(!buf) return;

    const src = ctx.createBufferSource(); src.buffer = buf;
    const g = ctx.createGain();
    const p = (ctx.createStereoPanner ? ctx.createStereoPanner() : null);
    const pan = typeof meta?.pan === 'number' ? Math.max(-1, Math.min(1, meta.pan)) : 0;

    // Randomize pitch slightly for variety (±5%)
    const detune = (Math.random()*0.10 - 0.05); // -5%..+5%
    try {
      // If playbackRate exists, use it; otherwise try detune in cents (not all browsers support detune on BufferSource)
      if (src.playbackRate && src.playbackRate.value != null) {
        src.playbackRate.value = Math.max(0.5, Math.min(2.0, 1 + detune));
      } else if (typeof src.detune?.setValueAtTime === 'function') {
        src.detune.setValueAtTime(detune * 1200, (getCtx()?.currentTime || 0));
      }
    } catch(_){}

    // Auto-pan from X if pan not provided (expects meta.x in court coords and optional meta.courtW)
    if (p && !(typeof meta?.pan === 'number') && typeof meta?.x === 'number') {
      const courtW = (typeof meta?.courtW === 'number') ? meta.courtW : 1000;
      const midX = courtW * 0.5;
      const rel = Math.max(-1, Math.min(1, (meta.x - midX) / (midX || 1)));
      try { p.pan.value = rel; } catch(_){}
    } else if(p){ try{ p.pan.value = pan; }catch(_){} }

    const base = 0.16;
    const dy = (typeof meta?.y === 'number') ? Math.abs(meta.y - 1000) : 0; // ~netY
    const att = 1 - Math.min(0.5, dy/1400);
    g.gain.value = base * att;
    if(p){ src.connect(p); p.connect(g); } else { src.connect(g); }
    g.connect(ctx.destination);
    src.start();
  }catch(_){/* ignore */}
}

// One-time autoplay unblock on first user gesture
if (typeof window !== 'undefined'){
  const onUserGesture = async () => {
    try { await ensureAudio(); } catch(_){}
  };
  const opts = { once: true, capture: true };
  window.addEventListener('pointerdown', onUserGesture, opts);
  window.addEventListener('mousedown', onUserGesture, opts);
  window.addEventListener('click', onUserGesture, opts);
  window.addEventListener('touchstart', onUserGesture, opts);
  window.addEventListener('keydown', onUserGesture, opts);
}