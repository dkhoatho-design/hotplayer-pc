"""Pure-Python UPnP / DLNA MediaRenderer discovery (SSDP) and AVTransport SOAP casting for AURELIA."""

from __future__ import annotations

import html
import re
import socket
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from typing import Any, Dict, List, Optional


SSDP_ADDR = ("239.255.255.250", 1900)
MSEARCH_PAYLOAD = (
    "M-SEARCH * HTTP/1.1\r\n"
    "HOST: 239.255.255.250:1900\r\n"
    'MAN: "ssdp:discover"\r\n'
    "MX: 2\r\n"
    "ST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n"
    "\r\n"
).encode("ascii")


def _strip_ns(tag: str) -> str:
    return tag.split("}", 1)[-1] if "}" in tag else tag


def _find_child_text(elem: ET.Element, name: str) -> str:
    for child in elem.iter():
        if _strip_ns(child.tag) == name and child.text:
            return child.text.strip()
    return ""


def get_lan_ip_for_target(target_host: str) -> str:
    """Return the local LAN IPv4 address used to reach target_host."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect((target_host, 80))
        return s.getsockname()[0]
    except Exception:
        try:
            return socket.gethostbyname(socket.gethostname())
        except Exception:
            return "127.0.0.1"
    finally:
        s.close()


def _parse_device_description(location: str, timeout: float = 2.5) -> Optional[Dict[str, Any]]:
    try:
        req = urllib.request.Request(location, headers={"User-Agent": "AURELIA/1.0 UPnP/1.1"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            xml_bytes = resp.read(256 * 1024)
    except Exception:
        return None

    try:
        root = ET.fromstring(xml_bytes)
    except Exception:
        return None

    device_el = None
    for el in root.iter():
        if _strip_ns(el.tag) == "device":
            device_el = el
            break
    if device_el is None:
        return None

    friendly_name = _find_child_text(device_el, "friendlyName") or "UPnP MediaRenderer"
    udn = _find_child_text(device_el, "UDN") or location
    model = _find_child_text(device_el, "modelName")

    avt_control = ""
    avt_type = "urn:schemas-upnp-org:service:AVTransport:1"
    rc_control = ""
    rc_type = "urn:schemas-upnp-org:service:RenderingControl:1"

    for svc in root.iter():
        if _strip_ns(svc.tag) != "service":
            continue
        stype = _find_child_text(svc, "serviceType")
        ctrl = _find_child_text(svc, "controlURL")
        if not ctrl:
            continue
        full_ctrl = urllib.parse.urljoin(location, ctrl)
        if "AVTransport" in stype:
            avt_control = full_ctrl
            avt_type = stype
        elif "RenderingControl" in stype:
            rc_control = full_ctrl
            rc_type = stype

    if not avt_control:
        return None

    parsed = urllib.parse.urlparse(location)
    return {
        "udn": udn,
        "friendly_name": friendly_name,
        "model": model,
        "host": parsed.hostname or "",
        "location": location,
        "avt_control": avt_control,
        "avt_type": avt_type,
        "rc_control": rc_control,
        "rc_type": rc_type,
    }


def discover_upnp_renderers(timeout: float = 1.6) -> List[Dict[str, Any]]:
    """Discover UPnP / DLNA MediaRenderers on the local LAN via SSDP multicast."""
    locations: Dict[str, str] = {}
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        sock.settimeout(0.35)
        for _ in range(2):
            try:
                sock.sendto(MSEARCH_PAYLOAD, SSDP_ADDR)
            except OSError:
                return []
            time.sleep(0.08)

        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                data, _addr = sock.recvfrom(8192)
            except socket.timeout:
                continue
            except OSError:
                break
            text = data.decode("utf-8", errors="ignore")
            loc_m = re.search(r"(?im)^LOCATION:\s*(\S+)", text)
            if loc_m:
                loc = loc_m.group(1).strip()
                locations[loc] = loc
    except OSError:
        return []
    finally:
        sock.close()

    if not locations:
        return []

    found: List[Dict[str, Any]] = []
    seen_udns = set()
    lock = threading.Lock()

    def _worker(loc: str) -> None:
        info = _parse_device_description(loc)
        if not info:
            return
        with lock:
            if info["udn"] not in seen_udns:
                seen_udns.add(info["udn"])
                found.append(info)

    threads = [threading.Thread(target=_worker, args=(loc,), daemon=True) for loc in locations]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=2.6)

    found.sort(key=lambda x: x["friendly_name"].lower())
    return found


def _soap_call(control_url: str, service_type: str, action: str, args_xml: str, timeout: float = 5.0) -> str:
    envelope = (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '
        's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">'
        "<s:Body>"
        f'<u:{action} xmlns:u="{service_type}">'
        f"{args_xml}"
        f"</u:{action}>"
        "</s:Body>"
        "</s:Envelope>"
    ).encode("utf-8")
    req = urllib.request.Request(
        control_url,
        data=envelope,
        headers={
            "Content-Type": 'text/xml; charset="utf-8"',
            "SOAPACTION": f'"{service_type}#{action}"',
            "User-Agent": "AURELIA/1.0 UPnP/1.1",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def _hms_to_sec(val: str) -> float:
    parts = val.strip().split(":")
    if len(parts) != 3:
        return 0.0
    try:
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
    except ValueError:
        return 0.0


def _sec_to_hms(sec: float) -> str:
    s = max(0, int(sec))
    h = s // 3600
    m = (s % 3600) // 60
    r = s % 60
    return f"{h:02d}:{m:02d}:{r:02d}"


class UpnpPlaybackSession:
    """Controls playback on a remote UPnP/DLNA MediaRenderer via AVTransport SOAP."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._renderer: Optional[Dict[str, Any]] = None
        self._state: Dict[str, Any] = {
            "running": False,
            "media_id": None,
            "playing": False,
            "paused": False,
            "ended": False,
            "time_pos": 0.0,
            "duration": 0.0,
            "volume": 85.0,
            "muted": False,
            "device_name": "",
            "error": "",
        }

    def is_active(self) -> bool:
        with self._lock:
            return bool(self._renderer and self._state.get("running"))

    def play(
        self,
        renderer: Dict[str, Any],
        stream_url: str,
        title: str,
        artist: str,
        mime: str,
        media_id: int,
        duration_hint: float = 0.0,
        volume: float = 85.0,
    ) -> Dict[str, Any]:
        didl = (
            '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" '
            'xmlns:dc="http://purl.org/dc/elements/1.1/" '
            'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">'
            '<item id="1" parentID="0" restricted="1">'
            f"<dc:title>{html.escape(title or 'AURELIA Audio')}</dc:title>"
            f"<dc:creator>{html.escape(artist or 'AURELIA')}</dc:creator>"
            "<upnp:class>object.item.audioItem.musicTrack</upnp:class>"
            f'<res protocolInfo="http-get:*:{html.escape(mime)}:*">{html.escape(stream_url)}</res>'
            "</item></DIDL-Lite>"
        )
        try:
            try:
                _soap_call(renderer["avt_control"], renderer["avt_type"], "Stop", "<InstanceID>0</InstanceID>", timeout=2.5)
            except Exception:
                pass
            _soap_call(
                renderer["avt_control"],
                renderer["avt_type"],
                "SetAVTransportURI",
                (
                    "<InstanceID>0</InstanceID>"
                    f"<CurrentURI>{html.escape(stream_url)}</CurrentURI>"
                    f"<CurrentURIMetaData>{html.escape(didl)}</CurrentURIMetaData>"
                ),
            )
            _soap_call(
                renderer["avt_control"],
                renderer["avt_type"],
                "Play",
                "<InstanceID>0</InstanceID><Speed>1</Speed>",
            )
            if renderer.get("rc_control"):
                try:
                    _soap_call(
                        renderer["rc_control"],
                        renderer["rc_type"],
                        "SetVolume",
                        f"<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>{int(max(0, min(100, volume)))}</DesiredVolume>",
                        timeout=2.5,
                    )
                except Exception:
                    pass
        except Exception as exc:
            return {"ok": False, "error": f"Không thể phát qua UPnP ({renderer['friendly_name']}): {exc}"}

        with self._lock:
            self._renderer = renderer
            self._state = {
                "running": True,
                "ipc_connected": True,
                "media_id": media_id,
                "file_path": stream_url,
                "playing": True,
                "paused": False,
                "ended": False,
                "time_pos": 0.0,
                "duration": float(duration_hint or 0.0),
                "volume": float(volume),
                "muted": False,
                "exclusive": False,
                "exclusive_confirmed": True,
                "audio_device": f"upnp::{renderer['udn']}",
                "device_name": renderer["friendly_name"],
                "accepted_format": f"UPnP Stream · {mime}",
                "current_ao": "upnp",
                "audio_params": {},
                "error": "",
            }
        return {"ok": True, "state": self.status()}

    def control(self, action: str, value: Any = None) -> Dict[str, Any]:
        with self._lock:
            r = self._renderer
        if not r:
            return {"ok": False, "error": "Không có phiên UPnP đang chạy."}

        act = (action or "").lower()
        try:
            if act == "stop":
                try:
                    _soap_call(r["avt_control"], r["avt_type"], "Stop", "<InstanceID>0</InstanceID>", timeout=2.5)
                except Exception:
                    pass
                with self._lock:
                    self._renderer = None
                    self._state["running"] = False
                    self._state["playing"] = False
                    self._state["paused"] = False
                return {"ok": True, "state": dict(self._state)}

            if act == "pause" or (act == "toggle" and not self._state.get("paused")):
                _soap_call(r["avt_control"], r["avt_type"], "Pause", "<InstanceID>0</InstanceID>", timeout=3.0)
                with self._lock:
                    self._state["paused"] = True
                    self._state["playing"] = False
            elif act in ("resume", "toggle"):
                _soap_call(r["avt_control"], r["avt_type"], "Play", "<InstanceID>0</InstanceID><Speed>1</Speed>", timeout=3.0)
                with self._lock:
                    self._state["paused"] = False
                    self._state["playing"] = True
            elif act == "seek":
                hms = _sec_to_hms(float(value or 0.0))
                _soap_call(
                    r["avt_control"],
                    r["avt_type"],
                    "Seek",
                    f"<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>{hms}</Target>",
                    timeout=3.0,
                )
                with self._lock:
                    self._state["time_pos"] = float(value or 0.0)
            elif act == "volume" and r.get("rc_control"):
                v = int(max(0, min(100, float(value if value is not None else 85))))
                _soap_call(
                    r["rc_control"],
                    r["rc_type"],
                    "SetVolume",
                    f"<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>{v}</DesiredVolume>",
                    timeout=2.5,
                )
                with self._lock:
                    self._state["volume"] = float(v)
            elif act == "mute" and r.get("rc_control"):
                m = "1" if value else "0"
                _soap_call(
                    r["rc_control"],
                    r["rc_type"],
                    "SetMute",
                    f"<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredMute>{m}</DesiredMute>",
                    timeout=2.5,
                )
                with self._lock:
                    self._state["muted"] = bool(value)
        except Exception as exc:
            return {"ok": False, "error": f"Lỗi điều khiển UPnP: {exc}", "state": self.status()}

        return {"ok": True, "state": self.status()}

    def status(self) -> Dict[str, Any]:
        with self._lock:
            r = self._renderer
            st = dict(self._state)
        if not r or not st.get("running"):
            return st
        try:
            pos_xml = _soap_call(r["avt_control"], r["avt_type"], "GetPositionInfo", "<InstanceID>0</InstanceID>", timeout=1.5)
            rel_m = re.search(r"<RelTime>([^<]+)</RelTime>", pos_xml)
            dur_m = re.search(r"<TrackDuration>([^<]+)</TrackDuration>", pos_xml)
            with self._lock:
                if rel_m:
                    self._state["time_pos"] = _hms_to_sec(rel_m.group(1))
                if dur_m:
                    d = _hms_to_sec(dur_m.group(1))
                    if d > 0:
                        self._state["duration"] = d
            tr_xml = _soap_call(r["avt_control"], r["avt_type"], "GetTransportInfo", "<InstanceID>0</InstanceID>", timeout=1.5)
            st_m = re.search(r"<CurrentTransportState>([^<]+)</CurrentTransportState>", tr_xml)
            if st_m:
                ts = st_m.group(1).strip().upper()
                with self._lock:
                    if ts == "PLAYING":
                        self._state["playing"] = True
                        self._state["paused"] = False
                    elif ts == "PAUSED_PLAYBACK":
                        self._state["playing"] = False
                        self._state["paused"] = True
                    elif ts == "STOPPED":
                        self._state["playing"] = False
                        self._state["ended"] = True
        except Exception:
            pass
        with self._lock:
            return dict(self._state)

    def stop(self) -> None:
        if self.is_active():
            self.control("stop")
