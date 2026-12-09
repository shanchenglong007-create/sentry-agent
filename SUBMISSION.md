# Submission pack — Long Tail: AI Agents with Coingecko Data

## The bounty picked

- **Title:** Long Tail: AI Agents with Coingecko Data
- **Sponsor:** Coingecko (via Superteam Earn)
- **Listing:** https://superteam.fun/earn/listing/long-tail-ai-agents-with-coingecko-data/
- **Prizes (USDC only for 1st–3rd; the rest is an API plan, not cash):**
  - 1st: $3,000 USDC + 1-year CoinGecko API Lite plan (worth $5,988)
  - 2nd: $2,000 USDC + 1-year CoinGecko API Lite plan (worth $5,988)
  - 3rd: $1,250 USDC + 1-year CoinGecko API Lite plan (worth $5,988)
  - 4th / 5th: 1-year CoinGecko API Analyst plan only, no USDC
- **Deadline:** 15 December 2026, 23:59 UTC (results 22 December 2026)
  — 2026-12-16 07:59 Beijing time.
- **Submission count for this track:** not published on the listing page
  — **not verified, do not assume it is low**.
- **What to submit (from the listing):**
  - A link to the live app or demo
  - A public GitHub repo
  - A demo video of up to 3 minutes (YouTube, Loom or X), viewable by
    anyone with the link
  - A README with setup steps and a `.env.example` (no real keys), a
    "How Coingecko API is used" section, a "How Solana is used"
    section, 2–4 screenshots or GIFs, and — for an existing project —
    what was built from 1 Dec onwards (this is a new project, so n/a)
  - CoinGecko API data attributed wherever it is shown
- **Eligibility (from the listing):** open worldwide (subject to
  Superteam Earn terms and CoinGecko regional eligibility); project
  must be built during the hackathon (1–15 Dec); one project, one
  track; CoinGecko API data must be a core part; the project must use
  Solana (onchain data, wallet, signing, payment, or a program).
  Never commit API keys; leaked keys or fabricated results take an
  entry out of the running.
- **"Build in public"** (share progress on X, tag @coingecko_api and
  @superteam) is listed under "How to get started", not under
  "What to submit" — so it is a suggested step, not a documented
  submission requirement. Whether judges expect it is **not verified**.
- **CoinGecko Analyst key:** claim via the access form on the listing
  by **12 Dec 2026, 23:59 UTC (= 2026-12-13 07:59 Beijing time)** for
  a free key until 31 Dec. **Not done** — no key was found in the three
  sibling projects (only `.env.example` placeholders, no real `.env`,
  no key in the shell environment), and no form was filled in. The key
  path is implemented but not live-tested. See BUILD-2026-12-09.md §1.

## Why this one

- The track asks for "autonomous action + traceable data", not a
  dashboard reskin. The operator's live trading-system rules (EMA
  trend, volume confirmation, holder concentration) are exactly an
  agent's decision logic — and none of the three submitted siblings
  (Pre-swap Check, Narrative Rotation, LP Planner) is an agent.
- Same prizes/deadline as the three already-submitted tracks; one
  project per track, so a fourth project in AI Agents is allowed.
- No funding, no wallet, no X post in the submission list; code +
  live demo, same zero-dependency Node pipeline as the three siblings.

## What is built (in this folder)

`long-tail-ai-agents-sentry-agent/` — "Sentry Agent", Node.js, zero
dependencies:

- `server.js` — serves the UI; `/api/sentry?mint=…` proxies CoinGecko
  (v3 Onchain with a key, else GeckoTerminal, no key) + Solana RPC as
  fallback + GeckoTerminal hourly OHLCV for the EMA trend;
  `/api/sentry?wallet=…` reads wallet holdings via Solana RPC and
  prices them via GeckoTerminal; `/api/search?q=…` searches pools by
  name; `/api/auth/nonce` + `/api/auth/verify` are honest 501
  placeholders in v0. GeckoTerminal calls are spaced ≥ 2s apart with
  one 429 retry; `/api/*` is rate-limited to 10/min per IP.
- `public/` — single-page UI: paste a mint or search by name, paste a
  wallet address, get the verdict + key numbers + full memo with source
  links, Copy memo, shareable `?mint=…` / `?wallet=…` links.
- `lib/sentry.js` — deterministic scorer + memo builder; unknown is
  capped, never "safe"; honeypot caps at 20; EMA20/EMA60 + 1.2x volume
  rule ported from the operator's live system (hourly candles, stated
  in the memo).
- `test/sentry.test.js` — 13 unit tests, all passing (2026-12-09).
- `scripts/smoke.mjs` — live smoke test (USDC memo + wallet + search
  + invalid inputs + auth placeholders), SMOKE OK 2026-12-09 (see
  BUILD-2026-12-09.md for the full output).
- `README.md`, `.env.example`, `Dockerfile`, `render.yaml`, this file.

## What is still missing before submitting

- [ ] **CoinGecko Analyst key** — optionally claim via the listing's
      access form by 12 Dec 2026, 23:59 UTC, and set
      `COINGECKO_API_KEY` when recording the demo, so the v3 Onchain
      path (not just GeckoTerminal) is shown working. The key path is
      implemented but **not live-tested** without a key. Claiming it
      needs the listing's access form in a browser — not done in this
      step (no key handling in this round, per the task). Possible lead
      (not verified by this build): a 2026-12-03 email from CoinGecko
      about a hackathon API key is noted in
      `~/workspace/superteam-earn/crosswalk-scout-2026-12-09.md` —
      check the inbox before claiming a second key.
- [ ] **Public GitHub repo** — NOT created: the GitHub connector
      `create_repository` returns `403 Resource not accessible by
      integration` (re-confirmed 2026-12-09; same as 2026-12-03), `gh`
      is not logged in, no token on this machine. Create in the browser
      at https://github.com/new signed in as shanchenglong007@gmail.com,
      public repo `sentry-agent`, no README/.gitignore/license init
      (all already in the local repo), then push with the connector
      `push_files` (see `PUSH_INSTRUCTIONS.md`; local git repo is
      staged and ready). Repo URL once created:
      https://github.com/shanchenglong007-create/sentry-agent
- [x] **Live demo link** — done 2026-12-09 15:47 CST:
      https://haru-node.duckdns.org:10447/ (Japan server
      /opt/sentry-agent, systemd sentry-agent.service, inner 3103,
      nginx TLS 10447; homepage 200, `/api/health` ok, live USDC memo
      79/100 via on-server smoke SMOKE OK). Old projects on
      :10444/:10445/:10446 re-checked 200 after the nginx reload.
      Config backup: /root/backup-sentry-agent-20261209-1547/ on the
      Japan server. 443 (cnk-relay) untouched, Shanghai untouched.
- [x] **Demo video ≤ 3 min** — built locally 2026-12-09:
      `demo.mp4`, 150.0s, 1280x720, h264, from the 5 real screenshots
      via `scripts/make-video.sh` (captions checked against the
      frames, see DEMO_SCRIPT.md). YouTube upload (Unlisted) needs the
      browser — not done in this step.
- [x] **2–4 screenshots / GIFs in the README** — captured
      2026-12-09 16:21–16:24 CST, 5 shots, 1280px wide, all verified
      against the live page (USDC 79/100, BONK 78/100 re-shot after an
      OHLCV 429, wallet overview, "How it decides"). See
      `screenshots/CAPTURE.md`. README embeds all 5.
- [ ] **Submit on Superteam Earn** — not done, deliberately. Requires
      the logged-in account; this build never logged in.
