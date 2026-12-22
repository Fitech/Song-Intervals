import React, { useEffect, useRef } from 'react';
import type { ThemeSceneProps, UpcomingIntensityPoint } from '../../themes/types';

// ============================================================================
// Terraria-inspired 2D Mountain Biker Sidescroller
// ============================================================================
// - Intensity 1-3: joyful downhill descent (morning alpine sky)
// - Intensity 4-5: rolling meadow flats (crisp golden foothills)
// - Intensity 6-10: progressively steeper uphill mountain climbs (sunset -> crimson dusk)
// - Pattern look-ahead: peeks into upcoming song pattern events so steep climbs
//   and summit crests visibly roll in from the right before the drop hits!
// - Sensor-driven: RPM drives articulated IK pedaling legs & standing-climb bob;
//   speed drives world parallax & wheel spin; audio sub-bass/punch adds subtle sky/peak pulse.

interface TerrainNode {
  x: number;
  y: number;
  slope: number; // dy/dx in screen coordinates (negative = uphill, positive = downhill)
  level: number;
  propType: 'none' | 'pine' | 'oak' | 'flower' | 'mushroom' | 'rock' | 'tuft';
  propVariant: number;
  propScale: number;
  signLabel: string | null;
  signColor: string;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
  kind: 'dirt' | 'sweat' | 'leaf' | 'ember' | 'spark' | 'wind';
}

interface Cloud {
  x: number;
  y: number;
  scale: number;
  speed: number;
  puffs: number;
}

interface Star {
  x: number; // normalized 0..1
  y: number; // normalized 0..0.55
  size: number;
  phase: number;
}

const STEP_PX = 28;
const MAX_NODES = 220;
const OUTLINE = '#221a16';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number
): [number, number, number] {
  return [
    Math.round(lerp(a[0], b[0], t)),
    Math.round(lerp(a[1], b[1], t)),
    Math.round(lerp(a[2], b[2], t)),
  ];
}

