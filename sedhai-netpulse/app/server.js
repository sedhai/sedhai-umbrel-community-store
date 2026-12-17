"use strict";

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v2.0.0";
const PORT = Number(process.env.PORT || 3845);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "assets");
const MAX_BODY_BYTES = 24 * 1024 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

/* ============================================================================
 * 1. SEDHAI NETPULSE CUSTOM SVG ICON
 * ========================================================================== */

const PULSE_ICON_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="Sedhai.com NetPulse Logo">',
  '  <defs>',
  '    <linearGradient id="npBg" x1="0%" y1="0%" x2="100%" y2="100%">',
  '      <stop offset="0%" stop-color="#0f1e38" />',
  '      <stop offset="55%" stop-color="#091224" />',
  '      <stop offset="100%" stop-color="#050811" />',
  '    </linearGradient>',
  '    <linearGradient id="npArc" x1="0%" y1="100%" x2="100%" y2="0%">',
  '      <stop offset="0%" stop-color="#38bdf8" />',
  '      <stop offset="52%" stop-color="#34d399" />',
  '      <stop offset="100%" stop-color="#fbbf24" />',
  '    </linearGradient>',
  '    <linearGradient id="npPulse" x1="0%" y1="0%" x2="100%" y2="0%">',
  '      <stop offset="0%" stop-color="#38bdf8" />',
  '      <stop offset="50%" stop-color="#ffffff" />',
  '      <stop offset="100%" stop-color="#34d399" />',
  '    </linearGradient>',
  '  </defs>',
  '  <rect x="16" y="16" width="480" height="480" rx="112" fill="url(#npBg)" stroke="#38bdf8" stroke-opacity="0.4" stroke-width="8" />',
  '  <path d="M 102 326 A 156 156 0 1 1 410 326" fill="none" stroke="rgba(148, 163, 184, 0.16)" stroke-width="24" stroke-linecap="round" />',
  '  <path d="M 102 326 A 156 156 0 0 1 372 146" fill="none" stroke="url(#npArc)" stroke-width="24" stroke-linecap="round" />',
  '  <circle cx="256" cy="244" r="96" fill="none" stroke="#38bdf8" stroke-opacity="0.16" stroke-width="2.5" stroke-dasharray="8 8" />',
  '  <polyline points="118,256 176,256 204,202 238,314 274,174 308,284 334,256 394,256" fill="none" stroke="url(#npPulse)" stroke-width="15" stroke-linecap="round" stroke-linejoin="round" />',
  '  <circle cx="118" cy="256" r="9" fill="#38bdf8" />',
  '  <circle cx="394" cy="256" r="9" fill="#34d399" />',
  '  <circle cx="256" cy="364" r="13" fill="#fbbf24" />',
  '  <text x="256" y="414" text-anchor="middle" fill="#ffffff" font-family="system-ui, -apple-system, sans-serif" font-size="38" font-weight="900" letter-spacing="3">NETPULSE</text>',
  '  <text x="256" y="448" text-anchor="middle" fill="#38bdf8" font-family="system-ui, -apple-system, sans-serif" font-size="21" font-weight="700" letter-spacing="2.5">SEDHAI.COM</text>',
  '</svg>'
].join("\n");

const bundledSvgPath = path.join(ASSETS_DIR, "icon.svg");
try {
  if (!fs.existsSync(bundledSvgPath)) {
    fs.writeFileSync(bundledSvgPath, PULSE_ICON_SVG, "utf8");
  }
} catch {}

/* ============================================================================
 * 2. PAYLOADS, TARGETS & TEST SERVER TELEMETRY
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

const PING_TARGETS = [
  { label: "Pulse Origin", url: "/api/ping", isLocal: true },
  { label: "sedhai.com", url: "https://sedhai.com/health", isLocal: false },
  { label: "uno.sedhai.com", url: "https://uno.sedhai.com/health", isLocal: false },
  { label: "Cloudflare 1.1.1.1", url: "https://1.1.1.1/cdn-cgi/trace", isLocal: false }
];

function collectServerInfo(req) {
  const ifaces = os.networkInterfaces();
  const addresses = [];
  Object.keys(ifaces).forEach((name) => {
    (ifaces[name] || []).forEach((iface) => {
      if (iface && !iface.internal) {
        addresses.push(`${name}: ${iface.address} (${iface.family})`);
      }
    });
  });

  const cpus = os.cpus() || [];
  const totalMem = os.totalmem();
  const freeMem = os.freemem();

  const forwardedIp =
    String(req.headers["cf-connecting-ip"] || "") ||
    String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket.remoteAddress ||
    "unknown";

  return {
    appVersion: APP_VERSION,
    hostname: os.hostname(),
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    nodeVersion: process.version,
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    osUptimeSec: Math.round(os.uptime()),
    cpuModel: cpus[0] ? cpus[0].model : "Unavailable",
    cpuCores: cpus.length || os.availableParallelism?.() || 1,
    loadAvg: os.loadavg().map((n) => Number(n.toFixed(2))),
    totalMemMb: Math.round(totalMem / (1024 * 1024)),
    freeMemMb: Math.round(freeMem / (1024 * 1024)),
    usedMemPct: totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0,
    interfaces: addresses.slice(0, 8),
    seenClientIp: forwardedIp,
    requestHost: String(req.headers.host || ""),
    forwardedProto: String(req.headers["x-forwarded-proto"] || "direct"),
    cfCountry: String(req.headers["cf-ipcountry"] || ""),
    cfRay: String(req.headers["cf-ray"] || "")
  };
}

/* ============================================================================
 * 3. CLIENT HTML BUILDER (NO AUTO-RECHECK, FULL DIAGNOSTICS & TOOLS)
 * ========================================================================== */

