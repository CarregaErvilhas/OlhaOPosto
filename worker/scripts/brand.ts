// Copies the group's shared files from the brand/ submodule
// (CarregaErvilhas/Brand) into public/: the group page's mascots, install.js,
// vizinho, and group.json. The copies are ignored by git. Also ensures the
// cabosolto/ submodule (CarregaErvilhas/CaboSolto) is checked out because
// src/trip.ts and src/mcp.ts import cabosolto/volta.js. Runs from
// scripts/vendor.ts (before `wrangler dev` and every deploy) and before
// `npm test`.
//
// An absent submodule is fetched here, so a clone without it (a fresh one,
// or a build service that does not check out submodules) still builds. So is
// one too old to have what this repo uses; any other is left as it is.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const REPO = join(import.meta.dirname, '..', '..');
const BRAND = join(REPO, 'brand');
const CABOSOLTO = join(REPO, 'cabosolto');
const PUBLIC = join(REPO, 'worker', 'public');

const FILES = ['install.js', 'vizinho.js', 'vizinho.css', 'group.json'] as const;

if (FILES.some((f) => !existsSync(join(BRAND, f)))) {
  console.log('brand: submodule missing or behind pin, updating it');
  execFileSync('git', ['-C', REPO, 'submodule', 'update', '--init', '--depth', '1', 'brand'], { stdio: 'inherit' });
}
// A checkout from before the engine read the one list has no readMissions, which src/trip.ts imports.
const engine = join(CABOSOLTO, 'volta.js');
if (!existsSync(engine) || !readFileSync(engine, 'utf8').includes('export function readMissions(')) {
  console.log('cabosolto: submodule missing or behind pin, updating it');
  execFileSync('git', ['-C', REPO, 'submodule', 'update', '--init', '--depth', '1', 'cabosolto'], { stdio: 'inherit' });
}

const mascots = readdirSync(join(BRAND, 'grupo')).filter((f) => f.endsWith('.svg'));
rmSync(join(PUBLIC, 'grupo'), { recursive: true, force: true });
mkdirSync(join(PUBLIC, 'grupo'), { recursive: true });
for (const f of mascots) copyFileSync(join(BRAND, 'grupo', f), join(PUBLIC, 'grupo', f));
for (const f of FILES) {
  copyFileSync(join(BRAND, f), join(PUBLIC, f));
}
console.log(`brand: ${mascots.length} mascots, install.js and vizinho in public/`);
