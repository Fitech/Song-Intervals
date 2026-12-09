import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

export type PatternSyncStatus = 'loading' | 'synced' | 'saving' | 'offline';

// Types
export interface IntensityEvent {
    level: number;
}

export interface MessageEvent {
    text: string;
    key: string;
}

export interface PatternEvent {
    timestamp: number; // Time from song start (ms)
    type: 'intensity' | 'message';
    data: IntensityEvent | MessageEvent;
}

export interface PatternVersion {
    id: string;
    label: string;
    events: PatternEvent[];
    recordedAt: number;
}

export interface SongPattern {
    trackId: string;
    trackName: string;
    artistName: string;
    duration: number;
    events: PatternEvent[]; // Active version's events
    recordedAt: number;
    playCount: number;
    versions?: PatternVersion[];
    activeVersionId?: string;
}

export interface PatternLibrary {
    version: string;
    songs: Record<string, SongPattern>;
    defaultPattern: PatternEvent[];
}

interface PatternContextType {
    isRecording: boolean;
    patternLibrary: PatternLibrary;
    currentSongPattern: SongPattern | null;
    startRecording: (trackId: string, trackName: string, artistName: string, duration: number) => void;
    stopRecording: () => void;
    saveAndStartNew: (trackId: string, trackName: string, artistName: string, duration: number) => void;
    recordEvent: (event: PatternEvent) => void;
    getPatternForTrack: (trackId: string) => SongPattern | null;
    getDefaultPattern: () => PatternEvent[];
    selectPatternVersion: (trackId: string, versionId: string) => void;
    deletePatternVersion: (trackId: string, versionId: string) => void;
    exportLibrary: () => void;
    importLibrary: (json: string) => boolean;
    deletePattern: (trackId: string) => void;
    syncStatus: PatternSyncStatus;
    isModalOpen: boolean;
    setModalOpen: (open: boolean) => void;
}

const STORAGE_KEY = 'workout_pattern_library';

const defaultLibrary: PatternLibrary = {
    version: '1.0',
    songs: {},
    defaultPattern: [
        // Warm-up phase
        { timestamp: 0, type: 'intensity', data: { level: 2 } },
        { timestamp: 15000, type: 'intensity', data: { level: 3 } },

        // Build-up phase
        { timestamp: 30000, type: 'intensity', data: { level: 4 } },
        { timestamp: 45000, type: 'intensity', data: { level: 6 } },

        // First high intensity push
        { timestamp: 65000, type: 'intensity', data: { level: 8 } },
        { timestamp: 70000, type: 'message', data: { text: 'KEEP GOING!', key: 'k' } },

        // Recovery phase
        { timestamp: 90000, type: 'intensity', data: { level: 3 } },
        { timestamp: 95000, type: 'message', data: { text: 'RECOVER', key: 'ArrowDown' } },

        // Build-up to second push
        { timestamp: 120000, type: 'intensity', data: { level: 5 } },
        { timestamp: 135000, type: 'intensity', data: { level: 7 } },

        // Second high intensity push (peak)
        { timestamp: 155000, type: 'intensity', data: { level: 10 } },
        { timestamp: 160000, type: 'message', data: { text: '🔥 BURN 🔥', key: 'f' } },

        // Final recovery and cool down
        { timestamp: 180000, type: 'intensity', data: { level: 3 } },
        { timestamp: 210000, type: 'intensity', data: { level: 2 } },
        { timestamp: 240000, type: 'intensity', data: { level: 1 } },
    ]
};

const PatternContext = createContext<PatternContextType | null>(null);

export const usePattern = () => {
    const context = useContext(PatternContext);
    if (!context) {
        throw new Error('usePattern must be used within PatternProvider');
    }
    return context;
};

interface PatternProviderProps {
    children: ReactNode;
}

/**
 * Helper that appends a newly recorded take as a new version on an existing song
 * (or creates the first version if none exist yet), keeping previous recordings safe.
 */
