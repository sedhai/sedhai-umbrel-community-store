"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v1.0.0";
const PORT = Number(process.env.PORT || 3845);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "assets");
const MAX_BODY_BYTES = 16 * 1024 * 1024; // Supports 8MB+ upload bursts

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

/* ============================================================================
 * 1. SEDHAI PULSE CUSTOM SVG LOGO & ICON
 * ========================================================================== */

const PULSE_ICON_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="Sedhai Pulse Speed & Network Logo">',
  '  <defs>',
  '    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">',
  '      <stop offset="0%" stop-color="#0d1b2a"/>',
  '      <stop offset="100%" stop-color="#050911"/>',
  '    </linearGradient>',
  '    <linearGradient id="arcGrad" x1="0%" y1="100%" x2="100%" y2="0%">',
  '      <stop offset="0%" stop-color="#38bdf8"/>',
  '      <stop offset="55%" stop-color="#34d399"/>',
  '      <stop offset="100%" stop-color="#fbbf24"/>',
  '    </linearGradient>',
  '  </defs>',
  '  <rect x="16" y="16" width="480" height="480" rx="112" fill="url(#bg)" stroke="#38bdf8" stroke-opacity="0.35" stroke-width="8"/>',
  '  <path d="M 104 334 A 152 152 0 1 1 408 334" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="26" stroke-linecap="round"/>',
  '  <path d="M 104 334 A 152 152 0 0 1 364 148" fill="none" stroke="url(#arcGrad)" stroke-width="26" stroke-linecap="round"/>',
  '  <polyline points="124,274 182,274 214,208 256,336 298,224 330,274 388,274" fill="none" stroke="#f8fafc" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/>',
  '  <circle cx="256" cy="378" r="14" fill="#fbbf24"/>',
  '  <text x="256" y="438" text-anchor="middle" fill="#94a3b8" font-family="system-ui, -apple-system, sans-serif" font-size="30" font-weight="800" letter-spacing="5">SEDHAI PULSE</text>',
  '</svg>'
].join("\n");

const DEFAULT_ICON_PATH = path.join(ASSETS_DIR, "icon.svg");
try {
  if (!fs.existsSync(DEFAULT_ICON_PATH)) {
    fs.writeFileSync(DEFAULT_ICON_PATH, PULSE_ICON_SVG, "utf8");
  }
} catch {}

/* ============================================================================
 * 2. PRE-ALLOCATED TEST PAYLOADS & ECOSYSTEM TARGETS
 * ========================================================================== */

const DOWNLINK_1MB = Buffer.alloc(1024 * 1024);
crypto.randomFillSync(DOWNLINK_1MB);

const ECOSYSTEM_HOSTS = [
  "sedhai.com",
  "uno.sedhai.com",
  "www.sedhai.com",
  "api.sedhai.com",
  "pulse.sedhai.com",
  "status.sedhai.com",
  "umbrel.local"
];

/* ============================================================================
 * 3. CLIENT HTML BUILDER (FAST.COM SPEED TEST + NET TOOLS + LOCAL STORAGE + SCAN)
 * ========================================================================== */

