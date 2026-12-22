"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v1.2.0";
const PORT = Number(process.env.PORT || 3855);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "assets");
const LEDGER_FILE = path.join(DATA_DIR, "ledger.json");
const MAX_BODY_BYTES = 2 * 1024 * 1024; // Supports compressed item thumbnails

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
    lists: [
      { id: "list-main", name: "Weekly Groceries" },
      { id: "list-pantry", name: "Pantry & Bulk" }
    ],
    stores: ["Woolworths", "Coles", "Aldi", "Costco", "Chemist"],
    tags: ["Organic", "Sale", "Kids", "Frozen", "Urgent"],
    catalog: [
      { name: "Olive Oil", variant: "1L Cold-Pressed", stores: ["Woolworths", "Coles"], tags: ["Sale"] },
      { name: "Milk", variant: "Full Cream 2L", stores: ["Woolworths", "Aldi"], tags: ["Kids"] }
    ],
    items: [
      {
        id: "seed-1",
        listId: "list-main",
        name: "Olive Oil",
        variant: "1L Cold-Pressed",
        stores: ["Woolworths", "Coles"],
        tags: ["Sale"],
        qty: "",
        regularPrice: null,
        salePrice: 12.5,
        onSale: true,
        note: "",
        imageData: "",
        bought: false,
        lastBoughtAt: null,
        lastBoughtStore: null,
        lastBoughtBy: null
      }
    ],
    history: [],
    notes: [],
    updatedAt: new Date().toISOString()
  };
}

function loadLedger() {
  try {
    if (fs.existsSync(LEDGER_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LEDGER_FILE, "utf8"));
      const base = defaultLedger();
      return Object.assign(base, parsed, {
        version: Number(parsed.version || 1),
        users: Array.isArray(parsed.users) ? parsed.users : [],
        sessions: parsed.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
        lists: Array.isArray(parsed.lists) && parsed.lists.length ? parsed.lists : base.lists,
        stores: Array.isArray(parsed.stores) && parsed.stores.length ? parsed.stores : base.stores,
        tags: Array.isArray(parsed.tags) && parsed.tags.length ? parsed.tags : base.tags,
        catalog: Array.isArray(parsed.catalog) ? parsed.catalog : base.catalog,
        items: Array.isArray(parsed.items) ? parsed.items : [],
        history: Array.isArray(parsed.history) ? parsed.history : [],
        notes: Array.isArray(parsed.notes) ? parsed.notes : [],
        updatedAt: parsed.updatedAt || new Date().toISOString()
      });
    }
  } catch {}
  const initial = defaultLedger();
  saveLedger(initial);
  return initial;
}

let ledger = loadLedger();
const sseClients = new Set();

