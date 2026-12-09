// Pure-logic unit tests — no network. Run: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidAddress, adjudicateAuthority, isEstablished, calcEma, emaTrend,
  volumeRatio, scoreSentry, buildMemo, sourceLinks,
} from '../lib/sentry.js';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

test('isValidAddress accepts real mints, rejects junk', () => {
  assert.equal(isValidAddress(USDC), true);
  assert.equal(isValidAddress(BONK), true);
  assert.equal(isValidAddress('not-a-mint'), false);
  assert.equal(isValidAddress(''), false);
  assert.equal(isValidAddress(null), false);
  assert.equal(isValidAddress('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v0'), false); // 33 bytes
  assert.equal(isValidAddress('11111111111111111111111111111111'), true); // system program: 32 zero bytes
  assert.equal(isValidAddress('1111111111111111111111111111111'), false); // 31 zero bytes
});

test('calcEma of a flat series is the flat value', () => {
  const out = calcEma(new Array(70).fill(10), 20);
  assert.equal(out[69], 10);
  assert.equal(out[18], null); // not enough data yet
  assert.equal(out[19], 10); // seeded with SMA
});

test('emaTrend: rising closes are up, falling are down, <61 closes unknown', () => {
  const up = Array.from({ length: 100 }, (_, i) => 100 + i);
  const tUp = emaTrend(up);
  assert.equal(tUp.trend, 'up');
  assert.ok(tUp.ema20 > tUp.ema60);
  const down = Array.from({ length: 100 }, (_, i) => 200 - i);
  assert.equal(emaTrend(down).trend, 'down');
  assert.equal(emaTrend(new Array(30).fill(5)).trend, 'unknown');
  assert.equal(emaTrend([]).trend, 'unknown');
});

test('volumeRatio: 1.2x threshold is the confirmation line', () => {
  const vols = [...new Array(20).fill(100), 120];
  const r = volumeRatio(vols);
  assert.equal(r.ratio, 1.2);
  assert.equal(r.confirmed, true);
  const weak = [...new Array(20).fill(100), 119];
  assert.equal(volumeRatio(weak).confirmed, false);
  assert.equal(volumeRatio(new Array(5).fill(100)).ratio, null);
});

test('adjudicateAuthority: disagreement becomes unknown + conflict', () => {
  assert.deepEqual(adjudicateAuthority(false, true), { present: false, conflict: false });
  assert.deepEqual(adjudicateAuthority(true, false), { present: true, conflict: false }); // both say present — agree
  assert.deepEqual(adjudicateAuthority(true, true), { present: null, conflict: true }); // present vs revoked — disagree
  assert.deepEqual(adjudicateAuthority(false, false), { present: null, conflict: true }); // revoked vs present — disagree
  assert.deepEqual(adjudicateAuthority(null, true), { present: false, conflict: false });
  assert.deepEqual(adjudicateAuthority(null, null), { present: null, conflict: false });
});

test('isEstablished needs all three: age, liquidity, holders', () => {
  assert.equal(isEstablished({ poolAgeDays: 200, liquidityUsd: 5_000_000, holdersCount: 50_000 }), true);
  assert.equal(isEstablished({ poolAgeDays: 10, liquidityUsd: 5_000_000, holdersCount: 50_000 }), false);
  assert.equal(isEstablished({ poolAgeDays: 200, liquidityUsd: 100, holdersCount: 50_000 }), false);
  assert.equal(isEstablished({ poolAgeDays: 200, liquidityUsd: 5_000_000, holdersCount: 50 }), false);
});

test('scoreSentry: USDC-like established token passes >= 80', () => {
  const s = scoreSentry({
    liquidityUsd: 17_000_000, poolAgeDays: 900, mintAuthority: 'authority-present',
    freezeAuthority: 'authority-present', top10Share: 0.3954, holdersCount: 9_694_121,
    sellRatio: 0.5, volume24hUsd: 5_000_000, priceChange24hPct: 0.01,
    isHoneypot: false, trend: 'up', volumeConfirmed: true,
  });
  assert.ok(s.score >= 80, `expected >=80, got ${s.score}: ${JSON.stringify(s.reasons)}`);
  assert.equal(s.incomplete, false);
  assert.match(s.verdict, /PASS/);
});

test('scoreSentry: honeypot caps at 20 no matter the trend', () => {
  const s = scoreSentry({
    liquidityUsd: 5_000_000, poolAgeDays: 300, mintAuthority: false,
    freezeAuthority: false, top10Share: 0.2, holdersCount: 50_000,
    sellRatio: 0.5, volume24hUsd: 1_000_000, isHoneypot: true,
    trend: 'up', volumeConfirmed: true,
  });
  assert.ok(s.score <= 20, `expected <=20, got ${s.score}`);
  assert.match(s.verdict, /AVOID/);
});

