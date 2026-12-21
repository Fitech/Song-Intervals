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


class BleBridge:
    def __init__(self) -> None:
        self.sensors: Dict[str, ConnectedSensor] = {}
        self.device_roles_cache: Dict[str, Set[str]] = {}
        self.cooldown_until: Dict[str, float] = {}
        self.fail_counts: Dict[str, int] = {}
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
        # Brief cooldown so we don't hammer a sleeping sensor immediately
        self.cooldown_until[address] = time.monotonic() + 3.0
        self._dirty_event.set()

    async def _try_connect_device(self, ble_device: object, address: str, name: str, adv_uuids: Set[str]) -> None:
        if address in self.sensors:
            return
        missing = self._missing_roles()
        if not missing:
            return

        # Skip if we already learned this device's exact roles and none are missing
        cached_roles = self.device_roles_cache.get(address)
        if cached_roles and not (cached_roles & missing):
            return

        # Quick name-based pre-check when only one CSC slot is missing
        lname = name.lower()
        if CSC_SERVICE_UUID in adv_uuids and HR_SERVICE_UUID not in adv_uuids:
            if "speed" in lname and "cadence" not in lname and "speed" not in missing:
                return
            if "cadence" in lname and "speed" not in lname and "cadence" not in missing:
                return

        log.info("Connecting to %s (%s)...", name, address)
        # Pass the BLEDevice object directly with generous timeout so BlueZ finishes
        # GATT service discovery cleanly even over weak RF links (-75 to -85 dBm)
        client = BleakClient(
            ble_device,
            disconnected_callback=lambda c: self._on_disconnected(address, c),
            timeout=30.0,
        )

        try:
            await client.connect()
            if not client.is_connected:
                fails = self.fail_counts.get(address, 0) + 1
                self.fail_counts[address] = fails
                backoff = min(60.0, 15.0 * (2 ** (fails - 1)))
                self.cooldown_until[address] = time.monotonic() + backoff
                return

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
                return

            sensor.roles = assigned_roles
            self.fail_counts.pop(address, None)
            log.info("Connected %s (%s) -> roles=%s", name, address, sorted(assigned_roles))
            self._dirty_event.set()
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
                    return
            if isinstance(exc, BrokenPipeError) or getattr(exc, "errno", None) in (9, 32):
                log.error("D-Bus socket broken (%r); exiting so systemd restarts cleanly", exc)
                self.needs_dbus_restart = True
                self.stopping = True
                return
            fails = self.fail_counts.get(address, 0) + 1
            self.fail_counts[address] = fails
            backoff = min(60.0, 15.0 * (2 ** (fails - 1)))
            self.cooldown_until[address] = time.monotonic() + backoff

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

        return {
            "cadenceStatus": "connected" if cad_s else "disconnected",
            "speedStatus": "connected" if spd_s else "disconnected",
            "hrStatus": "connected" if hr_s else "disconnected",
            "cadenceDevice": cad_s.name if cad_s else None,
            "speedDevice": spd_s.name if spd_s else None,
            "hrDevice": hr_s.name if hr_s else None,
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
                    # Prefer explicit service-UUID matches first, then strongest RSSI
                    priority = 0 if (CSC_SERVICE_UUID in uuids or HR_SERVICE_UUID in uuids) else 1
                    rssi = getattr(adv, "rssi", -100) or -100
                    candidates.append((priority, -rssi, dev, addr, name, uuids))

            candidates.sort(key=lambda item: (item[0], item[1]))

            for _prio, _neg_rssi, dev, addr, name, uuids in candidates:
                if self.stopping or not self._missing_roles():
                    break
                await self._try_connect_device(dev, addr, name, uuids)
                await asyncio.sleep(0.5)

            # Pause longer between scans when at least one sensor is already streaming,
            # so background scanning never starves or drops active sensors on the dongle
            await asyncio.sleep(12.0 if self.sensors else 2.0)

    async def run(self) -> None:
        log.info("Starting Song-Intervals Linux BLE Bridge -> %s", SERVER_URL)
        pub_task = asyncio.create_task(self.publisher_loop())
        scan_task = asyncio.create_task(self.scanner_loop())
        try:
            await asyncio.gather(pub_task, scan_task)
        finally:
            self.stopping = True
            pub_task.cancel()
            scan_task.cancel()
            await self.disconnect_all(reset_distance=False)


async def main() -> None:
    bridge = BleBridge()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, lambda: setattr(bridge, "stopping", True))
        except NotImplementedError:
            pass
    await bridge.run()
    if bridge.needs_dbus_restart:
        os._exit(1)


if __name__ == "__main__":
    asyncio.run(main())
