"""Generate a crisp multi-resolution Windows .ico (256, 64, 48, 32, 16) for AURELIA without external libs."""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path


def _make_png_rgba(size: int) -> bytes:
    """Render an obsidian + champagne-gold Hi-Fi vinyl disc icon at `size x size`."""
    rows = bytearray()
    cx = (size - 1) / 2.0
    cy = (size - 1) / 2.0
    outer_r = size * 0.47
    groove_outer = size * 0.41
    groove_inner = size * 0.21
    label_r = size * 0.19
    spindle_r = max(1.4, size * 0.055)

    for y in range(size):
        rows.append(0)  # PNG filter type 0
        for x in range(size):
            dx = x - cx
            dy = y - cy
            d = math.hypot(dx, dy)
            ang = math.atan2(dy, dx)

            # Anti-aliased outer rounded squircle / circle disc
            if d > outer_r + 1.0:
                rows.extend((0, 0, 0, 0))
                continue

            alpha = 255
            if d > outer_r - 1.0:
                alpha = int(max(0.0, min(1.0, (outer_r + 1.0 - d) / 2.0)) * 255)

            if d <= spindle_r:
                # Dark center spindle hole with subtle gold rim
                r, g, b = 14, 17, 23
            elif d <= label_r:
                # Warm champagne-gold center label with subtle radial highlight
                t = 1.0 - (d / label_r) * 0.28
                r = int(min(255, 232 * t))
                g = int(min(255, 188 * t))
                b = int(min(255, 114 * t))
            elif d <= label_r + max(1.0, size * 0.025):
                # Crisp dark separation ring
                r, g, b = 12, 14, 19
            elif d >= outer_r - max(1.8, size * 0.045):
                # Metallic champagne bezel ring
                sheen = 0.78 + 0.22 * math.cos(ang - 0.8)
                r = int(226 * sheen)
                g = int(183 * sheen)
                b = int(110 * sheen)
            else:
                # Dark vinyl surface with micro-grooves and diagonal light sheen
                groove = 0.5 + 0.5 * math.sin(d * (1.8 if size >= 64 else 1.2))
                sheen = max(0.0, math.cos(ang * 2.0 - 0.9)) ** 4
                base = 18 + groove * 10 + sheen * 44
                # Subtle warm gold accent ring mid-platter
                if abs(d - size * 0.31) < max(0.7, size * 0.012):
                    r, g, b = 198, 158, 92
                else:
                    r = int(min(255, base * 0.95))
                    g = int(min(255, base * 1.0))
                    b = int(min(255, base * 1.15))

            rows.extend((r, g, b, alpha))

    def chunk(ctype: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(ctype + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + ctype + payload + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(rows), 9)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def build_ico(out_path: Path) -> None:
    sizes = [256, 64, 48, 32, 16]
    pngs = [_make_png_rgba(s) for s in sizes]
    out_path.parent.mkdir(parents=True, exist_ok=True)

    header = struct.pack("<HHH", 0, 1, len(sizes))
    entries = bytearray()
    offset = 6 + 16 * len(sizes)
    for s, data in zip(sizes, pngs):
        w = 0 if s == 256 else s
        h = 0 if s == 256 else s
        entries.extend(struct.pack("<BBBBHHII", w, h, 0, 0, 1, 32, len(data), offset))
        offset += len(data)

    with open(out_path, "wb") as f:
        f.write(header)
        f.write(entries)
        for data in pngs:
            f.write(data)


if __name__ == "__main__":
    target = Path(__file__).resolve().parent.parent / "assets" / "aurelia.ico"
    build_ico(target)
    print(f"Generated {target} ({target.stat().st_size} bytes)")
