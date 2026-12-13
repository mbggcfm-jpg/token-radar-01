// Token launch radar — entry point (Node 22, standard library only).
//
// Run contract (kit starter): reads the sealed snapshot from
// /input/snapshot.json (or --input <file|dir>), ranks the tokenless,
// non-wrapper protocols by implied launch value with lib/model.ts, and
// writes into /output (or --output <dir>, or $MAKEFUN_OUTPUT_DIR locally):
//   board.json      the full ranked board (>= 100 rows)
//   data.js         the same board embedded for the static dashboard
//   dashboard/      copy of this repo's dashboard/ (data.js refreshed)
//   screenshots/    copy of this repo's screenshots/ (3 images)
//   dossier.json    written last with vendor/makefun-board.ts buildDossier
//
// Local check:
//   MAKEFUN_OUTPUT_DIR=/tmp/radar-out node main.ts \
//     --input ../token-radar-01-kit/input/snapshot.json

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildBoard, normalizeProtocol } from "./lib/model.ts";
import type { ProtocolRecord } from "./lib/model.ts";
import { buildDossier } from "./vendor/makefun-board.ts";

const root = dirname(fileURLToPath(import.meta.url));

/** The scorer's own caps (reference/gate.json), as the kit starter states. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> (or --name=<value>) out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

// ---------------------------------------------------------------------------
// Snapshot loading: /input/snapshot.json in the grader, --input locally.
// ---------------------------------------------------------------------------

const ARRAY_KEYS = ["protocols", "items", "results", "data", "board", "rows", "entries", "list"];

function looksLikeProtocolArray(v: unknown): v is unknown[] {
  if (!Array.isArray(v) || v.length === 0) return false;
  const sample = v.slice(0, 20);
  const hits = sample.filter(
    (x) =>
      x !== null &&
      typeof x === "object" &&
      ("name" in (x as object) || "slug" in (x as object) || "tvl" in (x as object)),
  ).length;
  return hits >= Math.max(1, Math.floor(sample.length / 2));
}

function digProtocolArray(value: unknown, depth = 0): unknown[] | null {
  if (looksLikeProtocolArray(value)) return value;
  if (!value || typeof value !== "object" || depth > 4) return null;
  const obj = value as Record<string, unknown>;
  for (const key of ARRAY_KEYS) {
    const found = digProtocolArray(obj[key], depth + 1);
    if (found) return found;
  }
  for (const v of Object.values(obj)) {
    const found = digProtocolArray(v, depth + 1);
    if (found) return found;
  }
  return null;
}

interface SnapshotData {
  records: ProtocolRecord[];
  source: string;
  watchlist: string[];
  asOf: string | null;
}

function extractSnapshot(value: unknown, label: string): SnapshotData | null {
  const arr = digProtocolArray(value);
  if (!arr) return null;
  const records = arr
    .map((raw) => normalizeProtocol(raw))
    .filter((p): p is ProtocolRecord => p !== null);
  if (records.length === 0) return null;
  let watchlist: string[] = [];
  let asOf: string | null = null;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.watchlist)) {
      watchlist = obj.watchlist
        .map((w) =>
          typeof w === "string"
            ? w
            : w && typeof w === "object"
              ? String((w as Record<string, unknown>).slug ?? "")
              : "",
        )
        .filter(Boolean);
    }
    if (typeof obj.as_of === "string") asOf = obj.as_of;
    if (typeof obj.asOf === "string") asOf = obj.asOf;
  }
  return { records, source: label, watchlist, asOf };
}

function loadSnapshot(): SnapshotData {
  const inputArg = arg("input", process.env.SNAPSHOT_PATH ?? "/input");
  const inputFile = inputArg.endsWith(".json") ? inputArg : join(inputArg, "snapshot.json");
  if (!existsSync(inputFile)) {
    process.stderr.write(
      `token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`,
    );
    process.exit(2);
  }
  const parsed: unknown = JSON.parse(readFileSync(inputFile, "utf8"));
  const snap = extractSnapshot(parsed, `sealed snapshot at ${inputFile}`);
  if (!snap) {
    process.stderr.write(`token radar: ${inputFile} holds no protocol records\n`);
    process.exit(1);
  }
  return snap;
}

// ---------------------------------------------------------------------------

function fmtUsd(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
  return `$${n.toFixed(0)}`;
}

/** Copy one directory's regular files into `to`, skipping dotfiles. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith(".")) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

function main(): void {
  const startedAt = new Date().toISOString();
  const out = arg("output", process.env.MAKEFUN_OUTPUT_DIR ?? "/output");
  const { records, source, watchlist, asOf } = loadSnapshot();
  const { rows, stats } = buildBoard(records, 100, watchlist);
  const watchlistCovered = rows.filter((r) => r.watchlist).length;

  if (rows.length < 100) {
    process.stderr.write(
      `token radar: board has ${rows.length} rows (< 100); the snapshot only yielded ` +
        `${stats.candidates} tokenless candidates out of ${stats.snapshotSize} protocols\n`,
    );
    process.exit(1);
  }

  const board = {
    title: "Token Launch Radar",
    generatedAt: startedAt,
    snapshotAsOf: asOf,
    source,
    watchlist: { total: watchlist.length, covered: watchlistCovered },
    method:
      "Tokenless, non-wrapper protocols from the sealed DefiLlama snapshot, ranked by " +
      "implied launch FDV: category TVL/fee multiples blended geometrically, adjusted " +
      "for 7d momentum, chain breadth and tokenless age. Airdrop estimate assumes an " +
      "8% community allocation.",
    stats,
    rows,
  };

  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "board.json"), JSON.stringify(board, null, 2) + "\n");
  // Embedded copy for the static dashboard: file:// pages cannot fetch JSON,
  // and the brief requires rendering with no network. The dashboard page
  // reads data.js beside itself; the contract also puts one at /output.
  const dataScript = `window.BOARD = ${JSON.stringify(board)};\n`;
  writeFileSync(join(out, "data.js"), dataScript);

  copyFiles(join(root, "dashboard"), join(out, "dashboard"));
  writeFileSync(join(out, "dashboard", "data.js"), dataScript);

  const shots = copyFiles(join(root, "screenshots"), join(out, "screenshots"));
  if (shots.length < 3) {
    process.stderr.write(
      `token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? "" : "s"}: ` +
        `hand in 3, the board, a detail view and a filtered view\n`,
    );
    process.exit(1);
  }
  for (const name of shots) {
    if (!IMAGE_NAME.test(name)) {
      process.stderr.write(
        `token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`,
      );
      process.exit(1);
    }
  }

  // The dossier is written last: the scorer rebuilds it from this /output
  // and compares bytes.
  writeFileSync(
    join(out, "dossier.json"),
    buildDossier(out, {
      text_max_bytes: TEXT_MAX_BYTES,
      screenshots: SCREENSHOT_CAPS,
      dashboard: { max_files: 400, max_bytes: 4_194_304 },
    }),
  );

  console.log(`snapshot: ${stats.snapshotSize} protocols (${source})`);
  console.log(
    `excluded: ${stats.withToken} with token, ${stats.wrappersExcluded} wrappers; ` +
      `ranked ${stats.candidates} candidates`,
  );
  console.log(`board: ${rows.length} rows, total implied FDV ${fmtUsd(stats.totalImpliedFdvUsd)}`);
  for (const r of rows.slice(0, 5)) {
    console.log(
      `  #${r.rank} ${r.name} (${r.category}) TVL ${fmtUsd(r.tvlUsd)} -> implied FDV ${fmtUsd(r.impliedFdvUsd)}`,
    );
  }
  console.log(
    `wrote ${join(out, "board.json")}, ${join(out, "data.js")}, ` +
      `${join(out, "dashboard")}, ${join(out, "screenshots")} (${shots.length} images), ` +
      `${join(out, "dossier.json")}`,
  );
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
