import { useState, useEffect, useRef, useCallback, useMemo } from 'react';

const UINT16_MAX = 65536;
const UINT32_MAX = 4294967296;
const TICKS_PER_SECOND = 1024;
const COAST_TIMEOUT_MS = 2500;
const MAX_VALID_RPM = 230;
const MAX_VALID_MPH = 65;
const DEFAULT_WHEEL_CIRCUMFERENCE_M = 2.105; // 700x25c wheel circumference in meters
const INITIAL_GATT_ATTEMPTS = 4;
const RECONNECT_GATT_ATTEMPTS = 2;
const GATT_OP_TIMEOUT_MS = 12000;
const RECONNECT_OP_TIMEOUT_MS = 6500;

// Serialize GATT connect/discovery operations so Linux BlueZ doesn't get concurrent Connect() calls
let gattQueue: Promise<unknown> = Promise.resolve();
function runSerializedGatt<T>(fn: () => Promise<T>): Promise<T> {
  const next = gattQueue.then(fn, fn);
  gattQueue = next.catch(() => {});
  return next;
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(Object.assign(new Error(`${label} timed out after ${ms}ms`), { name: 'TimeoutError' }));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function isRetryableGattError(err: any, device: any): boolean {
  if (!device?.gatt?.connected) return true;
  if (err?.name === 'NetworkError' || err?.name === 'TimeoutError') return true;
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('gatt') ||
    msg.includes('disconnected') ||
    msg.includes('not connected') ||
    msg.includes('operation failed') ||
    msg.includes('timed out')
  );
}

interface GattSubscribeOptions {
  device: any;
  serviceUuid: string;
  characteristicUuid: string;
  onValue: (event: any) => void;
  maxAttempts: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  isCancelled: () => boolean;
}

async function connectAndSubscribeGatt({
  device,
  serviceUuid,
  characteristicUuid,
  onValue,
  maxAttempts,
  baseDelayMs = 350,
  timeoutMs = GATT_OP_TIMEOUT_MS,
  isCancelled,
}: GattSubscribeOptions): Promise<{ characteristic: any }> {
  let lastError: any = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (isCancelled()) {
      throw Object.assign(new Error('Connection cancelled'), { name: 'AbortError' });
    }

    if (attempt > 1) {
      await sleep(baseDelayMs * attempt);
      if (isCancelled()) {
        throw Object.assign(new Error('Connection cancelled'), { name: 'AbortError' });
      }
    }

    let attachedCharacteristic: any = null;

    try {
      const result = await runSerializedGatt(async () => {
        if (isCancelled()) {
          throw Object.assign(new Error('Connection cancelled'), { name: 'AbortError' });
        }

        // Force a clean disconnect before retries to clear any stuck BlueZ/Windows state
        if (attempt > 1) {
          try {
            device?.gatt?.disconnect();
            await sleep(250);
          } catch {
            // ignore disconnect errors
          }
        }

        const server = await withTimeout<any>(
          device.gatt.connect(),
          timeoutMs,
          'GATT connect'
        );
        // Give BLE stack (Windows / Linux BlueZ) a brief moment to settle service discovery
        await sleep(200);

        if (isCancelled()) {
          try {
            device?.gatt?.disconnect();
          } catch {
            // ignore
          }
          throw Object.assign(new Error('Connection cancelled'), { name: 'AbortError' });
        }

        if (!server.connected) {
          throw new Error('GATT Server is disconnected.');
        }

        const service = await withTimeout<any>(
          server.getPrimaryService(serviceUuid),
          timeoutMs,
          'GATT service discovery'
        );
        const characteristic = await withTimeout<any>(
          service.getCharacteristic(characteristicUuid),
          timeoutMs,
          'GATT characteristic lookup'
        );

        characteristic.addEventListener('characteristicvaluechanged', onValue);
        attachedCharacteristic = characteristic;

        await withTimeout<any>(
          characteristic.startNotifications(),
          timeoutMs,
          'GATT startNotifications'
        );
        return { characteristic };
      });

      return result;
    } catch (err: any) {
      if (attachedCharacteristic) {
        try {
          attachedCharacteristic.removeEventListener('characteristicvaluechanged', onValue);
        } catch {
          // ignore listener cleanup errors
        }
      }

      // Unconditionally disconnect on failure/timeout so BlueZ aborts any pending D-Bus Connect()
      try {
        device?.gatt?.disconnect();
      } catch {
        // ignore disconnect errors
      }

      lastError = err;
      if (err?.name === 'AbortError' || isCancelled()) {
        throw err;
      }

      if (attempt < maxAttempts && isRetryableGattError(err, device)) {
        await sleep(300);
        continue;
      }

      throw err;
    }
  }

  throw lastError || new Error('GATT connection failed');
}

export interface HrZoneInfo {
  zone: number;
  name: string;
  color: string;
  textColor: string;
  minPct: number;
  maxPct: number;
  pctMax: number;
  normalized: number;
}

