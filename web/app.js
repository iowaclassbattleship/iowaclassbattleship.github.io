// Flying Nightmares — Macintosh edition in the browser.
// The original 68k application runs on Executor (clean-room Mac Toolbox),
// compiled to WebAssembly.  This file is only the front end: loading the
// game bundle into Emscripten's MEMFS, video, audio and input.

const BUILD = 'db13fcb8'; // md5 of executor.wasm, prefix; keeps caches honest

const GAME = {
  id: 'flying-nightmares',
  app: 'Flying Nightmares',
  args: [
    '--system', '7.1',
    '--bpp', '8',
    '--max-bpp', '8',
    '--size', '640x400',
    '--applzone', '16M',
    '--stilldown-ms', '50',
  ],
};

const $ = (id) => document.getElementById(id);
const canvas = $('screen');
const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
const overlay = $('overlay');
const overlayTitle = $('overlay-title');
const overlayText = $('overlay-text');
const progressBar = $('progress-bar');
const statusEl = $('status');
const fpsEl = $('fps');
const bootButton = $('btn-boot');
const movie = $('movie');
const movieVideo = $('movie-video');
const movieSkip = $('movie-skip');

let image = ctx.createImageData(canvas.width, canvas.height);
let gameBytes = null;
let gameManifest = null;
let booted = false;
let booting = false;
let firstFrame = false;
let frameCount = 0;
let lastFpsAt = performance.now();

// --------------------------------------------------------------------------
// Audio
// --------------------------------------------------------------------------
let audio = null;
let master = null;
let audioAt = [0, 0];
let muted = false;
let volume = 0.55;
let introMuted = false; // the game keeps running (and sounding) behind the intro movie

function applyVolume() {
  if (master) master.gain.value = (muted || introMuted) ? 0 : volume * 0.9;
  if (movieVideo) movieVideo.volume = muted ? 0 : Math.min(1, volume);
}

function startAudio() {
  if (!audio) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audio = new Ctx();
    master = audio.createGain();
    applyVolume();
    master.connect(audio.destination);
    audio.addEventListener('statechange', () => {
      if (audio.state === 'running') {
        audioAt[0] = audioAt[1] = audio.currentTime;
      }
    });
  }
  if (audio.state !== 'running') audio.resume().catch(() => {});
}

if (navigator.audioSession) navigator.audioSession.type = 'playback';
for (const t of ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown']) {
  addEventListener(t, startAudio, { capture: true, passive: true });
}

// --------------------------------------------------------------------------
// Video
// --------------------------------------------------------------------------
function setCanvasSize(w, h) {
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    image = ctx.createImageData(w, h);
    const wrap = $('screen-wrap');
    wrap.style.aspectRatio = `${w} / ${h}`;
  }
}

function blit(ptr, w, h) {
  if (image.width !== w || image.height !== h) image = ctx.createImageData(w, h);
  const src = Module.HEAPU8.subarray(ptr, ptr + w * h * 4);
  image.data.set(src);
  ctx.putImageData(image, 0, 0);
  frameCount++;
  if (!firstFrame) {
    firstFrame = true;
    setStatus('Running');
    hideOverlay();
    playIntro();
  }
}

// --------------------------------------------------------------------------
// Intro movie
// --------------------------------------------------------------------------
// The Mac game plays its 98-second opening movie (FN.MooV, Cinepak) through
// QuickTime, which Executor does not implement.  The movie is transcoded from
// the original data fork + MooV resource to fn-intro.webm and shown over the
// canvas as soon as the Mac boots; the game itself is already at the bridge
// underneath.  Click, any key or the Skip button jumps straight to the bridge.
let moviePlaying = false;

function playIntro() {
  if (moviePlaying) return;
  moviePlaying = true;
  introMuted = true; // keep the emulator's sound (game music) out of the movie's audio
  movie.classList.remove('hidden');
  applyVolume();
  try { movieVideo.currentTime = 0; } catch {}
  const p = movieVideo.play();
  if (p && p.catch) p.catch(() => endIntro());
}

