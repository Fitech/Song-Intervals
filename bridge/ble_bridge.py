#!/usr/bin/env python3
"""
Native Linux BlueZ BLE Bridge for Song-Intervals.

Automatically discovers and connects to standard BLE cycling sensors directly
through Linux BlueZ (via bleak), bypassing Chrome's experimental Linux Web Bluetooth:
  - Cycling Speed & Cadence (0x1816): Wahoo Cadence/Speed, Magene S3+/S314, Garmin, etc.
  - Heart Rate (0x180D): Garmin Forerunner Broadcast HR, chest straps, etc.

Streams live telemetry to the local Song-Intervals Express server (/api/sensors/bridge).
"""

import asyncio
import json
import logging
import os
import signal
import struct
import time
import urllib.request
from dataclasses import dataclass, field
from typing import Dict, Optional, Set, Tuple

from bleak import BleakClient, BleakScanner

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [ble-bridge] %(levelname)s %(message)s",
)
log = logging.getLogger("ble-bridge")

CSC_SERVICE_UUID = "00001816-0000-1000-8000-00805f9b34fb"
CSC_MEASUREMENT_UUID = "00002a5b-0000-1000-8000-00805f9b34fb"
CSC_FEATURE_UUID = "00002a5c-0000-1000-8000-00805f9b34fb"

HR_SERVICE_UUID = "0000180d-0000-1000-8000-00805f9b34fb"
HR_MEASUREMENT_UUID = "00002a37-0000-1000-8000-00805f9b34fb"

UINT16_MAX = 65536
UINT32_MAX = 4294967296
TICKS_PER_SECOND = 1024.0
COAST_TIMEOUT_S = 2.5
MAX_VALID_RPM = 230.0
MAX_VALID_MPH = 65.0

# Multi-bike idle release thresholds (prevents a parked bike's Magene/Wahoo sensor from hogging a slot)
IDLE_BIKE_SWAP_S = 30.0        # Drop an idle CSC sensor after 30s if the other CSC role IS moving
IDLE_NEVER_MOVED_S = 45.0      # Drop a newly connected CSC sensor if it never reports motion for 45s
IDLE_GENERAL_TIMEOUT_S = 180.0 # Drop any CSC sensor after 3 min of zero motion between rides
ACTIVE_MOTION_WINDOW_S = 6.0   # Consider a role "actively moving" if it saw ticks within last 6s

SERVER_URL = os.environ.get("SONG_INTERVALS_URL", "http://127.0.0.1:3001").rstrip("/")
WHEEL_CIRCUMFERENCE_M = float(os.environ.get("WHEEL_CIRCUMFERENCE_M", "2.105"))
SCAN_SECONDS = float(os.environ.get("BLE_SCAN_SECONDS", "4.0"))
POST_INTERVAL_S = 0.25

CSC_NAME_HINTS = ("wahoo", "cadence", "speed", "magene", "coospo", "garmin", "csc", "s3+", "s314")
HR_NAME_HINTS = ("forerunner", "garmin", "hrm", "tickr", "polar", "magene", "coospo", "heart")


@dataclass
class CscSample:
    has_wheel: bool = False
    has_crank: bool = False
    wheel_revs: Optional[int] = None
    wheel_time: Optional[int] = None
    crank_revs: Optional[int] = None
    crank_time: Optional[int] = None


def parse_csc(data: bytearray) -> Optional[CscSample]:
    if not data or len(data) < 1:
        return None
    flags = data[0]
    has_wheel = bool(flags & 0x01)
    has_crank = bool(flags & 0x02)
    offset = 1
    wheel_revs = wheel_time = crank_revs = crank_time = None

    if has_wheel:
        if len(data) < offset + 6:
            return None
        wheel_revs, wheel_time = struct.unpack_from("<IH", data, offset)
        offset += 6

    if has_crank:
        if len(data) < offset + 4:
            return None
        crank_revs, crank_time = struct.unpack_from("<HH", data, offset)

    return CscSample(
        has_wheel=has_wheel,
        has_crank=has_crank,
        wheel_revs=wheel_revs,
        wheel_time=wheel_time,
        crank_revs=crank_revs,
        crank_time=crank_time,
    )


