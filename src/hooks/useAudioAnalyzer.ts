import { useState, useEffect, useRef, useCallback } from 'react';

const FFT_SIZE = 2048;
const NOISE_FLOOR_DB = -78;
const SILENCE_RMS_THRESHOLD = 0.002;
const REF_PEAK_INITIAL = 0.24;
const REF_PEAK_FLOOR = 0.18;
const DROP_WINDOW_MS = 1600;
const HISTORY_SAMPLE_MS = 250;
const HISTORY_MAX_POINTS = 48;

export const SPECTRUM_BAND_COUNT = 24;
export const DROP_WORK_ENTER_THRESHOLD = 0.58;
export const DROP_WORK_EXIT_THRESHOLD = 0.44;

export type SegmentMode = 'WARMUP' | 'BUILD' | 'WORK';
export type AudioMode = 'disconnected' | 'tab' | 'mic' | 'demo';

export interface SignalHistoryPoint {
  bass: number;      // 0..1 sustained bassWeight
  loudness: number;  // 0..1 perceptual RMS loudness
  punch: number;     // 0..1 beat/transient punch
  dropScore: number; // 0..1 composite work score
  intensity: number; // 1..10
}

export interface AudioFrame {
  subBass: number;         // 0..1 (20 - 75 Hz)
  kickBass: number;        // 0..1 (75 - 160 Hz)
  bassWeight: number;      // 0..1 sustained low-end foundation (20 - 140 Hz)
  mids: number;            // 0..1 (206 - 2209 Hz)
  highs: number;           // 0..1 (2209 - 14000 Hz)
  loudness: number;        // 0..1 time-domain RMS loudness
  transientPunch: number;  // 0..1 spectral flux beat/transient punch
  highTension: number;     // 0..1 high-frequency build-up/riser brightness
  dropScore: number;       // 0..1 rolling 1.6s composite work score
  musicIntensity: number;  // 1..10
  segmentMode: SegmentMode;
  peakBassHz: number;
  isDropHit: boolean;
  spectrumBars: number[];  // 24 log-spaced bands (25 Hz - 14 kHz)
  spectrumPeaks: number[]; // 24 falling peak-hold values
  signalHistory: SignalHistoryPoint[];
}

export interface AudioMetrics {
  subBassPct: number;
  kickBassPct: number;
  bassWeightPct: number;
  midsPct: number;
  highsPct: number;
  loudnessPct: number;
  punchPct: number;
  highTensionPct: number;
  dropScorePct: number;
  musicIntensity: number;
  segmentMode: SegmentMode;
  peakBassHz: number;
  isDropHit: boolean;
  spectrumBars: number[];
  spectrumPeaks: number[];
  signalHistory: SignalHistoryPoint[];
}

interface SpectrumBandSpec {
  fLow: number;
  fHigh: number;
  centerHz: number;
  tilt: number;
}

const SPECTRUM_BANDS: SpectrumBandSpec[] = (() => {
  const minFreq = 25;
  const maxFreq = 14000;
  const ratio = Math.pow(maxFreq / minFreq, 1 / SPECTRUM_BAND_COUNT);
  const specs: SpectrumBandSpec[] = [];

  for (let b = 0; b < SPECTRUM_BAND_COUNT; b++) {
    const fLow = minFreq * Math.pow(ratio, b);
    const fHigh = minFreq * Math.pow(ratio, b + 1);
    const centerHz = Math.sqrt(fLow * fHigh);
    // +3 dB/octave-style physical pink-noise tilt above 65 Hz in linear amplitude domain
    const tilt = Math.pow(Math.max(centerHz, 65) / 65, 0.42);
    specs.push({ fLow, fHigh, centerHz, tilt });
  }

  return specs;
})();

function dbToLinear(db: number): number {
  return Number.isFinite(db) && db > NOISE_FLOOR_DB ? Math.pow(10, db / 20) : 0;
}

function clamp01(val: number): number {
  return Math.max(0, Math.min(1, val));
}

