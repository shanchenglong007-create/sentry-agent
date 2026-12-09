// Sentry Agent — zero-dependency Node server (Node >= 18).
// An autonomous due-diligence agent for Solana holdings: paste a token
// mint or a wallet address, get a sourced memo — price, liquidity,
// holder concentration, safety flags, EMA20/EMA60 trend + volume
// confirmation — with every number linked to its source. It never
// trades, never places orders, never moves funds.
//
// Data flow (all live, nothing fabricated — if an upstream fails, that
// section is reported as "unknown", never filled in with made-up numbers):
//  1. CoinGecko API — token + top pools + Token Info.
//     - If COINGECKO_API_KEY is set: CoinGecko API v3 Onchain endpoints
//       (api.coingecko.com/api/v3/onchain/... or the Pro base from env).
//       NOTE: this key path is implemented from the CoinGecko docs and
//       was NOT live-tested here — no Analyst key was available to this
//       build (see BUILD-2026-12-09.md; claim deadline 2026-12-13
//       07:59 Beijing time).
//     - Without a key: CoinGecko's GeckoTerminal API
//       (api.geckoterminal.com/api/v2/...), no key, live-verified from
//       this machine on 2026-12-09 (USDC token + pools + info).
//     - Trend comes from GeckoTerminal OHLCV (hourly, limit 100):
//       EMA20/EMA60 + volume vs 20h average, the operator's live-system
//       rule (crypto-live-system: EMA20/EMA60, volume multiplier 1.20).
//     - CoinGecko simple price (no key) is used only as a SOL reference.
//  2. Solana JSON-RPC — mint/freeze authority, supply, largest holders
//     (fallback for Token Info), wallet token accounts + SOL balance.
//     Default: https://api.mainnet-beta.solana.com (SOLANA_RPC_URL to
//     change). Failures = unknown for that field only.
//  3. Wallet auth (sign-in with Solana) is a PLACEHOLDER in v0:
//     POST /api/auth/nonce and /api/auth/verify return 501
//     `not-implemented`. Nothing is verified, no signature is checked.
//     Wallet PnL is likewise a placeholder: without a cost basis the
//     agent reports current value only and marks PnL unknown.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isValidAddress, adjudicateAuthority, calcEma, emaTrend, volumeRatio,
  scoreSentry, sourceLinks, buildMemo,
} from './lib/sentry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

// --- tiny .env loader (no dependency) ---
for (const name of ['.env']) {
  const p = path.join(__dirname, name);
  if (!existsSync(p)) continue;
  const text = await readFile(p, 'utf8');
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}

const PORT = Number(process.env.PORT || 3000);
const CG_KEY = (process.env.COINGECKO_API_KEY || '').trim();
const CG_BASE = (process.env.COINGECKO_API_BASE || 'https://api.coingecko.com/api/v3').replace(/\/$/, '');
const CG_IS_PRO = CG_BASE.includes('pro-api');
const DEFAULT_SOLANA_RPC = 'https://api.mainnet-beta.solana.com';
const SOLANA_RPC = process.env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC;
const SOLANA_RPC_IS_CUSTOM = SOLANA_RPC !== DEFAULT_SOLANA_RPC;
const CACHE_TTL_MS = 60_000;
const cache = new Map();

// --- helpers ---
let lastGeckoCallAt = 0;
const GECKO_MIN_GAP_MS = 2000; // public GeckoTerminal limit ~30/min
async function fetchJson(url, { timeoutMs = 10_000, headers = {} } = {}) {
  const isGecko = url.includes('geckoterminal.com');
  if (isGecko) {
    const wait = GECKO_MIN_GAP_MS - (Date.now() - lastGeckoCallAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastGeckoCallAt = Date.now();
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { headers, signal: ctrl.signal });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* keep null */ }
      if (res.status === 429 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      return { ok: res.ok, status: res.status, json, text: text.slice(0, 500) };
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      return { ok: false, status: 0, json: null, error: String(err?.message || err) };
    } finally {
      clearTimeout(t);
    }
  }
  return { ok: false, status: 429, json: null, error: 'Rate limited by upstream after retry' };
}