function endIntro() {
  if (!moviePlaying) return;
  moviePlaying = false;
  introMuted = false;
  try { movieVideo.pause(); } catch {}
  movie.classList.add('hidden');
  applyVolume();
  canvas.focus();
}

movieVideo.addEventListener('ended', endIntro);
movieSkip.addEventListener('click', (e) => { e.stopPropagation(); endIntro(); });
movie.addEventListener('click', endIntro);
window.addEventListener('keydown', (e) => {
  if (!moviePlaying) return;
  e.preventDefault();
  e.stopPropagation();
  endIntro();
}, true);

function beep() {
  if (!audio || audio.state !== 'running' || muted) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = 'triangle';
  osc.frequency.value = 880;
  gain.gain.value = 0.18;
  osc.connect(gain).connect(master);
  osc.start();
  osc.stop(audio.currentTime + 0.12);
}

function audioChunk(ptr, n, rate, stream) {
  const src = Module.HEAPU8.subarray(ptr, ptr + n);
  let level = 0;
  for (let i = 0; i < n; i++) level += Math.abs(src[i] - 128);
  Module.audioLevel = (Module.audioLevel || 0) + level;
  Module.audioBuffers = (Module.audioBuffers || 0) + 1;

  if (!audio || audio.state !== 'running' || muted) return;
  const now = audio.currentTime;
  // Keep roughly 100–450 ms queued.  If we fell behind, restart slightly ahead.
  if (audioAt[stream] < now) audioAt[stream] = now + 0.1;
  else if (audioAt[stream] > now + 0.45) return;

  const buf = audio.createBuffer(1, n, rate);
  const out = buf.getChannelData(0);
  for (let i = 0; i < n; i++) out[i] = (src[i] - 128) / 128;
  const node = audio.createBufferSource();
  node.buffer = buf;
  node.connect(master);
  node.start(audioAt[stream]);
  audioAt[stream] += n / rate;
}

// --------------------------------------------------------------------------
// Module
// --------------------------------------------------------------------------
var Module = {
  arguments: [],
  locateFile: (f) => f + '?v=' + BUILD,
  print: (t) => console.log(t),
  printErr: (t) => console.warn(t),
  setStatus: (t) => { if (t && t !== 'Running...') setStatus(t); },
  executorSetMode(w, h) { setCanvasSize(w, h); },
  executorBlit(ptr, w, h) { blit(ptr, w, h); },
  executorAudio(ptr, n, rate, stream) { audioChunk(ptr, n, rate, stream); },
  executorBeep() { beep(); },
  executorExited() {
    setStatus('Application quit');
    showOverlay('Application quit', 'The Macintosh application has exited. Boot the machine again to restart.', true);
  },
  onRuntimeInitialized() {
    if (!gameBytes) return;
    canvas.focus();
    try {
      Module.callMain([...GAME.args, '/games/' + GAME.id + '/' + GAME.app]);
    } catch (e) {
      showError(e);
    }
  },
  onAbort(what) {
    showError(new Error(String(what || 'emulator aborted')));
  },
};

// --------------------------------------------------------------------------
// Loading and MEMFS
// --------------------------------------------------------------------------
function setStatus(t) { statusEl.textContent = t; }

function setProgress(pct) {
  progressBar.style.width = Math.max(0, Math.min(100, pct)) + '%';
}

function showOverlay(title, text, showRestart = false) {
  overlayTitle.textContent = title;
  overlayText.textContent = text;
  overlay.classList.remove('hidden');
  if (showRestart) {
    bootButton.hidden = false;
    bootButton.textContent = 'Boot again';
  }
}

function hideOverlay() { overlay.classList.add('hidden'); }

function showError(e) {
  console.error(e);
  overlayTitle.textContent = 'Flying Nightmares could not start';
  overlayText.textContent = String(e && e.message ? e.message : e);
  overlay.classList.remove('hidden');
  overlay.classList.add('error');
  progressBar.style.width = '100%';
  progressBar.style.background = 'linear-gradient(90deg,#d65c5c,#ff9c5c)';
  bootButton.hidden = false;
  bootButton.textContent = 'Retry';
  bootButton.onclick = () => location.reload();
  setStatus('Error');
}