def parse_hr(data: bytearray) -> Optional[int]:
    if not data or len(data) < 2:
        return None
    flags = data[0]
    is_16bit = bool(flags & 0x01)
    if is_16bit:
        if len(data) < 3:
            return None
        return struct.unpack_from("<H", data, 1)[0]
    return data[1]


@dataclass
class ConnectedSensor:
    address: str
    name: str
    client: BleakClient
    roles: Set[str] = field(default_factory=set)  # subset of {"cadence", "speed", "hr"}
    prev_csc: Optional[CscSample] = None
    connected_at: float = field(default_factory=time.monotonic)
    last_movement_at: float = field(default_factory=time.monotonic)
    had_movement: bool = False


class BleBridge:
    def __init__(self) -> None:
        self.sensors: Dict[str, ConnectedSensor] = {}
        self.device_roles_cache: Dict[str, Set[str]] = {}
        self.cooldown_until: Dict[str, float] = {}
        self.fail_counts: Dict[str, int] = {}
        self.idle_drop_counts: Dict[str, int] = {}
        self.connecting_roles: Set[str] = set()
        self.connecting_name: Optional[str] = None
        self.last_reset_ts: int = 0
        self.stopping = False
        self.needs_dbus_restart = False

        # Live telemetry values
        self.rpm: float = 0.0
        self.speed_mph: float = 0.0
        self.distance_miles: float = 0.0
        self.hr: int = 0
        self.last_crank_ts: float = 0.0
        self.last_wheel_ts: float = 0.0

        self._dirty_event = asyncio.Event()

    def _active_role_sensor(self, role: str) -> Optional[ConnectedSensor]:
        for s in list(self.sensors.values()):
            if role in s.roles and s.client.is_connected:
                return s
        return None

    def _missing_roles(self) -> Set[str]:
        missing = set()
        for role in ("cadence", "speed", "hr"):
            if self._active_role_sensor(role) is None:
                missing.add(role)
        return missing

    def _on_csc_notification(self, address: str, _sender: int, data: bytearray) -> None:
        sensor = self.sensors.get(address)
        if not sensor:
            return
        sample = parse_csc(data)
        if not sample:
            return

        now = time.monotonic()
        prev = sensor.prev_csc
        changed = False

        if sample.has_crank:
            if "cadence" not in sensor.roles and self._active_role_sensor("cadence") is None:
                sensor.roles.add("cadence")
                self.device_roles_cache.setdefault(address, set()).add("cadence")
            if prev and prev.has_crank and prev.crank_revs is not None and prev.crank_time is not None:
                delta_revs = (sample.crank_revs - prev.crank_revs) % UINT16_MAX
                delta_ticks = (sample.crank_time - prev.crank_time) % UINT16_MAX
                if delta_revs > 0 and delta_ticks > 0:
                    raw_rpm = (delta_revs / (delta_ticks / TICKS_PER_SECOND)) * 60.0
                    if 0 <= raw_rpm <= MAX_VALID_RPM:
                        self.last_crank_ts = now
                        sensor.last_movement_at = now
                        sensor.had_movement = True
                        self.idle_drop_counts.pop(address, None)
                        self.rpm = raw_rpm if self.rpm == 0 else self.rpm * 0.45 + raw_rpm * 0.55
                        changed = True
            else:
                self.last_crank_ts = now

        if sample.has_wheel:
            if "speed" not in sensor.roles and self._active_role_sensor("speed") is None:
                sensor.roles.add("speed")
                self.device_roles_cache.setdefault(address, set()).add("speed")
            if prev and prev.has_wheel and prev.wheel_revs is not None and prev.wheel_time is not None:
                delta_revs = (sample.wheel_revs - prev.wheel_revs) % UINT32_MAX
                delta_ticks = (sample.wheel_time - prev.wheel_time) % UINT16_MAX
                if delta_revs > 0 and delta_ticks > 0:
                    dist_m = delta_revs * WHEEL_CIRCUMFERENCE_M
                    raw_mph = (dist_m / (delta_ticks / TICKS_PER_SECOND)) * 2.23693629
                    if 0 <= raw_mph <= MAX_VALID_MPH:
                        self.last_wheel_ts = now
                        sensor.last_movement_at = now
                        sensor.had_movement = True
                        self.idle_drop_counts.pop(address, None)
                        self.speed_mph = raw_mph if self.speed_mph == 0 else self.speed_mph * 0.4 + raw_mph * 0.6
                        self.distance_miles += dist_m / 1609.344
                        changed = True
            else:
                self.last_wheel_ts = now

        sensor.prev_csc = sample
        if changed:
            self._dirty_event.set()

    def _on_hr_notification(self, address: str, _sender: int, data: bytearray) -> None:
        if address not in self.sensors:
            return
        bpm = parse_hr(data)
        if bpm is not None and 25 <= bpm <= 240:
            self.hr = bpm
            self._dirty_event.set()

    def _on_disconnected(self, address: str, _client: BleakClient) -> None:
        sensor = self.sensors.pop(address, None)
        if not sensor:
            return
        log.info("Disconnected: %s (%s) roles=%s", sensor.name, address, sorted(sensor.roles))
        if "cadence" in sensor.roles and self._active_role_sensor("cadence") is None:
            self.rpm = 0.0
        if "speed" in sensor.roles and self._active_role_sensor("speed") is None:
            self.speed_mph = 0.0
        if "hr" in sensor.roles and self._active_role_sensor("hr") is None:
            self.hr = 0
        # Brief cooldown so we don't hammer a sleeping sensor immediately (preserve longer idle backoff if set)
        self.cooldown_until[address] = max(
            self.cooldown_until.get(address, 0.0),
            time.monotonic() + 3.0,
        )
        self._dirty_event.set()

    def _infer_expected_roles(
        self, address: str, name: str, adv_uuids: Set[str], missing: Set[str]
    ) -> Set[str]:
        cached = self.device_roles_cache.get(address)
        if cached:
            return cached & missing
        lname = name.lower()
        roles: Set[str] = set()
        if HR_SERVICE_UUID in adv_uuids or any(h in lname for h in ("forerunner", "hrm", "tickr", "polar", "heart")):
            if "hr" in missing:
                roles.add("hr")
        if CSC_SERVICE_UUID in adv_uuids or any(h in lname for h in CSC_NAME_HINTS):
            if "cadence" in lname and "speed" not in lname and "cadence" in missing:
                roles.add("cadence")
            elif "speed" in lname and "cadence" not in lname and "speed" in missing:
                roles.add("speed")
            else:
                roles |= missing & {"cadence", "speed"}
        return roles

    async def _check_idle_csc_sensors(self) -> None:
        """Release parked/idle CSC sensors (e.g. road bike Magene) so the active bike wins its slot."""
        now = time.monotonic()
        cad_moving = self.rpm > 0 and (now - self.last_crank_ts) < ACTIVE_MOTION_WINDOW_S
        spd_moving = self.speed_mph > 0 and (now - self.last_wheel_ts) < ACTIVE_MOTION_WINDOW_S

        for addr, sensor in list(self.sensors.items()):
            # Never auto-drop Heart Rate monitors for inactivity
            if "hr" in sensor.roles and not (sensor.roles & {"cadence", "speed"}):
                continue
            csc_roles = sensor.roles & {"cadence", "speed"}
            if not csc_roles:
                continue

            idle_for = now - sensor.last_movement_at
            other_csc_moving = (
                ("cadence" in csc_roles and "speed" not in csc_roles and spd_moving)
                or ("speed" in csc_roles and "cadence" not in csc_roles and cad_moving)
            )

            reason: Optional[str] = None
            if other_csc_moving and idle_for >= IDLE_BIKE_SWAP_S:
                reason = f"idle {idle_for:.0f}s while other bike sensor is moving"
            elif not sensor.had_movement and idle_for >= IDLE_NEVER_MOVED_S:
                reason = f"no motion for {idle_for:.0f}s since connect"
            elif idle_for >= IDLE_GENERAL_TIMEOUT_S:
                reason = f"no motion for {idle_for:.0f}s (parked bike)"

            if not reason:
                continue

            drops = self.idle_drop_counts.get(addr, 0) + 1
            self.idle_drop_counts[addr] = drops
            # Escalate cooldown when a parked sensor keeps advertising without motion (60s -> 150s -> 300s)
            cooldown = 45.0 if other_csc_moving else min(300.0, 60.0 * (2 ** (drops - 1)))
            self.cooldown_until[addr] = now + cooldown

            log.info(
                "Auto-releasing idle sensor %s (%s) roles=%s (%s); cooldown %.0fs",
                sensor.name,
                addr,
                sorted(sensor.roles),
                reason,
                cooldown,
            )
            self.sensors.pop(addr, None)
            if "cadence" in sensor.roles and self._active_role_sensor("cadence") is None:
                self.rpm = 0.0
            if "speed" in sensor.roles and self._active_role_sensor("speed") is None:
                self.speed_mph = 0.0
            self._dirty_event.set()
            try:
                if sensor.client.is_connected:
                    await sensor.client.disconnect()
            except Exception:
                pass

    async def _try_connect_device(
        self, ble_device: object, address: str, name: str, adv_uuids: Set[str], rssi: int = -100
    ) -> float:
        t_start = time.monotonic()
        if address in self.sensors:
            return 0.0
        missing = self._missing_roles()
        if not missing:
            return 0.0

        # Skip if we already learned this device's exact roles and none are missing
        cached_roles = self.device_roles_cache.get(address)
        if cached_roles and not (cached_roles & missing):
            return 0.0

        # Quick name-based pre-check when only one CSC slot is missing
        lname = name.lower()
        if CSC_SERVICE_UUID in adv_uuids and HR_SERVICE_UUID not in adv_uuids:
            if "speed" in lname and "cadence" not in lname and "speed" not in missing:
                return 0.0
            if "cadence" in lname and "speed" not in lname and "cadence" not in missing:
                return 0.0

        log.info("Connecting to %s (%s, rssi=%d)...", name, address, rssi)
        self.connecting_roles = self._infer_expected_roles(address, name, adv_uuids, missing)
        self.connecting_name = name
        self._dirty_event.set()
        # Pass the BLEDevice object directly with a 65s timeout: Wahoo RPM sensors negotiate
        # a slow coin-cell connection interval (~1s), so BlueZ 5.72 full GATT discovery can
        # legitimately take 30-45s even at -52 dBm before ServicesResolved flips to True.
        client = BleakClient(
            ble_device,
            disconnected_callback=lambda c: self._on_disconnected(address, c),
            timeout=65.0,
        )

        try:
            await client.connect()
            if not client.is_connected:
                fails = self.fail_counts.get(address, 0) + 1
                self.fail_counts[address] = fails
                backoff = min(60.0, 15.0 * (2 ** (fails - 1)))
                self.cooldown_until[address] = time.monotonic() + backoff
                return time.monotonic() - t_start

            services = client.services
            service_uuids = {s.uuid.lower() for s in services}
            assigned_roles: Set[str] = set()
            discovered_roles: Set[str] = set()

            has_csc = CSC_SERVICE_UUID in service_uuids
            has_hr = HR_SERVICE_UUID in service_uuids

            sensor = ConnectedSensor(address=address, name=name, client=client, roles=set())
            self.sensors[address] = sensor

            if has_csc:
                # Inspect CSC Feature (0x2A5C) if available to tell wheel vs crank sensor cleanly
                supports_wheel = False
                supports_crank = False
                try:
                    feat_raw = await client.read_gatt_char(CSC_FEATURE_UUID)
                    if len(feat_raw) >= 2:
                        feat_bits = struct.unpack_from("<H", feat_raw, 0)[0]
                        supports_wheel = bool(feat_bits & 0x01)
                        supports_crank = bool(feat_bits & 0x02)
                except Exception:
                    # Fallback to name hints or accept both until first packet arrives
                    if "cadence" in lname and "speed" not in lname:
                        supports_crank = True
                    elif "speed" in lname and "cadence" not in lname:
                        supports_wheel = True
                    else:
                        supports_wheel = True
                        supports_crank = True

                if supports_crank:
                    discovered_roles.add("cadence")
                    if "cadence" in missing:
                        assigned_roles.add("cadence")
                if supports_wheel:
                    discovered_roles.add("speed")
                    if "speed" in missing:
                        assigned_roles.add("speed")

                if assigned_roles & {"cadence", "speed"}:
                    await client.start_notify(
                        CSC_MEASUREMENT_UUID,
                        lambda sender, data, addr=address: self._on_csc_notification(addr, sender, data),
                    )

            if has_hr:
                discovered_roles.add("hr")
                if "hr" in missing:
                    assigned_roles.add("hr")
                    await client.start_notify(
                        HR_MEASUREMENT_UUID,
                        lambda sender, data, addr=address: self._on_hr_notification(addr, sender, data),
                    )

            if discovered_roles:
                self.device_roles_cache[address] = discovered_roles

            if not assigned_roles:
                log.info(
                    "Device %s (%s) has no needed active services (found=%s, missing=%s); disconnecting",
                    name,
                    address,
                    sorted(discovered_roles),
                    sorted(missing),
                )
                self.sensors.pop(address, None)
                await client.disconnect()
                # Longer cooldown for watches whose Broadcast HR isn't currently turned on
                self.cooldown_until[address] = time.monotonic() + (20.0 if not discovered_roles else 12.0)
                return time.monotonic() - t_start

            sensor.roles = assigned_roles
            self.fail_counts.pop(address, None)
            elapsed = time.monotonic() - t_start
            log.info("Connected %s (%s) -> roles=%s in %.1fs", name, address, sorted(assigned_roles), elapsed)
            self._dirty_event.set()
            return elapsed
        except asyncio.CancelledError:
            self.sensors.pop(address, None)
            raise
        except Exception as exc:
            log.warning("Failed to connect %s (%s): %r", name, address, exc)
            self.sensors.pop(address, None)
            try:
                if client.is_connected:
                    await client.disconnect()
            except Exception as disc_exc:
                # Only exit on actual broken D-Bus pipe (NOT TimeoutError, which is an OSError subclass in Python 3.11+)
                if isinstance(disc_exc, BrokenPipeError) or getattr(disc_exc, "errno", None) in (9, 32):
                    log.error("D-Bus socket broken (%r); exiting so systemd restarts cleanly", disc_exc)
                    self.needs_dbus_restart = True
                    self.stopping = True
                    return time.monotonic() - t_start
            if isinstance(exc, BrokenPipeError) or getattr(exc, "errno", None) in (9, 32):
                log.error("D-Bus socket broken (%r); exiting so systemd restarts cleanly", exc)
                self.needs_dbus_restart = True
                self.stopping = True
                return time.monotonic() - t_start
            fails = self.fail_counts.get(address, 0) + 1
            self.fail_counts[address] = fails
            backoff = min(60.0, 15.0 * (2 ** (fails - 1)))
            self.cooldown_until[address] = time.monotonic() + backoff
            return time.monotonic() - t_start
        finally:
            self.connecting_roles = set()
            self.connecting_name = None
            self._dirty_event.set()

    def _is_candidate(self, address: str, name: str, adv_uuids: Set[str], missing: Set[str]) -> bool:
        if address in self.sensors:
            return False
        if time.monotonic() < self.cooldown_until.get(address, 0.0):
            return False

        cached = self.device_roles_cache.get(address)
        if cached and not (cached & missing):
            return False

        want_csc = bool(missing & {"cadence", "speed"})
        want_hr = "hr" in missing

        if want_csc and CSC_SERVICE_UUID in adv_uuids:
            return True
        if want_hr and HR_SERVICE_UUID in adv_uuids:
            return True

        lname = (name or "").lower()
        if want_csc and any(h in lname for h in CSC_NAME_HINTS):
            return True
        if want_hr and any(h in lname for h in HR_NAME_HINTS):
            return True
        return False

    async def disconnect_all(self, reset_distance: bool = False) -> None:
        sensors = list(self.sensors.values())
        self.sensors.clear()
        for s in sensors:
            try:
                if s.client.is_connected:
                    await s.client.disconnect()
            except Exception:
                pass
        self.rpm = 0.0
        self.speed_mph = 0.0
        self.hr = 0
        if reset_distance:
            self.distance_miles = 0.0
        self.cooldown_until.clear()
        self.fail_counts.clear()
        self.idle_drop_counts.clear()
        self.connecting_roles = set()
        self.connecting_name = None
        self._dirty_event.set()

    def build_payload(self) -> dict:
        now = time.monotonic()
        # Apply coasting decay when pedals or wheel stop spinning
        if self.rpm > 0 and now - self.last_crank_ts > COAST_TIMEOUT_S:
            self.rpm = 0.0 if self.rpm < 5.0 else self.rpm * 0.7
        if self.speed_mph > 0 and now - self.last_wheel_ts > COAST_TIMEOUT_S:
            self.speed_mph = 0.0 if self.speed_mph < 0.8 else self.speed_mph * 0.7

        cad_s = self._active_role_sensor("cadence")
        spd_s = self._active_role_sensor("speed")
        hr_s = self._active_role_sensor("hr")

        cad_status = "connected" if cad_s else ("connecting" if "cadence" in self.connecting_roles else "disconnected")
        spd_status = "connected" if spd_s else ("connecting" if "speed" in self.connecting_roles else "disconnected")
        hr_status = "connected" if hr_s else ("connecting" if "hr" in self.connecting_roles else "disconnected")

        return {
            "cadenceStatus": cad_status,
            "speedStatus": spd_status,
            "hrStatus": hr_status,
            "cadenceDevice": cad_s.name if cad_s else (self.connecting_name if cad_status == "connecting" else None),
            "speedDevice": spd_s.name if spd_s else (self.connecting_name if spd_status == "connecting" else None),
            "hrDevice": hr_s.name if hr_s else (self.connecting_name if hr_status == "connecting" else None),
            "rpm": round(self.rpm) if cad_s else 0,
            "speedMph": round(self.speed_mph, 1) if spd_s else 0.0,
            "distanceMiles": round(self.distance_miles, 3),
            "hr": self.hr if hr_s else 0,
        }

    def _post_sync(self, payload: dict) -> Optional[int]:
        url = f"{SERVER_URL}/api/sensors/bridge"
        body = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=2.0) as resp:
            raw = resp.read().decode("utf-8")
            data = json.loads(raw) if raw else {}
            return int(data.get("resetRequestedAt", 0) or 0)

    async def publisher_loop(self) -> None:
        loop = asyncio.get_running_loop()
        last_err_log = 0.0
        while not self.stopping:
            try:
                await asyncio.wait_for(self._dirty_event.wait(), timeout=POST_INTERVAL_S)
                self._dirty_event.clear()
            except asyncio.TimeoutError:
                pass

            if self.stopping:
                break

            payload = self.build_payload()
            try:
                reset_ts = await loop.run_in_executor(None, self._post_sync, payload)
                if reset_ts and reset_ts > self.last_reset_ts:
                    if self.last_reset_ts > 0:
                        log.info("Reset requested from UI; disconnecting & rescanning all sensors")
                        await self.disconnect_all(reset_distance=True)
                    self.last_reset_ts = reset_ts
            except Exception as exc:
                now = time.monotonic()
                if now - last_err_log > 15.0:
                    log.warning("Could not post telemetry to %s: %s", SERVER_URL, exc)
                    last_err_log = now

    async def scanner_loop(self) -> None:
        while not self.stopping:
            # Always check for parked/idle bike sensors even when all roles appear filled
            await self._check_idle_csc_sensors()

            missing = self._missing_roles()
            if not missing:
                await asyncio.sleep(1.5)
                continue

            live_seen: Dict[str, Tuple[object, object]] = {}

            def on_detect(dev: object, adv: object) -> None:
                addr = getattr(dev, "address", None)
                if addr:
                    live_seen[addr] = (dev, adv)

            try:
                scanner = BleakScanner(detection_callback=on_detect)
                await scanner.start()
                await asyncio.sleep(SCAN_SECONDS)
                await scanner.stop()
            except Exception as exc:
                log.warning("BLE scan error: %r", exc)
                await asyncio.sleep(3.0)
                continue

            if self.stopping:
                break

            # Brief settle pause after scan stops before connecting
            await asyncio.sleep(0.4)

            candidates = []
            for addr, (dev, adv) in live_seen.items():
                name = (getattr(dev, "name", None) or getattr(adv, "local_name", None) or addr).strip()
                uuids = {u.lower() for u in (getattr(adv, "service_uuids", None) or [])}
                if self._is_candidate(addr, name, uuids, missing):
                    # Connect fast HR watches first (~2s), then explicit CSC UUID matches, then name hints
                    if HR_SERVICE_UUID in uuids:
                        priority = 0
                    elif CSC_SERVICE_UUID in uuids:
                        priority = 1
                    else:
                        priority = 2
                    rssi = getattr(adv, "rssi", -100) or -100
                    candidates.append((priority, -rssi, rssi, dev, addr, name, uuids))

            candidates.sort(key=lambda item: (item[0], item[1]))

            for _prio, _neg_rssi, rssi, dev, addr, name, uuids in candidates:
                if self.stopping or not self._missing_roles():
                    break
                elapsed = await self._try_connect_device(dev, addr, name, uuids, rssi=rssi)
                await asyncio.sleep(0.5)
                # If a slow GATT discovery (e.g. Wahoo ~30-45s) just ran, BlueZ will have expired
                # the remaining temporary devices from this scan; rescan fresh instead of hitting "not found".
                if elapsed > 10.0:
                    break

            # Pause between scans when at least one sensor is already streaming,
            # unless we just connected and still have more sensors to bring online right away
            await asyncio.sleep(8.0 if self.sensors else 2.0)

    async def run(self) -> None:
        log.info("Starting Song-Intervals Linux BLE Bridge -> %s", SERVER_URL)
        self._pub_task = asyncio.create_task(self.publisher_loop())
        self._scan_task = asyncio.create_task(self.scanner_loop())
        try:
            await asyncio.gather(self._pub_task, self._scan_task)
        except asyncio.CancelledError:
            pass
        finally:
            self.stopping = True
            self._pub_task.cancel()
            self._scan_task.cancel()
            await asyncio.gather(self._pub_task, self._scan_task, return_exceptions=True)
            await self.disconnect_all(reset_distance=False)

    def request_stop(self) -> None:
        self.stopping = True
        for t in (getattr(self, "_scan_task", None), getattr(self, "_pub_task", None)):
            if t and not t.done():
                t.cancel()


async def main() -> None:
    bridge = BleBridge()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, bridge.request_stop)
        except NotImplementedError:
            pass
    await bridge.run()
    if bridge.needs_dbus_restart:
        os._exit(1)


if __name__ == "__main__":
    asyncio.run(main())
