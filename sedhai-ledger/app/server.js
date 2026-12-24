"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v2.0.0";
const PORT = Number(process.env.PORT || 3855);
const PREFERRED_DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "assets");
const MAX_BODY_BYTES = 10 * 1024 * 1024;

function safeMkdir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

function probeWritableDir(dir) {
  if (!safeMkdir(dir)) return false;
  const probe = path.join(dir, `.write-test-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(probe, "ok", "utf8");
    fs.unlinkSync(probe);
    return true;
  } catch {
    try { fs.unlinkSync(probe); } catch {}
    return false;
  }
}

function resolveStoragePaths() {
  const candidates = [
    PREFERRED_DATA_DIR,
    path.join(PREFERRED_DATA_DIR, "sedhai-ledger"),
    "/tmp/sedhai-ledger-fallback"
  ];
  let activeDir = candidates[candidates.length - 1];
  let writable = false;
  let warning = "";

  for (const dir of candidates) {
    if (probeWritableDir(dir)) {
      activeDir = dir;
      writable = true;
      if (dir !== PREFERRED_DATA_DIR) {
        warning = `Write fallback active: '${PREFERRED_DATA_DIR}' not writable; using '${dir}'.`; } break; } } if (!writable) warning = "Memory fallback active: no writable data directory found.";  const backupsDir = path.join(activeDir, "backups"); if (writable) safeMkdir(backupsDir);  return { dataDir: activeDir, backupsDir, ledgerFile: path.join(activeDir, "ledger.json"), backupFile: path.join(activeDir, "ledger.json.bak"), writable, warning }; }  const STORAGE = resolveStoragePaths(); safeMkdir(ASSETS_DIR);  const FALLBACK_SVG = [ '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">', '  <rect x="16" y="16" width="480" height="480" rx="112" fill="#0d1f1a" stroke="#34d399" stroke-width="8"/>', '  <rect x="128" y="120" width="256" height="272" rx="24" fill="#f8fafc"/>', '  <text x="256" y="458" text-anchor="middle" fill="#a7f3d0" font-size="28" font-weight="800" font-family="sans-serif">LEDGER</text>', '</svg>' ].join("\n");  const iconPath = path.join(ASSETS_DIR, "icon.svg"); try { if (!fs.existsSync(iconPath)) fs.writeFileSync(iconPath, FALLBACK_SVG, "utf8"); } catch {}  function hashPin(pin, salt = crypto.randomBytes(16).toString("hex")) { const derived = crypto.scryptSync(String(pin), salt, 64).toString("hex"); return `${salt}:${derived}`; }  function verifyPin(pin, storedHash) { if (!storedHash \vert{}\vert{} !storedHash.includes(":")) return false; const [salt, hex] = storedHash.split(":"); const actual = crypto.scryptSync(String(pin), salt, 64); const expected = Buffer.from(hex, "hex"); if (actual.length !== expected.length) return false; return crypto.timingSafeEqual(actual, expected); }  function defaultLedger() { return { version: 1, users: [], sessions: {}, shares: {}, lists: [ { id: "list-everyday", name: "Everyday Shopping", kind: "everyday", location: "", isDefault: true }, { id: "list-event-1", name: "Weekend Gathering", kind: "event", location: "", isDefault: false } ], stores: ["Woolworths", "Coles", "Aldi", "Costco", "Chemist"], locations: ["Berowra", "Hornsby", "Online"], items: [], history: [], notes: [], // { id, scope: 'everyday' \vert{} 'event', listId, title, body, pinned, updatedAt } updatedAt: new Date().toISOString() }; }  function normalizeList(val, limit = 32) { const arr = Array.isArray(val) ? val : String(val \vert{}\vert{} "").split(","); return Array.from(new Set(arr.map((s) => String(s \vert{}\vert{} "").trim().slice(0, limit)).filter(Boolean))); }  function safeJsonParse(raw) { if (typeof raw !== "string" \vert{}\vert{} !raw.trim()) return null; try { return JSON.parse(raw); } catch { const cut = Math.max(raw.lastIndexOf("}"), raw.lastIndexOf("]")); if (cut > 0) { try { return JSON.parse(raw.slice(0, cut + 1)); } catch {} } return null; } }  function coerceLegacyPayload(raw) { const base = defaultLedger(); if (!raw \vert{}\vert{} typeof raw !== "object") return base; const root = raw.ledger \vert{}\vert{} raw.backup \vert{}\vert{} raw.snapshot \vert{}\vert{} raw; const lists = Array.isArray(root.lists) && root.lists.length ? root.lists : base.lists; if (!lists.some((l) => l && l.isDefault)) lists[0].isDefault = true; const defaultId = (lists.find((l) => l.isDefault) \vert{}\vert{} lists[0]).id;  const notes = (Array.isArray(root.notes) ? root.notes : []).map((n) => ({ id: n.id \vert{}\vert{} crypto.randomUUID().slice(0, 8), scope: n.scope === "event" ? "event" : "everyday", listId: n.listId \vert{}\vert{} defaultId, title: String(n.title \vert{}\vert{} "Note").slice(0, 80), body: String(n.body \vert{}\vert{} "").slice(0, 4000), pinned: Boolean(n.pinned), updatedAt: n.updatedAt \vert{}\vert{} new Date().toISOString() }));  return Object.assign(base, root, { version: Number(root.version \vert{}\vert{} 1), users: Array.isArray(root.users) ? root.users : [], sessions: root.sessions && typeof root.sessions === "object" ? root.sessions : {}, shares: root.shares && typeof root.shares === "object" ? root.shares : {}, lists, stores: Array.isArray(root.stores) && root.stores.length ? root.stores : base.stores, locations: Array.isArray(root.locations) && root.locations.length ? root.locations : base.locations, items: Array.isArray(root.items) ? root.items : [], history: Array.isArray(root.history) ? root.history : [], notes, updatedAt: root.updatedAt \vert{}\vert{} new Date().toISOString() }); }  let storageWarning = STORAGE.warning;  function loadLedger() { const sources = [ STORAGE.ledgerFile, path.join(PREFERRED_DATA_DIR, "ledger.json"), STORAGE.backupFile, path.join(PREFERRED_DATA_DIR, "ledger.json.bak") ]; for (const src of sources) { try { if (fs.existsSync(src)) { const parsed = safeJsonParse(fs.readFileSync(src, "utf8")); if (parsed) return coerceLegacyPayload(parsed); } } catch {} } const initial = defaultLedger(); saveLedger(initial, false); return initial; }  let ledger = loadLedger(); const sseClients = new Set();  function writeSnapshotFile(target) { if (!STORAGE.writable) return; try { safeMkdir(STORAGE.backupsDir); const stamp = new Date().toISOString().replace(/[:.]/g, "-"); fs.writeFileSync(path.join(STORAGE.backupsDir, `ledger-${stamp}.json`), JSON.stringify(Object.assign({}, target, { sessions: {} }), null, 2), "utf8");
    const files = fs.readdirSync(STORAGE.backupsDir).filter((f) => f.endsWith(".json")).sort();
    while (files.length > 25) {
      const oldest = files.shift();
      try { fs.unlinkSync(path.join(STORAGE.backupsDir, oldest)); } catch {}
    }
  } catch {}
}

function saveLedger(target = ledger, createSnapshot = false) {
  target.version = Number(target.version || 1) + 1;
  target.updatedAt = new Date().toISOString();
  if (!STORAGE.writable) return;
  const serialized = JSON.stringify(target, null, 2);
  const tmpFile = `${STORAGE.ledgerFile}.tmp.${process.pid}`;
  try {
    if (fs.existsSync(STORAGE.ledgerFile)) {
      try { fs.copyFileSync(STORAGE.ledgerFile, STORAGE.backupFile); } catch {}
    }
    fs.writeFileSync(tmpFile, serialized, "utf8");
    fs.renameSync(tmpFile, STORAGE.ledgerFile);
    if (createSnapshot) writeSnapshotFile(target);
    storageWarning = STORAGE.warning;
  } catch (err) {
    try { fs.unlinkSync(tmpFile); } catch {}
    try {
      fs.writeFileSync(STORAGE.ledgerFile, serialized, "utf8");
      storageWarning = `Direct write fallback (${err.message})`;
    } catch (err2) {
      storageWarning = `Memory-only fallback (${err2.message})`; } } }  function broadcastSync() { const frame = `event: sync\ndata: ${JSON.stringify({ version: ledger.version, updatedAt: ledger.updatedAt })}\n\n`;
  for (const res of sseClients) {
    try { res.write(frame); } catch { sseClients.delete(res); }
  }
}

function getDefaultListId() {
  const def = ledger.lists.find((l) => l.isDefault) || ledger.lists[0];
  return def ? def.id : "list-everyday";
}

function getOrCreateShareToken(listId) {
  const existing = Object.entries(ledger.shares).find(([, v]) => v && v.listId === listId);
  if (existing) return existing[0];
  const token = crypto.randomBytes(8).toString("hex");
  ledger.shares[token] = { listId, createdAt: new Date().toISOString() };
  return token;
}

function listSnapshots() {
  if (!STORAGE.writable) return [];
  try {
    return fs.readdirSync(STORAGE.backupsDir).filter((f) => f.endsWith(".json")).sort().reverse().map((name) => {
      const st = fs.statSync(path.join(STORAGE.backupsDir, name));
      return { name, sizeBytes: st.size, modifiedAt: st.mtime.toISOString() };
    });
  } catch { return []; }
}

function snapshot(user) {
  const shareMap = {};
  ledger.lists.forEach((l) => { shareMap[l.id] = getOrCreateShareToken(l.id); });
  return {
    version: ledger.version,
    appVersion: APP_VERSION,
    updatedAt: ledger.updatedAt,
    storageWarning,
    activeDataDir: STORAGE.dataDir,
    defaultListId: getDefaultListId(),
    user: { id: user.id, username: user.username, role: user.role },
    lists: ledger.lists,
    shares: shareMap,
    stores: ledger.stores,
    locations: ledger.locations,
    items: ledger.items,
    history: ledger.history.slice(0, 300),
    notes: ledger.notes,
    snapshots: listSnapshots()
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

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(new Error("Too large")); req.destroy(); return; }
      raw += chunk.toString("utf8");
    });
    req.on("end", () => { const p = safeJsonParse(raw); resolve(p && typeof p === "object" ? p : {}); });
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
  "const CACHE = 'sedhai-ledger-v2_0';",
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
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${safeName} — note.sedhai.com</title><link rel="icon" type="image/svg+xml" href="/assets/icon.svg"/><style>:root{--bg:#0b1110;--surface:#131c1a;--surface2:#1b2724;--border:rgba(255,255,255,.12);--text:#f3f7f5;--muted:#95a7a1;--mint:#34d399;--gold:#fbbf24;--sky:#38bdf8}*{box-sizing:border-box}body{margin:0;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text)}header{position:sticky;top:0;background:rgba(11,17,16,.92);backdrop-filter:blur(10px);border-bottom:1px solid var(--border);padding:14px 18px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}.wrap{max-width:760px;margin:0 auto;padding:20px 16px 56px}.panel{background:var(--surface);border:1px solid var(--border);border-radius:18px;padding:14px}.row{display:flex;align-items:center;gap:12px;padding:11px 12px;border-radius:12px;margin-bottom:8px;background:var(--surface2);border:1px solid var(--border);cursor:pointer}.row.bought{background:rgba(16,185,129,.14);border-color:rgba(52,211,153,.45);opacity:.88}.row.bought .name{text-decoration:line-through;color:#a7f3d0}.chk{width:22px;height:22px;border-radius:7px;border:2px solid var(--mint);display:flex;align-items:center;justify-content:center;font-weight:900;color:#05261b;flex-shrink:0}.row.bought .chk{background:var(--mint)}.pill{font-size:11px;padding:2px 8px;border-radius:999px;background:#0d1413;color:var(--muted);border:1px solid var(--border)}.pill.sale{color:var(--gold)}.pill.loc{color:var(--sky)}.meta{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px}</style></head><body><header><div><div style="font-size:11px;color:var(--mint);font-weight:700">note.sedhai.com • Shared Checklist</div><h1 id="listTitle" style="margin:2px 0 0;font-size:20px">${safeName}</h1></div><div id="progressPill" class="pill">0 / 0 checked</div></header><main class="wrap"><div id="listBox" class="panel"></div></main><script>(function(){const token=${JSON.stringify(shareToken)};async function load(){const r=await fetch('/api/share/'+encodeURIComponent(token));const d=await r.json();if(!d||!d.ok)return;document.getElementById('listTitle').textContent=d.list.name;const items=d.items||[];document.getElementById('progressPill').textContent=items.filter(i=>i.bought).length+' / '+items.length+' checked';const box=document.getElementById('listBox');box.innerHTML='';items.forEach(item=>{const row=document.createElement('div');row.className='row'+(item.bought?' bought':'');const chk=document.createElement('div');chk.className='chk';chk.textContent=item.bought?'✓':'';const body=document.createElement('div');body.style.flex='1';const name=document.createElement('div');name.className='name';name.style.fontWeight='700';name.textContent=item.name+(item.variant?' ('+item.variant+')':'');const meta=document.createElement('div');meta.className='meta';(item.stores||[]).forEach(s=>{const p=document.createElement('span');p.className='pill';p.textContent=s;meta.appendChild(p)});if(item.location){const p=document.createElement('span');p.className='pill loc';p.textContent='📍 '+item.location;meta.appendChild(p)}if(item.onSale&&item.salePrice!=null){const p=document.createElement('span');p.className='pill sale';p.textContent='Sale $'+Number(item.salePrice).toFixed(2);meta.appendChild(p)}body.appendChild(name);body.appendChild(meta);row.appendChild(chk);row.appendChild(body);row.onclick=async()=>{await fetch('/api/share/'+encodeURIComponent(token)+'/toggle/'+encodeURIComponent(item.id),{method:'POST'});load()};box.appendChild(row)})}load();setInterval(load,8000)})()</script></body></html>`;
}

function buildClientHtml() {
  const clientScript = [
    "(function () {",
    "  'use strict';",
    "  const TOKEN_KEY = 'sedhai_ledger_token';",
    "  const CACHE_KEY = 'sedhai_ledger_cache_v2_0';",
    "  let token = '';",
    "  let state = { lists: [], shares: {}, stores: [], locations: [], items: [], history: [], notes: [], snapshots: [], user: null, defaultListId: '', updatedAt: '', storageWarning: '' };",
    "  let activeTab = 'shopping'; // shopping | notes | history | lists",
    "  let noteScope = 'everyday'; // everyday | event",
    "  let noteEventId = '';",
    "  let filterList = 'ALL', filterStore = 'ALL', filterLocation = 'ALL', showBought = true;",
    "  let searchQuery = '';",
    "  let es = null;",
    "",
    "  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});",
    "  function el(t, c, x) { const n = document.createElement(t); if (c) n.className = c; if (x !== undefined && x !== null) n.textContent = String(x); return n; }",
    "  function fmtMoney(v) { return (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) ? '' : '$' + Number(v).toFixed(2); }",
    "  function fmtTime(iso) { if (!iso) return '—'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }",
    "  function toast(m) { const t = document.getElementById('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(function () { t.classList.remove('show'); }, 2000); }",
    "  function shareUrl(lid) { const tok = (state.shares && state.shares[lid]) || ''; const base = (document.getElementById('shareDomainInput').value.trim() || window.location.origin).replace(/\\/+$/, ''); return tok ? (base + '/s/' + tok) : base; }",
    "",
    "  async function api(url, method, body) {",
    "    const h = { 'Content-Type': 'application/json' }; if (token) h['x-session-token'] = token;",
    "    const r = await fetch(url, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });",
    "    return r.json();",
    "  }",
    "  function saveCache() { try { localStorage.setItem(CACHE_KEY, JSON.stringify(state)); } catch (e) {} }",
    "  function loadCache() { try { const r = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (r && Array.isArray(r.items)) state = r; } catch (e) {} }",
    "",
    "  function startSync() {",
    "    if (es) { try { es.close(); } catch (e) {} es = null; }",
    "    if (!token || !window.EventSource) return;",
    "    es = new EventSource('/api/stream?token=' + encodeURIComponent(token));",
    "    es.addEventListener('sync', function () { refreshState(false); });",
    "  }",
    "  function showAuth(isSetup) { document.getElementById('appShell').style.display = 'none'; document.getElementById('authGate').style.display = 'flex'; document.getElementById('setupCard').style.display = isSetup ? 'block' : 'none'; document.getElementById('loginCard').style.display = isSetup ? 'none' : 'block'; }",
    "  async function refreshState(showToast) { if (!token) return; try { const d = await api('/api/state'); if (d && d.ok) { state = d.snapshot; saveCache(); render(); if (showToast) toast('Synced'); } else if (d && d.unauthorized) showAuth(false); } catch (e) { loadCache(); render(); } }",
    "  function listById(id) { return (state.lists || []).find(function (l) { return l.id === id; }) || { id: 'list-everyday', name: 'Everyday Shopping', kind: 'everyday', location: '' }; }",
    "  function matchSearch(parts) { if (!searchQuery) return true; return parts.join(' ').toLowerCase().indexOf(searchQuery) >= 0; }",
    "",
    "  function renderSelects() {",
    "    const sel = document.getElementById('targetListSelect'); const prev = sel.value || state.defaultListId; sel.innerHTML = '';",
    "    (state.lists || []).forEach(function (l) { const o = document.createElement('option'); o.value = l.id; o.textContent = (l.kind === 'event' ? '🎉 ' : '🛒 ') + l.name; sel.appendChild(o); });",
    "    if ((state.lists || []).some(function (l) { return l.id === prev; })) sel.value = prev;",
    "    const evSel = document.getElementById('noteEventSelect'); const prevEv = noteEventId || ((state.lists.find(function (l) { return l.kind === 'event'; }) || {}).id || '');",
    "    evSel.innerHTML = '';",
    "    (state.lists || []).filter(function (l) { return l.kind === 'event'; }).forEach(function (l) { const o = document.createElement('option'); o.value = l.id; o.textContent = l.name; evSel.appendChild(o); });",
    "    if (prevEv) evSel.value = prevEv; noteEventId = evSel.value;",
    "    document.getElementById('noteEventRow').style.display = noteScope === 'event' ? 'flex' : 'none';",
    "  }",
    "",
    "  function renderFilters() {",
    "    const mk = function (id, allLbl, arr, cur, onPick, prefix) { const box = document.getElementById(id); box.innerHTML = ''; const allB = el('button', 'pill-btn' + (cur === 'ALL' ? ' active' : ''), allLbl); allB.type = 'button'; allB.onclick = function () { onPick('ALL'); render(); }; box.appendChild(allB); arr.forEach(function (x) { const val = x.id || x; const b = el('button', 'pill-btn' + (cur === val ? ' active' : ''), (prefix || '') + (x.name || x)); b.type = 'button'; b.onclick = function () { onPick(val); render(); }; box.appendChild(b); }); };",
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
    "      return matchSearch([i.name, i.variant, lObj.name, loc, (i.stores || []).join(' ')]);",
    "    });",
    "    const bought = scoped.filter(function (i) { return i.bought; }).length;",
    "    document.getElementById('progressSummary').textContent = (scoped.length - bought) + ' to buy • ' + bought + ' bought';",
    "    const visible = scoped.filter(function (i) { return showBought ? true : !i.bought; });",
    "    if (!visible.length) { box.appendChild(el('div', 'empty', 'No matching items.')); return; }",
    "    visible.forEach(function (item) {",
    "      const row = el('div', 'item-row' + (item.bought ? ' state-bought' : (item.onSale && item.salePrice != null ? ' state-sale' : '')));",
    "      const chk = el('button', 'chk-btn' + (item.bought ? ' checked' : ''), item.bought ? '✓' : ''); chk.type = 'button'; chk.onclick = async function () { const d = await api('/api/items/' + item.id + '/toggle', 'POST', {}); if (d && d.ok) { state = d.snapshot; saveCache(); render(); } }; row.appendChild(chk);",
    "      const main = el('div', 'row-main'); const top = el('div', 'row-top'); top.appendChild(el('strong', 'item-name', item.name));",
    "      if (item.variant) top.appendChild(el('span', 'badge', item.variant)); if (item.bought) top.appendChild(el('span', 'badge done', '✓ Bought')); else if (item.onSale && item.salePrice != null) top.appendChild(el('span', 'badge sale', 'Sale ' + fmtMoney(item.salePrice)));",
    "      const lObj = listById(item.listId); top.appendChild(el('span', 'badge list', lObj.name)); const loc = item.location || lObj.location; if (loc) top.appendChild(el('span', 'badge loc', '📍 ' + loc)); main.appendChild(top);",
    "      const tags = el('div', 'store-tags'); (item.stores || []).forEach(function (st) { const t = el('button', 'store-tag', st + ' ×'); t.type = 'button'; t.onclick = async function () { const d = await api('/api/items/' + item.id + '/stores', 'DELETE', { store: st }); if (d && d.ok) { state = d.snapshot; saveCache(); render(); } }; tags.appendChild(t); });",
    "      const sel = document.createElement('select'); sel.className = 'tiny-sel'; sel.innerHTML = '<option value=\"\">+ Store</option>'; (state.stores || []).filter(function (s) { return (item.stores || []).indexOf(s) < 0; }).forEach(function (s) { const o = document.createElement('option'); o.value = s; o.textContent = s; sel.appendChild(o); }); sel.onchange = async function () { if (!sel.value) return; const d = await api('/api/items/' + item.id + '/stores', 'POST', { store: sel.value }); if (d && d.ok) { state = d.snapshot; saveCache(); render(); } }; tags.appendChild(sel); main.appendChild(tags); row.appendChild(main); box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function renderNotes() {",
    "    const box = document.getElementById('notesList'); box.innerHTML = '';",
    "    document.getElementById('scopeEveryday').className = 'pill-btn' + (noteScope === 'everyday' ? ' active' : '');",
    "    document.getElementById('scopeEvent').className = 'pill-btn' + (noteScope === 'event' ? ' active' : '');",
    "    const list = (state.notes || []).filter(function (n) {",
    "      if (n.scope !== noteScope) return false;",
    "      if (noteScope === 'event' && noteEventId && n.listId !== noteEventId) return false;",
    "      return matchSearch([n.title, n.body, listById(n.listId).name]);",
    "    });",
    "    if (!list.length) { box.appendChild(el('div', 'empty', 'No notes for this view yet.')); return; }",
    "    list.forEach(function (n) {",
    "      const card = el('article', 'note-card' + (n.pinned ? ' pinned' : ''));",
    "      const top = el('div', 'note-top'); top.appendChild(el('strong', null, (n.pinned ? '📌 ' : '') + n.title));",
    "      const del = el('button', 'ghost sm', 'Delete'); del.type = 'button'; del.onclick = async function () { const d = await api('/api/notes/' + n.id, 'DELETE'); if (d && d.ok) { state = d.snapshot; saveCache(); renderNotes(); } };",
    "      top.appendChild(del); card.appendChild(top); card.appendChild(el('p', 'note-body', n.body));",
    "      card.appendChild(el('div', 'muted-sm', (n.scope === 'event' ? ('Event: ' + listById(n.listId).name + ' • ') : 'Everyday • ') + fmtTime(n.updatedAt)));",
    "      box.appendChild(card);",
    "    });",
    "  }",
    "",
    "  function renderHistory() {",
    "    const box = document.getElementById('historyList'); box.innerHTML = '';",
    "    const list = (state.history || []).filter(function (h) { return matchSearch([h.name, h.variant, h.store, h.boughtBy]); });",
    "    if (!list.length) { box.appendChild(el('div', 'empty', 'No matching history.')); return; }",
    "    list.forEach(function (h) {",
    "      const row = el('div', 'row'); const left = el('div'); left.style.flex = '1';",
    "      left.appendChild(el('strong', null, h.name + (h.variant ? ' (' + h.variant + ')' : '')));",
    "      left.appendChild(el('div', 'muted-sm', (h.boughtBy || 'Family') + ' • ' + (h.store || 'General') + ' • ' + fmtTime(h.boughtAt)));",
    "      const re = el('button', 'ghost sm', 'Re-add'); re.type = 'button'; re.onclick = async function () { const d = await api('/api/items', 'POST', { listId: state.defaultListId, name: h.name, variant: h.variant || '', stores: h.stores || [] }); if (d && d.ok) { state = d.snapshot; saveCache(); activeTab = 'shopping'; render(); } };",
    "      row.appendChild(left); row.appendChild(re); box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function renderLists() {",
    "    const box = document.getElementById('listsEditorBox'); box.innerHTML = '';",
    "    (state.lists || []).forEach(function (l) {",
    "      const row = el('div', 'row'); const ni = document.createElement('input'); ni.value = l.name; ni.style.flex = '1';",
    "      const ks = document.createElement('select'); ks.innerHTML = '<option value=\"everyday\">Everyday</option><option value=\"event\">Event</option>'; ks.value = l.kind || 'everyday';",
    "      const sb = el('button', 'ghost sm', 'Save'); sb.type = 'button'; sb.onclick = async function () { const d = await api('/api/lists/' + l.id, 'PATCH', { name: ni.value.trim() || l.name, kind: ks.value }); if (d && d.ok) { state = d.snapshot; saveCache(); render(); toast('Saved'); } };",
    "      const sh = el('button', 'sm', 'Share'); sh.type = 'button'; sh.onclick = function () { navigator.clipboard?.writeText(shareUrl(l.id)); toast('Copied'); };",
    "      const op = el('a', 'ghost sm link-btn', 'Open'); op.href = '/s/' + ((state.shares && state.shares[l.id]) || ''); op.target = '_blank';",
    "      row.appendChild(ni); row.appendChild(ks); row.appendChild(sb); row.appendChild(sh); row.appendChild(op); box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function render() {",
    "    document.getElementById('authGate').style.display = 'none'; document.getElementById('appShell').style.display = 'block';",
    "    if (state.user) document.getElementById('userPill').textContent = '👤 ' + state.user.username;",
    "    document.getElementById('syncPill').textContent = 'Synced ' + fmtTime(state.updatedAt);",
    "    const w = document.getElementById('storageWarn'); w.textContent = state.storageWarning || ''; w.style.display = state.storageWarning ? 'block' : 'none';",
    "    ['shopping', 'notes', 'history', 'lists'].forEach(function (t) { document.getElementById('view_' + t).style.display = activeTab === t ? 'block' : 'none'; document.getElementById('tab_' + t).className = 'tab' + (activeTab === t ? ' active' : ''); });",
    "    renderSelects(); renderFilters(); renderShopping(); renderNotes(); renderHistory(); renderLists();",
    "  }",
    "",
    "  document.getElementById('globalSearch').oninput = function (e) { searchQuery = String(e.target.value || '').trim().toLowerCase(); renderShopping(); renderNotes(); renderHistory(); };",
    "  document.getElementById('quickAddForm').onsubmit = async function (e) { e.preventDefault(); const name = document.getElementById('itemName').value.trim(); if (!name) return; const stores = String(document.getElementById('itemStores').value || '').split(',').map(s => s.trim()).filter(Boolean); const saleRaw = document.getElementById('itemSale').value.trim(); const salePrice = saleRaw === '' ? null : Number(saleRaw); const d = await api('/api/items', 'POST', { listId: document.getElementById('targetListSelect').value || state.defaultListId, name: name, variant: document.getElementById('itemVariant').value.trim(), location: document.getElementById('itemLocation').value.trim(), stores: stores, salePrice: salePrice }); if (d && d.ok) { state = d.snapshot; saveCache(); ['itemName','itemVariant','itemSale','itemStores','itemLocation'].forEach(id => document.getElementById(id).value = ''); render(); } };",
    "  document.getElementById('scopeEveryday').onclick = function () { noteScope = 'everyday'; renderSelects(); renderNotes(); };",
    "  document.getElementById('scopeEvent').onclick = function () { noteScope = 'event'; renderSelects(); renderNotes(); };",
    "  document.getElementById('noteEventSelect').onchange = function (e) { noteEventId = e.target.value; renderNotes(); };",
    "  document.getElementById('noteForm').onsubmit = async function (e) { e.preventDefault(); const body = document.getElementById('noteBody').value.trim(); if (!body) return; const d = await api('/api/notes', 'POST', { scope: noteScope, listId: noteScope === 'event' ? noteEventId : state.defaultListId, title: document.getElementById('noteTitle').value.trim() || (noteScope === 'event' ? 'Event Note' : 'Everyday Note'), body: body }); if (d && d.ok) { state = d.snapshot; saveCache(); document.getElementById('noteTitle').value = ''; document.getElementById('noteBody').value = ''; renderNotes(); } };",
    "  document.getElementById('newListForm').onsubmit = async function (e) { e.preventDefault(); const name = document.getElementById('newListName').value.trim(); if (!name) return; const d = await api('/api/lists', 'POST', { name: name, kind: document.getElementById('newListKind').value, location: document.getElementById('newListLoc').value.trim() }); if (d && d.ok) { state = d.snapshot; saveCache(); activeTab = 'shopping'; render(); } };",
    "  document.getElementById('shareActiveBtn').onclick = function () { const lid = filterList !== 'ALL' ? filterList : (document.getElementById('targetListSelect').value || state.defaultListId); navigator.clipboard?.writeText(shareUrl(lid)); toast('Copied share link'); };",
    "  document.getElementById('toggleBoughtBtn').onclick = function () { showBought = !showBought; document.getElementById('toggleBoughtBtn').textContent = showBought ? 'Hide Bought' : 'Show Bought'; renderShopping(); };",
    "  document.getElementById('setupForm').onsubmit = async function (e) { e.preventDefault(); const d = await api('/api/auth/setup', 'POST', { username: document.getElementById('setupUser').value.trim(), pin: document.getElementById('setupPin').value.trim() }); if (d && d.ok) { token = d.token; localStorage.setItem(TOKEN_KEY, token); state = d.snapshot; saveCache(); startSync(); render(); } else toast(d.error || 'Setup failed'); };",
    "  document.getElementById('loginForm').onsubmit = async function (e) { e.preventDefault(); const d = await api('/api/auth/login', 'POST', { username: document.getElementById('loginUser').value.trim(), pin: document.getElementById('loginPin').value.trim() }); if (d && d.ok) { token = d.token; localStorage.setItem(TOKEN_KEY, token); state = d.snapshot; saveCache(); startSync(); render(); } else toast(d.error || 'Invalid PIN'); };",
    "  document.getElementById('lockBtn').onclick = function () { localStorage.removeItem(TOKEN_KEY); token = ''; showAuth(false); };",
    "  document.getElementById('syncBtn').onclick = function () { refreshState(true); };",
    "  ['shopping', 'notes', 'history', 'lists'].forEach(function (t) { document.getElementById('tab_' + t).onclick = function () { activeTab = t; render(); }; });",
    "  (async function boot() { loadCache(); const saved = localStorage.getItem(TOKEN_KEY) || ''; if (saved) { token = saved; try { const d = await api('/api/state'); if (d && d.ok) { state = d.snapshot; saveCache(); startSync(); render(); return; } } catch (e) {} if (state.items && state.items.length) { render(); return; } } try { const st = await api('/api/auth/status'); showAuth(!(st && st.hasUsers)); } catch (e) { showAuth(false); } })();",
    "})();"
  ].join("\n");

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="theme-color" content="#131c1a"/><title>Sedhai Ledger (${APP_VERSION})</title><link rel="manifest" href="/manifest.webmanifest"/><link rel="icon" type="image/svg+xml" href="/assets/icon.svg"/><style>:root{--bg:#0b1110;--surface:#131c1a;--surface2:#1b2724;--border:rgba(255,255,255,.12);--text:#f3f7f5;--muted:#95a7a1;--mint:#34d399;--gold:#fbbf24;--sky:#38bdf8}*{box-sizing:border-box}body{margin:0;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text)}header{position:sticky;top:0;z-index:10;backdrop-filter:blur(12px);background:rgba(11,17,16,.92);border-bottom:1px solid var(--border);padding:12px 18px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}.brand{display:flex;align-items:center;gap:10px;font-weight:800;font-size:17px}.brand img{width:30px;height:30px;border-radius:8px}.meta{display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:12px}.pill{padding:4px 10px;border-radius:999px;background:var(--surface2);border:1px solid var(--border);font-weight:700}.tab{background:var(--surface2);color:var(--muted);border:1px solid var(--border);border-radius:999px;padding:6px 12px;font:inherit;font-size:12.5px;font-weight:700;cursor:pointer}.tab.active{background:var(--mint);color:#05261b;border-color:transparent}.wrap{max-width:1000px;margin:0 auto;padding:18px 16px 64px}.gate{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px}.auth-card{background:var(--surface);border:1px solid var(--border);border-radius:20px;padding:22px;width:100%;max-width:380px}.panel{background:var(--surface);border:1px solid var(--border);border-radius:18px;padding:15px;margin-bottom:12px}.warn-banner{display:none;background:rgba(251,191,36,.16);border:1px solid var(--gold);color:var(--gold);border-radius:12px;padding:10px 14px;margin-bottom:12px;font-size:12.5px;font-weight:700}.search-bar{width:100%;margin-bottom:12px;padding:11px 14px;font-size:14px}.add-grid{display:grid;grid-template-columns:2fr 1.2fr 1fr .8fr auto;gap:8px}@media(max-width:760px){.add-grid{grid-template-columns:1fr 1fr}}input,select,textarea,button,a.link-btn{font:inherit;border-radius:11px;border:1px solid var(--border);background:#0d1413;color:var(--text);padding:9px 12px;font-size:13px;text-decoration:none}button,a.link-btn{cursor:pointer;font-weight:700;background:var(--mint);color:#05261b;border:none;display:inline-flex;align-items:center}button.ghost,a.link-btn.ghost{background:var(--surface2);color:var(--text);border:1px solid var(--border)}button.sm,a.link-btn.sm{padding:5px 10px;font-size:12px}.pills{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}.pill-btn{background:var(--surface2);color:var(--muted);border:1px solid var(--border);border-radius:999px;padding:5px 11px;font:inherit;font-size:12px;font-weight:700;cursor:pointer}.pill-btn.active{background:var(--gold);color:#111827;border-color:transparent}.toolbar{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}.item-row{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:14px;margin-bottom:8px;background:var(--surface2);border:1px solid var(--border)}.item-row.state-sale{border-color:rgba(251,191,36,.45);background:rgba(251,191,36,.07)}.item-row.state-bought{border-color:rgba(52,211,153,.45);background:rgba(16,185,129,.14)}.item-row.state-bought .item-name{text-decoration:line-through;color:#a7f3d0}.chk-btn{width:26px;height:26px;border-radius:8px;border:2px solid var(--mint);background:transparent;color:#05261b;justify-content:center;padding:0;flex-shrink:0}.chk-btn.checked{background:var(--mint)}.row-main{flex:1;min-width:0}.row-top,.store-tags{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.store-tags{margin-top:6px}.store-tag{background:rgba(52,211,153,.14);color:var(--mint);border:1px solid rgba(52,211,153,.35);border-radius:999px;padding:2px 9px;font-size:11.5px;font-weight:700}.tiny-sel{padding:2px 8px;font-size:11.5px;border-radius:999px}.badge{font-size:11px;padding:2px 8px;border-radius:999px;background:#0d1413;color:var(--muted)}.badge.sale{background:rgba(251,191,36,.2);color:var(--gold);font-weight:800}.badge.done{background:rgba(52,211,153,.22);color:var(--mint);font-weight:800}.badge.list{color:var(--mint)}.badge.loc{color:var(--sky)}.note-card{background:var(--surface2);border:1px solid var(--border);border-radius:14px;padding:12px 14px;margin-bottom:10px}.note-card.pinned{border-color:rgba(251,191,36,.45)}.note-top{display:flex;justify-content:space-between;align-items:center;gap:8px}.note-body{margin:6px 0;white-space:pre-wrap;line-height:1.45}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:9px 0;border-top:1px solid rgba(255,255,255,.08)}.row:first-child{border-top:none}.muted-sm,.empty{font-size:12px;color:var(--muted)}.