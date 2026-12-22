import { useEffect, useRef, useCallback, useMemo } from 'react';
import { usePattern } from '../context/PatternContext';
import type { PatternEvent } from '../context/PatternContext';
import { useSpotify } from '../context/SpotifyContext';

interface UseSongPatternProps {
    onIntensityChange: (level: number) => void;
    onMessageTrigger: (message: string) => void;
}

export const useSongPattern = ({ onIntensityChange, onMessageTrigger }: UseSongPatternProps) => {
    const { patternLibrary, getPatternForTrack, getDefaultPattern } = usePattern();
    const { currentTrack, position, isPlaying } = useSpotify();

    const lastTrackIdRef = useRef<string | null>(null);
    const lastPositionRef = useRef<number>(0);
    const lastAppliedIntensityIdxRef = useRef<number>(-1);
    const appliedMessagesRef = useRef<Set<number>>(new Set());
    const currentPatternRef = useRef<{ trackId: string; events: PatternEvent[]; isCustom: boolean } | null>(null);

    // Load or refresh pattern whenever the track OR the saved pattern library changes
    useEffect(() => {
        if (!currentTrack) {
            lastTrackIdRef.current = null;
            currentPatternRef.current = null;
            lastAppliedIntensityIdxRef.current = -1;
            appliedMessagesRef.current.clear();
            return;
        }

        const isNewTrack = currentTrack.id !== lastTrackIdRef.current;
        lastTrackIdRef.current = currentTrack.id;

        const savedPattern = getPatternForTrack(currentTrack.id);
        const rawEvents = savedPattern ? savedPattern.events : getDefaultPattern();
        const sortedEvents = [...rawEvents].sort((a, b) => a.timestamp - b.timestamp);

        currentPatternRef.current = {
            trackId: currentTrack.id,
            events: sortedEvents,
            isCustom: Boolean(savedPattern),
        };

        // Reset applied state when track changes or when a pattern is newly saved/switched
        lastAppliedIntensityIdxRef.current = -1;
        if (isNewTrack) {
            appliedMessagesRef.current.clear();
            lastPositionRef.current = 0;
        }
    }, [currentTrack, patternLibrary, getPatternForTrack, getDefaultPattern]);

    // Apply intensity and message events based on playback position
    useEffect(() => {
        if (!isPlaying || !currentPatternRef.current) return;

        // If user restarted the song or seeked backward by >1.5s, reset applied markers
        if (position < lastPositionRef.current - 1500) {
            lastAppliedIntensityIdxRef.current = -1;
            appliedMessagesRef.current.clear();
        }
        lastPositionRef.current = position;

        const { events } = currentPatternRef.current;

        // 1. Find the most recent intensity event at or before the current playback position
        let latestIntensityIdx = -1;
        for (let i = 0; i < events.length; i++) {
            const event = events[i];
            if (event.timestamp <= position) {
                if (event.type === 'intensity') {
                    latestIntensityIdx = i;
                }
                // 2. Trigger any message events within a 2.5s window (handles 1s Spotify polling jitter)
                if (
                    event.type === 'message' &&
                    !appliedMessagesRef.current.has(i) &&
                    position - event.timestamp <= 2500
                ) {
                    appliedMessagesRef.current.add(i);
                    const data = event.data as { text: string };
                    onMessageTrigger(data.text);
                }
            } else {
                break;
            }
        }

        if (
            latestIntensityIdx !== -1 &&
            latestIntensityIdx !== lastAppliedIntensityIdxRef.current
        ) {
            lastAppliedIntensityIdxRef.current = latestIntensityIdx;
            const data = events[latestIntensityIdx].data as { level: number };
            onIntensityChange(data.level);
        }
    }, [position, isPlaying, onIntensityChange, onMessageTrigger]);

    const activePatternEvents = useMemo<PatternEvent[]>(() => {
        if (!currentTrack) return [];
        const savedPattern = getPatternForTrack(currentTrack.id);
        const rawEvents = savedPattern ? savedPattern.events : getDefaultPattern();
        return [...rawEvents].sort((a, b) => a.timestamp - b.timestamp);
    }, [currentTrack, patternLibrary, getPatternForTrack, getDefaultPattern]);

    const resetAppliedEvents = useCallback(() => {
        lastAppliedIntensityIdxRef.current = -1;
        appliedMessagesRef.current.clear();
    }, []);

    return { resetAppliedEvents, activePatternEvents };
};
