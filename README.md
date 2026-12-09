# Sentry Agent — autonomous due-diligence agent for Solana holdings

Paste a token mint or a wallet address. The agent pulls live data, checks
trend + safety, and writes a due-diligence memo with **every number linked
to its source**. It never trades, never places orders, never moves funds.

Built for the Superteam Earn **Long Tail: AI Agents with Coingecko Data**
hackathon (1–15 Dec 2026). New project, created 2026-12-09.

- Listing: https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data/
- Prizes: 1st $3,000 / 2nd $2,000 / 3rd $1,250 USDC + 1-year CoinGecko API Lite plan; 4th–5th API Analyst plan only, no USDC.
- Deadline: 15 December 2026, 23:59 UTC (= 2026-12-16 07:59 Beijing time); results 22 December 2026.

## What it does

| Input | Output |
|---|---|
| Token mint (`?mint=…`) | Memo: price, market cap, top-pool liquidity/volume/age, holder concentration, mint/freeze authority, honeypot flag, EMA20/EMA60 trend + volume confirmation, 0–100 score with every deduction explained |
| Wallet address (`?wallet=…`) | Holdings with live prices + total value, each holding linked to its own memo. PnL is a **placeholder** in v0 (no cost basis tracked — see below) |
| Search (`?q=…`) | Token search by name via CoinGecko GeckoTerminal |

The decision logic is the operator's own live-system rule, ported from
`crypto-live-system`: **EMA20/EMA60 trend filter + volume ≥ 1.2x the
20-period average**. Differences, stated plainly: the memo uses **1h
candles** from GeckoTerminal OHLCV (limit 100), not the live system's 15m
exchange candles — this agent does due diligence, it does not trade. The
live system's **−1.5% hard stop / +3%-activate-0.9%-trail** rule is quoted
in the memo as the suggested risk frame for a position, never executed.

Unknown means the check could not run — it never means safe. Unknown
fields cap the score at 79; a confirmed honeypot caps it at 20.

## How CoinGecko API is used

CoinGecko API data is the core of the product — every number on the page
comes from it, and the memo links each figure to its source:

- **CoinGecko API v3 Onchain** (`/onchain/networks/solana/tokens/{mint}`,
  `…/tokens/{mint}/pools`) — token + top pools, **only when
  `COINGECKO_API_KEY` is set**. This path is implemented from the
  CoinGecko docs and is **not live-tested** — no Analyst key was
  available to this build.
