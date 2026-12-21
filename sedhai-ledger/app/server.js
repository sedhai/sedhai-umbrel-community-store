"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v1.1.0";
const PORT = Number(process.env.PORT || 3855);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "assets");
const LEDGER_FILE = path.join(DATA_DIR, "ledger.json");
const MAX_BODY_BYTES = 128 * 1024;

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
    stores: ["Woolworths", "Coles", "Aldi", "Costco", "Chemist"],
    items: [
      {
        id: "seed-1",
        name: "Olive Oil (1L)",
        stores: ["Woolworths", "Coles"],
        qty: "1",
        regularPrice: 18,
        salePrice: 12.5,
        onSale: true,
        note: "Look for cold-pressed",
        bought: false,
        lastBoughtAt: null,
        lastBoughtStore: null,
        lastBoughtBy: null
      }
    ],
    history: [],
    notes: [
      {
        id: "note-1",
        title: "Weekend Errands",
        body: "Check pantry before heading out; buy sale olive oil at whichever supermarket is on the way.",
        pinned: true,
        updatedAt: new Date().toISOString()
      }
    ]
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
        stores: Array.isArray(parsed.stores) && parsed.stores.length ? parsed.stores : base.stores,
        items: Array.isArray(parsed.items) ? parsed.items : [],
        history: Array.isArray(parsed.history) ? parsed.history : [],
        notes: Array.isArray(parsed.notes) ? parsed.notes : []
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
  try {
    fs.writeFileSync(LEDGER_FILE, JSON.stringify(ledger, null, 2));
  } catch (err) {
    console.error("Failed saving ledger:", err.message);
  }
}

function broadcastSync() {
  const frame = `event: sync\ndata: ${JSON.stringify({ version: ledger.version })}\n\n`;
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
    const key = String(h.name || "").trim().toLowerCase();
    if (!key) return;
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
      avgDays = Math.max(1, Math.round(gap / (list.length - 1) / (1000 * 60 * 60 * 24)));
    }
    out[key] = {
      count: list.length,
      avgDays,
      lastBoughtAt: last.boughtAt,
      lastBoughtBy: last.boughtBy || "Family",
      lastStore: last.store || "General",
      prevBoughtAt: prev ? prev.boughtAt : null,
      prevBoughtBy: prev ? prev.boughtBy || "Family" : null,
      estNextAt: avgDays
        ? new Date(new Date(last.boughtAt).getTime() + avgDays * 86400000).toISOString()
        : null
    };
  });
  return out;
}