async function fetchWithProgress(url, label) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} — ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body) {
    const buf = await res.arrayBuffer();
    setProgress(100);
    return new Uint8Array(buf);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (total) {
      setProgress((got / total) * 90);
      setStatus(`${label} ${(got / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB`);
    } else {
      setStatus(`${label} ${(got / 1048576).toFixed(1)} MB`);
    }
  }
  const out = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  setProgress(90);
  return out;
}

async function prepareGame() {
  const base = 'games/' + GAME.id;
  setStatus('Loading game data…');
  setProgress(3);
  const manifestRes = await fetch(base + '.json', { cache: 'no-cache' });
  if (!manifestRes.ok) throw new Error(`${manifestRes.status} — ${base}.json`);
  gameManifest = await manifestRes.json();
  gameBytes = await fetchWithProgress(base + '.data', 'Game data');
  setProgress(100);
  setStatus('Ready');
  overlayTitle.textContent = 'Ready to fly';
  overlayText.textContent = 'Click “Boot the Mac” to start the emulator. The first click also unlocks sound.';
  bootButton.hidden = false;
  bootButton.textContent = 'Boot the Mac';
}

function mountGame() {
  for (const d of gameManifest.dirs) Module.FS.mkdirTree(d);
  for (const f of gameManifest.files) {
    Module.FS.writeFile(f.name, gameBytes.subarray(f.start, f.end));
  }
}

function bootEmulator() {
  if (booted || booting || !gameBytes) return;
  booting = true;
  bootButton.disabled = true;
  startAudio();
  overlayTitle.textContent = 'Booting the Macintosh';
  overlayText.textContent = 'Initialising the 68k toolbox and mounting the game…';
  progressBar.style.width = '0%';
  setProgress(20);
  setStatus('Starting Executor…');

  Module.preRun = [() => {
    mountGame();
    setProgress(55);
  }];

  const script = document.createElement('script');
  script.src = 'executor.js?v=' + BUILD;
  script.async = false;
  script.onload = () => {
    booted = true;
    setProgress(75);
    setStatus('Running…');
  };
  script.onerror = () => showError(new Error('executor.js failed to load'));
  document.body.appendChild(script);
}

// --------------------------------------------------------------------------
// Mouse
// --------------------------------------------------------------------------
const isMacFn = (n) => typeof Module[n] === 'function';

function macPoint(e) {
  const r = canvas.getBoundingClientRect();
  return [
    Math.round((e.clientX - r.left) * canvas.width / r.width),
    Math.round((e.clientY - r.top) * canvas.height / r.height),
  ];
}

let menuHold = false;
let menuDownAt = 0;
let pendingUp = null;

function mouseMove(x, y) {
  if (isMacFn('_executor_mouse_moved')) Module._executor_mouse_moved(x, y);
}
function mouseButton(down, x, y) {
  if (isMacFn('_executor_mouse_button')) Module._executor_mouse_button(down ? 1 : 0, x, y);
}

canvas.addEventListener('pointermove', (e) => {
  if (!isMacFn('_executor_mouse_moved')) return;
  const [x, y] = macPoint(e);
  mouseMove(x, y);
});

canvas.addEventListener('pointerdown', (e) => {
  if (!e.isPrimary || !isMacFn('_executor_mouse_button')) return;
  canvas.focus();
  canvas.setPointerCapture(e.pointerId);
  startAudio();
  const [x, y] = macPoint(e);
  mouseMove(x, y);
  if (pendingUp) { clearTimeout(pendingUp); pendingUp = null; }
  mouseButton(true, x, y);
  menuHold = y < 22; // the Mac menu bar
  menuDownAt = performance.now();
  e.preventDefault();
});

function endPointer(e) {
  if (!e.isPrimary || !isMacFn('_executor_mouse_button')) return;
  const [x, y] = macPoint(e);
  mouseMove(x, y);
  const sendUp = () => { mouseButton(false, x, y); pendingUp = null; };
  if (menuHold) {
    const elapsed = performance.now() - menuDownAt;
    // A tap on the menu bar is too quick for the Mac's menu tracking loop.
    // Hold the button a little longer so the menu actually appears.
    if (elapsed < 320) pendingUp = setTimeout(sendUp, 320 - elapsed);
    else sendUp();
  } else {
    sendUp();
  }
  menuHold = false;
}