- **GeckoTerminal API** (CoinGecko's onchain/DEX data service, no key) —
  token + pools + Token Info + OHLCV + search. This is the default path
  and was **live-verified from the build machine on 2026-12-09**
  (USDC token + pools + info + OHLCV, see Verification).
- **CoinGecko Token Info** — holder count, top-10 holder share,
  mint/freeze authority, honeypot flag, GT score, CoinGecko coin id.
  Primary source for concentration + authority; Solana RPC is only a
  fallback, and a disagreement between the two is reported as unknown,
  never silently resolved.
- **GeckoTerminal OHLCV** (`/networks/solana/pools/{pool}/ohlcv/hour`,
  100 candles) — hourly closes feed EMA20/EMA60; hourly volumes feed
  the 1.2x confirmation check.
- **CoinGecko simple price** (no key) — SOL reference price only.

Two CoinGecko paths, chosen at runtime:

1. **With `COINGECKO_API_KEY` set** — v3 Onchain endpoints with
   `x-cg-demo-api-key` (or `x-cg-pro-api-key` if `COINGECKO_API_BASE` is
   the Pro base). Claim the free hackathon Analyst key via the access
   form on the listing — **deadline 2026-12-12 23:59 UTC (2026-12-13
   07:59 Beijing time)**.
2. **Without a key (default)** — GeckoTerminal API, no key, fully
   working (see Verification).

Attribution: "Data: CoinGecko API" is shown on the page wherever data is
shown, and the memo's Sources section lists every upstream call with its
status.

## How Solana is used

- **Solana JSON-RPC** (public `https://api.mainnet-beta.solana.com`,
  `SOLANA_RPC_URL` to change): `getAccountInfo` (mint/freeze
  authority), `getTokenSupply`, `getTokenLargestAccounts` (holder
  concentration fallback), `getTokenAccountsByOwner` + `getBalance`
  (wallet holdings + SOL balance).
- **Wallet overview**: holdings are read from the public address only.
  No signature is requested in v0.
- **Wallet sign-in (placeholder in v0)**: `POST /api/auth/nonce` and
  `POST /api/auth/verify` return **501 `not-implemented`** — no nonce is
  issued, no signature is verified. Wiring Solana sign-in (SIWS-style
  message + `ed25519` verify) is the next step; nothing in v0 pretends
  a wallet is authenticated.
- **Wallet PnL (placeholder in v0)**: `pnlUsd` is `null` with the reason
  stated — without a cost basis there is no PnL to report. Needs
  sign-in + trade-history import.

## Setup

Requires Node.js ≥ 18, no dependencies, no build step.

```bash
cp .env.example .env   # optional; only needed for a CoinGecko API key
npm test               # unit tests (no network)
npm start              # http://localhost:3000
npm run smoke          # live smoke test (server must be running)
```

## Verification (2026-12-09, build machine)

- `npm test`: 13/13 passing (EMA, trend, volume ratio, authority
  adjudication, established-token rule, scoring incl. honeypot cap and
  unknown cap, memo source links).
- `npm run smoke`: SMOKE OK — live USDC memo (see BUILD-2026-12-09.md
  for the full output). Upstream reachability pre-checked with curl:
  GeckoTerminal 200, CoinGecko v3 simple price 200, Solana RPC 200
  (all IPv4, 2026-12-09).
- Key path (`COINGECKO_API_KEY` → v3 Onchain) implemented but **not
  live-tested**: no Analyst key was found in the three sibling projects
  (only `.env.example` placeholders, no real `.env`, no key in the
  shell environment). See BUILD-2026-12-09.md §1.

## Deployment

`Dockerfile` (node:24-alpine, non-root, `/api/health` healthcheck) and
`render.yaml` are included from the sibling projects' template. Not
deployed yet — deliberately: no deploy, no repo, no video, no submit
in this step (see BUILD-2026-12-09.md for the checklist). The sibling
projects deploy to the Japan server on DuckDNS + nginx TLS (ports
10444/10445/10446); this project needs its own port (next step).

## What is still a placeholder (v0, honest list)

- Wallet sign-in: `POST /api/auth/nonce`, `POST /api/auth/verify` → 501.
- Wallet PnL: `pnlUsd: null` — no cost basis, no history import.
- v3 Onchain key path: implemented, not live-tested (no key yet).
- No multi-token watchlist / scheduled re-checks yet — one memo per
  request; the memo is timestamped and a fresh check is one request.

## Screenshots

Captured 2026-12-09 16:21–16:24 CST from the live demo
https://haru-node.duckdns.org:10447/ (see `screenshots/CAPTURE.md` for
times and numbers — all frames are real, no mockups).

![Landing page, no memo yet](screenshots/01-empty.png)
![USDC memo: 79/100 CAUTION](screenshots/02-usdc.png)
![BONK memo: 78/100 CAUTION](screenshots/03-bonk.png)
![Wallet overview: real on-chain holdings](screenshots/04-wallet.png)
![How it decides](screenshots/05-how-it-works.png)

Demo video: `demo.mp4` (150.0s, 1280x720, built from these 5 frames by
`./scripts/make-video.sh`, see `DEMO_SCRIPT.md`). YouTube upload (Unlisted)
needs the browser — not done in this step.

## License

MIT. Not financial advice. Figures are live data as of the memo
timestamp, from the sources listed. Unknown means the check could not
be run — it does not mean safe.