function saveLedger() {
  ledger.version += 1;
  ledger.updatedAt = new Date().toISOString();
  try {
    fs.writeFileSync(LEDGER_FILE, JSON.stringify(ledger, null, 2));
  } catch (err) {
    console.error("Failed saving ledger:", err.message);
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
  return {
    version: ledger.version,
    updatedAt: ledger.updatedAt,
    user: { id: user.id, username: user.username, role: user.role },
    users: ledger.users.map((u) => ({ id: u.id, username: u.username, role: u.role })),
    lists: ledger.lists,
    stores: ledger.stores,
    tags: ledger.tags,
    catalog: ledger.catalog.slice(0, 200),
    items: ledger.items,
    history: ledger.history.slice(0, 250),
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

function sanitizeImageData(img) {
  const str = String(img || "").trim();
  if (!str) return "";
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(str)) return "";
  if (str.length > 360000) return "";
  return str;
}

function upsertCatalogEntry(name, variant, stores, tags) {
  const cleanName = String(name || "").trim().slice(0, 80);
  const cleanVar = String(variant || "").trim().slice(0, 60);
  if (!cleanName) return;
  const idx = ledger.catalog.findIndex(
    (c) => c.name.toLowerCase() === cleanName.toLowerCase() && (c.variant || "").toLowerCase() === cleanVar.toLowerCase()
  );
  const entry = {
    name: cleanName,
    variant: cleanVar,
    stores: normalizeList(stores),
    tags: normalizeList(tags),
    usedAt: new Date().toISOString()
  };
  if (idx >= 0) ledger.catalog[idx] = Object.assign({}, ledger.catalog[idx], entry);
  else ledger.catalog.unshift(entry);
  ledger.catalog = ledger.catalog.slice(0, 200);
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
  "const CACHE = 'sedhai-ledger-v1_2';",
  "self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/manifest.webmanifest', '/assets/icon.svg'])).then(() => self.skipWaiting())));",
  "self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));",
  "self.addEventListener('fetch', (e) => {",
  "  if (e.request.method !== 'GET') return;",
  "  const u = new URL(e.request.url);",
  "  if (u.pathname.startsWith('/api/')) return;",
  "  e.respondWith(fetch(e.request).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('/', copy)); return res; }).catch(() => caches.match('/') || caches.match(e.request)));",
  "});"
].join("\n");

function buildClientHtml() {
  const clientScript = [
    "(function () {",
    "  'use strict';",
    "  const TOKEN_KEY = 'sedhai_ledger_token';",
    "  const CACHE_KEY = 'sedhai_ledger_cache_v1_2';",
    "  const QUEUE_KEY = 'sedhai_ledger_queue_v1_2';",
    "  let token = '';",
    "  let state = { lists: [], stores: [], tags: [], catalog: [], items: [], history: [], notes: [], cadence: {}, users: [], user: null, updatedAt: '' };",
    "  let activeListId = '';",
    "  let activeStoreFilter = 'ALL';",
    "  let activeTab = 'shopping';",
    "  let selectedIds = new Set();",
    "  let pendingImageData = '';",
    "  let es = null;",
    "  let poll = null;",
    "  let flushing = false;",
    "",
    "  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});",
    "",
    "  function el(tag, cls, text) {",
    "    const n = document.createElement(tag);",
    "    if (cls) n.className = cls;",
    "    if (text !== undefined && text !== null) n.textContent = String(text);",
    "    return n;",
    "  }",
    "  function fmtMoney(v) { return (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) ? '' : '$' + Number(v).toFixed(2); }",
    "  function fmtTime(iso) {",
    "    if (!iso) return 'Never';",
    "    const d = new Date(iso);",
    "    if (Number.isNaN(d.getTime())) return String(iso);",
    "    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' • ' + d.toLocaleDateString([], { month: 'short', day: 'numeric' });",
    "  }",
    "  function toast(msg) { const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(function () { t.classList.remove('show'); }, 2200); }",
    "",
    "  function loadQueue() { try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch (e) { return []; } }",
    "  function saveQueue(q) { try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); } catch (e) {} updateSyncStatus(); }",
    "  function enqueueOp(url, method, body) { const q = loadQueue(); q.push({ id: Date.now() + '_' + Math.random().toString(36).slice(2, 6), url: url, method: method, body: body }); saveQueue(q); }",
    "",
    "  function updateSyncStatus(overrideLabel) {",
    "    const pill = document.getElementById('syncStatusPill');",
    "    const timeEl = document.getElementById('lastSyncTime');",
    "    const q = loadQueue();",
    "    if (!pill || !timeEl) return;",
    "    if (overrideLabel) { pill.textContent = overrideLabel; }",
    "    else if (!navigator.onLine) { pill.textContent = 'Offline (' + q.length + ' queued)'; pill.className = 'pill warn'; }",
    "    else if (q.length > 0) { pill.textContent = 'Queued (' + q.length + ')'; pill.className = 'pill warn'; }",
    "    else { pill.textContent = 'Synced'; pill.className = 'pill ok'; }",
    "    timeEl.textContent = state.updatedAt ? ('Last sync: ' + fmtTime(state.updatedAt)) : 'Last sync: —';",
    "  }",
    "",
    "  async function api(url, method, body) {",
    "    const headers = { 'Content-Type': 'application/json' };",
    "    if (token) headers['x-session-token'] = token;",
    "    const r = await fetch(url, { method: method || 'GET', headers: headers, body: body ? JSON.stringify(body) : undefined });",
    "    return r.json();",
    "  }",
    "",
    "  function saveCache() { try { localStorage.setItem(CACHE_KEY, JSON.stringify(state)); } catch (e) {} }",
    "  function loadCache() { try { const r = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (r && Array.isArray(r.items)) state = r; } catch (e) {} }",
    "",
    "  async function flushQueue() {",
    "    if (flushing || !navigator.onLine || !token) return;",
    "    const q = loadQueue();",
    "    if (!q.length) return;",
    "    flushing = true;",
    "    updateSyncStatus('Syncing…');",
    "    try {",
    "      const remaining = [];",
    "      for (let i = 0; i < q.length; i++) {",
    "        const op = q[i];",
    "        try {",
    "          const d = await api(op.url, op.method, op.body);",
    "          if (d && d.ok && d.snapshot) { state = d.snapshot; saveCache(); }",
    "          else if (d && d.unauthorized) { remaining.push(op); }",
    "        } catch (e) { remaining.push(op); }",
    "      }",
    "      saveQueue(remaining);",
    "      await refreshState(false);",
    "    } finally { flushing = false; updateSyncStatus(); }",
    "  }",
    "",
    "  async function mutate(url, method, body, optimisticFn) {",
    "    if (optimisticFn) optimisticFn();",
    "    saveCache(); renderAll();",
    "    if (!navigator.onLine) { enqueueOp(url, method, body); toast('Saved offline — will sync'); return { ok: true, queued: true }; }",
    "    try {",
    "      updateSyncStatus('Syncing…');",
    "      const d = await api(url, method, body);",
    "      if (d && d.ok && d.snapshot) { state = d.snapshot; saveCache(); updateSyncStatus(); renderAll(); return d; }",
    "      if (d && d.unauthorized) { showAuth(false); return d; }",
    "      return d;",
    "    } catch (e) { enqueueOp(url, method, body); toast('Queued for sync'); return { ok: true, queued: true }; }",
    "  }",
    "",
    "  function startAutoSync() {",
    "    if (es) { try { es.close(); } catch (e) {} es = null; }",
    "    clearInterval(poll);",
    "    if (!token) return;",
    "    if (window.EventSource) {",
    "      es = new EventSource('/api/stream?token=' + encodeURIComponent(token));",
    "      es.addEventListener('sync', function () { refreshState(false); });",
    "      es.onerror = function () { updateSyncStatus('Reconnecting…'); };",
    "    }",
    "    poll = setInterval(function () { if (navigator.onLine) { flushQueue(); refreshState(false); } }, 15000);",
    "  }",
    "",
    "  function showAuth(isSetup) {",
    "    if (es) { try { es.close(); } catch (e) {} es = null; }",
    "    document.getElementById('appShell').style.display = 'none';",
    "    document.getElementById('authGate').style.display = 'flex';",
    "    document.getElementById('setupCard').style.display = isSetup ? 'block' : 'none';",
    "    document.getElementById('loginCard').style.display = isSetup ? 'none' : 'block';",
    "  }",
    "",
    "  async function refreshState(showToast) {",
    "    if (!token) return;",
    "    try {",
    "      const d = await api('/api/state');",
    "      if (d && d.ok) {",
    "        state = d.snapshot;",
    "        if (!activeListId && state.lists && state.lists.length) activeListId = state.lists[0].id;",
    "        saveCache(); updateSyncStatus(); renderAll();",
    "        if (showToast) toast('Synced');",
    "      } else if (d && d.unauthorized) showAuth(false);",
    "    } catch (e) { loadCache(); updateSyncStatus(); renderAll(); }",
    "  }",
    "",
    "  function currentListItems() {",
    "    const lid = activeListId || (state.lists && state.lists[0] && state.lists[0].id) || 'list-main';",
    "    return (state.items || []).filter(function (i) { return !i.bought && (i.listId || 'list-main') === lid; });",
    "  }",
    "",
    "  function renderListsBar() {",
    "    const box = document.getElementById('listsBar'); box.innerHTML = '';",
    "    (state.lists || []).forEach(function (l) {",
    "      const b = el('button', 'list-pill' + (l.id === activeListId ? ' active' : ''), l.name);",
    "      b.type = 'button';",
    "      b.onclick = function () { activeListId = l.id; selectedIds.clear(); renderAll(); };",
    "      box.appendChild(b);",
    "    });",
    "  }",
    "",
    "  function renderCatalogSuggestions() {",
    "    const q = (document.getElementById('itemName').value || '').trim().toLowerCase();",
    "    const box = document.getElementById('catalogChips'); box.innerHTML = '';",
    "    const matches = (state.catalog || []).filter(function (c) {",
    "      if (!q) return true;",
    "      return (c.name + ' ' + (c.variant || '')).toLowerCase().indexOf(q) >= 0;",
    "    }).slice(0, 8);",
    "    matches.forEach(function (c) {",
    "      const lbl = c.name + (c.variant ? ' • ' + c.variant : '');",
    "      const chip = el('button', 'chip', lbl); chip.type = 'button';",
    "      chip.onclick = function () {",
    "        document.getElementById('itemName').value = c.name;",
    "        document.getElementById('itemVariant').value = c.variant || '';",
    "        document.querySelectorAll('#storeCheckboxes input').forEach(function (cb) { cb.checked = (c.stores || []).indexOf(cb.value) >= 0; });",
    "        document.querySelectorAll('#tagCheckboxes input').forEach(function (cb) { cb.checked = (c.tags || []).indexOf(cb.value) >= 0; });",
    "      };",
    "      box.appendChild(chip);",
    "    });",
    "  }",
    "",
    "  function renderCheckboxes() {",
    "    const sBox = document.getElementById('storeCheckboxes'); sBox.innerHTML = '';",
    "    (state.stores || []).forEach(function (st) {",
    "      const lbl = el('label', 'mini-check'); const cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = st;",
    "      lbl.appendChild(cb); lbl.appendChild(el('span', null, st)); sBox.appendChild(lbl);",
    "    });",
    "    const tBox = document.getElementById('tagCheckboxes'); tBox.innerHTML = '';",
    "    (state.tags || []).forEach(function (tg) {",
    "      const lbl = el('label', 'mini-check'); const cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = tg;",
    "      lbl.appendChild(cb); lbl.appendChild(el('span', null, tg)); tBox.appendChild(lbl);",
    "    });",
    "    const bulkStore = document.getElementById('bulkStoreSelect'); bulkStore.innerHTML = '<option value=\"\">Add Shop…</option>';",
    "    (state.stores || []).forEach(function (st) { const o = document.createElement('option'); o.value = st; o.textContent = st; bulkStore.appendChild(o); });",
    "    const bulkTag = document.getElementById('bulkTagSelect'); bulkTag.innerHTML = '<option value=\"\">Add Tag…</option>';",
    "    (state.tags || []).forEach(function (tg) { const o = document.createElement('option'); o.value = tg; o.textContent = tg; bulkTag.appendChild(o); });",
    "  }",
    "",
    "  function renderBulkBar() {",
    "    const bar = document.getElementById('bulkBar');",
    "    document.getElementById('bulkCount').textContent = selectedIds.size + ' selected';",
    "    bar.style.display = selectedIds.size > 0 ? 'flex' : 'none';",
    "  }",
    "",
    "  function renderItems() {",
    "    const box = document.getElementById('itemsList'); box.innerHTML = '';",
    "    const items = currentListItems().filter(function (i) {",
    "      return activeStoreFilter === 'ALL' || (i.stores || []).indexOf(activeStoreFilter) >= 0;",
    "    });",
    "    if (!items.length) { box.appendChild(el('div', 'empty', 'No items here yet. Type a name above and tap Add.')); return; }",
    "    const cadence = state.cadence || {};",
    "    items.forEach(function (item) {",
    "      const row = el('div', 'item-row');",
    "      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = selectedIds.has(item.id);",
    "      cb.onchange = function () { if (cb.checked) selectedIds.add(item.id); else selectedIds.delete(item.id); renderBulkBar(); };",
    "      row.appendChild(cb);",
    "      if (item.imageData) { const img = document.createElement('img'); img.src = item.imageData; img.className = 'thumb'; img.alt = item.name; row.appendChild(img); }",
    "      const main = el('div', 'item-main');",
    "      const top = el('div', 'item-top'); top.appendChild(el('strong', null, item.name));",
    "      if (item.variant) top.appendChild(el('span', 'variant-pill', item.variant));",
    "      if (item.onSale && item.salePrice != null) top.appendChild(el('span', 'sale-pill', 'Sale ' + fmtMoney(item.salePrice)));",
    "      main.appendChild(top);",
    "      const pills = el('div', 'pills');",
    "      (item.stores || []).forEach(function (s) { pills.appendChild(el('span', 'tag-pill store', s)); });",
    "      (item.tags || []).forEach(function (t) { pills.appendChild(el('span', 'tag-pill', '#' + t)); });",
    "      const c = cadence[(item.name || '').toLowerCase() + '|' + (item.variant || '').toLowerCase()];",
    "      if (c) pills.appendChild(el('span', 'muted-sm', 'Last: ' + fmtTime(c.lastBoughtAt) + ' (' + c.lastBoughtBy + ')'));",
    "      main.appendChild(pills);",
    "      row.appendChild(main);",
    "      const buyBtn = el('button', 'green sm', 'Bought'); buyBtn.type = 'button';",
    "      buyBtn.onclick = function () {",
    "        const store = (item.stores && item.stores[0]) || 'General';",
    "        mutate('/api/items/' + item.id + '/buy', 'POST', { store: store }, function () { item.bought = true; });",
    "      };",
    "      row.appendChild(buyBtn);",
    "      box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function renderHistory() {",
    "    const box = document.getElementById('historyList'); box.innerHTML = '';",
    "    const hist = state.history || [];",
    "    if (!hist.length) { box.appendChild(el('div', 'empty', 'No purchases yet.')); return; }",
    "    hist.forEach(function (h) {",
    "      const row = el('div', 'item-row'); const main = el('div', 'item-main');",
    "      main.appendChild(el('strong', null, h.name + (h.variant ? ' (' + h.variant + ')' : '')));",
    "      main.appendChild(el('div', 'muted-sm', 'By ' + (h.boughtBy || 'Family') + ' • ' + (h.store || 'General') + ' • ' + fmtTime(h.boughtAt)));",
    "      row.appendChild(main); box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function renderAll() {",
    "    document.getElementById('authGate').style.display = 'none';",
    "    document.getElementById('appShell').style.display = 'block';",
    "    if (state.user) document.getElementById('userPill').textContent = '👤 ' + state.user.username;",
    "    document.getElementById('view_shopping').style.display = activeTab === 'shopping' ? 'block' : 'none';",
    "    document.getElementById('view_history').style.display = activeTab === 'history' ? 'block' : 'none';",
    "    document.getElementById('tab_shopping').className = 'tab' + (activeTab === 'shopping' ? ' active' : '');",
    "    document.getElementById('tab_history').className = 'tab' + (activeTab === 'history' ? ' active' : '');",
    "    renderListsBar(); renderCheckboxes(); renderCatalogSuggestions(); renderItems(); renderHistory(); renderBulkBar(); updateSyncStatus();",
    "  }",
    "",
    "  document.getElementById('itemImage').onchange = function (e) {",
    "    const file = e.target.files && e.target.files[0]; if (!file) { pendingImageData = ''; return; }",
    "    const reader = new FileReader();",
    "    reader.onload = function () {",
    "      const img = new Image();",
    "      img.onload = function () {",
    "        const max = 280; const scale = Math.min(1, max / Math.max(img.width || 1, img.height || 1));",
    "        const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(img.width * scale)); cv.height = Math.max(1, Math.round(img.height * scale));",
    "        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);",
    "        pendingImageData = cv.toDataURL('image/jpeg', 0.72);",
    "        document.getElementById('imgPreviewName').textContent = 'Photo attached';",
    "      };",
    "      img.src = reader.result;",
    "    };",
    "    reader.readAsDataURL(file);",
    "  };",
    "",
    "  document.getElementById('itemName').oninput = renderCatalogSuggestions;",
    "",
    "  document.getElementById('addItemForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const name = document.getElementById('itemName').value.trim(); if (!name) return;",
    "    const stores = Array.from(document.querySelectorAll('#storeCheckboxes input:checked')).map(function (c) { return c.value; });",
    "    const tags = Array.from(document.querySelectorAll('#tagCheckboxes input:checked')).map(function (c) { return c.value; });",
    "    const saleRaw = document.getElementById('itemSale').value.trim();",
    "    const salePrice = saleRaw === '' ? null : Number(saleRaw);",
    "    const payload = {",
    "      listId: activeListId || 'list-main',",
    "      name: name,",
    "      variant: document.getElementById('itemVariant').value.trim(),",
    "      stores: stores,",
    "      tags: tags,",
    "      salePrice: salePrice,",
    "      imageData: pendingImageData",
    "    };",
    "    await mutate('/api/items', 'POST', payload, function () {",
    "      state.items.unshift(Object.assign({ id: 'tmp_' + Date.now(), bought: false, onSale: salePrice !== null }, payload));",
    "    });",
    "    ['itemName', 'itemVariant', 'itemSale'].forEach(function (id) { document.getElementById(id).value = ''; });",
    "    document.getElementById('itemImage').value = ''; pendingImageData = ''; document.getElementById('imgPreviewName').textContent = '';",
    "  };",
    "",
    "  document.getElementById('createListBtn').onclick = async function () {",
    "    const inp = document.getElementById('newListName'); const name = inp.value.trim(); if (!name) return;",
    "    const d = await mutate('/api/lists', 'POST', { name: name });",
    "    if (d && d.snapshot && d.snapshot.lists) activeListId = d.snapshot.lists[d.snapshot.lists.length - 1].id;",
    "    inp.value = '';",
    "  };",
    "",
    "  document.getElementById('bulkApplyBtn').onclick = async function () {",
    "    const ids = Array.from(selectedIds); if (!ids.length) return;",
    "    const addStore = document.getElementById('bulkStoreSelect').value;",
    "    const addTag = document.getElementById('bulkTagSelect').value;",
    "    const customTag = document.getElementById('bulkCustomTag').value.trim();",
    "    const tags = [addTag, customTag].filter(Boolean);",
    "    if (!addStore && !tags.length) return toast('Pick a shop or tag');",
    "    await mutate('/api/items/bulk', 'POST', { ids: ids, addStores: addStore ? [addStore] : [], addTags: tags });",
    "    document.getElementById('bulkCustomTag').value = ''; selectedIds.clear();",
    "  };",
    "  document.getElementById('bulkBuyBtn').onclick = async function () {",
    "    const ids = Array.from(selectedIds); if (!ids.length) return;",
    "    await mutate('/api/items/bulk', 'POST', { ids: ids, markBought: true });",
    "    selectedIds.clear();",
    "  };",
    "  document.getElementById('bulkClearBtn').onclick = function () { selectedIds.clear(); renderBulkBar(); renderItems(); };",
    "",
    "  document.getElementById('setupForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const d = await api('/api/auth/setup', 'POST', { username: document.getElementById('setupUser').value.trim(), pin: document.getElementById('setupPin').value.trim() });",
    "    if (d && d.ok) { token = d.token; localStorage.setItem(TOKEN_KEY, token); state = d.snapshot; activeListId = state.lists[0].id; saveCache(); startAutoSync(); renderAll(); } else toast(d.error || 'Setup failed');",
    "  };",
    "  document.getElementById('loginForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const d = await api('/api/auth/login', 'POST', { username: document.getElementById('loginUser').value.trim(), pin: document.getElementById('loginPin').value.trim() });",
    "    if (d && d.ok) { token = d.token; localStorage.setItem(TOKEN_KEY, token); state = d.snapshot; activeListId = state.lists[0].id; saveCache(); startAutoSync(); renderAll(); } else toast(d.error || 'Invalid PIN');",
    "  };",
    "  document.getElementById('syncBtn').onclick = function () { flushQueue().then(function () { refreshState(true); }); };",
    "  document.getElementById('lockBtn').onclick = function () { localStorage.removeItem(TOKEN_KEY); token = ''; showAuth(false); };",
    "  document.getElementById('tab_shopping').onclick = function () { activeTab = 'shopping'; renderAll(); };",
    "  document.getElementById('tab_history').onclick = function () { activeTab = 'history'; renderAll(); };",
    "  window.addEventListener('online', function () { updateSyncStatus(); flushQueue(); });",
    "  window.addEventListener('offline', function () { updateSyncStatus(); });",
    "",
    "  (async function boot() {",
    "    loadCache(); updateSyncStatus();",
    "    const saved = localStorage.getItem(TOKEN_KEY) || '';",
    "    if (saved) {",
    "      token = saved;",
    "      try { const d = await api('/api/state'); if (d && d.ok) { state = d.snapshot; activeListId = state.lists[0].id; saveCache(); startAutoSync(); flushQueue(); renderAll(); return; } } catch (e) {}",
    "      if (state.items && state.items.length) { activeListId = activeListId || (state.lists[0] && state.lists[0].id) || 'list-main'; renderAll(); return; }",
    "    }",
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
    :root { --bg:#0b1110; --surface:#131c1a; --surface2:#1b2724; --border:rgba(255,255,255,0.12); --text:#f3f7f5; --muted:#95a7a1; --mint:#34d399; --gold:#fbbf24; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:ui-sans-serif,system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); }
    header { position:sticky; top:0; z-index:10; backdrop-filter:blur(12px); background:rgba(11,17,16,0.92); border-bottom:1px solid var(--border); padding:12px 18px; display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; }
    .brand { display:flex; align-items:center; gap:10px; font-weight:800; font-size:17px; }
    .brand img { width:30px; height:30px; border-radius:8px; }
    .sync-meta { display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-size:12px; color:var(--muted); }
    .pill { padding:4px 10px; border-radius:999px; background:var(--surface2); border:1px solid var(--border); font-weight:700; color:var(--text); }
    .pill.ok { color:var(--mint); border-color:rgba(52,211,153,0.4); }
    .pill.warn { color:var(--gold); border-color:rgba(251,191,36,0.45); }
    .wrap { max-width:1000px; margin:0 auto; padding:18px 16px 64px; }
    .gate { min-height:100vh; display:flex; align-items:center; justify-content:center; padding:16px; }
    .auth-card { background:var(--surface); border:1px solid var(--border); border-radius:20px; padding:22px; width:100%; max-width:390px; }
    .panel { background:var(--surface); border:1px solid var(--border); border-radius:18px; padding:15px; margin-bottom:14px; }
    .lists-bar { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-bottom:12px; }
    .list-pill { background:var(--surface2); color:var(--muted); border:1px solid var(--border); border-radius:999px; padding:6px 13px; font:inherit; font-size:12.5px; font-weight:700; cursor:pointer; }
    .list-pill.active { background:var(--mint); color:#05261b; border-color:transparent; }
    .quick-row { display:grid; grid-template-columns:2fr 1.2fr 0.8fr auto; gap:8px; }
    @media (max-width:720px) { .quick-row { grid-template-columns:1fr 1fr; } }
    input, select, button { font:inherit; border-radius:11px; border:1px solid var(--border); background:#0d1413; color:var(--text); padding:9px 12px; font-size:13px; }
    button { cursor:pointer; font-weight:700; background:var(--mint); color:#05261b; border:none; }
    button.ghost { background:var(--surface2); color:var(--text); border:1px solid var(--border); }
    button.green { background:#10b981; color:#042419; }
    button.sm { padding:5px 10px; font-size:12px; }
    .opt-grid { display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-top:10px; }
    .mini-check { display:inline-flex; gap:5px; align-items:center; padding:5px 10px; border-radius:999px; background:var(--surface2); font-size:12px; cursor:pointer; }
    .chips { display:flex; gap:6px; flex-wrap:wrap; margin-top:10px; }
    .chip { background:var(--surface2); color:var(--text); border:1px solid var(--border); border-radius:999px; padding:4px 10px; font-size:11.5px; }
    .bulk-bar { display:none; gap:8px; flex-wrap:wrap; align-items:center; background:rgba(52,211,153,0.12); border:1px solid rgba(52,211,153,0.4); border-radius:14px; padding:10px 14px; margin-bottom:12px; }
    .item-row { display:flex; gap:10px; align-items:center; padding:10px 0; border-top:1px solid rgba(255,255,255,0.08); }
    .item-row:first-child { border-top:none; }
    .thumb { width:44px; height:44px; border-radius:10px; object-fit:cover; border:1px solid var(--border); flex-shrink:0; }
    .item-main { flex:1; min-width:0; }
    .item-top, .pills { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }
    .pills { margin-top:4px; }
    .variant-pill, .tag-pill { font-size:11px; padding:2px 8px; border-radius:999px; background:var(--surface2); color:var(--muted); }
    .tag-pill.store { color:var(--mint); }
    .sale-pill { font-size:11px; padding:2px 8px; border-radius:999px; background:rgba(251,191,36,0.2); color:var(--gold); font-weight:800; }
    .muted-sm, .empty { font-size:11.5px; color:var(--muted); }
    .tab { background:var(--surface2); color:var(--muted); border:1px solid var(--border); border-radius:999px; padding:6px 12px; font-size:12.5px; }
    .tab.active { background:var(--gold); color:#111827; border-color:transparent; }
    .toast { position:fixed; right:16px; bottom:16px; background:var(--surface2); border:1px solid var(--mint); border-radius:12px; padding:10px 14px; font-weight:700; opacity:0; transition:opacity 0.2s; pointer-events:none; }
    .toast.show { opacity:1; }
  </style>
</head>
<body>
  <div id="authGate" class="gate">
    <div id="setupCard" class="auth-card" style="display:none">
      <h2 style="margin:0 0 6px">Set Up Sedhai Ledger</h2>
      <form id="setupForm" style="display:grid;gap:10px">
        <input id="setupUser" required placeholder="Username" maxlength="24" />
        <input id="setupPin" type="password" inputmode="numeric" required placeholder="PIN (4–8 digits)" minlength="4" maxlength="8" />
        <button type="submit">Create &amp; Enter</button>
      </form>
    </div>
    <div id="loginCard" class="auth-card" style="display:none">
      <h2 style="margin:0 0 6px">PIN Login</h2>
      <form id="loginForm" style="display:grid;gap:10px">
        <input id="loginUser" required placeholder="Username" maxlength="24" />
        <input id="loginPin" type="password" inputmode="numeric" required placeholder="PIN" minlength="4" maxlength="8" />
        <button type="submit">Unlock &amp; Sync</button>
      </form>
    </div>
  </div>

  <div id="appShell" style="display:none">
    <header>
      <div class="brand">
        <img src="/assets/icon.svg" alt="Sedhai Ledger" />
        <span>Sedhai Ledger</span>
      </div>
      <div class="sync-meta">
        <span id="syncStatusPill" class="pill ok">Synced</span>
        <span id="lastSyncTime">Last sync: —</span>
        <span id="userPill" class="pill"></span>
        <button id="tab_shopping" type="button" class="tab active">Lists</button>
        <button id="tab_history" type="button" class="tab">History</button>
        <button id="syncBtn" type="button" class="ghost sm">Sync</button>
        <button id="lockBtn" type="button" class="ghost sm">Lock</button>
      </div>
    </header>

    <main class="wrap">
      <section id="view_shopping">
        <div class="lists-bar">
          <div id="listsBar" class="lists-bar" style="margin:0"></div>
          <input id="newListName" placeholder="New list name…" style="width:160px" />
          <button id="createListBtn" type="button" class="ghost sm">+ List</button>
        </div>

        <form id="addItemForm" class="panel">
          <div class="quick-row">
            <input id="itemName" placeholder="Item name (required)" required />
            <input id="itemVariant" placeholder="Variant (optional, e.g. 1L)" />
            <input id="itemSale" type="number" step="0.01" min="0" placeholder="Sale $ (opt)" />
            <button type="submit">Add</button>
          </div>
          <div id="catalogChips" class="chips"></div>
          <div class="opt-grid">
            <div id="storeCheckboxes" class="opt-grid" style="margin:0"></div>
            <div id="tagCheckboxes" class="opt-grid" style="margin:0"></div>
            <label class="ghost sm" style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
              📷 Image <input id="itemImage" type="file" accept="image/*" capture="environment" style="display:none" />
            </label>
            <span id="imgPreviewName" class="muted-sm"></span>
          </div>
        </form>

        <div id="bulkBar" class="bulk-bar">
          <strong id="bulkCount">0 selected</strong>
          <select id="bulkStoreSelect"></select>
          <select id="bulkTagSelect"></select>
          <input id="bulkCustomTag" placeholder="New tag…" style="width:120px" />
          <button id="bulkApplyBtn" type="button" class="sm">Apply</button>
          <button id="bulkBuyBtn" type="button" class="green sm">Mark Bought</button>
          <button id="bulkClearBtn" type="button" class="ghost sm">Clear</button>
        </div>

        <div id="itemsList" class="panel"></div>
      </section>

      <section id="view_history" style="display:none">
        <div id="historyList" class="panel"></div>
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

  if (req.method === "GET" && url.pathname === "/health") return sendJson(res, 200, { ok: true, service: "sedhai-ledger", version: APP_VERSION });
  if (req.method === "GET" && (url.pathname === "/assets/icon.svg" || url.pathname === "/favicon.ico")) return serveIcon(res, ["icon.svg", "logo.png"]);
  if (req.method === "GET" && url.pathname === "/manifest.webmanifest") {
    res.writeHead(200, { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-cache" });
    return res.end(PWA_MANIFEST);
  }
  if (req.method === "GET" && url.pathname === "/sw.js") {
    res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-cache", "Service-Worker-Allowed": "/" });
    return res.end(SERVICE_WORKER);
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
    ledger.users.push(user);
    ledger.sessions[token] = { userId: user.id, createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() };
    saveLedger();
    return sendJson(res, 200, { ok: true, token, snapshot: snapshot(user) });
  }

  if (req.method === "POST" && url.pathname === "/api/auth/login") {
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const user = ledger.users.find((u) => u.username.toLowerCase() === String(body.username || "").trim().toLowerCase());
    if (!user || !verifyPin(String(body.pin || "").trim(), user.pinHash)) return sendJson(res, 401, { ok: false, error: "Invalid PIN." });
    const token = crypto.randomBytes(24).toString("hex");
    ledger.sessions[token] = { userId: user.id, createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() };
    saveLedger();
    return sendJson(res, 200, { ok: true, token, snapshot: snapshot(user) });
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

  if (req.method === "POST" && url.pathname === "/api/lists") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const name = String(body.name || "").trim().slice(0, 40);
    if (!name) return sendJson(res, 400, { ok: false, error: "List name required." });
    ledger.lists.push({ id: `list-${crypto.randomUUID().slice(0, 6)}`, name });
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  if (req.method === "POST" && url.pathname === "/api/items") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const name = String(body.name || "").trim().slice(0, 80);
    if (!name) return sendJson(res, 400, { ok: false, error: "Name required." });
    const listId = String(body.listId || (ledger.lists[0] && ledger.lists[0].id) || "list-main");
    const variant = String(body.variant || "").trim().slice(0, 60);
    const stores = normalizeList(body.stores);
    const tags = normalizeList(body.tags);
    stores.forEach((s) => { if (!ledger.stores.some((e) => e.toLowerCase() === s.toLowerCase())) ledger.stores.push(s); });
    tags.forEach((t) => { if (!ledger.tags.some((e) => e.toLowerCase() === t.toLowerCase())) ledger.tags.push(t); });
    const salePrice = body.salePrice === null || body.salePrice === "" || Number.isNaN(Number(body.salePrice)) ? null : Number(body.salePrice);
    const item = {
      id: crypto.randomUUID().slice(0, 8),
      listId,
      name,
      variant,
      stores,
      tags,
      qty: String(body.qty || "").trim().slice(0, 20),
      regularPrice: null,
      salePrice,
      onSale: salePrice !== null,
      note: String(body.note || "").trim().slice(0, 140),
      imageData: sanitizeImageData(body.imageData),
      bought: false,
      lastBoughtAt: null,
      lastBoughtStore: null,
      lastBoughtBy: null
    };
    ledger.items.unshift(item);
    upsertCatalogEntry(name, variant, stores, tags);
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  if (req.method === "POST" && url.pathname === "/api/items/bulk") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const ids = new Set(Array.isArray(body.ids) ? body.ids.map(String) : []);
    const addStores = normalizeList(body.addStores);
    const addTags = normalizeList(body.addTags);
    addStores.forEach((s) => { if (!ledger.stores.some((e) => e.toLowerCase() === s.toLowerCase())) ledger.stores.push(s); });
    addTags.forEach((t) => { if (!ledger.tags.some((e) => e.toLowerCase() === t.toLowerCase())) ledger.tags.push(t); });
    const now = new Date().toISOString();

    ledger.items.forEach((item) => {
      if (!ids.has(item.id)) return;
      if (addStores.length) item.stores = normalizeList((item.stores || []).concat(addStores));
      if (addTags.length) item.tags = normalizeList((item.tags || []).concat(addTags));
      if (body.markBought && !item.bought) {
        const st = (item.stores && item.stores[0]) || "General";
        item.bought = true; item.lastBoughtAt = now; item.lastBoughtStore = st; item.lastBoughtBy = user.username;
        ledger.history.unshift({
          id: crypto.randomUUID().slice(0, 8), itemId: item.id, name: item.name, variant: item.variant || "",
          stores: item.stores, store: st, salePrice: item.onSale ? item.salePrice : null, boughtBy: user.username, boughtAt: now
        });
      }
    });
    ledger.history = ledger.history.slice(0, 300);
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  const buyMatch = url.pathname.match(/^\/api\/items\/([a-zA-Z0-9-]+)\/buy$/);
  if (req.method === "POST" && buyMatch) {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    const item = ledger.items.find((x) => x.id === buyMatch[1]);
    if (!item) return sendJson(res, 404, { ok: false, error: "Not found" });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const now = new Date().toISOString();
    const store = String(body.store || (item.stores && item.stores[0]) || "General");
    item.bought = true; item.lastBoughtAt = now; item.lastBoughtStore = store; item.lastBoughtBy = user.username;
    ledger.history.unshift({
      id: crypto.randomUUID().slice(0, 8), itemId: item.id, name: item.name, variant: item.variant || "",
      stores: item.stores, store, salePrice: item.onSale ? item.salePrice : null, boughtBy: user.username, boughtAt: now
    });
    ledger.history = ledger.history.slice(0, 300);
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(CACHED_HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Ledger (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});