function mergeRecordedSongVersion(
    existing: SongPattern | undefined,
    newRecording: SongPattern
): SongPattern {
    const sortedEvents = [...newRecording.events].sort((a, b) => a.timestamp - b.timestamp);

    // Build prior versions list (migrating legacy single-version songs automatically)
    const priorVersions: PatternVersion[] = existing
        ? existing.versions && existing.versions.length > 0
            ? existing.versions
            : [
                  {
                      id: `v1-${existing.recordedAt || Date.now() - 1000}`,
                      label: 'v1 (Original)',
                      events: existing.events,
                      recordedAt: existing.recordedAt || Date.now() - 1000,
                  },
              ]
        : [];

    const nextNumber = priorVersions.length + 1;
    const newVersionId = `v${nextNumber}-${newRecording.recordedAt}`;
    const newVersion: PatternVersion = {
        id: newVersionId,
        label: nextNumber === 1 ? 'v1 (Original)' : `v${nextNumber}`,
        events: sortedEvents,
        recordedAt: newRecording.recordedAt,
    };

    const allVersions = [...priorVersions, newVersion];

    return {
        ...newRecording,
        events: sortedEvents,
        versions: allVersions,
        activeVersionId: newVersionId,
    };
}

function mergeLibraries(
    serverLib: PatternLibrary,
    localLib: PatternLibrary
): { merged: PatternLibrary; localHadExtra: boolean } {
    const songs: Record<string, SongPattern> = { ...(serverLib.songs || {}) };
    let localHadExtra = false;

    for (const [trackId, localSong] of Object.entries(localLib.songs || {})) {
        const serverSong = songs[trackId];
        if (!serverSong) {
            songs[trackId] = localSong;
            localHadExtra = true;
            continue;
        }
        const serverVersions = serverSong.versions?.length || 1;
        const localVersions = localSong.versions?.length || 1;
        if (
            localVersions > serverVersions ||
            (localVersions === serverVersions &&
                (localSong.recordedAt || 0) > (serverSong.recordedAt || 0))
        ) {
            songs[trackId] = localSong;
            localHadExtra = true;
        }
    }

    const defaultPattern =
        serverLib.defaultPattern && serverLib.defaultPattern.length > 0
            ? serverLib.defaultPattern
            : localLib.defaultPattern && localLib.defaultPattern.length > 0
                ? localLib.defaultPattern
                : defaultLibrary.defaultPattern;

    return {
        merged: {
            version: serverLib.version || localLib.version || '1.0',
            songs,
            defaultPattern,
        },
        localHadExtra,
    };
}