test('scoreSentry: downtrend deducts, unknown trend caps at 79', () => {
  const base = {
    liquidityUsd: 5_000_000, poolAgeDays: 300, mintAuthority: false,
    freezeAuthority: false, top10Share: 0.2, holdersCount: 50_000,
    sellRatio: 0.5, volume24hUsd: 1_000_000, isHoneypot: false,
  };
  const down = scoreSentry({ ...base, trend: 'down', volumeConfirmed: false });
  const unknown = scoreSentry({ ...base, trend: 'unknown', volumeConfirmed: null });
  assert.ok(down.score < 100, `downtrend should deduct, got ${down.score}`);
  assert.ok(unknown.score <= 79, `unknown trend should cap at 79, got ${unknown.score}`);
  assert.equal(unknown.incomplete, true);
  assert.ok(unknown.unknown.includes('trend (EMA20/EMA60)'));
});

test('scoreSentry: non-boolean honeypot value is unknown, not clean', () => {
  const base = {
    liquidityUsd: 5_000_000, poolAgeDays: 300, mintAuthority: false,
    freezeAuthority: false, top10Share: 0.2, holdersCount: 50_000,
    sellRatio: 0.5, volume24hUsd: 1_000_000, isHoneypot: false,
    trend: 'up', volumeConfirmed: true,
  };
  const clean = scoreSentry(base);
  assert.ok(clean.score >= 80, `clean should pass, got ${clean.score}`);
  // The API sometimes returns the string "unknown" for is_honeypot:
  // that must cap the score, never count as "not flagged".
  const weird = scoreSentry({ ...base, isHoneypot: 'unknown' });
  assert.ok(weird.unknown.includes('honeypot flag'));
  assert.ok(weird.score <= 79, `stray honeypot value should cap at 79, got ${weird.score}`);
});

test('scoreSentry: thin + young + concentrated + mintable is high risk', () => {
  const s = scoreSentry({
    liquidityUsd: 20_000, poolAgeDays: 2, mintAuthority: 'authority-present',
    freezeAuthority: 'authority-present', top10Share: 0.85, holdersCount: 40,
    sellRatio: 0.8, volume24hUsd: 100, isHoneypot: false,
    trend: 'down', volumeConfirmed: false,
  });
  assert.ok(s.score < 40, `expected <40, got ${s.score}`);
  assert.match(s.verdict, /AVOID/);
});

test('buildMemo: every section present, every figure next to a source link', () => {
  const links = sourceLinks({ mint: USDC, poolAddress: 'pooladdr', coingeckoCoinId: 'usd-coin' });
  const memo = buildMemo({
    mint: USDC,
    checkedAt: '2026-12-09T00:00:00.000Z',
    token: { symbol: 'USDC', name: 'USD Coin', priceUsd: 1.0, marketCapUsd: 8_000_000_000, fdvUsd: 8_000_000_000 },
    topPool: { name: 'USDC / SOL', dex: 'raydium', reserveUsd: 17_000_000, volume24hUsd: 5_000_000, priceChange24hPct: 0.01, poolAgeDays: 900, buys24h: 100, sells24h: 100, sellRatio: 0.5 },
    tokenInfo: { holdersCount: 9694121, top10Share: 0.3954, mintAuthorityPresent: true, freezeAuthorityPresent: true, gtScore: 80, isHoneypot: false },
    trend: { trend: 'up', ema20: 1.0, ema60: 0.99, closesUsed: 100, strengthening: true, reason: null },
    vol: { ratio: 1.5, confirmed: true, reason: null },
    risk: scoreSentry({
      liquidityUsd: 17_000_000, poolAgeDays: 900, mintAuthority: 'authority-present',
      freezeAuthority: 'authority-present', top10Share: 0.3954, holdersCount: 9_694_121,
      sellRatio: 0.5, volume24hUsd: 5_000_000, priceChange24hPct: 0.01,
      isHoneypot: false, trend: 'up', volumeConfirmed: true,
    }),
    links,
    sources: [{ name: 'CoinGecko GeckoTerminal API (no key)', ok: true }],
    authorityConflict: false,
    solPriceUsd: 60.14,
  });
  assert.match(memo, /Sentry memo — USDC/);
  assert.match(memo, /Verdict: \d+\/100/);
  assert.match(memo, /EMA20/);
  assert.match(memo, /1\.50x/);
  assert.match(memo, /39\.54%/);
  assert.match(memo, /coingecko\.com\/en\/coins\/usd-coin/);
  assert.match(memo, /geckoterminal\.com\/solana\/pools\/pooladdr/);
  assert.match(memo, /solscan\.io\/token\/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/);
  assert.match(memo, /Not financial advice/);
  assert.match(memo, /hard stop −1\.5%/);
});

test('sourceLinks: nulls when ids are missing, never a broken URL', () => {
  const l = sourceLinks({ mint: USDC, poolAddress: null, coingeckoCoinId: null });
  assert.equal(l.coingeckoToken, null);
  assert.equal(l.geckoterminalPool, null);
  assert.match(l.solscanToken, /solscan\.io\/token\//);
});
