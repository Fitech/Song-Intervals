import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { UpcomingIntensityPoint } from '../themes/types';

export type IntervalPhaseKind = 'warmup' | 'work' | 'rest' | 'recovery' | 'cooldown';

export interface IntervalSegment {
  id: string;
  kind: IntervalPhaseKind;
  label: string;
  durationSec: number;
  intensity: number;
  round?: number;
  totalRounds?: number;
  bannerText: string;
}

export interface CustomIntervalConfig {
  warmupSec: number;
  workSec: number;
  restSec: number;
  rounds: number;
  endless: boolean;
  workIntensity: number;
  restIntensity: number;
  cooldownSec: number;
}

export interface IntervalPreset {
  id: string;
  name: string;
  shortName: string;
  badge: string;
  description: string;
  buildSegments: () => IntervalSegment[];
  endless?: boolean;
}

export const DEFAULT_CUSTOM_CONFIG: CustomIntervalConfig = {
  warmupSec: 60,
  workSec: 20,
  restSec: 10,
  rounds: 8,
  endless: false,
  workIntensity: 9,
  restIntensity: 2,
  cooldownSec: 60,
};

const CUSTOM_STORAGE_KEY = 'song_intervals_custom_workout_v1';
const BEEPS_STORAGE_KEY = 'song_intervals_timer_beeps_v1';

export function loadCustomConfig(): CustomIntervalConfig {
  try {
    const raw = localStorage.getItem(CUSTOM_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CUSTOM_CONFIG };
    const parsed = JSON.parse(raw) as Partial<CustomIntervalConfig>;
    return {
      warmupSec: clampInt(parsed.warmupSec ?? DEFAULT_CUSTOM_CONFIG.warmupSec, 0, 600),
      workSec: clampInt(parsed.workSec ?? DEFAULT_CUSTOM_CONFIG.workSec, 5, 600),
      restSec: clampInt(parsed.restSec ?? DEFAULT_CUSTOM_CONFIG.restSec, 5, 300),
      rounds: clampInt(parsed.rounds ?? DEFAULT_CUSTOM_CONFIG.rounds, 1, 40),
      endless: Boolean(parsed.endless),
      workIntensity: clampInt(parsed.workIntensity ?? DEFAULT_CUSTOM_CONFIG.workIntensity, 5, 10),
      restIntensity: clampInt(parsed.restIntensity ?? DEFAULT_CUSTOM_CONFIG.restIntensity, 1, 5),
      cooldownSec: clampInt(parsed.cooldownSec ?? DEFAULT_CUSTOM_CONFIG.cooldownSec, 0, 600),
    };
  } catch {
    return { ...DEFAULT_CUSTOM_CONFIG };
  }
}