for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, endPointer);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// --------------------------------------------------------------------------
// Keyboard
// --------------------------------------------------------------------------
// Mac virtual key codes, indexed by KeyboardEvent.code.
const KEYS = {
  KeyA:0x00,KeyS:0x01,KeyD:0x02,KeyF:0x03,KeyH:0x04,KeyG:0x05,KeyZ:0x06,KeyX:0x07,KeyC:0x08,KeyV:0x09,
  KeyB:0x0B,KeyQ:0x0C,KeyW:0x0D,KeyE:0x0E,KeyR:0x0F,KeyY:0x10,KeyT:0x11,Digit1:0x12,Digit2:0x13,Digit3:0x14,
  Digit4:0x15,Digit6:0x16,Digit5:0x17,Equal:0x18,Digit9:0x19,Digit7:0x1A,Minus:0x1B,Digit8:0x1C,Digit0:0x1D,
  BracketRight:0x1E,KeyO:0x1F,KeyU:0x20,BracketLeft:0x21,KeyI:0x22,KeyP:0x23,Enter:0x24,KeyL:0x25,KeyJ:0x26,
  Quote:0x27,KeyK:0x28,Semicolon:0x29,Backslash:0x2A,Comma:0x2B,Slash:0x2C,KeyN:0x2D,KeyM:0x2E,Period:0x2F,
  Tab:0x30,Space:0x31,Backquote:0x32,Backspace:0x33,Escape:0x35,MetaLeft:0x37,MetaRight:0x37,ShiftLeft:0x38,
  ShiftRight:0x38,CapsLock:0x39,AltLeft:0x3A,AltRight:0x3A,ControlLeft:0x3B,ControlRight:0x3B,
  NumpadDecimal:0x41,NumpadMultiply:0x43,NumpadAdd:0x45,NumLock:0x47,NumpadDivide:0x4B,NumpadEnter:0x4C,
  NumpadSubtract:0x4E,NumpadEqual:0x51,Numpad0:0x52,Numpad1:0x53,Numpad2:0x54,Numpad3:0x55,Numpad4:0x56,
  Numpad5:0x57,Numpad6:0x58,Numpad7:0x59,Numpad8:0x5B,Numpad9:0x5C,F5:0x60,F6:0x61,F7:0x62,F3:0x63,F8:0x64,
  F9:0x65,F11:0x67,F10:0x6D,F12:0x6F,Home:0x73,PageUp:0x74,Delete:0x75,F4:0x76,End:0x77,F2:0x78,PageDown:0x79,
  F1:0x7A,ArrowLeft:0x7B,ArrowRight:0x7C,ArrowDown:0x7D,ArrowUp:0x7E,
};

function macKey(down, code) {
  const k = KEYS[code];
  if (k === undefined || !isMacFn('_executor_key')) return false;
  startAudio();
  Module._executor_key(down ? 1 : 0, k);
  return true;
}
window.macKey = macKey;

// The Mac game polls the keyboard state in its own loop, so a browser key tap
// (keydown and keyup a millisecond apart) can fall between two polls and be
// missed entirely. Keep the Mac key down for at least KEY_MIN_HOLD_MS.
const KEY_MIN_HOLD_MS = 120;
const keyDownAt = new Map();

for (const type of ['keydown', 'keyup']) {
  canvas.addEventListener(type, (e) => {
    if (type === 'keydown' && e.repeat) {
      if (KEYS[e.code] !== undefined) e.preventDefault();
      return;
    }
    if (e.code === 'F11') {
      e.preventDefault();
      toggleFullscreen();
      return;
    }
    if (type === 'keydown') {
      if (macKey(true, e.code)) {
        keyDownAt.set(e.code, performance.now());
        e.preventDefault();
      }
      return;
    }
    const k = KEYS[e.code];
    if (k === undefined || !isMacFn('_executor_key')) return;
    const at = keyDownAt.get(e.code);
    keyDownAt.delete(e.code);
    e.preventDefault();
    const wait = at === undefined ? 0 : KEY_MIN_HOLD_MS - (performance.now() - at);
    if (wait > 0) setTimeout(() => Module._executor_key(0, k), wait);
    else Module._executor_key(0, k);
  });
}