function snapshot(user) {
  return {
    version: ledger.version,
    user: { id: user.id, username: user.username, role: user.role },
    users: ledger.users.map((u) => ({ id: u.id, username: u.username, role: u.role })),
    stores: ledger.stores,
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

function normalizeStores(stores) {
  const arr = Array.isArray(stores) ? stores : String(stores || "").split(",");
  const cleaned = Array.from(new Set(arr.map((s) => String(s || "").trim().slice(0, 32)).filter(Boolean)));
  return cleaned.length ? cleaned : ["General"];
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
  "const CACHE = 'sedhai-ledger-v1_1';",
  "self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/manifest.webmanifest', '/assets/icon.svg']))));",
  "self.addEventListener('fetch', (e) => {",
  "  if (e.request.method !== 'GET') return;",
  "  const u = new URL(e.request.url);",
  "  if (u.pathname.startsWith('/api/')) return;",
  "  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));",
  "});"
].join("\n");

function buildClientHtml() {
  const clientScript = [
    "(function () {",
    "  'use strict';",
    "  const TOKEN_KEY = 'sedhai_ledger_token';",
    "  const CACHE_KEY = 'sedhai_ledger_cache_v1_1';",
    "  let token = '';",
    "  let state = { stores: [], items: [], history: [], notes: [], cadence: {}, users: [], user: null };",
    "  let activeStoreFilter = 'ALL';",
    "  let activeTab = 'shopping';",
    "  let es = null;",
    "  let poll = null;",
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
    "  function fmtDate(iso) {",
    "    if (!iso) return 'Never';",
    "    const d = new Date(iso);",
    "    if (Number.isNaN(d.getTime())) return String(iso);",
    "    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });",
    "  }",
    "  function toast(msg) {",
    "    const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('show');",
    "    clearTimeout(t._t); t._t = setTimeout(function () { t.classList.remove('show'); }, 2200);",
    "  }",
    "  async function api(url, method, body) {",
    "    const headers = { 'Content-Type': 'application/json' };",
    "    if (token) headers['x-session-token'] = token;",
    "    const r = await fetch(url, { method: method || 'GET', headers: headers, body: body ? JSON.stringify(body) : undefined });",
    "    return r.json();",
    "  }",
    "  function saveCache() { try { localStorage.setItem(CACHE_KEY, JSON.stringify(state)); } catch (e) {} }",
    "  function loadCache() { try { const r = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (r && Array.isArray(r.items)) state = r; } catch (e) {} }",
    "",
    "  function startAutoSync() {",
    "    if (es) { try { es.close(); } catch (e) {} es = null; }",
    "    clearInterval(poll);",
    "    if (!token) return;",
    "    if (window.EventSource) {",
    "      es = new EventSource('/api/stream?token=' + encodeURIComponent(token));",
    "      es.addEventListener('sync', function () { refreshState(false); });",
    "      es.onerror = function () { document.getElementById('syncPill').textContent = 'Reconnecting…'; };",
    "    }",
    "    poll = setInterval(function () { refreshState(false); }, 15000);",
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
    "      if (d && d.ok) { state = d.snapshot; saveCache(); document.getElementById('syncPill').textContent = 'Auto-Synced'; renderAll(); if (showToast) toast('Synced'); }",
    "      else if (d && d.unauthorized) showAuth(false);",
    "    } catch (e) { loadCache(); document.getElementById('syncPill').textContent = 'Offline Cache'; renderAll(); }",
    "  }",
    "",
    "  function renderStoreCheckboxes() {",
    "    const box = document.getElementById('storeCheckboxes'); box.innerHTML = '';",
    "    (state.stores || []).forEach(function (st, i) {",
    "      const lbl = el('label', 'store-check'); const cb = document.createElement('input');",
    "      cb.type = 'checkbox'; cb.value = st; if (i === 0) cb.checked = true;",
    "      lbl.appendChild(cb); lbl.appendChild(el('span', null, st)); box.appendChild(lbl);",
    "    });",
    "  }",
    "",
    "  function renderFilterChips() {",
    "    const box = document.getElementById('filterChips'); box.innerHTML = '';",
    "    const open = (state.items || []).filter(function (x) { return !x.bought; });",
    "    const allChip = el('button', 'chip' + (activeStoreFilter === 'ALL' ? ' active' : ''), 'All Stores (' + open.length + ')');",
    "    allChip.type = 'button'; allChip.onclick = function () { activeStoreFilter = 'ALL'; renderFilterChips(); renderShoppingGroups(); };",
    "    box.appendChild(allChip);",
    "    (state.stores || []).forEach(function (st) {",
    "      const c = open.filter(function (x) { return (x.stores || []).indexOf(st) >= 0; }).length;",
    "      const chip = el('button', 'chip' + (activeStoreFilter === st ? ' active' : ''), st + (c ? ' (' + c + ')' : ''));",
    "      chip.type = 'button'; chip.onclick = function () { activeStoreFilter = st; renderFilterChips(); renderShoppingGroups(); };",
    "      box.appendChild(chip);",
    "    });",
    "  }",
    "",
    "  function renderShoppingGroups() {",
    "    const box = document.getElementById('shoppingGroups'); box.innerHTML = '';",
    "    const open = (state.items || []).filter(function (x) { return !x.bought; });",
    "    const cadence = state.cadence || {};",
    "    const storesToShow = activeStoreFilter === 'ALL' ? (state.stores || []) : [activeStoreFilter];",
    "    let any = false;",
    "    storesToShow.forEach(function (st) {",
    "      const matching = open.filter(function (x) { return (x.stores || []).indexOf(st) >= 0; });",
    "      if (!matching.length && activeStoreFilter === 'ALL') return;",
    "      any = true;",
    "      const card = el('section', 'group-card');",
    "      const head = el('div', 'group-head'); head.appendChild(el('h3', null, st)); head.appendChild(el('span', 'count-pill', matching.length + ' items')); card.appendChild(head);",
    "      matching.forEach(function (item) {",
    "        const row = el('div', 'item-row'); const left = el('div', 'item-main');",
    "        const tr = el('div', 'item-title-row'); tr.appendChild(el('strong', null, item.name));",
    "        if (item.qty) tr.appendChild(el('span', 'meta-tag', '×' + item.qty));",
    "        if (item.onSale && item.salePrice != null) tr.appendChild(el('span', 'sale-tag', 'SALE ' + fmtMoney(item.salePrice)));",
    "        else if (item.regularPrice) tr.appendChild(el('span', 'meta-tag', fmtMoney(item.regularPrice)));",
    "        left.appendChild(tr);",
    "        const tags = el('div', 'tags-line');",
    "        (item.stores || []).forEach(function (s) { tags.appendChild(el('span', 'store-pill' + (s === st ? ' primary' : ''), s)); });",
    "        const c = cadence[String(item.name || '').toLowerCase()];",
    "        if (c) {",
    "          tags.appendChild(el('span', 'history-hint', 'Last: ' + fmtDate(c.lastBoughtAt) + ' by ' + c.lastBoughtBy + (c.prevBoughtAt ? (' • Prev: ' + fmtDate(c.prevBoughtAt)) : '') + (c.avgDays ? (' • ~' + c.avgDays + 'd') : '')));",
    "        }",
    "        if (item.note) tags.appendChild(el('span', 'note-hint', item.note));",
    "        left.appendChild(tags);",
    "        const actions = el('div', 'item-actions');",
    "        const saleBtn = el('button', 'ghost sm', item.onSale ? 'Edit Sale' : '+ Sale'); saleBtn.type = 'button';",
    "        saleBtn.onclick = async function () {",
    "          const v = window.prompt('Sale price (blank to clear):', item.salePrice || ''); if (v === null) return;",
    "          const num = v.trim() === '' ? null : Number(v.trim());",
    "          const d = await api('/api/items/' + item.id, 'PATCH', { salePrice: num, onSale: num !== null && !Number.isNaN(num) });",
    "          if (d && d.ok) { state = d.snapshot; saveCache(); renderAll(); }",
    "        };",
    "        const buyBtn = el('button', 'buy-btn sm', 'Bought'); buyBtn.type = 'button';",
    "        buyBtn.onclick = async function () {",
    "          const d = await api('/api/items/' + item.id + '/buy', 'POST', { store: st });",
    "          if (d && d.ok) { state = d.snapshot; saveCache(); renderAll(); toast('Logged by ' + state.user.username); }",
    "        };",
    "        const delBtn = el('button', 'ghost sm danger-text', '×'); delBtn.type = 'button';",
    "        delBtn.onclick = async function () { const d = await api('/api/items/' + item.id, 'DELETE'); if (d && d.ok) { state = d.snapshot; saveCache(); renderAll(); } };",
    "        actions.appendChild(saleBtn); actions.appendChild(buyBtn); actions.appendChild(delBtn);",
    "        row.appendChild(left); row.appendChild(actions); card.appendChild(row);",
    "      });",
    "      box.appendChild(card);",
    "    });",
    "    if (!any) box.appendChild(el('div', 'empty-card', 'No items waiting. Add one above or re-add from Cadence.'));",
    "  }",
    "",
    "  function renderHistory() {",
    "    const box = document.getElementById('historyList'); box.innerHTML = '';",
    "    const hist = state.history || [];",
    "    if (!hist.length) { box.appendChild(el('div', 'empty-card', 'No purchases logged yet.')); return; }",
    "    hist.forEach(function (h) {",
    "      const row = el('div', 'history-row'); const left = el('div');",
    "      left.appendChild(el('strong', null, h.name));",
    "      left.appendChild(el('div', 'muted-sm', 'Bought by ' + (h.boughtBy || 'Family') + ' at ' + (h.store || 'General') + ' on ' + fmtDate(h.boughtAt) + (h.salePrice ? (' • Sale ' + fmtMoney(h.salePrice)) : '')));",
    "      const reBtn = el('button', 'ghost sm', 'Re-add'); reBtn.type = 'button';",
    "      reBtn.onclick = async function () {",
    "        const d = await api('/api/items', 'POST', { name: h.name, stores: h.stores || [h.store || 'General'], regularPrice: h.regularPrice || null });",
    "        if (d && d.ok) { state = d.snapshot; saveCache(); activeTab = 'shopping'; renderAll(); }",
    "      };",
    "      row.appendChild(left); row.appendChild(reBtn); box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function renderCadence() {",
    "    const box = document.getElementById('cadenceList'); box.innerHTML = '';",
    "    const cad = state.cadence || {}; const keys = Object.keys(cad);",
    "    if (!keys.length) { box.appendChild(el('div', 'empty-card', 'Buy items to track repurchase intervals.')); return; }",
    "    keys.forEach(function (k) {",
    "      const c = cad[k]; const row = el('div', 'history-row'); const left = el('div');",
    "      left.appendChild(el('strong', null, k + ' (' + c.count + '×)'));",
    "      left.appendChild(el('div', 'muted-sm', 'Last: ' + fmtDate(c.lastBoughtAt) + ' (' + c.lastBoughtBy + ')' + (c.prevBoughtAt ? (' • Older: ' + fmtDate(c.prevBoughtAt)) : '') + (c.avgDays ? (' • Cycle: ~' + c.avgDays + 'd • Next ~' + fmtDate(c.estNextAt)) : '')));",
    "      const reBtn = el('button', 'buy-btn sm', 'Add to List'); reBtn.type = 'button';",
    "      reBtn.onclick = async function () {",
    "        const d = await api('/api/items', 'POST', { name: k, stores: [c.lastStore || 'General'] });",
    "        if (d && d.ok) { state = d.snapshot; saveCache(); activeTab = 'shopping'; renderAll(); }",
    "      };",
    "      row.appendChild(left); row.appendChild(reBtn); box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function renderNotes() {",
    "    const box = document.getElementById('notesList'); box.innerHTML = '';",
    "    (state.notes || []).forEach(function (n) {",
    "      const card = el('article', 'note-card' + (n.pinned ? ' pinned' : ''));",
    "      const top = el('div', 'note-top'); top.appendChild(el('h4', null, (n.pinned ? '📌 ' : '') + n.title));",
    "      const right = el('div', 'note-actions');",
    "      const pinBtn = el('button', 'ghost sm', n.pinned ? 'Unpin' : 'Pin'); pinBtn.type = 'button';",
    "      pinBtn.onclick = async function () { const d = await api('/api/notes/' + n.id, 'PATCH', { pinned: !n.pinned }); if (d && d.ok) { state = d.snapshot; saveCache(); renderNotes(); } };",
    "      const delBtn = el('button', 'ghost sm danger-text', 'Delete'); delBtn.type = 'button';",
    "      delBtn.onclick = async function () { const d = await api('/api/notes/' + n.id, 'DELETE'); if (d && d.ok) { state = d.snapshot; saveCache(); renderNotes(); } };",
    "      right.appendChild(pinBtn); right.appendChild(delBtn); top.appendChild(right);",
    "      card.appendChild(top); card.appendChild(el('p', 'note-body', n.body)); card.appendChild(el('div', 'muted-sm', 'Updated ' + fmtDate(n.updatedAt)));",
    "      box.appendChild(card);",
    "    });",
    "  }",
    "",
    "  function renderUsers() {",
    "    const box = document.getElementById('usersList'); box.innerHTML = '';",
    "    (state.users || []).forEach(function (u) {",
    "      const row = el('div', 'history-row'); row.appendChild(el('strong', null, u.username)); row.appendChild(el('span', 'store-pill', u.role)); box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function renderAll() {",
    "    document.getElementById('authGate').style.display = 'none';",
    "    document.getElementById('appShell').style.display = 'block';",
    "    if (state.user) document.getElementById('activeUserPill').textContent = '👤 ' + state.user.username;",
    "    ['shopping', 'history', 'cadence', 'notes', 'users'].forEach(function (t) {",
    "      document.getElementById('view_' + t).style.display = activeTab === t ? 'block' : 'none';",
    "      document.getElementById('tab_' + t).className = 'nav-tab' + (activeTab === t ? ' active' : '');",
    "    });",
    "    renderStoreCheckboxes(); renderFilterChips(); renderShoppingGroups(); renderHistory(); renderCadence(); renderNotes(); renderUsers();",
    "  }",
    "",
    "  document.getElementById('setupForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const d = await api('/api/auth/setup', 'POST', { username: document.getElementById('setupUser').value.trim(), pin: document.getElementById('setupPin').value.trim() });",
    "    if (d && d.ok) { token = d.token; localStorage.setItem(TOKEN_KEY, token); state = d.snapshot; saveCache(); startAutoSync(); renderAll(); } else toast(d.error || 'Setup error');",
    "  };",
    "  document.getElementById('loginForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const d = await api('/api/auth/login', 'POST', { username: document.getElementById('loginUser').value.trim(), pin: document.getElementById('loginPin').value.trim() });",
    "    if (d && d.ok) { token = d.token; localStorage.setItem(TOKEN_KEY, token); state = d.snapshot; saveCache(); startAutoSync(); renderAll(); } else toast(d.error || 'Invalid PIN');",
    "  };",
    "  document.getElementById('addUserForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const d = await api('/api/users', 'POST', { username: document.getElementById('newUser').value.trim(), pin: document.getElementById('newPin').value.trim() });",
    "    if (d && d.ok) { state = d.snapshot; saveCache(); document.getElementById('newUser').value = ''; document.getElementById('newPin').value = ''; renderUsers(); toast('Member added'); } else toast(d.error || 'Error');",
    "  };",
    "  document.getElementById('itemForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const name = document.getElementById('itemName').value.trim(); if (!name) return;",
    "    const stores = Array.from(document.querySelectorAll('#storeCheckboxes input:checked')).map(function (c) { return c.value; });",
    "    const saleRaw = document.getElementById('itemSale').value.trim(); const regRaw = document.getElementById('itemRegular').value.trim();",
    "    const salePrice = saleRaw === '' ? null : Number(saleRaw);",
    "    const d = await api('/api/items', 'POST', { name: name, stores: stores, qty: document.getElementById('itemQty').value.trim(), regularPrice: regRaw === '' ? null : Number(regRaw), salePrice: salePrice, onSale: salePrice !== null && !Number.isNaN(salePrice), note: document.getElementById('itemNote').value.trim() });",
    "    if (d && d.ok) { state = d.snapshot; saveCache(); ['itemName','itemQty','itemRegular','itemSale','itemNote'].forEach(function (id) { document.getElementById(id).value = ''; }); renderAll(); }",
    "  };",
    "  document.getElementById('addStoreBtn').onclick = async function () {",
    "    const inp = document.getElementById('newStoreInput'); const name = inp.value.trim(); if (!name) return;",
    "    const d = await api('/api/stores', 'POST', { name: name });",
    "    if (d && d.ok) { state = d.snapshot; saveCache(); inp.value = ''; renderAll(); }",
    "  };",
    "  document.getElementById('noteForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const body = document.getElementById('noteBody').value.trim(); if (!body) return;",
    "    const d = await api('/api/notes', 'POST', { title: document.getElementById('noteTitle').value.trim() || 'Family Note', body: body });",
    "    if (d && d.ok) { state = d.snapshot; saveCache(); document.getElementById('noteTitle').value = ''; document.getElementById('noteBody').value = ''; renderNotes(); }",
    "  };",
    "  document.getElementById('lockBtn').onclick = function () { localStorage.removeItem(TOKEN_KEY); token = ''; showAuth(false); };",
    "  document.getElementById('syncBtn').onclick = function () { refreshState(true); };",
    "  ['shopping', 'history', 'cadence', 'notes', 'users'].forEach(function (t) { document.getElementById('tab_' + t).onclick = function () { activeTab = t; renderAll(); }; });",
    "",
    "  (async function boot() {",
    "    const status = await api('/api/auth/status');",
    "    const saved = localStorage.getItem(TOKEN_KEY) || '';",
    "    if (saved) {",
    "      token = saved;",
    "      const d = await api('/api/state');",
    "      if (d && d.ok) { state = d.snapshot; saveCache(); startAutoSync(); renderAll(); return; }",
    "      loadCache(); if (state.items && state.items.length) { renderAll(); return; }",
    "    }",
    "    showAuth(!(status && status.hasUsers));",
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
    :root { --bg:#0b1110; --surface:#131c1a; --surface-2:#1b2724; --border:rgba(255,255,255,0.11); --text:#f3f7f5; --muted:#95a7a1; --mint:#34d399; --gold:#fbbf24; --rose:#fb7185; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:ui-sans-serif,system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); }
    .gate { min-height:100vh; display:flex; align-items:center; justify-content:center; padding:16px; }
    .auth-card { background:var(--surface); border:1px solid var(--border); border-radius:20px; padding:22px; width:100%; max-width:400px; }
    header { position:sticky; top:0; z-index:10; backdrop-filter:blur(12px); background:rgba(11,17,16,0.92); border-bottom:1px solid var(--border); padding:12px 18px; display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; }
    .brand { display:flex; align-items:center; gap:10px; font-weight:800; font-size:18px; }
    .brand img { width:32px; height:32px; border-radius:8px; }
    .pill { font-size:12px; font-weight:700; padding:4px 10px; border-radius:999px; background:var(--surface-2); border:1px solid var(--border); color:var(--mint); }
    .nav-tabs { display:flex; gap:6px; flex-wrap:wrap; }
    .nav-tab { background:var(--surface-2); color:var(--muted); border:1px solid var(--border); border-radius:999px; padding:7px 13px; font:inherit; font-size:12.5px; font-weight:700; cursor:pointer; }
    .nav-tab.active { background:var(--mint); color:#05261b; border-color:transparent; }
    .wrap { max-width:980px; margin:0 auto; padding:18px 16px 64px; }
    .panel { background:var(--surface); border:1px solid var(--border); border-radius:18px; padding:16px; margin-bottom:14px; }
    .row-grid { display:grid; grid-template-columns:2fr 1fr 1fr 1fr; gap:8px; }
    @media (max-width:720px) { .row-grid { grid-template-columns:1fr 1fr; } }
    input, textarea, button { font:inherit; border-radius:11px; border:1px solid var(--border); background:#0d1413; color:var(--text); padding:9px 12px; font-size:13px; }
    button { cursor:pointer; font-weight:700; background:var(--mint); color:#05261b; border:none; }
    button.ghost { background:var(--surface-2); color:var(--text); border:1px solid var(--border); }
    button.buy-btn { background:#10b981; color:#042419; }
    button.sm { padding:5px 10px; font-size:12px; }
    .danger-text { color:var(--rose); }
    .store-checks { display:flex; gap:8px; flex-wrap:wrap; margin:10px 0; }
    .store-check { display:inline-flex; align-items:center; gap:6px; padding:6px 11px; border-radius:999px; background:var(--surface-2); border:1px solid var(--border); font-size:12.5px; cursor:pointer; }
    .store-bar { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:14px; }
    .chips { display:flex; gap:6px; flex-wrap:wrap; }
    .chip { background:var(--surface-2); color:var(--muted); border:1px solid var(--border); border-radius:999px; padding:6px 12px; font-size:12px; }
    .chip.active { background:rgba(52,211,153,0.18); color:var(--mint); border-color:var(--mint); }
    .group-card { background:var(--surface); border:1px solid var(--border); border-radius:18px; padding:14px 16px; margin-bottom:14px; }
    .group-head { display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; }
    .group-head h3 { margin:0; font-size:16px; }
    .count-pill { font-size:12px; color:var(--muted); }
    .item-row, .history-row { display:flex; justify-content:space-between; align-items:center; gap:12px; padding:10px 0; border-top:1px solid rgba(255,255,255,0.07); }
    .item-main { flex:1; min-width:0; }
    .item-title-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
    .meta-tag, .history-hint, .note-hint, .muted-sm, .empty-card { font-size:11.5px; color:var(--muted); }
    .sale-tag { font-size:11.5px; font-weight:800; padding:2px 8px; border-radius:999px; background:rgba(251,191,36,0.18); color:var(--gold); border:1px solid rgba(251,191,36,0.4); }
    .tags-line { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-top:5px; }
    .store-pill { font-size:11px; padding:2px 8px; border-radius:999px; background:var(--surface-2); color:var(--muted); }
    .store-pill.primary { color:var(--mint); border:1px solid rgba(52,211,153,0.35); }
    .item-actions, .note-actions { display:flex; gap:6px; flex-shrink:0; }
    .note-card { background:var(--surface); border:1px solid var(--border); border-radius:16px; padding:14px 16px; margin-bottom:12px; }
    .note-card.pinned { border-color:rgba(251,191,36,0.45); }
    .note-top { display:flex; justify-content:space-between; align-items:center; gap:8px; }
    .note-top h4 { margin:0; font-size:15px; }
    .note-body { margin:8px 0; line-height:1.45; white-space:pre-wrap; }
    .toast { position:fixed; right:16px; bottom:16px; background:var(--surface-2); border:1px solid var(--mint); border-radius:12px; padding:10px 14px; font-weight:700; opacity:0; transition:opacity 0.2s; pointer-events:none; }
    .toast.show { opacity:1; }
  </style>
</head>
<body>
  <div id="authGate" class="gate">
    <div id="setupCard" class="auth-card" style="display:none">
      <h2 style="margin:0 0 6px">Set Up Sedhai Ledger</h2>
      <p class="muted-sm" style="margin:0 0 12px">Create your username and PIN. Installed PWAs stay signed in automatically.</p>
      <form id="setupForm" style="display:grid;gap:10px">
        <input id="setupUser" required placeholder="Username (e.g. Bibek)" maxlength="24" />
        <input id="setupPin" type="password" inputmode="numeric" required placeholder="PIN (4–8 digits)" minlength="4" maxlength="8" />
        <button type="submit">Create &amp; Enter</button>
      </form>
    </div>
    <div id="loginCard" class="auth-card" style="display:none">
      <h2 style="margin:0 0 6px">PIN Login</h2>
      <p class="muted-sm" style="margin:0 0 12px">Sign in with your PIN to auto-sync household lists &amp; history.</p>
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
        <span id="syncPill" class="pill">Auto-Synced</span>
      </div>
      <nav class="nav-tabs">
        <button id="tab_shopping" type="button" class="nav-tab active">Shopping</button>
        <button id="tab_history" type="button" class="nav-tab">Who Bought What</button>
        <button id="tab_cadence" type="button" class="nav-tab">Repurchase Dates</button>
        <button id="tab_notes" type="button" class="nav-tab">Family Notes</button>
        <button id="tab_users" type="button" class="nav-tab">Members</button>
      </nav>
      <div style="display:flex;gap:6px;align-items:center">
        <span id="activeUserPill" class="pill"></span>
        <button id="syncBtn" type="button" class="ghost sm">Sync</button>
        <button id="lockBtn" type="button" class="ghost sm">Lock</button>
      </div>
    </header>

    <main class="wrap">
      <section id="view_shopping">
        <form id="itemForm" class="panel">
          <div class="row-grid">
            <input id="itemName" placeholder="Item (e.g. Milk, Paper towels)" required />
            <input id="itemQty" placeholder="Qty (e.g. 2)" />
            <input id="itemRegular" type="number" step="0.01" min="0" placeholder="Normal $" />
            <input id="itemSale" type="number" step="0.01" min="0" placeholder="Sale price $" />
          </div>
          <div id="storeCheckboxes" class="store-checks"></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <input id="itemNote" placeholder="Optional note (e.g. size, aisle)" style="flex:1;min-width:200px" />
            <button type="submit">Add to List</button>
          </div>
        </form>
        <div class="store-bar">
          <div id="filterChips" class="chips"></div>
          <div style="display:flex;gap:6px">
            <input id="newStoreInput" placeholder="Add store..." style="width:140px" />
            <button id="addStoreBtn" type="button" class="ghost sm">+ Store</button>
          </div>
        </div>
        <div id="shoppingGroups"></div>
      </section>

      <section id="view_history" style="display:none"><div id="historyList" class="panel"></div></section>
      <section id="view_cadence" style="display:none"><div id="cadenceList" class="panel"></div></section>
      <section id="view_notes" style="display:none">
        <form id="noteForm" class="panel" style="display:flex;flex-direction:column;gap:8px">
          <input id="noteTitle" placeholder="Note title" />
          <textarea id="noteBody" rows="3" placeholder="Write a note for the family..." required></textarea>
          <div style="display:flex;justify-content:flex-end"><button type="submit">Save Note</button></div>
        </form>
        <div id="notesList"></div>
      </section>
      <section id="view_users" style="display:none">
        <form id="addUserForm" class="panel" style="display:flex;gap:8px;flex-wrap:wrap">
          <input id="newUser" required placeholder="Family member username" maxlength="24" style="flex:1" />
          <input id="newPin" type="password" inputmode="numeric" required placeholder="PIN (4–8 digits)" minlength="4" maxlength="8" style="width:150px" />
          <button type="submit">Add Member</button>
        </form>
        <div id="usersList" class="panel"></div>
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
    if (ledger.users.length > 0) return sendJson(res, 409, { ok: false, error: "Already set up. Use PIN login." });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const username = String(body.username || "").trim().slice(0, 24);
    const pin = String(body.pin || "").trim();
    if (!username || pin.length < 4) return sendJson(res, 400, { ok: false, error: "Username and 4+ digit PIN required." });
    const user = { id: crypto.randomUUID().slice(0, 8), username, role: "Leader", pinHash: hashPin(pin) };
    const token = crypto.randomBytes(24).toString("hex");
    ledger.users.push(user);
    ledger.sessions[token] = { userId: user.id, createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() };
    saveLedger();
    return sendJson(res, 200, { ok: true, token, snapshot: snapshot(user) });
  }

  if (req.method === "POST" && url.pathname === "/api/auth/login") {
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const username = String(body.username || "").trim().toLowerCase();
    const pin = String(body.pin || "").trim();
    const user = ledger.users.find((u) => u.username.toLowerCase() === username);
    if (!user || !verifyPin(pin, user.pinHash)) return sendJson(res, 401, { ok: false, error: "Invalid username or PIN." });
    const token = crypto.randomBytes(24).toString("hex");
    ledger.sessions[token] = { userId: user.id, createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() };
    saveLedger();
    return sendJson(res, 200, { ok: true, token, snapshot: snapshot(user) });
  }

  const user = getAuthedUser(req, url);

  if (req.method === "GET" && url.pathname === "/api/stream") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
    res.write(`event: sync\ndata: ${JSON.stringify({ version: ledger.version })}\n\n`);
    sseClients.add(res);
    const ka = setInterval(() => { try { res.write(": ping\n\n"); } catch { clearInterval(ka); } }, 20000);
    req.on("close", () => { clearInterval(ka); sseClients.delete(res); });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/state") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  if (req.method === "POST" && url.pathname === "/api/users") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const username = String(body.username || "").trim().slice(0, 24);
    const pin = String(body.pin || "").trim();
    if (!username || pin.length < 4) return sendJson(res, 400, { ok: false, error: "Username and 4+ digit PIN required." });
    if (ledger.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) return sendJson(res, 409, { ok: false, error: "Exists" });
    ledger.users.push({ id: crypto.randomUUID().slice(0, 8), username, role: "Member", pinHash: hashPin(pin) });
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  if (req.method === "POST" && url.pathname === "/api/stores") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const name = String(body.name || "").trim().slice(0, 32);
    if (name && !ledger.stores.some((s) => s.toLowerCase() === name.toLowerCase())) { ledger.stores.push(name); saveLedger(); broadcastSync(); }
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  if (req.method === "POST" && url.pathname === "/api/items") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const name = String(body.name || "").trim().slice(0, 80);
    if (!name) return sendJson(res, 400, { ok: false, error: "Name required" });
    const stores = normalizeStores(body.stores);
    stores.forEach((s) => { if (!ledger.stores.some((e) => e.toLowerCase() === s.toLowerCase())) ledger.stores.push(s); });
    const salePrice = body.salePrice === null || body.salePrice === "" || Number.isNaN(Number(body.salePrice)) ? null : Number(body.salePrice);
    const regularPrice = body.regularPrice === null || body.regularPrice === "" || Number.isNaN(Number(body.regularPrice)) ? null : Number(body.regularPrice);
    const prev = ledger.history.find((h) => h.name.toLowerCase() === name.toLowerCase());
    ledger.items.unshift({
      id: crypto.randomUUID().slice(0, 8), name, stores,
      qty: String(body.qty || "").trim().slice(0, 20), regularPrice, salePrice, onSale: salePrice !== null,
      note: String(body.note || "").trim().slice(0, 140), bought: false,
      lastBoughtAt: prev ? prev.boughtAt : null, lastBoughtStore: prev ? prev.store : null, lastBoughtBy: prev ? prev.boughtBy : null
    });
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
      id: crypto.randomUUID().slice(0, 8), itemId: item.id, name: item.name, stores: item.stores, store,
      regularPrice: item.regularPrice, salePrice: item.onSale ? item.salePrice : null, boughtBy: user.username, boughtAt: now
    });
    ledger.history = ledger.history.slice(0, 300);
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  const itemMatch = url.pathname.match(/^\/api\/items\/([a-zA-Z0-9-]+)$/);
  if (itemMatch) {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    const idx = ledger.items.findIndex((x) => x.id === itemMatch[1]);
    if (idx === -1) return sendJson(res, 404, { ok: false, error: "Not found" });
    if (req.method === "PATCH") {
      let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      if (body.salePrice === null || body.salePrice === "") { ledger.items[idx].salePrice = null; ledger.items[idx].onSale = false; }
      else if (body.salePrice !== undefined && !Number.isNaN(Number(body.salePrice))) { ledger.items[idx].salePrice = Number(body.salePrice); ledger.items[idx].onSale = true; }
      saveLedger(); broadcastSync();
      return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
    }
    if (req.method === "DELETE") { ledger.items.splice(idx, 1); saveLedger(); broadcastSync(); return sendJson(res, 200, { ok: true, snapshot: snapshot(user) }); }
  }

  if (req.method === "POST" && url.pathname === "/api/notes") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const text = String(body.body || "").trim().slice(0, 2000);
    if (!text) return sendJson(res, 400, { ok: false, error: "Required" });
    ledger.notes.unshift({ id: crypto.randomUUID().slice(0, 8), title: String(body.title || "Family Note").trim().slice(0, 80) || "Family Note", body: text, pinned: false, updatedAt: new Date().toISOString() });
    saveLedger(); broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  const noteMatch = url.pathname.match(/^\/api\/notes\/([a-zA-Z0-9-]+)$/);
  if (noteMatch) {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    const idx = ledger.notes.findIndex((n) => n.id === noteMatch[1]);
    if (idx === -1) return sendJson(res, 404, { ok: false, error: "Not found" });
    if (req.method === "PATCH") {
      let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      if (typeof body.pinned === "boolean") ledger.notes[idx].pinned = body.pinned;
      ledger.notes[idx].updatedAt = new Date().toISOString();
      saveLedger(); broadcastSync();
      return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
    }
    if (req.method === "DELETE") { ledger.notes.splice(idx, 1); saveLedger(); broadcastSync(); return sendJson(res, 200, { ok: true, snapshot: snapshot(user) }); }
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(CACHED_HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Ledger (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});