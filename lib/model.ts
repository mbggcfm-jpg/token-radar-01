// Token launch radar: ranking model.
//
// Given a sealed snapshot of every protocol DefiLlama tracks, find the ones
// that still record no token and are not a wrapped or staked product of a
// token that already trades, then rank them by what a launch would be worth.
//
// The valuation is deliberately transparent: every row carries the inputs and
// the multipliers that produced its implied fully-diluted value, so a reader
// can disagree with a number and see exactly where it came from.

export interface ProtocolRecord {
  name: string;
  slug: string;
  category: string;
  chains: string[];
  tvlUsd: number;
  fees30dUsd: number | null;
  revenue30dUsd: number | null;
  volume30dUsd: number | null;
  change7dPct: number | null;
  listedAt: number | null; // unix seconds, when known
  url: string | null;
  description: string | null;
  hasToken: boolean;
  raw: Record<string, unknown>;
}

export interface BoardRow {
  rank: number;
  name: string;
  slug: string;
  category: string;
  chains: string[];
  tvlUsd: number;
  fees30dUsd: number | null;
  revenue30dUsd: number | null;
  impliedFdvUsd: number;
  impliedAirdropUsd: number; // assumed community allocation share of FDV
  score: number; // 0..100, relative within the board
  confidence: "high" | "medium" | "low";
  signals: string[];
  farmPlan: string[];
  url: string | null;
  description: string | null;
  watchlist: boolean;
  valuation: {
    tvlMultiple: number;
    feeMultiple: number | null;
    baseUsd: number;
    momentumFactor: number;
    breadthFactor: number;
    ageFactor: number;
  };
}

// Category priors: how the market has tended to price a fresh token against
// the protocol's TVL and its annualised fees. Lending and DEX tokens trade
// rich to TVL; bridges and yield wrappers trade cheap because the value sits
// in the underlying asset, not the wrapper.
const CATEGORY_PRIORS: Record<string, { tvl: number; fees: number }> = {
  dex: { tvl: 0.9, fees: 14 },
  "dex aggregator": { tvl: 1.4, fees: 18 },
  lending: { tvl: 0.55, fees: 12 },
  "cdp": { tvl: 0.35, fees: 10 },
  derivatives: { tvl: 1.1, fees: 15 },
  options: { tvl: 0.8, fees: 12 },
  bridge: { tvl: 0.3, fees: 9 },
  "cross chain": { tvl: 0.3, fees: 9 },
  yield: { tvl: 0.25, fees: 8 },
  "yield aggregator": { tvl: 0.3, fees: 9 },
  "liquid staking": { tvl: 0.2, fees: 8 },
  restaking: { tvl: 0.45, fees: 11 },
  "rwa": { tvl: 0.5, fees: 12 },
  payments: { tvl: 0.7, fees: 14 },
  gaming: { tvl: 1.2, fees: 16 },
  nft: { tvl: 0.8, fees: 12 },
  insurance: { tvl: 0.4, fees: 10 },
  oracle: { tvl: 1.6, fees: 20 },
  privacy: { tvl: 0.9, fees: 13 },
  launchpad: { tvl: 1.0, fees: 15 },
  prediction: { tvl: 1.1, fees: 15 },
  "prediction market": { tvl: 1.1, fees: 15 },
  perps: { tvl: 1.1, fees: 15 },
  "algo stables": { tvl: 0.3, fees: 9 },
  services: { tvl: 0.8, fees: 13 },
  indexes: { tvl: 0.35, fees: 9 },
  "liquid restaking": { tvl: 0.35, fees: 10 },
  cex: { tvl: 0.65, fees: 13 },
  "risk curators": { tvl: 0.3, fees: 9 },
  "onchain capital allocator": { tvl: 0.3, fees: 9 },
  "liquid staking governance": { tvl: 0.25, fees: 8 },
  "staking pool": { tvl: 0.25, fees: 8 },
  "uncollateralized lending": { tvl: 0.5, fees: 11 },
  "nft marketplace": { tvl: 0.8, fees: 12 },
  "nft lending": { tvl: 0.5, fees: 10 },
  "options vault": { tvl: 0.4, fees: 10 },
  "basis trading": { tvl: 0.5, fees: 11 },
  "farm": { tvl: 0.3, fees: 9 },
  "leveraged farming": { tvl: 0.35, fees: 9 },
  "cross chain bridge": { tvl: 0.3, fees: 9 },
  "canonical bridge": { tvl: 0.25, fees: 8 },
  "intent bridge": { tvl: 0.45, fees: 11 },
  "privacy bridge": { tvl: 0.5, fees: 11 },
  "stablecoin issuer": { tvl: 0.2, fees: 10 },
  "algo stables issuer": { tvl: 0.3, fees: 9 },
  "synthetics": { tvl: 0.5, fees: 11 },
  "token locker": { tvl: 0.4, fees: 10 },
  "rwa lending": { tvl: 0.5, fees: 11 },
  "dexs": { tvl: 0.9, fees: 14 },
};
const DEFAULT_PRIOR = { tvl: 0.6, fees: 12 };

