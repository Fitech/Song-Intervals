import { useCallback, useEffect, useRef, useState } from 'react';

export type GamepadActionId =
  | 'intensityUp'
  | 'intensityDown'
  | 'presetWarmup'
  | 'presetTempo'
  | 'presetWork'
  | 'presetMax'
  | 'prevTrack'
  | 'nextTrack'
  | 'toggleRecord'
  | 'playPause'
  | 'bannerBurn'
  | 'bannerRecover'
  | 'cycleTheme';

export interface GamepadActionMeta {
  id: GamepadActionId;
  label: string;
  shortFeedback: string;
}

export const GAMEPAD_ACTIONS: GamepadActionMeta[] = [
  { id: 'intensityUp', label: 'Intensity +1', shortFeedback: '+1' },
  { id: 'intensityDown', label: 'Intensity -1', shortFeedback: '-1' },
  { id: 'presetWarmup', label: 'Level 2 (Warmup)', shortFeedback: 'Lv 2' },
  { id: 'presetTempo', label: 'Level 5 (Tempo)', shortFeedback: 'Lv 5' },
  { id: 'presetWork', label: 'Level 8 (Hard Work)', shortFeedback: 'Lv 8' },
  { id: 'presetMax', label: 'Level 10 (Max Sprint)', shortFeedback: 'Lv 10' },
  { id: 'toggleRecord', label: 'Start/Stop Recording', shortFeedback: 'Rec' },
  { id: 'playPause', label: 'Play/Pause Spotify', shortFeedback: 'Play/Pause' },
  { id: 'prevTrack', label: 'Previous Track', shortFeedback: 'Prev' },
  { id: 'nextTrack', label: 'Next Track', shortFeedback: 'Next' },
  { id: 'bannerBurn', label: '🔥 BURN 🔥 Banner', shortFeedback: 'BURN' },
  { id: 'bannerRecover', label: 'RECOVER Banner', shortFeedback: 'RECOVER' },
  { id: 'cycleTheme', label: 'Switch Visual Theme', shortFeedback: 'Theme' },
];

export const DEFAULT_GAMEPAD_BINDINGS: Record<GamepadActionId, string> = {
  intensityUp: 'DPAD_UP',
  intensityDown: 'DPAD_DOWN',
  presetWarmup: 'BTN_0',
  presetTempo: 'BTN_2',
  presetWork: 'BTN_3',
  presetMax: 'BTN_1',
  prevTrack: 'BTN_4',
  nextTrack: 'BTN_5',
  toggleRecord: 'BTN_8',
  playPause: 'BTN_9',
  bannerBurn: 'DPAD_RIGHT',
  bannerRecover: 'DPAD_LEFT',
  cycleTheme: '',
};

const STORAGE_KEY = 'snes_gamepad_bindings_v1';

const TOKEN_LABELS: Record<string, string> = {
  DPAD_UP: 'D-Pad Up',
  DPAD_DOWN: 'D-Pad Down',
  DPAD_LEFT: 'D-Pad Left',
  DPAD_RIGHT: 'D-Pad Right',
  BTN_0: 'B (Btn 0)',
  BTN_1: 'A (Btn 1)',
  BTN_2: 'Y (Btn 2)',
  BTN_3: 'X (Btn 3)',
  BTN_4: 'L Bumper (Btn 4)',
  BTN_5: 'R Bumper (Btn 5)',
  BTN_8: 'Select (Btn 8)',
  BTN_9: 'Start (Btn 9)',
};

const SHORT_TOKEN_LABELS: Record<string, string> = {
  DPAD_UP: 'D-Pad Up',
  DPAD_DOWN: 'D-Pad Down',
  DPAD_LEFT: 'D-Pad Left',
  DPAD_RIGHT: 'D-Pad Right',
  BTN_0: 'B',
  BTN_1: 'A',
  BTN_2: 'Y',
  BTN_3: 'X',
  BTN_4: 'L',
  BTN_5: 'R',
  BTN_8: 'Select',
  BTN_9: 'Start',
};

export function formatGamepadToken(token: string): string {
  if (!token) {
    return 'Unbound';
  }
  if (TOKEN_LABELS[token]) {
    return TOKEN_LABELS[token];
  }
  if (token.startsWith('BTN_')) {
    return `Button ${token.slice(4)}`;
  }
  return token;
}

function formatShortToken(token: string): string {
  if (SHORT_TOKEN_LABELS[token]) {
    return SHORT_TOKEN_LABELS[token];
  }
  if (token.startsWith('BTN_')) {
    return `Btn ${token.slice(4)}`;
  }
  return token;
}

function loadBindings(): Record<GamepadActionId, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_GAMEPAD_BINDINGS };
    const parsed = JSON.parse(raw) as Partial<Record<GamepadActionId, unknown>>;
    const merged: Record<GamepadActionId, string> = { ...DEFAULT_GAMEPAD_BINDINGS };
    for (const meta of GAMEPAD_ACTIONS) {
      const val = parsed[meta.id];
      if (typeof val === 'string' && val.length > 0) {
        merged[meta.id] = val;
      }
    }
    return merged;
  } catch {
    return { ...DEFAULT_GAMEPAD_BINDINGS };
  }
}

