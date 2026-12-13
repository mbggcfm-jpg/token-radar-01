[![token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/mbggcfm-jpg/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/mbggcfm-jpg/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01)

# Token Radar

A token launch radar: it reads a sealed snapshot of the protocol universe (DefiLlama),
finds the protocols that still have no token, ranks them by implied value, and hands each
one a farm plan. Built for [token-radar-01](https://make.fun/bounty/token-radar-01) on
[make.fun](https://make.fun).

## What it ranks

- **40 watchlist protocols** — every protocol with at least $50M of TVL and no token on
  record. The watchlist is the floor; the board covers all of it.
- **186 early rows** — every pre-token protocol below the floor, by TVL. The early radar
  exists to find the next launches before they are obvious.
- **24 live-token protocols set aside** — they already trade, so their market cap is a
  fact, not a model. Their market-cap / TVL ratios are the comparables the model is built
  from.

Wrapped and staked products of centralized venues (WBTC, exchange staking, canonical
bridges) are not ranked: they are not protocols that will launch a token.

## The model (radar-2)

Implied value is a comparable-companies estimate built only from the snapshot's own
figures — no protocol name is ever special-cased:

```
implied = round(tvl_usd x category_multiple
              x (1 + clamp(change_7d, -60, 120) / 100 x 0.6)
              x (0.7 + min(age_days, 1095) / 1095 x 0.6))
```

The **category multiple** is the median market-cap / TVL of the snapshot's tokenized
protocols in the same category, shrunk toward the global median (0.18x) by a prior of ten
protocols, then clamped to [0.05, 1.0]. A category with one tokenized comp does not get
that comp's multiple wholesale; a category with no tokenized comp falls back to the
global median. Lending prices near 0.14x TVL, DEXs near 0.26x, RWA near 0.22x — the
market values categories differently, and a flat multiple would miss that.

The dashboard recomputes every row from the same function and checks it against the
number `board.json` carries, so the page and the board are visibly the same arithmetic.

## The farm plan

Each protocol gets six steps — an action, what it costs, how long it takes — derived
from its own record (category, chains, TVL, age). The action follows the category
(deposit into a curator vault, supply to a lender, provide DEX liquidity, stake, bridge),
the capital follows the TVL, the hold follows the age, and the gas follows the chain:
about $8 a transaction on Ethereum, about $0.50 on an L2, about $0.01 on Solana.

## Run it

Node 22, standard library only, no network, no install:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json|directory>
```

It writes `out/board.json` (226 rows), `out/data.js`, `out/dashboard/`,
`out/screenshots/` (3 images) and `out/dossier.json`. Run it twice and the outputs are
byte-identical.

## Layout

- `main.ts` — reads the snapshot, scores the board, writes the outputs and the dossier.
- `lib/model.ts` — the radar-2 model: category multiples, implied value, board, farm plans.
- `vendor/makefun-board.ts` — the make.fun dossier library, as shipped in the kit.
- `dashboard/` — the static page: `index.html`, `app.css`, `app.js`. No framework, no
  network; it reads `data.js` beside it.
- `screenshots/` — the board, a protocol detail view, and a filtered view.

## License

MIT. See [LICENSE](LICENSE).