function rgbStr(c: [number, number, number], alpha = 1): string {
  return alpha >= 1
    ? `rgb(${c[0]},${c[1]},${c[2]})`
    : `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}

/** Deterministic pseudo-random [0..1) from integer index */
function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Maps workout intensity (0..10) to terrain slope dy/dx in canvas screen coords
 * (negative dy/dx = climbing UP the screen; positive dy/dx = descending DOWN).
 */
function intensityToSlope(level: number): number {
  if (level <= 0) return 0.0;
  const table: Record<number, number> = {
    1: 0.34,  // Fast exhilarating descent
    2: 0.24,  // Smooth recovery descent
    3: 0.14,  // Gentle breezy downhill
    4: 0.0,   // Flat meadow
    5: -0.09, // Slight false flat / gentle roll up
    6: -0.19, // Steady foothill climb
    7: -0.29, // Solid mountain climb
    8: -0.39, // Steep hard climb
    9: -0.49, // Very steep alpine push
    10: -0.58, // Epic summit redline climb
  };
  const lo = Math.floor(clamp(level, 1, 10));
  const hi = Math.ceil(clamp(level, 1, 10));
  const frac = clamp(level, 1, 10) - lo;
  return lerp(table[lo], table[hi], frac);
}

function getIntensityColor(level: number): string {
  if (level <= 3) return '#38bdf8';
  if (level <= 7) return '#fbbf24';
  return '#f43f5e';
}

function getGradeBadge(level: number): { text: string; arrow: string; accent: string } {
  if (level <= 0) return { text: 'TRAIL IDLE', arrow: '●', accent: '#94a3b8' };
  if (level <= 2) return { text: 'DESCENT', arrow: '▼', accent: '#38bdf8' };
  if (level === 3) return { text: 'COAST', arrow: '↘', accent: '#38bdf8' };
  if (level <= 5) return { text: 'ROLLING', arrow: '→', accent: '#4ade80' };
  if (level <= 7) return { text: 'CLIMB', arrow: '↗', accent: '#fbbf24' };
  if (level <= 9) return { text: 'STEEP CLIMB', arrow: '▲', accent: '#fb7185' };
  return { text: 'SUMMIT PUSH', arrow: '🔥', accent: '#f43f5e' };
}

/** Sample level at `offsetMs` from upcoming pattern events, or null if no pattern lookahead */
function sampleUpcomingLevel(
  upcoming: UpcomingIntensityPoint[],
  offsetMs: number
): number | null {
  if (!upcoming || upcoming.length === 0) return null;
  let active: number | null = null;
  for (let i = 0; i < upcoming.length; i++) {
    if (upcoming[i].offsetMs <= offsetMs) {
      active = upcoming[i].level;
    } else {
      break;
    }
  }
  return active;
}

/** 2-bone analytic IK for rider's hip -> knee -> pedal (bends knee forward/upward) */
function solveLegIK(
  hipX: number,
  hipY: number,
  footX: number,
  footY: number,
  thighLen: number,
  shinLen: number
): { kneeX: number; kneeY: number } {
  const dx = footX - hipX;
  const dy = footY - hipY;
  const dist = clamp(Math.hypot(dx, dy), 2, thighLen + shinLen - 0.5);
  const cosAngle = clamp(
    (thighLen * thighLen + dist * dist - shinLen * shinLen) / (2 * thighLen * dist),
    -1,
    1
  );
  const baseAngle = Math.atan2(dy, dx);
  // Subtract acos so knee bends forward (to the right / upward in screen space)
  const kneeAngle = baseAngle - Math.acos(cosAngle);
  return {
    kneeX: hipX + Math.cos(kneeAngle) * thighLen,
    kneeY: hipY + Math.sin(kneeAngle) * thighLen,
  };
}

export const MountainBikerScene: React.FC<ThemeSceneProps> = ({
  intensity,
  dominantColor,
  rpm,
  speed,
  hrZone,
  sampleAudioFrame,
  upcomingPattern,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Store reactive props in refs so the 60fps rAF loop never restarts on state ticks
  const propsRef = useRef({
    intensity,
    dominantColor,
    rpm,
    speed,
    hrZone,
    sampleAudioFrame,
    upcomingPattern,
  });
  propsRef.current = {
    intensity,
    dominantColor,
    rpm,
    speed,
    hrZone,
    sampleAudioFrame,
    upcomingPattern,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };
    resize();
    window.addEventListener('resize', resize);

    // World simulation state
    let worldX = 0;
    let camY = 0;
    let smoothIntensity = propsRef.current.intensity || 2;
    let smoothSlope = intensityToSlope(smoothIntensity);
    let smoothSpeedPx = 155;
    let wheelAngle = 0;
    let crankAngle = 0;
    let animTime = 0;
    let suspensionOffset = 0;
    let suspensionVel = 0;
    let prevBikeY = 0;
    let prevBikeSlope = 0;
    let lastGeneratedLevel = Math.max(1, propsRef.current.intensity || 2);
    let nodeCounter = 0;
    let lastAppliedManualLevel = propsRef.current.intensity;

    // Initialize terrain nodes spanning behind and well ahead of viewport
    const nodes: TerrainNode[] = [];
    const pickProp = (idx: number): Pick<TerrainNode, 'propType' | 'propVariant' | 'propScale'> => {
      const r = hash01(idx * 17 + 3);
      const variant = Math.floor(hash01(idx * 31 + 7) * 3);
      const scale = 0.82 + hash01(idx * 53 + 11) * 0.42;
      if (r < 0.14) return { propType: 'pine', propVariant: variant, propScale: scale };
      if (r < 0.21) return { propType: 'oak', propVariant: variant, propScale: scale };
      if (r < 0.34) return { propType: 'flower', propVariant: variant, propScale: scale };
      if (r < 0.41) return { propType: 'mushroom', propVariant: variant, propScale: scale };
      if (r < 0.49) return { propType: 'rock', propVariant: variant, propScale: scale };
      if (r < 0.68) return { propType: 'tuft', propVariant: variant, propScale: scale };
      return { propType: 'none', propVariant: 0, propScale: 1 };
    };

    const appendNode = (targetLevel: number, allowSign: boolean) => {
      const prev = nodes[nodes.length - 1];
      const nextX = prev ? prev.x + STEP_PX : -STEP_PX * 16;
      const idx = nodeCounter++;

      // Smoothly ease terrain slope toward target level's slope so hills feel natural & rideable
      const targetSlope = intensityToSlope(targetLevel);
      const prevSlope = prev ? prev.slope : targetSlope;
      const nextSlope = lerp(prevSlope, targetSlope, 0.22);

      // Gentle organic trail undulation on top of macro slope
      const wave =
        Math.sin(nextX * 0.011) * 0.045 +
        Math.cos(nextX * 0.027) * 0.02;
      const effectiveSlope = nextSlope + wave;
      const nextY = prev ? prev.y + effectiveSlope * STEP_PX : 0;

      // Place a cute Terraria wooden signpost when crossing into a climb, summit, or descent
      let signLabel: string | null = null;
      let signColor = '#fbbf24';
      if (allowSign && prev) {
        const roundedNew = Math.round(targetLevel);
        const roundedOld = Math.round(lastGeneratedLevel);
        if (roundedNew >= 8 && roundedOld < 8) {
          signLabel = `▲ L${roundedNew} CLIMB`;
          signColor = '#f43f5e';
        } else if (roundedNew <= 3 && roundedOld >= 6) {
          signLabel = '★ SUMMIT!';
          signColor = '#38bdf8';
        } else if (roundedNew >= 6 && roundedOld <= 3) {
          signLabel = `↗ L${roundedNew}`;
          signColor = '#fbbf24';
        }
        lastGeneratedLevel = targetLevel;
      }

      const prop = signLabel
        ? { propType: 'none' as const, propVariant: 0, propScale: 1 }
        : pickProp(idx);

      nodes.push({
        x: nextX,
        y: nextY,
        slope: nextSlope,
        level: targetLevel,
        ...prop,
        signLabel,
        signColor,
      });
    };

    const initialLevel = Math.max(1, propsRef.current.intensity || 2);
    for (let i = 0; i < 90; i++) {
      appendNode(initialLevel, false);
    }

    // Helper: sample terrain Y and slope at arbitrary worldX via linear interpolation
    const sampleTerrain = (wx: number): { y: number; slope: number; level: number } => {
      if (nodes.length < 2) return { y: 0, slope: 0, level: 2 };
      const firstX = nodes[0].x;
      const fIdx = (wx - firstX) / STEP_PX;
      const i0 = clamp(Math.floor(fIdx), 0, nodes.length - 2);
      const t = clamp(fIdx - i0, 0, 1);
      const a = nodes[i0];
      const b = nodes[i0 + 1];
      return {
        y: lerp(a.y, b.y, t),
        slope: (b.y - a.y) / STEP_PX,
        level: lerp(a.level, b.level, t),
      };
    };

    // Initialize parallax clouds & twinkling stars
    const clouds: Cloud[] = Array.from({ length: 9 }, (_, i) => ({
      x: (i / 9) * 1800 + hash01(i * 13) * 160,
      y: 55 + hash01(i * 29 + 4) * 150,
      scale: 0.72 + hash01(i * 41 + 9) * 0.65,
      speed: 8 + hash01(i * 19 + 2) * 10,
      puffs: 3 + Math.floor(hash01(i * 7 + 1) * 3),
    }));

    const stars: Star[] = Array.from({ length: 48 }, (_, i) => ({
      x: hash01(i * 11 + 5),
      y: hash01(i * 23 + 9) * 0.52,
      size: 1.5 + hash01(i * 37 + 1) * 2.2,
      phase: hash01(i * 47 + 3) * Math.PI * 2,
    }));

    const particles: Particle[] = [];
    let dirtTimer = 0;
    let sweatTimer = 0;
    let ambientTimer = 0;
    let windTimer = 0;
    let lastTime = performance.now();

    // ---- Drawing Helpers (Terraria-inspired chunky outlines & warm palettes) ----

    const drawCloud = (cx: number, cy: number, scale: number, tintTop: string, tintBottom: string) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(scale, scale);

      // Flat-bottom puffy cloud silhouette
      ctx.beginPath();
      ctx.moveTo(-48, 12);
      ctx.arc(-32, 2, 18, Math.PI * 0.5, Math.PI * 1.45);
      ctx.arc(-10, -8, 22, Math.PI * 1.05, Math.PI * 1.9);
      ctx.arc(18, -3, 19, Math.PI * 1.15, Math.PI * 1.95);
      ctx.arc(36, 4, 14, Math.PI * 1.25, Math.PI * 0.5);
      ctx.closePath();

      const g = ctx.createLinearGradient(0, -26, 0, 14);
      g.addColorStop(0, tintTop);
      g.addColorStop(0.7, tintTop);
      g.addColorStop(1, tintBottom);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(34, 26, 22, 0.25)';
      ctx.stroke();
      ctx.restore();
    };

    const drawPineTree = (
      x: number,
      y: number,
      scale: number,
      leafDark: string,
      leafMid: string,
      leafBright: string,
      sway: number
    ) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(scale, scale);

      // Trunk
      ctx.fillStyle = '#6e452b';
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.rect(-6, -24, 12, 26);
      ctx.fill();
      ctx.stroke();

      // Trunk highlight
      ctx.fillStyle = '#8b5a3c';
      ctx.fillRect(-4, -22, 4, 22);

      // 3 stacked Terraria evergreen tiers
      const tiers = [
        { baseY: -18, w: 30, h: 28 },
        { baseY: -36, w: 25, h: 26 },
        { baseY: -53, w: 19, h: 24 },
      ];
      tiers.forEach((tier, idx) => {
        const s = sway * (idx + 1) * 0.9;
        // Full silhouette
        ctx.beginPath();
        ctx.moveTo(s, tier.baseY - tier.h);
        ctx.lineTo(tier.w + s * 0.4, tier.baseY);
        ctx.lineTo(-tier.w + s * 0.4, tier.baseY);
        ctx.closePath();
        ctx.fillStyle = leafMid;
        ctx.fill();

        // Sunlit left side
        ctx.beginPath();
        ctx.moveTo(s, tier.baseY - tier.h);
        ctx.lineTo(0 + s * 0.4, tier.baseY);
        ctx.lineTo(-tier.w + s * 0.4, tier.baseY);
        ctx.closePath();
        ctx.fillStyle = leafBright;
        ctx.fill();

        // Shaded bottom strip
        ctx.beginPath();
        ctx.moveTo(tier.w * 0.72 + s * 0.4, tier.baseY - 6);
        ctx.lineTo(tier.w + s * 0.4, tier.baseY);
        ctx.lineTo(-tier.w + s * 0.4, tier.baseY);
        ctx.lineTo(-tier.w * 0.72 + s * 0.4, tier.baseY - 6);
        ctx.closePath();
        ctx.fillStyle = leafDark;
        ctx.fill();

        // Chunky outline
        ctx.beginPath();
        ctx.moveTo(s, tier.baseY - tier.h);
        ctx.lineTo(tier.w + s * 0.4, tier.baseY);
        ctx.lineTo(-tier.w + s * 0.4, tier.baseY);
        ctx.closePath();
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = 2;
        ctx.lineJoin = 'round';
        ctx.stroke();
      });

      ctx.restore();
    };

    const drawOakTree = (
      x: number,
      y: number,
      scale: number,
      leafDark: string,
      leafMid: string,
      leafBright: string,
      sway: number
    ) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(scale, scale);

      // Trunk with slight flare
      ctx.fillStyle = '#7c4d32';
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-7, 2);
      ctx.lineTo(-5, -34);
      ctx.lineTo(5, -34);
      ctx.lineTo(8, 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Puffy Terraria oak crown (3 overlapping circles)
      const blobs = [
        { bx: -14 + sway, by: -40, r: 16 },
        { bx: 14 + sway, by: -39, r: 15 },
        { bx: sway * 1.2, by: -51, r: 19 },
      ];
      // Outline pass
      ctx.fillStyle = OUTLINE;
      blobs.forEach((b) => {
        ctx.beginPath();
        ctx.arc(b.bx, b.by, b.r + 2.2, 0, Math.PI * 2);
        ctx.fill();
      });
      // Shadow base pass
      ctx.fillStyle = leafDark;
      blobs.forEach((b) => {
        ctx.beginPath();
        ctx.arc(b.bx, b.by, b.r, 0, Math.PI * 2);
        ctx.fill();
      });
      // Mid foliage
      ctx.fillStyle = leafMid;
      blobs.forEach((b) => {
        ctx.beginPath();
        ctx.arc(b.bx - 1, b.by - 2, b.r * 0.88, 0, Math.PI * 2);
        ctx.fill();
      });
      // Sunlit crown highlights
      ctx.fillStyle = leafBright;
      ctx.beginPath();
      ctx.arc(-5 + sway * 1.1, -56, 9, 0, Math.PI * 2);
      ctx.arc(-18 + sway, -44, 6, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    };

    const drawTrailSign = (x: number, y: number, label: string, accent: string) => {
      ctx.save();
      ctx.translate(x, y);

      // Wooden post
      ctx.fillStyle = '#7c4d32';
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 2;
      ctx.fillRect(-3, -44, 6, 46);
      ctx.strokeRect(-3, -44, 6, 46);

      // Little colored pennant flag on top
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(3, -44);
      ctx.lineTo(22, -39);
      ctx.lineTo(3, -33);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Wooden signboard
      ctx.font = '800 11px Inter, system-ui, sans-serif';
      const tw = ctx.measureText(label).width;
      const bw = Math.max(54, tw + 14);
      const bh = 20;
      const bx = -bw / 2;
      const by = -34;

      ctx.fillStyle = '#d49a6a';
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 4);
      ctx.fill();
      ctx.stroke();

      // Highlight bevel
      ctx.fillStyle = '#e7b98c';
      ctx.fillRect(bx + 2, by + 2, bw - 4, 3);

      // Label text
      ctx.fillStyle = '#231811';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 0, by + bh / 2 + 0.5);

      ctx.restore();
    };

    const drawWheel = (cx: number, cy: number, radius: number, angle: number) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);

      // Outer knobby tire
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fillStyle = '#252429';
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = OUTLINE;
      ctx.stroke();

      // Cute knobby tread notches around wheel
      const knobs = 10;
      ctx.fillStyle = '#1b1a1f';
      for (let i = 0; i < knobs; i++) {
        const a = (i / knobs) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * radius, Math.sin(a) * radius, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }

      // Inner metallic rim
      ctx.beginPath();
      ctx.arc(0, 0, radius - 4.2, 0, Math.PI * 2);
      ctx.fillStyle = '#cbd5e1';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#475569';
      ctx.stroke();

      // Inner wheel cutout (transparent-ish dark center with spokes)
      ctx.beginPath();
      ctx.arc(0, 0, radius - 6.2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
      ctx.fill();

      // Spokes
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 1.4;
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * (radius - 6), Math.sin(a) * (radius - 6));
        ctx.stroke();
      }

      // Hubcap
      ctx.beginPath();
      ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = '#f59e0b';
      ctx.fill();
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.restore();
    };

    const drawMountainBiker = (
      screenX: number,
      screenY: number,
      slopeAngle: number,
      curIntensity: number,
      curWheelAngle: number,
      curCrankAngle: number,
      suspBounce: number,
      t: number,
      duskAmount: number,
      speedFactor: number
    ) => {
      ctx.save();
      ctx.translate(screenX, screenY);
      ctx.scale(1.22, 1.22);

      // Soft ground contact shadow aligned to slope
      ctx.save();
      ctx.rotate(slopeAngle);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.34)';
      ctx.beginPath();
      ctx.ellipse(0, 2, 34, 6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.rotate(slopeAngle);

      const wheelR = 14.5;
      const rearX = -22;
      const frontX = 22;
      const wheelY = -wheelR;

      // Suspension travel compresses chassis slightly on bumps
      const bodyDrop = clamp(suspBounce, -5, 5);
      const bbX = -2; // bottom bracket
      const bbY = -17 + bodyDrop;
      const seatTopX = -11;
      const seatTopY = -36 + bodyDrop;
      const headTopX = 14;
      const headTopY = -38 + bodyDrop;
      const barX = 18;
      const barY = -43 + bodyDrop;

      // ---- Rider posture interpolation ----
      // Climbing hard (>= 7): standing out of saddle, leaning forward, rocking with crank!
      // Descending (<= 3): aero downhill tuck behind saddle!
      const isStandingClimb = curIntensity >= 7 || slopeAngle < -0.25;
      const isDescentTuck = curIntensity <= 3 && slopeAngle > 0.08;
      const climbBob = isStandingClimb ? Math.sin(curCrankAngle * 2) * 3.2 : Math.sin(curCrankAngle * 2) * 0.9;

      const hipX = isStandingClimb
        ? -4 + Math.cos(curCrankAngle) * 1.5
        : isDescentTuck
          ? -18
          : -12;
      const hipY = isStandingClimb
        ? -48 + bodyDrop + climbBob
        : isDescentTuck
          ? -41 + bodyDrop
          : -42 + bodyDrop + climbBob * 0.5;

      const shoulderX = isStandingClimb
        ? 10
        : isDescentTuck
          ? -2
          : 1;
      const shoulderY = isStandingClimb
        ? -63 + bodyDrop + climbBob
        : isDescentTuck
          ? -55 + bodyDrop
          : -60 + bodyDrop + climbBob * 0.6;

      const headX = shoulderX + (isStandingClimb ? 5 : isDescentTuck ? 6 : 2);
      const headY = shoulderY - 11;

      const crankR = 7.5;
      const pedalBackX = bbX + Math.cos(curCrankAngle + Math.PI) * crankR;
      const pedalBackY = bbY + Math.sin(curCrankAngle + Math.PI) * crankR;
      const pedalFrontX = bbX + Math.cos(curCrankAngle) * crankR;
      const pedalFrontY = bbY + Math.sin(curCrankAngle) * crankR;

      // 1. Optional warm headlamp cone in dusk/crimson high intensity
      if (duskAmount > 0.25) {
        ctx.save();
        const beamAlpha = clamp((duskAmount - 0.25) * 0.45, 0, 0.34);
        const grad = ctx.createRadialGradient(headX + 10, headY - 2, 4, headX + 80, headY + 18, 120);
        grad.addColorStop(0, `rgba(254, 240, 138, ${beamAlpha})`);
        grad.addColorStop(1, 'rgba(254, 240, 138, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(headX + 8, headY - 4);
        ctx.lineTo(headX + 150, headY - 22);
        ctx.lineTo(headX + 150, headY + 52);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // 2. Back leg (slightly darker for 2.5D depth)
      const backLeg = solveLegIK(hipX, hipY, pedalBackX, pedalBackY, 15.5, 15.5);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Outline
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(hipX, hipY);
      ctx.lineTo(backLeg.kneeX, backLeg.kneeY);
      ctx.lineTo(pedalBackX, pedalBackY);
      ctx.stroke();
      // Fill
      ctx.strokeStyle = '#1e3a5f';
      ctx.lineWidth = 4.6;
      ctx.stroke();

      // Back shoe
      ctx.fillStyle = '#e11d48';
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(pedalBackX - 3, pedalBackY - 2.5, 8.5, 4.5, 2);
      ctx.fill();
      ctx.stroke();

      // 3. Wheels
      drawWheel(rearX, wheelY, wheelR, curWheelAngle);
      drawWheel(frontX, wheelY, wheelR, curWheelAngle);

      // 4. Mountain bike frame (bright coral-orange Terraria adventure bike)
      const frameColor = curIntensity >= 8 ? '#fb7185' : '#f97316';
      const drawTube = (x1: number, y1: number, x2: number, y2: number, w: number, color: string) => {
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = w + 2.8;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.strokeStyle = color;
        ctx.lineWidth = w;
        ctx.stroke();
      };

      // Rear chainstay & seatstay
      drawTube(rearX, wheelY, bbX, bbY, 3.2, frameColor);
      drawTube(rearX, wheelY, seatTopX + 2, seatTopY + 5, 3.0, frameColor);
      // Main triangle (seat tube, down tube, top tube)
      drawTube(bbX, bbY, seatTopX, seatTopY, 3.6, frameColor);
      drawTube(bbX, bbY, headTopX, headTopY + 6, 4.0, frameColor);
      drawTube(seatTopX + 1, seatTopY + 4, headTopX, headTopY + 2, 3.6, frameColor);
      // Front suspension fork (metallic silver stanchion + orange lower)
      drawTube(headTopX, headTopY, frontX, wheelY, 3.6, '#e2e8f0');
      // Handlebar stem & grips
      drawTube(headTopX, headTopY, barX, barY, 3.2, '#475569');
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(barX, barY, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Saddle
      ctx.fillStyle = '#1e293b';
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.roundRect(seatTopX - 7, seatTopY - 4, 14, 5, 2.5);
      ctx.fill();
      ctx.stroke();

      // Chainring + crank arm
      ctx.beginPath();
      ctx.arc(bbX, bbY, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = '#94a3b8';
      ctx.fill();
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 1.6;
      ctx.stroke();

      // 5. Fluttering Adventure Scarf (waves behind neck!)
      const scarfWaveFreq = 6 + speedFactor * 8;
      const scarfLen = 20 + speedFactor * 14;
      ctx.save();
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 7.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(shoulderX - 2, shoulderY + 1);
      for (let i = 1; i <= 5; i++) {
        const f = i / 5;
        const sx = shoulderX - 2 - f * scarfLen;
        const sy =
          shoulderY +
          1 +
          Math.sin(t * scarfWaveFreq - f * 4.5) * (2.5 + f * 4.5) -
          (isDescentTuck ? 2 : 0);
        ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.strokeStyle = curIntensity >= 8 ? '#fde047' : '#ef4444';
      ctx.lineWidth = 4.5;
      ctx.stroke();
      ctx.restore();

      // 6. Rider Torso (cute teal/cyan adventure jersey with backpack!)
      // Mini trail backpack
      ctx.save();
      const torsoAngle = Math.atan2(shoulderY - hipY, shoulderX - hipX);
      ctx.translate((hipX + shoulderX) / 2, (hipY + shoulderY) / 2);
      ctx.rotate(torsoAngle + Math.PI / 2);

      // Cute brown Terraria hiker pack
      ctx.fillStyle = '#a16207';
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-11, -9, 9, 15, 3);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#eab308';
      ctx.fillRect(-9, -4, 5, 2.5);

      // Jersey torso
      ctx.fillStyle = '#0ea5e9';
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.roundRect(-6.5, -12, 13, 22, 6);
      ctx.fill();
      ctx.stroke();
      // Jersey racing stripe
      ctx.fillStyle = '#bae6fd';
      ctx.fillRect(-5, -2, 10, 3.5);
      ctx.restore();

      // 7. Front leg (brighter + in front of frame)
      const frontLeg = solveLegIK(hipX + 1, hipY + 1, pedalFrontX, pedalFrontY, 15.5, 15.5);
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 8.4;
      ctx.beginPath();
      ctx.moveTo(hipX + 1, hipY + 1);
      ctx.lineTo(frontLeg.kneeX, frontLeg.kneeY);
      ctx.lineTo(pedalFrontX, pedalFrontY);
      ctx.stroke();
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 5.0;
      ctx.stroke();

      // Front crank arm
      ctx.strokeStyle = '#e2e8f0';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(bbX, bbY);
      ctx.lineTo(pedalFrontX, pedalFrontY);
      ctx.stroke();

      // Front shoe
      ctx.fillStyle = '#f43f5e';
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(pedalFrontX - 3, pedalFrontY - 2.5, 9, 4.8, 2);
      ctx.fill();
      ctx.stroke();

      // 8. Front Arm reaching to handlebars
      const elbowX = (shoulderX + barX) / 2 - 2;
      const elbowY = (shoulderY + barY) / 2 + 4;
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 7.2;
      ctx.beginPath();
      ctx.moveTo(shoulderX + 1, shoulderY + 2);
      ctx.lineTo(elbowX, elbowY);
      ctx.lineTo(barX - 1, barY);
      ctx.stroke();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 4.2;
      ctx.stroke();
      // Gloved hand
      ctx.fillStyle = '#fbbf24';
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(barX, barY, 3.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // 9. Cute Chibi/Terraria Head + Mountain Bike Helmet!
      // Face
      ctx.fillStyle = '#fed7aa';
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(headX, headY, 9.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Cute determined eyes / happy grin
      ctx.fillStyle = '#1e1917';
      ctx.fillRect(headX + 3.5, headY - 1.5, 2.2, 3.2);
      // Rosy cheek
      ctx.fillStyle = 'rgba(244, 63, 94, 0.45)';
      ctx.beginPath();
      ctx.arc(headX + 2, headY + 3, 2.2, 0, Math.PI * 2);
      ctx.fill();

      // MTB Helmet dome + visor
      ctx.fillStyle = curIntensity >= 8 ? '#ef4444' : '#22c55e';
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(headX - 0.5, headY - 2, 10.6, Math.PI * 0.92, Math.PI * 2.02);
      ctx.lineTo(headX + 14.5, headY - 2.5); // crisp helmet visor peak!
      ctx.lineTo(headX + 8.5, headY - 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Helmet highlight stripe
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.beginPath();
      ctx.arc(headX - 2, headY - 7, 3.5, Math.PI, Math.PI * 1.9);
      ctx.fill();

      // Little helmet headlamp dot
      if (duskAmount > 0.25) {
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(headX + 9.5, headY - 5, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    };

    // ---- Main 60fps Animation Loop ----
    const frame = (now: number) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      animTime += dt;

      const {
        intensity: rawIntensity,
        dominantColor: domColor,
        rpm: curRpm,
        speed: curSpeed,
        sampleAudioFrame: sampleAudio,
        upcomingPattern: upcoming,
      } = propsRef.current;

      const audio = sampleAudio ? sampleAudio() : null;
      const subBass = audio ? audio.subBass : 0;
      const punch = audio ? audio.transientPunch : 0;

      const activeIntensity = rawIntensity > 0 ? rawIntensity : 2;
      smoothIntensity = lerp(smoothIntensity, activeIntensity, Math.min(1, dt * 3.0));

      // Compute trail scroll speed (px/sec):
      // Scales organically with real wheel speed / cadence, plus fun gravity boost on descents!
      const hasLiveMotion = curSpeed > 0.4 || curRpm > 5;
      const baseFromSensors =
        curSpeed > 0.4
          ? 85 + clamp(curSpeed, 0, 35) * 9.5
          : curRpm > 5
            ? 85 + clamp(curRpm, 0, 130) * 2.3
            : 135 + activeIntensity * 6;
      const descentGravityBoost = activeIntensity <= 3 ? (4 - activeIntensity) * 28 : 0;
      const climbWeightFactor = activeIntensity >= 8 ? 0.86 : 1.0;
      const targetSpeedPx = (baseFromSensors + descentGravityBoost) * climbWeightFactor;
      smoothSpeedPx = lerp(smoothSpeedPx, targetSpeedPx, Math.min(1, dt * 4.0));

      // Advance worldX
      worldX += smoothSpeedPx * dt;

      // Wheel & crank rotation
      const wheelRadiusPx = 14.5;
      wheelAngle += (smoothSpeedPx * dt) / wheelRadiusPx;
      // Cadence drives pedaling legs directly when available; otherwise smooth realistic cadence
      const effectiveRpm =
        curRpm > 3
          ? curRpm
          : hasLiveMotion
            ? clamp(curSpeed * 3.8, 35, 110)
            : activeIntensity <= 2
              ? 42
              : 58 + activeIntensity * 4.5;
      crankAngle += (effectiveRpm / 60) * Math.PI * 2 * dt;

      // Biker horizontal anchor sits in the clean open center-left sweet spot
      const bikerScreenX = clamp(width * 0.39, 290, width - 380);
      const bikerWorldX = worldX;

      // If user manually changed intensity (no pattern lookahead), gently reshape future terrain
      // starting slightly ahead of the biker so slope changes feel responsive immediately
      const hasPatternLookahead = upcoming && upcoming.length > 0;
      if (!hasPatternLookahead && rawIntensity !== lastAppliedManualLevel) {
        lastAppliedManualLevel = rawIntensity;
        // Trim nodes more than 160px ahead so new slope rolls right in smoothly
        const cutX = bikerWorldX + 160;
        while (nodes.length > 10 && nodes[nodes.length - 1].x > cutX) {
          nodes.pop();
        }
      }

      // Generate terrain nodes well past the right edge of the screen
      const rightWorldEdge = bikerWorldX + (width - bikerScreenX) + STEP_PX * 10;
      while (nodes.length === 0 || nodes[nodes.length - 1].x < rightWorldEdge) {
        const nextX = nodes.length ? nodes[nodes.length - 1].x + STEP_PX : bikerWorldX;
        const aheadPx = Math.max(0, nextX - bikerWorldX);
        const offsetMs = (aheadPx / Math.max(110, smoothSpeedPx)) * 1000;
        const lookaheadLevel = hasPatternLookahead
          ? sampleUpcomingLevel(upcoming, offsetMs)
          : null;
        const genLevel = lookaheadLevel ?? activeIntensity;
        appendNode(genLevel, true);
      }

      // Prune old terrain nodes far behind left edge
      const leftPruneEdge = bikerWorldX - bikerScreenX - STEP_PX * 12;
      while (nodes.length > MAX_NODES && nodes[0].x < leftPruneEdge) {
        nodes.shift();
      }

      // Sample terrain directly under rear & front wheels for ultra-smooth bike pitch!
      const rearSample = sampleTerrain(bikerWorldX - 22);
      const frontSample = sampleTerrain(bikerWorldX + 22);
      const bikeWorldY = (rearSample.y + frontSample.y) * 0.5;
      const bikeSlope = (frontSample.y - rearSample.y) / 44;
      const bikeAngle = Math.atan(bikeSlope);
      smoothSlope = lerp(smoothSlope, bikeSlope, Math.min(1, dt * 6));

      // Simple spring-damper suspension bounce triggered by slope changes / bumps
      const slopeAccel = (bikeSlope - prevBikeSlope) / Math.max(dt, 0.01);
      prevBikeSlope = bikeSlope;
      prevBikeY = bikeWorldY;
      void prevBikeY;
      suspensionVel += (-slopeAccel * 0.45 - suspensionOffset * 90 - suspensionVel * 12) * dt;
      suspensionOffset = clamp(suspensionOffset + suspensionVel * dt, -5, 5);

      // Camera Y tracks biker + subtle look-ahead vertically so upcoming mountains stay framed
      const lookAheadSample = sampleTerrain(bikerWorldX + 220);
      const targetCamY = bikeWorldY * 0.78 + lookAheadSample.y * 0.22;
      if (animTime < 0.06) {
        camY = targetCamY;
      } else {
        camY = lerp(camY, targetCamY, Math.min(1, dt * 4.5));
      }

      // Vertical base position places biker nicely in the mid-lower open zone (above bottom HUD)
      const screenOriginY = height * 0.56;
      const worldToScreenX = (wx: number) => bikerScreenX + (wx - bikerWorldX);
      const worldToScreenY = (wy: number) => screenOriginY + (wy - camY);

      // ---- Biome Palette Interpolation (Morning -> Golden Hour -> Crimson Dusk) ----
      // Normalized mood: 0 at L1-3 (Morning), 0.5 at L6 (Golden Hour), 1.0 at L9-10 (Crimson Dusk)
      const mood = clamp((smoothIntensity - 2.5) / 6.5, 0, 1);
      const morningTop: [number, number, number] = [66, 158, 240];
      const morningMid: [number, number, number] = [132, 208, 252];
      const morningLow: [number, number, number] = [212, 244, 255];

      const goldenTop: [number, number, number] = [62, 94, 178];
      const goldenMid: [number, number, number] = [228, 134, 88];
      const goldenLow: [number, number, number] = [253, 212, 136];

      const duskTop: [number, number, number] = [26, 20, 64];
      const duskMid: [number, number, number] = [138, 42, 88];
      const duskLow: [number, number, number] = [245, 114, 62];

      let skyTop: [number, number, number];
      let skyMid: [number, number, number];
      let skyLow: [number, number, number];

      if (mood < 0.5) {
        const t = mood * 2;
        skyTop = lerpRgb(morningTop, goldenTop, t);
        skyMid = lerpRgb(morningMid, goldenMid, t);
        skyLow = lerpRgb(morningLow, goldenLow, t);
      } else {
        const t = (mood - 0.5) * 2;
        skyTop = lerpRgb(goldenTop, duskTop, t);
        skyMid = lerpRgb(goldenMid, duskMid, t);
        skyLow = lerpRgb(goldenLow, duskLow, t);
      }

      // Subtle kiss of Spotify album dominantColor so every song feels unique
      if (domColor) {
        skyTop = lerpRgb(skyTop, domColor, 0.14);
        skyMid = lerpRgb(skyMid, domColor, 0.1);
      }

      // ---- Spawn Particles (dirt kicks, sweat, wind streaks, ambient leaves/embers) ----
      dirtTimer += dt;
      if (dirtTimer > (activeIntensity >= 7 ? 0.08 : 0.16) && smoothSpeedPx > 90) {
        dirtTimer = 0;
        const rearWX = bikerWorldX - 22;
        const rearWY = rearSample.y;
        particles.push({
          x: rearWX,
          y: rearWY - 2,
          vx: -smoothSpeedPx * (0.25 + Math.random() * 0.25),
          vy: -30 - Math.random() * 45,
          size: 2.5 + Math.random() * 2.5,
          color: Math.random() > 0.4 ? '#8b5a3c' : '#5c3a24',
          life: 0,
          maxLife: 0.45 + Math.random() * 0.25,
          kind: 'dirt',
        });
      }

      if (activeIntensity >= 7) {
        sweatTimer += dt;
        if (sweatTimer > (activeIntensity >= 9 ? 0.18 : 0.34)) {
          sweatTimer = 0;
          particles.push({
            x: bikerWorldX + 4,
            y: bikeWorldY - 72,
            vx: -35 - Math.random() * 40,
            vy: -45 - Math.random() * 30,
            size: 2.8,
            color: '#bae6fd',
            life: 0,
            maxLife: 0.55,
            kind: 'sweat',
          });
        }
      }

      if (activeIntensity <= 3 && smoothSpeedPx > 140) {
        windTimer += dt;
        if (windTimer > 0.14) {
          windTimer = 0;
          const spawnX = bikerWorldX + width * 0.55;
          const groundAtSpawn = sampleTerrain(spawnX).y;
          particles.push({
            x: spawnX,
            y: groundAtSpawn - 45 - Math.random() * (height * 0.42),
            vx: -smoothSpeedPx * 1.9,
            vy: 0,
            size: 28 + Math.random() * 44,
            color: 'rgba(255, 255, 255, 0.42)',
            life: 0,
            maxLife: 0.9,
            kind: 'wind',
          });
        }
      }

      ambientTimer += dt;
      if (ambientTimer > (activeIntensity >= 8 ? 0.1 : 0.32)) {
        ambientTimer = 0;
        const isEmber = mood > 0.65;
        particles.push({
          x: bikerWorldX + (Math.random() - 0.2) * width,
          y: isEmber ? camY + height * 0.35 : camY - height * 0.45,
          vx: -25 - Math.random() * 40,
          vy: isEmber ? -28 - Math.random() * 35 : 18 + Math.random() * 24,
          size: isEmber ? 2.6 + Math.random() * 2.2 : 4.2,
          color: isEmber
            ? Math.random() > 0.5
              ? '#fde047'
              : '#fb7185'
            : Math.random() > 0.5
              ? '#86efac'
              : '#4ade80',
          life: 0,
          maxLife: 2.4 + Math.random() * 1.4,
          kind: isEmber ? 'ember' : 'leaf',
        });
      }

      // Burst of cute sparks on heavy audio punch
      if (punch > 0.55 && activeIntensity >= 7 && particles.length < 90) {
        for (let i = 0; i < 3; i++) {
          particles.push({
            x: bikerWorldX - 18,
            y: bikeWorldY - 8,
            vx: -60 - Math.random() * 80,
            vy: -60 - Math.random() * 70,
            size: 3.2,
            color: '#fde047',
            life: 0,
            maxLife: 0.45,
            kind: 'spark',
          });
        }
      }

      // Update particles
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          particles.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.kind === 'dirt' || p.kind === 'sweat' || p.kind === 'spark') {
          p.vy += 210 * dt;
        } else if (p.kind === 'leaf') {
          p.vx += Math.sin(animTime * 4 + i) * 18 * dt;
        }
      }

      // ======================================================================
      // RENDER PASS
      // ======================================================================
      ctx.save();
      ctx.scale(dpr, dpr);

      // 1. Sky Gradient
      const skyGrad = ctx.createLinearGradient(0, 0, 0, height);
      skyGrad.addColorStop(0, rgbStr(skyTop));
      skyGrad.addColorStop(0.55, rgbStr(skyMid));
      skyGrad.addColorStop(1, rgbStr(skyLow));
      ctx.fillStyle = skyGrad;
      ctx.fillRect(0, 0, width, height);

      // 2. Twinkling Terraria Stars (fade in at high intensity / dusk)
      if (mood > 0.45) {
        const starVis = clamp((mood - 0.45) / 0.45, 0, 1);
        stars.forEach((st) => {
          const twinkle = 0.45 + 0.55 * Math.sin(animTime * 3.2 + st.phase);
          const sx = st.x * width;
          const sy = st.y * height;
          ctx.fillStyle = `rgba(255, 250, 225, ${starVis * twinkle * 0.9})`;
          const s = st.size;
          ctx.fillRect(sx - s * 0.5, sy - s * 0.5, s, s);
          if (s > 2.6) {
            ctx.fillRect(sx - s * 1.2, sy - 0.5, s * 2.4, 1);
            ctx.fillRect(sx - 0.5, sy - s * 1.2, 1, s * 2.4);
          }
        });
      }

      // 3. Sun / Crimson Sunset Orb (gently breathes on sub-bass)
      const sunX = width * 0.72;
      const sunY = lerp(height * 0.19, height * 0.34, mood);
      const sunR = 38 + subBass * 10;
      const sunColor: [number, number, number] = lerpRgb([255, 241, 150], [255, 118, 84], mood);

      // Concentric retro halo rings
      ctx.fillStyle = rgbStr(sunColor, 0.14);
      ctx.beginPath();
      ctx.arc(sunX, sunY, sunR * 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = rgbStr(sunColor, 0.25);
      ctx.beginPath();
      ctx.arc(sunX, sunY, sunR * 1.45, 0, Math.PI * 2);
      ctx.fill();
      // Core sun disk
      ctx.fillStyle = rgbStr(lerpRgb([255, 252, 210], [255, 198, 125], mood));
      ctx.beginPath();
      ctx.arc(sunX, sunY, sunR, 0, Math.PI * 2);
      ctx.fill();

      // 4. Fluffy Parallax Clouds
      const cloudTop = rgbStr(lerpRgb([255, 255, 255], [255, 196, 178], mood), 0.92);
      const cloudBot = rgbStr(lerpRgb([205, 228, 248], [166, 98, 134], mood), 0.9);
      clouds.forEach((c) => {
        c.x -= (c.speed + smoothSpeedPx * 0.04) * dt;
        if (c.x < -120) c.x = width + 140;
        drawCloud(c.x, c.y, c.scale, cloudTop, cloudBot);
      });

      // 5. Far Jagged Snow-Capped Mountains (0.14x parallax, subtle sub-bass pulse)
      const farBaseY = height * 0.64 - (camY * 0.04);
      const farParallax = worldX * 0.14;
      const farColor = rgbStr(lerpRgb([94, 132, 186], [76, 46, 102], mood));
      const snowColor = rgbStr(lerpRgb([238, 248, 255], [255, 194, 178], mood));

      ctx.beginPath();
      ctx.moveTo(0, height);
      const peakSpan = 220;
      const firstPeakIdx = Math.floor(farParallax / peakSpan) - 1;
      const numPeaks = Math.ceil(width / peakSpan) + 3;
      const peaks: { sx: number; sy: number; leftX: number; rightX: number }[] = [];

      for (let i = 0; i < numPeaks; i++) {
        const pIdx = firstPeakIdx + i;
        const pWorldX = pIdx * peakSpan;
        const sx = pWorldX - farParallax;
        const h = 110 + hash01(pIdx * 19 + 5) * 145 + subBass * 14;
        const sy = clamp(farBaseY - h, height * 0.16, height * 0.65);
        const valleyY = clamp(farBaseY - 25 - hash01(pIdx * 31) * 35, height * 0.35, height * 0.72);
        const midX = sx + peakSpan * 0.5;
        if (i === 0) ctx.lineTo(sx - peakSpan * 0.5, valleyY);
        ctx.lineTo(sx, sy);
        ctx.lineTo(midX, valleyY);
        peaks.push({ sx, sy, leftX: sx - peakSpan * 0.5, rightX: midX });
      }
      ctx.lineTo(width + peakSpan, height);
      ctx.closePath();
      ctx.fillStyle = farColor;
      ctx.fill();

      // Cute snowy mountain caps
      ctx.fillStyle = snowColor;
      peaks.forEach((pk) => {
        const capH = 26;
        const tL = 0.24;
        const tR = 0.24;
        const lx = lerp(pk.sx, pk.leftX, tL);
        const rx = lerp(pk.sx, pk.rightX, tR);
        ctx.beginPath();
        ctx.moveTo(pk.sx, pk.sy);
        ctx.lineTo(rx, pk.sy + capH);
        ctx.lineTo(pk.sx + 6, pk.sy + capH - 6);
        ctx.lineTo(pk.sx - 4, pk.sy + capH + 2);
        ctx.lineTo(lx, pk.sy + capH - 3);
        ctx.closePath();
        ctx.fill();
      });

      // 6. Midground Forested Rolling Foothills (0.32x parallax)
      const midParallax = worldX * 0.32;
      const midHillY = clamp(height * 0.69 - camY * 0.1, height * 0.42, height * 0.78);
      const midHillColor = rgbStr(lerpRgb([56, 138, 108], [64, 52, 92], mood));
      const midTreeColor = rgbStr(lerpRgb([38, 108, 82], [44, 36, 72], mood));

      ctx.beginPath();
      ctx.moveTo(0, height);
      for (let sx = 0; sx <= width + 32; sx += 32) {
        const mx = sx + midParallax;
        const hy = midHillY + Math.sin(mx * 0.0045) * 32 + Math.cos(mx * 0.011) * 14;
        ctx.lineTo(sx, hy);
      }
      ctx.lineTo(width, height);
      ctx.closePath();
      ctx.fillStyle = midHillColor;
      ctx.fill();

      // Silhouette pines along midground ridge
      const midTreeSpacing = 44;
      const firstMidTree = Math.floor(midParallax / midTreeSpacing) - 1;
      const midTreeCount = Math.ceil(width / midTreeSpacing) + 3;
      ctx.fillStyle = midTreeColor;
      for (let i = 0; i < midTreeCount; i++) {
        const idx = firstMidTree + i;
        if (hash01(idx * 23 + 1) < 0.35) continue;
        const mx = idx * midTreeSpacing;
        const sx = mx - midParallax;
        const hy = midHillY + Math.sin(mx * 0.0045) * 32 + Math.cos(mx * 0.011) * 14;
        const th = 18 + hash01(idx * 41) * 18;
        ctx.beginPath();
        ctx.moveTo(sx, hy - th);
        ctx.lineTo(sx + th * 0.42, hy + 4);
        ctx.lineTo(sx - th * 0.42, hy + 4);
        ctx.closePath();
        ctx.fill();
      }

      // 7. Background Trail Props (Trees & Signposts sitting right behind the grass lip)
      const leafDark = rgbStr(lerpRgb([28, 104, 62], [38, 62, 68], mood));
      const leafMid = rgbStr(lerpRgb([46, 152, 76], [62, 94, 82], mood));
      const leafBright = rgbStr(lerpRgb([106, 206, 92], [176, 146, 98], mood));

      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const sx = worldToScreenX(n.x);
        if (sx < -90 || sx > width + 90) continue;
        const sy = worldToScreenY(n.y);
        const sway = Math.sin(animTime * 2.1 + n.x * 0.02) * (1.2 + smoothSpeedPx * 0.005);

        if (n.propType === 'pine') {
          drawPineTree(sx, sy + 4, n.propScale * 1.15, leafDark, leafMid, leafBright, sway);
        } else if (n.propType === 'oak') {
          drawOakTree(sx, sy + 4, n.propScale * 1.1, leafDark, leafMid, leafBright, sway);
        } else if (n.signLabel) {
          drawTrailSign(sx, sy + 3, n.signLabel, n.signColor);
        }
      }

      // 8. Foreground Terraria Cross-Section Terrain (Stone -> Dirt -> Grass Sod Lip!)
      const visibleNodes = nodes.filter((n) => {
        const sx = worldToScreenX(n.x);
        return sx >= -STEP_PX * 3 && sx <= width + STEP_PX * 3;
      });

      if (visibleNodes.length >= 2) {
        // 8a. Deep Terraria Dirt Layer
        ctx.beginPath();
        ctx.moveTo(worldToScreenX(visibleNodes[0].x), height + 100);
        visibleNodes.forEach((n) => {
          ctx.lineTo(worldToScreenX(n.x), worldToScreenY(n.y));
        });
        ctx.lineTo(worldToScreenX(visibleNodes[visibleNodes.length - 1].x), height + 100);
        ctx.closePath();
        ctx.fillStyle = rgbStr(lerpRgb([138, 90, 58], [102, 62, 48], mood));
        ctx.fill();

        // 8b. Deeper Stone Sub-layer (54px below surface)
        ctx.beginPath();
        ctx.moveTo(worldToScreenX(visibleNodes[0].x), height + 100);
        visibleNodes.forEach((n, idx) => {
          const jagged = (hash01(Math.round(n.x / STEP_PX) * 13) - 0.5) * 12;
          ctx.lineTo(worldToScreenX(n.x), worldToScreenY(n.y) + 54 + jagged + (idx % 2) * 3);
        });
        ctx.lineTo(worldToScreenX(visibleNodes[visibleNodes.length - 1].x), height + 100);
        ctx.closePath();
        ctx.fillStyle = rgbStr(lerpRgb([84, 82, 98], [58, 52, 74], mood));
        ctx.fill();

        // 8c. Subtle Terraria soil pebbles & tiny sparkling mineral flecks underground
        visibleNodes.forEach((n) => {
          const sx = worldToScreenX(n.x);
          const sy = worldToScreenY(n.y);
          const id = Math.round(n.x / STEP_PX);
          // Dirt clod patches
          if (hash01(id * 7 + 2) > 0.45) {
            ctx.fillStyle = 'rgba(66, 38, 22, 0.35)';
            ctx.fillRect(sx - 5, sy + 20 + hash01(id * 11) * 22, 10, 6);
          }
          // Occasional cute underground copper/gold/gem ore speck
          const oreR = hash01(id * 29 + 4);
          if (oreR > 0.84) {
            ctx.fillStyle = oreR > 0.94 ? '#38bdf8' : oreR > 0.89 ? '#fbbf24' : '#d97706';
            ctx.fillRect(sx - 3, sy + 72 + hash01(id * 37) * 55, 6, 5);
          }
        });

        // 8d. Lush Overhanging Grass Turf Cap (bright highlight + mid green + chunky outline)
        const grassTop = rgbStr(lerpRgb([124, 232, 92], [176, 178, 86], mood * 0.7));
        const grassMid = rgbStr(lerpRgb([62, 184, 72], [86, 128, 72], mood * 0.75));

        ctx.beginPath();
        visibleNodes.forEach((n, idx) => {
          const sx = worldToScreenX(n.x);
          const sy = worldToScreenY(n.y);
          if (idx === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        for (let i = visibleNodes.length - 1; i >= 0; i--) {
          const n = visibleNodes[i];
          const sx = worldToScreenX(n.x);
          const sy = worldToScreenY(n.y);
          const id = Math.round(n.x / STEP_PX);
          const overhang = 11 + (id % 2 === 0 ? 5 : 0);
          ctx.lineTo(sx, sy + overhang);
        }
        ctx.closePath();
        ctx.fillStyle = grassMid;
        ctx.fill();

        // Top sunlit highlight ribbon
        ctx.strokeStyle = grassTop;
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        visibleNodes.forEach((n, idx) => {
          const sx = worldToScreenX(n.x);
          const sy = worldToScreenY(n.y) + 2;
          if (idx === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.stroke();

        // Crisp dark retro top outline along the trail surface
        ctx.strokeStyle = OUTLINE;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        visibleNodes.forEach((n, idx) => {
          const sx = worldToScreenX(n.x);
          const sy = worldToScreenY(n.y);
          if (idx === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        });
        ctx.stroke();
      }

      // 9. Cute Surface Details (flowers, red mushrooms, mossy boulders, grass tufts)
      for (let i = 0; i < visibleNodes.length; i++) {
        const n = visibleNodes[i];
        if (n.propType === 'none' || n.propType === 'pine' || n.propType === 'oak') continue;
        const sx = worldToScreenX(n.x);
        const sy = worldToScreenY(n.y);

        if (n.propType === 'tuft') {
          ctx.strokeStyle = grassMidColor(mood);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(sx - 4, sy);
          ctx.lineTo(sx - 7, sy - 7);
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx + 1, sy - 9);
          ctx.moveTo(sx + 4, sy);
          ctx.lineTo(sx + 7, sy - 6);
          ctx.stroke();
        } else if (n.propType === 'flower') {
          const petalColors = ['#f43f5e', '#fde047', '#60a5fa'];
          ctx.strokeStyle = '#22c55e';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx, sy - 10);
          ctx.stroke();
          ctx.fillStyle = petalColors[n.propVariant % petalColors.length];
          ctx.strokeStyle = OUTLINE;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(sx, sy - 11, 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#fef08a';
          ctx.beginPath();
          ctx.arc(sx, sy - 11, 1.4, 0, Math.PI * 2);
          ctx.fill();
        } else if (n.propType === 'mushroom') {
          // Iconic cute red-and-white Terraria mushroom
          ctx.fillStyle = '#fef3c7';
          ctx.strokeStyle = OUTLINE;
          ctx.lineWidth = 1.4;
          ctx.fillRect(sx - 2, sy - 6, 4, 6);
          ctx.strokeRect(sx - 2, sy - 6, 4, 6);
          ctx.fillStyle = '#ef4444';
          ctx.beginPath();
          ctx.arc(sx, sy - 6, 6, Math.PI, 0);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(sx - 2.5, sy - 10, 2, 2);
          ctx.fillRect(sx + 1.5, sy - 9, 1.8, 1.8);
        } else if (n.propType === 'rock') {
          ctx.fillStyle = '#94a3b8';
          ctx.strokeStyle = OUTLINE;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(sx - 9, sy + 1);
          ctx.lineTo(sx - 6, sy - 8);
          ctx.lineTo(sx + 4, sy - 9);
          ctx.lineTo(sx + 10, sy + 1);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#cbd5e1';
          ctx.fillRect(sx - 4, sy - 6, 6, 2.5);
        }
      }

      // 10. Cute Mountain Biker!
      const bikerScreenY = worldToScreenY(bikeWorldY);
      const speedNorm = clamp((smoothSpeedPx - 80) / 240, 0, 1);
      drawMountainBiker(
        bikerScreenX,
        bikerScreenY,
        bikeAngle,
        activeIntensity,
        wheelAngle,
        crankAngle,
        suspensionOffset,
        animTime,
        mood,
        speedNorm
      );

      // 11. Particles (dirt, sweat, leaves, embers, sparks, wind lines)
      particles.forEach((p) => {
        const px = worldToScreenX(p.x);
        const py = worldToScreenY(p.y);
        const alpha = clamp(1 - p.life / p.maxLife, 0, 1);

        if (p.kind === 'wind') {
          // Keep wind streaks strictly above ground surface
          if (p.y > sampleTerrain(p.x).y - 24) return;
          ctx.strokeStyle = `rgba(255, 255, 255, ${alpha * 0.45})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + p.size, py);
          ctx.stroke();
        } else if (p.kind === 'sweat') {
          ctx.fillStyle = `rgba(186, 230, 253, ${alpha})`;
          ctx.beginPath();
          ctx.arc(px, py, p.size, 0, Math.PI * 2);
          ctx.fill();
        } else if (p.kind === 'leaf') {
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(animTime * 4 + p.life * 3);
          ctx.fillStyle = p.color;
          ctx.globalAlpha = alpha * 0.9;
          ctx.beginPath();
          ctx.ellipse(0, 0, p.size, p.size * 0.55, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else {
          ctx.fillStyle = p.color;
          ctx.globalAlpha = alpha;
          ctx.fillRect(px - p.size * 0.5, py - p.size * 0.5, p.size, p.size);
          ctx.globalAlpha = 1;
        }
      });

      // Subtle vignette along top/bottom edges so HUD pills & bottom timeline always pop cleanly
      const topVig = ctx.createLinearGradient(0, 0, 0, 110);
      topVig.addColorStop(0, 'rgba(10, 15, 30, 0.45)');
      topVig.addColorStop(1, 'rgba(10, 15, 30, 0)');
      ctx.fillStyle = topVig;
      ctx.fillRect(0, 0, width, 110);

      const botVig = ctx.createLinearGradient(0, height - 110, 0, height);
      botVig.addColorStop(0, 'rgba(10, 15, 30, 0)');
      botVig.addColorStop(1, 'rgba(10, 15, 30, 0.55)');
      ctx.fillStyle = botVig;
      ctx.fillRect(0, height - 110, width, 110);

      ctx.restore();
      rafId = window.requestAnimationFrame(frame);
    };

    const grassMidColor = (moodVal: number) =>
      rgbStr(lerpRgb([46, 162, 64], [74, 118, 66], moodVal * 0.75));

    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  const badge = getGradeBadge(intensity);
  const levelColor = getIntensityColor(intensity);
  const gradePct =
    intensity <= 0
      ? 0
      : Math.round(-intensityToSlope(intensity) * 28); // Intuitive display grade (-10% to +16%)

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 0,
        overflow: 'hidden',
        userSelect: 'none',
      }}
    >
      <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%' }} />

      {/* Crisp upper-center Intensity & Trail Grade Badge (readable from 8ft without covering biker) */}
      <div
        className="trail-grade-hud"
        style={{
          borderColor: `${levelColor}99`,
          boxShadow: `0 8px 28px rgba(0, 0, 0, 0.42), 0 0 22px ${levelColor}38`,
        }}
      >
        <span
          className="trail-grade-level"
          style={{ textShadow: `0 0 20px ${levelColor}` }}
        >
          {intensity > 0 ? intensity : '–'}
        </span>
        <div className="trail-grade-meta">
          <span className="trail-grade-label" style={{ color: badge.accent }}>
            {badge.arrow} {badge.text}
          </span>
          <span className="trail-grade-pct">
            {intensity > 0
              ? `${gradePct > 0 ? `+${gradePct}` : gradePct}% GRADE`
              : 'READY TO RIDE'}
          </span>
        </div>
      </div>
    </div>
  );
};

export default MountainBikerScene;
