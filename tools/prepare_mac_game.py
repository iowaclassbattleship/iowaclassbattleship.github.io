#!/usr/bin/env python3
"""Prepare the Macintosh edition of Flying Nightmares for the web front end.

The input is the original Toast/HFS CD image (``Flying Nightmares.cdr``) or the
zip that contains it.  We read the Apple Partition Map, mount the HFS volume with
``machfs``, and write each Mac file as a data fork plus an AppleDouble sidecar
holding the resource fork and FinderInfo.  The front end mounts the result in
Emscripten's MEMFS as ``/games/flying-nightmares``.

    pip install machfs
    python3 tools/prepare_mac_game.py ../Flying-Nightmares_Mac_EN.zip

Outputs:
    build/flying-nightmares.cdr?      (temporary extracted HFS volume)
    web/games/flying-nightmares.data   concatenated data forks + sidecars
    web/games/flying-nightmares.json   offset manifest

The game assets are copyrighted; this script only rearranges files from the
copy you already own.
"""
from __future__ import annotations

import json
import os
import shutil
import struct
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "flying-nightmares"
APPLE_DOUBLE_MAGIC = 0x00051607
APPLE_DOUBLE_VERSION = 0x00020000
FINDER_INFO_ID = 9
RESOURCE_FORK_ID = 2


def log(msg: str) -> None:
    print(msg, flush=True)


def find_hfs_partition(image: bytes) -> bytes:
    """Return a raw HFS volume from a Toast/Apple Partition Map image."""
    # Apple Partition Map entries begin at block 1 (offset 512), each one block.
    if len(image) >= 1024 and image[512:514] == b"PM":
        block = 512
        while block + 512 <= len(image):
            entry = image[block:block + 512]
            if entry[0:2] != b"PM":
                break
            start = struct.unpack_from(">I", entry, 8)[0]
            count = struct.unpack_from(">I", entry, 12)[0]
            ptype = entry[48:80].split(b"\0", 1)[0]
            if ptype == b"Apple_HFS":
                off = start * 512
                end = (start + count) * 512
                if off >= len(image):
                    raise ValueError("HFS partition lies outside the image")
                return image[off:min(end, len(image))]
            block += 512
    # Already a bare HFS volume?
    if len(image) >= 1026 and image[1024:1026] == b"BD":
        return image
    raise ValueError("No HFS partition found (expected Apple Partition Map or a raw HFS image)")


def appledouble(resource: bytes, finder_info: bytes) -> bytes:
    """AppleDouble v2 file used by Executor's '%' sidecar convention."""
    header = struct.pack(">II16sH", APPLE_DOUBLE_MAGIC, APPLE_DOUBLE_VERSION, b"", 2)
    offset = len(header) + 2 * 12
    header += struct.pack(">III", FINDER_INFO_ID, offset, 32)
    header += struct.pack(">III", RESOURCE_FORK_ID, offset + 32, len(resource))
    return header + finder_info + resource


def extract_hfs(hfs_bytes: bytes, out_dir: Path) -> None:
    try:
        from machfs import Volume
    except ImportError as e:
        raise SystemExit(
            "machfs is required to extract the HFS volume.\n"
            "  python3 -m pip install machfs\n"
        ) from e

    vol = Volume()
    vol.read(hfs_bytes)
    log(f"HFS volume: {vol.name!r}")

    def walk(folder, path: Path) -> None:
        for name, obj in folder.items():
            if name in ("Desktop Folder", "Trash", "TheVolumeSettingsFolder"):
                continue
            p = path / name
            if hasattr(obj, "items"):
                p.mkdir(parents=True, exist_ok=True)
                walk(obj, p)
            else:
                p.parent.mkdir(parents=True, exist_ok=True)
                data = bytes(obj.data)
                rsrc = bytes(obj.rsrc)
                (p.with_name(p.name + ".data")).write_bytes(data)
                (p.with_name(p.name + ".rsrc")).write_bytes(rsrc)
                (p.with_name(p.name + ".meta")).write_text(
                    repr((bytes(obj.type), bytes(obj.creator), int(getattr(obj, "flags", 0)))))
                log(f"  {p.relative_to(out_dir)}  data={len(data)} rsrc={len(rsrc)}")

    walk(vol, out_dir)


def build_bundle(src_dir: Path, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    files = []
    for root, dirs, names in os.walk(src_dir):
        dirs.sort()
        bases = {n[:-5] for n in names if n.endswith(".data")}
        for base in sorted(bases):
            p = Path(root) / base
            rel = p.relative_to(src_dir).as_posix()
            data = (p.with_name(base + ".data")).read_bytes()
            rsrc = (p.with_name(base + ".rsrc")).read_bytes()
            meta_path = p.with_name(base + ".meta")
            meta = eval(meta_path.read_text()) if meta_path.exists() else (b"    ", b"    ", 0)
            typ, creator, flags = meta
            info = bytearray(32)
            info[0:4] = typ[:4].ljust(4, b" ")[:4]
            info[4:8] = creator[:4].ljust(4, b" ")[:4]
            struct.pack_into(">H", info, 8, flags & 0xFFFF)
            files.append((rel, data, rsrc, bytes(info)))

    blob = bytearray()
    entries = []
    dirs = set()

    def add(name: str, data: bytes) -> None:
        start = len(blob)
        blob.extend(data)
        entries.append({"name": name, "start": start, "end": len(blob)})

    for rel, data, rsrc, info in files:
        base = f"/games/{PREFIX}/{rel}"
        add(base, data)
        add(os.path.dirname(base) + "/%" + os.path.basename(base), appledouble(rsrc, info))
        d = os.path.dirname(base)
        while d and d != "/":
            dirs.add(d)
            d = os.path.dirname(d)

    (out_dir / (PREFIX + ".data")).write_bytes(blob)
    (out_dir / (PREFIX + ".json")).write_text(json.dumps({
        "dirs": sorted(dirs),
        "files": entries,
        "size": len(blob),
    }, separators=(",", ":")))
    log(f"\nWrote {out_dir / (PREFIX + '.data')} ({len(blob)} bytes, {len(entries)} files)")
    log(f"Wrote {out_dir / (PREFIX + '.json')}")


def main() -> None:
    src = Path(sys.argv[1]).expanduser() if len(sys.argv) > 1 else ROOT.parent / "Flying-Nightmares_Mac_EN.zip"
    out = Path(sys.argv[2]).expanduser() if len(sys.argv) > 2 else ROOT / "web" / "games"

    if not src.exists():
        raise SystemExit(f"Input not found: {src}\nPass the .zip or .cdr as the first argument.")

    work = ROOT / "build"
    work.mkdir(exist_ok=True)
    extracted = work / "mac-files"
    shutil.rmtree(extracted, ignore_errors=True)
    extracted.mkdir(parents=True)

    if src.suffix.lower() == ".zip":
        with zipfile.ZipFile(src) as z:
            cdr_name = next((n for n in z.namelist() if n.lower().endswith(".cdr")), None)
            if not cdr_name:
                raise SystemExit("Zip does not contain a .cdr image")
            log(f"Extracting {cdr_name} from {src}")
            image_path = work / "flying-nightmares.cdr"
            with z.open(cdr_name) as f, open(image_path, "wb") as o:
                shutil.copyfileobj(f, o)
            image = image_path.read_bytes()
    else:
        log(f"Reading {src}")
        image = src.read_bytes()

    hfs = find_hfs_partition(image)
    log(f"HFS partition: {len(hfs)} bytes")
    extract_hfs(hfs, extracted)
    build_bundle(extracted, out)


if __name__ == "__main__":
    main()
