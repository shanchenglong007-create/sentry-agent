// Sentry Agent — pure, deterministic decision logic. No network, no
// fabricated data: every input that is null/undefined is reported as
// "unknown" and is NOT counted as safe. Every deduction is explained in
// `reasons` so the memo can show exactly why a score moved.
//
// Decision rules ported from the user's own live system
// (crypto-live-system backend/main.py, 15m EMA20/EMA60 trend filter +
// volume multiplier 1.20x) and from the sibling Pre-swap Check
// (lib/risk.js: adjudicateAuthority, isEstablished, buyImpactPct).
// Differences, stated plainly:
// - Timeframe here is 1h candles from GeckoTerminal OHLCV (limit 100),
//   not the live system's 15m exchange candles: this agent does
//   due diligence, it does not place orders.
// - The -1.5% hard stop / 3%-activate-0.9%-trail rule from the live
//   system is quoted in the memo as the suggested risk frame for a
//   position; the agent itself never trades.

export const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

// A Solana address (mint or wallet) is base58 decoding to exactly 32 bytes.
export function isValidAddress(addr) {
  if (typeof addr !== 'string' || addr.length < 32 || addr.length > 44) return false;
  if (![...addr].every((c) => BASE58.includes(c))) return false;
  let bytes = [0];
  for (const ch of addr) {
    let carry = BASE58.indexOf(ch);
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry % 256;
      carry = Math.floor(carry / 256);
    }
    while (carry > 0) { bytes.push(carry % 256); carry = Math.floor(carry / 256); }
  }
  let leading = 0;
  for (const ch of addr) { if (ch === '1') leading++; else break; }
  // All-'1' address (e.g. the system program): the value is zero, so
  // the accumulator's single [0] byte is not a value byte — the length
  // is exactly the leading-one count. Without this, the 32-byte zero
  // address decodes as 33 bytes and is wrongly rejected.
  if (leading === addr.length) return addr.length === 32;
  return leading + bytes.length === 32;
}

// Adjudicate one authority field from two sources (ported from
// pre-swap-check lib/risk.js). primaryPresent is CoinGecko Token Info
// (true = present, false = revoked, null = unknown); rpcRevoked is
// Solana RPC (true = revoked, false = present, null = unknown).
// Disagreement becomes unknown + conflict, never a silent win.
export function adjudicateAuthority(primaryPresent, rpcRevoked) {
  if (primaryPresent == null) {
    return { present: rpcRevoked == null ? null : !rpcRevoked, conflict: false };
  }
  if (rpcRevoked == null) return { present: primaryPresent, conflict: false };
  if (!rpcRevoked !== primaryPresent) return { present: null, conflict: true };
  return { present: primaryPresent, conflict: false };
}

// Established-token rule (ported from pre-swap-check lib/risk.js):
// pool age >= 90 days AND top-pool liquidity >= $1M AND holders
// >= 10,000. Below any threshold the full authority deduction applies.
export function isEstablished({ poolAgeDays, liquidityUsd, holdersCount }) {
  return (
    poolAgeDays != null && Number.isFinite(poolAgeDays) && poolAgeDays >= 90 &&
    liquidityUsd != null && Number.isFinite(liquidityUsd) && liquidityUsd >= 1_000_000 &&
    holdersCount != null && Number.isFinite(holdersCount) && holdersCount >= 10_000
  );
}