// Names and categories that mark a protocol as a wrapper around an asset
// that already trades. A "launch" there would be a rebrand, not a new token.
const WRAPPER_PATTERNS: RegExp[] = [
  /\bwrapped\b/i,
  /\bstaked\b/i,
  /\bliquid staking\b/i,
  /\bliquid restaking\b/i,
  /\brestaking\b/i,
  /\bwbtc\b/i,
  /\bweth\b/i,
  /\bsteth\b/i,
  /\bwsteth\b/i,
  /\breth\b/i,
  /\bcbeth\b/i,
  /\bbridged\b/i,
  /\bpegged\b/i,
  /^w[a-z]{2,5}$/i, // wBTC-style tickers used as protocol names
  /^st[a-z]{2,5}$/i,
];

const TOKEN_FIELDS = [
  "token",
  "symbol",
  "tokenSymbol",
  "gecko_id",
  "geckoId",
  "cmcId",
  "cmc_id",
  "tokenAddress",
  "token_address",
];

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/[$,]/g, ""));
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function pick(obj: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];
  }
  return null;
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function detectHasToken(raw: Record<string, unknown>): boolean {
  for (const f of TOKEN_FIELDS) {
    const v = raw[f];
    if (typeof v === "string" && v.trim() !== "" && v.trim() !== "-") return true;
    if (typeof v === "number" && v > 0) return true;
    if (v && typeof v === "object") return true;
  }
  // A recorded market cap or price implies a trading token even when the
  // symbol field was left blank in the snapshot.
  const mcap = num(pick(raw, ["mcap", "mcap_usd", "marketCap", "market_cap", "fdv"]));
  if (mcap !== null && mcap > 0) return true;
  const price = num(pick(raw, ["price", "tokenPrice", "token_price"]));
  if (price !== null && price > 0) return true;
  return false;
}

export function normalizeProtocol(rawIn: unknown): ProtocolRecord | null {
  if (!rawIn || typeof rawIn !== "object") return null;
  const raw = rawIn as Record<string, unknown>;
  const name = str(pick(raw, ["name", "protocol", "title", "displayName"]));
  if (!name) return null;

  // TVL arrives in several shapes: a number, { tvl: n }, or per-chain maps.
  let tvl = num(pick(raw, ["tvl", "tvlUsd", "tvl_usd", "totalLiquidityUSD"]));
  if (tvl === null) {
    const chainTvls = pick(raw, ["chainTvls", "chain_tvls", "tvlByChain"]);
    if (chainTvls && typeof chainTvls === "object") {
      let sum = 0;
      let seen = false;
      for (const v of Object.values(chainTvls as Record<string, unknown>)) {
        const n = num(v) ?? num((v as Record<string, unknown>)?.tvl);
        if (n !== null) {
          sum += n;
          seen = true;
        }
      }
      if (seen) tvl = sum;
    }
  }
  if (tvl === null || tvl < 0) tvl = 0;

  let chains: string[] = [];
  const rawChains = pick(raw, ["chains", "chain", "networks"]);
  if (Array.isArray(rawChains)) chains = rawChains.map(String).filter(Boolean);
  else if (typeof rawChains === "string") chains = [rawChains];
  if (chains.length === 0) {
    const chainTvls = pick(raw, ["chainTvls", "chain_tvls"]);
    if (chainTvls && typeof chainTvls === "object") {
      chains = Object.keys(chainTvls as Record<string, unknown>).filter(
        (c) => !/^(borrowed|staking|pool2|vesting)$/i.test(c),
      );
    }
  }

  const listedRaw = pick(raw, ["listedAt", "listed_at", "launchedAt", "createdAt"]);
  let listedAt: number | null = null;
  const listedNum = num(listedRaw);
  if (listedNum !== null) listedAt = listedNum > 1e12 ? Math.floor(listedNum / 1000) : listedNum;
  else if (typeof listedRaw === "string") {
    const t = Date.parse(listedRaw);
    if (Number.isFinite(t)) listedAt = Math.floor(t / 1000);
  }

  return {
    name,
    slug: str(pick(raw, ["slug", "id", "key"])) ?? slugify(name),
    category: str(pick(raw, ["category", "type", "sector"])) ?? "Other",
    chains,
    tvlUsd: tvl,
    fees30dUsd: num(pick(raw, ["fees30d", "fees_30d", "totalFees30d", "fees30Days"])),
    revenue30dUsd: num(
      pick(raw, ["revenue30d", "revenue_30d", "totalRevenue30d", "revenue30Days"]),
    ),
    volume30dUsd: num(pick(raw, ["volume30d", "volume_30d", "totalVolume30d"])),
    change7dPct: num(pick(raw, ["change_7d", "change7d", "tvlChange7d", "change7Days"])),
    listedAt,
    url: str(pick(raw, ["url", "website", "homepage", "link"])),
    description: str(pick(raw, ["description", "about", "summary"])),
    hasToken: detectHasToken(raw),
    raw,
  };
}

