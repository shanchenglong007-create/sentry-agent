# Push instructions — sentry-agent (one-shot, after the repo exists)

Repo to create (public, no README init — the repo already contains README.md):
- Name: `sentry-agent`
- Owner: `shanchenglong007-create`
- Description: `Sentry Agent — autonomous due-diligence agent for Solana holdings. Submission for Superteam Earn Long Tail: AI Agents with Coingecko Data.`
- Visibility: Public

## Why this file exists

Creating the repo was attempted from this machine and failed, so the
repo does NOT exist yet. Do not push before it exists — `git push` will
fail with "repository not found".

- GitHub connector (`/opt/hatch/bin/github`, account
  `shanchenglong007-create`, status connected): `create_repository`
  returned `403 Resource not accessible by integration` on
  2026-12-09 (re-confirmed; same failure as 2026-12-03). The
  integration has no repo-creation permission, so the connector
  cannot create repos.
- `gh` CLI: not logged in (`gh auth status`: not logged into any
  GitHub hosts). No token is stored on this machine and none will be
  guessed.
- Remaining way to create it: open https://github.com/new in a
  browser, sign in with Google as shanchenglong007@gmail.com, create
  the public repo with the name and description above, no README /
  .gitignore / licence init (all already in the local repo).

## Local repo state (staged, commit after the repo exists)

- Local git repo initialised, branch `main` (verify the latest commit
  with `git log --oneline -1` before pushing — the hash changes as
  the pack is updated, so no hash is hard-coded here).
- Staged 2026-12-09: server.js, lib/, public/, test/, scripts/
  (smoke.mjs + make-video.sh), package.json, .env.example,
  .gitignore, Dockerfile, render.yaml, README.md, SUBMISSION.md,
  DEMO_SCRIPT.md, BUILD-2026-12-09.md, screenshots/ (CAPTURE.md + 5
  real PNGs), demo.mp4. (`git add` the intended files only — never
  `git add -A` from the repo root without checking `git status`, so
  test frames can never slip in; `screenshots/` must contain only
  real captures plus CAPTURE.md.)
- No remote configured yet (deliberately — the remote does not exist).
- No secrets in tracked files (checked 2026-12-09: no API keys, no
  `.env` file; `.env` is in `.gitignore`; `.env.example` holds only a
  placeholder).
- `npm test`: 13/13 pass (2026-12-09, re-run in the closing round).

## Push commands (run after the repo exists)

```bash
cd ~/workspace/superteam-earn/long-tail-ai-agents-sentry-agent
git remote add origin https://github.com/shanchenglong007-create/sentry-agent.git
git push -u origin main
```

Then verify in a browser: https://github.com/shanchenglong007-create/sentry-agent
must open as a public repo and show README.md rendered (with all 5
screenshots, no 404).
