# Flying Nightmares — Macintosh edition, in a browser

The original 1995 Macintosh release of *Flying Nightmares* running in a browser
tab: the actual 68k Mac application and its resource forks, on a WebAssembly
Macintosh toolbox. No JavaScript reimplementation of the game, and no Apple
ROM.

![Bridge screen](docs/screenshot-bridge.png)

The porter is [Executor](https://github.com/autc04/executor), a clean-room
reimplementation of the classic Mac Toolbox (QuickDraw, Window/Menu/Dialog
Manager, File Manager, Sound Manager and more) with a 68k CPU emulator. Executor
does not emulate Mac hardware and does not need a ROM. It is compiled to
WebAssembly with Emscripten; the browser only supplies a canvas, audio, input
and a virtual disk.

| | |
|---|---|
| Game | *Flying Nightmares* (Domark, 1995), Macintosh 68k release |
| Machine | 68k Macintosh application, 640×400, 8-bit colour |
| Runtime | Executor + syn68k, compiled to WASM with Emscripten |
| BIOS/ROM | none — Executor implements the Toolbox itself |
| Media | `.cdr` HFS image read once and mounted in Emscripten MEMFS |
| Front end | canvas, Web Audio, keyboard/mouse, fullscreen |

![Tactical map](docs/screenshot-map.png)

## Run it

```bash
node server.mjs            # http://localhost:8080/
```

Then:

1. Click **Boot the Mac**.
2. Wait for the bridge screen (a few seconds; the Mac boot and the game's
   start-up are not instant).
3. Click **Start Game** in the right-hand panel. This sends the Mac menu
   sequence *File → Start Game*. You can also open the real Mac menu bar by
   **clicking and holding** it, dragging to *Start Game* and releasing.
4. Click the **centre console** on the bridge (or use **Open tactical map**)
   to reach the tactical map.
5. Click a base icon, choose a battle plan, and fly.

The controls panel is live: every key is forwarded to the Mac with its original
Mac virtual key code. The game's own *Controls* menu can be used to switch
between keyboard, mouse and joystick input.

## What is inside

```
web/
  index.html, style.css, app.js   front end
  executor.js, executor.wasm      Executor (68k Mac Toolbox) compiled to WASM
  fn-intro.webm                   the opening movie, transcoded from FN.MooV
  games/flying-nightmares.data    concatenated data forks and AppleDouble sidecars
  games/flying-nightmares.json    offset manifest mounted at /games/flying-nightmares
tools/prepare_mac_game.py         .cdr/.zip -> web/games bundle
tools/extract_intro_movie.py      rebuild FN.MooV as a regular .mov for ffmpeg
patches/                          two small Executor fixes needed by this game
server.mjs                        static server with wasm MIME + range support
```

The Mac files are stored in Executor's **AppleDouble `%` scheme**: for every
Mac file there is a plain data fork and a `%Name` sidecar containing the
resource fork and FinderInfo. The manifest is a flat list of

```json
{ "name": "/games/flying-nightmares/Flying Nightmares", "start": 123, "end": 456 }
```

so the whole game is loaded with one HTTP request and written into MEMFS
before `callMain`.

## The three Executor fixes

They are in `patches/` and are applied on top of the
[classic-mac](https://github.com/statico/classic-mac) Executor/WASM patch set.

1. **`0001-executor-waitnextevent-negative-sleep.patch`**
   Flying Nightmares calls `WaitNextEvent` with a *negative* sleep value,
   which means "wait until an event". Executor treated every non-positive
   value as "return immediately", so the game busy-looped and the browser
   never got a chance to deliver mouse or keyboard events. The patch makes
   negative sleep wait on the timer interrupt, which is also the point where
   the WASM build yields to the browser.

2. **`0002-executor-max-bpp.patch`**
   The game probes for 16-bit colour with `HasDepth` and, when Executor says
   yes, calls `SetDepth` to switch mode. Executor's 16-bit GDevice path is not
   up to this app's colour-table assumptions and corrupted the guest heap. A
   new `--max-bpp` option (the front end passes `--max-bpp 8`) makes
   `HasDepth` reject depths above 8 and `SetDepth` return `cDepthErr`, so the
   game stays in the 8-bit mode it was designed for.

3. **`0003-executor-stdbits-same-depth.patch`**
   On the real Mac an 8-bit→8-bit `CopyBits` between pixmaps copies pixel
   indices directly, whatever their colour tables are. Executor instead ran a
   colour conversion whenever the source pixmap's `ctSeed` differed from the
   *current GDevice's* one. The game draws the bridge from an 8-bit pixmap
   before its palette has been activated (the device still has the grey fade
   table), so Executor dithered the picture into garbage indices; the palette
   fade that follows then revealed them as the red/white "scuffed" bridge.
   The patch only converts when the pixel depths actually differ, so the
   bridge appears in its proper colours right at boot.

## The intro movie

Executor's QuickTime is a stub (every Movie Toolbox trap returns `noErr` and
nothing else), so the game's own player code skips `FN.MooV` and lands on the
bridge.  The front end plays the movie instead: `tools/extract_intro_movie.py`
rebuilds the classic resource-fork movie (data fork = `mdat`, resource fork
`MooV` = `moov`) as a plain `.mov`, and ffmpeg transcodes it to
`web/fn-intro.webm` (VP9 + Opus, 320×200, 98 s, 12 fps, ~1.8 MB).

After the Mac boots, as soon as the first frame (the bridge) is presented, the
movie is shown over the canvas.  Click, press any key or use **Skip intro** to
jump straight to the bridge.  The game itself is already running underneath:
its sound output is muted while the movie plays (otherwise the bridge's
looping ambient sample would talk over the movie soundtrack) and is unmuted
when the movie ends or is skipped.

The Mac edition's *soundtrack* is MIDI (a `SONG`/`Midi` resource with sampled
instrument and drum-kit `snd ` resources); Executor has no TunePlayer/QuickTime
Music, so the score itself does not play.  The sampled sound effects do play
through Executor's SoundFake Sound Manager, which is what you hear on the
bridge and in the cockpit.