export function isWrapper(p: ProtocolRecord): boolean {
  const hay = `${p.name} ${p.category} ${p.slug}`;
  return WRAPPER_PATTERNS.some((re) => re.test(hay));
}

function priorFor(category: string): { tvl: number; fees: number } {
  const key = category.trim().toLowerCase();
  if (CATEGORY_PRIORS[key]) return CATEGORY_PRIORS[key];
  for (const [k, v] of Object.entries(CATEGORY_PRIORS)) {
    if (key.includes(k) || k.includes(key)) return v;
  }
  return DEFAULT_PRIOR;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

const FARM_BY_CATEGORY: Record<string, string[]> = {
  dex: [
    "Swap through the main pools weekly; keep volume organic, not wash-sized round trips.",
    "Provide liquidity to a core pair and leave it parked through at least one full epoch.",
    "Use limit orders / advanced routing if offered, so activity spans more than one feature.",
  ],
  lending: [
    "Supply a core asset and keep the position open; duration usually beats size churn.",
    "Borrow a small amount against it and repay on schedule to show both sides of the book.",
    "Join the risk-parameter discussions in the forum; lenders who comment get remembered.",
  ],
  derivatives: [
    "Trade small size regularly rather than one large position; consistency is the signal.",
    "Keep margin deposited between sessions instead of withdrawing after every trade.",
    "Try new markets early (pre-launch listings are often tracked separately).",
  ],
  bridge: [
    "Bridge a meaningful amount in both directions; one-way trips look like tourists.",
    "Use more than one route/chain pair so the wallet reads as a real user of the network.",
    "Leave a small balance on the destination chain and use an app there afterwards.",
  ],
  yield: [
    "Deposit into a vault and let it compound for weeks; early exits rarely count.",
    "Spread across two vaults/strategies instead of a single max-size deposit.",
    "Harvest/compound through the UI at least once so the interaction is on record.",
  ],
  restaking: [
    "Restake and delegate to an operator; undelegated balances often earn nothing.",
    "Pick a smaller operator and stay delegated through a full reward cycle.",
    "Opt into every AVS/module the dashboard offers, one by one.",
  ],
  gaming: [
    "Play to the first meaningful milestone; level/achievement gates are common filters.",
    "Hold any in-game asset you earn instead of instantly listing it.",
    "Link the socials the game asks for and join its Discord/Telegram quests.",
  ],
  nft: [
    "Mint or buy one piece and hold it; flippers are the first wallets filtered out.",
    "List and delist once to register marketplace activity without selling.",
    "Join the community channels and take part in holder votes/polls.",
  ],
  payments: [
    "Send several real payments of varying sizes, not identical test amounts.",
    "Use the card/off-ramp product if one exists; that is usually the tracked surface.",
    "Keep a working balance in the account between payments.",
  ],
  rwa: [
    "Complete KYC early if the product requires it; it is often the binding constraint.",
    "Hold a position through at least one yield distribution date.",
    "Redeem a small slice once so both entry and exit are on record.",
  ],
};

const FARM_DEFAULT = [
  "Use the core product weekly with real, varied amounts; snapshots reward streaks.",
  "Keep funds deposited between sessions instead of arriving and leaving in one block.",
  "Join the forum/Discord and make one substantive post or bug report.",
  "Follow the official accounts and complete any points/quest page the team publishes.",
];

export function farmPlan(p: ProtocolRecord): string[] {
  const key = p.category.trim().toLowerCase();
  let steps: string[] | null = null;
  for (const [k, v] of Object.entries(FARM_BY_CATEGORY)) {
    if (key.includes(k) || k.includes(key)) {
      steps = [...v];
      break;
    }
  }
  if (!steps) steps = [...FARM_DEFAULT];
  if (p.chains.length > 1) {
    steps.push(
      `It runs on ${p.chains.length} chains (${p.chains.slice(0, 3).join(", ")}${p.chains.length > 3 ? ", ..." : ""}): touch at least two of them, multi-chain users are usually weighted higher.`,
    );
  }
  if (p.url) steps.push(`Start from the official site only: ${p.url} — airdrop claim scams copy these names first.`);
  return steps;
}

export interface Valuation {
  impliedFdvUsd: number;
  tvlMultiple: number;
  feeMultiple: number | null;
  baseUsd: number;
  momentumFactor: number;
  breadthFactor: number;
  ageFactor: number;
  signals: string[];
  confidence: "high" | "medium" | "low";
}

export function valueProtocol(p: ProtocolRecord, nowSec: number): Valuation {
  const prior = priorFor(p.category);
  const signals: string[] = [];

  const tvlLeg = p.tvlUsd * prior.tvl;
  let feeLeg: number | null = null;
  const annualFees =
    p.fees30dUsd !== null ? p.fees30dUsd * 12 : p.revenue30dUsd !== null ? p.revenue30dUsd * 12 * 2 : null;
  if (annualFees !== null && annualFees > 0) feeLeg = annualFees * prior.fees;

  // Blend the two legs geometrically when both exist: a protocol rich on one
  // axis and empty on the other should not price like one strong on both.
  let base: number;
  if (feeLeg !== null && tvlLeg > 0) base = Math.sqrt(tvlLeg * feeLeg) * 1.15;
  else if (feeLeg !== null) base = feeLeg;
  else base = tvlLeg;

  if (p.tvlUsd >= 100_000_000) signals.push("TVL above $100M with no token");
  else if (p.tvlUsd >= 10_000_000) signals.push("TVL above $10M with no token");
  if (annualFees !== null && annualFees >= 10_000_000) signals.push("Annualised fees above $10M");
  else if (annualFees !== null && annualFees >= 1_000_000) signals.push("Annualised fees above $1M");
  if (p.chains.length >= 5) signals.push(`Live on ${p.chains.length} chains`);
  if (p.volume30dUsd !== null && p.volume30dUsd >= 100_000_000) signals.push("30d volume above $100M");

  // Momentum: recent TVL growth lifts the launch window, capped so a single
  // incentive spike cannot dominate the board.
  let momentum = 1;
  if (p.change7dPct !== null) {
    momentum = clamp(1 + p.change7dPct / 200, 0.8, 1.35);
    if (p.change7dPct >= 15) signals.push(`TVL up ${p.change7dPct.toFixed(0)}% in 7 days`);
    if (p.change7dPct <= -15) signals.push(`TVL down ${Math.abs(p.change7dPct).toFixed(0)}% in 7 days`);
  }

  // Breadth: multi-chain presence widens the eventual holder base.
  const breadth = clamp(1 + Math.log10(Math.max(1, p.chains.length)) * 0.12, 1, 1.25);

  // Age: very young protocols rarely launch immediately; very old tokenless
  // ones may never launch. Peak launch probability sits in the middle.
  let age = 1;
  if (p.listedAt !== null) {
    const years = (nowSec - p.listedAt) / (365.25 * 24 * 3600);
    if (years < 0.25) age = 0.75;
    else if (years < 1) age = 0.92;
    else if (years <= 3) age = 1.08;
    else if (years <= 5) age = 1.0;
    else age = 0.85;
    if (years >= 2) signals.push(`Tokenless for ${years.toFixed(1)} years`);
  }

  const implied = Math.max(0, base * momentum * breadth * age);
  const confidence: Valuation["confidence"] =
    feeLeg !== null && p.tvlUsd >= 1_000_000 ? "high" : p.tvlUsd >= 1_000_000 ? "medium" : "low";

  return {
    impliedFdvUsd: implied,
    tvlMultiple: prior.tvl,
    feeMultiple: feeLeg !== null ? prior.fees : null,
    baseUsd: base,
    momentumFactor: momentum,
    breadthFactor: breadth,
    ageFactor: age,
    signals,
    confidence,
  };
}

export interface BoardResult {
  rows: BoardRow[];
  stats: {
    snapshotSize: number;
    withToken: number;
    wrappersExcluded: number;
    candidates: number;
    boardSize: number;
    totalImpliedFdvUsd: number;
  };
}

export function buildBoard(
  records: ProtocolRecord[],
  minRows = 100,
  watchlistSlugs: string[] = [],
): BoardResult {
  const nowSec = Math.floor(Date.now() / 1000);
  const withToken = records.filter((p) => p.hasToken).length;

  // Strict pass first: no token, not a wrapper, some real usage. If the
  // snapshot is thin, relax in stages rather than padding with invented rows:
  // first drop the usage floor, then allow wrapper-adjacent categories, but
  // never list a protocol that already has a trading token.
  const stages: Array<(p: ProtocolRecord) => boolean> = [
    (p) => !p.hasToken && !isWrapper(p) && (p.tvlUsd >= 100_000 || (p.fees30dUsd ?? 0) > 0),
    (p) => !p.hasToken && !isWrapper(p),
    (p) => !p.hasToken,
  ];

  let candidates: ProtocolRecord[] = [];
  for (const stage of stages) {
    candidates = records.filter(stage);
    if (candidates.length >= minRows) break;
  }

  // The brief requires the whole watchlist covered: any watchlisted protocol
  // missing from the candidate set is added back (flagged on its row), even
  // if a filter would have dropped it, so coverage is auditable in board.json.
  const watchSet = new Set(watchlistSlugs);
  const inBoard = new Set(candidates.map((p) => p.slug));
  for (const p of records) {
    if (watchSet.has(p.slug) && !inBoard.has(p.slug)) candidates.push(p);
  }
  const wrappersExcluded = records.filter((p) => !p.hasToken && isWrapper(p)).length;

  const valued = candidates
    .map((p) => ({ p, v: valueProtocol(p, nowSec) }))
    .sort((a, b) => b.v.impliedFdvUsd - a.v.impliedFdvUsd);

  const top = valued.length > 0 ? valued[0].v.impliedFdvUsd : 1;
  const rows: BoardRow[] = valued.map(({ p, v }, i) => ({
    rank: i + 1,
    name: p.name,
    slug: p.slug,
    category: p.category,
    chains: p.chains,
    tvlUsd: Math.round(p.tvlUsd),
    fees30dUsd: p.fees30dUsd === null ? null : Math.round(p.fees30dUsd),
    revenue30dUsd: p.revenue30dUsd === null ? null : Math.round(p.revenue30dUsd),
    impliedFdvUsd: Math.round(v.impliedFdvUsd),
    // Community allocations on recent launches cluster around 5-15% of FDV;
    // 8% is the conservative middle used for the airdrop estimate.
    impliedAirdropUsd: Math.round(v.impliedFdvUsd * 0.08),
    score: top > 0 ? Math.round((Math.log10(1 + v.impliedFdvUsd) / Math.log10(1 + top)) * 1000) / 10 : 0,
    confidence: v.confidence,
    signals: v.signals,
    farmPlan: farmPlan(p),
    url: p.url,
    description: p.description,
    watchlist: watchSet.has(p.slug),
    valuation: {
      tvlMultiple: v.tvlMultiple,
      feeMultiple: v.feeMultiple,
      baseUsd: Math.round(v.baseUsd),
      momentumFactor: Math.round(v.momentumFactor * 1000) / 1000,
      breadthFactor: Math.round(v.breadthFactor * 1000) / 1000,
      ageFactor: v.ageFactor,
    },
  }));

  return {
    rows,
    stats: {
      snapshotSize: records.length,
      withToken,
      wrappersExcluded,
      candidates: candidates.length,
      boardSize: rows.length,
      totalImpliedFdvUsd: rows.reduce((s, r) => s + r.impliedFdvUsd, 0),
    },
  };
}