async function rpc(method, params, timeoutMs = 8_000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(SOLANA_RPC, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: ctrl.signal,
    });
    const json = await res.json();
    return { ok: res.ok && !json.error, json };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  } finally {
    clearTimeout(t);
  }
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Normalise a CoinGecko v3 Onchain / GeckoTerminal token+pools payload.
// (Same shape as the sibling Pre-swap Check; pools ranked by 24h volume,
// not reserve — a brand-new pool can report an absurd reserve.)
function normaliseOnchain(tokenJson, poolsJson) {
  const t = tokenJson?.data?.attributes || null;
  if (!t) return null;
  const pools = (poolsJson?.data || [])
    .map((p) => {
      const a = p.attributes || {};
      const buys = num(a.transactions?.h24?.buys);
      const sells = num(a.transactions?.h24?.sells);
      return {
        address: a.address || p.id?.split('_').pop() || null,
        dex: a.dex_id || p.relationships?.dex?.data?.id || null,
        name: a.name || null,
        reserveUsd: num(a.reserve_in_usd),
        volume24hUsd: num(a.volume_usd?.h24),
        priceChange24hPct: num(a.price_change_percentage?.h24),
        poolCreatedAt: a.pool_created_at || null,
        buys24h: buys,
        sells24h: sells,
      };
    })
    .filter((p) => p.volume24hUsd != null || p.reserveUsd != null)
    .sort((a, b) => (b.volume24hUsd || 0) - (a.volume24hUsd || 0) || (b.reserveUsd || 0) - (a.reserveUsd || 0));
  return {
    name: t.name || null,
    symbol: t.symbol || null,
    decimals: num(t.decimals),
    priceUsd: num(t.price_usd),
    fdvUsd: num(t.fdv_usd),
    marketCapUsd: num(t.market_cap_usd),
    volume24hUsd: num(t.volume_usd?.h24),
    totalSupply: num(t.normalized_total_supply ?? t.total_supply),
    imageUrl: t.image_url || null,
    topPools: pools.slice(0, 5),
  };
}

// Parse a CoinGecko Token Info payload (v3 Onchain /info or the
// GeckoTerminal /info endpoint, same JSON:API shape, no key needed on
// GeckoTerminal). Primary source for holder concentration, authority,
// honeypot flag and gt_score.
function parseTokenInfo(infoJson) {
  const a = infoJson?.data?.attributes || null;
  if (!a) return null;
  const dist = a.holders?.distribution_percentage || null;
  const rawTop10 = dist?.top_10 != null ? num(dist.top_10) : null;
  const top10 = rawTop10 == null ? null : rawTop10 > 1 ? rawTop10 / 100 : rawTop10;
  const yesNo = (v) => (v === 'yes' ? true : v === 'no' ? false : null);
  // is_honeypot arrives as true/false on some tokens and as the
  // strings "yes"/"no"/"unknown" on others — normalise to boolean or
  // null. Anything that is not a clear yes/no is unknown, never clean.
  const honey = a.is_honeypot;
  const isHoneypot = honey === true || honey === 'yes' ? true : honey === false || honey === 'no' ? false : null;
  return {
    holdersCount: num(a.holders?.count),
    top10Share: top10 != null && Number.isFinite(top10) && top10 >= 0 && top10 <= 1 ? top10 : null,
    holdersUpdatedAt: a.holders?.last_updated || null,
    mintAuthorityPresent: yesNo(a.mint_authority),
    freezeAuthorityPresent: yesNo(a.freeze_authority),
    gtScore: num(a.gt_score),
    isHoneypot,
    coingeckoCoinId: a.coingecko_coin_id || null,
    developerHoldingPct: num(a.developer_holding_percentage),
  };
}

