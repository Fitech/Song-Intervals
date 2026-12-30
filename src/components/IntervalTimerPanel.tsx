import React from 'react';
import type { IntervalWorkoutState, IntervalPhaseKind } from '../hooks/useIntervalWorkout';

interface IntervalTimerPanelProps {
  workout: IntervalWorkoutState;
  onOpenSetup: () => void;
}

function formatClock(sec: number): string {
  const clamped = Math.max(0, Math.ceil(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function getPhaseColor(kind: IntervalPhaseKind | null): string {
  switch (kind) {
    case 'work':
      return '#f43f5e';
    case 'warmup':
      return '#fbbf24';
    case 'rest':
    case 'recovery':
    case 'cooldown':
    default:
      return '#38bdf8';
  }
}

export const IntervalTimerPanel: React.FC<IntervalTimerPanelProps> = ({
  workout,
  onOpenSetup,
}) => {
  const seg = workout.currentSegment;
  const phaseColor = workout.isComplete
    ? '#10b981'
    : getPhaseColor(seg?.kind ?? null);

  const segProgressPct =
    seg && seg.durationSec > 0
      ? Math.min(100, Math.max(0, (workout.segmentElapsedSec / seg.durationSec) * 100))
      : workout.isComplete
        ? 100
        : 0;

  const isFinalCountdown =
    workout.isRunning &&
    !workout.isComplete &&
    workout.segmentRemainingSec > 0 &&
    workout.segmentRemainingSec <= 3.05;

  return (
    <div
      className={`th-card iv-panel ${seg?.kind === 'work' && workout.isRunning ? 'iv-panel--work' : ''}`}
      style={{ borderColor: `${phaseColor}88` }}
    >
      {/* Header: Workout title + Presets + Exit */}
      <div className="iv-panel-header">
        <div className="iv-panel-title-wrap">
          <span className="iv-panel-kicker">⏱️ INTERVAL MODE</span>
          <span className="iv-panel-name">{workout.workoutName}</span>
        </div>
        <div className="iv-panel-header-btns">
          <button
            type="button"
            className="iv-mini-btn"
            onClick={onOpenSetup}
            title="Switch preset or edit custom intervals"
          >
            Presets
          </button>
          <button
            type="button"
            className="iv-mini-btn iv-mini-btn--close"
            onClick={workout.exitIntervalMode}
            title="Exit Interval Mode and return to Spotify / Audio mode"
          >
            ×
          </button>
        </div>
      </div>

      {/* Main Countdown + Current Phase */}
      <div className="iv-phase-row">
        <div className="iv-phase-left">
          <span
            className="iv-phase-badge"
            style={{
              backgroundColor: `${phaseColor}28`,
              borderColor: `${phaseColor}aa`,
              color: phaseColor,
            }}
          >
            {workout.isComplete
              ? '🏆 COMPLETE'
              : seg?.kind === 'work'
                ? `🔥 ${seg.label}`
                : seg?.label || 'READY'}
          </span>
          <span className="iv-phase-meta">
            {workout.isComplete
              ? `${workout.completedRounds} rounds finished`
              : workout.isEndless
                ? `Target L${seg?.intensity ?? 2} · ${workout.completedRounds} done`
                : `Target L${seg?.intensity ?? 2} · ${formatClock(workout.totalRemainingSec)} left`}
          </span>
        </div>
        <div
          className={`iv-countdown ${isFinalCountdown ? 'iv-countdown--pulse' : ''}`}
          style={{
            color: isFinalCountdown ? '#fde047' : '#ffffff',
            textShadow: `0 0 18px ${phaseColor}88`,
          }}
        >
          {workout.isComplete ? 'DONE' : formatClock(workout.segmentRemainingSec)}
        </div>
      </div>

      {/* Current Segment Progress Bar */}
      <div className="iv-seg-bar">
        <div
          className="iv-seg-bar-fill"
          style={{
            width: `${segProgressPct}%`,
            backgroundColor: phaseColor,
          }}
        />
      </div>

      {/* Next Phase Preview */}
      <div className="iv-next-row">
        {workout.isComplete ? (
          <span className="iv-next-text">Great ride! Hit Restart or pick another preset.</span>
        ) : workout.nextSegment ? (
          <>
            <span className="iv-next-label">NEXT:</span>
            <span
              className="iv-next-pill"
              style={{ color: getPhaseColor(workout.nextSegment.kind) }}
            >
              {workout.nextSegment.label} · L{workout.nextSegment.intensity} (
              {workout.nextSegment.durationSec}s)
            </span>
          </>
        ) : (
          <span className="iv-next-text">Final segment — finish strong!</span>
        )}
      </div>

      {/* Whole-Workout Segmented Overview Strip */}
      {!workout.isEndless && workout.segments.length > 0 && (
        <div className="iv-strip" aria-label="Workout intervals overview">
          {workout.segments.map((s, idx) => {
            const isPast = workout.isComplete || idx < workout.currentIndex;
            const isCurrent = !workout.isComplete && idx === workout.currentIndex;
            const col = getPhaseColor(s.kind);
            const heightPct = Math.max(24, Math.round((s.intensity / 10) * 100));
            return (
              <div
                key={s.id}
                className={`iv-strip-block ${isCurrent ? 'iv-strip-block--active' : ''}`}
                style={{
                  flexGrow: Math.max(1, s.durationSec),
                  height: `${heightPct}%`,
                  backgroundColor: col,
                  opacity: isPast ? 0.35 : isCurrent ? 1 : 0.72,
                }}
                title={`${s.label}: ${s.durationSec}s @ L${s.intensity}`}
              />
            );
          })}
        </div>
      )}

      {/* Playback Controls */}
      <div className="iv-controls">
        <button
          type="button"
          className={`iv-ctrl-btn iv-ctrl-btn--primary ${workout.isRunning ? '' : 'iv-ctrl-btn--paused'}`}
          onClick={workout.togglePause}
          title="Play / Pause interval timer (Space)"
        >
          {workout.isComplete
            ? '↺ Repeat'
            : workout.isRunning
              ? '⏸ Pause'
              : '▶ Resume'}
        </button>

        <button
          type="button"
          className="iv-ctrl-btn"
          onClick={workout.skipSegment}
          disabled={workout.isComplete}
          title="Skip to next interval"
        >
          ⏭ Skip
        </button>

        <button
          type="button"
          className="iv-ctrl-btn"
          onClick={workout.restartWorkout}
          title="Restart workout from beginning"
        >
          ↺
        </button>

        <button
          type="button"
          className={`iv-ctrl-btn ${workout.beepsEnabled ? 'iv-ctrl-btn--beeps-on' : ''}`}
          onClick={workout.toggleBeeps}
          title={
            workout.beepsEnabled
              ? 'Countdown beeps ON (click to mute for podcasts/videos)'
              : 'Countdown beeps MUTED (click to enable 3-2-1 pips)'
          }
        >
          {workout.beepsEnabled ? '🔔' : '🔕'}
        </button>
      </div>
    </div>
  );
};

export default IntervalTimerPanel;
