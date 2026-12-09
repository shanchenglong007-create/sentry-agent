# Screenshots — how to capture them (real running app only)

Status: captured 2026-12-09 16:21–16:24 CST (08:21–08:24 UTC) — 5 real PNGs
in this folder, all 1280px wide, taken from the live demo
https://haru-node.duckdns.org:10447/ with headless Google Chrome 158
(installed from the local .deb in ~/workspace/superteam-earn/.shot/)
driven by puppeteer-core. No mockup, drawing, or AI image is in this
folder. Capture script: ~/workspace/superteam-earn/.shot/shot-sentry.mjs
(plus reshot-sentry-bonk.mjs for frame 03, see below).

- 01-empty.png — landing page, no memo run yet. 1280x917.
- 02-usdc.png — USDC memo, checked 2026-12-09T08:21:48Z: **79/100 CAUTION**,
  price $0.9992559153, top pool SOL/USDC (orca) $14.75M, top-10 43.43%,
  trend down (EMA20 56.9282 vs EMA60 58.2986), volume 0.54x 20h avg not
  confirmed, honeypot unknown (caps the score at 79). 1280x3091.
- 03-bonk.png — BONK memo, re-shot 2026-12-09T08:24 UTC (first capture at
  08:22 hit a GeckoTerminal OHLCV 429 so Trend/Volume showed unknown;
  that frame was discarded, not kept): **78/100 CAUTION**, price
  $0.00000188182305, top pool Bonk/SOL (orca) $184.4k, top-10 40.97%,
  trend down, volume 0.89x 20h avg not confirmed, honeypot unknown,
  mint authority revoked/absent. 1280x~3100.
- 04-wallet.png — wallet overview for the system-program address
  (11111111111111111111111111111111), checked 2026-12-09T08:23:03Z:
  total value $0.00, SOL balance 1e-9, PnL unknown (placeholder, no cost
  basis), 8 priced dust holdings (NFA, FROGS, …), 8173 more not priced
  (GeckoTerminal rate limits). Real on-chain data, not a demo wallet.
  1280x1587.
- 05-how-it-works.png — "How it decides" section, scrolled into view
  on the live page (EMA rule, safety checks, unknown-caps-at-79 rule,
  risk frame). 1280x900 viewport shot.

## How to capture (re-shoots)

Prerequisite: the app must be live first (Japan server, :10447).

1. Run `node ~/workspace/superteam-earn/.shot/shot-sentry.mjs` from the
   .shot folder. It waits for each live result to render before
   shooting (score "/100" for mint frames, "Total value" for the wallet
   frame) and exits non-zero instead of shooting an empty/error board.
2. Wait ~20s between live checks (GeckoTerminal rate-limits bursts).
3. If a frame shows an upstream 429 (Trend/Volume unknown), wait a few
   minutes and re-shoot that frame only
   (`reshot-sentry-bonk.mjs` pattern) — keep the better frame, note the
   discard here. Do not write a score into a caption before recording it.

## After capture

- Drop the 5 PNGs in this folder, then run `./scripts/make-video.sh`
  from the repo root — it assembles `demo.mp4` (150s, 1280x720) from
  those exact frames and stops if any required frame is missing. Verify
  with `ffprobe demo.mp4` (duration 150.0, must play) before uploading.
  **Also verify the captions in `scripts/make-video.sh` against the
  screenshots** (scores, holder %, liquidity) — the captions are
  hard-coded text; if a re-shot changes a number, update the caption
  to match the frame before building.
- Reference the 5 files in README.md (Screenshots section) and put the
  video link in SUBMISSION.md (YouTube upload needs the browser — not
  done in this step).
