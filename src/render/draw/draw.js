// src/render/draw.js
import { clamp, dist } from "../../utils/math.js";

// --- Constants ---
const DPR = window.devicePixelRatio || 1;

const COURT_COLOR = '#3a5a9d';
const COURT_NOISE_ALPHA = 0.08;

const LINE_COLOR = "rgba(255,255,255,0.9)";
const LINE_SHADOW_COLOR = 'rgba(255,255,255,0.4)';
const LINE_SHADOW_BLUR = 4 * DPR;

const WALL_SHADOW_COLOR = 'rgba(0,0,0,0.4)';
const WALL_SHADOW_BLUR = 10 * DPR;

const GLASS_GRADIENT_STOPS = [
  { offset: 0.00, color: 'rgba(205,230,255,0.14)' },
  { offset: 0.55, color: 'rgba(190,220,250,0.11)' },
  { offset: 1.00, color: 'rgba(175,210,245,0.13)' }
];
const GLASS_STROKE_COLOR = 'rgba(255,255,255,0.26)';
const GLASS_STROKE_WIDTH = Math.max(1.25 * DPR, 1);
const GLASS_HIGHLIGHT_ALPHA = 0.08;

const MESH_FILL_COLOR = 'rgba(40, 50, 70, 0.3)';
const MESH_STROKE_COLOR = 'rgba(200, 220, 240, 0.15)';
const MESH_LINE_WIDTH = 1 * DPR;
const MESH_STEP_PX = 20;

const NET_COLOR = '#889';
const NET_TOP_COLOR = 'rgba(250,250,250,0.95)';
const NET_STROKE_COLOR = 'rgba(0,0,0,0.4)';
const NET_LINE_WIDTH = 1 * DPR;

const BALL_SHADOW_ALPHA_MAX = 0.35;
const BALL_SHADOW_BLUR_RATIO = 0.3;
const BALL_SHADOW_OFFSET_Y_RATIO = 0.18;

const PLAYER_SHADOW_COLOR = 'rgba(0,0,0,0.30)';
const PLAYER_SHADOW_BLUR_RATIO = 0.30;
const PLAYER_SHADOW_OFFSET_Y_RATIO = 0.18;

const HUD_BG_COLOR = 'rgba(0,0,0,0.55)';
const HUD_TEXT_COLOR = 'white';
const HUD_BORDER_RADIUS = 6;
const HUD_PADDING_X = 8;
const HUD_PADDING_Y = 4;

const SHOTHUD_BG_COLOR = 'rgba(0,0,0,0.35)';
const SHOTHUD_SHADOW_COLOR = 'rgba(0,0,0,0.6)';
const SHOTHUD_SHADOW_BLUR = 8 * DPR;

const TEAM_LINK_TONES = {
  top: {
    band: ['rgba(37,99,235,0.92)', 'rgba(56,189,248,0.82)'],
    accent: 'rgba(191,219,254,0.38)',
    halo: 'rgba(125,211,252,0.50)',
    haloEdge: 'rgba(30,64,175,0.05)'
  },
  bottom: {
    band: ['rgba(16,185,129,0.92)', 'rgba(45,212,191,0.78)'],
    accent: 'rgba(167,243,208,0.34)',
    halo: 'rgba(110,231,183,0.50)',
    haloEdge: 'rgba(6,95,70,0.05)'
  }
};

const LINK_STATUS_COLORS = {
  ok: { iconBg: 'rgba(34,197,94,0.95)', highlight: 'rgba(16,185,129,0.40)' },
  warn: { iconBg: 'rgba(245,158,11,0.95)', highlight: 'rgba(250,204,21,0.45)' },
  danger: { iconBg: 'rgba(239,68,68,0.95)', highlight: 'rgba(248,113,113,0.55)' }
};

