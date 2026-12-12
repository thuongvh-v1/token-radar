// Token Launch Radar — entrypoint (Node 22, standard library only).
//
// Reads the sealed DefiLlama snapshot, fits the value and odds models in lib/model.ts,
// ranks every pre-token candidate by expected value, and writes the artifacts the gate
// checks: board.json, the dashboard data (data.js beside the page), dashboard/ and
// screenshots/ copied across, and dossier.json built by the vendored make.fun library.
//
// Grader contract: snapshot at /input/snapshot.json, output at /output, no network,
// two runs byte-identical. Locally:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

// The scorer's caps: dossier text 64 KiB, at most 4 screenshots of 512 KiB,
// dashboard at most 400 files and 4 MiB.
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function argValue(name: string, fallback: string): string {
  const argv = process.argv.slice(2);
  const at = argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < argv.length) return argv[at + 1] as string;
  const withEquals = argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

function fail(message: string): never {
  process.stderr.write(`token radar: ${message}\n`);
  process.exit(1);
}

const inputArg = argValue('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}; pass --input <snapshot.json|directory>\n`);
  process.exit(2);
}
const outDir = argValue('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) fail(`the model wrote a board the gate refuses: ${issue}`);

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), dataScript(radar));

/** Copy a directory's regular files across, skipping dotfiles; returns the names copied. */
function copyDirectory(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashboardFiles = copyDirectory(join(here, 'dashboard'), join(outDir, 'dashboard'));
if (!dashboardFiles.includes('index.html')) fail('dashboard/index.html is missing');
const shots = copyDirectory(join(here, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3) fail(`screenshots/ holds ${shots.length} images; hand in 3-4 (board, detail, filtered, farm plan)`);
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) fail(`screenshots/${name}: name must be letters, digits and . _ -, 1-128 characters`);
}

// Dossier last: the scorer rebuilds it from this output directory and compares bytes.
writeFileSync(
  join(outDir, 'dossier.json'),
  buildDossier(outDir, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: DASHBOARD_CAPS }),
);

const accounted = radar.meta.accounting.reduce((s, a) => s + a.count, 0);
process.stdout.write(
  `token radar: ${radar.meta.totalProtocols} protocols accounted (${accounted} set aside with reasons, ` +
    `${radar.meta.rankedCount} ranked, watchlist ${radar.meta.watchlistCount}/${radar.meta.watchlistCount} covered)\n` +
    `token radar: value model CV median fold error x${radar.valueModel.cvMedianFoldError.toFixed(2)}, ` +
    `odds model CV AUC ${radar.oddsModel.cvAuc.toFixed(3)} Brier ${radar.oddsModel.cvBrier.toFixed(3)}\n` +
    `token radar: wrote board.json (${board.length} rows), data.js, dashboard/ (${dashboardFiles.length} files), ` +
    `screenshots/ (${shots.length} images), dossier.json to ${outDir}\n`,
);
