// Token launch radar — entry point (Node 22).
//
// Reads the sealed snapshot through vendor/makefun-board.ts, ranks the
// tokenless, non-wrapper protocols by implied launch value, and writes:
//   out/board.json      the full ranked board (>= 100 rows)
//   out/dossier.json    run dossier: inputs, method, coverage, top entries
//   dashboard/data.js   the same board embedded for the static dashboard,
//                       so the page renders with no network at all
//
// Run: node main.ts

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildBoard, normalizeProtocol } from "./lib/model.ts";
import type { ProtocolRecord } from "./lib/model.ts";

const root = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Snapshot loading.
//
// The vendor module is the kit's data interface; its exact export shape is
// treated defensively. We accept, in order:
//   - a function export (default or named) returning the snapshot or a
//     promise of it: loadSnapshot / getSnapshot / snapshot / protocols /
//     getProtocols / board / data / load / read
//   - a plain export holding the snapshot: protocols / snapshot / data /
//     board / default
// and then dig the protocol array out of whatever came back, however deeply
// it is nested under keys like protocols/items/results/data.
// ---------------------------------------------------------------------------

const FUNCTION_EXPORTS = [
  "loadSnapshot",
  "getSnapshot",
  "snapshot",
  "getProtocols",
  "protocols",
  "board",
  "getBoard",
  "load",
  "read",
  "data",
  "default",
];
const VALUE_EXPORTS = ["protocols", "snapshot", "data", "board", "items", "default"];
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
  // Last resort: any nested array that looks like protocols.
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

// The sealed snapshot ships as input/snapshot.json in the kit. Where exactly
// it sits relative to this program depends on how the entry is unpacked, so
// probe the plausible locations (and $SNAPSHOT_PATH) instead of assuming one.
async function loadSnapshotFile(): Promise<SnapshotData | null> {
  const candidates: string[] = [];
  if (process.env.SNAPSHOT_PATH) candidates.push(process.env.SNAPSHOT_PATH);
  candidates.push(
    join(root, "input", "snapshot.json"),
    join(root, "snapshot.json"),
    join(root, "..", "input", "snapshot.json"),
    join(root, "..", "token-radar-01-kit", "input", "snapshot.json"),
    join(root, "..", "token-radar-kit", "input", "snapshot.json"),
  );
  // Sibling kit directories, whatever they are named.
  try {
    const parent = join(root, "..");
    for (const entry of await readdir(parent)) {
      candidates.push(join(parent, entry, "input", "snapshot.json"));
    }
  } catch {
    // No readable parent directory; the explicit candidates still apply.
  }
  for (const path of candidates) {
    try {
      const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
      const snap = extractSnapshot(parsed, `sealed snapshot at ${path}`);
      if (snap) return snap;
    } catch {
      // Missing or unreadable candidate; try the next one.
    }
  }
  return null;
}

async function loadSnapshotRecords(): Promise<SnapshotData> {
  const fromFile = await loadSnapshotFile();
  if (fromFile) return fromFile;

  const vendorPath = join(root, "vendor", "makefun-board.ts");
  let mod: Record<string, unknown>;
  try {
    mod = (await import(vendorPath)) as Record<string, unknown>;
  } catch (err) {
    throw new Error(
      `no snapshot file found and could not import vendor/makefun-board.ts: ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const attempts: Array<{ label: string; value: unknown }> = [];
  for (const name of FUNCTION_EXPORTS) {
    const fn = mod[name];
    if (typeof fn === "function") {
      try {
        attempts.push({ label: `${name}()`, value: await (fn as () => unknown)() });
      } catch {
        // A loader that needs arguments is not our loader; keep trying.
      }
    }
  }
  for (const name of VALUE_EXPORTS) {
    if (mod[name] !== undefined && typeof mod[name] !== "function") {
      attempts.push({ label: name, value: mod[name] });
    }
  }
  // The module namespace itself may be the snapshot container.
  attempts.push({ label: "module", value: mod });

  for (const attempt of attempts) {
    const snap = extractSnapshot(
      attempt.value,
      `vendor/makefun-board.ts via ${attempt.label}`,
    );
    if (snap) return snap;
  }
  throw new Error(
    "no sealed snapshot found (looked for input/snapshot.json around the program " +
      "and in vendor/makefun-board.ts exports: " +
      `${Object.keys(mod).join(", ") || "none"})`,
  );
}

// ---------------------------------------------------------------------------

function fmtUsd(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
  return `$${n.toFixed(0)}`;
}

async function main(): Promise<void> {
  const startedAt = new Date().toISOString();
  const { records, source, watchlist, asOf } = await loadSnapshotRecords();
  const { rows, stats } = buildBoard(records, 100, watchlist);
  const watchlistCovered = rows.filter((r) => r.watchlist).length;

  if (rows.length < 100) {
    console.warn(
      `warning: board has ${rows.length} rows (< 100); the snapshot only yielded ` +
        `${stats.candidates} tokenless candidates out of ${stats.snapshotSize} protocols`,
    );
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

  const dossier = {
    competition: "token-radar-01",
    generatedAt: startedAt,
    source,
    coverage: {
      snapshotProtocols: stats.snapshotSize,
      alreadyHasToken: stats.withToken,
      wrappersExcluded: stats.wrappersExcluded,
      candidatesRanked: stats.candidates,
      boardRows: stats.boardSize,
      watchlistTotal: watchlist.length,
      watchlistCovered,
      totalImpliedFdvUsd: stats.totalImpliedFdvUsd,
    },
    method: board.method,
    filters: [
      "no recorded token (symbol / gecko / cmc / token address / mcap / price all absent)",
      "not a wrapped, staked, bridged or liquid-staking product of a trading asset",
      "usage floor TVL >= $100K or recorded fees, relaxed only if the board would fall below 100 rows",
    ],
    top10: rows.slice(0, 10).map((r) => ({
      rank: r.rank,
      name: r.name,
      category: r.category,
      tvlUsd: r.tvlUsd,
      impliedFdvUsd: r.impliedFdvUsd,
      impliedAirdropUsd: r.impliedAirdropUsd,
      confidence: r.confidence,
    })),
    categories: Object.entries(
      rows.reduce<Record<string, number>>((acc, r) => {
        acc[r.category] = (acc[r.category] ?? 0) + 1;
        return acc;
      }, {}),
    )
      .sort((a, b) => b[1] - a[1])
      .map(([category, count]) => ({ category, count })),
  };

  await mkdir(join(root, "out"), { recursive: true });
  await mkdir(join(root, "dashboard"), { recursive: true });
  await writeFile(join(root, "out", "board.json"), JSON.stringify(board, null, 2) + "\n");
  await writeFile(join(root, "out", "dossier.json"), JSON.stringify(dossier, null, 2) + "\n");
  // Embedded copy for the static dashboard: file:// pages cannot fetch JSON,
  // and the brief requires rendering with no network.
  await writeFile(
    join(root, "dashboard", "data.js"),
    `window.BOARD = ${JSON.stringify(board)};\n`,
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
  console.log("wrote out/board.json, out/dossier.json, dashboard/data.js");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