The front end also holds menu-bar clicks for ~320 ms. A Mac menu is a tracking
loop: a press and release in the same browser frame never lets the menu open.
Holding the button briefly (or using the **Start Game** macro) gives the
emulated Mac time to enter its menu loop.

## Rebuilding the game bundle

```bash
python3 -m pip install machfs
python3 tools/prepare_mac_game.py ../Flying-Nightmares_Mac_EN.zip
```

The script accepts the original `.zip` or the `.cdr` inside it, finds the
Apple Partition Map / HFS volume, reads the files with `machfs`, and writes the
AppleDouble bundle. The output is written to `web/games/`. This repository includes that output
for a local build; if you redistribute the project, remove `web/games/` and let
each user generate it from their own disc.

## Rebuilding Executor

`web/executor.js` and `web/executor.wasm` are a prebuilt Executor 6.0.7 WASM
build. To rebuild it:

1. Clone [statico/classic-mac](https://github.com/statico/classic-mac) and run
   its `scripts/build-executor-wasm.sh`. That pins Executor, applies the
   browser/front-end, sound, ASYNCIFY and Libretro-style fixes, and installs
   Emscripten/Boost.
2. From the classic-mac checkout, apply the three patches in this repository
   (replace `/path/to/` with this repository's path):
   ```bash
   git -C vendor/executor apply /path/to/patches/0001-executor-waitnextevent-negative-sleep.patch
   git -C vendor/executor apply /path/to/patches/0002-executor-max-bpp.patch
   git -C vendor/executor apply /path/to/patches/0003-executor-stdbits-same-depth.patch
   source vendor/emsdk/emsdk_env.sh
   ninja -C vendor/build-executor-wasm executor-wasm
   ```
3. Copy `executor.js` and `executor.wasm` into `web/`, and update `const BUILD`
   in `web/app.js` to the first eight hex digits of the wasm's MD5.

The build used here is Emscripten 6.0.7 with Boost 1.86. If you change the
Emscripten version, rebuild Boost with the same SDK before building Executor;
mixing a newer Boost with an older emcc causes the WASM runtime to hang during
command-line parsing.


## How to start a mission

This is the original Macintosh flow, and it is also what the **Start Game** and
**Open tactical map** buttons help with. It is verified end-to-end in this port
(all the way to the cockpit):

1. **File → Start Game** (or the **Start Game** button). You are on the bridge.
2. Click the **central monitor** on the bridge. This opens **TAWADS**, the
   Tactical Amphibious Warfare Data System.
3. In the **BATTLE PLAN SELECTION** window, click the **SABER** line, then
   click the **GO** button (top right). GO *selects* the plan; then press
   **Return** (or click GO again) to confirm. The status line reads
   *TASK HAS PLAN…* and the window closes.
4. Back on the map, click **EXIT** (bottom right of the TAWADS frame) and press
   **Return**. The game fast-forwards a little (about 09:2x) and returns to the
   bridge.
5. On the bridge, click the **white telephone** to open the **Pilots' Briefing
   Room**. Click the scheduled mission line (e.g. *H/0-129 Interdiction*), read
   the **Mission Description** and click **ACCEPT**.
6. The **Weapon Loading Screen** appears. Click **OK**.
7. You are in the cockpit, parked on the deck of the Tarawa. Press **W** to
   release the wheel brakes and **1…0** to set engine thrust.

Notes on the TAWADS window:

- Clicking the gray window **background** (not a button) pops up the battle-plan
  context menu: *REVIEW/CHANGE BATTLE PLAN*, *ADD NEW BATTLE PLAN*,
  *REMOVE BATTLE PLAN*. The green top-bar arrows are the mode buttons
  (map/plan/…); they are small, ~10 px targets in the 640×400 Mac screen.
- GO/EXIT are drawn with the Mac game's own custom controls. They take a
  **click (select/highlight)**, followed by **Return** to activate. A single
  bare click only highlights them.
- If the plan editor says *“Task Force ships must remain south of Timor”*, a
  waypoint/fleet position is invalid; use **REVIEW/CHANGE BATTLE PLAN** in the
  TAWADS window to move the route south, then click **GO** again.

The full text is in the original manual's *Quick Start* and *Keyboard Commands*
pages (book pages 8–11 and 180–182).

## Keyboard controls

| Input | Action |
|---|---|
| `1`…`0` | Engine thrust 0–100% in 10% steps |
| `=` / `-` | Increase / reduce thrust |
| `Shift`+`1`…`0` | Nozzle position 0–100° in 10° steps |
| `Shift`+`-` / `+` | Raise / lower nozzles |
| `E` | Engine on/off |
| `←` `→` | Roll left / right (keypad 4 / 6) |
| `↑` `↓` | Pitch down / up (keypad 8 / 2) |
| `<` `>` | Rudder left / right |
| `PAD +` / `PAD -` / `PAD *` | Pitch trim + / − / remove |
| `A` | Autopilot off/on |
| `B` / `W` | Airbrakes / wheel brakes |
| `G` | Landing gear up/down |
| `Ctrl`+`E` | Eject |
| `Space` / mouse | Fire selected weapon |
| `Return` / `Shift`+click | Mark ground target |
| `Delete` | Next weapon |
| `N` | Weapons in salvo |
| `'` | Change bomb aiming mode |
| `[` / `]` | Cycle left / right MFD |
| `/` | EHSI range |
| `;` | Next waypoint |
| `I` | FLIR on/off |
| `F` / `C` | Drop flare / chaff |
| `R` | Radar altimeter on/off |
| `Ctrl`+`R` | Jettison all unused weapons |
| `F1`…`F6` | Cockpit look up/down, forward, left/right 60°, left/right 120° |
| `F7`…`F10` | Rotate outside view left/right/up/down |
| `M` / `J` / `V` / `O` | Missile / enemy / outside / camera view |
| `PgUp` / `PgDn` | Zoom in / out (NUM LOCK off) or keypad `=` / `/` |
| `X` / `P` | Fast time / pause |
| `Esc` | Show the Mac menu bar |
| `Option`+`X` | Return to Command Center |
| `Q` / `Ctrl`+`Q` | Engine noise / all sounds on/off |
| `Ctrl`+`M` / `J` / `K` / `G` | Mouse / Thrustmaster / keyboard / dual Gravis |
| `Ctrl`+`A` / `S` | Advanced / simple flight model |

## Browser controls

| Browser | Macintosh |
|---|---|
| Mouse | Mac mouse |
| `↑ ↓ ← →` | arrow keys (also numeric keypad) |
| `Space` | fire |
| `Return` | select |
| `Esc` | back / cancel |
| `A`…`Z`, `0`…`9` | the same Mac keys |
| `Cmd` | Mac Command |
| `F11` | browser fullscreen |

Mac menus need **click-and-hold**: press on the menu title, drag to the item,
release. The **Start Game** button automates the *File → Start Game* sequence.

Key taps are held for 120 ms on the Mac side: the game polls the keyboard in
its own loop, so an instant browser tap could fall between two polls and be
missed (e.g. **Return** confirming **GO** in TAWADS). A mouse-up is held for
the same reason (Executor patch 0003).

## Known limitations

- The 68k application runs, not the PowerPC-enhanced build. Executor does not
  run PPC code.
- Executor's QuickTime is a stub, so the opening movie is played by the front
  end (from a transcoded copy of `FN.MooV`) rather than inside the emulated
  Mac screen. The game's own QuickTime call simply sees an empty movie and
  continues to the bridge.
- The game's own save files live in MEMFS. They survive while the page is open
  but not a reload (no IDBFS persistence).
- Sound starts after the first click/key press, as browsers require.
- A very busy guest screen may show fewer presented frames; the `fps` readout
  counts frames the emulator actually presents. Static screens can show none.
- This is a preservation/engineering demo, not an official release.

## Credits and licensing

- *Flying Nightmares* © 1995 Domark Software. The game assets are **not** open
  source; use your own copy. This repository includes the locally prepared
  bundle for the owner of the CD image.
- [Executor](https://github.com/autc04/executor) by ARDI / Clifford Matthews,
  Wolfgang Thaller and contributors. MIT.
- [classic-mac](https://github.com/statico/classic-mac) by Ian L. (statico):
  the Executor/WASM browser patch set and the AppleDouble packaging approach.
- [Emscripten](https://emscripten.org/).
- The front end, build notes and preparation scripts in this repository are
  MIT-licensed. The combined work follows Executor's MIT terms.

No Apple ROM or Mac system software is used.