async function sentryMint(mint) {
  const cacheKey = `mint:${mint}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.data;

  const sources = [];
  let onchain = null;
  let onchainSource = null;

  // 1) CoinGecko v3 Onchain — only when a key is configured.
  if (CG_KEY) {
    const headers = CG_IS_PRO
      ? { 'x-cg-pro-api-key': CG_KEY }
      : { 'x-cg-demo-api-key': CG_KEY };
    const [tok, pools] = await Promise.all([
      fetchJson(`${CG_BASE}/onchain/networks/solana/tokens/${mint}`, { headers }),
      fetchJson(`${CG_BASE}/onchain/networks/solana/tokens/${mint}/pools`, { headers }),
    ]);
    const parsed = normaliseOnchain(tok.json, pools.json);
    if (parsed) {
      onchain = parsed;
      onchainSource = 'CoinGecko API v3 Onchain (key)';
      sources.push({ name: onchainSource, ok: true });
    } else {
      sources.push({ name: 'CoinGecko API v3 Onchain (key)', ok: false, status: tok.status, detail: tok.json?.status?.error_message || tok.error || tok.text || 'no token data' });
    }
  }

  // 2) GeckoTerminal (CoinGecko's onchain/DEX data API, no key needed).
  if (!onchain) {
    const [tok, pools] = await Promise.all([
      fetchJson(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}`),
      fetchJson(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}/pools`),
    ]);
    const parsed = normaliseOnchain(tok.json, pools.json);
    if (parsed) {
      onchain = parsed;
      onchainSource = 'CoinGecko GeckoTerminal API (no key)';
      sources.push({ name: onchainSource, ok: true });
    } else {
      sources.push({ name: 'CoinGecko GeckoTerminal API (no key)', ok: false, status: tok.status, detail: tok.json?.errors?.[0]?.detail || tok.error || tok.text || 'no token data' });
    }
  }

  if (!onchain) {
    const data = { mint, checkedAt: new Date().toISOString(), sources, error: 'No live token data. CoinGecko returned no usable token or pools for this mint — it may not exist on Solana, or the API is rate-limiting. Nothing was invented to fill the gap.' };
    return data; // Errors are NOT cached.
  }

  // 2b) CoinGecko Token Info — holder concentration + authority + honeypot.
  let tokenInfo = null;
  let tokenInfoSource = null;
  const infoRes = await fetchJson(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}/info`);
  const parsedInfo = parseTokenInfo(infoRes.json);
  if (parsedInfo) {
    tokenInfo = parsedInfo;
    tokenInfoSource = 'CoinGecko GeckoTerminal Token Info (no key)';
    sources.push({ name: tokenInfoSource, ok: true });
  } else {
    sources.push({ name: 'CoinGecko GeckoTerminal Token Info (no key)', ok: false, status: infoRes.status, detail: infoRes.error || infoRes.text || 'no token info' });
  }

  // 3) Solana RPC — authority, supply, largest holders (fallback only).
  const solana = { available: false, mintAuthorityRevoked: null, freezeAuthorityRevoked: null, supply: null, top10Share: null, error: null };
  const [info, supply, largest] = await Promise.all([
    rpc('getAccountInfo', [mint, { encoding: 'jsonParsed' }]),
    rpc('getTokenSupply', [mint]),
    rpc('getTokenLargestAccounts', [mint]),
  ]);
  const rpcErrors = [];
  if (info.ok) {
    const parsed = info.json?.result?.value?.data?.parsed?.info || null;
    solana.mintAuthorityRevoked = parsed ? (parsed.mintAuthority === null ? true : parsed.mintAuthority == null ? null : false) : null;
    solana.freezeAuthorityRevoked = parsed ? (parsed.freezeAuthority === null ? true : parsed.freezeAuthority == null ? null : false) : null;
    solana.available = true;
  } else rpcErrors.push(`getAccountInfo: ${info.json?.error?.message || info.error || 'failed'}`);
  if (supply.ok) {
    solana.supply = num(supply.json?.result?.value?.uiAmountString);
    solana.available = true;
  } else rpcErrors.push(`getTokenSupply: ${supply.json?.error?.message || supply.error || 'failed'}`);
  if (largest.ok) {
    const accounts = largest.json?.result?.value || [];
    const supplyForShare = solana.supply ?? num(supply.json?.result?.value?.uiAmountString);
    if (supplyForShare && accounts.length) {
      solana.top10Share = accounts.slice(0, 10).reduce((s, a) => s + (num(a.uiAmountString) || 0), 0) / supplyForShare;
    }
    solana.available = true;
  } else rpcErrors.push(`getTokenLargestAccounts: ${largest.json?.error?.message || largest.error || 'failed'}`);
  if (rpcErrors.length) {
    solana.error = rpcErrors.join('; ');
    sources.push({ name: 'Solana JSON-RPC', ok: solana.available, detail: solana.error });
  } else {
    sources.push({ name: 'Solana JSON-RPC', ok: true });
  }

  // 4) SOL reference price (CoinGecko simple price, no key).
  let solPriceUsd = null;
  const sol = await fetchJson('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd');
  if (sol.ok) solPriceUsd = num(sol.json?.solana?.usd);

  const top = onchain.topPools[0] || null;
  const poolAgeDays = top?.poolCreatedAt ? (Date.now() - Date.parse(top.poolCreatedAt)) / 86_400_000 : null;
  const buys = top?.buys24h, sells = top?.sells24h;
  const sellRatio = (buys != null && sells != null && buys + sells > 0) ? sells / (buys + sells) : null;

  // 5) Trend: hourly OHLCV from GeckoTerminal on the top pool.
  // EMA20/EMA60 + volume vs 20h average — the live-system rule.
  let trend = { trend: 'unknown', ema20: null, ema60: null, closesUsed: 0, reason: 'No top pool, so no OHLCV was requested.' };
  let vol = { ratio: null, confirmed: null, reason: 'No OHLCV data.' };
  if (top?.address) {
    const ohlcv = await fetchJson(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${top.address}/ohlcv/hour?aggregate=1&limit=100`);
    const list = ohlcv.json?.data?.attributes?.ohlcv_list || null;
    if (Array.isArray(list) && list.length) {
      const closes = list.map((c) => num(c[4]));
      const volumes = list.map((c) => num(c[5]));
      trend = emaTrend(closes);
      vol = volumeRatio(volumes);
      sources.push({ name: 'CoinGecko GeckoTerminal OHLCV (hourly, 100 candles)', ok: true });
    } else {
      sources.push({ name: 'CoinGecko GeckoTerminal OHLCV (hourly)', ok: false, status: ohlcv.status, detail: ohlcv.json?.errors?.[0]?.detail || ohlcv.error || ohlcv.text || 'no candles' });
      trend = { trend: 'unknown', ema20: null, ema60: null, closesUsed: 0, reason: 'OHLCV returned no candles.' };
    }
  }

  const top10Share = tokenInfo?.top10Share ?? solana.top10Share ?? null;
  const mintAdj = adjudicateAuthority(tokenInfo?.mintAuthorityPresent ?? null, solana.mintAuthorityRevoked);
  const freezeAdj = adjudicateAuthority(tokenInfo?.freezeAuthorityPresent ?? null, solana.freezeAuthorityRevoked);
  const authorityConflict = mintAdj.conflict || freezeAdj.conflict;
  if (mintAdj.conflict) sources.push({ name: 'Mint authority: CoinGecko and Solana disagree — treated as unknown', ok: false });
  if (freezeAdj.conflict) sources.push({ name: 'Freeze authority: CoinGecko and Solana disagree — treated as unknown', ok: false });

  const risk = scoreSentry({
    liquidityUsd: top?.reserveUsd ?? null,
    poolAgeDays,
    mintAuthority: mintAdj.present === null ? null : mintAdj.present ? 'authority-present' : false,
    freezeAuthority: freezeAdj.present === null ? null : freezeAdj.present ? 'authority-present' : false,
    top10Share,
    holdersCount: tokenInfo?.holdersCount ?? null,
    sellRatio,
    volume24hUsd: top?.volume24hUsd ?? null,
    priceChange24hPct: top?.priceChange24hPct ?? null,
    isHoneypot: tokenInfo?.isHoneypot ?? null,
    trend: trend.trend,
    volumeConfirmed: vol.confirmed,
  });

  const links = sourceLinks({ mint, poolAddress: top?.address || null, coingeckoCoinId: tokenInfo?.coingeckoCoinId || null });
  const data = {
    mint,
    checkedAt: new Date().toISOString(),
    sources,
    onchainSource,
    token: {
      name: onchain.name, symbol: onchain.symbol, decimals: onchain.decimals,
      priceUsd: onchain.priceUsd, fdvUsd: onchain.fdvUsd,
      marketCapUsd: onchain.marketCapUsd, volume24hUsd: onchain.volume24hUsd,
      totalSupply: onchain.totalSupply, imageUrl: onchain.imageUrl,
      coingeckoCoinId: tokenInfo?.coingeckoCoinId || null,
    },
    tokenInfo: tokenInfo ? {
      holdersCount: tokenInfo.holdersCount, top10Share: tokenInfo.top10Share,
      holdersUpdatedAt: tokenInfo.holdersUpdatedAt,
      mintAuthorityPresent: tokenInfo.mintAuthorityPresent,
      freezeAuthorityPresent: tokenInfo.freezeAuthorityPresent,
      gtScore: tokenInfo.gtScore, isHoneypot: tokenInfo.isHoneypot,
      developerHoldingPct: tokenInfo.developerHoldingPct, source: tokenInfoSource,
    } : null,
    topPool: top ? {
      address: top.address, dex: top.dex, name: top.name,
      reserveUsd: top.reserveUsd, volume24hUsd: top.volume24hUsd,
      priceChange24hPct: top.priceChange24hPct, poolCreatedAt: top.poolCreatedAt,
      poolAgeDays, buys24h: buys, sells24h: sells, sellRatio,
    } : null,
    otherPools: onchain.topPools.slice(1),
    trend,
    volume: vol,
    solana: {
      available: solana.available,
      mintAuthorityRevoked: solana.mintAuthorityRevoked ?? null,
      freezeAuthorityRevoked: solana.freezeAuthorityRevoked ?? null,
      supply: solana.supply, top10Share: solana.top10Share, error: solana.error,
      holderSource: tokenInfo ? 'CoinGecko Token Info' : (solana.top10Share != null ? 'Solana RPC' : null),
      mintAuthorityPresent: mintAdj.present,
      freezeAuthorityPresent: freezeAdj.present,
      authorityConflict,
      authoritySource: tokenInfo ? 'CoinGecko Token Info' : (solana.mintAuthorityRevoked != null || solana.freezeAuthorityRevoked != null ? 'Solana RPC' : null),
    },
    solPriceUsd,
    risk,
    links,
    disclaimer: 'Not financial advice. Figures are live data as of checkedAt, from the sources listed. Unknown means the check could not be run — it does not mean safe.',
  };
  data.memo = buildMemo(data);
  cache.set(cacheKey, { at: Date.now(), data });
  return data;
}

// Wallet overview: token accounts + SOL balance via Solana RPC,
// priced via CoinGecko GeckoTerminal (no key). PnL is a PLACEHOLDER:
// without a cost basis there is no PnL to report, so pnlUsd is null
// with the reason stated — never a made-up number.
const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const MAX_PRICED_HOLDINGS = 8;
async function sentryWallet(address) {
  const cacheKey = `wallet:${address}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.data;
  const sources = [];
  const [accounts, balance] = await Promise.all([
    rpc('getTokenAccountsByOwner', [address, { programId: TOKEN_PROGRAM_ID }, { encoding: 'jsonParsed' }]),
    rpc('getBalance', [address]),
  ]);
  if (!accounts.ok) {
    return { address, checkedAt: new Date().toISOString(), sources, error: `Solana RPC getTokenAccountsByOwner failed: ${accounts.json?.error?.message || accounts.error || 'failed'}. Nothing was invented to fill the gap.` };
  }
  sources.push({ name: 'Solana JSON-RPC getTokenAccountsByOwner + getBalance', ok: true });
  const raw = (accounts.json?.result?.value || [])
    .map((a) => {
      const info = a?.account?.data?.parsed?.info || null;
      const amt = num(info?.tokenAmount?.uiAmount);
      return { mint: info?.mint || null, amount: amt, decimals: num(info?.tokenAmount?.decimals) };
    })
    .filter((h) => h.mint && h.amount != null && h.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  const solLamports = num(balance.json?.result?.value);
  const solBalance = solLamports != null ? solLamports / 1e9 : null;

  let solPriceUsd = null;
  const sol = await fetchJson('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd');
  if (sol.ok) solPriceUsd = num(sol.json?.solana?.usd);
  sources.push({ name: 'CoinGecko simple price (SOL)', ok: sol.ok, status: sol.status });

  const holdings = [];
  let pricedValueUsd = 0;
  for (const h of raw.slice(0, MAX_PRICED_HOLDINGS)) {
    const r = await fetchJson(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${h.mint}`);
    const t = r.json?.data?.attributes || null;
    const priceUsd = t ? num(t.price_usd) : null;
    const valueUsd = priceUsd != null ? h.amount * priceUsd : null;
    if (valueUsd != null) pricedValueUsd += valueUsd;
    holdings.push({
      mint: h.mint,
      symbol: t?.symbol || null,
      name: t?.name || null,
      amount: h.amount,
      priceUsd,
      valueUsd,
      memoUrl: `/api/sentry?mint=${h.mint}`,
      source: r.ok ? 'CoinGecko GeckoTerminal API (no key)' : `price lookup failed (HTTP ${r.status})`,
    });
  }
  const unpriced = raw.slice(MAX_PRICED_HOLDINGS);
  const solValueUsd = solBalance != null && solPriceUsd != null ? solBalance * solPriceUsd : null;
  const totalValueUsd = pricedValueUsd + (solValueUsd || 0);
  const data = {
    address,
    checkedAt: new Date().toISOString(),
    sources,
    holdings,
    unpricedCount: unpriced.length,
    unpricedNote: unpriced.length ? `Only the first ${MAX_PRICED_HOLDINGS} holdings were priced (GeckoTerminal rate limits); ${unpriced.length} more holding(s) not priced.` : null,
    solBalance,
    solPriceUsd,
    solValueUsd,
    totalValueUsd,
    pnlUsd: null,
    pnlNote: 'PnL placeholder (v0): no cost basis is tracked, so no profit/loss can be computed. Needs wallet sign-in + trade-history import — see /api/auth/* (also placeholder in v0). Current value only is reported.',
    authNote: 'Wallet sign-in (Solana signature) is not wired in v0: POST /api/auth/nonce and /api/auth/verify return 501 not-implemented. This wallet view uses only the public address — no signature, no private key, nothing to sign.',
    links: {
      solscanWallet: `https://solscan.io/account/${address}`,
    },
    disclaimer: 'Not financial advice. Holdings are live onchain data as of checkedAt; prices from CoinGecko GeckoTerminal. Unknown means the lookup could not run — it does not mean zero.',
  };
  cache.set(cacheKey, { at: Date.now(), data });
  return data;
}

// --- HTTP server ---
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };

const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 10;
const rateSeen = new Map();
function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}
function rateLimited(ip) {
  const now = Date.now();
  const list = (rateSeen.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (list.length >= RATE_MAX) return true;
  list.push(now);
  rateSeen.set(ip, list);
  return false;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of cache) if (now - v.at > CACHE_TTL_MS) cache.delete(k);
  for (const [ip, list] of rateSeen) {
    const fresh = list.filter((t) => now - t < RATE_WINDOW_MS);
    if (fresh.length) rateSeen.set(ip, fresh); else rateSeen.delete(ip);
  }
}, 60_000).unref();

function readJsonBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 10_000) req.destroy(); });
    req.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); } catch { resolve(null); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; connect-src 'self'; style-src 'self'; script-src 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, coingeckoKeyConfigured: Boolean(CG_KEY), solanaRpcCustom: SOLANA_RPC_IS_CUSTOM, auth: 'placeholder', pnl: 'placeholder' }));
      return;
    }
    // Wallet sign-in placeholders (v0): honest 501, never a fake verify.
    if (url.pathname === '/api/auth/nonce' && req.method === 'POST') {
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'not-implemented', error: 'Wallet sign-in (Solana signature login) is a placeholder in v0 — no nonce is issued and no signature is verified. Wiring SIWS is a next step (see README).' }));
      return;
    }
    if (url.pathname === '/api/auth/verify' && req.method === 'POST') {
      await readJsonBody(req);
      res.writeHead(501, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'not-implemented', error: 'Wallet sign-in (Solana signature login) is a placeholder in v0 — no signature is verified. Nothing here authenticates a wallet.' }));
      return;
    }
    if (url.pathname === '/api/search') {
      if (rateLimited(clientIp(req))) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Too many searches. Wait a minute and try again.' }));
        return;
      }
      const q = (url.searchParams.get('q') || '').trim();
      if (!q || q.length < 2 || q.length > 100) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Search needs 2–100 characters.' }));
        return;
      }
      const r = await fetchJson(`https://api.geckoterminal.com/api/v2/search/pools?query=${encodeURIComponent(q)}&network=solana&page=1`);
      if (!r.ok) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Search failed upstream (HTTP ${r.status}). Try again in a minute.` }));
        return;
      }
      const seen = new Map();
      for (const p of r.json?.data || []) {
        const mint = p.relationships?.base_token?.data?.id?.split('_').pop() || null;
        if (!mint || seen.has(mint)) continue;
        const name = (p.attributes?.name || '').split(' / ')[0] || null;
        seen.set(mint, { mint, name, poolName: p.attributes?.name || null, dex: p.attributes?.dex_id || p.relationships?.dex?.data?.id || null });
        if (seen.size >= 8) break;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ query: q, results: [...seen.values()], source: 'CoinGecko GeckoTerminal search (no key)' }));
      return;
    }
    if (url.pathname === '/api/sentry') {
      if (rateLimited(clientIp(req))) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Too many checks. Wait a minute and try again.' }));
        return;
      }
      const mint = (url.searchParams.get('mint') || '').trim();
      const wallet = (url.searchParams.get('wallet') || '').trim();
      if (mint) {
        if (!isValidAddress(mint)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid Solana mint address. Paste a base58 mint address (32 bytes).' }));
          return;
        }
        const data = await sentryMint(mint);
        res.writeHead(data.error ? 502 : 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
        return;
      }
      if (wallet) {
        if (!isValidAddress(wallet)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid Solana wallet address. Paste a base58 wallet address (32 bytes).' }));
          return;
        }
        const data = await sentryWallet(wallet);
        res.writeHead(data.error ? 502 : 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
        return;
      }
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Pass ?mint=<token mint> for a token memo or ?wallet=<wallet address> for a wallet overview.' }));
      return;
    }
    let file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const filePath = path.normalize(path.join(PUBLIC_DIR, file));
    if (!filePath.startsWith(PUBLIC_DIR + path.sep) || !existsSync(filePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath);
    const body = await readFile(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(body);
  } catch (err) {
    if (res.headersSent) { res.end(); return; }
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(err?.message || err) }));
  }
});

server.listen(PORT, () => {
  console.log(`Sentry Agent running at http://localhost:${PORT}`);
  console.log(`CoinGecko key configured: ${Boolean(CG_KEY)} (without one, GeckoTerminal API is used)`);
  console.log(`Solana RPC: ${SOLANA_RPC_IS_CUSTOM ? 'custom endpoint configured' : 'public default'}`);
  console.log('Auth (wallet sign-in) + wallet PnL: placeholders in v0');
});
