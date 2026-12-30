import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { MotivationalOverlay } from './components/MotivationalOverlay';
import { SpotifyProvider, useSpotify } from './context/SpotifyContext';
import { PatternProvider, usePattern } from './context/PatternContext';
import PatternRecorder from './components/PatternRecorder';
import TelemetryHud from './components/TelemetryHud';
import { useSongPattern } from './hooks/useSongPattern';
import {
  useBluetoothSensors,
  calculateAutoIntensity,
} from './hooks/useBluetoothSensors';
import { useAudioAnalyzer } from './hooks/useAudioAnalyzer';
import { useGamepadController } from './hooks/useGamepadController';
import { useIntervalWorkout } from './hooks/useIntervalWorkout';
import {
  getThemeById,
  getNextThemeId,
  loadSavedThemeId,
  saveThemeId,
} from './themes/registry';
import type { ThemeId, UpcomingIntensityPoint } from './themes/types';

import ParticleExplosion from './components/ParticleExplosion';
import WorkModeSpinners from './components/WorkModeSpinners';

function AppContent() {
  const [intensity, setIntensity] = useState(0);
  const [isAutoIntensity, setIsAutoIntensity] = useState(false); // Put on hold by default so Recorded Song Patterns drive intensity
  const [activeThemeId, setActiveThemeId] = useState<ThemeId>(loadSavedThemeId);
  const [isIntervalModalOpen, setIsIntervalModalOpen] = useState(false);
  const [timelineHistory, setTimelineHistory] = useState<number[]>([]);
  const [activeMessage, setActiveMessage] = useState<string | null>(null);
  const {
    dominantColor,
    currentTrack,
    position,
    isPlaying,
    togglePlay,
    nextTrack,
    previousTrack,
    playPlaylist,
  } = useSpotify();
  const { isRecording, startRecording, stopRecording, saveAndStartNew, recordEvent } = usePattern();

  // Live BLE Sensor Telemetry (Wahoo Cadence/Speed 0x1816 + Garmin/BLE HR 0x180D + Demo Mode)
  const {
    cadenceStatus,
    speedStatus,
    hrStatus,
    bridgeOnline,
    bridgeDevices,
    sensorError,
    rpm,
    speed,
    isSpeedFromSensor,
    distanceMiles,
    hr,
    hrZone,
    isDemoMode,
    demoPreset,
    setDemoPreset,
    connectCadence,
    disconnectCadence,
    connectSpeed,
    disconnectSpeed,
    connectHeartRate,
    disconnectHeartRate,
    resetAllSensors,
    toggleDemoMode,
  } = useBluetoothSensors(167, 0.28);

  // Live Dubstep Sub-Bass & Song Segment Analyzer
  const {
    audioStatus,
    audioError,
    audioInputLabel,
    audioMetrics,
    connectTabAudio,
    connectSystemAudio,
    toggleDemoAudio,
    disconnectAudio,
    resetSongSegmenter,
    sampleAudioFrame,
  } = useAudioAnalyzer();

  // Refs to avoid stale closures in event listener
  const activeMessageRef = useRef<string | null>(null);
  const messageTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intensityRef = useRef(intensity);
  const isRecordingRef = useRef(isRecording);
  const currentTrackRef = useRef(currentTrack);
  const positionRef = useRef(position);
  const lastRecordedTrackIdRef = useRef<string | null>(null);

  // Sync refs with state
  useEffect(() => {
    activeMessageRef.current = activeMessage;
  }, [activeMessage]);

  useEffect(() => {
    intensityRef.current = intensity;
  }, [intensity]);

  useEffect(() => {
    isRecordingRef.current = isRecording;
  }, [isRecording]);

  useEffect(() => {
    currentTrackRef.current = currentTrack;
  }, [currentTrack]);

  useEffect(() => {
    positionRef.current = position;
  }, [position]);

  // Auto-calculate 1-10 intensity when audio, sensors, or demo mode are active
  const hasActiveSensors =
    cadenceStatus === 'connected' ||
    speedStatus === 'connected' ||
    hrStatus === 'connected' ||
    isDemoMode;
  const hasActiveAudio = audioStatus !== 'disconnected';

  // Reset song segmenter to Intro Warmup (Level 2) whenever a new Spotify track starts
  useEffect(() => {
    if (currentTrack?.id) {
      resetSongSegmenter();
    }
  }, [currentTrack?.id, resetSongSegmenter]);

  const showStatusBanner = useCallback((banner: string) => {
    if (messageTimeoutRef.current) {
      clearTimeout(messageTimeoutRef.current);
    }
    setActiveMessage(banner);
    messageTimeoutRef.current = setTimeout(() => {
      setActiveMessage(null);
    }, 2000);
  }, []);

  const handleIntervalIntensity = useCallback((level: number) => {
    setIsAutoIntensity(false);
    setIntensity(Math.max(1, Math.min(10, Math.round(level))));
  }, []);

  // Standalone Interval Timer Mode (Tabata, 30/30, 40/20, Custom — no Spotify/audio needed)
  const intervalWorkout = useIntervalWorkout({
    onIntensityChange: handleIntervalIntensity,
    onBannerMessage: showStatusBanner,
  });

  const intervalActiveRef = useRef(intervalWorkout.isActive);
  useEffect(() => {
    intervalActiveRef.current = intervalWorkout.isActive;
  }, [intervalWorkout.isActive]);

  useEffect(() => {
    if (!isAutoIntensity || intervalWorkout.isActive) return;
    if (!hasActiveSensors && !hasActiveAudio) return;

    let nextLevel = 2;
    if (hasActiveAudio) {
      // When audio is active, the 1-10 intensity is driven 100% by the Song Segmenter
      // (2-3 for Intro/Warmup/Breakdown, 8-10 for the 2-3 Intense Work Periods in the song),
      // while sensors drive the 3D road speed and telemetry cards without overriding the song segments.
      nextLevel = audioMetrics.musicIntensity;
    } else {
      // Fallback when riding with sensors only (no audio connected)
      const effectiveRpm = rpm > 0 ? rpm : speed > 0 ? Math.round(speed / 0.28) : 0;
      nextLevel = calculateAutoIntensity(effectiveRpm, hrZone.zone, 0);
    }

    setIntensity(Math.max(1, Math.min(10, nextLevel)));
  }, [
    isAutoIntensity,
    intervalWorkout.isActive,
    hasActiveSensors,
    hasActiveAudio,
    rpm,
    speed,
    hrZone.zone,
    audioMetrics.musicIntensity,
  ]);

  // Append rolling intensity history every 3 seconds (up to 120 bars across the full bottom bar)
  useEffect(() => {
    const timer = setInterval(() => {
      if (intensityRef.current > 0) {
        setTimelineHistory((prev) => [...prev.slice(-119), intensityRef.current]);
      }
    }, 3000);
    return () => clearInterval(timer);
  }, []);

  // Track change detection - auto-save and continue recording
  useEffect(() => {
    if (!currentTrack) return;

    if (isRecording && lastRecordedTrackIdRef.current && currentTrack.id !== lastRecordedTrackIdRef.current) {
      saveAndStartNew(
        currentTrack.id,
        currentTrack.name,
        currentTrack.artists.map(a => a.name).join(', '),
        currentTrack.duration_ms
      );
    }

    if (isRecording) {
      lastRecordedTrackIdRef.current = currentTrack.id;
    }
  }, [currentTrack, isRecording, saveAndStartNew]);

  // Callbacks for pattern playback (Recorded Song Patterns or Default Pattern)
  const handlePatternIntensity = useCallback((level: number) => {
    if (!isAutoIntensity && !intervalActiveRef.current) {
      setIntensity(level);
    }
  }, [isAutoIntensity]);

  const handlePatternMessage = useCallback((message: string) => {
    if (intervalActiveRef.current) return;
    setActiveMessage(message);
    if (messageTimeoutRef.current) {
      clearTimeout(messageTimeoutRef.current);
    }
    messageTimeoutRef.current = setTimeout(() => {
      setActiveMessage(null);
    }, 2000);
  }, []);

  // Use pattern playback hook (only applies when not recording and not in Interval Timer Mode)
  const { activePatternEvents } = useSongPattern({
    onIntensityChange: isRecording || intervalWorkout.isActive ? () => { } : handlePatternIntensity,
    onMessageTrigger: isRecording || intervalWorkout.isActive ? () => { } : handlePatternMessage
  });

  // Compute upcoming intensity events (next ~22s) for look-ahead themes like 2D Mountain Trail
  const upcomingPattern = useMemo<UpcomingIntensityPoint[]>(() => {
    if (intervalWorkout.isActive) {
      return intervalWorkout.upcomingPattern;
    }
    if (!isPlaying || isRecording || isAutoIntensity || activePatternEvents.length === 0) {
      return [];
    }
    const points: UpcomingIntensityPoint[] = [];
    let currentLevel: number | null = null;
    for (let i = 0; i < activePatternEvents.length; i++) {
      const ev = activePatternEvents[i];
      if (ev.type !== 'intensity') continue;
      const level = (ev.data as { level: number }).level;
      const offsetMs = ev.timestamp - position;
      if (offsetMs <= 0) {
        currentLevel = level;
      } else if (offsetMs <= 22000) {
        if (points.length === 0 && currentLevel !== null) {
          points.push({ offsetMs: 0, level: currentLevel });
        }
        points.push({ offsetMs, level });
      } else {
        break;
      }
    }
    if (points.length === 0 && currentLevel !== null) {
      points.push({ offsetMs: 0, level: currentLevel });
    }
    return points;
  }, [
    intervalWorkout.isActive,
    intervalWorkout.upcomingPattern,
    isPlaying,
    isRecording,
    isAutoIntensity,
    activePatternEvents,
    position,
  ]);

  const activeTheme = useMemo(() => getThemeById(activeThemeId), [activeThemeId]);
  const ActiveScene = activeTheme.component;

  const applyManualIntensity = useCallback(
    (level: number) => {
      const clamped = Math.max(1, Math.min(10, Math.round(level)));
      setIsAutoIntensity(false);
      setIntensity(clamped);

      if (isRecordingRef.current) {
        recordEvent({
          timestamp: positionRef.current,
          type: 'intensity',
          data: { level: clamped },
        });
      }
    },
    [recordEvent]
  );

  const stepManualIntensity = useCallback(
    (delta: number) => {
      const base = intensityRef.current > 0 ? intensityRef.current : 2;
      applyManualIntensity(Math.max(1, Math.min(10, base + delta)));
    },
    [applyManualIntensity]
  );

  const togglePatternRecording = useCallback(() => {
    if (isRecordingRef.current) {
      stopRecording();
      lastRecordedTrackIdRef.current = null;
      showStatusBanner('⏹ REC SAVED');
    } else if (currentTrackRef.current) {
      lastRecordedTrackIdRef.current = currentTrackRef.current.id;
      startRecording(
        currentTrackRef.current.id,
        currentTrackRef.current.name,
        currentTrackRef.current.artists.map(a => a.name).join(', '),
        currentTrackRef.current.duration_ms
      );
      showStatusBanner('🔴 REC STARTED');
    } else {
      showStatusBanner('PLAY A SONG FIRST');
    }
  }, [startRecording, stopRecording, showStatusBanner]);

  const triggerBannerMessage = useCallback(
    (newMessage: string, keyLabel: string) => {
      if (messageTimeoutRef.current) {
        clearTimeout(messageTimeoutRef.current);
        messageTimeoutRef.current = null;
      }

      if (activeMessageRef.current === newMessage) {
        setActiveMessage(null);
      } else {
        setActiveMessage(newMessage);

        if (isRecordingRef.current) {
          recordEvent({
            timestamp: positionRef.current,
            type: 'message',
            data: { text: newMessage, key: keyLabel },
          });
        }

        messageTimeoutRef.current = setTimeout(() => {
          setActiveMessage(null);
        }, 2000);
      }
    },
    [recordEvent]
  );

  const handleGamepadPlayPause = useCallback(() => {
    if (intervalActiveRef.current) {
      intervalWorkout.togglePause();
      return;
    }
    if (!currentTrackRef.current) {
      playPlaylist();
    } else {
      togglePlay();
    }
  }, [intervalWorkout.togglePause, playPlaylist, togglePlay]);

  const handleSelectTheme = useCallback(
    (nextId: ThemeId) => {
      setActiveThemeId(nextId);
      saveThemeId(nextId);
      const nextTheme = getThemeById(nextId);
      showStatusBanner(`${nextTheme.icon} ${nextTheme.name.toUpperCase()}`);
    },
    [showStatusBanner]
  );

  const handleCycleTheme = useCallback(() => {
    setActiveThemeId((prev) => {
      const nextId = getNextThemeId(prev);
      saveThemeId(nextId);
      const nextTheme = getThemeById(nextId);
      showStatusBanner(`${nextTheme.icon} ${nextTheme.name.toUpperCase()}`);
      return nextId;
    });
  }, [showStatusBanner]);

  const gamepad = useGamepadController({
    intensityUp: () => stepManualIntensity(1),
    intensityDown: () => stepManualIntensity(-1),
    presetWarmup: () => applyManualIntensity(2),
    presetTempo: () => applyManualIntensity(5),
    presetWork: () => applyManualIntensity(8),
    presetMax: () => applyManualIntensity(10),
    prevTrack: previousTrack,
    nextTrack,
    toggleRecord: togglePatternRecording,
    playPause: handleGamepadPlayPause,
    bannerBurn: () => triggerBannerMessage('🔥 BURN 🔥', 'GAMEPAD_BURN'),
    bannerRecover: () => triggerBannerMessage('RECOVER', 'GAMEPAD_RECOVER'),
    cycleTheme: handleCycleTheme,
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = event.key;

      // Toggle Standalone Interval Mode setup modal with 'I'
      if (key === 'i' || key === 'I') {
        setIsIntervalModalOpen((prev) => !prev);
        return;
      }

      // Space pauses/resumes Interval Timer when Interval Mode is active
      if (key === ' ' && intervalActiveRef.current) {
        event.preventDefault();
        intervalWorkout.togglePause();
        return;
      }

      // Cycle visual theme with 'T'
      if (key === 't' || key === 'T') {
        handleCycleTheme();
        return;
      }

      // Toggle Auto 1-10 mode with 'A'
      if (key === 'a' || key === 'A') {
        setIsAutoIntensity((prev) => !prev);
        return;
      }

      // Handle 'R' for recording toggle
      if (key === 'r' || key === 'R') {
        togglePatternRecording();
        return;
      }

      // Handle number keys 0-9 (0 maps to 10)
      if (key >= '0' && key <= '9') {
        const value = key === '0' ? 10 : parseInt(key);
        applyManualIntensity(value);
        return;
      }

      // Handle motivational triggers (Space moved to 'k')
      const triggers: { [key: string]: string } = {
        'k': 'KEEP GOING!',
        'K': 'KEEP GOING!',
        'Enter': 'PUSH IT!',
        'ArrowUp': 'FASTER!',
        'ArrowDown': 'RECOVER',
        'f': '🔥 BURN 🔥',
        'F': '🔥 BURN 🔥',
        'p': 'POWER',
        'P': 'POWER',
        's': 'STRONG',
        'S': 'STRONG',
      };

      if (triggers[key]) {
        triggerBannerMessage(triggers[key], key);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [togglePatternRecording, applyManualIntensity, triggerBannerMessage, handleCycleTheme, intervalWorkout.togglePause]);

  // Guard against accidental mouse Back/Forward thumb buttons & history Back navigation
  useEffect(() => {
    const blockSideMouseNav = (event: MouseEvent) => {
      if (event.button === 3 || event.button === 4) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    window.history.pushState({ workoutGuard: true }, '');
    const handlePopState = () => {
      window.history.pushState({ workoutGuard: true }, '');
      showStatusBanner('BACK BLOCKED');
    };

    window.addEventListener('mousedown', blockSideMouseNav, true);
    window.addEventListener('mouseup', blockSideMouseNav, true);
    window.addEventListener('auxclick', blockSideMouseNav, true);
    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('mousedown', blockSideMouseNav, true);
      window.removeEventListener('mouseup', blockSideMouseNav, true);
      window.removeEventListener('auxclick', blockSideMouseNav, true);
      window.removeEventListener('popstate', handlePopState);
    };
  }, [showStatusBanner]);

  const handleResetConnections = useCallback(async () => {
    await resetAllSensors();
    disconnectAudio();
    showStatusBanner('↺ SENSORS & AUDIO RESET');
  }, [resetAllSensors, disconnectAudio, showStatusBanner]);

  return (
    <div className="dashboard-container relative overflow-hidden bg-gray-900 w-full h-screen">
      <ActiveScene
        key={activeTheme.id}
        intensity={intensity}
        dominantColor={dominantColor}
        rpm={rpm}
        speed={speed}
        hr={hr}
        hrZone={hrZone}
        audioMetrics={audioMetrics}
        sampleAudioFrame={sampleAudioFrame}
        upcomingPattern={upcomingPattern}
        isPlaying={intervalWorkout.isActive ? intervalWorkout.isRunning : isPlaying}
      />
      <MotivationalOverlay intensity={intensity} message={activeMessage} />
      {activeTheme.useGlobalEffects && intensity === 8 && <ParticleExplosion variant="subtle" />}
      {activeTheme.useGlobalEffects && intensity === 9 && <ParticleExplosion variant="medium" />}
      {activeTheme.useGlobalEffects && intensity >= 10 && <ParticleExplosion variant="normal" />}
      {activeTheme.useGlobalEffects && intensity >= 3 && <WorkModeSpinners />}
      <TelemetryHud
        activeThemeId={activeThemeId}
        onSelectTheme={handleSelectTheme}
        intervalWorkout={intervalWorkout}
        isIntervalModalOpen={isIntervalModalOpen}
        setIsIntervalModalOpen={setIsIntervalModalOpen}
        cadenceStatus={cadenceStatus}
        speedStatus={speedStatus}
        hrStatus={hrStatus}
        bridgeOnline={bridgeOnline}
        bridgeDevices={bridgeDevices}
        sensorError={sensorError}
        rpm={rpm}
        speed={speed}
        isSpeedFromSensor={isSpeedFromSensor}
        distanceMiles={distanceMiles}
        hr={hr}
        hrZone={hrZone}
        isDemoMode={isDemoMode}
        demoPreset={demoPreset}
        setDemoPreset={setDemoPreset}
        connectCadence={connectCadence}
        disconnectCadence={disconnectCadence}
        connectSpeed={connectSpeed}
        disconnectSpeed={disconnectSpeed}
        connectHeartRate={connectHeartRate}
        disconnectHeartRate={disconnectHeartRate}
        onResetConnections={handleResetConnections}
        toggleDemoMode={toggleDemoMode}
        audioStatus={audioStatus}
        audioError={audioError}
        audioInputLabel={audioInputLabel}
        audioMetrics={audioMetrics}
        connectTabAudio={connectTabAudio}
        connectSystemAudio={connectSystemAudio}
        toggleDemoAudio={toggleDemoAudio}
        disconnectAudio={disconnectAudio}
        isAutoIntensity={isAutoIntensity}
        setIsAutoIntensity={setIsAutoIntensity}
        intensity={intensity}
        timelineHistory={timelineHistory}
        gamepad={gamepad}
      />
      <PatternRecorder />
    </div>
  );
}

function App() {
  return (
    <SpotifyProvider>
      <PatternProvider>
        <AppContent />
      </PatternProvider>
    </SpotifyProvider>
  );
}

export default App;
