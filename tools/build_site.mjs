// Assemble the static site into dist/ — everything in web/ is already the
// finished static site (no bundler, no transpile step), so "build" is a copy
// plus a small sanity check.
//
//   npm run build   -> dist/   (serve it with any static web server)
//   npm run serve   -> serves web/ directly at http://localhost:8080/
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(ROOT, 'web');
const OUT = path.join(ROOT, 'dist');

const REQUIRED = [
  'index.html', 'style.css', 'app.js', 'executor.js', 'executor.wasm',
  'fn-intro.webm', 'games/flying-nightmares.json', 'games/flying-nightmares.data',
];

for (const f of REQUIRED) {
  if (!fs.existsSync(path.join(SRC, f))) {
    console.error('missing web/' + f);
    process.exit(1);
  }
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(SRC, OUT, { recursive: true });
console.log('static site written to dist/ (' + REQUIRED.length + ' required files checked)');