// --------------------------------------------------------------------------
// Mac menu macros
// --------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pickMacMenuItem(x, menuY, itemY) {
  // Click-and-hold the menu, drag to the item, release.
  mouseMove(x, 14);
  mouseButton(true, x, 14);
  await sleep(360);
  mouseMove(x, itemY);
  await sleep(360);
  mouseButton(false, x, itemY);
}

async function startGame() {
  if (!booted) return;
  const btn = $('btn-start');
  btn.disabled = true;
  try {
    startAudio();
    canvas.focus();
    // File menu at x≈40; Start Game is the fifth item at y≈87.
    await pickMacMenuItem(40, 14, 87);
    await sleep(900);
    setStatus('Started — click the centre console for the tactical map');
  } finally {
    btn.disabled = false;
  }
}

async function openMap() {
  if (!booted) return;
  const btn = $('btn-map');
  btn.disabled = true;
  try {
    startAudio();
    canvas.focus();
    mouseMove(320, 270);
    mouseButton(true, 320, 270);
    await sleep(180);
    mouseButton(false, 320, 270);
    await sleep(600);
    setStatus('Tactical map');
  } finally {
    btn.disabled = false;
  }
}

$('btn-start').addEventListener('click', startGame);
$('btn-map').addEventListener('click', openMap);
bootButton.addEventListener('click', () => {
  if (gameBytes) {
    if (booted) location.reload();
    else bootEmulator();
  }
});

// --------------------------------------------------------------------------
// Settings / shell
// --------------------------------------------------------------------------
const settings = {
  volume: Number(localStorage.getItem('fn.volume') ?? 55),
  mute: localStorage.getItem('fn.mute') === '1',
  smooth: localStorage.getItem('fn.smooth') === '1',
  crt: localStorage.getItem('fn.crt') !== '0',
};

function applySettings() {
  volume = settings.volume / 100;
  muted = settings.mute;
  applyVolume();
  document.body.classList.toggle('smooth', settings.smooth);
  document.body.classList.toggle('no-crt', !settings.crt);
  $('volume').value = settings.volume;
  $('mute').checked = settings.mute;
  $('smooth').checked = settings.smooth;
  $('crt').checked = settings.crt;
  localStorage.setItem('fn.volume', settings.volume);
  localStorage.setItem('fn.mute', settings.mute ? '1' : '0');
  localStorage.setItem('fn.smooth', settings.smooth ? '1' : '0');
  localStorage.setItem('fn.crt', settings.crt ? '1' : '0');
}

$('volume').addEventListener('input', (e) => { settings.volume = Number(e.target.value); applySettings(); });
$('mute').addEventListener('change', (e) => { settings.mute = e.target.checked; applySettings(); });
$('smooth').addEventListener('change', (e) => { settings.smooth = e.target.checked; applySettings(); });
$('crt').addEventListener('change', (e) => { settings.crt = e.target.checked; applySettings(); });

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else $('app').requestFullscreen().catch(() => {});
}
$('btn-fullscreen').addEventListener('click', toggleFullscreen);
$('btn-reset').addEventListener('click', () => location.reload());
document.addEventListener('fullscreenchange', () => {
  $('btn-fullscreen').textContent = document.fullscreenElement ? 'Windowed' : 'Fullscreen';
});

// A small non-invasive frame counter.  Executor presents when it yields, which
// is also when the browser gets a chance to deliver input.
setInterval(() => {
  const now = performance.now();
  const dt = (now - lastFpsAt) / 1000;
  if (dt > 0.9) {
    const fps = frameCount / dt;
    fpsEl.textContent = fps > 0.5 ? `${fps.toFixed(0)} fps` : '';
    frameCount = 0;
    lastFpsAt = now;
  }
}, 1000);

// --------------------------------------------------------------------------
// Boot
// --------------------------------------------------------------------------
applySettings();
prepareGame().catch(showError);
