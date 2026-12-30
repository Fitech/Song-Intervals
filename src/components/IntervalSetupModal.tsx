import React, { useState, useEffect } from 'react';
import {
  INTERVAL_PRESETS,
  type CustomIntervalConfig,
  type IntervalWorkoutState,
} from '../hooks/useIntervalWorkout';

interface IntervalSetupModalProps {
  isOpen: boolean;
  onClose: () => void;
  workout: IntervalWorkoutState;
}

function formatTotalMinutes(cfg: CustomIntervalConfig): string {
  if (cfg.endless) {
    return `∞ Endless (${cfg.workSec}s on / ${cfg.restSec}s off)`;
  }
  const restCount = cfg.cooldownSec > 0 ? Math.max(0, cfg.rounds - 1) : cfg.rounds;
  const totalSec =
    cfg.warmupSec +
    cfg.rounds * cfg.workSec +
    restCount * cfg.restSec +
    cfg.cooldownSec;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s total` : `${mins} min total`;
}

export const IntervalSetupModal: React.FC<IntervalSetupModalProps> = ({
  isOpen,
  onClose,
  workout,
}) => {
  const [tab, setTab] = useState<'presets' | 'custom'>('presets');
  const [draft, setDraft] = useState<CustomIntervalConfig>(workout.customConfig);

  useEffect(() => {
    if (isOpen) {
      setDraft(workout.customConfig);
    }
  }, [isOpen, workout.customConfig]);

  if (!isOpen) return null;

  const handleSelectPreset = (presetId: string) => {
    workout.startPreset(presetId);
    onClose();
  };

  const handleStartCustom = (e: React.FormEvent) => {
    e.preventDefault();
    workout.startCustom(draft);
    onClose();
  };

  const patchDraft = (patch: Partial<CustomIntervalConfig>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  return (
    <div className="snes-modal-overlay" onClick={onClose}>
      <div className="iv-modal" onClick={(e) => e.stopPropagation()}>
        <div className="snes-modal-header">
          <div>
            <h3>⏱️ Standalone Interval Mode</h3>
            <p className="iv-modal-sub">
              No Spotify or app audio needed — listen to podcasts, YouTube, or your own music while intervals drive the ride.
            </p>
          </div>
          <button type="button" className="snes-modal-close" onClick={onClose}>
            ×
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="iv-modal-tabs">
          <button
            type="button"
            className={`iv-tab-btn ${tab === 'presets' ? 'iv-tab-btn--active' : ''}`}
            onClick={() => setTab('presets')}
          >
            ⚡ Quick Presets
          </button>
          <button
            type="button"
            className={`iv-tab-btn ${tab === 'custom' ? 'iv-tab-btn--active' : ''}`}
            onClick={() => setTab('custom')}
          >
            🛠️ Custom Intervals
          </button>
        </div>

        {tab === 'presets' ? (
          <div className="iv-preset-grid">
            {INTERVAL_PRESETS.map((preset) => {
              const isCurrent = workout.isActive && workout.presetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`iv-preset-card ${isCurrent ? 'iv-preset-card--active' : ''}`}
                  onClick={() => handleSelectPreset(preset.id)}
                >
                  <div className="iv-preset-top">
                    <span className="iv-preset-name">{preset.name}</span>
                    <span className="iv-preset-badge">{preset.badge}</span>
                  </div>
                  <p className="iv-preset-desc">{preset.description}</p>
                </button>
              );
            })}
          </div>
        ) : (
          <form className="iv-custom-form" onSubmit={handleStartCustom}>
            <div className="iv-custom-grid">
              <label className="iv-field">
                <span>Work Duration (sec)</span>
                <input
                  type="number"
                  min={5}
                  max={600}
                  step={5}
                  value={draft.workSec}
                  onChange={(e) => patchDraft({ workSec: Math.max(5, Number(e.target.value) || 20) })}
                />
              </label>

              <label className="iv-field">
                <span>Rest Duration (sec)</span>
                <input
                  type="number"
                  min={5}
                  max={300}
                  step={5}
                  value={draft.restSec}
                  onChange={(e) => patchDraft({ restSec: Math.max(5, Number(e.target.value) || 10) })}
                />
              </label>

              <label className="iv-field">
                <span>Work Level (6–10)</span>
                <input
                  type="number"
                  min={6}
                  max={10}
                  value={draft.workIntensity}
                  onChange={(e) =>
                    patchDraft({ workIntensity: Math.min(10, Math.max(6, Number(e.target.value) || 9)) })
                  }
                />
              </label>

              <label className="iv-field">
                <span>Rest Level (1–5)</span>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={draft.restIntensity}
                  onChange={(e) =>
                    patchDraft({ restIntensity: Math.min(5, Math.max(1, Number(e.target.value) || 2)) })
                  }
                />
              </label>

              <label className="iv-field">
                <span>Warmup (sec)</span>
                <input
                  type="number"
                  min={0}
                  max={600}
                  step={15}
                  value={draft.warmupSec}
                  onChange={(e) => patchDraft({ warmupSec: Math.max(0, Number(e.target.value) || 0) })}
                />
              </label>

              <label className="iv-field">
                <span>Cooldown (sec)</span>
                <input
                  type="number"
                  min={0}
                  max={600}
                  step={15}
                  disabled={draft.endless}
                  value={draft.endless ? 0 : draft.cooldownSec}
                  onChange={(e) => patchDraft({ cooldownSec: Math.max(0, Number(e.target.value) || 0) })}
                />
              </label>

              <label className="iv-field">
                <span>Rounds</span>
                <input
                  type="number"
                  min={1}
                  max={40}
                  disabled={draft.endless}
                  value={draft.rounds}
                  onChange={(e) =>
                    patchDraft({ rounds: Math.min(40, Math.max(1, Number(e.target.value) || 8)) })
                  }
                />
              </label>

              <label className="iv-field iv-field--checkbox">
                <span>Loop Mode</span>
                <div className="iv-check-row">
                  <input
                    type="checkbox"
                    checked={draft.endless}
                    onChange={(e) => patchDraft({ endless: e.target.checked })}
                  />
                  <span>∞ Endless Loop</span>
                </div>
              </label>
            </div>

            <div className="iv-custom-footer">
              <span className="iv-custom-summary">{formatTotalMinutes(draft)}</span>
              <button type="submit" className="iv-start-btn">
                ▶ Start Interval Workout
              </button>
            </div>
          </form>
        )}

        <div className="iv-modal-bottom">
          <button
            type="button"
            className={`th-pill ${workout.beepsEnabled ? 'th-pill--connected' : ''}`}
            onClick={workout.toggleBeeps}
          >
            {workout.beepsEnabled ? '🔔 3-2-1 Beeps: ON' : '🔕 3-2-1 Beeps: MUTED'}
          </button>

          {workout.isActive && (
            <button
              type="button"
              className="snes-reset-btn"
              onClick={() => {
                workout.exitIntervalMode();
                onClose();
              }}
            >
              Exit Interval Mode
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default IntervalSetupModal;
