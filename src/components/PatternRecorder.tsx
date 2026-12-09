import React, { useRef } from 'react';
import { usePattern } from '../context/PatternContext';
import { useSpotify } from '../context/SpotifyContext';

export const PatternRecorder: React.FC = () => {
    const {
        isRecording,
        isModalOpen,
        setModalOpen,
        patternLibrary,
        selectPatternVersion,
        deletePatternVersion,
        exportLibrary,
        importLibrary,
        deletePattern,
        syncStatus,
        stopRecording
    } = usePattern();

    const { currentTrack, position, duration } = useSpotify();
    const fileInputRef = useRef<HTMLInputElement>(null);

    const formatTime = (ms: number) => {
        const seconds = Math.floor(ms / 1000);
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins}:${secs.toString().padStart(2, '0')}`;
    };

    const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (event) => {
            const json = event.target?.result as string;
            if (importLibrary(json)) {
                alert('Library imported successfully!');
            } else {
                alert('Failed to import library. Invalid format.');
            }
        };
        reader.readAsText(file);
    };

    const songCount = Object.keys(patternLibrary.songs).length;
    const activeTrackPattern = currentTrack ? patternLibrary.songs[currentTrack.id] : null;
    const activeVersionLabel = activeTrackPattern?.versions?.find(
        (v) => v.id === activeTrackPattern.activeVersionId
    )?.label;

    return (
        <>
            {/* Top-Right Status Pill + Indicator Dot */}
            <button
                onClick={() => setModalOpen(!isModalOpen)}
                className="pattern-indicator-btn"
                title={isRecording ? 'Recording... (click to manage)' : 'Pattern Manager (Press R to record)'}
            >
                <span
                    className="pattern-indicator-dot"
                    style={{
                        background: isRecording
                            ? '#ef4444'
                            : activeTrackPattern
                              ? '#10b981'
                              : 'rgba(148, 163, 184, 0.6)',
                        boxShadow: isRecording
                            ? '0 0 8px rgba(239, 68, 68, 0.8)'
                            : activeTrackPattern
                              ? '0 0 8px rgba(16, 185, 129, 0.6)'
                              : 'none',
                    }}
                />
                <span className="pattern-indicator-label">
                    {isRecording
                        ? 'REC'
                        : activeTrackPattern
                          ? `Saved${activeVersionLabel ? ` · ${activeVersionLabel}` : ''}`
                          : 'Patterns'}
                </span>
            </button>

            {/* Modal */}
            {isModalOpen && (
                <div className="pattern-modal-overlay" onClick={() => setModalOpen(false)}>
                    <div className="pattern-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="pattern-modal-header">
                            <h3>Pattern Manager</h3>
                            <button onClick={() => setModalOpen(false)} className="pattern-modal-close">×</button>
                        </div>

                        {/* Current Status */}
                        <div className="pattern-status">
                            {isRecording ? (
                                <>
                                    <span className="pattern-status-dot pattern-status-dot--recording" />
                                    <span>Recording: {currentTrack?.name || 'Unknown'}</span>
                                    <span className="pattern-status-time">
                                        {formatTime(position)} / {formatTime(duration)}
                                    </span>
                                </>
                            ) : (
                                <>
                                    <span className="pattern-status-dot" />
                                    <span>
                                        {activeTrackPattern
                                            ? `Playing saved pattern (${activeTrackPattern.events.length} events)`
                                            : 'Ready to record (re-recording saves a new version)'}
                                    </span>
                                </>
                            )}
                        </div>

                        <p className="pattern-hint">
                            Press &apos;R&apos; to {isRecording ? 'stop & save new version' : 'start recording'}
                        </p>

                        {isRecording && (
                            <button onClick={stopRecording} className="pattern-btn pattern-btn--stop">
                                Stop Recording &amp; Save Version
                            </button>
                        )}

                        {/* Library Stats */}
                        <div className="pattern-library-info" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span>{songCount} song{songCount !== 1 ? 's' : ''} recorded</span>
                            <span style={{ fontSize: '11px', color: syncStatus === 'synced' ? '#34d399' : syncStatus === 'offline' ? '#fbbf24' : '#94a3b8' }}>
                                {syncStatus === 'synced'
                                    ? '● Synced to server'
                                    : syncStatus === 'saving'
                                      ? 'Saving to server...'
                                      : syncStatus === 'loading'
                                        ? 'Loading from server...'
                                        : '● Local only (server offline)'}
                            </span>
                        </div>

                        {/* Song List with Version Selector */}
                        {songCount > 0 && (
                            <div className="pattern-song-list">
                                {Object.values(patternLibrary.songs).map((pattern) => {
                                    const versions = pattern.versions || [];
                                    return (
                                        <div key={pattern.trackId} className="pattern-song-item-card">
                                            <div className="pattern-song-item">
                                                <div className="pattern-song-info">
                                                    <span className="pattern-song-name">{pattern.trackName}</span>
                                                    <span className="pattern-song-artist">{pattern.artistName}</span>
                                                    <span className="pattern-song-events">
                                                        {pattern.events.length} events
                                                        {versions.length > 1 ? ` · ${versions.length} versions` : ''}
                                                    </span>
                                                </div>
                                                <button
                                                    onClick={() => deletePattern(pattern.trackId)}
                                                    className="pattern-song-delete"
                                                    title="Delete all versions of this song"
                                                >
                                                    ×
                                                </button>
                                            </div>

                                            {/* Version Selector Pills when song has saved versions */}
                                            {versions.length > 0 && (
                                                <div className="pattern-version-list">
                                                    {versions.map((ver) => {
                                                        const isActive =
                                                            pattern.activeVersionId === ver.id ||
                                                            (!pattern.activeVersionId && ver === versions[versions.length - 1]);
                                                        return (
                                                            <div
                                                                key={ver.id}
                                                                className={`pattern-version-pill ${isActive ? 'active' : ''}`}
                                                            >
                                                                <button
                                                                    onClick={() =>
                                                                        selectPatternVersion(pattern.trackId, ver.id)
                                                                    }
                                                                    className="pattern-version-select"
                                                                    title={`Use ${ver.label} (${ver.events.length} events)`}
                                                                >
                                                                    {ver.label} ({ver.events.length})
                                                                </button>
                                                                {versions.length > 1 && (
                                                                    <button
                                                                        onClick={() =>
                                                                            deletePatternVersion(pattern.trackId, ver.id)
                                                                        }
                                                                        className="pattern-version-remove"
                                                                        title={`Delete ${ver.label}`}
                                                                    >
                                                                        ×
                                                                    </button>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {/* Export/Import */}
                        <div className="pattern-actions">
                            <button onClick={exportLibrary} className="pattern-btn" disabled={songCount === 0}>
                                Export Library
                            </button>
                            <button onClick={() => fileInputRef.current?.click()} className="pattern-btn">
                                Import Library
                            </button>
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept=".json"
                                onChange={handleImport}
                                style={{ display: 'none' }}
                            />
                        </div>
                    </div>
                </div>
            )}
        </>
    );
};

export default PatternRecorder;