export const PatternProvider: React.FC<PatternProviderProps> = ({ children }) => {
    const [patternLibrary, setPatternLibrary] = useState<PatternLibrary>(() => {
        try {
            const stored = localStorage.getItem(STORAGE_KEY);
            if (stored) {
                const parsed = JSON.parse(stored) as PatternLibrary;
                return {
                    version: parsed.version || '1.0',
                    songs: parsed.songs || {},
                    defaultPattern:
                        parsed.defaultPattern && parsed.defaultPattern.length > 0
                            ? parsed.defaultPattern
                            : defaultLibrary.defaultPattern,
                };
            }
        } catch (e) {
            console.error('Failed to load pattern library:', e);
        }
        return defaultLibrary;
    });

    const [isRecording, setIsRecording] = useState(false);
    const [currentSongPattern, setCurrentSongPattern] = useState<SongPattern | null>(null);
    const [isModalOpen, setModalOpen] = useState(false);
    const [syncStatus, setSyncStatus] = useState<PatternSyncStatus>('loading');

    const patternLibraryRef = useRef<PatternLibrary>(patternLibrary);
    const pendingServerSaveRef = useRef(false);

    useEffect(() => {
        patternLibraryRef.current = patternLibrary;
    }, [patternLibrary]);

    const persistToServer = useCallback(async (lib: PatternLibrary) => {
        setSyncStatus('saving');
        try {
            const res = await fetch('/api/patterns', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(lib),
            });
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            setSyncStatus('synced');
        } catch (err) {
            console.error('Failed to sync pattern library to server:', err);
            setSyncStatus('offline');
        }
    }, []);

    // Hydrate from server on mount (merging any local-only patterns safely)
    useEffect(() => {
        let cancelled = false;

        const hydrateFromServer = async () => {
            try {
                const res = await fetch('/api/patterns');
                if (!res.ok) {
                    throw new Error(`HTTP ${res.status}`);
                }
                const data = (await res.json()) as { library: PatternLibrary | null };
                if (cancelled) return;

                const localLib = patternLibraryRef.current;
                if (data.library && data.library.songs) {
                    const { merged, localHadExtra } = mergeLibraries(data.library, localLib);
                    setPatternLibrary(merged);
                    if (localHadExtra) {
                        await persistToServer(merged);
                    } else {
                        setSyncStatus('synced');
                    }
                } else if (Object.keys(localLib.songs).length > 0) {
                    await persistToServer(localLib);
                } else {
                    setSyncStatus('synced');
                }
            } catch (err) {
                console.error('Failed to load pattern library from server:', err);
                if (!cancelled) {
                    setSyncStatus('offline');
                }
            }
        };

        hydrateFromServer();
        return () => {
            cancelled = true;
        };
    }, [persistToServer]);

    const updatePatternLibrary = useCallback(
        (updater: PatternLibrary | ((prev: PatternLibrary) => PatternLibrary)) => {
            pendingServerSaveRef.current = true;
            setPatternLibrary(updater);
        },
        []
    );

    useEffect(() => {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(patternLibrary));
        } catch (e) {
            console.error('Failed to save pattern library to localStorage:', e);
        }

        if (pendingServerSaveRef.current) {
            pendingServerSaveRef.current = false;
            persistToServer(patternLibrary);
        }
    }, [patternLibrary, persistToServer]);

    const startRecording = useCallback((trackId: string, trackName: string, artistName: string, duration: number) => {
        setIsRecording(true);
        setCurrentSongPattern({
            trackId,
            trackName,
            artistName,
            duration,
            events: [],
            recordedAt: Date.now(),
            playCount: 0
        });
        console.log(`Started recording: ${trackName}`);
    }, []);

    const stopRecording = useCallback(() => {
        if (currentSongPattern && currentSongPattern.events.length > 0) {
            updatePatternLibrary(prev => {
                const existing = prev.songs[currentSongPattern.trackId];
                const merged = mergeRecordedSongVersion(existing, currentSongPattern);
                return {
                    ...prev,
                    songs: {
                        ...prev.songs,
                        [currentSongPattern.trackId]: merged
                    }
                };
            });
            console.log(`Saved pattern for: ${currentSongPattern.trackName} (${currentSongPattern.events.length} events)`);
        }
        setIsRecording(false);
        setCurrentSongPattern(null);
    }, [currentSongPattern, updatePatternLibrary]);

    const saveAndStartNew = useCallback((trackId: string, trackName: string, artistName: string, duration: number) => {
        if (currentSongPattern && currentSongPattern.events.length > 0) {
            updatePatternLibrary(prev => {
                const existing = prev.songs[currentSongPattern.trackId];
                const merged = mergeRecordedSongVersion(existing, currentSongPattern);
                return {
                    ...prev,
                    songs: {
                        ...prev.songs,
                        [currentSongPattern.trackId]: merged
                    }
                };
            });
            console.log(`Auto-saved pattern for: ${currentSongPattern.trackName} (${currentSongPattern.events.length} events)`);
        }

        setCurrentSongPattern({
            trackId,
            trackName,
            artistName,
            duration,
            events: [],
            recordedAt: Date.now(),
            playCount: 0
        });
        console.log(`Started recording new track: ${trackName}`);
    }, [currentSongPattern, updatePatternLibrary]);

    const recordEvent = useCallback((event: PatternEvent) => {
        if (!isRecording || !currentSongPattern) return;

        setCurrentSongPattern(prev => {
            if (!prev) return prev;
            return {
                ...prev,
                events: [...prev.events, event]
            };
        });
    }, [isRecording, currentSongPattern]);

    const selectPatternVersion = useCallback((trackId: string, versionId: string) => {
        updatePatternLibrary(prev => {
            const song = prev.songs[trackId];
            if (!song || !song.versions) return prev;
            const targetVersion = song.versions.find(v => v.id === versionId);
            if (!targetVersion) return prev;

            return {
                ...prev,
                songs: {
                    ...prev.songs,
                    [trackId]: {
                        ...song,
                        activeVersionId: targetVersion.id,
                        events: targetVersion.events,
                        recordedAt: targetVersion.recordedAt,
                    },
                },
            };
        });
    }, [updatePatternLibrary]);

    const deletePatternVersion = useCallback((trackId: string, versionId: string) => {
        updatePatternLibrary(prev => {
            const song = prev.songs[trackId];
            if (!song || !song.versions || song.versions.length <= 1) {
                // If only 1 version exists, remove the whole song pattern
                const { [trackId]: _, ...rest } = prev.songs;
                return { ...prev, songs: rest };
            }

            const remaining = song.versions.filter(v => v.id !== versionId);
            const active =
                song.activeVersionId === versionId
                    ? remaining[remaining.length - 1]
                    : remaining.find(v => v.id === song.activeVersionId) || remaining[remaining.length - 1];

            return {
                ...prev,
                songs: {
                    ...prev.songs,
                    [trackId]: {
                        ...song,
                        versions: remaining,
                        activeVersionId: active.id,
                        events: active.events,
                        recordedAt: active.recordedAt,
                    },
                },
            };
        });
    }, [updatePatternLibrary]);

    const getPatternForTrack = useCallback((trackId: string): SongPattern | null => {
        return patternLibrary.songs[trackId] || null;
    }, [patternLibrary]);

    const getDefaultPattern = useCallback((): PatternEvent[] => {
        return patternLibrary.defaultPattern;
    }, [patternLibrary]);

    const exportLibrary = useCallback(() => {
        const json = JSON.stringify(patternLibrary, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `workout_patterns_${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
    }, [patternLibrary]);

    const importLibrary = useCallback((json: string): boolean => {
        try {
            const imported = JSON.parse(json) as PatternLibrary;
            if (imported.version && imported.songs) {
                updatePatternLibrary({
                    version: imported.version,
                    songs: imported.songs,
                    defaultPattern:
                        imported.defaultPattern && imported.defaultPattern.length > 0
                            ? imported.defaultPattern
                            : defaultLibrary.defaultPattern,
                });
                return true;
            }
        } catch (e) {
            console.error('Failed to import library:', e);
        }
        return false;
    }, [updatePatternLibrary]);

    const deletePattern = useCallback((trackId: string) => {
        updatePatternLibrary(prev => {
            const { [trackId]: _, ...rest } = prev.songs;
            return { ...prev, songs: rest };
        });
    }, [updatePatternLibrary]);

    return (
        <PatternContext.Provider
            value={{
                isRecording,
                patternLibrary,
                currentSongPattern,
                startRecording,
                stopRecording,
                saveAndStartNew,
                recordEvent,
                getPatternForTrack,
                getDefaultPattern,
                selectPatternVersion,
                deletePatternVersion,
                exportLibrary,
                importLibrary,
                deletePattern,
                syncStatus,
                isModalOpen,
                setModalOpen
            }}
        >
            {children}
        </PatternContext.Provider>
    );
};