export const HR_ZONES = [
  { zone: 1, name: 'Recovery', color: '#60a5fa', textColor: '#040711', minPct: 0, maxPct: 0.6 },
  { zone: 2, name: 'Endurance', color: '#34d399', textColor: '#040711', minPct: 0.6, maxPct: 0.7 },
  { zone: 3, name: 'Tempo', color: '#fde047', textColor: '#040711', minPct: 0.7, maxPct: 0.8 },
  { zone: 4, name: 'Threshold', color: '#fb923c', textColor: '#040711', minPct: 0.8, maxPct: 0.9 },
  { zone: 5, name: 'Redline', color: '#f87171', textColor: '#040711', minPct: 0.9, maxPct: 1.2 },
];

export interface CscSample {
  hasWheelData: boolean;
  hasCrankData: boolean;
  wheelRevolutions: number | null;
  lastWheelEventTime: number | null;
  crankRevolutions: number | null;
  lastCrankEventTime: number | null;
}

export function parseCscMeasurement(dataView: DataView): CscSample | null {
  if (!dataView || dataView.byteLength < 1) return null;

  const flags = dataView.getUint8(0);
  const hasWheelData = (flags & 0x01) !== 0;
  const hasCrankData = (flags & 0x02) !== 0;

  let offset = 1;
  let wheelRevolutions: number | null = null;
  let lastWheelEventTime: number | null = null;
  let crankRevolutions: number | null = null;
  let lastCrankEventTime: number | null = null;

  if (hasWheelData) {
    if (dataView.byteLength < offset + 6) return null;
    wheelRevolutions = dataView.getUint32(offset, true);
    lastWheelEventTime = dataView.getUint16(offset + 4, true);
    offset += 6;
  }

  if (hasCrankData) {
    if (dataView.byteLength < offset + 4) return null;
    crankRevolutions = dataView.getUint16(offset, true);
    lastCrankEventTime = dataView.getUint16(offset + 2, true);
  }

  return {
    hasWheelData,
    hasCrankData,
    wheelRevolutions,
    lastWheelEventTime,
    crankRevolutions,
    lastCrankEventTime,
  };
}

export function calculateCadenceRpm(prev: CscSample, curr: CscSample): number | null {
  if (
    curr.crankRevolutions === null ||
    curr.lastCrankEventTime === null ||
    prev.crankRevolutions === null ||
    prev.lastCrankEventTime === null
  ) {
    return null;
  }

  const deltaRevs = (curr.crankRevolutions - prev.crankRevolutions + UINT16_MAX) % UINT16_MAX;
  const deltaTicks = (curr.lastCrankEventTime - prev.lastCrankEventTime + UINT16_MAX) % UINT16_MAX;

  if (deltaRevs === 0 || deltaTicks === 0) return null;

  const deltaSeconds = deltaTicks / TICKS_PER_SECOND;
  const rawRpm = (deltaRevs / deltaSeconds) * 60;

  if (!Number.isFinite(rawRpm) || rawRpm < 0 || rawRpm > MAX_VALID_RPM) {
    return null;
  }

  return rawRpm;
}

export function calculateWheelSpeedMph(
  prev: CscSample,
  curr: CscSample,
  wheelCircumferenceM = DEFAULT_WHEEL_CIRCUMFERENCE_M
): { mph: number; deltaMiles: number } | null {
  if (
    curr.wheelRevolutions === null ||
    curr.lastWheelEventTime === null ||
    prev.wheelRevolutions === null ||
    prev.lastWheelEventTime === null
  ) {
    return null;
  }

  const deltaRevs = (curr.wheelRevolutions - prev.wheelRevolutions + UINT32_MAX) % UINT32_MAX;
  const deltaTicks = (curr.lastWheelEventTime - prev.lastWheelEventTime + UINT16_MAX) % UINT16_MAX;

  if (deltaRevs === 0 || deltaTicks === 0) return null;

  const deltaSeconds = deltaTicks / TICKS_PER_SECOND;
  const distanceMeters = deltaRevs * wheelCircumferenceM;
  const mph = (distanceMeters / deltaSeconds) * 2.23693629;

  if (!Number.isFinite(mph) || mph < 0 || mph > MAX_VALID_MPH) {
    return null;
  }

  return {
    mph,
    deltaMiles: distanceMeters / 1609.344,
  };
}

export function parseHeartRateMeasurement(dataView: DataView): number | null {
  if (!dataView || dataView.byteLength < 2) return null;
  const flags = dataView.getUint8(0);
  const is16Bit = (flags & 0x01) !== 0;

  if (is16Bit) {
    if (dataView.byteLength < 3) return null;
    return dataView.getUint16(1, true);
  }
  return dataView.getUint8(1);
}

