#!/usr/bin/env python3
"""Rebuild the intro movie (FN.MooV) as a regular QuickTime .mov file.

The Mac release stores the opening movie the classic QuickTime 1.x way: the
``mdat`` atom is the file's data fork and the ``moov`` atom lives in the
resource fork as the ``MooV`` resource.  This script glues them back together
so a normal player / ffmpeg can read it:

    python3 tools/extract_intro_movie.py            # writes fn-intro.mov
    ffmpeg -i fn-intro.mov -c:v libvpx-vp9 -crf 36 -b:v 0 -row-mt 1 \\
           -c:a libopus -b:a 48k -ac 1 -ar 24000 web/fn-intro.webm

(``web/fn-intro.webm`` is the result of exactly that; it is the 98 s Cinepak
320x200 opening movie with its 11 kHz PCM soundtrack.)
"""
import json
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
BUNDLE = os.path.join(ROOT, "web", "games", "flying-nightmares")


def read_entry(blob, manifest, name):
    for e in manifest["files"]:
        if e["name"] == name:
            return blob[e["start"]:e["end"]]
    raise KeyError(name)


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "fn-intro.mov")
    manifest = json.load(open(BUNDLE + ".json"))
    blob = open(BUNDLE + ".data", "rb").read()

    base = "/games/flying-nightmares/"
    data_fork = bytearray(read_entry(blob, manifest, base + "FN.MooV"))
    rsrc_fork = read_entry(blob, manifest, base + "%FN.MooV")

    # The resource fork holds the MooV resource = the moov atom (size + 'moov' ...).
    i = rsrc_fork.find(b"moov")
    if i < 4:
        raise SystemExit("moov atom not found in the resource fork")
    moov = rsrc_fork[i - 4:i - 4 + struct.unpack(">I", rsrc_fork[i - 4:i])[0]]

    # The data fork starts with an 'mdat' atom whose size is 0 ("to end of file").
    # Give it its real size so the appended moov is a separate atom.
    if data_fork[4:8] != b"mdat":
        raise SystemExit("data fork does not start with an mdat atom")
    data_fork[0:4] = struct.pack(">I", len(data_fork))

    with open(out, "wb") as f:
        f.write(bytes(data_fork))
        f.write(moov)
    print(f"wrote {out} ({os.path.getsize(out)} bytes)")


if __name__ == "__main__":
    main()