// EMA seeded with the SMA of the first `period` values (same seeding
// as crypto-live-system calc_ema).
export function calcEma(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  out[period - 1] = sum / period;
  for (let i = period; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

// Trend from hourly closes: EMA20 vs EMA60 (live-system rule).
// Needs >= 61 closes; fewer is "unknown", never a guessed trend.
export function emaTrend(closes) {
  const clean = (closes || []).filter((v) => Number.isFinite(v));
  if (clean.length < 61) {
    return { trend: 'unknown', ema20: null, ema60: null, closesUsed: clean.length, reason: `Only ${clean.length} hourly closes — need 61 for EMA60.` };
  }
  const e20 = calcEma(clean, 20);
  const e60 = calcEma(clean, 60);
  const last20 = e20[e20.length - 1];
  const last60 = e60[e60.length - 1];
  const prev20 = e20[e20.length - 2];
  const prev60 = e60[e60.length - 2];
  const trend = last20 > last60 ? 'up' : last20 < last60 ? 'down' : 'flat';
  const strengthening = trend === 'up'
    ? (last20 - last60) > (prev20 - prev60)
    : trend === 'down' ? (last60 - last20) > (prev60 - prev20) : null;
  return { trend, ema20: last20, ema60: last60, closesUsed: clean.length, strengthening, reason: null };
}

// Volume confirmation (live-system VOLUME_MULTIPLIER default 1.20):
// latest hourly volume vs mean of the prior 20 hourly volumes.
export function volumeRatio(volumes) {
  const clean = (volumes || []).filter((v) => Number.isFinite(v) && v >= 0);
  if (clean.length < 21) return { ratio: null, confirmed: null, reason: `Only ${clean.length} hourly volumes — need 21 for a 20-period average.` };
  const last = clean[clean.length - 1];
  const prior = clean.slice(-21, -1);
  const avg = prior.reduce((s, v) => s + v, 0) / prior.length;
  if (!(avg > 0)) return { ratio: null, confirmed: null, reason: 'Prior 20h average volume is zero — ratio undefined.' };
  const ratio = last / avg;
  return { ratio, confirmed: ratio >= 1.2, reason: null };
}

// Score a token 0–100. Start at 100, deduct with reasons. Unknown
// fields cap the score instead of counting as safe. A confirmed
// honeypot caps the score at 20 — no trend can rescue it.
export function scoreSentry(input = {}) {
  const {
    liquidityUsd = null,
    poolAgeDays = null,
    mintAuthority = null, // null = unknown, false = revoked/absent, string = present
    freezeAuthority = null,
    top10Share = null, // 0..1 fraction
    holdersCount = null,
    sellRatio = null, // 0..1 fraction of 24h pool txs that are sells
    volume24hUsd = null, // top pool only
    priceChange24hPct = null,
    isHoneypot = null,
    trend = 'unknown', // 'up' | 'down' | 'flat' | 'unknown'
    volumeConfirmed = null, // true | false | null
  } = input;
  const reasons = [];
  const unknown = [];
  let score = 100;
  const established = isEstablished({ poolAgeDays, liquidityUsd, holdersCount });

  if (isHoneypot === true) {
    score = Math.min(score, 20);
    reasons.push({ label: 'Honeypot flag', delta: -80, detail: 'CoinGecko Token Info flags this token as a honeypot. Score capped at 20.' });
  } else if (isHoneypot !== false) {
    // Only a strict false is "not flagged". Anything else (null, a
    // stray string from the API) is unknown, never clean.
    unknown.push('honeypot flag');
  }

  // Liquidity (top pool reserve).
  if (liquidityUsd == null) { unknown.push('liquidity'); }
  else if (liquidityUsd < 50_000) { score -= 25; reasons.push({ label: 'Liquidity', delta: -25, detail: `Top-pool liquidity $${Math.round(liquidityUsd).toLocaleString()} — under $50k, exits are thin.` }); }
  else if (liquidityUsd < 250_000) { score -= 12; reasons.push({ label: 'Liquidity', delta: -12, detail: `Top-pool liquidity $${Math.round(liquidityUsd).toLocaleString()} — under $250k.` }); }
  else { reasons.push({ label: 'Liquidity', delta: 0, detail: `Top-pool liquidity $${Math.round(liquidityUsd).toLocaleString()}.` }); }

  // Pool age.
  if (poolAgeDays == null) { unknown.push('pool age'); }
  else if (poolAgeDays < 7) { score -= 15; reasons.push({ label: 'Pool age', delta: -15, detail: `Pool is ${poolAgeDays.toFixed(1)} days old — under 7 days.` }); }
  else if (poolAgeDays < 30) { score -= 6; reasons.push({ label: 'Pool age', delta: -6, detail: `Pool is ${poolAgeDays.toFixed(1)} days old — under 30 days.` }); }
  else { reasons.push({ label: 'Pool age', delta: 0, detail: `Pool is ${poolAgeDays.toFixed(1)} days old.` }); }

  // Authorities — contextual (see isEstablished): full deduction
  // unless the token is old, deep and widely held.
  for (const [field, label] of [[mintAuthority, 'Mint authority'], [freezeAuthority, 'Freeze authority']]) {
    if (field == null) { unknown.push(label.toLowerCase()); }
    else if (field !== false) {
      if (established) { reasons.push({ label, delta: 0, detail: `${label} still exists, but this is an established token (age ≥ 90d, liquidity ≥ $1M, holders ≥ 10k) — treated as issuer-managed, no deduction.` }); }
      else { score -= 15; reasons.push({ label, delta: -15, detail: `${label} still exists on a token that is not established — the creator can mint/freeze into a pool holders cannot exit.` }); }
    } else { reasons.push({ label, delta: 0, detail: `${label} revoked/absent.` }); }
  }

  // Holder concentration (top-10 share).
  if (top10Share == null) { unknown.push('holder concentration'); }
  else if (top10Share > 0.7) { score -= 20; reasons.push({ label: 'Holder concentration', delta: -20, detail: `Top 10 holders own ${(top10Share * 100).toFixed(1)}% — over 70%.` }); }
  else if (top10Share > 0.5) { score -= 10; reasons.push({ label: 'Holder concentration', delta: -10, detail: `Top 10 holders own ${(top10Share * 100).toFixed(1)}% — over 50%.` }); }
  else { reasons.push({ label: 'Holder concentration', delta: 0, detail: `Top 10 holders own ${(top10Share * 100).toFixed(1)}%.` }); }

  // Holder count.
  if (holdersCount == null) { unknown.push('holder count'); }
  else if (holdersCount < 100) { score -= 10; reasons.push({ label: 'Holders', delta: -10, detail: `Only ${Math.round(holdersCount).toLocaleString()} holders.` }); }
  else { reasons.push({ label: 'Holders', delta: 0, detail: `${Math.round(holdersCount).toLocaleString()} holders reported.` }); }

  // Sell pressure (top pool, 24h).
  if (sellRatio == null) { unknown.push('sell pressure'); }
  else if (sellRatio > 0.7) { score -= 10; reasons.push({ label: 'Sell pressure', delta: -10, detail: `${(sellRatio * 100).toFixed(0)}% of 24h pool transactions are sells.` }); }
  else if (sellRatio > 0.6) { score -= 5; reasons.push({ label: 'Sell pressure', delta: -5, detail: `${(sellRatio * 100).toFixed(0)}% of 24h pool transactions are sells.` }); }
  else { reasons.push({ label: 'Sell pressure', delta: 0, detail: `${(sellRatio * 100).toFixed(0)}% of 24h pool transactions are sells.` }); }

  // Dead pool: volume vs liquidity on the same top pool.
  if (volume24hUsd != null && liquidityUsd != null && liquidityUsd > 0) {
    if (volume24hUsd < liquidityUsd * 0.001) { score -= 10; reasons.push({ label: 'Pool activity', delta: -10, detail: `24h volume $${Math.round(volume24hUsd).toLocaleString()} is under 0.1% of liquidity — near-dead pool.` }); }
  } else if (volume24hUsd == null) { unknown.push('24h volume'); }

  // Trend (live-system EMA rule) + volume confirmation.
  if (trend === 'up') {
    if (volumeConfirmed === true) { score += 5; reasons.push({ label: 'Trend', delta: +5, detail: 'EMA20 above EMA60 (uptrend) with volume ≥ 1.2x the 20h average — trend confirmed by volume.' }); }
    else if (volumeConfirmed === false) { reasons.push({ label: 'Trend', delta: 0, detail: 'EMA20 above EMA60 (uptrend) but volume is under 1.2x the 20h average — trend not confirmed by volume, no bonus.' }); }
    else { unknown.push('volume confirmation'); reasons.push({ label: 'Trend', delta: 0, detail: 'EMA20 above EMA60 (uptrend); volume confirmation unknown.' }); }
  } else if (trend === 'down') {
    score -= 10;
    reasons.push({ label: 'Trend', delta: -10, detail: 'EMA20 below EMA60 (downtrend) on hourly closes — the live-system trend filter would not take a long here.' });
  } else if (trend === 'flat') {
    reasons.push({ label: 'Trend', delta: 0, detail: 'EMA20 equals EMA60 — no trend.' });
  } else {
    unknown.push('trend (EMA20/EMA60)');
  }

  // 24h price move is context, not a deduction by itself.
  if (priceChange24hPct != null && Math.abs(priceChange24hPct) >= 50) {
    reasons.push({ label: '24h move', delta: 0, detail: `24h price change ${priceChange24hPct.toFixed(1)}% — extreme move, treat the trend as fragile.` });
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  // Unknowns cap: a memo with unknown critical fields cannot claim
  // a clean bill of health.
  const incomplete = unknown.length > 0;
  if (incomplete && score > 79) score = 79;
  if (isHoneypot === true) score = Math.min(score, 20);
  const verdict = score >= 80 ? 'PASS — low risk on the checks that ran'
    : score >= 60 ? 'CAUTION — usable, but mind the deductions'
    : score >= 40 ? 'HIGH RISK — do not size up'
    : 'AVOID — fails core safety checks';
  return { score, verdict, reasons, unknown, incomplete, established };
}

// Source links for every number in the memo. No number is printed
// without one of these next to it.
export function sourceLinks({ mint, poolAddress, coingeckoCoinId }) {
  const links = {
    coingeckoToken: coingeckoCoinId ? `https://www.coingecko.com/en/coins/${encodeURIComponent(coingeckoCoinId)}` : null,
    geckoterminalPool: poolAddress ? `https://www.geckoterminal.com/solana/pools/${poolAddress}` : null,
    geckoterminalToken: mint ? `https://www.geckoterminal.com/solana/tokens/${mint}` : null,
    solscanToken: mint ? `https://solscan.io/token/${mint}` : null,
    solscanPool: poolAddress ? `https://solscan.io/account/${poolAddress}` : null,
  };
  return links;
}

function fmtUsd(v) {
  if (v == null || !Number.isFinite(v)) return 'unknown';
  if (Math.abs(v) >= 1_000_000) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (Math.abs(v) >= 1_000) return `$${(v / 1_000).toFixed(1)}k`;
  return `$${v.toFixed(2)}`;
}
function fmtPrice(v) {
  if (v == null || !Number.isFinite(v)) return 'unknown';
  if (v >= 1) return `$${v.toFixed(4)}`;
  return `$${v.toPrecision(4)}`;
}

// Build the due-diligence memo (markdown). Every figure carries its
// source link on the same line or in the Sources section; unknown
// fields say "unknown", never a guessed number.
export function buildMemo(d) {
  const {
    mint, checkedAt, token, topPool, tokenInfo, trend, vol, risk,
    links, sources, authorityConflict, solPriceUsd,
  } = d;
  const L = [];
  L.push(`# Sentry memo — ${token?.symbol || 'unknown token'} (${token?.name || mint})`);
  L.push('');
  L.push(`Checked at: ${checkedAt} — Data: CoinGecko API. Not financial advice.`);
  L.push('');
  L.push(`## Verdict: ${risk.score}/100 — ${risk.verdict}`);
  L.push('');
  L.push(`Suggested risk frame (from the operator's live system, not an order): hard stop −1.5%, trailing take-profit activates at +3% and sells on a 0.9% pullback. This agent never trades — it only reports.`);
  L.push('');
  L.push('## Price & liquidity');
  L.push(`- Price: ${fmtPrice(token?.priceUsd)} — [CoinGecko token](${links.geckoterminalToken}) / [GeckoTerminal](${links.geckoterminalToken})${links.coingeckoToken ? ` / [CoinGecko page](${links.coingeckoToken})` : ''}`);
  L.push(`- Market cap (CoinGecko global): ${fmtUsd(token?.marketCapUsd)}; FDV (this chain): ${fmtUsd(token?.fdvUsd)} — [GeckoTerminal](${links.geckoterminalToken})`);
  L.push(`- Top pool: ${topPool?.name || 'unknown'} (${topPool?.dex || 'unknown DEX'}) — [GeckoTerminal pool](${links.geckoterminalPool})`);
  L.push(`- Top-pool liquidity: ${fmtUsd(topPool?.reserveUsd)}; 24h volume: ${fmtUsd(topPool?.volume24hUsd)}; 24h change: ${topPool?.priceChange24hPct != null ? `${topPool.priceChange24hPct.toFixed(2)}%` : 'unknown'} — [GeckoTerminal pool](${links.geckoterminalPool})`);
  L.push(`- Pool age: ${topPool?.poolAgeDays != null ? `${topPool.poolAgeDays.toFixed(1)} days` : 'unknown'} — [GeckoTerminal pool](${links.geckoterminalPool})`);
  L.push(`- SOL reference price: ${fmtPrice(solPriceUsd)} — CoinGecko simple price (no key)`);
  L.push('');
  L.push('## Trend (EMA20/EMA60, hourly closes, GeckoTerminal OHLCV)');
  L.push('- Note: the trend is the top pool\'s price series, not necessarily the token\'s own USD price (e.g. for USDC the top pool is SOL/USDC, so the trend is SOL\'s price).');
  if (trend?.trend === 'unknown') {
    L.push(`- Trend: unknown — ${trend.reason || 'not enough hourly closes.'}`);
  } else {
    L.push(`- Trend: ${trend.trend} — EMA20 ${fmtPrice(trend.ema20)} vs EMA60 ${fmtPrice(trend.ema60)} over ${trend.closesUsed} hourly closes${trend.strengthening != null ? `, ${trend.strengthening ? 'strengthening' : 'weakening'}` : ''} — [GeckoTerminal pool OHLCV](${links.geckoterminalPool})`);
  }
  if (vol?.ratio != null) {
    L.push(`- Volume: latest hour ${vol.ratio.toFixed(2)}x the prior 20h average — ${vol.confirmed ? 'confirmed (≥ 1.2x)' : 'not confirmed (< 1.2x)'} — [GeckoTerminal pool OHLCV](${links.geckoterminalPool})`);
  } else {
    L.push(`- Volume: unknown — ${vol?.reason || 'not enough hourly volumes.'}`);
  }
  L.push('');
  L.push('## Holder concentration & safety');
  L.push(`- Holders: ${tokenInfo?.holdersCount != null ? Math.round(tokenInfo.holdersCount).toLocaleString() : 'unknown'}; top-10 share: ${tokenInfo?.top10Share != null ? `${(tokenInfo.top10Share * 100).toFixed(2)}%` : 'unknown'} — CoinGecko Token Info${links.geckoterminalToken ? ` ([GeckoTerminal token](${links.geckoterminalToken}))` : ''}`);
  L.push(`- Mint authority: ${tokenInfo?.mintAuthorityPresent == null ? 'unknown' : tokenInfo.mintAuthorityPresent ? 'present' : 'revoked/absent'}; freeze authority: ${tokenInfo?.freezeAuthorityPresent == null ? 'unknown' : tokenInfo.freezeAuthorityPresent ? 'present' : 'revoked/absent'} — CoinGecko Token Info${authorityConflict ? ' (CoinGecko and Solana RPC disagree — treated as unknown)' : ''}`);
  L.push(`- Honeypot flag: ${tokenInfo?.isHoneypot == null ? 'unknown' : tokenInfo.isHoneypot ? 'FLAGGED' : 'not flagged'}; CoinGecko trust score: ${tokenInfo?.gtScore != null ? tokenInfo.gtScore.toFixed(1) : 'unknown (reference only, not scored)'} — CoinGecko Token Info`);
  L.push(`- 24h sells: ${topPool?.buys24h != null && topPool?.sells24h != null ? `${topPool.sells24h} sells / ${topPool.buys24h + topPool.sells24h} txs (${topPool.sellRatio != null ? (topPool.sellRatio * 100).toFixed(0) + '%' : 'unknown'})` : 'unknown'} — [GeckoTerminal pool](${links.geckoterminalPool})`);
  L.push(`- Onchain cross-check: [Solscan token](${links.solscanToken})`);
  L.push('');
  L.push('## Why the score moved');
  for (const r of risk.reasons) L.push(`- ${r.label} (${r.delta >= 0 ? `+${r.delta}` : r.delta}): ${r.detail}`);
  if (risk.unknown.length) L.push(`- Unknown (capped the score): ${risk.unknown.join(', ')}. Unknown means the check could not run — it does not mean safe.`);
  L.push('');
  L.push('## Sources');
  for (const s of sources || []) L.push(`- ${s.ok ? 'ok' : 'FAIL'}: ${s.name}${s.status ? ` (HTTP ${s.status})` : ''}${s.detail ? ` — ${s.detail}` : ''}`);
  L.push('');
  L.push('## Next step for the operator');
  L.push(risk.score >= 80
    ? 'Passes the checks that ran. If a position is taken, use the risk frame above and re-run this memo — a fresh check is one request, not a stored opinion.'
    : risk.score >= 60
      ? 'Caution: read the deductions above before sizing anything. Re-check after the trend or concentration inputs change.'
      : 'Do not chase this one on current evidence. The memo stays valid only as of the timestamp above.');
  return L.join('\n');
}
