"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v1.6.0";
const PORT = Number(process.env.PORT || 3855);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "assets");
const LEDGER_FILE = path.join(DATA_DIR, "ledger.json");
const BACKUP_FILE = path.join(DATA_DIR, "ledger.json.bak");
const MAX_BODY_BYTES = 2 * 1024 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

const FALLBACK_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">',
  '  <rect x="16" y="16" width="480" height="480" rx="112" fill="#0d1f1a" stroke="#34d399" stroke-width="8"/>',
  '  <rect x="128" y="120" width="256" height="272" rx="24" fill="#f8fafc"/>',
  '  <text x="256" y="458" text-anchor="middle" fill="#a7f3d0" font-size="28" font-weight="800" font-family="sans-serif">LEDGER</text>',
  '</svg>'
].join("\n");

const iconPath = path.join(ASSETS_DIR, "icon.svg");
try {
  if (!fs.existsSync(iconPath)) fs.writeFileSync(iconPath, FALLBACK_SVG, "utf8");
} catch {}

function hashPin(pin, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(String(pin), salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPin(pin, storedHash) {
  if (!storedHash || !storedHash.includes(":")) return false;
  const [salt, hex] = storedHash.split(":");
  const actual = crypto.scryptSync(String(pin), salt, 64);
  const expected = Buffer.from(hex, "hex");
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function defaultLedger() {
  return {
    version: 1,
    users: [],
    sessions: {},
    shares: {},
    lists: [
      { id: "list-default", name: "Everyday Shopping", kind: "list", location: "", isDefault: true },
      { id: "list-event-1", name: "Weekend Gathering", kind: "event", location: "", isDefault: false }
    ],
    stores: ["Woolworths", "Coles", "Aldi", "Costco", "Chemist"],
    locations: ["Berowra", "Hornsby", "Online"],
    items: [],
    history: [],
    notes: [],
    updatedAt: new Date().toISOString()
  };
}

function normalizeLedgerShape(parsed) {
  const base = defaultLedger();
  const lists = Array.isArray(parsed.lists) && parsed.lists.length ? parsed.lists : base.lists;
  if (!lists.some((l) => l.isDefault)) lists[0].isDefault = true;
  return Object.assign(base, parsed, {
    version: Number(parsed.version || 1),
    users: Array.isArray(parsed.users) ? parsed.users : [],
    sessions: parsed.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
    shares: parsed.shares && typeof parsed.shares === "object" ? parsed.shares : {},
    lists,
    stores: Array.isArray(parsed.stores) && parsed.stores.length ? parsed.stores : base.stores,
    locations: Array.isArray(parsed.locations) && parsed.locations.length ? parsed.locations : base.locations,
    items: Array.isArray(parsed.items) ? parsed.items : [],
    history: Array.isArray(parsed.history) ? parsed.history : [],
    notes: Array.isArray(parsed.notes) ? parsed.notes : [],
    updatedAt: parsed.updatedAt || new Date().toISOString()
  });
}

function tryReadJsonFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw);
}

let storageWarning = "";

function loadLedger() {
  try {
    const primary = tryReadJsonFile(LEDGER_FILE);
    if (primary) return normalizeLedgerShape(primary);
  } catch (err) {
    storageWarning = `Primary ledger recovered from backup (${err.message})`;
    try {
      const bak = tryReadJsonFile(BACKUP_FILE);
      if (bak) {
        const recovered = normalizeLedgerShape(bak);
        saveLedger(recovered);
        return recovered;
      }
    } catch {}
  }
  const initial = defaultLedger();
  saveLedger(initial);
  return initial;
}

let ledger = loadLedger();
const sseClients = new Set();

function getDefaultListId() {
  const def = ledger.lists.find((l) => l.isDefault) || ledger.lists[0];
  return def ? def.id : "list-default";
}

function getOrCreateShareToken(listId) {
  const existing = Object.entries(ledger.shares).find(([, v]) => v && v.listId === listId);
  if (existing) return existing[0];
  const token = crypto.randomBytes(8).toString("hex");
  ledger.shares[token] = { listId, createdAt: new Date().toISOString() };
  return token;
}

function saveLedger(target = ledger) {
  target.version = Number(target.version || 1) + 1;
  target.updatedAt = new Date().toISOString();
  const serialized = JSON.stringify(target, null, 2);
  const tmpFile = `${LEDGER_FILE}.tmp.${process.pid}`;
  try {
    if (fs.existsSync(LEDGER_FILE)) {
      try { fs.copyFileSync(LEDGER_FILE, BACKUP_FILE); } catch {}
    }
    fs.writeFileSync(tmpFile, serialized, "utf8");
    fs.renameSync(tmpFile, LEDGER_FILE);
    storageWarning = "";
  } catch (err) {
    storageWarning = `Write fallback active (${err.message})`;
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

function broadcastSync() {
  const frame = `event: sync\ndata: ${JSON.stringify({ version: ledger.version, updatedAt: ledger.updatedAt })}\n\n`;
  for (const res of sseClients) {
    try { res.write(frame); } catch { sseClients.delete(res); }
  }
}

function computeCadence() {
  const grouped = new Map();
  const ordered = ledger.history
    .slice()
    .sort((a, b) => new Date(a.boughtAt).getTime() - new Date(b.boughtAt).getTime());

  ordered.forEach((h) => {
    const key = `${String(h.name || "").trim().toLowerCase()}|${String(h.variant || "").trim().toLowerCase()}`;
    if (!key || key === "|") return;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(h);
  });

  const out = {};
  grouped.forEach((list, key) => {
    const last = list[list.length - 1];
    const prev = list.length >= 2 ? list[list.length - 2] : null;
    let avgDays = null;
    if (list.length >= 2) {
      let gap = 0;
      for (let i = 1; i < list.length; i++) {
        gap += Math.max(0, new Date(list[i].boughtAt).getTime() - new Date(list[i - 1].boughtAt).getTime());
      }
      avgDays = Math.max(1, Math.round(gap / (list.length - 1) / 86400000));
    }
    out[key] = {
      count: list.length,
      avgDays,
      lastBoughtAt: last.boughtAt,
      lastBoughtBy: last.boughtBy || "Family",
      lastStore: last.store || "General",
      prevBoughtAt: prev ? prev.boughtAt : null,
      estNextAt: avgDays ? new Date(new Date(last.boughtAt).getTime() + avgDays * 86400000).toISOString() : null
    };
  });
  return out;
}

function snapshot(user) {
  const shareMap = {};
  ledger.lists.forEach((l) => { shareMap[l.id] = getOrCreateShareToken(l.id); });
  return {
    version: ledger.version,
    appVersion: APP_VERSION,
    updatedAt: ledger.updatedAt,
    storageWarning,
    defaultListId: getDefaultListId(),
    user: { id: user.id, username: user.username, role: user.role },
    users: ledger.users.map((u) => ({ id: u.id, username: u.username, role: u.role })),
    lists: ledger.lists,
    shares: shareMap,
    stores: ledger.stores,
    locations: ledger.locations,
    items: ledger.items,
    history: ledger.history.slice(0, 300),
    notes: ledger.notes,
    cadence: computeCadence()
  };
}

function getAuthedUser(req, url) {
  const token = String(req.headers["x-session-token"] || url.searchParams.get("token") || "").trim();
  if (!token) return null;
  const sess = ledger.sessions[token];
  if (!sess) return null;
  const user = ledger.users.find((u) => u.id === sess.userId);
  if (!user) return null;
  sess.lastSeenAt = new Date().toISOString();
  return user;
}

function normalizeList(val, limit = 32) {
  const arr = Array.isArray(val) ? val : String(val || "").split(",");
  return Array.from(new Set(arr.map((s) => String(s || "").trim().slice(0, limit)).filter(Boolean)));
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(new Error("Body too large")); req.destroy(); return; }
      raw += chunk.toString("utf8");
    });
    req.on("end", () => { try { resolve(JSON.parse(raw || "{}")); } catch { resolve({}); } });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

function serveIcon(res, names) {
  for (const name of names) {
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
  res.end(FALLBACK_SVG);
}

const PWA_MANIFEST = JSON.stringify({
  name: "Sedhai Ledger",
  short_name: "Ledger",
  start_url: "/?pwa=1",
  scope: "/",
  display: "standalone",
  background_color: "#0b1110",
  theme_color: "#131c1a",
  icons: [{ src: "/assets/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any maskable" }]
});

const SERVICE_WORKER = [
  "const CACHE = 'sedhai-ledger-v1_6';",
  "self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/manifest.webmanifest', '/assets/icon.svg'])).then(() => self.skipWaiting())));",
  "self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));",
  "self.addEventListener('fetch', (e) => {",
  "  if (e.request.method !== 'GET') return;",
  "  const u = new URL(e.request.url);",
  "  if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/s/')) return;",
  "  e.respondWith(fetch(e.request).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('/', copy)); return res; }).catch(() => caches.match('/') || caches.match(e.request)));",
  "});"
].join("\n");

function buildShareHtml(shareToken, listObj) {
  const safeName = String(listObj.name || "Shared Shopping List").replace(/[<>&"]/g, "");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeName} — note.sedhai.com</title>
  <link rel="icon" type="image/svg+xml" href="/assets/icon.svg" />
  <style>
    :root { --bg:#0b1110; --surface:#131c1a; --surface2:#1b2724; --border:rgba(255,255,255,0.12); --text:#f3f7f5; --muted:#95a7a1; --mint:#34d399; --gold:#fbbf24; --sky:#38bdf8; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:ui-sans-serif,system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); }
    header { position:sticky; top:0; background:rgba(11,17,16,0.92); backdrop-filter:blur(10px); border-bottom:1px solid var(--border); padding:14px 18px; display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; }
    .wrap { max-width:760px; margin:0 auto; padding:20px 16px 56px; }
    .panel { background:var(--surface); border:1px solid var(--border); border-radius:18px; padding:14px; }
    .row { display:flex; align-items:center; gap:12px; padding:11px 12px; border-radius:12px; margin-bottom:8px; background:var(--surface2); border:1px solid var(--border); cursor:pointer; }
    .row.bought { background:rgba(16,185,129,0.14); border-color:rgba(52,211,153,0.45); opacity:0.88; }
    .row.bought .name { text-decoration:line-through; color:#a7f3d0; }
    .chk { width:22px; height:22px; border-radius:7px; border:2px solid var(--mint); display:flex; align-items:center; justify-content:center; font-weight:900; color:#05261b; flex-shrink:0; }
    .row.bought .chk { background:var(--mint); }
    .pill { font-size:11px; padding:2px 8px; border-radius:999px; background:#0d1413; color:var(--muted); border:1px solid var(--border); }
    .pill.sale { color:var(--gold); border-color:rgba(251,191,36,0.4); }
    .pill.loc { color:var(--sky); }
    .meta { display:flex; gap:6px; flex-wrap:wrap; margin-top:4px; }
  </style>
</head>
<body>
  <header>
    <div>
      <div style="font-size:11px;color:var(--mint);font-weight:700">note.sedhai.com • Shared Checklist</div>
      <h1 id="listTitle" style="margin:2px 0 0;font-size:20px">${safeName}</h1>
    </div>
    <div id="progressPill" class="pill">0 / 0 checked</div>
  </header>
  <main class="wrap"><div id="listBox" class="panel"></div></main>
  <script>
    (function () {
      const token = ${JSON.stringify(shareToken)};
      async function load() {
        const r = await fetch('/api/share/' + encodeURIComponent(token));
        const d = await r.json();
        if (!d || !d.ok) return;
        document.getElementById('listTitle').textContent = d.list.name;
        const items = d.items || [];
        const boughtCount = items.filter(function (i) { return i.bought; }).length;
        document.getElementById('progressPill').textContent = boughtCount + ' / ' + items.length + ' checked';
        const box = document.getElementById('listBox'); box.innerHTML = '';
        if (!items.length) { box.innerHTML = '<div style="color:var(--muted);padding:8px">No items in this list.</div>'; return; }
        items.forEach(function (item) {
          const row = document.createElement('div'); row.className = 'row' + (item.bought ? ' bought' : '');
          const chk = document.createElement('div'); chk.className = 'chk'; chk.textContent = item.bought ? '✓' : '';
          const body = document.createElement('div'); body.style.flex = '1';
          const name = document.createElement('div'); name.className = 'name'; name.style.fontWeight = '700'; name.textContent = item.name + (item.variant ? ' (' + item.variant + ')' : '');
          const meta = document.createElement('div'); meta.className = 'meta';
          (item.stores || []).forEach(function (s) { const p = document.createElement('span'); p.className = 'pill'; p.textContent = s; meta.appendChild(p); });
          if (item.location) { const p = document.createElement('span'); p.className = 'pill loc'; p.textContent = '📍 ' + item.location; meta.appendChild(p); }
          if (item.onSale && item.salePrice != null) { const p = document.createElement('span'); p.className = 'pill sale'; p.textContent = 'Sale $' + Number(item.salePrice).toFixed(2); meta.appendChild(p); }
          body.appendChild(name); body.appendChild(meta); row.appendChild(chk); row.appendChild(body);
          row.onclick = async function () { await fetch('/api/share/' + encodeURIComponent(token) + '/toggle/' + encodeURIComponent(item.id), { method: 'POST' }); load(); };
          box.appendChild(row);
        });
      }
      load(); setInterval(load, 8000);
    })();
  </script>
</body>
</html>`;
}

function buildClientHtml() {
  const clientScript = [
    "(function () {",
    "  'use strict';",
    "  const TOKEN_KEY = 'sedhai_ledger_token';",
    "  const CACHE_KEY = 'sedhai_ledger_cache_v1_6';",
    "  const QUEUE_KEY = 'sedhai_ledger_queue_v1_6';",
    "  let token = '';",
    "  let state = { lists: [], shares: {}, stores: [], locations: [], items: [], history: [], notes: [], cadence: {}, users: [], user: null, defaultListId: '', updatedAt: '', storageWarning: '' };",
    "  let filterList = 'ALL', filterStore = 'ALL', filterLocation = 'ALL', showBought = true, activeTab = 'shopping';",
    "  let selectedIds = new Set();",
    "  let es = null, poll = null, flushing = false;",
    "",
    "  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});",
    "",
    "  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = String(text); return n; }",
    "  function fmtMoney(v) { return (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) ? '' : '$' + Number(v).toFixed(2); }",
    "  function fmtDate(iso) { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); }",
    "  function fmtTime(iso) { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }",
    "  function toast(msg) { const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(function () { t.classList.remove('show'); }, 2200); }",
    "  function loadQueue() { try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch (e) { return []; } }",
    "  function saveQueue(q) { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch (e) {} updateSyncPill(); }",
    "  function enqueue(url, method, body) { const q = loadQueue(); q.push({ url: url, method: method, body: body }); saveQueue(q); }",
    "  function shareUrlForList(listId) { const tok = (state.shares && state.shares[listId]) || ''; const base = (document.getElementById('shareDomainInput').value.trim() || window.location.origin).replace(/\\/+$/, ''); return tok ? (base + '/s/' + tok) : base; }",
    "",
    "  function updateSyncPill(label) {",
    "    const q = loadQueue(); const pill = document.getElementById('syncPill'); if (!pill) return;",
    "    if (label) pill.textContent = label;",
    "    else if (!navigator.onLine) { pill.textContent = 'Offline (' + q.length + ')'; pill.className = 'pill warn'; }",
    "    else if (q.length) { pill.textContent = 'Queued (' + q.length + ')'; pill.className = 'pill warn'; }",
    "    else { pill.textContent = 'Synced ' + fmtTime(state.updatedAt); pill.className = 'pill ok'; }",
    "  }",
    "",
    "  async function api(url, method, body) {",
    "    const h = { 'Content-Type': 'application/json' }; if (token) h['x-session-token'] = token;",
    "    const r = await fetch(url, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });",
    "    return r.json();",
    "  }",
    "  function saveCache() { try { localStorage.setItem(CACHE_KEY, JSON.stringify(state)); } catch (e) {} }",
    "  function loadCache() { try { const r = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (r && Array.isArray(r.items)) state = r; } catch (e) {} }",
    "",
    "  async function flushQueue() {",
    "    if (flushing || !navigator.onLine || !token) return; const q = loadQueue(); if (!q.length) return;",
    "    flushing = true; updateSyncPill('Syncing…'); const rem = [];",
    "    for (let i = 0; i < q.length; i++) { try { const d = await api(q[i].url, q[i].method, q[i].body); if (d && d.ok && d.snapshot) { state = d.snapshot; saveCache(); } else rem.push(q[i]); } catch (e) { rem.push(q[i]); } }",
    "    saveQueue(rem); flushing = false; await refreshState(false);",
    "  }",
    "",
    "  async function mutate(url, method, body, optFn) {",
    "    if (optFn) optFn(); saveCache(); render();",
    "    if (!navigator.onLine) { enqueue(url, method, body); toast('Saved offline'); return; }",
    "    try { updateSyncPill('Syncing…'); const d = await api(url, method, body); if (d && d.ok && d.snapshot) { state = d.snapshot; saveCache(); updateSyncPill(); render(); } else if (d && d.unauthorized) showAuth(false); } catch (e) { enqueue(url, method, body); toast('Queued'); }",
    "  }",
    "",
    "  function startSync() {",
    "    if (es) { try { es.close(); } catch (e) {} es = null; } clearInterval(poll);",
    "    if (!token || !window.EventSource) return;",
    "    es = new EventSource('/api/stream?token=' + encodeURIComponent(token));",
    "    es.addEventListener('sync', function () { refreshState(false); });",
    "    poll = setInterval(function () { if (navigator.onLine) { flushQueue(); refreshState(false); } }, 15000);",
    "  }",
    "",
    "  function showAuth(isSetup) {",
    "    if (es) { try { es.close(); } catch (e) {} es = null; }",
    "    document.getElementById('appShell').style.display = 'none'; document.getElementById('authGate').style.display = 'flex';",
    "    document.getElementById('setupCard').style.display = isSetup ? 'block' : 'none'; document.getElementById('loginCard').style.display = isSetup ? 'none' : 'block';",
    "  }",
    "",
    "  async function refreshState(showToast) {",
    "    if (!token) return;",
    "    try { const d = await api('/api/state'); if (d && d.ok) { state = d.snapshot; saveCache(); updateSyncPill(); render(); if (showToast) toast('Synced'); } else if (d && d.unauthorized) showAuth(false); } catch (e) { loadCache(); updateSyncPill(); render(); }",
    "  }",
    "",
    "  function listById(id) { return (state.lists || []).find(function (l) { return l.id === id; }) || { id: 'list-default', name: 'Default', location: '' }; }",
    "",
    "  function renderSelects() {",
    "    const sel = document.getElementById('targetListSelect'); const prev = sel.value || state.defaultListId; sel.innerHTML = '';",
    "    (state.lists || []).forEach(function (l) { const o = document.createElement('option'); o.value = l.id; o.textContent = l.name + (l.isDefault ? ' (Default)' : ''); sel.appendChild(o); });",
    "    if ((state.lists || []).some(function (l) { return l.id === prev; })) sel.value = prev;",
    "    const bSel = document.getElementById('bulkStoreSelect'); bSel.innerHTML = '<option value=\"\">+ Shop…</option>';",
    "    (state.stores || []).forEach(function (s) { const o = document.createElement('option'); o.value = s; o.textContent = s; bSel.appendChild(o); });",
    "  }",
    "",
    "  function renderFilters() {",
    "    const mk = function (id, allLbl, arr, cur, onPick, prefix) {",
    "      const box = document.getElementById(id); box.innerHTML = '';",
    "      const allB = el('button', 'pill-btn' + (cur === 'ALL' ? ' active' : ''), allLbl); allB.type = 'button'; allB.onclick = function () { onPick('ALL'); render(); }; box.appendChild(allB);",
    "      arr.forEach(function (x) { const val = x.id || x; const lbl = (prefix || '') + (x.name || x); const b = el('button', 'pill-btn' + (cur === val ? ' active' : ''), lbl); b.type = 'button'; b.onclick = function () { onPick(val); render(); }; box.appendChild(b); });",
    "    };",
    "    mk('listFilterPills', 'All Lists', state.lists || [], filterList, function (v) { filterList = v; });",
    "    mk('storeFilterPills', 'All Stores', state.stores || [], filterStore, function (v) { filterStore = v; });",
    "    mk('locationFilterPills', 'All Locations', state.locations || [], filterLocation, function (v) { filterLocation = v; }, '📍 ');",
    "  }",
    "",
    "  function renderShopping() {",
    "    const box = document.getElementById('shoppingList'); box.innerHTML = '';",
    "    const scoped = (state.items || []).filter(function (i) {",
    "      if (filterList !== 'ALL' && i.listId !== filterList) return false;",
    "      if (filterStore !== 'ALL' && (i.stores || []).indexOf(filterStore) < 0) return false;",
    "      const lObj = listById(i.listId); const loc = i.location || lObj.location || '';",
    "      if (filterLocation !== 'ALL' && loc !== filterLocation) return false;",
    "      return true;",
    "    });",
    "    const bought = scoped.filter(function (i) { return i.bought; }).length;",
    "    document.getElementById('progressSummary').textContent = (scoped.length - bought) + ' to buy • ' + bought + ' bought';",
    "    const visible = scoped.filter(function (i) { return showBought ? true : !i.bought; });",
    "    if (!visible.length) { box.appendChild(el('div', 'empty', 'No items in this view.')); return; }",
    "",
    "    const cad = state.cadence || {};",
    "    visible.forEach(function (item) {",
    "      const row = el('div', 'item-row' + (item.bought ? ' state-bought' : (item.onSale && item.salePrice != null ? ' state-sale' : '')));",
    "      const selCb = document.createElement('input'); selCb.type = 'checkbox'; selCb.checked = selectedIds.has(item.id);",
    "      selCb.onchange = function () { if (selCb.checked) selectedIds.add(item.id); else selectedIds.delete(item.id); renderBulk(); };",
    "      row.appendChild(selCb);",
    "",
    "      const chk = el('button', 'chk-btn' + (item.bought ? ' checked' : ''), item.bought ? '✓' : ''); chk.type = 'button';",
    "      chk.onclick = function () { mutate('/api/items/' + item.id + '/toggle', 'POST', {}, function () { item.bought = !item.bought; }); };",
    "      row.appendChild(chk);",
    "",
    "      const main = el('div', 'row-main');",
    "      const top = el('div', 'row-top'); top.appendChild(el('strong', 'item-name', item.name));",
    "      if (item.variant) top.appendChild(el('span', 'badge', item.variant));",
    "      if (item.bought) top.appendChild(el('span', 'badge done', '✓ Bought'));",
    "      else if (item.onSale && item.salePrice != null) top.appendChild(el('span', 'badge sale', 'Sale ' + fmtMoney(item.salePrice)));",
    "      const lObj = listById(item.listId); top.appendChild(el('span', 'badge list', lObj.name));",
    "      const loc = item.location || lObj.location; if (loc) top.appendChild(el('span', 'badge loc', '📍 ' + loc));",
    "      main.appendChild(top);",
    "",
    "      const tagsLine = el('div', 'store-tags');",
    "      (item.stores || []).forEach(function (st) {",
    "        const tag = el('button', 'store-tag', st + ' ×'); tag.type = 'button';",
    "        tag.onclick = function () { mutate('/api/items/' + item.id + '/stores', 'DELETE', { store: st }, function () { item.stores = (item.stores || []).filter(function (x) { return x !== st; }); }); };",
    "        tagsLine.appendChild(tag);",
    "      });",
    "      const addSel = document.createElement('select'); addSel.className = 'tiny-sel';",
    "      const ph = document.createElement('option'); ph.value = ''; ph.textContent = '+ Store'; addSel.appendChild(ph);",
    "      (state.stores || []).filter(function (s) { return (item.stores || []).indexOf(s) < 0; }).forEach(function (s) { const o = document.createElement('option'); o.value = s; o.textContent = s; addSel.appendChild(o); });",
    "      addSel.onchange = function () { if (!addSel.value) return; const st = addSel.value; mutate('/api/items/' + item.id + '/stores', 'POST', { store: st }, function () { item.stores = (item.stores || []).concat([st]); }); };",
    "      tagsLine.appendChild(addSel);",
    "      const c = cad[(item.name || '').toLowerCase() + '|' + (item.variant || '').toLowerCase()];",
    "      if (c) tagsLine.appendChild(el('span', 'muted-sm', 'Last ' + fmtDate(c.lastBoughtAt) + ' by ' + c.lastBoughtBy + (c.avgDays ? (' • ~' + c.avgDays + 'd') : '')));",
    "      main.appendChild(tagsLine); row.appendChild(main); box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function renderBulk() {",
    "    const bar = document.getElementById('bulkBar');",
    "    document.getElementById('bulkCount').textContent = selectedIds.size + ' selected';",
    "    bar.style.display = selectedIds.size > 0 ? 'flex' : 'none';",
    "  }",
    "",
    "  function renderLists() {",
    "    const box = document.getElementById('listsEditorBox'); box.innerHTML = '';",
    "    (state.lists || []).forEach(function (l) {",
    "      const row = el('div', 'row');",
    "      const nameInp = document.createElement('input'); nameInp.value = l.name; nameInp.style.flex = '1';",
    "      const locInp = document.createElement('input'); locInp.value = l.location || ''; locInp.placeholder = 'Location'; locInp.style.width = '120px';",
    "      const saveB = el('button', 'ghost sm', 'Save'); saveB.type = 'button'; saveB.onclick = function () { mutate('/api/lists/' + l.id, 'PATCH', { name: nameInp.value.trim() || l.name, location: locInp.value.trim() }); };",
    "      const shareB = el('button', 'sm', 'Share'); shareB.type = 'button'; shareB.onclick = function () { const u = shareUrlForList(l.id); navigator.clipboard?.writeText(u); toast('Copied ' + u); };",
    "      const openB = document.createElement('a', 'ghost sm link-btn', 'Open'); openB.href = '/s/' + ((state.shares && state.shares[l.id]) || ''); openB.target = '_blank'; openB.rel = 'noopener';",
    "      const defB = el('button', l.isDefault ? 'green sm' : 'ghost sm', l.isDefault ? 'Default' : 'Set Default'); defB.type = 'button'; defB.onclick = function () { mutate('/api/lists/' + l.id + '/default', 'POST', {}); };",
    "      row.appendChild(nameInp); row.appendChild(locInp); row.appendChild(saveB); row.appendChild(shareB); row.appendChild(openB); row.appendChild(defB); box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function renderHistory() {",
    "    const box = document.getElementById('historyBox'); box.innerHTML = '';",
    "    const hist = state.history || [];",
    "    if (!hist.length) { box.appendChild(el('div', 'empty', 'No purchases logged yet.')); return; }",
    "    hist.forEach(function (h) {",
    "      const row = el('div', 'row'); const left = el('div'); left.style.flex = '1';",
    "      left.appendChild(el('strong', null, h.name + (h.variant ? ' (' + h.variant + ')' : '')));",
    "      left.appendChild(el('div', 'muted-sm', (h.boughtBy || 'Family') + ' • ' + (h.store || 'General') + ' • ' + fmtDate(h.boughtAt)));",
    "      const reB = el('button', 'ghost sm', 'Re-add'); reB.type = 'button'; reB.onclick = function () { mutate('/api/items', 'POST', { listId: state.defaultListId, name: h.name, variant: h.variant || '', stores: h.stores || [] }); activeTab = 'shopping'; };",
    "      row.appendChild(left); row.appendChild(reB); box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function render() {",
    "    document.getElementById('authGate').style.display = 'none'; document.getElementById('appShell').style.display = 'block';",
    "    if (state.user) document.getElementById('userPill').textContent = '👤 ' + state.user.username;",
    "    const warn = document.getElementById('storageWarn'); warn.textContent = state.storageWarning || ''; warn.style.display = state.storageWarning ? 'block' : 'none';",
    "    ['shopping', 'lists', 'history', 'backup'].forEach(function (t) {",
    "      document.getElementById('view_' + t).style.display = activeTab === t ? 'block' : 'none';",
    "      document.getElementById('tab_' + t).className = 'tab' + (activeTab === t ? ' active' : '');",
    "    });",
    "    renderSelects(); renderFilters(); renderShopping(); renderBulk(); renderLists(); renderHistory(); updateSyncPill();",
    "  }",
    "",
    "  document.getElementById('quickAddForm').onsubmit = async function (e) {",
    "    e.preventDefault(); const name = document.getElementById('itemName').value.trim(); if (!name) return;",
    "    const stores = String(document.getElementById('itemStores').value || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);",
    "    const saleRaw = document.getElementById('itemSale').value.trim(); const salePrice = saleRaw === '' ? null : Number(saleRaw);",
    "    const payload = { listId: document.getElementById('targetListSelect').value || state.defaultListId, name: name, variant: document.getElementById('itemVariant').value.trim(), location: document.getElementById('itemLocation').value.trim(), stores: stores, salePrice: salePrice };",
    "    await mutate('/api/items', 'POST', payload, function () { state.items.unshift(Object.assign({ id: 'tmp_' + Date.now(), bought: false, onSale: salePrice !== null }, payload)); });",
    "    ['itemName', 'itemVariant', 'itemSale', 'itemStores', 'itemLocation'].forEach(function (id) { document.getElementById(id).value = ''; });",
    "  };",
    "  document.getElementById('bulkApplyBtn').onclick = async function () { const ids = Array.from(selectedIds); if (!ids.length) return; const st = document.getElementById('bulkStoreSelect').value; if (!st) return; await mutate('/api/items/bulk', 'POST', { ids: ids, addStores: [st] }); selectedIds.clear(); };",
    "  document.getElementById('bulkBuyBtn').onclick = async function () { const ids = Array.from(selectedIds); if (!ids.length) return; await mutate('/api/items/bulk', 'POST', { ids: ids, markBought: true }); selectedIds.clear(); };",
    "  document.getElementById('shareActiveBtn').onclick = function () { const lid = filterList !== 'ALL' ? filterList : (document.getElementById('targetListSelect').value || state.defaultListId); const u = shareUrlForList(lid); navigator.clipboard?.writeText(u); toast('Copied ' + u); };",
    "  document.getElementById('toggleBoughtBtn').onclick = function () { showBought = !showBought; document.getElementById('toggleBoughtBtn').textContent = showBought ? 'Hide Bought' : 'Show Bought'; renderShopping(); };",
    "  document.getElementById('newListForm').onsubmit = async function (e) { e.preventDefault(); const name = document.getElementById('newListName').value.trim(); if (!name) return; await mutate('/api/lists', 'POST', { name: name, location: document.getElementById('newListLoc').value.trim(), makeDefault: document.getElementById('newListDefault').checked }); document.getElementById('newListName').value = ''; document.getElementById('newListLoc').value = ''; document.getElementById('newListDefault').checked = false; activeTab = 'shopping'; };",
    "  document.getElementById('exportBackupBtn').onclick = async function () { const d = await api('/api/backup'); if (!d || !d.ok) return toast('Export failed'); const blob = new Blob([JSON.stringify(d.backup, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'sedhai-ledger-backup.json'; a.click(); toast('Backup downloaded'); };",
    "  document.getElementById('restoreBackupBtn').onclick = async function () { try { const raw = JSON.parse(document.getElementById('backupJsonInput').value); const d = await api('/api/backup/restore', 'POST', { backup: raw }); if (d && d.ok) { state = d.snapshot; saveCache(); render(); toast('Restored backup'); } else toast(d.error || 'Restore failed'); } catch (e) { toast('Invalid JSON'); } };",
    "  document.getElementById('setupForm').onsubmit = async function (e) { e.preventDefault(); const d = await api('/api/auth/setup', 'POST', { username: document.getElementById('setupUser').value.trim(), pin: document.getElementById('setupPin').value.trim() }); if (d && d.ok) { token = d.token; localStorage.setItem(TOKEN_KEY, token); state = d.snapshot; saveCache(); startSync(); render(); } else toast(d.error || 'Setup failed'); };",
    "  document.getElementById('loginForm').onsubmit = async function (e) { e.preventDefault(); const d = await api('/api/auth/login', 'POST', { username: document.getElementById('loginUser').value.trim(), pin: document.getElementById('loginPin').value.trim() }); if (d && d.ok) { token = d.token; localStorage.setItem(TOKEN_KEY, token); state = d.snapshot; saveCache(); startSync(); render(); } else toast(d.error || 'Invalid PIN'); };",
    "  document.getElementById('lockBtn').onclick = function () { localStorage.removeItem(TOKEN_KEY); token = ''; showAuth(false); };",
    "  document.getElementById('syncBtn').onclick = function () { flushQueue().then(function () { refreshState(true); }); };",
    "  ['shopping', 'lists', 'history', 'backup'].forEach(function (t) { document.getElementById('tab_' + t).onclick = function () { activeTab = t; render(); }; });",
    "  window.addEventListener('online', function () { updateSyncPill(); flushQueue(); }); window.addEventListener('offline', function () { updateSyncPill(); });",
    "",
    "  (async function boot() {",
    "    loadCache(); updateSyncPill(); const saved = localStorage.getItem(TOKEN_KEY) || '';",
    "    if (saved) { token = saved; try { const d = await api('/api/state'); if (d && d.ok) { state = d.snapshot; saveCache(); startSync(); flushQueue(); render(); return; } } catch (e) {} if (state.items && state.items.length) { render(); return; } }",
    "    try { const st = await api('/api/auth/status'); showAuth(!(st && st.hasUsers)); } catch (e) { showAuth(false); }",
    "  })();",
    "})();"
  ].join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="theme-color" content="#131c1a" />
  <title>Sedhai Ledger (${APP_VERSION})</title>
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="icon" type="image/svg+xml" href="/assets/icon.svg" />
  <style>
    :root { --bg:#0b1110; --surface:#131c1a; --surface2:#1b2724; --border:rgba(255,255,255,0.12); --text:#f3f7f5; --muted:#95a7a1; --mint:#34d399; --gold:#fbbf24; --sky:#38bdf8; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:ui-sans-serif,system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); }
    header { position:sticky; top:0; z-index:10; backdrop-filter:blur(12px); background:rgba(11,17,16,0.92); border-bottom:1px solid var(--border); padding:12px 18px; display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; }
    .brand { display:flex; align-items:center; gap:10px; font-weight:800; font-size:17px; }
    .brand img { width:30px; height:30px; border-radius:8px; }
    .meta { display:flex; gap:6px; align-items:center; flex-wrap:wrap; font-size:12px; }
    .pill { padding:4px 10px; border-radius:999px; background:var(--surface2); border:1px solid var(--border); font-weight:700; }
    .pill.ok { color:var(--mint); } .pill.warn { color:var(--gold); }
    .tab { background:var(--surface2); color:var(--muted); border:1px solid var(--border); border-radius:999px; padding:6px 12px; font:inherit; font-size:12.5px; font-weight:700; cursor:pointer; }
    .tab.active { background:var(--mint); color:#05261b; border-color:transparent; }
    .wrap { max-width:980px; margin:0 auto; padding:18px 16px 64px; }
    .gate { min-height:100vh; display:flex; align-items:center; justify-content:center; padding:16px; }
    .auth-card { background:var(--surface); border:1px solid var(--border); border-radius:20px; padding:22px; width:100%; max-width:380px; }
    .panel { background:var(--surface); border:1px solid var(--border); border-radius:18px; padding:15px; margin-bottom:12px; }
    .warn-banner { display:none; background:rgba(251,191,36,0.16); border:1px solid var(--gold); color:var(--gold); border-radius:12px; padding:10px 14px; margin-bottom:12px; font-size:12.5px; font-weight:700; }
    .add-grid { display:grid; grid-template-columns:2fr 1.2fr 1fr 0.8fr auto; gap:8px; }
    @media (max-width:760px) { .add-grid { grid-template-columns:1fr 1fr; } }
    input, select, textarea, button, a.link-btn { font:inherit; border-radius:11px; border:1px solid var(--border); background:#0d1413; color:var(--text); padding:9px 12px; font-size:13px; text-decoration:none; }
    button, a.link-btn { cursor:pointer; font-weight:700; background:var(--mint); color:#05261b; border:none; display:inline-flex; align-items:center; }
    button.ghost, a.link-btn.ghost { background:var(--surface2); color:var(--text); border:1px solid var(--border); }
    button.green { background:#10b981; color:#042419; }
    button.sm, a.link-btn.sm { padding:5px 10px; font-size:12px; }
    .pills { display:flex; gap:6px; flex-wrap:wrap; margin-bottom:8px; }
    .pill-btn { background:var(--surface2); color:var(--muted); border:1px solid var(--border); border-radius:999px; padding:5px 11px; font:inherit; font-size:12px; font-weight:700; cursor:pointer; }
    .pill-btn.active { background:var(--gold); color:#111827; border-color:transparent; }
    .toolbar, .bulk-bar { display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:10px; }
    .bulk-bar { display:none; background:rgba(52,211,153,0.12); border:1px solid rgba(52,211,153,0.4); border-radius:14px; padding:10px 14px; }
    .item-row { display:flex; gap:10px; align-items:flex-start; padding:10px 12px; border-radius:14px; margin-bottom:8px; background:var(--surface2); border:1px solid var(--border); }
    .item-row.state-sale { border-color:rgba(251,191,36,0.45); background:rgba(251,191,36,0.07); }
    .item-row.state-bought { border-color:rgba(52,211,153,0.45); background:rgba(16,185,129,0.14); }
    .item-row.state-bought .item-name { text-decoration:line-through; color:#a7f3d0; }
    .chk-btn { width:26px; height:26px; border-radius:8px; border:2px solid var(--mint); background:transparent; color:#05261b; justify-content:center; padding:0; flex-shrink:0; }
    .chk-btn.checked { background:var(--mint); }
    .row-main { flex:1; min-width:0; }
    .row-top, .store-tags { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
    .store-tags { margin-top:6px; }
    .store-tag { background:rgba(52,211,153,0.14); color:var(--mint); border:1px solid rgba(52,211,153,0.35); border-radius:999px; padding:2px 9px; font-size:11.5px; font-weight:700; }
    .tiny-sel { padding:2px 8px; font-size:11.5px; border-radius:999px; }
    .badge { font-size:11px; padding:2px 8px; border-radius:999px; background:#0d1413; color:var(--muted); }
    .badge.sale { background:rgba(251,191,36,0.2); color:var(--gold); font-weight:800; }
    .badge.done { background:rgba(52,211,153,0.22); color:var(--mint); font-weight:800; }
    .badge.list { color:var(--mint); } .badge.loc { color:var(--sky); }
    .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; padding:9px 0; border-top:1px solid rgba(255,255,255,0.08); }
    .row:first-child { border-top:none; }
    .muted-sm, .empty { font-size:12px; color:var(--muted); }
    .toast { position:fixed; right:16px; bottom:16px; background:var(--surface2); border:1px solid var(--mint); border-radius:12px; padding:10px 14px; font-weight:700; opacity:0; transition:opacity 0.2s; pointer-events:none; }
    .toast.show { opacity:1; }
  </style>
</head>
<body>
  <div id="authGate" class="gate">
    <div id="setupCard" class="auth-card" style="display:none">
      <h2 style="margin:0 0 6px">Create PIN Account</h2>
      <form id="setupForm" style="display:grid;gap:10px">
        <input id="setupUser" required placeholder="Your name" maxlength="24" />
        <input id="setupPin" type="password" inputmode="numeric" required placeholder="PIN (4–8 digits)" minlength="4" maxlength="8" />
        <button type="submit">Create &amp; Auto-Login</button>
      </form>
    </div>
    <div id="loginCard" class="auth-card" style="display:none">
      <h2 style="margin:0 0 6px">PIN Login</h2>
      <form id="loginForm" style="display:grid;gap:10px">
        <input id="loginUser" required placeholder="Your name" maxlength="24" />
        <input id="loginPin" type="password" inputmode="numeric" required placeholder="PIN" minlength="4" maxlength="8" />
        <button type="submit">Unlock &amp; Save PWA Login</button>
      </form>
    </div>
  </div>

  <div id="appShell" style="display:none">
    <header>
      <div class="brand"><img src="/assets/icon.svg" alt="Ledger" /><span>Sedhai Ledger</span><span class="pill">${APP_VERSION}</span></div>
      <div class="meta">
        <span id="syncPill" class="pill ok">Synced</span>
        <span id="userPill" class="pill"></span>
        <button id="tab_shopping" type="button" class="tab active">Shopping</button>
        <button id="tab_lists" type="button" class="tab">Lists</button>
        <button id="tab_history" type="button" class="tab">History</button>
        <button id="tab_backup" type="button" class="tab">Backup</button>
        <button id="syncBtn" type="button" class="ghost sm">Sync</button>
        <button id="lockBtn" type="button" class="ghost sm">Lock</button>
      </div>
    </header>

    <main class="wrap">
      <div id="storageWarn" class="warn-banner"></div>

      <section id="view_shopping">
        <form id="quickAddForm" class="panel add-grid">
          <input id="itemName" placeholder="Item to buy (required)" required />
          <select id="targetListSelect"></select>
          <input id="itemVariant" placeholder="Variant (opt)" />
          <input id="itemSale" type="number" step="0.01" min="0" placeholder="Sale $ (opt)" />
          <button type="submit">Add</button>
          <input id="itemStores" placeholder="Stores (opt, comma-separated)" />
          <input id="itemLocation" placeholder="Location tag (opt)" style="grid-column:span 2" />
        </form>

        <div id="listFilterPills" class="pills"></div>
        <div id="storeFilterPills" class="pills"></div>
        <div id="locationFilterPills" class="pills"></div>

        <div class="toolbar">
          <strong id="progressSummary" class="pill">0 to buy • 0 bought</strong>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            <input id="shareDomainInput" value="https://note.sedhai.com" style="width:190px;padding:5px 9px;font-size:12px" />
            <button id="shareActiveBtn" type="button" class="sm">Copy Share Link</button>
            <button id="toggleBoughtBtn" type="button" class="ghost sm">Hide Bought</button>
          </div>
        </div>

        <div id="bulkBar" class="bulk-bar">
          <strong id="bulkCount">0 selected</strong>
          <select id="bulkStoreSelect"></select>
          <button id="bulkApplyBtn" type="button" class="sm">Apply Shop</button>
          <button id="bulkBuyBtn" type="button" class="green sm">Mark Bought</button>
        </div>

        <div id="shoppingList" class="panel"></div>
      </section>

      <section id="view_lists" style="display:none">
        <form id="newListForm" class="panel" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input id="newListName" required placeholder="New list or event name…" style="flex:1;min-width:170px" />
          <input id="newListLoc" placeholder="Location (opt)" style="width:140px" />
          <label class="pill" style="display:flex;gap:5px;align-items:center"><input id="newListDefault" type="checkbox" /> Default</label>
          <button type="submit">Create</button>
        </form>
        <div id="listsEditorBox" class="panel"></div>
      </section>

      <section id="view_history" style="display:none"><div id="historyBox" class="panel"></div></section>

      <section id="view_backup" class="panel" style="display:none">
        <h3 style="margin:0 0 8px">JSON Backup &amp; Restore</h3>
        <div style="display:flex;gap:8px;margin-bottom:10px;flex-wrap:wrap">
          <button id="exportBackupBtn" type="button" class="green">Download Backup JSON</button>
          <button id="restoreBackupBtn" type="button" class="ghost">Restore From JSON Below</button>
        </div>
        <textarea id="backupJsonInput" rows="8" placeholder="Paste backup JSON to restore…" style="width:100%"></textarea>
      </section>
    </main>
  </div>
  <div id="toast" class="toast"></div>
  <script>${clientScript}</script>
</body>
</html>`;
}

const CACHED_HTML = buildClientHtml();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "sedhai-ledger", version: APP_VERSION, storageWarning });
  }
  if (req.method === "GET" && (url.pathname === "/assets/icon.svg" || url.pathname === "/favicon.ico")) return serveIcon(res, ["icon.svg", "logo.png"]);
  if (req.method === "GET" && url.pathname === "/manifest.webmanifest") {
    res.writeHead(200, { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-cache" });
    return res.end(PWA_MANIFEST);
  }
  if (req.method === "GET" && url.pathname === "/sw.js") {
    res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-cache", "Service-Worker-Allowed": "/" });
    return res.end(SERVICE_WORKER);
  }

  const sharePageMatch = url.pathname.match(/^\/s\/([a-f0-9]+)$/i);
  if (req.method === "GET" && sharePageMatch) {
    const share = ledger.shares[sharePageMatch[1]];
    const listObj = share ? ledger.lists.find((l) => l.id === share.listId) : null;
    if (!share || !listObj) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("Shared list not found"); }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(buildShareHtml(sharePageMatch[1], listObj));
  }

  const shareApiMatch = url.pathname.match(/^\/api\/share\/([a-f0-9]+)(?:\/toggle\/([a-zA-Z0-9-]+))?$/i);
  if (shareApiMatch) {
    const share = ledger.shares[shareApiMatch[1]];
    const listObj = share ? ledger.lists.find((l) => l.id === share.listId) : null;
    if (!share || !listObj) return sendJson(res, 404, { ok: false, error: "Not found" });
    if (req.method === "POST" && shareApiMatch[2]) {
      const item = ledger.items.find((i) => i.id === shareApiMatch[2] && i.listId === listObj.id);
      if (item) {
        item.bought = !item.bought;
        if (item.bought) {
          ledger.history.unshift({ id: crypto.randomUUID().slice(0, 8), listId: item.listId, name: item.name, variant: item.variant || "", stores: item.stores || [], store: (item.stores && item.stores[0]) || "General", salePrice: item.onSale ? item.salePrice : null, boughtBy: "Shared Link", boughtAt: new Date().toISOString() });
          ledger.history = ledger.history.slice(0, 300);
        }
        saveLedger(); broadcastSync();
      }
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "GET") return sendJson(res, 200, { ok: true, list: listObj, items: ledger.items.filter((i) => i.listId === listObj.id) });
  }

  if (req.method === "GET" && url.pathname === "/api/auth/status") return sendJson(res, 200, { ok: true, hasUsers: ledger.users.length > 0 });

  if (req.method === "POST" && url.pathname === "/api/auth/setup") {
    if (ledger.users.length > 0) return sendJson(res, 409, { ok: false, error: "Already set up." });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const username = String(body.username || "").trim().slice(0, 24);
    const pin = String(body.pin || "").trim();
    if (!username || pin.length < 4) return sendJson(res, 400, { ok: false, error: "Username & 4+ digit PIN required." });
    const user = { id: crypto.randomUUID().slice(0, 8), username, role: "Leader", pinHash: hashPin(pin) };
    const token = crypto.randomBytes(24).toString("hex");
    ledger.users.push(user); ledger.sessions[token] = { userId: user.id, createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() };
    saveLedger(); return sendJson(res, 200, { ok: true, token, snapshot: snapshot(user) });
  }

  if (req.method === "POST" && url.pathname === "/api/auth/login") {
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const user = ledger.users.find((u) => u.username.toLowerCase() === String(body.username || "").trim().toLowerCase());
    if (!user || !verifyPin(String(body.pin || "").trim(), user.pinHash)) return sendJson(res, 401, { ok: false, error: "Invalid PIN." });
    const token = crypto.randomBytes(24).toString("hex");
    ledger.sessions[token] = { userId: user.id, createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() };
    saveLedger(); return sendJson(res, 200, { ok: true, token, snapshot: snapshot(user) });
  }

  const user = getAuthedUser(req, url);

  if (req.method === "GET" && url.pathname === "/api/stream") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
    res.write(`event: sync\ndata: ${JSON.stringify({ version: ledger.version, updatedAt: ledger.updatedAt })}\n\n`);
    sseClients.add(res);
    const ka = setInterval(() => { try { res.write(": ping\n\n"); } catch { clearInterval(ka); } }, 20000);
    req.on("close", () => { clearInterval(ka); sseClients.delete(res); });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/state") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  if (req.method === "GET" && url.pathname === "/api/backup") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    const copy = Object.assign({}, ledger, { sessions: {} });
    return sendJson(res, 200, { ok: true, backup: copy });
  }

  if (req.method === "POST" && url.pathname === "/api/backup/restore") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    if (!body.backup || typeof body.backup !== "object") return sendJson(res, 400, { ok: false, error: "Backup object required" });
    const restored = normalizeLedgerShape(body.backup);
    restored.users = ledger.users;
    restored.sessions = ledger.sessions;
    ledger = restored;
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  if (req.method === "POST" && url.pathname === "/api/lists") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const name = String(body.name || "").trim().slice(0, 48);
    if (!name) return sendJson(res, 400, { ok: false, error: "Name required" });
    const location = String(body.location || "").trim().slice(0, 40);
    if (location && !ledger.locations.some((x) => x.toLowerCase() === location.toLowerCase())) ledger.locations.push(location);
    const makeDefault = Boolean(body.makeDefault);
    if (makeDefault) ledger.lists.forEach((l) => { l.isDefault = false; });
    const id = `list-${crypto.randomUUID().slice(0, 6)}`;
    ledger.lists.push({ id, name, kind: "list", location, isDefault: makeDefault });
    getOrCreateShareToken(id);
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  const listMatch = url.pathname.match(/^\/api\/lists\/([a-zA-Z0-9-]+)(?:\/(default))?$/);
  if (listMatch) {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    const lid = listMatch[1];
    if (req.method === "POST" && listMatch[2] === "default") { ledger.lists.forEach((l) => { l.isDefault = l.id === lid; }); saveLedger(); broadcastSync(); return sendJson(res, 200, { ok: true, snapshot: snapshot(user) }); }
    if (req.method === "PATCH") {
      let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      const obj = ledger.lists.find((l) => l.id === lid);
      if (obj) {
        if (body.name) obj.name = String(body.name).trim().slice(0, 48);
        if (body.location !== undefined) { obj.location = String(body.location).trim().slice(0, 40); if (obj.location && !ledger.locations.some((x) => x.toLowerCase() === obj.location.toLowerCase())) ledger.locations.push(obj.location); }
        saveLedger(); broadcastSync();
      }
      return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
    }
  }

  if (req.method === "POST" && url.pathname === "/api/items") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const name = String(body.name || "").trim().slice(0, 80);
    if (!name) return sendJson(res, 400, { ok: false, error: "Name required" });
    const reqList = String(body.listId || "").trim();
    const listId = ledger.lists.some((l) => l.id === reqList) ? reqList : getDefaultListId();
    const stores = normalizeList(body.stores);
    stores.forEach((s) => { if (!ledger.stores.some((e) => e.toLowerCase() === s.toLowerCase())) ledger.stores.push(s); });
    const location = String(body.location || "").trim().slice(0, 40);
    if (location && !ledger.locations.some((e) => e.toLowerCase() === location.toLowerCase())) ledger.locations.push(location);
    const salePrice = body.salePrice === null || body.salePrice === "" || Number.isNaN(Number(body.salePrice)) ? null : Number(body.salePrice);
    ledger.items.unshift({ id: crypto.randomUUID().slice(0, 8), listId, name, variant: String(body.variant || "").trim().slice(0, 60), location, stores, salePrice, onSale: salePrice !== null, bought: false, addedBy: user.username });
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  if (req.method === "POST" && url.pathname === "/api/items/bulk") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const ids = new Set(Array.isArray(body.ids) ? body.ids.map(String) : []);
    const addStores = normalizeList(body.addStores);
    const now = new Date().toISOString();
    ledger.items.forEach((item) => {
      if (!ids.has(item.id)) return;
      if (addStores.length) item.stores = normalizeList((item.stores || []).concat(addStores));
      if (body.markBought && !item.bought) {
        item.bought = true;
        ledger.history.unshift({ id: crypto.randomUUID().slice(0, 8), listId: item.listId, name: item.name, variant: item.variant || "", stores: item.stores || [], store: (item.stores && item.stores[0]) || "General", salePrice: item.onSale ? item.salePrice : null, boughtBy: user.username, boughtAt: now });
      }
    });
    ledger.history = ledger.history.slice(0, 300);
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  const itemStoreMatch = url.pathname.match(/^\/api\/items\/([a-zA-Z0-9-]+)\/stores$/);
  if (itemStoreMatch) {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    const item = ledger.items.find((x) => x.id === itemStoreMatch[1]);
    if (!item) return sendJson(res, 404, { ok: false, error: "Not found" });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const st = String(body.store || "").trim().slice(0, 32);
    if (!st) return sendJson(res, 400, { ok: false, error: "Store required" });
    item.stores = Array.isArray(item.stores) ? item.stores : [];
    if (req.method === "POST") { if (!item.stores.some((x) => x.toLowerCase() === st.toLowerCase())) item.stores.push(st); if (!ledger.stores.some((x) => x.toLowerCase() === st.toLowerCase())) ledger.stores.push(st); }
    else if (req.method === "DELETE") item.stores = item.stores.filter((x) => x.toLowerCase() !== st.toLowerCase());
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  const toggleMatch = url.pathname.match(/^\/api\/items\/([a-zA-Z0-9-]+)\/toggle$/);
  if (req.method === "POST" && toggleMatch) {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    const item = ledger.items.find((x) => x.id === toggleMatch[1]);
    if (!item) return sendJson(res, 404, { ok: false, error: "Not found" });
    item.bought = !item.bought;
    if (item.bought) {
      ledger.history.unshift({ id: crypto.randomUUID().slice(0, 8), listId: item.listId, name: item.name, variant: item.variant || "", stores: item.stores || [], store: (item.stores && item.stores[0]) || "General", salePrice: item.onSale ? item.salePrice : null, boughtBy: user.username, boughtAt: new Date().toISOString() });
      ledger.history = ledger.history.slice(0, 300);
    }
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(CACHED_HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Ledger (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});