// --- Helpers ---
function createNoiseTexture(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const imageData = ctx.createImageData(width, height);
  const data = imageData.data;
  for (let i = 0; i < data.length; i += 4) {
    const value = Math.floor(Math.random() * 25);
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
    data[i + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

function drawCircle(ctx, x, y, r, fill) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.1, r), 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.shadowColor = PLAYER_SHADOW_COLOR;
  ctx.shadowBlur = r * PLAYER_SHADOW_BLUR_RATIO;
  ctx.shadowOffsetY = r * PLAYER_SHADOW_OFFSET_Y_RATIO;
  ctx.fill();
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  if (!r) {
    ctx.rect(x, y, w, h);
    return;
  }
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawRacket(ctx, cx, cy, angle, sizePx, team, rk) {
  const headR = sizePx * rk.headRRatio;
  const handleL = sizePx * rk.handleLRatio;
  const handleW = sizePx * rk.handleWRatio;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  const hw = handleW / 2;
  ctx.fillStyle = team === 'top' ? '#222' : '#ddd';
  ctx.beginPath();
  ctx.moveTo(0, -hw);
  ctx.lineTo(handleL, -hw);
  ctx.lineTo(handleL, hw);
  ctx.lineTo(0, hw);
  ctx.closePath();
  ctx.fill();
  ctx.translate(handleL, 0);
  ctx.beginPath();
  ctx.fillStyle = '#333';
  ctx.strokeStyle = team === 'top' ? '#000' : '#fff';
  ctx.lineWidth = Math.max(1.5, sizePx * 0.08);
  ctx.arc(0, 0, headR, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

export function draw(ctx, state, cfgRef, canvas, showHud) {
  const cfg = cfgRef.current || cfgRef;
  const dpr = DPR;
  const W = canvas.width, H = canvas.height;

  // --- Layout Calculation ---
  const structurePad = 30 * dpr;
  const scale = Math.min((W - 2 * structurePad) / cfg.courtW, (H - 2 * structurePad) / cfg.courtH);
  const offX = (W - cfg.courtW * scale) / 2, offY = (H - cfg.courtH * scale) / 2;
  const toPx = (x) => x * scale;

  const courtWpx = toPx(cfg.courtW);
  const courtHpx = toPx(cfg.courtH);

  ctx.clearRect(0, 0, W, H);

  // --- 1. Court ---
  ctx.fillStyle = COURT_COLOR;
  ctx.fillRect(offX, offY, courtWpx, courtHpx);

  ctx.save();
  ctx.globalCompositeOperation = 'overlay';
  ctx.globalAlpha = COURT_NOISE_ALPHA;
  const pattern = ctx.createPattern(createNoiseTexture(128, 128), 'repeat');
  ctx.fillStyle = pattern;
  ctx.fillRect(offX, offY, courtWpx, courtHpx);
  ctx.restore();

  // --- 2. Lines ---
  ctx.save();
  ctx.strokeStyle = LINE_COLOR;
  ctx.lineWidth = toPx(cfg.line);
  ctx.shadowColor = LINE_SHADOW_COLOR;
  ctx.shadowBlur = LINE_SHADOW_BLUR;
  const yTopSrv = offY + toPx(cfg.netY - cfg.serviceDY);
  const yBotSrv = offY + toPx(cfg.netY + cfg.serviceDY);
  const midX = offX + toPx(cfg.courtW / 2);
  ctx.beginPath();
  ctx.moveTo(offX, yTopSrv);
  ctx.lineTo(offX + courtWpx, yTopSrv);
  ctx.moveTo(offX, yBotSrv);
  ctx.lineTo(offX + courtWpx, yBotSrv);
  ctx.moveTo(midX, yTopSrv);
  ctx.lineTo(midX, yBotSrv);
  ctx.stroke();
  ctx.restore();

  // --- 3. Walls ---
  const wallThickness = toPx(15);
  const postThickness = toPx(8);

  function drawPanel(x, y, w, h, type) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);

    // Consistent shadow logic for walls
    ctx.shadowColor = WALL_SHADOW_COLOR;
    ctx.shadowBlur = WALL_SHADOW_BLUR;
    ctx.shadowOffsetX = (x < W / 2) ? 3 * dpr : -3 * dpr;
    ctx.shadowOffsetY = (y < H / 2) ? 3 * dpr : -3 * dpr;
    ctx.fillStyle = 'rgba(0,0,0,0.1)';
    ctx.fill();
    ctx.shadowColor = 'transparent';

    ctx.clip();

    if (type === 'glass') {
      // Disable shadows for glass panels
      ctx.shadowColor = 'transparent';

      // Vertical gradient for glass effect
      const g = ctx.createLinearGradient(x, y, x, y + h);
      GLASS_GRADIENT_STOPS.forEach(stop => g.addColorStop(stop.offset, stop.color));
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);

      // Thin inner stroke for glass panels
      ctx.strokeStyle = GLASS_STROKE_COLOR;
      ctx.lineWidth = GLASS_STROKE_WIDTH;
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1));

      // Soft diagonal highlight polygon
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = GLASS_HIGHLIGHT_ALPHA;
      ctx.beginPath();
      ctx.moveTo(x - h * 0.25, y);
      ctx.lineTo(x + w * 0.55, y + h);
      ctx.lineTo(x + w * 0.75, y + h);
      ctx.lineTo(x + h * 0.05, y);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.fill();
      ctx.restore();
    } else {
      // Mesh panel fill and stroke unified
      ctx.fillStyle = MESH_FILL_COLOR;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = MESH_STROKE_COLOR;
      ctx.lineWidth = MESH_LINE_WIDTH;
      ctx.beginPath();
      for (let i = -h; i < w + h; i += MESH_STEP_PX) {
        ctx.moveTo(x + i, y);
        ctx.lineTo(x + i - h, y + h);
        ctx.moveTo(x + i - h, y);
        ctx.lineTo(x + i, y + h);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // Back walls (always glass) — now 5 segments instead of 3
  const backSegments = 5;
  const backPanelW = courtWpx / backSegments;
  for (let i = 0; i < backSegments; i++) {
    drawPanel(offX + i * backPanelW, offY - wallThickness, backPanelW, wallThickness, 'glass');
    drawPanel(offX + i * backPanelW, offY + courtHpx, backPanelW, wallThickness, 'glass');
  }

  // Vertical seams between back panels — visual posts
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = Math.max(2 * dpr, 1.5);
  for (let i = 1; i <= backSegments - 1; i++) {
    const xCut = offX + i * backPanelW;
    // top
    ctx.beginPath();
    ctx.moveTo(xCut, offY - wallThickness);
    ctx.lineTo(xCut, offY);
    ctx.stroke();
    // bottom
    ctx.beginPath();
    ctx.moveTo(xCut, offY + courtHpx);
    ctx.lineTo(xCut, offY + courtHpx + wallThickness);
    ctx.stroke();
  }
  ctx.restore();

  // Side walls — layout: top 2 glass, middle 6 mesh, bottom 2 glass (no door posts)
  const sidePanelH = courtHpx / 10;
  const nGlass = Math.max(0, Math.min(5, Math.round(10 * (cfg.wall?.sideGlassLenRatio ?? 0.20)))); // 0.20 -> 2

  for (let i = 0; i < 10; i++) {
    const yPos = offY + i * sidePanelH;
    const atEndGlass = (i < nGlass) || (i >= 10 - nGlass);
    const panelType = atEndGlass ? 'glass' : 'mesh';

    // Left side
    drawPanel(offX - wallThickness, yPos, wallThickness, sidePanelH, panelType);
    // Right side
    drawPanel(offX + courtWpx, yPos, wallThickness, sidePanelH, panelType);
  }

  // --- 4. Net ---
  const netYpx = offY + toPx(cfg.netY);
  const netH = toPx(12);
  ctx.fillStyle = NET_COLOR;
  ctx.fillRect(offX - wallThickness, netYpx - netH / 2, wallThickness, netH);
  ctx.fillRect(offX + courtWpx, netYpx - netH / 2, wallThickness, netH);
  ctx.fillStyle = NET_TOP_COLOR;
  ctx.fillRect(offX, netYpx - netH / 2, courtWpx, netH);
  ctx.strokeStyle = NET_STROKE_COLOR;
  ctx.lineWidth = NET_LINE_WIDTH;
  ctx.beginPath();
  for (let i = 0; i < courtWpx; i += toPx(15)) {
    ctx.moveTo(offX + i, netYpx - netH / 2);
    ctx.lineTo(offX + i, netYpx + netH / 2);
  }
  ctx.stroke();

  // --- 5. Players & Ball ---
  function drawBallShadow() {
    if (!cfg.ballZ?.enabled) return;
    const z = state.ball.z || 0;
    const k = cfg.ballZ.scaleK ?? 0.0016;
    const baseR = Math.max(3, toPx(cfg.ballR) * 0.9);
    const shrink = 1 / (1 + z * k * 1.2);
    const rX = baseR * 1.3 * shrink;
    const rY = baseR * 0.5 * shrink;
    const alpha = Math.max(0, BALL_SHADOW_ALPHA_MAX * (1 - Math.min(1, z * k * 0.9)));
    const cx = offX + toPx(state.ball.x);
    const cy = offY + toPx(state.ball.y) + Math.max(2, baseR * 0.2);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'black';
    ctx.beginPath();
    ctx.ellipse(cx, cy, rX, rY, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawTeamLinkOverlay(teamPlayers, team) {
    if (!teamPlayers || teamPlayers.length < 2) return;
    const tone = TEAM_LINK_TONES[team] || TEAM_LINK_TONES.top;
    const sepMin = cfg.sepMin ?? 240;
    const sepMax = cfg.sepMax ?? 420;
    const sepBase = cfg.sepBase ?? 340;

    const sorted = [...teamPlayers].sort((a, b) => a.x - b.x);
    const [pA, pB] = sorted;

    const ax = offX + toPx(pA.x);
    const ay = offY + toPx(pA.y);
    const bx = offX + toPx(pB.x);
    const by = offY + toPx(pB.y);

    const dxPx = bx - ax;
    const dyPx = by - ay;
    const segLenPx = Math.hypot(dxPx, dyPx);
    if (segLenPx < 1) return;

    const distCm = dist(pA.x, pA.y, pB.x, pB.y);
    const warnHigh = sepBase + (sepMax - sepBase) * 0.55;
    const dangerHigh = sepMax + 30;
    const warnLow = Math.max(140, sepMin - 30);
    const dangerLow = Math.max(110, sepMin - 80);

    let status = 'ok';
    let statusLevel = 0;
    if (distCm >= dangerHigh || distCm <= dangerLow) {
      status = 'danger';
      statusLevel = 2;
    } else if (distCm >= warnHigh || distCm <= warnLow) {
      status = 'warn';
      statusLevel = 1;
    }

    const bandThickness = Math.max(16 * dpr, toPx(26));
    const bandRadius = bandThickness / 2;

    // Evaluate approaching ball relative to the gap between players
    const ball = state.ball || {};
    const segDxCm = pB.x - pA.x;
    const segDyCm = pB.y - pA.y;
    const segLenCm2 = segDxCm * segDxCm + segDyCm * segDyCm;
    let projT = 0.5;
    let gapDist = Number.POSITIVE_INFINITY;
    if (segLenCm2 > 1e-5) {
      const bxCm = ball.x ?? cfg.courtW / 2;
      const byCm = ball.y ?? cfg.courtH / 2;
      projT = clamp(((bxCm - pA.x) * segDxCm + (byCm - pA.y) * segDyCm) / segLenCm2, 0, 1);
      const projX = pA.x + segDxCm * projT;
      const projY = pA.y + segDyCm * projT;
      gapDist = dist(bxCm, byCm, projX, projY);
    }

    const ballVy = ball.vy || 0;
    const ballApproaching = team === 'top' ? (ballVy < -0.55) : (ballVy > 0.55);
    const ballOnSide = team === 'top'
      ? ((ball.y ?? cfg.netY) <= cfg.netY + 80)
      : ((ball.y ?? cfg.netY) >= cfg.netY - 80);
    if (ballApproaching && ballOnSide && Number.isFinite(gapDist)) {
      if (gapDist < 95) {
        status = 'danger';
        statusLevel = 3;
      } else if (gapDist < 140 && statusLevel < 2) {
        status = 'warn';
        statusLevel = Math.max(statusLevel, 1);
      }
    }

    // Halo glows behind players
    const haloR = Math.max(bandThickness * 2.6, toPx(cfg.playerR) * 3.2);
    const haloInner = Math.max(haloR * 0.28, 12 * dpr);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.7;
    const gA = ctx.createRadialGradient(ax, ay, haloInner, ax, ay, haloR);
    gA.addColorStop(0, tone.halo);
    gA.addColorStop(1, tone.haloEdge);
    ctx.fillStyle = gA;
    ctx.beginPath();
    ctx.arc(ax, ay, haloR, 0, Math.PI * 2);
    ctx.fill();

    const gB = ctx.createRadialGradient(bx, by, haloInner, bx, by, haloR);
    gB.addColorStop(0, tone.halo);
    gB.addColorStop(1, tone.haloEdge);
    ctx.fillStyle = gB;
    ctx.beginPath();
    ctx.arc(bx, by, haloR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Connection band between teammates
    const ang = Math.atan2(dyPx, dxPx);
    const statusTone = LINK_STATUS_COLORS[status] || LINK_STATUS_COLORS.ok;
    const highlightAlpha = status === 'ok' ? 0.4 : status === 'warn' ? 0.6 : 0.75;

    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(ang);

    const grad = ctx.createLinearGradient(0, 0, segLenPx, 0);
    grad.addColorStop(0, tone.band[0]);
    grad.addColorStop(1, tone.band[1]);
    ctx.fillStyle = grad;
    ctx.globalAlpha = 0.92;
    roundRect(ctx, 0, -bandRadius, segLenPx, bandThickness, bandRadius);
    ctx.fill();

    if (statusLevel >= 2) {
      ctx.globalAlpha = 0.30;
      ctx.fillStyle = 'rgba(239,68,68,0.75)';
      roundRect(ctx, 0, -bandRadius, segLenPx, bandThickness, bandRadius);
      ctx.fill();
    } else if (statusLevel === 1) {
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = 'rgba(245,158,11,0.7)';
      roundRect(ctx, 0, -bandRadius, segLenPx, bandThickness, bandRadius);
      ctx.fill();
    }

    if (tone.accent) {
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = tone.accent;
      roundRect(ctx, 0, -bandThickness * 0.28, segLenPx, bandThickness * 0.56, bandThickness * 0.28);
      ctx.fill();
    }

    const highlightWidth = Math.min(segLenPx * 0.68, Math.max(bandThickness * 1.9, segLenPx * 0.36));
    ctx.globalAlpha = highlightAlpha;
    ctx.fillStyle = statusTone.highlight;
    roundRect(ctx, (segLenPx - highlightWidth) / 2, -bandThickness * 0.6, highlightWidth, bandThickness * 1.2, bandThickness * 0.62);
    ctx.fill();

    if (ballApproaching && Number.isFinite(gapDist)) {
      const markerX = segLenPx * projT;
      const threatAlpha = clamp(1 - gapDist / 220, 0.25, 0.82);
      const markerR = Math.max(bandThickness * 0.65, 14 * dpr);
      ctx.globalAlpha = threatAlpha;
      ctx.fillStyle = statusTone.highlight;
      ctx.beginPath();
      ctx.ellipse(markerX, 0, markerR, bandThickness * 0.75, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();

    // Status badge at midpoint
    const midX = (ax + bx) / 2;
    const midY = (ay + by) / 2;
    const iconR = Math.max(bandThickness * 0.55, 14 * dpr);
    const icon = status === 'ok' ? '✓' : '!';

    ctx.save();
    ctx.globalAlpha = 0.96;
    ctx.fillStyle = statusTone.iconBg;
    ctx.beginPath();
    ctx.arc(midX, midY, iconR, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#fff';
    ctx.font = `${iconR * 1.35}px "Inter", "SF Pro Text", "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(icon, midX, midY + (icon === '!' ? iconR * 0.08 : 0));
    ctx.restore();
  }

  if (showHud) {
    const topPlayers = state.players.filter(p => p.team === 'top');
    if (topPlayers.length >= 2) drawTeamLinkOverlay(topPlayers, 'top');
    const bottomPlayers = state.players.filter(p => p.team === 'bottom');
    if (bottomPlayers.length >= 2) drawTeamLinkOverlay(bottomPlayers, 'bottom');
  }

  state.players.forEach(p => {
    const fill = p.team === 'top' ? cfg.teamColors.top : cfg.teamColors.bottom;
    const px = offX + toPx(p.x), py = offY + toPx(p.y);
    const pr = Math.max(6, toPx(cfg.playerR));
    drawRacket(ctx, px, py, p.racketA || 0, pr, p.team, cfg.racket);
    drawCircle(ctx, px, py, pr, fill);
  });

  // --- 6. Debug HUD (P1..P4 tags) ---
  if (showHud) {
    ctx.save();
    const d = dpr;
    ctx.font = `${10 * d}px ui-monospace, Menlo, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      const px = offX + toPx(p.x);
      const py = offY + toPx(p.y) - Math.max(6, toPx(cfg.playerR)) - 4 * d;

      const tag = `P${i + 1}`;

      const textWidth = ctx.measureText(tag).width;
      const w = Math.max(38, textWidth + HUD_PADDING_X * 2 * d);
      const h = 12 * d + HUD_PADDING_Y * 2 * d;
      const rectX = px - w / 2;
      const rectY = py - h;

      ctx.fillStyle = HUD_BG_COLOR;
      roundRect(ctx, rectX, rectY, w, h, HUD_BORDER_RADIUS);
      ctx.fill();

      ctx.fillStyle = HUD_TEXT_COLOR;
      ctx.fillText(tag, px, py - HUD_PADDING_Y * d);
    }
    ctx.restore();
  }

  // --- 7. Trail ---
  ctx.save();
  for (let i = 0; i < state.trail.length; i++) {
    const tPt = state.trail[i];
    const a = (i + 1) / state.trail.length;
    ctx.globalAlpha = a * 0.35;
    let sTrail = 1.0;
    if (cfg.ballZ?.enabled) {
      const k = cfg.ballZ.scaleK ?? 0.0030;
      const maxS = cfg.ballZ.maxScale ?? 3.2;
      const z = Math.max(0, tPt.z || 0);
      sTrail = 1 + (maxS - 1) * (1 - Math.exp(-k * z));
    }
    const rTrail = Math.max(3, toPx(cfg.ballR) * 0.7 * sTrail);
    drawCircle(ctx, offX + toPx(tPt.x), offY + toPx(tPt.y), rTrail, '#c9f31d');
  }
  ctx.restore();

  drawBallShadow();
  const ballColor = state.ballHitFlash > 0 ? '#ff3333' : '#c9f31d';
  let scaleBall = 1.0;
  if (cfg.ballZ?.enabled) {
    const k = cfg.ballZ.scaleK ?? 0.0030;
    const maxS = cfg.ballZ.maxScale ?? 3.2;
    const z = Math.max(0, state.ball.z || 0);
    scaleBall = 1 + (maxS - 1) * (1 - Math.exp(-k * z));
  }
  const ballRpx = Math.max(4, toPx(cfg.ballR) * scaleBall);
  drawCircle(ctx, offX + toPx(state.ball.x), offY + toPx(state.ball.y), ballRpx, ballColor);
  if (state.ballHitFlash > 0) state.ballHitFlash--;

  // --- 8. ShotHUD ---
  if (showHud && state.shotHUD && state.shotHUD.timer > 0) {
    const t = state.shotHUD.timer;
    const alpha = Math.min(1, Math.max(0, t / 72));
    const strikerTop = state.shotHUD.team === 'top';
    const text = state.shotHUD.text || '';
    ctx.save();
    ctx.globalAlpha = 0.85 * alpha;
    ctx.fillStyle = 'white';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fontSize = Math.max(12 * dpr, toPx(42));
    ctx.font = `${fontSize}px ui-sans-serif, -apple-system, Segoe UI, Roboto, Arial`;
    ctx.shadowColor = SHOTHUD_SHADOW_COLOR;
    ctx.shadowBlur = SHOTHUD_SHADOW_BLUR;
    const centerX = offX + toPx(cfg.courtW / 2);
    const yPos = strikerTop ? (offY + toPx(cfg.netY + 140)) : (offY + toPx(cfg.netY - 140));
    const padX = toPx(18), padY = toPx(10);
    const metrics = ctx.measureText(text);
    const tw = metrics.width + padX * 2;
    const th = fontSize + padY * 2;
    const bx = centerX - tw / 2;
    const by = yPos - th / 2;
    ctx.fillStyle = SHOTHUD_BG_COLOR;
    roundRect(ctx, bx, by, tw, th, toPx(12));
    ctx.fill();
    ctx.fillStyle = 'white';
    ctx.fillText(text, centerX, yPos);
    ctx.restore();
  }
}