function buildClientHtml() {
  const configJson = JSON.stringify({
    version: APP_VERSION,
    ecosystemHosts: ECOSYSTEM_HOSTS,
    pingTargets: PING_TARGETS
  });

  const scriptLines = [
    "(function () {",
    "  'use strict';",
    "  const CFG = " + configJson + ";",
    "  const STORAGE_KEY = 'sedhai_pulse_v2';",
    "  const DEFAULT_STATE = {",
    "    history: [],",
    "    customHosts: [],",
    "    customPingUrls: [],",
    "    ispProvider: 'cloudflare_trace',",
    "    notes: ''",
    "  };",
    "",
    "  function el(tag, cls, text) {",
    "    const n = document.createElement(tag);",
    "    if (cls) n.className = cls;",
    "    if (text !== undefined && text !== null) n.textContent = String(text);",
    "    return n;",
    "  }",
    "",
    "  function loadState() {",
    "    try {",
    "      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');",
    "      return Object.assign({}, DEFAULT_STATE, raw, {",
    "        history: Array.isArray(raw.history) ? raw.history.slice(0, 50) : [],",
    "        customHosts: Array.isArray(raw.customHosts) ? raw.customHosts.slice(0, 25) : [],",
    "        customPingUrls: Array.isArray(raw.customPingUrls) ? raw.customPingUrls.slice(0, 15) : []",
    "      });",
    "    } catch (e) { return Object.assign({}, DEFAULT_STATE); }",
    "  }",
    "",
    "  let state = loadState();",
    "  function saveState() {",
    "    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}",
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
    "  function formatDuration(sec) {",
    "    const s = Number(sec || 0);",
    "    const h = Math.floor(s / 3600);",
    "    const m = Math.floor((s % 3600) / 60);",
    "    const r = Math.floor(s % 60);",
    "    return h + 'h ' + m + 'm ' + r + 's';",
    "  }",
    "",
    "  /* ---- SPEED TEST ENGINE (MANUAL TRIGGER ONLY — NO RECHECK) ---- */",
    "  let testAbort = null;",
    "  let runningTest = false;",
    "",
    "  async function singlePing(url) {",
    "    const sep = url.indexOf('?') >= 0 ? '&' : '?';",
    "    const t0 = performance.now();",
    "    await fetch(url + sep + '_=' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), {",
    "      cache: 'no-store',",
    "      signal: testAbort ? testAbort.signal : undefined",
    "    });",
    "    return Math.max(1, performance.now() - t0);",
    "  }",
    "",
    "  async function measureLatencySuite(samples) {",
    "    const arr = [];",
    "    for (let i = 0; i < samples; i++) {",
    "      arr.push(await singlePing('/api/ping'));",
    "    }",
    "    const min = Math.min.apply(null, arr);",
    "    const max = Math.max.apply(null, arr);",
    "    const avg = arr.reduce(function (a, b) { return a + b; }, 0) / arr.length;",
    "    let jSum = 0;",
    "    for (let i = 1; i < arr.length; i++) jSum += Math.abs(arr[i] - arr[i - 1]);",
    "    const jitter = arr.length > 1 ? jSum / (arr.length - 1) : 0;",
    "    return {",
    "      minMs: Math.round(min),",
    "      avgMs: Math.round(avg),",
    "      maxMs: Math.round(max),",
    "      jitterMs: Math.round(jitter)",
    "    };",
    "  }",
    "",
    "  async function runDownloadPhase(streams, mbPerStream) {",
    "    const t0 = performance.now();",
    "    let bytes = 0;",
    "    const tasks = [];",
    "    for (let i = 0; i < streams; i++) {",
    "      const u = '/api/down?mb=' + mbPerStream + '&s=' + i + '&_=' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);",
    "      tasks.push(",
    "        fetch(u, { cache: 'no-store', signal: testAbort ? testAbort.signal : undefined }).then(async function (res) {",
    "          if (!res.body) {",
    "            const ab = await res.arrayBuffer();",
    "            bytes += ab.byteLength;",
    "            return;",
    "          }",
    "          const reader = res.body.getReader();",
    "          while (true) {",
    "            const ch = await reader.read();",
    "            if (ch.done) break;",
    "            bytes += ch.value.byteLength;",
    "            const sec = Math.max(0.05, (performance.now() - t0) / 1000);",
    "            const curMbps = ((bytes * 8) / 1e6) / sec;",
    "            document.getElementById('heroSpeedVal').textContent = curMbps.toFixed(curMbps >= 100 ? 0 : 1);",
    "          }",
    "        })",
    "      );",
    "    }",
    "    await Promise.all(tasks);",
    "    const sec = Math.max(0.05, (performance.now() - t0) / 1000);",
    "    return ((bytes * 8) / 1e6) / sec;",
    "  }",
    "",
    "  async function runUploadPhase(mb) {",
    "    const buf = new Uint8Array(mb * 1024 * 1024);",
    "    for (let i = 0; i < buf.length; i += 4096) buf[i] = (i * 37) & 255;",
    "    const t0 = performance.now();",
    "    const res = await fetch('/api/up?_=' + Date.now(), {",
    "      method: 'POST',",
    "      body: buf,",
    "      cache: 'no-store',",
    "      signal: testAbort ? testAbort.signal : undefined",
    "    });",
    "    const sec = Math.max(0.05, (performance.now() - t0) / 1000);",
    "    const data = await res.json().catch(function () { return {}; });",
    "    const reportedBytes = Number(data.bytesReceived || buf.byteLength);",
    "    return ((reportedBytes * 8) / 1e6) / sec;",
    "  }",
    "",
    "  async function runFullSpeedTest() {",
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
    "      phaseEl.textContent = 'Measuring ping & jitter...';",
    "      const pingData = await measureLatencySuite(6);",
    "      document.getElementById('pingStat').textContent = pingData.avgMs + ' ms';",
    "      document.getElementById('jitterStat').textContent = pingData.jitterMs + ' ms';",
    "      document.getElementById('minMaxPingStat').textContent = pingData.minMs + ' / ' + pingData.maxMs + ' ms';",
    "",
    "      phaseEl.textContent = 'Calibrating download streams...';",
    "      const probeMbps = await runDownloadPhase(2, 2);",
    "      const streams = probeMbps > 150 ? 4 : 2;",
    "      const mbEach = probeMbps > 250 ? 12 : probeMbps > 60 ? 6 : 3;",
    "",
    "      phaseEl.textContent = 'Measuring download speed...';",
    "      let loadedPing = null;",
    "      const dlTask = runDownloadPhase(streams, mbEach);",
    "      setTimeout(async function () {",
    "        if (!runningTest) return;",
    "        try { loadedPing = Math.round(await singlePing('/api/ping')); } catch (e) {}",
    "      }, 250);",
    "      const dlMbps = await dlTask;",
    "      document.getElementById('heroSpeedVal').textContent = dlMbps.toFixed(dlMbps >= 100 ? 0 : 1);",
    "      document.getElementById('dlStat').textContent = dlMbps.toFixed(1) + ' Mbps';",
    "      document.getElementById('loadedPingStat').textContent = loadedPing ? (loadedPing + ' ms') : (pingData.avgMs + ' ms');",
    "",
    "      phaseEl.textContent = 'Measuring upload speed...';",
    "      const ulMb = dlMbps > 150 ? 8 : dlMbps > 40 ? 4 : 2;",
    "      const ulMbps = await runUploadPhase(ulMb);",
    "      document.getElementById('ulStat').textContent = ulMbps.toFixed(1) + ' Mbps';",
    "",
    "      const entry = {",
    "        id: Date.now().toString(36),",
    "        at: new Date().toLocaleString(),",
    "        downloadMbps: Number(dlMbps.toFixed(1)),",
    "        uploadMbps: Number(ulMbps.toFixed(1)),",
    "        pingMs: pingData.avgMs,",
    "        jitterMs: pingData.jitterMs,",
    "        loadedPingMs: loadedPing || pingData.avgMs",
    "      };",
    "      state.history.unshift(entry);",
    "      state.history = state.history.slice(0, 50);",
    "      saveState();",
    "      renderHistory();",
    "      phaseEl.textContent = 'Completed (single run — no auto re-check).';",
    "    } catch (err) {",
    "      if (err && err.name === 'AbortError') {",
    "        phaseEl.textContent = 'Stopped by user.';",
    "      } else {",
    "        phaseEl.textContent = 'Error during test — check network or server.';",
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
    "  /* ---- TEST SERVER INFO ---- */",
    "  function renderKvRows(containerId, pairs) {",
    "    const box = document.getElementById(containerId);",
    "    box.innerHTML = '';",
    "    pairs.forEach(function (p) {",
    "      const row = el('div', 'kv-row');",
    "      row.appendChild(el('span', 'muted', p[0]));",
    "      row.appendChild(el('strong', 'mono-val', p[1]));",
    "      box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  async function loadServerInfo() {",
    "    try {",
    "      const r = await fetch('/api/server-info?_=' + Date.now(), { cache: 'no-store' });",
    "      const d = await r.json();",
    "      if (!d || !d.ok) return;",
    "      const s = d.server;",
    "      renderKvRows('serverInfoBox', [",
    "        ['Hostname', s.hostname],",
    "        ['OS / Release', s.platform + ' (' + s.release + ')'],",
    "        ['Architecture', s.arch],",
    "        ['Node.js Runtime', s.nodeVersion],",
    "        ['CPU Cores', String(s.cpuCores) + ' cores (' + s.cpuModel + ')'],",
    "        ['Load Avg (1/5/15m)', s.loadAvg.join(' / ')],",
    "        ['Memory Used', s.usedMemPct + '% (' + s.freeMemMb + ' / ' + s.totalMemMb + ' MB free)'],",
    "        ['App Uptime', formatDuration(s.uptimeSec)],",
    "        ['Host Uptime', formatDuration(s.osUptimeSec)],",
    "        ['Server Saw IP', s.seenClientIp],",
    "        ['Request Host / Proto', s.requestHost + ' (' + s.forwardedProto + ')'],",
    "        ['Interfaces', s.interfaces.length ? s.interfaces.join(', ') : 'None']",
    "      ]);",
    "    } catch (e) {",
    "      renderKvRows('serverInfoBox', [['Status', 'Unable to fetch /api/server-info']]);",
    "    }",
    "  }",
    "",
    "  /* ---- DEVICE & BROWSER INFO ---- */",
    "  async function loadDeviceInfo() {",
    "    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection || {};",
    "    const uaData = navigator.userAgentData || null;",
    "    let brandsText = 'N/A';",
    "    if (uaData && Array.isArray(uaData.brands)) {",
    "      brandsText = uaData.brands.map(function (b) { return b.brand + ' v' + b.version; }).join(', ');",
    "    }",
    "    let quotaText = 'N/A';",
    "    if (navigator.storage && navigator.storage.estimate) {",
    "      try {",
    "        const est = await navigator.storage.estimate();",
    "        const qMb = Math.round((est.quota || 0) / (1024 * 1024));",
    "        const uMb = Math.round((est.usage || 0) / (1024 * 1024));",
    "        quotaText = uMb + ' MB used / ' + qMb + ' MB quota';",
    "      } catch (e) {}",
    "    }",
    "    renderKvRows('deviceInfoBox', [",
    "      ['Platform', navigator.platform || 'Unknown'],",
    "      ['Browser Brands', brandsText],",
    "      ['User Agent', navigator.userAgent || 'Unknown'],",
    "      ['Language(s)', (navigator.languages && navigator.languages.join(', ')) || navigator.language || 'Unknown'],",
    "      ['CPU Threads', navigator.hardwareConcurrency ? String(navigator.hardwareConcurrency) : 'Unknown'],",
    "      ['Device Memory Hint', navigator.deviceMemory ? (navigator.deviceMemory + ' GB') : 'Unknown'],",
    "      ['Touch Points', String(navigator.maxTouchPoints || 0)],",
    "      ['Screen / Viewport', screen.width + 'x' + screen.height + ' / ' + window.innerWidth + 'x' + window.innerHeight + ' @' + (window.devicePixelRatio || 1) + 'x'],",
    "      ['Network API Type', conn.effectiveType ? String(conn.effectiveType).toUpperCase() : 'Unavailable'],",
    "      ['Network Downlink Hint', conn.downlink ? (conn.downlink + ' Mbps') : 'Unavailable'],",
    "      ['Network RTT Hint', conn.rtt ? (conn.rtt + ' ms') : 'Unavailable'],",
    "      ['Storage Quota', quotaText]",
    "    ]);",
    "  }",
    "",
    "  /* ---- ISP / EDGE INFO WITH ALTERNATIVE CHECK OPTIONS ---- */",
    "  async function runIspCheck() {",
    "    const mode = document.getElementById('ispSourceSelect').value;",
    "    state.ispProvider = mode;",
    "    saveState();",
    "    renderKvRows('ispInfoBox', [['Lookup', 'Checking via ' + mode + '...']]);",
    "",
    "    if (mode === 'local_headers') {",
    "      try {",
    "        const r = await fetch('/api/server-info?_=' + Date.now(), { cache: 'no-store' });",
    "        const d = await r.json();",
    "        const s = d.server || {};",
    "        renderKvRows('ispInfoBox', [",
    "          ['Source Option', 'Local / Reverse-Proxy Headers (No External Call)'],",
    "          ['Seen IP', s.seenClientIp || 'Unknown'],",
    "          ['Forwarded Proto', s.forwardedProto || 'direct'],",
    "          ['CF-IPCountry Header', s.cfCountry || 'Not set'],",
    "          ['CF-Ray Header', s.cfRay || 'Not set']",
    "        ]);",
    "      } catch (e) {",
    "        renderKvRows('ispInfoBox', [['Error', 'Local header read failed']]);",
    "      }",
    "      return;",
    "    }",
    "",
    "    if (mode === 'cloudflare_meta') {",
    "      try {",
    "        const r = await fetch('https://speed.cloudflare.com/meta', { cache: 'no-store' });",
    "        const m = await r.json();",
    "        renderKvRows('ispInfoBox', [",
    "          ['Source Option', 'Cloudflare Speed Meta'],",
    "          ['Public IP', m.clientIp || 'Unknown'],",
    "          ['ISP / Organization', m.asOrganization || 'Unknown'],",
    "          ['ASN', m.asn ? ('AS' + m.asn) : 'Unknown'],",
    "          ['City / Region / Country', [m.city, m.region, m.country].filter(Boolean).join(', ') || 'Unknown'],",
    "          ['Edge Colo (IATA)', m.colo || 'Unknown'],",
    "          ['Postal / Timezone', [m.postalCode, m.timezone].filter(Boolean).join(' • ') || 'Unknown']",
    "        ]);",
    "      } catch (e) {",
    "        renderKvRows('ispInfoBox', [['Error', 'Could not reach speed.cloudflare.com/meta']]);",
    "      }",
    "      return;",
    "    }",
    "",
    "    /* Default: cloudflare_trace */",
    "    try {",
    "      const r = await fetch('https://1.1.1.1/cdn-cgi/trace', { cache: 'no-store' });",
    "      const txt = await r.text();",
    "      const map = {};",
    "      txt.trim().split('\\n').forEach(function (line) {",
    "        const eq = line.indexOf('=');",
    "        if (eq > 0) map[line.slice(0, eq)] = line.slice(eq + 1);",
    "      });",
    "      renderKvRows('ispInfoBox', [",
    "        ['Source Option', 'Cloudflare 1.1.1.1 Trace'],",
    "        ['Public IP', map.ip || 'Unknown'],",
    "        ['Country / Loc', map.loc || 'Unknown'],",
    "        ['Edge Colo', map.colo || 'Unknown'],",
    "        ['HTTP Protocol', map.http || 'Unknown'],",
    "        ['TLS / SNI', (map.tls || 'Unknown') + ' / ' + (map.sni || 'n/a')]",
    "      ]);",
    "    } catch (e) {",
    "      renderKvRows('ispInfoBox', [['Error', 'Could not reach 1.1.1.1/cdn-cgi/trace']]);",
    "    }",
    "  }",
    "",
    "  /* ---- PING COMPARATOR (MANUAL RUN — NO AUTO RECHECK) ---- */",
    "  function getPingTargetsList() {",
    "    const custom = (state.customPingUrls || []).map(function (u) {",
    "      return { label: u.replace(/^https?:\\/\\//, ''), url: u, isLocal: false };",
    "    });",
    "    return CFG.pingTargets.concat(custom);",
    "  }",
    "",
    "  async function measureTargetSeries(url, count) {",
    "    const rtts = [];",
    "    let lost = 0;",
    "    for (let i = 0; i < count; i++) {",
    "      const sep = url.indexOf('?') >= 0 ? '&' : '?';",
    "      const full = url + sep + '_=' + Date.now() + '_' + i;",
    "      const t0 = performance.now();",
    "      try {",
    "        const ctrl = new AbortController();",
    "        const tid = setTimeout(function () { ctrl.abort(); }, 3000);",
    "        await fetch(full, { cache: 'no-store', mode: 'no-cors', signal: ctrl.signal });",
    "        clearTimeout(tid);",
    "        rtts.push(performance.now() - t0);",
    "      } catch (e) {",
    "        lost += 1;",
    "      }",
    "    }",
    "    if (!rtts.length) return { avg: null, min: null, max: null, lossPct: 100 };",
    "    const avg = Math.round(rtts.reduce(function (a, b) { return a + b; }, 0) / rtts.length);",
    "    return {",
    "      avg: avg,",
    "      min: Math.round(Math.min.apply(null, rtts)),",
    "      max: Math.round(Math.max.apply(null, rtts)),",
    "      lossPct: Math.round((lost / count) * 100)",
    "    };",
    "  }",
    "",
    "  const pingSummaryMap = new Map();",
    "  function renderPingTable() {",
    "    const box = document.getElementById('pingTargetsBox');",
    "    box.innerHTML = '';",
    "    getPingTargetsList().forEach(function (tgt) {",
    "      const res = pingSummaryMap.get(tgt.url);",
    "      const row = el('div', 'kv-row');",
    "      const left = el('div');",
    "      left.appendChild(el('strong', null, tgt.label));",
    "      left.appendChild(el('div', 'tiny', tgt.url));",
    "      const right = el('div', 'scan-right');",
    "      if (!res) {",
    "        right.appendChild(el('span', 'badge', 'Ready'));",
    "      } else if (res.avg === null) {",
    "        right.appendChild(el('span', 'badge err', '100% Loss'));",
    "      } else {",
    "        right.appendChild(el('span', 'muted', 'min ' + res.min + ' / max ' + res.max + ' ms'));",
    "        right.appendChild(el('span', 'badge ok', res.avg + ' ms'));",
    "      }",
    "      row.appendChild(left);",
    "      row.appendChild(right);",
    "      box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  async function runPingSuite() {",
    "    const btn = document.getElementById('runPingSuiteBtn');",
    "    btn.disabled = true;",
    "    try {",
    "      const targets = getPingTargetsList();",
    "      for (let i = 0; i < targets.length; i++) {",
    "        const t = targets[i];",
    "        const statsRes = await measureTargetSeries(t.url, 4);",
    "        pingSummaryMap.set(t.url, statsRes);",
    "        renderPingTable();",
    "      }",
    "    } finally {",
    "      btn.disabled = false;",
    "    }",
    "  }",
    "",
    "  /* ---- SEDHAI.COM ECOSYSTEM SCANNER (MANUAL OR SINGLE TRIGGER) ---- */",
    "  const scanMap = new Map();",
    "  function getScanHosts() {",
    "    return Array.from(new Set((CFG.ecosystemHosts || []).concat(state.customHosts || [])));",
    "  }",
    "  function renderScanList() {",
    "    const box = document.getElementById('scanResultsBox');",
    "    box.innerHTML = '';",
    "    getScanHosts().forEach(function (h) {",
    "      const clean = String(h).trim().toLowerCase();",
    "      const r = scanMap.get(clean) || { host: clean, url: 'https://' + clean, ok: null, status: 'Not scanned', ms: null };",
    "      const row = el('div', 'kv-row');",
    "      const left = el('div');",
    "      const a = el('a', 'host-link', clean);",
    "      a.href = r.url; a.target = '_blank'; a.rel = 'noopener';",
    "      left.appendChild(a);",
    "      left.appendChild(el('div', 'tiny', r.at ? ('Checked ' + r.at) : 'Click Scan Ecosystem'));",
    "      const right = el('div', 'scan-right');",
    "      if (r.ms !== null) right.appendChild(el('span', 'muted', r.ms + ' ms'));",
    "      right.appendChild(el('span', 'badge' + (r.ok === true ? ' ok' : r.ok === false ? ' err' : ''), r.status));",
    "      row.appendChild(left); row.appendChild(right);",
    "      box.appendChild(row);",
    "    });",
    "  }",
    "  async function scanEcosystemOnce() {",
    "    const btn = document.getElementById('scanNowBtn');",
    "    btn.disabled = true;",
    "    try {",
    "      const hosts = getScanHosts();",
    "      for (let i = 0; i < hosts.length; i++) {",
    "        const clean = String(hosts[i]).trim().toLowerCase();",
    "        const scheme = clean.endsWith('.local') ? 'http://' : 'https://';",
    "        const t0 = performance.now();",
    "        let ok = true; let status = 'Reachable';",
    "        try {",
    "          const ctrl = new AbortController();",
    "          const tid = setTimeout(function () { ctrl.abort(); }, 3000);",
    "          await fetch(scheme + clean + '/health?_=' + Date.now(), { mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });",
    "          clearTimeout(tid);",
    "        } catch (e) {",
    "          ok = false;",
    "          status = (e && e.name === 'AbortError') ? 'Timeout' : 'Unreachable';",
    "        }",
    "        scanMap.set(clean, { host: clean, url: scheme + clean, ok: ok, status: status, ms: Math.round(performance.now() - t0), at: new Date().toLocaleTimeString() });",
    "        renderScanList();",
    "      }",
    "    } finally {",
    "      btn.disabled = false;",
    "    }",
    "  }",
    "",
    "  /* ---- LOCAL HISTORY & CSV EXPORT ---- */",
    "  function renderHistory() {",
    "    const box = document.getElementById('historyList');",
    "    box.innerHTML = '';",
    "    if (!state.history.length) {",
    "      box.appendChild(el('div', 'muted', 'No speed tests saved in browser storage yet.'));",
    "      return;",
    "    }",
    "    state.history.forEach(function (h) {",
    "      const row = el('div', 'kv-row');",
    "      const left = el('div');",
    "      left.appendChild(el('strong', 'mint', h.downloadMbps + ' Mbps ↓'));",
    "      left.appendChild(el('span', 'muted', '  •  ' + h.uploadMbps + ' Mbps ↑  •  Ping ' + h.pingMs + ' ms  •  Jitter ' + h.jitterMs + ' ms  •  Loaded ' + (h.loadedPingMs || '-') + ' ms'));",
    "      left.appendChild(el('div', 'tiny', h.at));",
    "      row.appendChild(left);",
    "      box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function exportHistoryCsv() {",
    "    if (!state.history.length) return toast('No history to export');",
    "    const header = 'timestamp,download_mbps,upload_mbps,ping_ms,jitter_ms,loaded_ping_ms';",
    "    const rows = state.history.map(function (h) {",
    "      return ['\"' + String(h.at).replace(/\"/g, '\"\"') + '\"', h.downloadMbps, h.uploadMbps, h.pingMs, h.jitterMs, h.loadedPingMs || ''].join(',');",
    "    });",
    "    const blob = new Blob([[header].concat(rows).join('\\n')], { type: 'text/csv;charset=utf-8;' });",
    "    const a = document.createElement('a');",
    "    a.href = URL.createObjectURL(blob);",
    "    a.download = 'sedhai-netpulse-history.csv';",
    "    a.click();",
    "    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);",
    "    toast('Exported CSV');",
    "  }",
    "",
    "  /* ---- EVENT BINDINGS ---- */",
    "  document.getElementById('runTestBtn').addEventListener('click', runFullSpeedTest);",
    "  document.getElementById('stopTestBtn').addEventListener('click', stopSpeedTest);",
    "  document.getElementById('refreshServerBtn').addEventListener('click', loadServerInfo);",
    "  document.getElementById('refreshDeviceBtn').addEventListener('click', loadDeviceInfo);",
    "  document.getElementById('ispSourceSelect').value = state.ispProvider || 'cloudflare_trace';",
    "  document.getElementById('ispSourceSelect').addEventListener('change', runIspCheck);",
    "  document.getElementById('checkIspBtn').addEventListener('click', runIspCheck);",
    "  document.getElementById('runPingSuiteBtn').addEventListener('click', runPingSuite);",
    "  document.getElementById('addPingUrlBtn').addEventListener('click', function () {",
    "    const inp = document.getElementById('customPingInput');",
    "    const raw = (inp.value || '').trim();",
    "    if (!raw) return;",
    "    const url = /^https?:\\/\\//i.test(raw) ? raw : ('https://' + raw);",
    "    if (state.customPingUrls.indexOf(url) < 0) { state.customPingUrls.push(url); saveState(); }",
    "    inp.value = '';",
    "    renderPingTable();",
    "  });",
    "  document.getElementById('scanNowBtn').addEventListener('click', scanEcosystemOnce);",
    "  document.getElementById('addHostBtn').addEventListener('click', function () {",
    "    const inp = document.getElementById('customHostInput');",
    "    const h = (inp.value || '').trim().toLowerCase().replace(/^https?:\\/\\//, '').split('/')[0];",
    "    if (!h) return;",
    "    if (state.customHosts.indexOf(h) < 0) { state.customHosts.push(h); saveState(); }",
    "    inp.value = '';",
    "    renderScanList();",
    "  });",
    "  document.getElementById('notesArea').value = state.notes || '';",
    "  document.getElementById('notesArea').addEventListener('input', function (e) {",
    "    state.notes = e.target.value;",
    "    saveState();",
    "  });",
    "  document.getElementById('exportCsvBtn').addEventListener('click', exportHistoryCsv);",
    "  document.getElementById('clearHistoryBtn').addEventListener('click', function () {",
    "    state.history = []; saveState(); renderHistory(); toast('Cleared local history');",
    "  });",
    "",
    "  /* Initial non-looping info load */",
    "  loadServerInfo();",
    "  loadDeviceInfo();",
    "  renderPingTable();",
    "  renderScanList();",
    "  renderHistory();",
    "})();"
  ].join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Sedhai NetPulse — Speed &amp; Diagnostics (${APP_VERSION})</title>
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
        radial-gradient(circle at 82% 25%, rgba(52, 211, 153, 0.09), transparent 40%),
        var(--bg);
    }
    header {
      display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;
      padding: 14px 22px; border-bottom: 1px solid var(--border); background: rgba(7, 12, 22, 0.88);
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 800; font-size: 18px; }
    .brand img { width: 32px; height: 32px; border-radius: 8px; }
    .pill { font-size: 11px; font-weight: 700; padding: 3px 9px; border-radius: 999px; background: rgba(56,189,248,0.14); color: var(--sky); border: 1px solid rgba(56,189,248,0.3); }

    .wrap { max-width: 1160px; margin: 0 auto; padding: 22px 16px 60px; }
    .hero-speed {
      text-align: center; padding: 32px 20px 26px; border-radius: 24px;
      background: var(--card); border: 1px solid var(--border); box-shadow: 0 20px 50px rgba(0,0,0,0.4);
    }
    .hero-label { font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); font-weight: 700; }
    .hero-readout {
      margin: 8px 0 2px; font-size: clamp(60px, 13vw, 118px); font-weight: 900; line-height: 1;
      font-variant-numeric: tabular-nums;
    }
    .hero-readout.pulsing { color: var(--sky); }
    .hero-unit { font-size: 19px; font-weight: 800; color: var(--mint); }
    .phase-text { margin-top: 10px; font-size: 13px; color: var(--muted); min-height: 20px; }
    .hero-actions { margin-top: 16px; display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; }

    button, input, select, textarea {
      font: inherit; border-radius: 10px; border: 1px solid var(--border);
      background: #090f1d; color: var(--text); padding: 8px 12px; font-size: 13px;
    }
    button { cursor: pointer; font-weight: 700; background: var(--sky); color: #05131f; border: none; }
    button:hover:not(:disabled) { filter: brightness(1.08); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    button.secondary { background: #1e293b; color: var(--text); border: 1px solid var(--border); }
    button.danger { background: #e11d48; color: #fff; }
    button.sm { padding: 5px 10px; font-size: 12px; }

    .mini-stats {
      margin-top: 22px; display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 10px;
    }
    .stat-box { background: rgba(7, 12, 22, 0.72); border: 1px solid var(--border); border-radius: 14px; padding: 11px; }
    .stat-k { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
    .stat-v { margin-top: 4px; font-size: 18px; font-weight: 800; color: var(--gold); font-variant-numeric: tabular-nums; }

    .grid-2 { margin-top: 18px; display: grid; grid-template-columns: repeat(auto-fit, minmax(330px, 1fr)); gap: 16px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 20px; padding: 16px; }
    .card-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
    .card-head h3 { margin: 0; font-size: 15.5px; }
    .kv-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding: 7px 0; border-bottom: 1px solid rgba(148,163,184,0.1); font-size: 12.5px; }
    .kv-row:last-child { border-bottom: none; }
    .mono-val { text-align: right; word-break: break-word; max-width: 68%; }
    .muted { color: var(--muted); }
    .mint { color: var(--mint); }
    .tiny { font-size: 11px; color: var(--muted); margin-top: 2px; }
    .host-link { color: var(--sky); text-decoration: none; font-weight: 700; }
    .host-link:hover { text-decoration: underline; }
    .scan-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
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
      <img src="/assets/icon.svg" alt="Sedhai NetPulse Logo" />
      <span>Sedhai NetPulse</span>
      <span class="pill">sedhai.com</span>
      <span class="pill">${APP_VERSION}</span>
    </div>
    <div class="muted" style="font-size:12px">Manual run • Saved locally in browser</div>
  </header>

  <div class="wrap">
    <section class="hero-speed">
      <div class="hero-label">Download Speed</div>
      <div id="heroSpeedVal" class="hero-readout">0.0</div>
      <div class="hero-unit">Mbps</div>
      <div id="speedPhaseText" class="phase-text">Click Run Speed Test to start (auto re-check off)</div>

      <div class="hero-actions">
        <button id="runTestBtn" type="button">Run Speed Test</button>
        <button id="stopTestBtn" type="button" class="danger" style="display:none">Stop</button>
      </div>

      <div class="mini-stats">
        <div class="stat-box"><div class="stat-k">Download</div><div id="dlStat" class="stat-v">—</div></div>
        <div class="stat-box"><div class="stat-k">Upload</div><div id="ulStat" class="stat-v">—</div></div>
        <div class="stat-box"><div class="stat-k">Ping (Avg)</div><div id="pingStat" class="stat-v">—</div></div>
        <div class="stat-box"><div class="stat-k">Jitter</div><div id="jitterStat" class="stat-v">—</div></div>
        <div class="stat-box"><div class="stat-k">Min / Max Ping</div><div id="minMaxPingStat" class="stat-v">—</div></div>
        <div class="stat-box"><div class="stat-k">Loaded Latency</div><div id="loadedPingStat" class="stat-v">—</div></div>
      </div>
    </section>

    <div class="grid-2">
      <!-- ISP & EDGE INFO (WITH ALTERNATIVE CHECK OPTIONS) -->
      <section class="card">
        <div class="card-head">
          <h3>ISP &amp; Edge Lookup</h3>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <select id="ispSourceSelect" aria-label="ISP lookup option">
              <option value="cloudflare_trace">Cloudflare 1.1.1.1 Trace</option>
              <option value="cloudflare_meta">Cloudflare Speed Meta</option>
              <option value="local_headers">Local / Proxy Headers Only</option>
            </select>
            <button id="checkIspBtn" type="button" class="secondary sm">Check ISP</button>
          </div>
        </div>
        <div id="ispInfoBox">
          <div class="kv-row"><span class="muted">Status</span><strong class="mono-val">Click "Check ISP" to query selected source</strong></div>
        </div>
      </section>

      <!-- TEST SERVER INFO -->
      <section class="card">
        <div class="card-head">
          <h3>Test Server Info</h3>
          <button id="refreshServerBtn" type="button" class="secondary sm">Refresh</button>
        </div>
        <div id="serverInfoBox"></div>
      </section>
    </div>

    <div class="grid-2">
      <!-- DEVICE & BROWSER INFO -->
      <section class="card">
        <div class="card-head">
          <h3>Device &amp; Browser Info</h3>
          <button id="refreshDeviceBtn" type="button" class="secondary sm">Refresh</button>
        </div>
        <div id="deviceInfoBox"></div>
      </section>

      <!-- MULTI-TARGET PING SUITE -->
      <section class="card">
        <div class="card-head">
          <h3>Multi-Target Ping Suite</h3>
          <button id="runPingSuiteBtn" type="button" class="secondary sm">Run Pings</button>
        </div>
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <input id="customPingInput" placeholder="Custom URL or host (e.g. api.sedhai.com)" style="flex:1" />
          <button id="addPingUrlBtn" type="button" class="secondary sm">Add Target</button>
        </div>
        <div id="pingTargetsBox"></div>
      </section>
    </div>

    <div class="grid-2">
      <!-- SEDHAI.COM ECOSYSTEM SCANNER -->
      <section class="card">
        <div class="card-head">
          <h3>sedhai.com Ecosystem Scan</h3>
          <button id="scanNowBtn" type="button" class="secondary sm">Scan Ecosystem</button>
        </div>
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <input id="customHostInput" placeholder="Add subdomain (e.g. lab.sedhai.com)" style="flex:1" />
          <button id="addHostBtn" type="button" class="secondary sm">Add</button>
        </div>
        <div id="scanResultsBox"></div>
      </section>

      <!-- LOCAL BROWSER NOTES & HISTORY -->
      <section class="card">
        <div class="card-head">
          <h3>Local Notes &amp; History</h3>
          <div style="display:flex;gap:6px">
            <button id="exportCsvBtn" type="button" class="secondary sm">Export CSV</button>
            <button id="clearHistoryBtn" type="button" class="secondary sm">Clear</button>
          </div>
        </div>
        <label for="notesArea" class="tiny" style="display:block;margin-bottom:6px">Saved locally in your browser (localStorage)</label>
        <textarea id="notesArea" rows="3" placeholder="ISP plan, router, DNS, or test notes..." style="width:100%;resize:vertical;margin-bottom:12px"></textarea>
        <div id="historyList"></div>
      </section>
    </div>
  </div>

  <div id="toast" class="toast"></div>
  <script>${scriptLines}</script>
</body>
</html>`;
}

const CACHED_HTML = buildClientHtml();

/* ============================================================================
 * 4. HTTP SERVER, SPEED ENDPOINTS, SERVER TELEMETRY & ICON ROUTES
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

  if (req.method === "GET" && url.pathname === "/api/server-info") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return res.end(JSON.stringify({ ok: true, server: collectServerInfo(req) }));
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
  console.log(`Sedhai NetPulse (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});