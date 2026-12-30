import React, { useState } from 'react';
import type {
  SensorStatus,
  DemoPreset,
  HrZoneInfo,
} from '../hooks/useBluetoothSensors';
import type {
  AudioMode,
  AudioMetrics,
  SignalHistoryPoint,
} from '../hooks/useAudioAnalyzer';
import {
  DROP_WORK_ENTER_THRESHOLD,
  SPECTRUM_BAND_COUNT,
} from '../hooks/useAudioAnalyzer';
import type { GamepadControllerState } from '../hooks/useGamepadController';
import {
  GAMEPAD_ACTIONS,
  formatGamepadToken,
} from '../hooks/useGamepadController';
import type { ThemeId } from '../themes/types';
import { THEMES } from '../themes/registry';
import type { IntervalWorkoutState } from '../hooks/useIntervalWorkout';
import SpotifyPlayer from './SpotifyPlayer';
import IntervalTimerPanel from './IntervalTimerPanel';
import IntervalSetupModal from './IntervalSetupModal';

interface TelemetryHudProps {
  activeThemeId: ThemeId;
  onSelectTheme: (id: ThemeId) => void;
  intervalWorkout: IntervalWorkoutState;
  isIntervalModalOpen: boolean;
  setIsIntervalModalOpen: (open: boolean) => void;
  cadenceStatus: SensorStatus;
  speedStatus: SensorStatus;
  hrStatus: SensorStatus;
  bridgeOnline: boolean;
  bridgeDevices: {
    cadence: string | null;
    speed: string | null;
    hr: string | null;
  };
  sensorError: string | null;
  rpm: number;
  speed: number;
  isSpeedFromSensor: boolean;
  distanceMiles: number;
  hr: number;
  hrZone: HrZoneInfo;
  isDemoMode: boolean;
  demoPreset: DemoPreset;
  setDemoPreset: (preset: DemoPreset) => void;
  connectCadence: () => void;
  disconnectCadence: () => void;
  connectSpeed: () => void;
  disconnectSpeed: () => void;
  connectHeartRate: () => void;
  disconnectHeartRate: () => void;
  onResetConnections: () => void;
  toggleDemoMode: () => void;

  audioStatus: AudioMode;
  audioError: string | null;
  audioInputLabel: string | null;
  audioMetrics: AudioMetrics;
  connectTabAudio: () => void;
  connectSystemAudio: () => void;
  toggleDemoAudio: () => void;
  disconnectAudio: () => void;

  isAutoIntensity: boolean;
  setIsAutoIntensity: (val: boolean) => void;
  intensity: number;
  timelineHistory: number[];
  gamepad: GamepadControllerState;
}

