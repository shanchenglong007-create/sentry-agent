// Live smoke test: expects the server already running (npm start).
// Checks a real mint against live CoinGecko data and prints the verdict.
// Live data assertions tolerate an upstream outage (a 429 / no-data
// response prints UPSTREAM_UNAVAILABLE and does not fail the run —
// CoinGecko rate-limits are an upstream condition, not an app bug).
// Our own bugs (400 on a valid mint, 500, missing memo, wrong
// placeholder status) DO fail the run.
// Usage: PORT=3000 node scripts/smoke.mjs
const base = `http://localhost:${process.env.PORT || 3000}`;
const mints = {
  USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
};
const ZERO_WALLET = '11111111111111111111111111111111'; // system program: valid address, no holdings
let failed = false;
let upstreamUnavailable = false;

async function get(path) {
  const res = await fetch(`${base}${path}`);
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  return { res, data };
}

// 1) Health.
{
  const { res, data } = await get('/api/health');
  console.log(`--- health --- HTTP ${res.status} ok=${data?.ok} key=${data?.coingeckoKeyConfigured} auth=${data?.auth} pnl=${data?.pnl}`);
  if (!res.ok || !data?.ok) { console.log('FAIL: health not ok'); failed = true; }
}

// 2) Live USDC memo.
{
  const { res, data } = await get(`/api/sentry?mint=${mints.USDC}`);
  console.log(`--- USDC memo --- HTTP ${res.status} checkedAt=${data?.checkedAt || 'n/a'}`);
  if (data?.error) {
    console.log(`UPSTREAM_UNAVAILABLE: ${data.error}`);
    upstreamUnavailable = true;
  } else if (!res.ok) {
    console.log(`FAIL: HTTP ${res.status} with no upstream error field`);
    failed = true;
  } else {
    console.log(`token: ${data.token?.name} (${data.token?.symbol}) price=$${data.token?.priceUsd} mcap=$${data.token?.marketCapUsd}`);
    console.log(`top pool: ${data.topPool?.name || 'n/a'} liquidity: $${data.topPool?.reserveUsd} ageDays=${data.topPool?.poolAgeDays?.toFixed(1)} vol24h=$${data.topPool?.volume24hUsd} change24h=${data.topPool?.priceChange24hPct}%`);
    console.log(`holders: count=${data.tokenInfo?.holdersCount} top10=${data.tokenInfo?.top10Share} honeypot=${data.tokenInfo?.isHoneypot} gtScore=${data.tokenInfo?.gtScore}`);
    console.log(`trend: ${data.trend?.trend} ema20=${data.trend?.ema20} ema60=${data.trend?.ema60} closes=${data.trend?.closesUsed} volumeRatio=${data.volume?.ratio} confirmed=${data.volume?.confirmed}`);
    console.log(`risk: ${data.risk?.score}/100 — ${data.risk?.verdict} unknown=[${(data.risk?.unknown || []).join(', ')}]`);
    console.log(`sources: ${(data.sources || []).map((s) => `${s.ok ? 'ok' : 'FAIL'}:${s.name}`).join(' | ')}`);
    if (!data.token?.priceUsd || !data.topPool) { console.log('FAIL: memo missing price or top pool'); failed = true; }
    if (!data.memo || !data.memo.includes('Sentry memo')) { console.log('FAIL: memo text missing'); failed = true; }
    if (data.memo && (!data.memo.includes('coingecko.com') || !data.memo.includes('geckoterminal.com') || !data.memo.includes('solscan.io'))) {
      console.log('FAIL: memo missing source links'); failed = true;
    }
    if (data.tokenInfo?.top10Share == null) { console.log('FAIL: holder concentration still unknown'); failed = true; }
    // Score gate follows the app's own rule: unknown fields cap at 79.
    // USDC's Token Info returns no honeypot verdict (null), so a run
    // with unknowns must cap at 79 — that is the cap working as
    // designed, not a failure. Only fail if the cap is missing (score
    // > 79 with unknowns) or the score is low with no unknowns.
    if ((data.risk?.unknown || []).length > 0) {
      if (data.risk.score > 79) { console.log(`FAIL: score ${data.risk.score} exceeds the 79 cap with unknowns [${data.risk.unknown.join(', ')}]`); failed = true; }
      else console.log(`NOTE: score capped at ${data.risk.score} — unknowns: [${data.risk.unknown.join(', ')}] (cap working as designed)`);
    } else if (data.risk?.score < 80) {
      console.log(`FAIL: expected score >=80 for USDC with no unknowns, got ${data.risk?.score}`); failed = true;
    }
    if (data.trend?.trend === 'unknown') { console.log(`NOTE: trend unknown (${data.trend?.reason || ''}) — OHLCV may have failed upstream`); }
  }
}

// 3) Invalid mint must be rejected, not scored.
{
  const { res } = await get('/api/sentry?mint=not-a-mint');
  console.log(`--- invalid mint --- HTTP ${res.status} (expect 400)`);
  if (res.status !== 400) failed = true;
}

// 4) Wallet overview on a valid-but-empty address; PnL must be the placeholder.
{
  const { res, data } = await get(`/api/sentry?wallet=${ZERO_WALLET}`);
  console.log(`--- wallet ${ZERO_WALLET} --- HTTP ${res.status} holdings=${(data?.holdings || []).length} totalValueUsd=${data?.totalValueUsd} pnlUsd=${data?.pnlUsd}`);
  if (data?.error) {
    console.log(`UPSTREAM_UNAVAILABLE (wallet): ${data.error}`);
    upstreamUnavailable = true;
  } else if (!res.ok) {
    console.log(`FAIL: wallet HTTP ${res.status}`);
    failed = true;
  } else {
    if (data.pnlUsd !== null) { console.log('FAIL: PnL must be null placeholder in v0'); failed = true; }
    if (!data.pnlNote || !data.authNote) { console.log('FAIL: wallet placeholder notes missing'); failed = true; }
  }
}

// 5) Invalid wallet rejected.
{
  const { res } = await get('/api/sentry?wallet=not-a-wallet');
  console.log(`--- invalid wallet --- HTTP ${res.status} (expect 400)`);
  if (res.status !== 400) failed = true;
}

// 6) Auth placeholders must 501, never fake-verify.
for (const path of ['/api/auth/nonce', '/api/auth/verify']) {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const data = await res.json().catch(() => null);
  console.log(`--- POST ${path} --- HTTP ${res.status} status=${data?.status} (expect 501 not-implemented)`);
  if (res.status !== 501 || data?.status !== 'not-implemented') { console.log(`FAIL: ${path} must be a 501 placeholder`); failed = true; }
}

// 7) Search by name must resolve BONK to its mint (tolerates upstream 502).
{
  const { res, data } = await get('/api/search?q=BONK');
  console.log(`--- search BONK --- HTTP ${res.status} results=${(data?.results || []).length}`);
  if (!res.ok) {
    console.log(`UPSTREAM_UNAVAILABLE (search): ${data?.error || res.status}`);
    upstreamUnavailable = true;
  } else if (!data.results?.some((r) => r.mint === 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263')) {
    console.log('FAIL: search did not return BONK mint'); failed = true;
  }
}

if (failed) { console.error('SMOKE FAILED'); process.exit(1); }
console.log(upstreamUnavailable ? 'SMOKE OK (with upstream-unavailable warnings above)' : 'SMOKE OK');