function rmsSlice(values: number[], start: number, end: number): number {
  let sumSq = 0;
  let count = 0;
  for (let i = start; i <= end && i < values.length; i++) {
    sumSq += values[i] * values[i];
    count++;
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

/**
 * Computes pink-noise-tilted linear RMS amplitude for [minHz, maxHz] from dBFS FFT data.
 * Uses linear bin interpolation when a low-frequency band is narrower than one FFT bin.
 */
export function computeBandLinearRms(
  freqDb: Float32Array,
  minHz: number,
  maxHz: number,
  sampleRate = 48000,
  fftSize = FFT_SIZE
): { tiltedRms: number; peakHz: number } {
  if (!freqDb || freqDb.length === 0) {
    return { tiltedRms: 0, peakHz: Math.round(minHz) };
  }

  const binHz = sampleRate / fftSize;
  const lowBinFloat = minHz / binHz;
  const highBinFloat = maxHz / binHz;
  const startBin = Math.max(1, Math.floor(lowBinFloat));
  const endBin = Math.min(freqDb.length - 1, Math.ceil(highBinFloat));

  // Track raw dominant bin frequency for bass readout
  let maxRawAmp = 0;
  let maxBin = startBin;
  for (let i = startBin; i <= endBin; i++) {
    const rawAmp = dbToLinear(freqDb[i]);
    if (rawAmp > maxRawAmp) {
      maxRawAmp = rawAmp;
      maxBin = i;
    }
  }
  const peakHz = Math.round(maxBin * binHz);

  // Interpolate when band falls inside a single bin spacing (common below ~80 Hz)
  if (Math.floor(lowBinFloat) === Math.floor(highBinFloat) || endBin <= startBin) {
    const centerHz = (minHz + maxHz) * 0.5;
    const centerBin = centerHz / binHz;
    const i0 = Math.max(1, Math.min(freqDb.length - 1, Math.floor(centerBin)));
    const i1 = Math.min(freqDb.length - 1, i0 + 1);
    const frac = Math.max(0, centerBin - Math.floor(centerBin));
    const amp = dbToLinear(freqDb[i0]) * (1 - frac) + dbToLinear(freqDb[i1]) * frac;
    const tilt = Math.pow(Math.max(centerHz, 65) / 65, 0.42);
    return { tiltedRms: amp * tilt, peakHz };
  }

  let sumSq = 0;
  let count = 0;
  for (let i = startBin; i <= endBin; i++) {
    const freq = i * binHz;
    if (freq < minHz * 0.85 || freq > maxHz * 1.15) continue;
    const amp = dbToLinear(freqDb[i]);
    const tilt = Math.pow(Math.max(freq, 65) / 65, 0.42);
    const weighted = amp * tilt;
    sumSq += weighted * weighted;
    count++;
  }

  return {
    tiltedRms: count > 0 ? Math.sqrt(sumSq / count) : 0,
    peakHz,
  };
}

function createInitialMetrics(): AudioMetrics {
  return {
    subBassPct: 0,
    kickBassPct: 0,
    bassWeightPct: 0,
    midsPct: 0,
    highsPct: 0,
    loudnessPct: 0,
    punchPct: 0,
    highTensionPct: 0,
    dropScorePct: 0,
    musicIntensity: 2,
    segmentMode: 'WARMUP',
    peakBassHz: 0,
    isDropHit: false,
    spectrumBars: new Array(SPECTRUM_BAND_COUNT).fill(0),
    spectrumPeaks: new Array(SPECTRUM_BAND_COUNT).fill(0),
    signalHistory: [],
  };
}

export function useAudioAnalyzer() {
  const [audioStatus, setAudioStatus] = useState<AudioMode>('disconnected');
  const [audioError, setAudioError] = useState<string | null>(null);
  const [audioInputLabel, setAudioInputLabel] = useState<string | null>(null);
  const [audioMetrics, setAudioMetrics] = useState<AudioMetrics>(createInitialMetrics);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const freqDbArrayRef = useRef<Float32Array<ArrayBuffer>>(new Float32Array(FFT_SIZE / 2));
  const timeArrayRef = useRef<Float32Array<ArrayBuffer>>(new Float32Array(FFT_SIZE));

  const spectrumBarsRef = useRef<number[]>(new Array(SPECTRUM_BAND_COUNT).fill(0));
  const spectrumPeaksRef = useRef<number[]>(new Array(SPECTRUM_BAND_COUNT).fill(0));
  const prevSpectrumBarsRef = useRef<number[]>(new Array(SPECTRUM_BAND_COUNT).fill(0));

  const refPeakRmsRef = useRef<number>(REF_PEAK_INITIAL);
  const smoothedBassWeightRef = useRef<number>(0);
  const transientPunchRef = useRef<number>(0);
  const dropWindowRef = useRef<{ t: number; score: number }[]>([]);
  const signalHistoryRef = useRef<SignalHistoryPoint[]>([]);
  const segmentModeRef = useRef<SegmentMode>('WARMUP');

  const rollingBassAvgRef = useRef<number>(0.16);
  const lastFrameTimeRef = useRef<number>(Date.now());
  const lastFluxTimeRef = useRef<number>(0);
  const lastHistoryPushRef = useRef<number>(0);
  const lastDropTimeRef = useRef<number>(0);
  const demoStartTimeRef = useRef<number>(Date.now());
  const audioStatusRef = useRef<AudioMode>('disconnected');

  const resetSegmenterState = useCallback(() => {
    refPeakRmsRef.current = REF_PEAK_INITIAL;
    smoothedBassWeightRef.current = 0;
    transientPunchRef.current = 0;
    dropWindowRef.current = [];
    signalHistoryRef.current = [];
    segmentModeRef.current = 'WARMUP';
    rollingBassAvgRef.current = 0.16;
    prevSpectrumBarsRef.current.fill(0);
    lastFluxTimeRef.current = 0;
    lastHistoryPushRef.current = 0;
  }, []);

  const resetSongSegmenter = useCallback(() => {
    resetSegmenterState();
  }, [resetSegmenterState]);

  const cleanupAudio = useCallback(() => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      audioCtxRef.current.close().catch(() => {});
    }
    audioCtxRef.current = null;
    analyserRef.current = null;
    spectrumBarsRef.current.fill(0);
    spectrumPeaksRef.current.fill(0);
    resetSegmenterState();
    audioStatusRef.current = 'disconnected';
    setAudioStatus('disconnected');
    setAudioInputLabel(null);
    setAudioError(null);
    setAudioMetrics(createInitialMetrics());
  }, [resetSegmenterState]);

  const attachStream = useCallback(
    async (stream: MediaStream, modeLabel: AudioMode) => {
      const audioTracks = stream.getAudioTracks();
      if (!audioTracks || audioTracks.length === 0) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error('No audio track found. Check "Also share tab audio" when selecting a tab.');
      }

      stream.getVideoTracks().forEach((track) => track.stop());

      cleanupAudio();

      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx: AudioContext = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const analyser = ctx.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      analyser.smoothingTimeConstant = 0.62;

      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);

      audioTracks[0].addEventListener('ended', () => {
        cleanupAudio();
      });

      mediaStreamRef.current = stream;
      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
      freqDbArrayRef.current = new Float32Array(analyser.frequencyBinCount);
      timeArrayRef.current = new Float32Array(analyser.fftSize);
      lastFrameTimeRef.current = Date.now();
      resetSegmenterState();

      audioStatusRef.current = modeLabel;
      setAudioInputLabel(audioTracks[0].label || null);
      setAudioStatus(modeLabel);
      setAudioError(null);
    },
    [cleanupAudio, resetSegmenterState]
  );

  const connectTabAudio = useCallback(async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setAudioError('Tab audio capture requires desktop Chrome or Edge.');
      return;
    }
    try {
      setAudioError(null);
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          suppressLocalAudioPlayback: false,
        } as MediaTrackConstraints,
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
        systemAudio: 'include',
      } as DisplayMediaStreamOptions);
      await attachStream(stream, 'tab');
    } catch (err: unknown) {
      const e = err as { name?: string; message?: string };
      if (e?.name !== 'NotAllowedError') {
        setAudioError(e?.message || 'Tab audio capture failed');
      }
    }
  }, [attachStream]);

  const connectSystemAudio = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setAudioError('Audio input capture is not supported in this browser.');
      return;
    }

    const loopbackPattern = /loopback|monitor|stereo mix|vb-cable|cable output/i;
    const baseAudioConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };

    try {
      setAudioError(null);

      // Prefer a virtual system loopback / monitor source when available (e.g. PipeWire loopback on Ubuntu)
      let preferredDeviceId: string | undefined;
      if (navigator.mediaDevices.enumerateDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const loopback = devices.find(
          (d) => d.kind === 'audioinput' && loopbackPattern.test(d.label)
        );
        if (loopback) {
          preferredDeviceId = loopback.deviceId;
        }
      }

      let stream = await navigator.mediaDevices.getUserMedia({
        audio: preferredDeviceId
          ? { ...baseAudioConstraints, deviceId: { exact: preferredDeviceId } }
          : baseAudioConstraints,
        video: false,
      });

      // If permissions were just granted for the first time, re-check for a loopback monitor device
      const currentLabel = stream.getAudioTracks()[0]?.label || '';
      if (!preferredDeviceId && !loopbackPattern.test(currentLabel) && navigator.mediaDevices.enumerateDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const loopback = devices.find(
          (d) => d.kind === 'audioinput' && loopbackPattern.test(d.label)
        );
        if (loopback) {
          stream.getTracks().forEach((t) => t.stop());
          stream = await navigator.mediaDevices.getUserMedia({
            audio: { ...baseAudioConstraints, deviceId: { exact: loopback.deviceId } },
            video: false,
          });
        }
      }

      await attachStream(stream, 'mic');
    } catch (err: unknown) {
      const e = err as { name?: string; message?: string };
      if (e?.name !== 'NotAllowedError') {
        setAudioError(e?.message || 'System audio capture failed');
      }
    }
  }, [attachStream]);

  const toggleDemoAudio = useCallback(() => {
    if (audioStatusRef.current === 'demo') {
      cleanupAudio();
      setAudioMetrics(createInitialMetrics());
    } else {
      cleanupAudio();
      demoStartTimeRef.current = Date.now();
      lastFrameTimeRef.current = Date.now();
      audioStatusRef.current = 'demo';
      setAudioStatus('demo');
      setAudioError(null);
    }
  }, [cleanupAudio]);

  const classifySegment = useCallback(
    (
      dropScore: number,
      loudness: number,
      transientPunch: number,
      highTension: number
    ): { segmentMode: SegmentMode; musicIntensity: number } => {
      let mode = segmentModeRef.current;

      if (mode === 'WORK') {
        if (dropScore < DROP_WORK_EXIT_THRESHOLD) {
          mode =
            (transientPunch >= 0.36 && loudness >= 0.28) ||
            (highTension >= 0.42 && loudness >= 0.28)
              ? 'BUILD'
              : 'WARMUP';
        }
      } else if (dropScore >= DROP_WORK_ENTER_THRESHOLD) {
        mode = 'WORK';
      } else if (
        (transientPunch >= 0.36 && loudness >= 0.28) ||
        (highTension >= 0.42 && loudness >= 0.28) ||
        dropScore >= 0.38
      ) {
        mode = 'BUILD';
      } else {
        mode = 'WARMUP';
      }

      segmentModeRef.current = mode;

      let musicIntensity = 2;
      if (mode === 'WORK') {
        musicIntensity = Math.max(
          8,
          Math.min(10, Math.round(7.6 + ((dropScore - 0.52) / 0.48) * 2.6))
        );
      } else if (mode === 'BUILD') {
        musicIntensity = Math.max(
          4,
          Math.min(6, Math.round(4 + (dropScore * 0.6 + highTension * 0.4) * 2.5))
        );
      } else {
        musicIntensity = Math.max(1, Math.min(3, Math.round(1.3 + loudness * 2.5)));
      }

      return { segmentMode: mode, musicIntensity };
    },
    []
  );

  const pushHistorySample = useCallback(
    (
      now: number,
      bassWeight: number,
      loudness: number,
      transientPunch: number,
      dropScore: number,
      musicIntensity: number
    ) => {
      if (now - lastHistoryPushRef.current < HISTORY_SAMPLE_MS) return;
      lastHistoryPushRef.current = now;

      const history = signalHistoryRef.current;
      history.push({
        bass: bassWeight,
        loudness,
        punch: transientPunch,
        dropScore,
        intensity: musicIntensity,
      });
      if (history.length > HISTORY_MAX_POINTS) {
        history.shift();
      }
    },
    []
  );

  const sampleAudioFrame = useCallback((): AudioFrame => {
    const mode = audioStatusRef.current;
    const now = Date.now();
    const dt = Math.min(0.25, Math.max(0.001, (now - lastFrameTimeRef.current) / 1000));
    lastFrameTimeRef.current = now;

    // Procedural 40s song cycle:
    // 0-10s Soft Lead-In -> 10-16s Snare/Riser Build-Up -> 16-30s Heavy Drop -> 30-40s Breakdown
    if (mode === 'demo') {
      const elapsed = (now - demoStartTimeRef.current) / 1000;
      const cyclePos = elapsed % 40;
      const beatPhase = (elapsed * (140 / 60)) % 4;
      const kickEnv = Math.max(0, 1 - (beatPhase % 2) * 4.5);
      const wobbleEnv = (Math.sin(elapsed * Math.PI * (beatPhase >= 2 ? 6 : 3)) + 1) / 2;

      let subBass = 0.03;
      let kickBass = 0.04;
      let bassWeight = 0.04;
      let mids = 0.24;
      let highs = 0.1;
      let loudness = 0.16;
      let transientPunch = 0.08;
      let highTension = 0.1;
      let peakBassHz = 210;
      let isDropHit = false;

      const bars = spectrumBarsRef.current;
      const peaks = spectrumPeaksRef.current;

      if (cyclePos < 10) {
        // 0-10s: Soft Lead-In (mid pad + gentle air, almost zero sub-bass)
        const swell = 0.5 + 0.5 * Math.sin(elapsed * 0.9);
        subBass = 0.02 + swell * 0.02;
        kickBass = 0.03 + swell * 0.03;
        bassWeight = 0.04;
        mids = 0.18 + swell * 0.12;
        highs = 0.07 + swell * 0.05;
        loudness = 0.14 + swell * 0.05;
        transientPunch = 0.07 + swell * 0.03;
        highTension = 0.09;
        peakBassHz = 240;

        for (let b = 0; b < SPECTRUM_BAND_COUNT; b++) {
          if (b < 4) bars[b] = 0.02 + swell * 0.02;
          else if (b < 8) bars[b] = 0.04 + swell * 0.03;
          else if (b < 17) {
            const bell = Math.exp(-Math.pow((b - 12) / 3.2, 2));
            bars[b] = clamp01((0.12 + swell * 0.14) * bell + 0.04);
          } else {
            bars[b] = 0.05 + swell * 0.04 * (1 - (b - 17) / 8);
          }
        }
      } else if (cyclePos < 16) {
        // 10-16s: Build-Up / Snare Roll & Riser (bass filtered out, punch & highs surge)
        const buildProg = (cyclePos - 10) / 6;
        const rollHz = buildProg > 0.6 ? 16 : buildProg > 0.3 ? 8 : 4;
        const snareHit = Math.pow(0.5 + 0.5 * Math.sin(elapsed * Math.PI * rollHz), 3);

        subBass = 0.05 + buildProg * 0.06;
        kickBass = 0.14 + snareHit * 0.25;
        bassWeight = 0.1 + buildProg * 0.1;
        mids = 0.34 + buildProg * 0.32;
        highs = 0.38 + buildProg * 0.48;
        loudness = 0.28 + buildProg * 0.24;
        transientPunch = 0.42 + buildProg * 0.44;
        highTension = 0.46 + buildProg * 0.44;
        peakBassHz = 145;

        for (let b = 0; b < SPECTRUM_BAND_COUNT; b++) {
          if (b < 4) bars[b] = 0.04 + buildProg * 0.05;
          else if (b < 8) bars[b] = 0.1 + snareHit * 0.16 * buildProg;
          else if (b < 17) bars[b] = clamp01(0.24 + buildProg * 0.38 + snareHit * 0.15);
          else {
            const riserSweep = Math.exp(-Math.pow((b - (17 + buildProg * 5.5)) / 2.2, 2));
            bars[b] = clamp01(0.28 + buildProg * 0.36 + riserSweep * 0.32);
          }
        }
      } else if (cyclePos < 30) {
        // 16-30s: Heavy Dubstep Drop (deep sub-bass + kick punch + full RMS loudness)
        subBass = clamp01(0.66 + wobbleEnv * 0.3);
        kickBass = clamp01(kickEnv * 0.78 + 0.22);
        bassWeight = clamp01(0.76 + wobbleEnv * 0.16);
        mids = clamp01(0.54 + wobbleEnv * 0.32);
        highs = clamp01(0.44 + kickEnv * 0.36);
        loudness = clamp01(0.78 + kickEnv * 0.14);
        transientPunch = clamp01(0.74 + kickEnv * 0.2);
        highTension = clamp01(0.28 + kickEnv * 0.18);
        peakBassHz = Math.round(42 + wobbleEnv * 44);

        isDropHit = kickEnv > 0.78 && now - lastDropTimeRef.current > 280;
        if (isDropHit) {
          lastDropTimeRef.current = now;
        }

        for (let b = 0; b < SPECTRUM_BAND_COUNT; b++) {
          const jitter = Math.sin(elapsed * 11 + b * 0.9) * 0.08;
          if (b < 4) bars[b] = clamp01(subBass * (0.9 + jitter));
          else if (b < 8) bars[b] = clamp01(kickBass * (0.85 + jitter));
          else if (b < 17) bars[b] = clamp01(mids * (0.82 + wobbleEnv * 0.18 + jitter));
          else bars[b] = clamp01(highs * (0.82 - (b - 17) * 0.04 + jitter));
        }
      } else {
        // 30-40s: Breakdown / Recovery (airy synth tail, no bass)
        const fadeOut = Math.max(0, 1 - (cyclePos - 30) / 10);
        subBass = 0.02 + fadeOut * 0.03;
        kickBass = 0.04 + fadeOut * 0.04;
        bassWeight = 0.04 + fadeOut * 0.04;
        mids = 0.18 + fadeOut * 0.12;
        highs = 0.14 + fadeOut * 0.1;
        loudness = 0.14 + fadeOut * 0.08;
        transientPunch = 0.08 + fadeOut * 0.06;
        highTension = 0.12 + fadeOut * 0.08;
        peakBassHz = 280;

        for (let b = 0; b < SPECTRUM_BAND_COUNT; b++) {
          if (b < 8) bars[b] = 0.02 + fadeOut * 0.03;
          else if (b < 17) bars[b] = 0.14 + fadeOut * 0.12;
          else bars[b] = 0.1 + fadeOut * 0.12;
        }
      }

      for (let b = 0; b < SPECTRUM_BAND_COUNT; b++) {
        peaks[b] = bars[b] >= peaks[b] ? bars[b] : Math.max(bars[b], peaks[b] - dt * 0.42);
      }

      const rawDrop = clamp01(bassWeight * 0.48 + loudness * 0.28 + transientPunch * 0.24);
      const dropWin = dropWindowRef.current;
      dropWin.push({ t: now, score: rawDrop });
      while (dropWin.length > 0 && now - dropWin[0].t > DROP_WINDOW_MS) {
        dropWin.shift();
      }
      const dropScore =
        dropWin.reduce((acc, item) => acc + item.score, 0) / Math.max(1, dropWin.length);

      const { segmentMode, musicIntensity } = classifySegment(
        dropScore,
        loudness,
        transientPunch,
        highTension
      );
      pushHistorySample(now, bassWeight, loudness, transientPunch, dropScore, musicIntensity);

      return {
        subBass,
        kickBass,
        bassWeight,
        mids,
        highs,
        loudness,
        transientPunch,
        highTension,
        dropScore,
        musicIntensity,
        segmentMode,
        peakBassHz,
        isDropHit,
        spectrumBars: bars,
        spectrumPeaks: peaks,
        signalHistory: signalHistoryRef.current,
      };
    }

    if (!analyserRef.current || !audioCtxRef.current) {
      spectrumBarsRef.current.fill(0);
      spectrumPeaksRef.current.fill(0);
      return {
        subBass: 0,
        kickBass: 0,
        bassWeight: 0,
        mids: 0,
        highs: 0,
        loudness: 0,
        transientPunch: 0,
        highTension: 0,
        dropScore: 0,
        musicIntensity: 2,
        segmentMode: 'WARMUP',
        peakBassHz: 0,
        isDropHit: false,
        spectrumBars: spectrumBarsRef.current,
        spectrumPeaks: spectrumPeaksRef.current,
        signalHistory: signalHistoryRef.current,
      };
    }

    const analyser = analyserRef.current;
    const freqDb = freqDbArrayRef.current;
    const timeData = timeArrayRef.current;
    analyser.getFloatFrequencyData(freqDb);
    analyser.getFloatTimeDomainData(timeData);

    const sampleRate = audioCtxRef.current.sampleRate || 48000;

    // 1. Time-domain RMS loudness
    let timeSumSq = 0;
    for (let i = 0; i < timeData.length; i++) {
      timeSumSq += timeData[i] * timeData[i];
    }
    const rmsTime = Math.sqrt(timeSumSq / timeData.length);

    const bars = spectrumBarsRef.current;
    const peaks = spectrumPeaksRef.current;

    // Silence / Paused guard
    if (rmsTime < SILENCE_RMS_THRESHOLD) {
      bars.fill(0);
      for (let b = 0; b < SPECTRUM_BAND_COUNT; b++) {
        peaks[b] = Math.max(0, peaks[b] - dt * 0.45);
      }
      smoothedBassWeightRef.current *= Math.exp(-dt / 0.35);
      transientPunchRef.current *= Math.exp(-dt / 0.6);
      dropWindowRef.current = [];
      segmentModeRef.current = 'WARMUP';

      return {
        subBass: 0,
        kickBass: 0,
        bassWeight: 0,
        mids: 0,
        highs: 0,
        loudness: 0,
        transientPunch: 0,
        highTension: 0,
        dropScore: 0,
        musicIntensity: 2,
        segmentMode: 'WARMUP',
        peakBassHz: 0,
        isDropHit: false,
        spectrumBars: bars,
        spectrumPeaks: peaks,
        signalHistory: signalHistoryRef.current,
      };
    }

    // 2. Adaptive song-relative reference calibration with 0.18 floor
    const currentRef = refPeakRmsRef.current;
    if (rmsTime > currentRef) {
      const riseAlpha = 1 - Math.exp(-dt / 0.6);
      refPeakRmsRef.current = currentRef + (rmsTime - currentRef) * riseAlpha;
    } else if (rmsTime > 0.025) {
      const fallAlpha = 1 - Math.exp(-dt / 18);
      refPeakRmsRef.current = Math.max(
        REF_PEAK_FLOOR,
        currentRef + (rmsTime - currentRef) * fallAlpha
      );
    }

    const activeRef = refPeakRmsRef.current;
    const bandRef = activeRef * 0.26;
    const loudness = Math.pow(clamp01(rmsTime / activeRef), 0.9);

    // 3. 24-Band Logarithmic Spectrum (25 Hz - 14 kHz) in linear tilted amplitude domain
    for (let b = 0; b < SPECTRUM_BAND_COUNT; b++) {
      const spec = SPECTRUM_BANDS[b];
      const { tiltedRms } = computeBandLinearRms(freqDb, spec.fLow, spec.fHigh, sampleRate, FFT_SIZE);
      const norm = clamp01(tiltedRms / bandRef);
      const barVal = Math.pow(norm, 0.85);
      bars[b] = barVal;
      peaks[b] = barVal >= peaks[b] ? barVal : Math.max(barVal, peaks[b] - dt * 0.42);
    }

    // 4. Low-end foundation and spectral region summaries
    const subBand = computeBandLinearRms(freqDb, 20, 75, sampleRate, FFT_SIZE);
    const kickBand = computeBandLinearRms(freqDb, 75, 160, sampleRate, FFT_SIZE);
    const bassFoundation = computeBandLinearRms(freqDb, 20, 140, sampleRate, FFT_SIZE);

    const subBass = Math.pow(clamp01(subBand.tiltedRms / bandRef), 0.85);
    const kickBass = Math.pow(clamp01(kickBand.tiltedRms / bandRef), 0.85);
    const instantBassWeight = Math.pow(clamp01(bassFoundation.tiltedRms / bandRef), 0.85);

    const bassAlpha = 1 - Math.exp(-dt / 0.35);
    smoothedBassWeightRef.current +=
      (instantBassWeight - smoothedBassWeightRef.current) * bassAlpha;
    const bassWeight = clamp01(smoothedBassWeightRef.current);

    const mids = rmsSlice(bars, 8, 16);
    const highs = rmsSlice(bars, 17, 23);

    // 5. Beat / Transient Punch via half-wave rectified spectral flux on ~50ms cadence
    if (now - lastFluxTimeRef.current >= 48) {
      const fluxDt = Math.min(0.25, Math.max(0.04, (now - lastFluxTimeRef.current) / 1000));
      lastFluxTimeRef.current = now;

      const prevBars = prevSpectrumBarsRef.current;
      let posFluxSum = 0;
      const fluxBandCount = 19; // 25 Hz to ~4.8 kHz (bass, kick, snare, wobble, lead transients)
      for (let b = 0; b < fluxBandCount; b++) {
        const diff = bars[b] - prevBars[b];
        if (diff > 0) {
          posFluxSum += diff;
        }
        prevBars[b] = bars[b];
      }
      for (let b = fluxBandCount; b < SPECTRUM_BAND_COUNT; b++) {
        prevBars[b] = bars[b];
      }

      const scaledFlux = clamp01((posFluxSum / fluxBandCount) * 6.5);
      const prevPunch = transientPunchRef.current;
      if (scaledFlux >= prevPunch) {
        const attackAlpha = 1 - Math.exp(-fluxDt / 0.09);
        transientPunchRef.current = prevPunch + (scaledFlux - prevPunch) * attackAlpha;
      } else {
        const decayAlpha = 1 - Math.exp(-fluxDt / 1.2);
        transientPunchRef.current = prevPunch + (scaledFlux - prevPunch) * decayAlpha;
      }
    }
    const transientPunch = clamp01(transientPunchRef.current);

    // 6. Build-Up / Riser Brightness
    const highTension = clamp01(highs * 0.6 + Math.max(0, highs - bassWeight * 0.55) * 0.7);

    // 7. Rolling ~1.6s Composite Drop / Work Score with hysteresis
    const rawDropFrame = clamp01(bassWeight * 0.48 + loudness * 0.28 + transientPunch * 0.24);
    const dropWin = dropWindowRef.current;
    dropWin.push({ t: now, score: rawDropFrame });
    while (dropWin.length > 0 && now - dropWin[0].t > DROP_WINDOW_MS) {
      dropWin.shift();
    }
    const dropScore =
      dropWin.reduce((acc, item) => acc + item.score, 0) / Math.max(1, dropWin.length);

    const { segmentMode, musicIntensity } = classifySegment(
      dropScore,
      loudness,
      transientPunch,
      highTension
    );
    pushHistorySample(now, bassWeight, loudness, transientPunch, dropScore, musicIntensity);

    // 8. Instantaneous kick/drop transient flash
    const combinedInstantBass = clamp01(subBass * 0.55 + kickBass * 0.45);
    const prevBassAvg = rollingBassAvgRef.current;
    const bassAvgAlpha = 1 - Math.exp(-dt / 0.8);
    rollingBassAvgRef.current = prevBassAvg + (combinedInstantBass - prevBassAvg) * bassAvgAlpha;

    const isDropHit =
      combinedInstantBass > 0.45 &&
      combinedInstantBass > prevBassAvg * 1.32 &&
      now - lastDropTimeRef.current > 240;

    if (isDropHit) {
      lastDropTimeRef.current = now;
    }

    return {
      subBass,
      kickBass,
      bassWeight,
      mids,
      highs,
      loudness,
      transientPunch,
      highTension,
      dropScore,
      musicIntensity,
      segmentMode,
      peakBassHz: bassFoundation.peakHz,
      isDropHit,
      spectrumBars: bars,
      spectrumPeaks: peaks,
      signalHistory: signalHistoryRef.current,
    };
  }, [classifySegment, pushHistorySample]);

  useEffect(() => {
    if (audioStatus === 'disconnected') return undefined;

    const timer = setInterval(() => {
      const frame = sampleAudioFrame();
      setAudioMetrics({
        subBassPct: Math.round(frame.subBass * 100),
        kickBassPct: Math.round(frame.kickBass * 100),
        bassWeightPct: Math.round(frame.bassWeight * 100),
        midsPct: Math.round(frame.mids * 100),
        highsPct: Math.round(frame.highs * 100),
        loudnessPct: Math.round(frame.loudness * 100),
        punchPct: Math.round(frame.transientPunch * 100),
        highTensionPct: Math.round(frame.highTension * 100),
        dropScorePct: Math.round(frame.dropScore * 100),
        musicIntensity: frame.musicIntensity,
        segmentMode: frame.segmentMode,
        peakBassHz: frame.peakBassHz,
        isDropHit: frame.isDropHit,
        spectrumBars: [...frame.spectrumBars],
        spectrumPeaks: [...frame.spectrumPeaks],
        signalHistory: [...frame.signalHistory],
      });
    }, 60);

    return () => clearInterval(timer);
  }, [audioStatus, sampleAudioFrame]);

  useEffect(() => {
    return () => cleanupAudio();
  }, [cleanupAudio]);

  return {
    audioStatus,
    audioError,
    audioInputLabel,
    audioMetrics,
    connectTabAudio,
    connectSystemAudio,
    toggleDemoAudio,
    disconnectAudio: cleanupAudio,
    resetSongSegmenter,
    sampleAudioFrame,
  };
}