function saveBindings(bindings: Record<GamepadActionId, string>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function readNormalizedTokens(gp: Gamepad): Set<string> {
  const tokens = new Set<string>();
  const axisX = gp.axes[0] ?? 0;
  const axisY = gp.axes[1] ?? 0;

  if (axisY < -0.5 || gp.buttons[12]?.pressed) tokens.add('DPAD_UP');
  if (axisY > 0.5 || gp.buttons[13]?.pressed) tokens.add('DPAD_DOWN');
  if (axisX < -0.5 || gp.buttons[14]?.pressed) tokens.add('DPAD_LEFT');
  if (axisX > 0.5 || gp.buttons[15]?.pressed) tokens.add('DPAD_RIGHT');

  for (let i = 0; i <= 11; i++) {
    if (gp.buttons[i]?.pressed) {
      tokens.add(`BTN_${i}`);
    }
  }

  return tokens;
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

export type GamepadActionHandlers = Record<GamepadActionId, () => void>;

export interface GamepadControllerState {
  isConnected: boolean;
  controllerName: string | null;
  activeTokens: string[];
  lastTriggeredLabel: string | null;
  bindings: Record<GamepadActionId, string>;
  listeningAction: GamepadActionId | null;
  setListeningAction: (action: GamepadActionId | null) => void;
  resetBindings: () => void;
}

export function useGamepadController(
  handlers: GamepadActionHandlers
): GamepadControllerState {
  const [isConnected, setIsConnected] = useState(false);
  const [controllerName, setControllerName] = useState<string | null>(null);
  const [activeTokens, setActiveTokens] = useState<string[]>([]);
  const [lastTriggeredLabel, setLastTriggeredLabel] = useState<string | null>(null);
  const [bindings, setBindings] = useState<Record<GamepadActionId, string>>(loadBindings);
  const [listeningAction, setListeningAction] = useState<GamepadActionId | null>(null);

  const handlersRef = useRef(handlers);
  const bindingsRef = useRef(bindings);
  const listeningActionRef = useRef(listeningAction);
  const prevTokensRef = useRef<Set<string>>(new Set());
  const isConnectedRef = useRef(isConnected);
  const controllerNameRef = useRef(controllerName);

  useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  useEffect(() => {
    bindingsRef.current = bindings;
  }, [bindings]);

  useEffect(() => {
    listeningActionRef.current = listeningAction;
  }, [listeningAction]);

  useEffect(() => {
    isConnectedRef.current = isConnected;
  }, [isConnected]);

  useEffect(() => {
    controllerNameRef.current = controllerName;
  }, [controllerName]);

  const resetBindings = useCallback(() => {
    const defaults = { ...DEFAULT_GAMEPAD_BINDINGS };
    setBindings(defaults);
    saveBindings(defaults);
    setListeningAction(null);
  }, []);

  useEffect(() => {
    let rafId = 0;

    const syncConnectionInfo = (pads: Gamepad[]) => {
      const nextConnected = pads.length > 0;
      const nextName = pads[0]?.id ?? null;

      if (nextConnected !== isConnectedRef.current) {
        isConnectedRef.current = nextConnected;
        setIsConnected(nextConnected);
      }
      if (nextName !== controllerNameRef.current) {
        controllerNameRef.current = nextName;
        setControllerName(nextName);
      }
    };

    const poll = () => {
      const rawPads =
        typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
      const connectedPads: Gamepad[] = [];
      for (let i = 0; i < rawPads.length; i++) {
        const pad = rawPads[i];
        if (pad && pad.connected) {
          connectedPads.push(pad);
        }
      }

      syncConnectionInfo(connectedPads);

      const currentTokens = new Set<string>();
      for (const pad of connectedPads) {
        for (const token of readNormalizedTokens(pad)) {
          currentTokens.add(token);
        }
      }

      const prevTokens = prevTokensRef.current;
      if (!setsEqual(currentTokens, prevTokens)) {
        const risingTokens: string[] = [];
        for (const token of currentTokens) {
          if (!prevTokens.has(token)) {
            risingTokens.push(token);
          }
        }

        prevTokensRef.current = currentTokens;
        setActiveTokens(Array.from(currentTokens));

        if (risingTokens.length > 0) {
          const targetAction = listeningActionRef.current;
          if (targetAction) {
            const newToken = risingTokens[0];
            const updated = {
              ...bindingsRef.current,
              [targetAction]: newToken,
            };
            bindingsRef.current = updated;
            setBindings(updated);
            saveBindings(updated);
            listeningActionRef.current = null;
            setListeningAction(null);
          } else {
            for (const token of risingTokens) {
              for (const meta of GAMEPAD_ACTIONS) {
                if (bindingsRef.current[meta.id] && bindingsRef.current[meta.id] === token) {
                  handlersRef.current[meta.id]();
                  setLastTriggeredLabel(
                    `${formatShortToken(token)} → ${meta.shortFeedback}`
                  );
                }
              }
            }
          }
        }
      }

      rafId = window.requestAnimationFrame(poll);
    };

    const handleConnectEvent = () => {
      const rawPads =
        typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
      const connectedPads: Gamepad[] = [];
      for (let i = 0; i < rawPads.length; i++) {
        const pad = rawPads[i];
        if (pad && pad.connected) {
          connectedPads.push(pad);
        }
      }
      syncConnectionInfo(connectedPads);
    };

    window.addEventListener('gamepadconnected', handleConnectEvent);
    window.addEventListener('gamepaddisconnected', handleConnectEvent);
    rafId = window.requestAnimationFrame(poll);

    return () => {
      window.removeEventListener('gamepadconnected', handleConnectEvent);
      window.removeEventListener('gamepaddisconnected', handleConnectEvent);
      window.cancelAnimationFrame(rafId);
    };
  }, []);

  return {
    isConnected,
    controllerName,
    activeTokens,
    lastTriggeredLabel,
    bindings,
    listeningAction,
    setListeningAction,
    resetBindings,
  };
}