export function getHeartRateZone(hr: number, maxHr = 167): HrZoneInfo {
  if (!hr || hr <= 0 || !maxHr || maxHr <= 0) {
    return {
      zone: 0,
      name: 'Idle',
      color: '#334155',
      textColor: '#e2e8f0',
      minPct: 0,
      maxPct: 0,
      pctMax: 0,
      normalized: 0,
    };
  }

  const pct = hr / maxHr;
  const pctMax = Math.round(pct * 100);
  const normalized = Math.max(0, Math.min(1, (pct - 0.45) / 0.55));

  for (let i = HR_ZONES.length - 1; i >= 0; i--) {
    if (pct >= HR_ZONES[i].minPct) {
      return { ...HR_ZONES[i], pctMax, normalized };
    }
  }

  return { ...HR_ZONES[0], pctMax, normalized };
}

export function calculateAutoIntensity(
  rpm: number,
  hrZone: number,
  combinedBassPct: number
): number {
  if (rpm <= 5 && hrZone <= 1) {
    return 1;
  }

  let rpmScore = 1;
  if (rpm > 0) {
    rpmScore = 1 + ((rpm - 45) / (115 - 45)) * 8.2;
    rpmScore = Math.max(1, Math.min(9.8, rpmScore));
  }

  let blended = rpmScore;
  if (hrZone > 0 && rpm > 0) {
    const zoneScore = Math.min(10, Math.max(1, hrZone * 1.9));
    blended = rpmScore * 0.72 + zoneScore * 0.28;
  } else if (hrZone > 0 && rpm === 0) {
    blended = Math.max(1, hrZone * 1.6);
  }

  if (rpm >= 75 && combinedBassPct >= 50) {
    const bassBoost = ((combinedBassPct - 50) / 50) * 1.15;
    blended += bassBoost;
  }

  return Math.max(1, Math.min(10, Math.round(blended)));
}

export type SensorStatus = 'disconnected' | 'connecting' | 'connected';
export type DemoPreset = 'intervalWave' | 'cruise' | 'tempo' | 'dropSprint';

interface BridgeSnapshot {
  bridgeOnline: boolean;
  cadenceStatus: SensorStatus;
  speedStatus: SensorStatus;
  hrStatus: SensorStatus;
  cadenceDevice: string | null;
  speedDevice: string | null;
  hrDevice: string | null;
  rpm: number;
  speedMph: number;
  distanceMiles: number;
  hr: number;
}

const EMPTY_BRIDGE_SNAPSHOT: BridgeSnapshot = {
  bridgeOnline: false,
  cadenceStatus: 'disconnected',
  speedStatus: 'disconnected',
  hrStatus: 'disconnected',
  cadenceDevice: null,
  speedDevice: null,
  hrDevice: null,
  rpm: 0,
  speedMph: 0,
  distanceMiles: 0,
  hr: 0,
};