function buildClientHtml() {
  const clientConfig = JSON.stringify({
    version: APP_VERSION,
    ecosystemHosts: ECOSYSTEM_HOSTS
  });

  const clientScript = [
    "(function () {",
    "  'use strict';",
    "  const CFG = " + clientConfig + ";",
    "  const STORAGE_KEY = 'sedhai_pulse_v1';",
    "  const DEFAULT_LOCAL_STATE = {",
    "    history: [],",
    "    customHosts: [],",
    "    notes: '',",
    "    autoRun: true,",
    "    autoScan: true",
    "  };",
    "",
    "  function el(tag, cls, text) {",
    "    const n = document.createElement(tag);",
    "    if (cls) n.className = cls;",
    "    if (text !== undefined && text !== null) n.textContent = String(text);",
    "    return n;",
    "  }",
    "",
    "  function loadLocalState() {",
    "    try {",
    "      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');",
    "      return Object.assign({}, DEFAULT_LOCAL_STATE, raw, {",
    "        history: Array.isArray(raw.history) ? raw.history.slice(0, 30) : [],",
    "        customHosts: Array.isArray(raw.customHosts) ? raw.customHosts.slice(0, 20) : []",
    "      });",
    "    } catch (e) { return Object.assign({}, DEFAULT_LOCAL_STATE); }",
    "  }",
    "",
    "  let localState = loadLocalState();",
    "  function saveLocalState() {",
    "    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(localState)); } catch (e) {}",
    "  }",
    "",
    "  function toast(msg) {",
    "    const t = document.getElementById('toast');",
    "    if (!t) return;",
    "    t.textContent = msg;",
    "    t.classList.add('show');",
    "    clearTimeout(t._t);",
    "    t._t = setTimeout(function () { t.classList.remove('show'); }, 2200);",
    "  }",
    "",
    "  let testAbort = null;",
    "  let runningTest = false;",
    "  let latestMetrics = { downloadMbps: null, uploadMbps: null, pingMs: null, jitterMs: null, loadedPingMs: null };",
    "",
    "  async function measureSinglePing(url) {",
    "    const t0 = performance.now();",
    "    await fetch(url + (url.indexOf('?') >= 0 ? '&' : '?') + '_=' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), {",
    "      cache: 'no-store',",
    "      signal: testAbort ? testAbort.signal : undefined",
    "    });",
    "    return Math.max(1, performance.now() - t0);",
    "  }",
    "",
    "  async function measurePingAndJitter(samples) {",
    "    const times = [];",
    "    for (let i = 0; i < samples; i++) {",
    "      times.push(await measureSinglePing('/api/ping'));",
    "    }",
    "    const avg = times.reduce(function (a, b) { return a + b; }, 0) / times.length;",
    "    let jitterSum = 0;",
    "    for (let i = 1; i < times.length; i++) jitterSum += Math.abs(times[i] - times[i - 1]);",
    "    const jitter = times.length > 1 ? (jitterSum / (times.length - 1)) : 0;",
    "    return { avgMs: Math.round(avg), jitterMs: Math.round(jitter) };",
    "  }",
    "",
    "  async function runDownloadBurst(streams, megabytesPerStream) {",
    "    const start = performance.now();",
    "    let totalBytes = 0;",
    "    const jobs = [];",
    "    for (let s = 0; s < streams; s++) {",
    "      const url = '/api/down?mb=' + megabytesPerStream + '&s=' + s + '&_=' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);",
    "      jobs.push(",
    "        fetch(url, { cache: 'no-store', signal: testAbort ? testAbort.signal : undefined }).then(async function (res) {",
    "          if (!res.body) {",
    "            const buf = await res.arrayBuffer();",
    "            totalBytes += buf.byteLength;",
    "            return;",
    "          }",
    "          const reader = res.body.getReader();",
    "          while (true) {",
    "            const chunk = await reader.read();",
    "            if (chunk.done) break;",
    "            totalBytes += chunk.value.byteLength;",
    "            const elapsedSec = Math.max(0.05, (performance.now() - start) / 1000);",
    "            const liveMbps = ((totalBytes * 8) / 1e6) / elapsedSec;",
    "            document.getElementById('heroSpeedVal').textContent = liveMbps.toFixed(liveMbps >= 100 ? 0 : 1);",
    "          }",
    "        })",
    "      );",
    "    }",
    "    await Promise.all(jobs);",
    "    const sec = Math.max(0.05, (performance.now() - start) / 1000);",
    "    return ((totalBytes * 8) / 1e6) / sec;",
    "  }",
    "",
    "  async function runUploadBurst(megabytes) {",
    "    const payload = new Uint8Array(megabytes * 1024 * 1024);",
    "    for (let i = 0; i < payload.length; i += 4096) payload[i] = (i * 31) & 255;",
    "    const t0 = performance.now();",
    "    await fetch('/api/up?_=' + Date.now(), {",
    "      method: 'POST',",
    "      body: payload,",
    "      cache: 'no-store',",
    "      signal: testAbort ? testAbort.signal : undefined",
    "    });",
    "    const sec = Math.max(0.05, (performance.now() - t0) / 1000);",
    "    return ((payload.byteLength * 8) / 1e6) / sec;",
    "  }",
    "",
    "  function recordSpeedRun(m) {",
    "    localState.history.unshift({",
    "      id: Date.now().toString(36),",
    "      at: new Date().toLocaleString(),",
    "      downloadMbps: Number(m.downloadMbps.toFixed(1)),",
    "      uploadMbps: Number(m.uploadMbps.toFixed(1)),",
    "      pingMs: m.pingMs,",
    "      jitterMs: m.jitterMs,",
    "      loadedPingMs: m.loadedPingMs",
    "    });",
    "    localState.history = localState.history.slice(0, 30);",
    "    saveLocalState();",
    "    renderLocalHistory();",
    "  }",
    "",
    "  async function startSpeedTest() {",
    "    if (runningTest) return;",
    "    runningTest = true;",
    "    testAbort = new AbortController();",
    "    const runBtn = document.getElementById('runTestBtn');",
    "    const stopBtn = document.getElementById('stopTestBtn');",
    "    const phaseEl = document.getElementById('speedPhaseText');",
    "    runBtn.disabled = true;",
    "    stopBtn.style.display = 'inline-flex';",
    "    document.getElementById('heroSpeedVal').classList.add('pulsing');",
    "",
    "    try {",
    "      phaseEl.textContent = 'Measuring latency & jitter...';",
    "      const pingRes = await measurePingAndJitter(6);",
    "      document.getElementById('pingStat').textContent = pingRes.avgMs + ' ms';",
    "      document.getElementById('jitterStat').textContent = pingRes.jitterMs + ' ms';",
    "",
    "      phaseEl.textContent = 'Calibrating download throughput...';",
    "      const calibMbps = await runDownloadBurst(2, 2);",
    "      const streams = calibMbps > 120 ? 4 : 2;",
    "      const mbEach = calibMbps > 200 ? 12 : calibMbps > 50 ? 6 : 3;",
    "",
    "      phaseEl.textContent = 'Testing download speed...';",
    "      let loadedPingMs = null;",
    "      const dlPromise = runDownloadBurst(streams, mbEach);",
    "      setTimeout(async function () {",
    "        if (!runningTest) return;",
    "        try { loadedPingMs = Math.round(await measureSinglePing('/api/ping')); } catch (e) {}",
    "      }, 250);",
    "      const dlMbps = await dlPromise;",
    "      document.getElementById('heroSpeedVal').textContent = dlMbps.toFixed(dlMbps >= 100 ? 0 : 1);",
    "      document.getElementById('dlStat').textContent = dlMbps.toFixed(1) + ' Mbps';",
    "      document.getElementById('loadedPingStat').textContent = loadedPingMs ? (loadedPingMs + ' ms') : (pingRes.avgMs + ' ms');",
    "",
    "      phaseEl.textContent = 'Testing upload speed...';",
    "      const ulMb = dlMbps > 120 ? 6 : 3;",
    "      const ulMbps = await runUploadBurst(ulMb);",
    "      document.getElementById('ulStat').textContent = ulMbps.toFixed(1) + ' Mbps';",
    "",
    "      latestMetrics = {",
    "        downloadMbps: dlMbps,",
    "        uploadMbps: ulMbps,",
    "        pingMs: pingRes.avgMs,",
    "        jitterMs: pingRes.jitterMs,",
    "        loadedPingMs: loadedPingMs || pingRes.avgMs",
    "      };",
    "      recordSpeedRun(latestMetrics);",
    "      phaseEl.textContent = 'Test complete — saved locally in your browser.';",
    "    } catch (err) {",
    "      if (err && err.name === 'AbortError') {",
    "        phaseEl.textContent = 'Test stopped.';",
    "      } else {",
    "        phaseEl.textContent = 'Could not complete full burst — check connection.';",
    "      }",
    "    } finally {",
    "      runningTest = false;",
    "      testAbort = null;",
    "      runBtn.disabled = false;",
    "      stopBtn.style.display = 'none';",
    "      document.getElementById('heroSpeedVal').classList.remove('pulsing');",
    "    }",
    "  }",
    "",
    "  function stopSpeedTest() {",
    "    if (testAbort) testAbort.abort();",
    "  }",
    "",
    "  /* ---- LOCAL BROWSER DIAGNOSTICS & STORAGE ---- */",
    "  function renderLocalClientInfo() {",
    "    const box = document.getElementById('clientInfoBox');",
    "    box.innerHTML = '';",
    "    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection || {};",
    "    const items = [",
    "      ['Origin Host', window.location.host],",
    "      ['Protocol', window.location.protocol.replace(':', '').toUpperCase()],",
    "      ['Online Status', navigator.onLine ? 'Online' : 'Offline'],",
    "      ['Effective Type', conn.effectiveType ? String(conn.effectiveType).toUpperCase() : 'Standard'],",
    "      ['Downlink Hint', conn.downlink ? (conn.downlink + ' Mbps') : 'Measured via test'],",
    "      ['RTT Hint', conn.rtt ? (conn.rtt + ' ms') : 'Measured via ping'],",
    "      ['Viewport / DPR', window.innerWidth + 'x' + window.innerHeight + ' @' + (window.devicePixelRatio || 1) + 'x'],",
    "      ['Platform', navigator.platform || 'Browser']",
    "    ];",
    "    items.forEach(function (pair) {",
    "      const r = el('div', 'kv-row');",
    "      r.appendChild(el('span', 'muted', pair[0]));",
    "      r.appendChild(el('strong', null, pair[1]));",
    "      box.appendChild(r);",
    "    });",
    "    document.getElementById('notesArea').value = localState.notes || '';",
    "  }",
    "",
    "  function renderLocalHistory() {",
    "    const box = document.getElementById('historyList');",
    "    box.innerHTML = '';",
    "    if (!localState.history.length) {",
    "      box.appendChild(el('div', 'muted', 'No runs saved in this browser yet.'));",
    "      return;",
    "    }",
    "    localState.history.forEach(function (h) {",
    "      const r = el('div', 'kv-row');",
    "      const left = el('div');",
    "      left.appendChild(el('strong', 'mint', h.downloadMbps + ' Mbps ↓'));",
    "      left.appendChild(el('span', 'muted', '  •  ' + h.uploadMbps + ' Mbps ↑  •  ' + h.pingMs + ' ms'));",
    "      left.appendChild(el('div', 'tiny', h.at));",
    "      r.appendChild(left);",
    "      box.appendChild(r);",
    "    });",
    "  }",
    "",
    "  /* ---- AUTO-SCAN SEDHAI.COM ECOSYSTEM ---- */",
    "  let scanTimer = null;",
    "  let scanningNow = false;",
    "  const scanResults = new Map();",
    "",
    "  function getAllScanTargets() {",
    "    const set = new Set((CFG.ecosystemHosts || []).concat(localState.customHosts || []));",
    "    return Array.from(set).filter(Boolean);",
    "  }",
    "",
    "  async function probeHost(host) {",
    "    const clean = String(host || '').trim().toLowerCase().replace(/^https?:\\/\\//, '').split('/')[0];",
    "    if (!clean) return;",
    "    const t0 = performance.now();",
    "    let status = 'Reachable';",
    "    let ok = true;",
    "    const scheme = clean.endsWith('.local') ? 'http://' : 'https://';",
    "    try {",
    "      const ctrl = new AbortController();",
    "      const tid = setTimeout(function () { ctrl.abort(); }, 3500);",
    "      await fetch(scheme + clean + '/health?_=' + Date.now(), {",
    "        mode: 'no-cors',",
    "        cache: 'no-store',",
    "        signal: ctrl.signal",
    "      });",
    "      clearTimeout(tid);",
    "      status = 'Reachable';",
    "    } catch (e) {",
    "      ok = false;",
    "      status = (e && e.name === 'AbortError') ? 'Timeout' : 'Unreachable';",
    "    }",
    "    const ms = Math.round(performance.now() - t0);",
    "    scanResults.set(clean, { host: clean, url: scheme + clean, ok: ok, status: status, ms: ms, checkedAt: new Date().toLocaleTimeString() });",
    "    renderScanResults();",
    "  }",
    "",
    "  function renderScanResults() {",
    "    const box = document.getElementById('scanResultsBox');",
    "    box.innerHTML = '';",
    "    const targets = getAllScanTargets();",
    "    targets.forEach(function (h) {",
    "      const clean = String(h).trim().toLowerCase();",
    "      const item = scanResults.get(clean) || { host: clean, url: 'https://' + clean, ok: null, status: 'Pending...', ms: null };",
    "      const row = el('div', 'kv-row');",
    "      const left = el('div');",
    "      const link = el('a', 'host-link', clean);",
    "      link.href = item.url;",
    "      link.target = '_blank';",
    "      link.rel = 'noopener';",
    "      left.appendChild(link);",
    "      left.appendChild(el('div', 'tiny', item.checkedAt ? ('Scanned ' + item.checkedAt) : 'Queued'));",
    "      const right = el('div', 'scan-right');",
    "      if (item.ms !== null) right.appendChild(el('span', 'muted', item.ms + ' ms'));",
    "      const badgeCls = item.ok === true ? 'badge ok' : item.ok === false ? 'badge err' : 'badge';",
    "      right.appendChild(el('span', badgeCls, item.status));",
    "      row.appendChild(left);",
    "      row.appendChild(right);",
    "      box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  async function runEcosystemScan() {",
    "    if (scanningNow) return;",
    "    scanningNow = true;",
    "    const btn = document.getElementById('scanNowBtn');",
    "    if (btn) btn.disabled = true;",
    "    try {",
    "      const targets = getAllScanTargets();",
    "      for (let i = 0; i < targets.length; i++) {",
    "        await probeHost(targets[i]);",
    "      }",
    "    } finally {",
    "      scanningNow = false;",
    "      if (btn) btn.disabled = false;",
    "    }",
    "  }",
    "",
    "  function restartAutoScanLoop() {",
    "    clearInterval(scanTimer);",
    "    scanTimer = null;",
    "    const toggle = document.getElementById('autoScanToggle');",
    "    if (toggle) toggle.checked = Boolean(localState.autoScan);",
    "    if (localState.autoScan) {",
    "      runEcosystemScan();",
    "      scanTimer = setInterval(runEcosystemScan, 30000);",
    "    }",
    "  }",
    "",
    "  /* ---- BIND CONTROLS ---- */",
    "  document.getElementById('runTestBtn').addEventListener('click', startSpeedTest);",
    "  document.getElementById('stopTestBtn').addEventListener('click', stopSpeedTest);",
    "  document.getElementById('clearHistoryBtn').addEventListener('click', function () {",
    "    localState.history = [];",
    "    saveLocalState();",
    "    renderLocalHistory();",
    "    toast('Local browser history cleared');",
    "  });",
    "  document.getElementById('notesArea').addEventListener('input', function (e) {",
    "    localState.notes = e.target.value;",
    "    saveLocalState();",
    "  });",
    "  document.getElementById('scanNowBtn').addEventListener('click', runEcosystemScan);",
    "  document.getElementById('autoScanToggle').addEventListener('change', function (e) {",
    "    localState.autoScan = e.target.checked;",
    "    saveLocalState();",
    "    restartAutoScanLoop();",
    "  });",
    "  document.getElementById('addHostBtn').addEventListener('click', function () {",
    "    const inp = document.getElementById('customHostInput');",
    "    const val = (inp.value || '').trim().toLowerCase().replace(/^https?:\\/\\//, '').split('/')[0];",
    "    if (!val) return;",
    "    if (localState.customHosts.indexOf(val) < 0) {",
    "      localState.customHosts.push(val);",
    "      saveLocalState();",
    "    }",
    "    inp.value = '';",
    "    renderScanResults();",
    "    probeHost(val);",
    "  });",
    "",
    "  renderLocalClientInfo();",
    "  renderLocalHistory();",
    "  renderScanResults();",
    "  restartAutoScanLoop();",
    "  if (localState.autoRun) {",
    "    setTimeout(startSpeedTest, 350);",
    "  }",
    "})();"
  ].join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Sedhai Pulse — Speed &amp; Network Tools (${APP_VERSION})</title>
  <link rel="icon" type="image/svg+xml" href="/assets/icon.svg" />
  <link rel="alternate icon" type="image/png" href="/assets/logo.png" />
  <style>
    :root {
      --bg: #070c16;
      --card: #0f172a;
      --border: rgba(148, 163, 184, 0.18);
      --text: #f8fafc;
      --muted: #94a3b8;
      --sky: #38bdf8;
      --mint: #34d399;
      --gold: #fbbf24;
      --rose: #fb7185;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh;
      font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
      color: var(--text);
      background:
        radial-gradient(circle at 50% 6%, rgba(56, 189, 248, 0.14), transparent 45%),
        radial-gradient(circle at 80% 25%, rgba(52, 211, 153, 0.09), transparent 40%),
        var(--bg);
    }
    header {
      display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;
      padding: 14px 22px; border-bottom: 1px solid var(--border); background: rgba(7, 12, 22, 0.85);
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 800; font-size: 18px; }
    .brand img { width: 32px; height: 32px; border-radius: 8px; }
    .pill { font-size: 11px; font-weight: 700; padding: 3px 9px; border-radius: 999px; background: rgba(56,189,248,0.14); color: var(--sky); border: 1px solid rgba(56,189,248,0.3); }

    .wrap { max-width: 1120px; margin: 0 auto; padding: 24px 18px 56px; }
    .hero-speed {
      text-align: center; padding: 36px 20px 28px; border-radius: 24px;
      background: var(--card); border: 1px solid var(--border); box-shadow: 0 20px 50px rgba(0,0,0,0.4);
    }
    .hero-label { font-size: 13px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); font-weight: 700; }
    .hero-readout {
      margin: 8px 0 2px; font-size: clamp(64px, 14vw, 124px); font-weight: 900; line-height: 1;
      color: var(--text); font-variant-numeric: tabular-nums;
    }
    .hero-readout.pulsing { color: var(--sky); }
    .hero-unit { font-size: 20px; font-weight: 800; color: var(--mint); }
    .phase-text { margin-top: 10px; font-size: 13px; color: var(--muted); min-height: 20px; }

    .hero-actions { margin-top: 18px; display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; }
    button, input, textarea {
      font: inherit; border-radius: 10px; border: 1px solid var(--border);
      background: #090f1d; color: var(--text); padding: 9px 13px;
    }
    button { cursor: pointer; font-weight: 700; font-size: 13px; background: var(--sky); color: #05131f; border: none; }
    button:hover:not(:disabled) { filter: brightness(1.08); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    button.secondary { background: #1e293b; color: var(--text); border: 1px solid var(--border); }
    button.danger { background: #e11d48; color: #fff; }

    .mini-stats {
      margin-top: 24px; display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px;
    }
    .stat-box { background: rgba(7, 12, 22, 0.72); border: 1px solid var(--border); border-radius: 14px; padding: 12px; }
    .stat-k { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; }
    .stat-v { margin-top: 4px; font-size: 20px; font-weight: 800; color: var(--gold); font-variant-numeric: tabular-nums; }

    .grid-2 { margin-top: 20px; display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 18px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 20px; padding: 18px; }
    .card h3 { margin: 0 0 10px; font-size: 16px; }
    .kv-row { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 8px 0; border-bottom: 1px solid rgba(148,163,184,0.1); font-size: 13px; }
    .kv-row:last-child { border-bottom: none; }
    .muted { color: var(--muted); }
    .mint { color: var(--mint); }
    .tiny { font-size: 11px; color: var(--muted); margin-top: 2px; }
    .host-link { color: var(--sky); text-decoration: none; font-weight: 700; }
    .host-link:hover { text-decoration: underline; }
    .scan-right { display: flex; align-items: center; gap: 8px; }
    .badge { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: rgba(148,163,184,0.15); color: var(--muted); }
    .badge.ok { background: rgba(52,211,153,0.16); color: var(--mint); }
    .badge.err { background: rgba(251,113,133,0.16); color: var(--rose); }

    .toast {
      position: fixed; right: 16px; bottom: 16px; z-index: 40;
      padding: 10px 14px; border-radius: 10px; background: #0f172a; border: 1px solid var(--sky);
      font-size: 12.5px; font-weight: 700; opacity: 0; transition: opacity 0.2s ease; pointer-events: none;
    }
    .toast.show { opacity: 1; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <img src="/assets/icon.svg" alt="Sedhai Pulse Logo" />
      <span>Sedhai Pulse</span>
      <span class="pill">sedhai.com</span>
      <span class="pill">${APP_VERSION}</span>
    </div>
    <div class="muted" style="font-size:12px">Results &amp; notes stay in your browser (localStorage)</div>
  </header>

  <div class="wrap">
    <section class="hero-speed">
      <div class="hero-label">Your Internet Speed</div>
      <div id="heroSpeedVal" class="hero-readout">0.0</div>
      <div class="hero-unit">Mbps</div>
      <div id="speedPhaseText" class="phase-text">Ready</div>

      <div class="hero-actions">
        <button id="runTestBtn" type="button">Run Speed Test</button>
        <button id="stopTestBtn" type="button" class="danger" style="display:none">Stop</button>
      </div>

      <div class="mini-stats">
        <div class="stat-box"><div class="stat-k">Download</div><div id="dlStat" class="stat-v">—</div></div>
        <div class="stat-box"><div class="stat-k">Upload</div><div id="ulStat" class="stat-v">—</div></div>
        <div class="stat-box"><div class="stat-k">Unloaded Ping</div><div id="pingStat" class="stat-v">—</div></div>
        <div class="stat-box"><div class="stat-k">Jitter</div><div id="jitterStat" class="stat-v">—</div></div>
        <div class="stat-box"><div class="stat-k">Loaded Latency</div><div id="loadedPingStat" class="stat-v">—</div></div>
      </div>
    </section>

    <div class="grid-2">
      <!-- AUTO-SCAN SEDHAI.COM ECOSYSTEM -->
      <section class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <h3 style="margin:0">Auto-Scan: sedhai.com Ecosystem</h3>
          <div style="display:flex;align-items:center;gap:8px">
            <label style="display:flex;align-items:center;gap:5px;font-size:12px;color:var(--muted);cursor:pointer">
              <input id="autoScanToggle" type="checkbox" checked />
              <span>Auto-scan (30s)</span>
            </label>
            <button id="scanNowBtn" type="button" class="secondary">Scan Now</button>
          </div>
        </div>
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <input id="customHostInput" placeholder="Add subdomain (e.g. lab.sedhai.com)" style="flex:1" />
          <button id="addHostBtn" type="button" class="secondary">Add</button>
        </div>
        <div id="scanResultsBox"></div>
      </section>

      <!-- LOCAL BROWSER DIAGNOSTICS & NOTES -->
      <section class="card">
        <h3>Network &amp; Browser Info (Local)</h3>
        <div id="clientInfoBox"></div>
        <div style="margin-top:12px">
          <label for="notesArea" class="tiny" style="display:block;margin-bottom:6px">Saved Local Network Notes</label>
          <textarea id="notesArea" rows="3" placeholder="ISP plan, router notes, or test observations (saved locally in browser)..." style="width:100%;resize:vertical"></textarea>
        </div>
      </section>
    </div>

    <!-- LOCALLY SAVED RUN HISTORY -->
    <section class="card" style="margin-top:18px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
        <h3 style="margin:0">Locally Saved Speed History</h3>
        <button id="clearHistoryBtn" type="button" class="secondary">Clear Local History</button>
      </div>
      <div id="historyList"></div>
    </section>
  </div>

  <div id="toast" class="toast"></div>
  <script>${clientScript}</script>
</body>
</html>`;
}

const CACHED_HTML = buildClientHtml();

/* ============================================================================
 * 4. HTTP SERVER, SPEED ENDPOINTS & ICON ROUTES
 * ========================================================================== */

function serveIcon(res, preferredNames) {
  for (const name of preferredNames) {
    const full = path.join(ASSETS_DIR, name);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        const mime = name.endsWith(".svg") ? "image/svg+xml; charset=utf-8" : "image/png";
        res.writeHead(200, { "Content-Type": mime, "Cache-Control": "public, max-age=300" });
        fs.createReadStream(full).pipe(res);
        return;
      }
    } catch {}
  }
  res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=300" });
  res.end(PULSE_ICON_SVG);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify({ ok: true, service: "sedhai-netpulse", version: APP_VERSION }));
  }

  if (req.method === "GET" && (url.pathname === "/assets/icon.svg" || url.pathname === "/favicon.ico")) {
    return serveIcon(res, ["icon.svg", "logo.png"]);
  }
  if (req.method === "GET" && (url.pathname === "/assets/logo.png" || url.pathname === "/assets/icon.png")) {
    return serveIcon(res, [path.basename(url.pathname), "logo.png", "icon.svg"]);
  }

  if (req.method === "GET" && url.pathname === "/api/ping") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify({ ok: true, ts: Date.now() }));
  }

  if (req.method === "GET" && url.pathname === "/api/down") {
    const mb = Math.max(1, Math.min(25, Number(url.searchParams.get("mb") || 2)));
    const totalBytes = mb * 1024 * 1024;
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(totalBytes),
      "Cache-Control": "no-store"
    });
    let sent = 0;
    function pump() {
      while (sent < totalBytes) {
        const chunk = DOWNLINK_1MB.subarray(0, Math.min(DOWNLINK_1MB.length, totalBytes - sent));
        sent += chunk.length;
        if (!res.write(chunk)) {
          res.once("drain", pump);
          return;
        }
      }
      res.end();
    }
    pump();
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/up") {
    let bytes = 0;
    req.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) req.destroy();
    });
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, bytesReceived: bytes }));
    });
    return;
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(CACHED_HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Pulse (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});