export function saveCustomConfig(cfg: CustomIntervalConfig): void {
  try {
    localStorage.setItem(CUSTOM_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage errors
  }
}

function loadBeepsEnabled(): boolean {
  try {
    const raw = localStorage.getItem(BEEPS_STORAGE_KEY);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

function clampInt(val: number, min: number, max: number): number {
  const n = Math.round(Number(val) || 0);
  return Math.max(min, Math.min(max, n));
}

export function buildStandardSegments(cfg: CustomIntervalConfig): IntervalSegment[] {
  const segments: IntervalSegment[] = [];
  if (cfg.warmupSec > 0) {
    segments.push({
      id: 'warmup',
      kind: 'warmup',
      label: 'WARM UP',
      durationSec: cfg.warmupSec,
      intensity: 3,
      bannerText: 'WARM UP',
    });
  }

  const count = cfg.endless ? 1 : cfg.rounds;
  for (let r = 1; r <= count; r++) {
    segments.push({
      id: `work-${r}`,
      kind: 'work',
      label: cfg.endless ? 'HARD WORK' : `WORK ${r}/${cfg.rounds}`,
      durationSec: cfg.workSec,
      intensity: cfg.workIntensity,
      round: r,
      totalRounds: cfg.endless ? undefined : cfg.rounds,
      bannerText: cfg.workIntensity >= 9 ? '🔥 GO HARD! 🔥' : 'PUSH IT!',
    });
    // Include rest after every work interval (except skip the final rest if cooldown immediately follows and not endless)
    const isLastFinite = !cfg.endless && r === cfg.rounds;
    if (cfg.restSec > 0 && (!isLastFinite || cfg.cooldownSec === 0)) {
      segments.push({
        id: `rest-${r}`,
        kind: 'rest',
        label: cfg.endless ? 'REST' : `REST ${r}/${cfg.rounds}`,
        durationSec: cfg.restSec,
        intensity: cfg.restIntensity,
        round: r,
        totalRounds: cfg.endless ? undefined : cfg.rounds,
        bannerText: 'RECOVER',
      });
    }
  }

  if (!cfg.endless && cfg.cooldownSec > 0) {
    segments.push({
      id: 'cooldown',
      kind: 'cooldown',
      label: 'COOL DOWN',
      durationSec: cfg.cooldownSec,
      intensity: 2,
      bannerText: 'COOL DOWN',
    });
  }

  return segments;
}

export const INTERVAL_PRESETS: IntervalPreset[] = [
  {
    id: 'tabata',
    name: 'Classic Tabata',
    shortName: 'Tabata 20/10',
    badge: '6 MIN',
    description: '1m warmup · 8 × (20s L9 sprint / 10s L2 rest) · 1m cooldown',
    buildSegments: () =>
      buildStandardSegments({
        warmupSec: 60,
        workSec: 20,
        restSec: 10,
        rounds: 8,
        endless: false,
        workIntensity: 9,
        restIntensity: 2,
        cooldownSec: 60,
      }),
  },
  {
    id: 'double-tabata',
    name: 'Double Tabata',
    shortName: '2× Tabata',
    badge: '14 MIN',
    description: '2m warmup · 2 Tabata sets (8 × 20s/10s) with 90s rest · 2m cooldown',
    buildSegments: () => {
      const segs: IntervalSegment[] = [
        {
          id: 'warmup',
          kind: 'warmup',
          label: 'WARM UP',
          durationSec: 120,
          intensity: 3,
          bannerText: 'WARM UP',
        },
      ];
      for (let block = 1; block <= 2; block++) {
        for (let r = 1; r <= 8; r++) {
          const roundNum = (block - 1) * 8 + r;
          segs.push({
            id: `b${block}-work-${r}`,
            kind: 'work',
            label: `SET ${block} · ${r}/8`,
            durationSec: 20,
            intensity: block === 2 && r >= 7 ? 10 : 9,
            round: roundNum,
            totalRounds: 16,
            bannerText: block === 2 && r === 8 ? '🔥 FINAL SPRINT! 🔥' : '🔥 GO HARD! 🔥',
          });
          if (r < 8) {
            segs.push({
              id: `b${block}-rest-${r}`,
              kind: 'rest',
              label: `REST ${r}/8`,
              durationSec: 10,
              intensity: 2,
              round: roundNum,
              totalRounds: 16,
              bannerText: 'RECOVER',
            });
          }
        }
        if (block === 1) {
          segs.push({
            id: 'mid-recovery',
            kind: 'recovery',
            label: 'SET BREAK',
            durationSec: 90,
            intensity: 2,
            bannerText: 'CATCH YOUR BREATH',
          });
        }
      }
      segs.push({
        id: 'cooldown',
        kind: 'cooldown',
        label: 'COOL DOWN',
        durationSec: 120,
        intensity: 2,
        bannerText: 'COOL DOWN',
      });
      return segs;
    },
  },
  {
    id: 'hiit-30-30',
    name: '30 / 30 HIIT',
    shortName: '30/30 HIIT',
    badge: '16 MIN',
    description: '2m warmup · 12 × (30s L8 hard / 30s L2 easy) · 2m cooldown',
    buildSegments: () =>
      buildStandardSegments({
        warmupSec: 120,
        workSec: 30,
        restSec: 30,
        rounds: 12,
        endless: false,
        workIntensity: 8,
        restIntensity: 2,
        cooldownSec: 120,
      }),
  },
  {
    id: 'climbs-40-20',
    name: '40 / 20 Mountain Climbs',
    shortName: '40/20 Climbs',
    badge: '14 MIN',
    description: '2m warmup · 10 × (40s L8 climb / 20s L3 coast) · 2m cooldown',
    buildSegments: () =>
      buildStandardSegments({
        warmupSec: 120,
        workSec: 40,
        restSec: 20,
        rounds: 10,
        endless: false,
        workIntensity: 8,
        restIntensity: 3,
        cooldownSec: 120,
      }),
  },
  {
    id: 'power-60-60',
    name: '1 Min On / 1 Min Off',
    shortName: '1m / 1m Repeats',
    badge: '24 MIN',
    description: '3m warmup · 10 × (60s L8 push / 60s L2 descent) · 2m cooldown',
    buildSegments: () =>
      buildStandardSegments({
        warmupSec: 180,
        workSec: 60,
        restSec: 60,
        rounds: 10,
        endless: false,
        workIntensity: 8,
        restIntensity: 2,
        cooldownSec: 120,
      }),
  },
  {
    id: 'endless-tabata',
    name: 'Endless 30 / 30 Loop',
    shortName: '∞ 30/30 Loop',
    badge: 'LOOP',
    description: '1m warmup, then endless 30s L8 work / 30s L2 rest until you stop',
    endless: true,
    buildSegments: () =>
      buildStandardSegments({
        warmupSec: 60,
        workSec: 30,
        restSec: 30,
        rounds: 1,
        endless: true,
        workIntensity: 8,
        restIntensity: 2,
        cooldownSec: 0,
      }),
  },
];

// ---- Lightweight Web Audio synthesizer for gentle 3-2-1 countdown & transition chimes ----
function playCueTone(audioCtxRef: React.MutableRefObject<AudioContext | null>, type: 'tick' | 'go' | 'rest' | 'finish') {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!audioCtxRef.current) {
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const now = ctx.currentTime;
    const playNote = (freq: number, startOffset: number, dur: number, vol: number, wave: OscillatorType = 'sine') => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = wave;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(vol, now + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + dur + 0.02);
    };

    if (type === 'tick') {
      playNote(587.33, 0, 0.09, 0.12, 'triangle'); // D5 soft pip
    } else if (type === 'go') {
      playNote(880, 0, 0.14, 0.18, 'triangle'); // A5
      playNote(1174.66, 0.09, 0.22, 0.2, 'triangle'); // D6 upbeat go chime
    } else if (type === 'rest') {
      playNote(659.25, 0, 0.14, 0.15, 'sine'); // E5
      playNote(493.88, 0.1, 0.24, 0.15, 'sine'); // B4 calming drop chime
    } else if (type === 'finish') {
      playNote(523.25, 0, 0.14, 0.16, 'triangle'); // C5
      playNote(659.25, 0.11, 0.14, 0.16, 'triangle'); // E5
      playNote(783.99, 0.22, 0.16, 0.18, 'triangle'); // G5
      playNote(1046.5, 0.34, 0.38, 0.2, 'triangle'); // C6
    }
  } catch {
    // Ignore audio autoplay / hardware restrictions
  }
}

export interface UseIntervalWorkoutOptions {
  onIntensityChange: (level: number) => void;
  onBannerMessage: (text: string) => void;
}

export interface IntervalWorkoutState {
  isActive: boolean;
  isRunning: boolean;
  isComplete: boolean;
  workoutName: string;
  presetId: string;
  isEndless: boolean;
  segments: IntervalSegment[];
  currentIndex: number;
  currentSegment: IntervalSegment | null;
  nextSegment: IntervalSegment | null;
  segmentElapsedSec: number;
  segmentRemainingSec: number;
  totalElapsedSec: number;
  totalDurationSec: number;
  totalRemainingSec: number;
  completedRounds: number;
  beepsEnabled: boolean;
  customConfig: CustomIntervalConfig;
  upcomingPattern: UpcomingIntensityPoint[];
  startPreset: (presetId: string) => void;
  startCustom: (cfg: CustomIntervalConfig) => void;
  togglePause: () => void;
  skipSegment: () => void;
  restartWorkout: () => void;
  exitIntervalMode: () => void;
  toggleBeeps: () => void;
  updateCustomConfig: (cfg: CustomIntervalConfig) => void;
}

export function useIntervalWorkout({
  onIntensityChange,
  onBannerMessage,
}: UseIntervalWorkoutOptions): IntervalWorkoutState {
  const [isActive, setIsActive] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [isComplete, setIsComplete] = useState(false);
  const [presetId, setPresetId] = useState<string>('tabata');
  const [workoutName, setWorkoutName] = useState<string>('Classic Tabata');
  const [isEndless, setIsEndless] = useState<boolean>(false);
  const [segments, setSegments] = useState<IntervalSegment[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [segmentElapsedSec, setSegmentElapsedSec] = useState<number>(0);
  const [completedRounds, setCompletedRounds] = useState<number>(0);
  const [beepsEnabled, setBeepsEnabled] = useState<boolean>(loadBeepsEnabled);
  const [customConfig, setCustomConfig] = useState<CustomIntervalConfig>(loadCustomConfig);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const onIntensityRef = useRef(onIntensityChange);
  const onBannerRef = useRef(onBannerMessage);
  const beepsRef = useRef(beepsEnabled);
  const lastCountdownPipRef = useRef<number>(-1);
  const segStartPerfRef = useRef<number>(0);
  const pausedOffsetSecRef = useRef<number>(0);

  useEffect(() => {
    onIntensityRef.current = onIntensityChange;
  }, [onIntensityChange]);

  useEffect(() => {
    onBannerRef.current = onBannerMessage;
  }, [onBannerMessage]);

  useEffect(() => {
    beepsRef.current = beepsEnabled;
  }, [beepsEnabled]);

  const currentSegment = isActive && segments[currentIndex] ? segments[currentIndex] : null;

  const getNextSegmentIndex = useCallback(
    (idx: number, segList: IntervalSegment[], endlessFlag: boolean): number | null => {
      if (idx + 1 < segList.length) return idx + 1;
      if (!endlessFlag || segList.length === 0) return null;
      // Loop back to the first work segment (skipping warmup)
      const firstWorkIdx = segList.findIndex((s) => s.kind === 'work');
      return firstWorkIdx >= 0 ? firstWorkIdx : 0;
    },
    []
  );

  const nextIndex = isActive
    ? getNextSegmentIndex(currentIndex, segments, isEndless)
    : null;
  const nextSegment = nextIndex !== null ? segments[nextIndex] ?? null : null;

  const applySegmentStart = useCallback(
    (seg: IntervalSegment, playTone: boolean) => {
      lastCountdownPipRef.current = -1;
      onIntensityRef.current(seg.intensity);
      onBannerRef.current(seg.bannerText);
      if (playTone && beepsRef.current) {
        playCueTone(audioCtxRef, seg.kind === 'work' ? 'go' : 'rest');
      }
    },
    []
  );

  const launchWorkout = useCallback(
    (id: string, name: string, segList: IntervalSegment[], endlessFlag: boolean) => {
      if (segList.length === 0) return;
      setPresetId(id);
      setWorkoutName(name);
      setSegments(segList);
      setIsEndless(endlessFlag);
      setCurrentIndex(0);
      setSegmentElapsedSec(0);
      setCompletedRounds(0);
      setIsComplete(false);
      setIsActive(true);
      setIsRunning(true);
      pausedOffsetSecRef.current = 0;
      segStartPerfRef.current = performance.now();
      applySegmentStart(segList[0], true);
    },
    [applySegmentStart]
  );

  const startPreset = useCallback(
    (id: string) => {
      const preset = INTERVAL_PRESETS.find((p) => p.id === id) ?? INTERVAL_PRESETS[0];
      launchWorkout(preset.id, preset.name, preset.buildSegments(), Boolean(preset.endless));
    },
    [launchWorkout]
  );

  const updateCustomConfig = useCallback((cfg: CustomIntervalConfig) => {
    setCustomConfig(cfg);
    saveCustomConfig(cfg);
  }, []);

  const startCustom = useCallback(
    (cfg: CustomIntervalConfig) => {
      saveCustomConfig(cfg);
      setCustomConfig(cfg);
      const name = cfg.endless
        ? `Custom ∞ ${cfg.workSec}s/${cfg.restSec}s`
        : `Custom ${cfg.rounds}× ${cfg.workSec}s/${cfg.restSec}s`;
      launchWorkout('custom', name, buildStandardSegments(cfg), cfg.endless);
    },
    [launchWorkout]
  );

  const togglePause = useCallback(() => {
    if (!isActive) return;
    if (isComplete) {
      // Restart if completed
      setCurrentIndex(0);
      setSegmentElapsedSec(0);
      setCompletedRounds(0);
      setIsComplete(false);
      setIsRunning(true);
      pausedOffsetSecRef.current = 0;
      segStartPerfRef.current = performance.now();
      if (segments[0]) {
        applySegmentStart(segments[0], true);
      }
      return;
    }

    setIsRunning((prev) => {
      if (prev) {
        // Pausing
        pausedOffsetSecRef.current =
          (performance.now() - segStartPerfRef.current) / 1000;
        return false;
      } else {
        // Resuming
        segStartPerfRef.current =
          performance.now() - pausedOffsetSecRef.current * 1000;
        return true;
      }
    });
  }, [isActive, isComplete, segments, applySegmentStart]);

  const advanceToNext = useCallback(
    (fromIdx: number) => {
      const finishingSeg = segments[fromIdx];
      if (finishingSeg?.kind === 'work') {
        setCompletedRounds((r) => r + 1);
      }

      const nextIdx = getNextSegmentIndex(fromIdx, segments, isEndless);
      if (nextIdx === null) {
        setIsRunning(false);
        setIsComplete(true);
        setSegmentElapsedSec(finishingSeg?.durationSec ?? 0);
        onIntensityRef.current(1);
        onBannerRef.current('🏆 WORKOUT COMPLETE!');
        if (beepsRef.current) {
          playCueTone(audioCtxRef, 'finish');
        }
        return;
      }

      setCurrentIndex(nextIdx);
      setSegmentElapsedSec(0);
      pausedOffsetSecRef.current = 0;
      segStartPerfRef.current = performance.now();
      applySegmentStart(segments[nextIdx], true);
    },
    [segments, isEndless, getNextSegmentIndex, applySegmentStart]
  );

  const skipSegment = useCallback(() => {
    if (!isActive || isComplete) return;
    advanceToNext(currentIndex);
  }, [isActive, isComplete, currentIndex, advanceToNext]);

  const restartWorkout = useCallback(() => {
    if (!isActive || segments.length === 0) return;
    setCurrentIndex(0);
    setSegmentElapsedSec(0);
    setCompletedRounds(0);
    setIsComplete(false);
    setIsRunning(true);
    pausedOffsetSecRef.current = 0;
    segStartPerfRef.current = performance.now();
    applySegmentStart(segments[0], true);
  }, [isActive, segments, applySegmentStart]);

  const exitIntervalMode = useCallback(() => {
    setIsActive(false);
    setIsRunning(false);
    setIsComplete(false);
    setSegmentElapsedSec(0);
  }, []);

  const toggleBeeps = useCallback(() => {
    setBeepsEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(BEEPS_STORAGE_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // Main high-precision interval ticker (updates at 10Hz for smooth countdown & progress bar)
  useEffect(() => {
    if (!isActive || !isRunning || isComplete || !currentSegment) return undefined;

    const timer = window.setInterval(() => {
      const elapsed = (performance.now() - segStartPerfRef.current) / 1000;
      const remaining = currentSegment.durationSec - elapsed;

      // Trigger subtle 3-2-1 countdown pips right before a phase transition
      if (beepsRef.current && remaining > 0 && remaining <= 3.05) {
        const pipSec = Math.ceil(remaining);
        if (pipSec >= 1 && pipSec <= 3 && pipSec !== lastCountdownPipRef.current) {
          lastCountdownPipRef.current = pipSec;
          playCueTone(audioCtxRef, 'tick');
        }
      }

      if (elapsed >= currentSegment.durationSec) {
        advanceToNext(currentIndex);
      } else {
        setSegmentElapsedSec(elapsed);
      }
    }, 100);

    return () => window.clearInterval(timer);
  }, [isActive, isRunning, isComplete, currentSegment, currentIndex, advanceToNext]);

  // Derived durations
  const totalDurationSec = useMemo(
    () => segments.reduce((sum, s) => sum + s.durationSec, 0),
    [segments]
  );

  const priorElapsedSec = useMemo(() => {
    let sum = 0;
    for (let i = 0; i < currentIndex && i < segments.length; i++) {
      sum += segments[i].durationSec;
    }
    return sum;
  }, [segments, currentIndex]);

  const totalElapsedSec = isComplete
    ? totalDurationSec
    : priorElapsedSec + segmentElapsedSec;
  const totalRemainingSec = Math.max(0, totalDurationSec - totalElapsedSec);
  const segmentRemainingSec = currentSegment
    ? Math.max(0, currentSegment.durationSec - segmentElapsedSec)
    : 0;

  // Compute upcoming ~25 seconds of intensity transitions for look-ahead themes (e.g. Trail 2D!)
  // Quantized to 0.5s ticks so we don't churn memoization unnecessarily
  const remainingHalfSecBucket = Math.round(segmentRemainingSec * 2) / 2;
  const upcomingPattern = useMemo<UpcomingIntensityPoint[]>(() => {
    if (!isActive || !isRunning || isComplete || !currentSegment) return [];

    const points: UpcomingIntensityPoint[] = [
      { offsetMs: 0, level: currentSegment.intensity },
    ];

    let cursorMs = Math.max(0, remainingHalfSecBucket * 1000);
    let idx = getNextSegmentIndex(currentIndex, segments, isEndless);
    let guard = 0;

    while (idx !== null && cursorMs <= 25000 && guard < 12) {
      const seg = segments[idx];
      if (!seg) break;
      points.push({ offsetMs: Math.round(cursorMs), level: seg.intensity });
      cursorMs += seg.durationSec * 1000;
      idx = getNextSegmentIndex(idx, segments, isEndless);
      guard++;
    }

    return points;
  }, [
    isActive,
    isRunning,
    isComplete,
    currentSegment,
    currentIndex,
    segments,
    isEndless,
    remainingHalfSecBucket,
    getNextSegmentIndex,
  ]);

  return {
    isActive,
    isRunning,
    isComplete,
    workoutName,
    presetId,
    isEndless,
    segments,
    currentIndex,
    currentSegment,
    nextSegment,
    segmentElapsedSec,
    segmentRemainingSec,
    totalElapsedSec,
    totalDurationSec,
    totalRemainingSec,
    completedRounds,
    beepsEnabled,
    customConfig,
    upcomingPattern,
    startPreset,
    startCustom,
    togglePause,
    skipSegment,
    restartWorkout,
    exitIntervalMode,
    toggleBeeps,
    updateCustomConfig,
  };
}