export function useBluetoothSensors(maxHr = 167, speedFactor = 0.28) {
  const [cadenceStatus, setCadenceStatus] = useState<SensorStatus>('disconnected');
  const [speedStatus, setSpeedStatus] = useState<SensorStatus>('disconnected');
  const [hrStatus, setHrStatus] = useState<SensorStatus>('disconnected');
  const [sensorError, setSensorError] = useState<string | null>(null);
  const [bridge, setBridge] = useState<BridgeSnapshot>(EMPTY_BRIDGE_SNAPSHOT);

  const [rpm, setRpm] = useState(0);
  const [sensorSpeedMph, setSensorSpeedMph] = useState(0);
  const [distanceMiles, setDistanceMiles] = useState(0);
  const [hr, setHr] = useState(0);
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [demoPreset, setDemoPreset] = useState<DemoPreset>('intervalWave');

  const cadenceDeviceRef = useRef<any>(null);
  const speedDeviceRef = useRef<any>(null);
  const hrDeviceRef = useRef<any>(null);
  const cadenceCleanupRef = useRef<(() => void) | null>(null);
  const speedCleanupRef = useRef<(() => void) | null>(null);
  const hrCleanupRef = useRef<(() => void) | null>(null);
  const cadenceSessionRef = useRef(0);
  const speedSessionRef = useRef(0);
  const hrSessionRef = useRef(0);
  const prevCscSampleRef = useRef<CscSample | null>(null);
  const prevSpeedSampleRef = useRef<CscSample | null>(null);
  const lastCrankMovementTimeRef = useRef(0);
  const lastWheelMovementTimeRef = useRef(0);
  const smoothedRpmRef = useRef(0);
  const smoothedSpeedRef = useRef(0);

  const nav = navigator as any;
  const isBluetoothSupported = typeof navigator !== 'undefined' && Boolean(nav.bluetooth);

  const teardownCadenceConnection = useCallback((disconnectDevice = false) => {
    if (cadenceCleanupRef.current) {
      cadenceCleanupRef.current();
      cadenceCleanupRef.current = null;
    }
    if (disconnectDevice && cadenceDeviceRef.current?.gatt?.connected) {
      try {
        cadenceDeviceRef.current.gatt.disconnect();
      } catch {
        // ignore disconnect errors
      }
    }
  }, []);

  const teardownSpeedConnection = useCallback((disconnectDevice = false) => {
    if (speedCleanupRef.current) {
      speedCleanupRef.current();
      speedCleanupRef.current = null;
    }
    if (disconnectDevice && speedDeviceRef.current?.gatt?.connected) {
      try {
        speedDeviceRef.current.gatt.disconnect();
      } catch {
        // ignore disconnect errors
      }
    }
  }, []);

  const teardownHrConnection = useCallback((disconnectDevice = false) => {
    if (hrCleanupRef.current) {
      hrCleanupRef.current();
      hrCleanupRef.current = null;
    }
    if (disconnectDevice && hrDeviceRef.current?.gatt?.connected) {
      try {
        hrDeviceRef.current.gatt.disconnect();
      } catch {
        // ignore disconnect errors
      }
    }
  }, []);

  const disconnectCadence = useCallback(() => {
    cadenceSessionRef.current++;
    teardownCadenceConnection(true);
    prevCscSampleRef.current = null;
    smoothedRpmRef.current = 0;
    setRpm(0);
    setCadenceStatus('disconnected');
    setSensorError(null);
  }, [teardownCadenceConnection]);

  const disconnectSpeed = useCallback(() => {
    speedSessionRef.current++;
    teardownSpeedConnection(true);
    prevSpeedSampleRef.current = null;
    smoothedSpeedRef.current = 0;
    setSensorSpeedMph(0);
    setSpeedStatus('disconnected');
    setSensorError(null);
  }, [teardownSpeedConnection]);

  const disconnectHeartRate = useCallback(() => {
    hrSessionRef.current++;
    teardownHrConnection(true);
    setHr(0);
    setHrStatus('disconnected');
    setSensorError(null);
  }, [teardownHrConnection]);

  const resetAllSensors = useCallback(async () => {
    cadenceSessionRef.current++;
    speedSessionRef.current++;
    hrSessionRef.current++;
    teardownCadenceConnection(true);
    teardownSpeedConnection(true);
    teardownHrConnection(true);
    cadenceDeviceRef.current = null;
    speedDeviceRef.current = null;
    hrDeviceRef.current = null;
    prevCscSampleRef.current = null;
    prevSpeedSampleRef.current = null;
    smoothedRpmRef.current = 0;
    smoothedSpeedRef.current = 0;
    setRpm(0);
    setSensorSpeedMph(0);
    setDistanceMiles(0);
    setHr(0);
    setCadenceStatus('disconnected');
    setSpeedStatus('disconnected');
    setHrStatus('disconnected');
    setIsDemoMode(false);
    setSensorError(null);

    // Also ask the optional local BLE bridge (if running on Ubuntu host) to disconnect & rescan
    fetch('/api/sensors/bridge/reset', { method: 'POST' }).catch(() => {});

    // Also disconnect any cached/stale Web Bluetooth devices Chrome is still holding
    if (isBluetoothSupported && typeof nav.bluetooth.getDevices === 'function') {
      try {
        const knownDevices = await nav.bluetooth.getDevices();
        for (const dev of knownDevices) {
          if (dev?.gatt?.connected) {
            try {
              dev.gatt.disconnect();
            } catch {
              // ignore individual disconnect errors
            }
          }
        }
      } catch {
        // ignore getDevices errors
      }
    }
  }, [
    isBluetoothSupported,
    nav,
    teardownCadenceConnection,
    teardownSpeedConnection,
    teardownHrConnection,
  ]);

  const connectCadence = useCallback(async () => {
    if (!isBluetoothSupported) {
      setSensorError('Web Bluetooth requires Chrome or Edge on desktop.');
      return;
    }

    let device: any;
    try {
      setSensorError(null);
      device = await nav.bluetooth.requestDevice({
        filters: [{ services: ['cycling_speed_and_cadence'] }],
      });
    } catch (err: any) {
      if (err?.name !== 'NotFoundError') {
        setSensorError(err?.message || 'Cadence connection failed');
      }
      return;
    }

    const sessionId = ++cadenceSessionRef.current;
    const isCancelled = () => cadenceSessionRef.current !== sessionId;

    try {
      setCadenceStatus('connecting');

      // Clean up any previous cadence listeners (and disconnect if switching devices)
      teardownCadenceConnection(cadenceDeviceRef.current && cadenceDeviceRef.current !== device);
      cadenceDeviceRef.current = device;
      prevCscSampleRef.current = null;

      const handleCscValue = (event: any) => {
        if (isCancelled()) return;
        const parsed = parseCscMeasurement(event.target.value);
        if (!parsed) return;

        const now = Date.now();
        const prev = prevCscSampleRef.current;

        if (parsed.hasCrankData) {
          if (prev) {
            const calculatedRpm = calculateCadenceRpm(prev, parsed);
            if (calculatedRpm !== null) {
              lastCrankMovementTimeRef.current = now;
              const prevSmooth = smoothedRpmRef.current;
              const nextSmooth =
                prevSmooth === 0 ? calculatedRpm : prevSmooth * 0.45 + calculatedRpm * 0.55;
              smoothedRpmRef.current = nextSmooth;
              setRpm(Math.round(nextSmooth));
            }
          } else {
            lastCrankMovementTimeRef.current = now;
          }
        }

        // If a speed or combo sensor is picked here, still populate live speed
        if (parsed.hasWheelData && !speedDeviceRef.current) {
          if (prev) {
            const wheelCalc = calculateWheelSpeedMph(prev, parsed);
            if (wheelCalc !== null) {
              lastWheelMovementTimeRef.current = now;
              const prevSmooth = smoothedSpeedRef.current;
              const nextSmooth =
                prevSmooth === 0 ? wheelCalc.mph : prevSmooth * 0.4 + wheelCalc.mph * 0.6;
              smoothedSpeedRef.current = nextSmooth;
              setSensorSpeedMph(Number(nextSmooth.toFixed(1)));
              setDistanceMiles((d) => d + wheelCalc.deltaMiles);
            }
          } else {
            lastWheelMovementTimeRef.current = now;
          }
        }

        prevCscSampleRef.current = parsed;
      };

      const subscribeAndMonitor = async (
        maxAttempts: number,
        baseDelayMs: number,
        timeoutMs = GATT_OP_TIMEOUT_MS
      ) => {
        const { characteristic } = await connectAndSubscribeGatt({
          device,
          serviceUuid: 'cycling_speed_and_cadence',
          characteristicUuid: 'csc_measurement',
          onValue: handleCscValue,
          maxAttempts,
          baseDelayMs,
          timeoutMs,
          isCancelled,
        });

        if (isCancelled()) {
          characteristic.removeEventListener('characteristicvaluechanged', handleCscValue);
          return;
        }

        const handleDisconnected = async () => {
          device.removeEventListener('gattserverdisconnected', handleDisconnected);
          try {
            characteristic.removeEventListener('characteristicvaluechanged', handleCscValue);
          } catch {
            // ignore cleanup errors
          }

          if (isCancelled()) return;

          setRpm(0);
          smoothedRpmRef.current = 0;
          prevCscSampleRef.current = null;
          setCadenceStatus('connecting');

          try {
            await subscribeAndMonitor(RECONNECT_GATT_ATTEMPTS, 600, RECONNECT_OP_TIMEOUT_MS);
          } catch {
            if (!isCancelled()) {
              setCadenceStatus('disconnected');
            }
          }
        };

        device.addEventListener('gattserverdisconnected', handleDisconnected);
        cadenceCleanupRef.current = () => {
          device.removeEventListener('gattserverdisconnected', handleDisconnected);
          try {
            characteristic.removeEventListener('characteristicvaluechanged', handleCscValue);
          } catch {
            // ignore cleanup errors
          }
        };

        setIsDemoMode(false);
        setSensorError(null);
        setCadenceStatus('connected');
      };

      await subscribeAndMonitor(INITIAL_GATT_ATTEMPTS, 350);
    } catch (err: any) {
      if (isCancelled() || err?.name === 'AbortError') return;
      setCadenceStatus('disconnected');
      if (err?.name !== 'NotFoundError') {
        const rawMsg = String(err?.message || 'Cadence connection failed');
        if (rawMsg.toLowerCase().includes('gatt server is disconnected')) {
          setSensorError(
            'Cadence sensor dropped connection while pairing. Spin the pedals to wake it, close other apps using it (e.g. phone/Zwift), and try again.'
          );
        } else {
          setSensorError(rawMsg);
        }
      }
    }
  }, [isBluetoothSupported, nav, teardownCadenceConnection]);

  const connectSpeed = useCallback(async () => {
    if (!isBluetoothSupported) {
      setSensorError('Web Bluetooth requires Chrome or Edge on desktop.');
      return;
    }

    let device: any;
    try {
      setSensorError(null);
      device = await nav.bluetooth.requestDevice({
        filters: [{ services: ['cycling_speed_and_cadence'] }],
      });
    } catch (err: any) {
      if (err?.name !== 'NotFoundError') {
        setSensorError(err?.message || 'Speed sensor connection failed');
      }
      return;
    }

    const sessionId = ++speedSessionRef.current;
    const isCancelled = () => speedSessionRef.current !== sessionId;

    try {
      setSpeedStatus('connecting');

      teardownSpeedConnection(speedDeviceRef.current && speedDeviceRef.current !== device);
      speedDeviceRef.current = device;
      prevSpeedSampleRef.current = null;

      const handleSpeedValue = (event: any) => {
        if (isCancelled()) return;
        const parsed = parseCscMeasurement(event.target.value);
        if (!parsed) return;

        const now = Date.now();
        const prev = prevSpeedSampleRef.current;

        if (parsed.hasWheelData) {
          if (prev) {
            const wheelCalc = calculateWheelSpeedMph(prev, parsed);
            if (wheelCalc !== null) {
              lastWheelMovementTimeRef.current = now;
              const prevSmooth = smoothedSpeedRef.current;
              const nextSmooth =
                prevSmooth === 0 ? wheelCalc.mph : prevSmooth * 0.4 + wheelCalc.mph * 0.6;
              smoothedSpeedRef.current = nextSmooth;
              setSensorSpeedMph(Number(nextSmooth.toFixed(1)));
              setDistanceMiles((d) => d + wheelCalc.deltaMiles);
            }
          } else {
            lastWheelMovementTimeRef.current = now;
          }
        }

        // If a combo sensor also reports crank data, populate RPM too
        if (parsed.hasCrankData && !cadenceDeviceRef.current) {
          if (prev) {
            const calculatedRpm = calculateCadenceRpm(prev, parsed);
            if (calculatedRpm !== null) {
              lastCrankMovementTimeRef.current = now;
              const prevSmooth = smoothedRpmRef.current;
              const nextSmooth =
                prevSmooth === 0 ? calculatedRpm : prevSmooth * 0.45 + calculatedRpm * 0.55;
              smoothedRpmRef.current = nextSmooth;
              setRpm(Math.round(nextSmooth));
            }
          } else {
            lastCrankMovementTimeRef.current = now;
          }
        }

        prevSpeedSampleRef.current = parsed;
      };

      const subscribeAndMonitor = async (
        maxAttempts: number,
        baseDelayMs: number,
        timeoutMs = GATT_OP_TIMEOUT_MS
      ) => {
        const { characteristic } = await connectAndSubscribeGatt({
          device,
          serviceUuid: 'cycling_speed_and_cadence',
          characteristicUuid: 'csc_measurement',
          onValue: handleSpeedValue,
          maxAttempts,
          baseDelayMs,
          timeoutMs,
          isCancelled,
        });

        if (isCancelled()) {
          characteristic.removeEventListener('characteristicvaluechanged', handleSpeedValue);
          return;
        }

        const handleDisconnected = async () => {
          device.removeEventListener('gattserverdisconnected', handleDisconnected);
          try {
            characteristic.removeEventListener('characteristicvaluechanged', handleSpeedValue);
          } catch {
            // ignore cleanup errors
          }

          if (isCancelled()) return;

          setSensorSpeedMph(0);
          smoothedSpeedRef.current = 0;
          prevSpeedSampleRef.current = null;
          setSpeedStatus('connecting');

          try {
            await subscribeAndMonitor(RECONNECT_GATT_ATTEMPTS, 600, RECONNECT_OP_TIMEOUT_MS);
          } catch {
            if (!isCancelled()) {
              setSpeedStatus('disconnected');
            }
          }
        };

        device.addEventListener('gattserverdisconnected', handleDisconnected);
        speedCleanupRef.current = () => {
          device.removeEventListener('gattserverdisconnected', handleDisconnected);
          try {
            characteristic.removeEventListener('characteristicvaluechanged', handleSpeedValue);
          } catch {
            // ignore cleanup errors
          }
        };

        setIsDemoMode(false);
        setSensorError(null);
        setSpeedStatus('connected');
      };

      await subscribeAndMonitor(INITIAL_GATT_ATTEMPTS, 350);
    } catch (err: any) {
      if (isCancelled() || err?.name === 'AbortError') return;
      setSpeedStatus('disconnected');
      if (err?.name !== 'NotFoundError') {
        const rawMsg = String(err?.message || 'Speed sensor connection failed');
        if (rawMsg.toLowerCase().includes('gatt server is disconnected')) {
          setSensorError(
            'Speed sensor dropped connection while pairing. Spin the wheel to wake it and try again.'
          );
        } else {
          setSensorError(rawMsg);
        }
      }
    }
  }, [isBluetoothSupported, nav, teardownSpeedConnection]);

  const connectHeartRate = useCallback(async () => {
    if (!isBluetoothSupported) {
      setSensorError('Web Bluetooth requires Chrome or Edge on desktop.');
      return;
    }

    let device: any;
    try {
      setSensorError(null);
      device = await nav.bluetooth.requestDevice({
        filters: [
          { services: ['heart_rate'] },
          { namePrefix: 'Forerunner' },
          { namePrefix: 'FR' },
          { namePrefix: 'GARMIN' },
          { namePrefix: 'Garmin' },
          { namePrefix: 'HRM' },
          { namePrefix: 'TICKR' },
          { namePrefix: 'Wahoo' },
          { namePrefix: 'Polar' },
          { namePrefix: 'COOSPO' },
          { namePrefix: 'Magene' },
        ],
        optionalServices: ['heart_rate'],
      });
    } catch (err: any) {
      if (err?.name !== 'NotFoundError') {
        setSensorError(err?.message || 'HR connection failed');
      }
      return;
    }

    const sessionId = ++hrSessionRef.current;
    const isCancelled = () => hrSessionRef.current !== sessionId;

    try {
      setHrStatus('connecting');

      teardownHrConnection(hrDeviceRef.current && hrDeviceRef.current !== device);
      hrDeviceRef.current = device;

      const handleHrValue = (event: any) => {
        if (isCancelled()) return;
        const bpm = parseHeartRateMeasurement(event.target.value);
        if (bpm !== null && bpm > 0) {
          setHr(bpm);
        }
      };

      const subscribeAndMonitor = async (
        maxAttempts: number,
        baseDelayMs: number,
        timeoutMs = GATT_OP_TIMEOUT_MS
      ) => {
        const { characteristic } = await connectAndSubscribeGatt({
          device,
          serviceUuid: 'heart_rate',
          characteristicUuid: 'heart_rate_measurement',
          onValue: handleHrValue,
          maxAttempts,
          baseDelayMs,
          timeoutMs,
          isCancelled,
        });

        if (isCancelled()) {
          characteristic.removeEventListener('characteristicvaluechanged', handleHrValue);
          return;
        }

        const handleDisconnected = async () => {
          device.removeEventListener('gattserverdisconnected', handleDisconnected);
          try {
            characteristic.removeEventListener('characteristicvaluechanged', handleHrValue);
          } catch {
            // ignore cleanup errors
          }

          if (isCancelled()) return;

          setHr(0);
          setHrStatus('connecting');

          try {
            await subscribeAndMonitor(RECONNECT_GATT_ATTEMPTS, 600, RECONNECT_OP_TIMEOUT_MS);
          } catch {
            if (!isCancelled()) {
              setHrStatus('disconnected');
            }
          }
        };

        device.addEventListener('gattserverdisconnected', handleDisconnected);
        hrCleanupRef.current = () => {
          device.removeEventListener('gattserverdisconnected', handleDisconnected);
          try {
            characteristic.removeEventListener('characteristicvaluechanged', handleHrValue);
          } catch {
            // ignore cleanup errors
          }
        };

        setIsDemoMode(false);
        setSensorError(null);
        setHrStatus('connected');
      };

      await subscribeAndMonitor(INITIAL_GATT_ATTEMPTS, 350);
    } catch (err: any) {
      if (isCancelled() || err?.name === 'AbortError') return;
      setHrStatus('disconnected');
      const rawMsg = String(err?.message || 'HR connection failed');
      if (err?.name === 'NotFoundError') {
        setSensorError(
          `Connected to ${device?.name || 'device'}, but Heart Rate service (0x180D) is not active. Turn on Broadcast Heart Rate on your watch/sensor and try again.`
        );
      } else if (rawMsg.toLowerCase().includes('gatt server is disconnected')) {
        setSensorError(
          'HR sensor dropped connection while pairing. Make sure Broadcast HR is active and no other device holds the connection, then try again.'
        );
      } else {
        setSensorError(rawMsg);
      }
    }
  }, [isBluetoothSupported, nav, teardownHrConnection]);

  // Clean up BLE listeners and connections on unmount or page navigation/reload
  useEffect(() => {
    const handlePageExit = () => {
      cadenceSessionRef.current++;
      speedSessionRef.current++;
      hrSessionRef.current++;
      teardownCadenceConnection(true);
      teardownSpeedConnection(true);
      teardownHrConnection(true);
    };

    window.addEventListener('pagehide', handlePageExit);
    window.addEventListener('beforeunload', handlePageExit);

    return () => {
      window.removeEventListener('pagehide', handlePageExit);
      window.removeEventListener('beforeunload', handlePageExit);
      handlePageExit();
    };
  }, [teardownCadenceConnection, teardownSpeedConnection, teardownHrConnection]);

  // Subscribe to optional local BLE bridge SSE feed (silent no-op when no local bridge runs)
  useEffect(() => {
    if (typeof EventSource === 'undefined') return undefined;

    const es = new EventSource('/api/sensors/stream');
    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as BridgeSnapshot;
        if (data && typeof data.bridgeOnline === 'boolean') {
          setBridge(data);
        }
      } catch {
        // ignore malformed SSE payloads
      }
    };
    es.onerror = () => {
      setBridge((prev) => (prev.bridgeOnline ? EMPTY_BRIDGE_SNAPSHOT : prev));
    };

    return () => {
      es.close();
    };
  }, []);

  // Coasting decay when pedals stop
  useEffect(() => {
    if (cadenceStatus !== 'connected' || isDemoMode) return undefined;

    const timer = setInterval(() => {
      const elapsed = Date.now() - lastCrankMovementTimeRef.current;
      if (elapsed > COAST_TIMEOUT_MS && smoothedRpmRef.current > 0) {
        const decayed = smoothedRpmRef.current < 5 ? 0 : smoothedRpmRef.current * 0.65;
        smoothedRpmRef.current = decayed;
        setRpm(Math.round(decayed));
      }
    }, 500);

    return () => clearInterval(timer);
  }, [cadenceStatus, isDemoMode]);

  // Coasting decay when wheel stops
  useEffect(() => {
    if (speedStatus !== 'connected' || isDemoMode) return undefined;

    const timer = setInterval(() => {
      const elapsed = Date.now() - lastWheelMovementTimeRef.current;
      if (elapsed > COAST_TIMEOUT_MS && smoothedSpeedRef.current > 0) {
        const decayed = smoothedSpeedRef.current < 0.8 ? 0 : smoothedSpeedRef.current * 0.65;
        smoothedSpeedRef.current = decayed;
        setSensorSpeedMph(Number(decayed.toFixed(1)));
      }
    }, 500);

    return () => clearInterval(timer);
  }, [speedStatus, isDemoMode]);

  // Demo mode simulation
  useEffect(() => {
    if (!isDemoMode) return undefined;

    const startTime = Date.now();
    const tick = () => {
      const t = (Date.now() - startTime) / 1000;
      let nextRpm = 80;
      let nextHr = 145;

      if (demoPreset === 'cruise') {
        nextRpm = Math.round(66 + Math.sin(t * 0.7) * 3);
        nextHr = Math.round(maxHr * 0.65 + Math.sin(t * 0.3) * 3);
      } else if (demoPreset === 'tempo') {
        nextRpm = Math.round(86 + Math.sin(t * 1.1) * 4);
        nextHr = Math.round(maxHr * 0.76 + Math.sin(t * 0.4) * 3);
      } else if (demoPreset === 'dropSprint') {
        nextRpm = Math.round(114 + Math.sin(t * 2.2) * 5);
        nextHr = Math.round(maxHr * 0.93 + Math.sin(t * 0.6) * 3);
      } else {
        const wave = (Math.sin(t * 0.25) + 1) / 2;
        nextRpm = Math.round(64 + wave * 52 + Math.sin(t * 1.8) * 2);
        nextHr = Math.round(maxHr * (0.58 + wave * 0.36) + Math.cos(t * 0.8) * 2);
      }

      setRpm(nextRpm);
      setHr(nextHr);
    };

    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [isDemoMode, demoPreset]);

  const toggleDemoMode = useCallback(() => {
    setIsDemoMode((prev) => {
      const next = !prev;
      if (!next && cadenceStatus !== 'connected') setRpm(0);
      if (!next && hrStatus !== 'connected') setHr(0);
      return next;
    });
  }, [cadenceStatus, hrStatus]);

  // Merge browser Web Bluetooth with optional local BLE bridge fallback
  // (Browser Web Bluetooth and Demo Mode always take precedence over the bridge)
  const useBridgeCadence =
    !isDemoMode &&
    cadenceStatus === 'disconnected' &&
    bridge.bridgeOnline &&
    bridge.cadenceStatus !== 'disconnected';
  const useBridgeSpeed =
    !isDemoMode &&
    speedStatus === 'disconnected' &&
    bridge.bridgeOnline &&
    bridge.speedStatus !== 'disconnected';
  const useBridgeHr =
    !isDemoMode &&
    hrStatus === 'disconnected' &&
    bridge.bridgeOnline &&
    bridge.hrStatus !== 'disconnected';

  const effectiveCadenceStatus = useBridgeCadence ? bridge.cadenceStatus : cadenceStatus;
  const effectiveSpeedStatus = useBridgeSpeed ? bridge.speedStatus : speedStatus;
  const effectiveHrStatus = useBridgeHr ? bridge.hrStatus : hrStatus;

  const effectiveRpm = useBridgeCadence ? Math.round(bridge.rpm) : rpm;
  const effectiveSensorSpeedMph = useBridgeSpeed ? Number(bridge.speedMph.toFixed(1)) : sensorSpeedMph;
  const effectiveDistanceMiles = useBridgeSpeed ? bridge.distanceMiles : distanceMiles;
  const effectiveHr = useBridgeHr ? Math.round(bridge.hr) : hr;

  const isSpeedFromSensor = effectiveSpeedStatus === 'connected' || effectiveSensorSpeedMph > 0;
  const speed = useMemo(
    () =>
      isSpeedFromSensor
        ? effectiveSensorSpeedMph
        : Number((effectiveRpm * speedFactor).toFixed(1)),
    [isSpeedFromSensor, effectiveSensorSpeedMph, effectiveRpm, speedFactor]
  );
  const hrZone = useMemo(() => getHeartRateZone(effectiveHr, maxHr), [effectiveHr, maxHr]);

  return {
    cadenceStatus: effectiveCadenceStatus,
    speedStatus: effectiveSpeedStatus,
    hrStatus: effectiveHrStatus,
    bridgeOnline: bridge.bridgeOnline,
    bridgeDevices: {
      cadence: bridge.cadenceDevice,
      speed: bridge.speedDevice,
      hr: bridge.hrDevice,
    },
    sensorError,
    rpm: effectiveRpm,
    speed,
    isSpeedFromSensor,
    distanceMiles: effectiveDistanceMiles,
    hr: effectiveHr,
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
  };
}