export const TelemetryHud: React.FC<TelemetryHudProps> = ({
  activeThemeId,
  onSelectTheme,
  intervalWorkout,
  isIntervalModalOpen,
  setIsIntervalModalOpen,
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
  onResetConnections,
  toggleDemoMode,
  audioStatus,
  audioError,
  audioInputLabel,
  audioMetrics,
  connectTabAudio,
  connectSystemAudio,
  toggleDemoAudio,
  disconnectAudio,
  isAutoIntensity,
  setIsAutoIntensity,
  timelineHistory,
  gamepad,
}) => {
  const [isGamepadModalOpen, setIsGamepadModalOpen] = useState(false);

  const closeGamepadModal = () => {
    gamepad.setListeningAction(null);
    setIsGamepadModalOpen(false);
  };

  const spectrumBars =
    audioMetrics.spectrumBars.length === SPECTRUM_BAND_COUNT
      ? audioMetrics.spectrumBars
      : new Array(SPECTRUM_BAND_COUNT).fill(0);
  const spectrumPeaks =
    audioMetrics.spectrumPeaks.length === SPECTRUM_BAND_COUNT
      ? audioMetrics.spectrumPeaks
      : new Array(SPECTRUM_BAND_COUNT).fill(0);

  const getBandColor = (idx: number) => {
    if (idx < 4) return '#38bdf8';   // SUB (25-72 Hz)
    if (idx < 8) return '#818cf8';   // BASS (72-206 Hz)
    if (idx < 17) return '#c084fc';  // MIDS (206-2209 Hz)
    return '#fbbf24';                // HIGH (2.2-14 kHz)
  };

  const dropThresholdPct = Math.round(DROP_WORK_ENTER_THRESHOLD * 100);
  const featureRows = [
    {
      id: 'bass',
      label: 'BASS',
      value: audioMetrics.bassWeightPct,
      color: '#38bdf8',
      thresholdPct: null as number | null,
      hint: '20–140 Hz sustained low-end foundation (near 0% on soft lead-ins)',
    },
    {
      id: 'loud',
      label: 'LOUD',
      value: audioMetrics.loudnessPct,
      color: '#818cf8',
      thresholdPct: null as number | null,
      hint: 'True linear time-domain RMS loudness normalized to song peak',
    },
    {
      id: 'punch',
      label: 'PUNCH',
      value: audioMetrics.punchPct,
      color: '#fbbf24',
      thresholdPct: null as number | null,
      hint: 'Beat & transient spectral flux (rises on snare rolls, kicks & drops)',
    },
    {
      id: 'drop',
      label: 'DROP',
      value: audioMetrics.dropScorePct,
      color: '#f43f5e',
      thresholdPct: dropThresholdPct,
      hint: `Composite 1.6s work score (48% BASS + 28% LOUD + 24% PUNCH). Enters WORK at ${dropThresholdPct}%`,
    },
  ];

  const sparkWidth = 280;
  const sparkHeight = 44;
  const sparkSlots = 48;
  const history = audioMetrics.signalHistory;

  const toSparkCoords = (
    points: SignalHistoryPoint[],
    getter: (p: SignalHistoryPoint) => number
  ) => {
    const startSlot = Math.max(0, sparkSlots - points.length);
    return points.map((p, idx) => {
      const slot = startSlot + idx;
      const x = (slot / (sparkSlots - 1)) * sparkWidth;
      const clamped = Math.max(0, Math.min(1, getter(p)));
      const y = sparkHeight - clamped * (sparkHeight - 4) - 2;
      return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
    });
  };

  const toPolyline = (coords: { x: number; y: number }[]) =>
    coords.map((c) => `${c.x},${c.y}`).join(' ');

  const dropCoords = toSparkCoords(history, (p) => p.dropScore);
  const bassCoords = toSparkCoords(history, (p) => p.bass);
  const punchCoords = toSparkCoords(history, (p) => p.punch);

  const dropAreaPoints =
    dropCoords.length >= 2
      ? `${toPolyline(dropCoords)} ${dropCoords[dropCoords.length - 1].x},${sparkHeight} ${dropCoords[0].x},${sparkHeight}`
      : '';
  const threshY = Number(
    (sparkHeight - DROP_WORK_ENTER_THRESHOLD * (sparkHeight - 4) - 2).toFixed(1)
  );

  const segmentLabel =
    audioMetrics.segmentMode === 'WORK'
      ? `🔥 DROP · L${audioMetrics.musicIntensity}`
      : audioMetrics.segmentMode === 'BUILD'
        ? `⚡ BUILD · L${audioMetrics.musicIntensity}`
        : `RECOVER · L${audioMetrics.musicIntensity}`;

  const formatShortDevice = (name: string | null): string | null => {
    if (!name) return null;
    const trimmed = name.trim();
    if (/^wahoo\s+cadence/i.test(trimmed)) return 'WAHOO';
    if (/^wahoo\s+speed/i.test(trimmed)) return 'WAHOO';
    if (/^forerunner/i.test(trimmed)) return 'GARMIN';
    return trimmed.length > 11 ? trimmed.slice(0, 11).toUpperCase() : trimmed.toUpperCase();
  };

  const cadenceTag =
    cadenceStatus === 'connecting'
      ? `LINKING${formatShortDevice(bridgeDevices.cadence) ? ` · ${formatShortDevice(bridgeDevices.cadence)}` : '...'}`
      : cadenceStatus === 'connected'
        ? formatShortDevice(bridgeDevices.cadence) || 'LIVE'
        : 'IDLE';

  const speedTag =
    speedStatus === 'connecting'
      ? `LINKING${formatShortDevice(bridgeDevices.speed) ? ` · ${formatShortDevice(bridgeDevices.speed)}` : '...'}`
      : isSpeedFromSensor
        ? `${distanceMiles.toFixed(2)} MI${formatShortDevice(bridgeDevices.speed) ? ` · ${formatShortDevice(bridgeDevices.speed)}` : ''}`
        : 'EST';

  return (
    <div className="telemetry-hud-layer">
      {/* Top-Left Compact Sensor & Audio Pill Bar */}
      <div className="telemetry-top-pills">
        {bridgeOnline && (
          <span
            className="th-pill th-pill--connected"
            title={`Local Linux BLE bridge active — auto-connects Wahoo, Magene & Garmin sensors.\nCadence: ${bridgeDevices.cadence || 'scanning'}\nSpeed: ${bridgeDevices.speed || 'scanning'}\nHR: ${bridgeDevices.hr || 'scanning'}`}
          >
            <span className="th-dot" />
            BLE Bridge
          </span>
        )}

        <button
          onClick={cadenceStatus === 'disconnected' ? connectCadence : disconnectCadence}
          className={`th-pill ${
            cadenceStatus === 'connected'
              ? 'th-pill--connected'
              : cadenceStatus === 'connecting'
                ? 'th-pill--connecting'
                : ''
          }`}
          title={
            bridgeDevices.cadence && cadenceStatus !== 'disconnected'
              ? `${cadenceStatus === 'connecting' ? 'Connecting' : 'Connected'} via BLE Bridge: ${bridgeDevices.cadence} (click ↺ Reset to rescan)`
              : cadenceStatus === 'connected'
                ? 'Cadence connected — click to disconnect'
                : cadenceStatus === 'connecting'
                  ? 'Pairing cadence — click to cancel'
                  : 'Connect Wahoo / Magene Cadence Sensor (BLE 0x1816)'
          }
        >
          <span className="th-dot" />
          {cadenceStatus === 'connected'
            ? 'Cadence ×'
            : cadenceStatus === 'connecting'
              ? 'Linking Cadence...'
              : '+ Cadence'}
        </button>

        <button
          onClick={speedStatus === 'disconnected' ? connectSpeed : disconnectSpeed}
          className={`th-pill ${
            speedStatus === 'connected'
              ? 'th-pill--connected'
              : speedStatus === 'connecting'
                ? 'th-pill--connecting'
                : ''
          }`}
          title={
            bridgeDevices.speed && speedStatus !== 'disconnected'
              ? `${speedStatus === 'connecting' ? 'Connecting' : 'Connected'} via BLE Bridge: ${bridgeDevices.speed} (click ↺ Reset to rescan)`
              : speedStatus === 'connected'
                ? 'Speed sensor connected — click to disconnect'
                : speedStatus === 'connecting'
                  ? 'Pairing speed sensor — click to cancel'
                  : 'Connect BLE Wheel Speed Sensor (0x1816)'
          }
        >
          <span className="th-dot" />
          {speedStatus === 'connected'
            ? 'Speed ×'
            : speedStatus === 'connecting'
              ? 'Linking Speed...'
              : '+ Speed'}
        </button>

        <button
          onClick={hrStatus === 'disconnected' ? connectHeartRate : disconnectHeartRate}
          className={`th-pill ${
            hrStatus === 'connected'
              ? 'th-pill--connected'
              : hrStatus === 'connecting'
                ? 'th-pill--connecting'
                : ''
          }`}
          title={
            bridgeDevices.hr && hrStatus !== 'disconnected'
              ? `${hrStatus === 'connecting' ? 'Connecting' : 'Connected'} via BLE Bridge: ${bridgeDevices.hr} (click ↺ Reset to rescan)`
              : hrStatus === 'connected'
                ? 'Heart rate connected — click to disconnect'
                : hrStatus === 'connecting'
                  ? 'Pairing heart rate — click to cancel'
                  : 'Connect Garmin FR165 Broadcast HR or BLE Strap (0x180D)'
          }
        >
          <span className="th-dot" />
          {hrStatus === 'connected'
            ? 'HR Connected ×'
            : hrStatus === 'connecting'
              ? 'Linking HR...'
              : '+ Heart Rate'}
        </button>

        <button
          onClick={toggleDemoMode}
          className={`th-pill ${isDemoMode ? 'th-pill--demo' : ''}`}
          title="Simulate live cadence & heart rate"
        >
          {isDemoMode ? '⚡ Demo Sensors' : 'Demo Sensors'}
        </button>

        {isDemoMode && (
          <select
            value={demoPreset}
            onChange={(e) => setDemoPreset(e.target.value as DemoPreset)}
            className="th-select"
            title="Select Demo Ride Profile"
          >
            <option value="intervalWave">Wave (64–116 RPM)</option>
            <option value="cruise">Z2 Cruise (66 RPM)</option>
            <option value="tempo">Z3 Tempo (86 RPM)</option>
            <option value="dropSprint">Drop Sprint (114 RPM)</option>
          </select>
        )}

        <span className="th-divider" />

        <button
          onClick={audioStatus === 'mic' ? disconnectAudio : connectSystemAudio}
          className={`th-pill ${audioStatus === 'mic' ? 'th-pill--connected' : ''}`}
          title={
            audioStatus === 'mic'
              ? `Capturing: ${audioInputLabel || 'System Audio'} — click to stop`
              : 'Capture System Audio Loopback (TV) or line/mic input directly without tab sharing'
          }
        >
          {audioStatus === 'mic' ? '🔊 System Audio ×' : '+ System Audio'}
        </button>

        <button
          onClick={audioStatus === 'tab' ? disconnectAudio : connectTabAudio}
          className={`th-pill ${audioStatus === 'tab' ? 'th-pill--connected' : ''}`}
          title={
            audioStatus === 'tab'
              ? `Capturing tab: ${audioInputLabel || 'Browser Tab'} — click to stop`
              : 'Capture current or another browser tab audio'
          }
        >
          {audioStatus === 'tab' ? '🔊 Tab Audio ×' : '+ Tab Audio'}
        </button>

        <button
          onClick={toggleDemoAudio}
          className={`th-pill ${audioStatus === 'demo' ? 'th-pill--demo' : ''}`}
          title="Simulate 140 BPM Dubstep Sub-Bass & Drops"
        >
          {audioStatus === 'demo' ? '🎵 Demo Bass' : 'Demo Bass'}
        </button>

        <span className="th-divider" />

        <button
          onClick={onResetConnections}
          className="th-pill th-pill--reset"
          title="Disconnect and reset all Bluetooth sensors (including stale connections) & audio capture"
        >
          ↺ Reset
        </button>

        <button
          onClick={() => setIsGamepadModalOpen(true)}
          className={`th-pill ${gamepad.isConnected ? 'th-pill--connected' : ''}`}
          title="Configure USB SNES Controller bindings"
        >
          <span className="th-dot" />
          {gamepad.isConnected
            ? `🎮 SNES: ${gamepad.lastTriggeredLabel || 'Connected'}`
            : '🎮 SNES Pad'}
        </button>

        <span className="th-divider" />

        <button
          type="button"
          onClick={() => setIsIntervalModalOpen(true)}
          className={`th-pill ${intervalWorkout.isActive ? 'th-pill--interval-active' : ''}`}
          title="Standalone Interval Timer Mode (Tabata, 30/30, Custom — no Spotify or app audio needed; shortcut: I)"
        >
          <span className="th-dot" />
          {intervalWorkout.isActive
            ? `⏱️ ${intervalWorkout.workoutName}`
            : '⏱️ Intervals'}
        </button>

        <span className="th-divider" />

        <div className="th-theme-group" role="group" aria-label="Visual Theme">
          {THEMES.map((theme) => {
            const isActive = theme.id === activeThemeId;
            return (
              <button
                key={theme.id}
                type="button"
                onClick={() => onSelectTheme(theme.id)}
                className={`th-pill ${isActive ? 'th-pill--theme-active' : ''}`}
                title={`${theme.name} — ${theme.description} (press T to switch)`}
              >
                <span>{theme.icon}</span>
                <span>{theme.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>

      {isGamepadModalOpen && (
        <div className="snes-modal-overlay" onClick={closeGamepadModal}>
          <div className="snes-modal" onClick={(e) => e.stopPropagation()}>
            <div className="snes-modal-header">
              <h3>🎮 SNES USB Controller</h3>
              <button
                type="button"
                className="snes-modal-close"
                onClick={closeGamepadModal}
              >
                ×
              </button>
            </div>

            <div className="snes-status-box">
              <div className="snes-status-row">
                <span
                  className={`th-dot ${gamepad.isConnected ? 'snes-dot--connected' : ''}`}
                />
                <span className="snes-status-text">
                  {gamepad.isConnected
                    ? gamepad.controllerName || 'USB Controller Connected'
                    : 'Plug in your USB SNES controller and press any button to wake it up'}
                </span>
              </div>
              <div className="snes-active-input">
                <span className="snes-active-label">Active Input:</span>
                <span
                  className={`snes-active-value ${
                    gamepad.activeTokens.length > 0 ? 'snes-active-value--on' : ''
                  }`}
                >
                  {gamepad.activeTokens.length > 0
                    ? gamepad.activeTokens.map(formatGamepadToken).join(' + ')
                    : 'None pressed'}
                </span>
              </div>
            </div>

            <div className="snes-binding-list">
              {GAMEPAD_ACTIONS.map((action) => {
                const isListening = gamepad.listeningAction === action.id;
                const boundToken = gamepad.bindings[action.id];
                return (
                  <div key={action.id} className="snes-binding-row">
                    <span className="snes-binding-action">{action.label}</span>
                    <div className="snes-binding-controls">
                      <span className="snes-binding-badge">
                        {formatGamepadToken(boundToken)}
                      </span>
                      <button
                        type="button"
                        className={`snes-rebind-btn ${
                          isListening ? 'snes-rebind-btn--listening' : ''
                        }`}
                        onClick={() =>
                          gamepad.setListeningAction(isListening ? null : action.id)
                        }
                      >
                        {isListening ? 'Press any button...' : 'Rebind'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="snes-modal-footer">
              <button
                type="button"
                className="snes-reset-btn"
                onClick={gamepad.resetBindings}
              >
                Reset Defaults
              </button>
              <button
                type="button"
                className="snes-done-btn"
                onClick={closeGamepadModal}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      <IntervalSetupModal
        isOpen={isIntervalModalOpen}
        onClose={() => setIsIntervalModalOpen(false)}
        workout={intervalWorkout}
      />

      {(sensorError || audioError) && (
        <div className="telemetry-error-toast">{sensorError || audioError}</div>
      )}

      {/* Bottom-Left Numerical Readouts: Speed + Cadence + Heart Rate */}
      <div className="telemetry-corner telemetry-corner--left">
        <div className="th-card">
          <div className="th-card-header">
            <span>SPEED</span>
            <span className="th-muted">{speedTag}</span>
          </div>
          <div className="th-card-value-row">
            <span className="th-card-number">{speed.toFixed(1)}</span>
            <span className="th-card-unit">MPH</span>
          </div>
          <div className="th-mini-bar">
            <div
              className="th-mini-bar-fill"
              style={{
                width: `${Math.min(100, Math.round((speed / 35) * 100))}%`,
                background: isSpeedFromSensor ? '#10b981' : '#38bdf8',
              }}
            />
          </div>
        </div>

        <div className="th-card">
          <div className="th-card-header">
            <span>CADENCE</span>
            <span className="th-muted">{cadenceTag}</span>
          </div>
          <div className="th-card-value-row">
            <span className="th-card-number">{rpm}</span>
            <span className="th-card-unit">RPM</span>
          </div>
          <div className="th-mini-bar">
            <div
              className="th-mini-bar-fill"
              style={{
                width: `${Math.min(100, Math.round((rpm / 120) * 100))}%`,
                background: '#38bdf8',
              }}
            />
          </div>
        </div>

        <div className="th-card th-card--hr">
          <div className="th-card-header">
            <span>HEART RATE</span>
            <span
              className="th-zone-badge"
              style={{
                backgroundColor: hrZone.color,
                color: hrZone.textColor,
              }}
            >
              {hrZone.zone > 0 ? `Z${hrZone.zone} · ${hrZone.name.toUpperCase()}` : 'IDLE'}
            </span>
          </div>
          <div className="th-card-value-row">
            <span className="th-card-number">{hr > 0 ? hr : '--'}</span>
            <span className="th-card-unit">BPM</span>
          </div>
          <div className="th-mini-bar">
            <div
              className="th-mini-bar-fill"
              style={{
                width: `${Math.min(100, hrZone.pctMax)}%`,
                background: hrZone.color,
              }}
            />
          </div>
        </div>
      </div>

      {/* Bottom-Right: Standalone Interval Timer Panel OR Audio Spectrum + Spotify Player */}
      <div className="telemetry-corner telemetry-corner--right">
        {intervalWorkout.isActive ? (
          <IntervalTimerPanel
            workout={intervalWorkout}
            onOpenSetup={() => setIsIntervalModalOpen(true)}
          />
        ) : (
          <>
            <div className={`th-card th-card--eq ${audioMetrics.isDropHit ? 'th-card--drop' : ''}`}>
          <div className="th-card-header th-eq-header">
            <span>AUDIO SPECTRUM</span>
            <div className="th-eq-header-right">
              <span
                className={`th-segment-pill th-segment-pill--${audioMetrics.segmentMode.toLowerCase()}`}
                title="Detected music structure state (RECOVER / BUILD / DROP)"
              >
                {segmentLabel}
              </span>
              <button
                type="button"
                onClick={() => setIsAutoIntensity(!isAutoIntensity)}
                className={`th-auto-btn ${isAutoIntensity ? 'th-auto-btn--on' : ''}`}
                title="Toggle audio-driven Auto 1-10 intensity (Shortcut: A)"
              >
                {isAutoIntensity ? 'AUTO ON' : 'AUTO'}
              </button>
            </div>
          </div>

          {/* 24-Band Logarithmic Frequency Spectrum (25 Hz - 14 kHz) */}
          <div className="th-spectrum-wrap">
            <div className="th-spectrum-bars">
              {spectrumBars.map((val, idx) => {
                const color = getBandColor(idx);
                const heightPct = Math.max(2, Math.round(val * 100));
                const peakPct = Math.min(97, Math.round(spectrumPeaks[idx] * 100));
                return (
                  <div key={idx} className="th-spectrum-col">
                    <div
                      className="th-spectrum-bar"
                      style={{
                        height: `${heightPct}%`,
                        backgroundColor: color,
                        boxShadow: val > 0.72 ? `0 0 8px ${color}` : 'none',
                      }}
                    />
                    {peakPct > 3 && (
                      <div
                        className="th-spectrum-peak"
                        style={{
                          bottom: `${peakPct}%`,
                          backgroundColor: color,
                        }}
                      />
                    )}
                  </div>
                );
              })}
            </div>
            <div className="th-spectrum-zones">
              <span>SUB</span>
              <span>BASS</span>
              <span>MIDS</span>
              <span>HIGH</span>
            </div>
          </div>

          {/* 4 Candidate Interval-Automation Features */}
          <div className="th-feature-list">
            {featureRows.map((row) => (
              <div key={row.id} className="th-feature-row" title={row.hint}>
                <span className="th-feature-label">{row.label}</span>
                <div className="th-feature-track">
                  <div
                    className="th-feature-fill"
                    style={{
                      width: `${row.value}%`,
                      backgroundColor: row.color,
                    }}
                  />
                  {row.thresholdPct !== null && (
                    <div
                      className="th-feature-threshold"
                      style={{ left: `${row.thresholdPct}%` }}
                    />
                  )}
                </div>
                <span className="th-feature-pct">{row.value}%</span>
              </div>
            ))}
          </div>

          {/* Live Scrolling Multi-Signal History Sparkline */}
          <div className="th-sparkline-box">
            {history.length < 2 ? (
              <div className="th-sparkline-empty">
                {audioStatus === 'disconnected'
                  ? 'Connect Tab Audio or Demo Bass to trace song structure'
                  : 'Sampling audio signals...'}
              </div>
            ) : (
              <svg
                className="th-sparkline-svg"
                viewBox={`0 0 ${sparkWidth} ${sparkHeight}`}
                preserveAspectRatio="none"
                aria-label="Rolling audio signal history"
              >
                <line
                  x1="0"
                  y1={threshY}
                  x2={sparkWidth}
                  y2={threshY}
                  stroke="rgba(244, 63, 94, 0.45)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
                {dropAreaPoints && (
                  <polygon
                    points={dropAreaPoints}
                    fill="rgba(244, 63, 94, 0.18)"
                  />
                )}
                {bassCoords.length >= 2 && (
                  <polyline
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="1.4"
                    points={toPolyline(bassCoords)}
                  />
                )}
                {punchCoords.length >= 2 && (
                  <polyline
                    fill="none"
                    stroke="#fbbf24"
                    strokeWidth="1.3"
                    points={toPolyline(punchCoords)}
                  />
                )}
                {dropCoords.length >= 2 && (
                  <polyline
                    fill="none"
                    stroke="#f43f5e"
                    strokeWidth="1.8"
                    points={toPolyline(dropCoords)}
                  />
                )}
              </svg>
            )}
            <div className="th-sparkline-legend">
              <span className="th-legend-item">
                <i style={{ backgroundColor: '#f43f5e' }} /> DROP
              </span>
              <span className="th-legend-item">
                <i style={{ backgroundColor: '#38bdf8' }} /> BASS
              </span>
              <span className="th-legend-item">
                <i style={{ backgroundColor: '#fbbf24' }} /> PUNCH
              </span>
              <span className="th-legend-thresh">--- {dropThresholdPct}% WORK</span>
            </div>
          </div>
        </div>

        <SpotifyPlayer />
          </>
        )}
      </div>

      {/* Full-Width Bottom Ride Intensity Log across the entire screen */}
      <div className="telemetry-bottom-timeline">
        <div className="telemetry-bottom-timeline-track">
          {timelineHistory.length === 0 ? (
            <div className="th-timeline-empty-wide" />
          ) : (
            timelineHistory.map((lvl, idx) => (
              <div
                key={idx}
                className="th-timeline-bar-wide"
                style={{
                  height: `${Math.max(12, lvl * 10)}%`,
                  backgroundColor:
                    lvl <= 3 ? '#3b82f6' : lvl <= 7 ? '#fbbf24' : '#ef4444',
                }}
                title={`Intensity ${lvl}/10`}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
};

export default TelemetryHud;
