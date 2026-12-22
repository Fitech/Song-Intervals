import type React from 'react';
import type { HrZoneInfo } from '../hooks/useBluetoothSensors';
import type { AudioFrame, AudioMetrics } from '../hooks/useAudioAnalyzer';

export type ThemeId = 'neon-road' | 'mountain-biker';

export interface UpcomingIntensityPoint {
  /** Milliseconds from now (<= 0 means active at current moment, > 0 means upcoming) */
  offsetMs: number;
  /** Target intensity level (1-10) */
  level: number;
}

export interface ThemeSceneProps {
  intensity: number;
  dominantColor: [number, number, number] | null;
  rpm: number;
  speed: number;
  hr: number;
  hrZone: HrZoneInfo;
  audioMetrics: AudioMetrics;
  sampleAudioFrame: () => AudioFrame;
  upcomingPattern: UpcomingIntensityPoint[];
  isPlaying: boolean;
}

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  shortLabel: string;
  icon: string;
  description: string;
  /** Whether App renders the global ParticleExplosion & WorkModeSpinners overlays */
  useGlobalEffects: boolean;
  component: React.ComponentType<ThemeSceneProps>;
}
