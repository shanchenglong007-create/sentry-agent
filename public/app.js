// Sentry Agent UI — fetches /api/sentry and renders the memo.
// Every number shown comes from the server response; nothing is
// computed or invented in the browser.
const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const resultEl = $('result');
const walletResultEl = $('walletResult');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtUsd(v) {
  if (v == null || !Number.isFinite(v)) return 'unknown';
  if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (Math.abs(v) >= 1e3) return `$${(v / 1e3).toFixed(1)}k`;
  return `$${v.toFixed(2)}`;
}
function setStatus(t) { statusEl.textContent = t; }

async function runMint(mint) {
  setStatus('Running memo — pulling live CoinGecko data…');
  resultEl.classList.add('hidden');
  walletResultEl.classList.add('hidden');
  const res = await fetch(`/api/sentry?mint=${encodeURIComponent(mint)}`);
  const d = await res.json();
  if (!res.ok || d.error) { setStatus(d.error || `HTTP ${res.status}`); return; }
  $('score').textContent = `${d.risk.score}/100`;
  $('verdictText').textContent = d.risk.verdict;
  $('keyNumbers').innerHTML = [
    ['Price', d.token.priceUsd != null ? `$${d.token.priceUsd}` : 'unknown', 'CoinGecko'],
    ['Top-pool liquidity', fmtUsd(d.topPool?.reserveUsd), 'CoinGecko'],
    ['Top-10 holders', d.tokenInfo?.top10Share != null ? `${(d.tokenInfo.top10Share * 100).toFixed(2)}%` : 'unknown', 'CoinGecko Token Info'],
    ['Trend', d.trend.trend === 'unknown' ? 'unknown' : `${d.trend.trend} (EMA20 ${d.trend.ema20?.toFixed(4)} vs EMA60 ${d.trend.ema60?.toFixed(4)})`, 'GeckoTerminal OHLCV'],
    ['Volume', d.volume.ratio != null ? `${d.volume.ratio.toFixed(2)}x 20h avg — ${d.volume.confirmed ? 'confirmed' : 'not confirmed'}` : 'unknown', 'GeckoTerminal OHLCV'],
    ['Honeypot', d.tokenInfo?.isHoneypot == null ? 'unknown' : d.tokenInfo.isHoneypot ? 'FLAGGED' : 'not flagged', 'CoinGecko Token Info'],
  ].map(([k, v, s]) => `<div class="kv"><span>${esc(k)}</span><b>${esc(v)}</b><i>${esc(s)}</i></div>`).join('');
  $('memo').textContent = d.memo || '';
  $('sources').innerHTML = '<h3>Sources</h3><ul>' + (d.sources || []).map((s) => `<li>${s.ok ? 'ok' : 'FAIL'}: ${esc(s.name)}${s.detail ? ` — ${esc(s.detail)}` : ''}</li>`).join('') + `</ul><p class="note">Checked at ${esc(d.checkedAt)}. ${esc(d.disclaimer)}</p>`;
  $('copyNote').textContent = '';
  resultEl.classList.remove('hidden');
  setStatus('');
}

async function runWallet(address) {
  setStatus('Reading wallet — Solana RPC + CoinGecko prices…');
  resultEl.classList.add('hidden');
  walletResultEl.classList.add('hidden');
  const res = await fetch(`/api/sentry?wallet=${encodeURIComponent(address)}`);
  const d = await res.json();
  if (!res.ok || d.error) { setStatus(d.error || `HTTP ${res.status}`); return; }
  const rows = (d.holdings || []).map((h) => `<div class="kv"><span>${esc(h.symbol || h.mint.slice(0, 8) + '…')}</span><b>${esc(h.amount)} × ${h.priceUsd != null ? `$${h.priceUsd}` : 'unknown'} = ${fmtUsd(h.valueUsd)}</b><i><a href="${esc(h.memoUrl)}" target="_blank" rel="noopener">memo →</a></i></div>`).join('') || '<p>No token holdings found.</p>';
  $('walletBody').innerHTML = `
    <div class="kv"><span>Total value (priced holdings + SOL)</span><b>${fmtUsd(d.totalValueUsd)}</b><i>CoinGecko</i></div>
    <div class="kv"><span>SOL balance</span><b>${d.solBalance != null ? d.solBalance : 'unknown'}</b><i>Solana RPC</i></div>
    <div class="kv"><span>PnL</span><b>unknown</b><i>placeholder — no cost basis tracked</i></div>
    ${rows}
    ${d.unpricedNote ? `<p class="note">${esc(d.unpricedNote)}</p>` : ''}
    <p class="note">${esc(d.pnlNote)}</p>
    <p class="note">${esc(d.authNote)}</p>
    <p><a href="${esc(d.links.solscanWallet)}" target="_blank" rel="noopener">Open on Solscan →</a></p>
    <p class="note">Checked at ${esc(d.checkedAt)}. ${esc(d.disclaimer)}</p>`;
  walletResultEl.classList.remove('hidden');
  setStatus('');
}

$('checkMint').addEventListener('click', () => {
  const mint = $('mint').value.trim();
  if (!mint) { setStatus('Paste a token mint first.'); return; }
  runMint(mint).catch((e) => setStatus(String(e?.message || e)));
});
$('checkWallet').addEventListener('click', () => {
  const w = $('wallet').value.trim();
  if (!w) { setStatus('Paste a wallet address first.'); return; }
  runWallet(w).catch((e) => setStatus(String(e?.message || e)));
});
$('doSearch').addEventListener('click', async () => {
  const q = $('search').value.trim();
  if (q.length < 2) { setStatus('Search needs at least 2 characters.'); return; }
  setStatus('Searching CoinGecko…');
  const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
  const d = await res.json();
  if (!res.ok) { setStatus(d.error || `HTTP ${res.status}`); return; }
  $('searchResults').innerHTML = (d.results || []).map((r) => `<button class="pick" data-mint="${esc(r.mint)}">${esc(r.name || r.mint)} — ${esc(r.poolName || '')} (${esc(r.dex || '')})</button>`).join('') || '<p>No pools found.</p>';
  document.querySelectorAll('.pick').forEach((b) => b.addEventListener('click', () => {
    $('mint').value = b.dataset.mint;
    runMint(b.dataset.mint).catch((e) => setStatus(String(e?.message || e)));
  }));
  setStatus('');
});
$('copyMemo').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('memo').textContent);
    $('copyNote').textContent = 'Copied.';
  } catch { $('copyNote').textContent = 'Copy failed — select the memo text manually.'; }
});

// Shareable link: ?mint=… runs the memo on load.
const params = new URLSearchParams(location.search);
if (params.get('mint')) {
  $('mint').value = params.get('mint');
  runMint(params.get('mint')).catch((e) => setStatus(String(e?.message || e)));
} else if (params.get('wallet')) {
  $('wallet').value = params.get('wallet');
  runWallet(params.get('wallet')).catch((e) => setStatus(String(e?.message || e)));
}
