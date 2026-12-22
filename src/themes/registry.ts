import RoadScene from '../components/RoadScene';
import MountainBikerScene from '../components/themes/MountainBikerScene';
import type { ThemeDefinition, ThemeId } from './types';

export const THEME_STORAGE_KEY = 'song_intervals_active_theme_v1';

export const THEMES: ThemeDefinition[] = [
  {
    id: 'neon-road',
    name: 'Neon Highway 3D',
    shortLabel: 'Neon 3D',
    icon: '🛣️',
    description: 'Classic 3D synthwave highway with bouncing intensity bars',
    useGlobalEffects: true,
    component: RoadScene,
  },
  {
    id: 'mountain-biker',
    name: 'Mountain Trail 2D',
    shortLabel: 'Trail 2D',
    icon: '🚵',
    description: 'Retro Terraria-style 2D sidescroller — climb hills on high intensity, bomb descents on recovery',
    useGlobalEffects: false,
    component: MountainBikerScene,
  },
];

export const DEFAULT_THEME_ID: ThemeId = 'neon-road';

export function getThemeById(id: ThemeId): ThemeDefinition {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

export function loadSavedThemeId(): ThemeId {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved && THEMES.some((t) => t.id === saved)) {
      return saved as ThemeId;
    }
  } catch {
    // Ignore storage access errors
  }
  return DEFAULT_THEME_ID;
}

export function saveThemeId(id: ThemeId): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, id);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function getNextThemeId(currentId: ThemeId): ThemeId {
  const idx = THEMES.findIndex((t) => t.id === currentId);
  const nextIdx = (idx + 1) % THEMES.length;
  return THEMES[nextIdx].id;
}
