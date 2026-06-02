# juncta-price-cli

A small [Bun](https://bun.sh) CLI for inspecting Juncta token USD prices, includes an interactive fuzzy picker plus a scriptable one-shot mode. It talks to the public Juncta dev API (`/v1/tokens`, `/v1/tokens/price`).

## Install

```bash
bun install
```

Optionally create a `.env` (or export the vars) to override the defaults:

```
JUNCTA_API_URL=https://api.juncta.xyz
JUNCTA_CHAIN=cedra-testnet
```

Both are optional and default to the values shown above. Since the Public API are ratelimited, pricing very large token lists in one go may hit the limit; the CLI retries with backoff.

## Usage

### Interactive picker (default)

```bash
bun prices.ts
```

Opens a fullscreen, searchable token list:

- **type**: filter by symbol, name, or contract id
- **↑ / ↓ / PgUp / PgDn / Home / End**: move the selection
- **⏎**: open a token's full detail (price, source, contract, decimals, …)
- **esc**: clear the search, then quit (in detail view: `esc`/`⏎` go back, `q` quits)

### One-shot / scripting

```bash
bun prices.ts jUSDC jUSDT WEN        # price specific symbols or contract ids
bun prices.ts --chain solana-devnet jUSDC
bun prices.ts --list                 # list tokens, no prices
bun prices.ts jUSDC --json           # JSON output
cat symbols.txt | xargs bun prices.ts --json
```

| Flag | Meaning |
|------|---------|
| `-c, --chain <id>` | Chain id (default `cedra-testnet`) |
| `-i, --interactive` | Force the picker |
| `--list` | List tokens only |
| `--json` | JSON instead of a table |
| `-h, --help` | Help |

Exits non-zero if any requested token errored, so it composes in scripts.

---

## How are these prices derived?

**Every price comes from Juncta's own pools, there is no external price feed** (i.e. CoinGecko / Pyth / CEX). A price flows out from a stablecoin anchor through the pool graph.

### 1. Stablecoins are the anchor

Juncta's platform stablecoins i.e. **jUSDC** and **jUSDT** are pinned to **$1.00**. They are the only trusted reference points; nothing else is assumed to have a value until a pool connects it to them.

### 2. Other prices come from the active bin

Juncta is a DLMM (discretized liquidity, "bins"). Each pool has one **active bin** whose price is the current marginal exchange rate between the pool's two tokens.

That bin price is an *atomic-unit* ratio (raw token-Y per raw token-X), so converting it to a human price needs **both** tokens' decimals:

```
humanPairPrice = binPrice × 10^(decimals_X) / 10^(decimals_Y)
```

Then a token's USD price is derived from the side that's already known:

```
price_X = humanPairPrice × price_Y      (when Y is the known/anchor side)
price_Y = price_X / humanPairPrice      (when X is the known side)
```

Example: a `CED / jUSDT` pool with active bin `0.999`, CED at 8 decimals, jUSDT at 6, jUSDT = $1:

```
0.999 × 10^8 / 10^6 = 99.9  →  CED ≈ $99.90
```

Prices propagate: once CED is priced, it can anchor the next pool, and so on outward from the stablecoins.

### 3. `source`: market vs initial

Each price carries a `source`:

- **`market`**: derived from a live active bin (or a pinned stablecoin). A real, trade-validated price.
- **`initial`**: a **provisional** fallback used when a pool has no active bin yet (no trades). It's derived from the pool's *creation* price (`initial_price`), i.e. where the LP seeded liquidity. It's the best guess before a market exists, but no trade has confirmed it, you should treat it as a placeholder. The picker flags these in yellow.

A `market` price always supersedes a provisional `initial` one once the pool trades.

### 4. Why do many tokens show "—"?

Because Juncta only sees its **own** pools. A token gets a price only if it sits in a Juncta pool that has (directly or transitively) a path to jUSDC/jUSDT. Most tokens on the chain aren't in any Juncta pool, so there's simply no price to report, they're omitted, not zero.

This is the key difference from an aggregator like Jupiter: Jupiter indexes *every* DEX on the chain where it lives i.e. Solana and routes to the deepest liquidity anywhere, so it can price almost anything. Juncta prices reflect Juncta liquidity only. (This is okay, as on a testnet, most tokens have no real market anywhere regardless.)

### 5. Spot, not smoothed

Derived prices track the active bin and are stored as last-value (no on-chain-style TWAP smoothing, no persisted history...yet).

## License

MIT — see [LICENSE](./LICENSE).
