"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v1.9.0";
const PORT = Number(process.env.PORT || 3855);
const PREFERRED_DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "assets");
const MAX_BODY_BYTES = 10 * 1024 * 1024;

const FALLBACK_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">',
  '  <rect x="16" y="16" width="480" height="480" rx="112" fill="#0d1f1a" stroke="#34d399" stroke-width="8"/>',
  '  <rect x="128" y="120" width="256" height="272" rx="24" fill="#f8fafc"/>',
  '  <text x="256" y="458" text-anchor="middle" fill="#a7f3d0" font-size="28" font-weight="800" font-family="sans-serif">LEDGER</text>',
  '</svg>'
].join("\n");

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

// --- Data Layer (isolated from HTTP boot) ---
const dataLayer = {
  ready: false,
  writable: false,
  activeDir: "/tmp/sedhai-ledger-mem",
  ledgerFile: "",
  backupFile: "",
  backupsDir: "",
  warning: "Initializing data layer...",
  ledger: defaultLedger(),
  dirty: false,
  saving: false,
  sseClients: new Set()
};

function safeJsonParse(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try { return JSON.parse(raw); } catch {
    const cut = Math.max(raw.lastIndexOf("}"), raw.lastIndexOf("]"));
    if (cut > 0) { try { return JSON.parse(raw.slice(0, cut + 1)); } catch {} }
    return null;
  }
}

function normalizeList(val, limit = 32) {
  const arr = Array.isArray(val) ? val : String(val || "").split(",");
  return Array.from(new Set(arr.map((s) => String(s || "").trim().slice(0, limit)).filter(Boolean)));
}

function coerceLedger(raw) {
  const base = defaultLedger();
  if (!raw || typeof raw !== "object") return base;
  const root = raw.ledger || raw.backup || raw.snapshot || raw;
  if (Array.isArray(root)) {
    return Object.assign(base, {
      items: root.map((x, i) => ({
        id: String((x && x.id) || `imp-${i}`),
        listId: (x && x.listId) || "list-default",
        name: String((x && (x.name || x.title)) || "Item").slice(0, 80),
        variant: String((x && x.variant) || "").slice(0, 60),
        location: String((x && x.location) || "").slice(0, 40),
        stores: normalizeList(x && (x.stores || x.store)),
        salePrice: x && x.salePrice != null ? x.salePrice : null,
        onSale: Boolean(x && (x.onSale || x.salePrice != null)),
        bought: Boolean(x && x.bought),
        addedBy: String((x && x.addedBy) || "Recovered")
      }))
    });
  }
  const lists = Array.isArray(root.lists) && root.lists.length ? root.lists : base.lists;
  if (!lists.some((l) => l && l.isDefault)) lists[0].isDefault = true;
  return Object.assign(base, root, {
    version: Number(root.version || 1),
    users: Array.isArray(root.users) ? root.users : [],
    sessions: root.sessions && typeof root.sessions === "object" ? root.sessions : {},
    shares: root.shares && typeof root.shares === "object" ? root.shares : {},
    lists,
    stores: Array.isArray(root.stores) && root.stores.length ? root.stores : base.stores,
    locations: Array.isArray(root.locations) && root.locations.length ? root.locations : base.locations,
    items: Array.isArray(root.items) ? root.items : [],
    history: Array.isArray(root.history) ? root.history : [],
    notes: Array.isArray(root.notes) ? root.notes : [],
    updatedAt: root.updatedAt || new Date().toISOString()
  });
}

function probeWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `.probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(f, "ok", "utf8");
    fs.unlinkSync(f);
    return true;
  } catch { return false; }
}

function flushDataToDisk(createSnap = false) {
  if (!dataLayer.writable || dataLayer.saving) return;
  dataLayer.saving = true;
  try {
    dataLayer.ledger.version = Number(dataLayer.ledger.version || 1) + 1;
    dataLayer.ledger.updatedAt = new Date().toISOString();
    const body = JSON.stringify(dataLayer.ledger, null, 2);
    const tmp = `${dataLayer.ledgerFile}.tmp.${process.pid}`;
    try { if (fs.existsSync(dataLayer.ledgerFile)) fs.copyFileSync(dataLayer.ledgerFile, dataLayer.backupFile); } catch {}
    fs.writeFileSync(tmp, body, "utf8");
    fs.renameSync(tmp, dataLayer.ledgerFile);
    if (createSnap && dataLayer.backupsDir) {
      try {
        fs.mkdirSync(dataLayer.backupsDir, { recursive: true });
        const snap = path.join(dataLayer.backupsDir, `ledger-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
        fs.writeFileSync(snap, JSON.stringify(Object.assign({}, dataLayer.ledger, { sessions: {} }), null, 2), "utf8");
      } catch {}
    }
    dataLayer.dirty = false;
  } catch (err) {
    dataLayer.warning = `Disk write paused (${err.message}); keeping data in memory.`;
  } finally {
    dataLayer.saving = false;
  }
}

function markDirty(createSnap = false) {
  dataLayer.dirty = true;
  broadcastSync();
  setImmediate(() => flushDataToDisk(createSnap));
}

function broadcastSync() {
  const msg = `event: sync\ndata: ${JSON.stringify({ version: dataLayer.ledger.version, updatedAt: dataLayer.ledger.updatedAt })}\n\n`;
  for (const res of dataLayer.sseClients) {
    try { res.write(msg); } catch { dataLayer.sseClients.delete(res); }
  }
}

function initDataAsync() {
  const candidates = [PREFERRED_DATA_DIR, "/tmp/sedhai-ledger-data"];
  let chosen = null;
  for (const d of candidates) {
    if (probeWritable(d)) { chosen = d; break; }
  }
  if (chosen) {
    dataLayer.writable = true;
    dataLayer.activeDir = chosen;
    dataLayer.ledgerFile = path.join(chosen, "ledger.json");
    dataLayer.backupFile = path.join(chosen, "ledger.json.bak");
    dataLayer.backupsDir = path.join(chosen, "backups");
    dataLayer.warning = chosen === PREFERRED_DATA_DIR
      ? ""
      : `Using fallback '${chosen}' (mount '${PREFERRED_DATA_DIR}' not writable by container user).`;

    const files = [dataLayer.ledgerFile, dataLayer.backupFile];
    for (const fp of files) {
      try {
        if (fs.existsSync(fp)) {
          const parsed = safeJsonParse(fs.readFileSync(fp, "utf8"));
          if (parsed) { dataLayer.ledger = coerceLedger(parsed); break; }
        }
      } catch {}
    }
    flushDataToDisk(false);
  } else {
    dataLayer.writable = false;
    dataLayer.warning = "No writable directory found; running in memory mode.";
  }
  dataLayer.ready = true;
}

function hashPin(pin, salt = crypto.randomBytes(16).toString("hex")) {
  return `${salt}:${crypto.scryptSync(String(pin), salt, 64).toString("hex")}`;
}
function verifyPin(pin, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, hex] = stored.split(":");
  const a = crypto.scryptSync(String(pin), salt, 64);
  const b = Buffer.from(hex, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function getDefaultListId() {
  const def = dataLayer.ledger.lists.find((l) => l.isDefault) || dataLayer.ledger.lists[0];
  return def ? def.id : "list-default";
}
function ensureShareToken(listId) {
  const found = Object.entries(dataLayer.ledger.shares).find(([, v]) => v && v.listId === listId);
  if (found) return found[0];
  const t = crypto.randomBytes(8).toString("hex");
  dataLayer.ledger.shares[t] = { listId, createdAt: new Date().toISOString() };
  return t;
}
function getUser(req, url) {
  const tok = String(req.headers["x-session-token"] || url.searchParams.get("token") || "").trim();
  const s = tok && dataLayer.ledger.sessions[tok];
  if (!s) return null;
  return dataLayer.ledger.users.find((u) => u.id === s.userId) || null;
}
function snapshot(user) {
  const shares = {};
  dataLayer.ledger.lists.forEach((l) => { shares[l.id] = ensureShareToken(l.id); });
  return {
    version: dataLayer.ledger.version,
    appVersion: APP_VERSION,
    updatedAt: dataLayer.ledger.updatedAt,
    storageReady: dataLayer.ready,
    storageWritable: dataLayer.writable,
    activeDataDir: dataLayer.activeDir,
    storageWarning: dataLayer.warning,
    defaultListId: getDefaultListId(),
    user: { id: user.id, username: user.username, role: user.role },
    lists: dataLayer.ledger.lists,
    shares,
    stores: dataLayer.ledger.stores,
    locations: dataLayer.ledger.locations,
    items: dataLayer.ledger.items,
    history: dataLayer.ledger.history.slice(0, 300),
    notes: dataLayer.ledger.notes
  };
}
function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "", bytes = 0;
    req.on("data", (c) => { bytes += c.length; if (bytes > MAX_BODY_BYTES) { reject(new Error("Large")); req.destroy(); return; } raw += c.toString("utf8"); });
    req.on("end", () => resolve(safeJsonParse(raw) || {}));
    req.on("error", () => resolve({}));
  });
}
function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}

const CLIENT_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Sedhai Ledger (${APP_VERSION})</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#0b1110;color:#f3f7f5}.wrap{max-width:920px;margin:0 auto;padding:20px}.panel{background:#131c1a;border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:16px;margin-bottom:12px}.warn{background:rgba(251,191,36,.15);border:1px solid #fbbf24;color:#fbbf24;border-radius:12px;padding:10px 14px;margin-bottom:12px;font-size:13px}input,button,select{font:inherit;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:#0d1413;color:#f3f7f5;padding:9px 12px}button{background:#34d399;color:#05261b;font-weight:800;border:none;cursor:pointer}.row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 0;border-top:1px solid rgba(255,255,255,.08)}.pill{font-size:11px;padding:2px 8px;border-radius:999px;background:#1b2724;color:#34d399}</style></head><body><div class="wrap"><div id="warn" class="warn" style="display:none"></div><div id="auth" class="panel"><h2>Sedhai Ledger (${APP_VERSION})</h2><form id="authForm" style="display:flex;gap:8px;flex-wrap:wrap"><input id="u" required placeholder="Username"/><input id="p" type="password" required placeholder="PIN (4+)" minlength="4"/><button id="authBtn" type="submit">Continue</button></form></div><div id="app" style="display:none"><div class="panel" style="display:flex;justify-content:space-between;align-items:center"><strong id="who"></strong><span id="meta" class="pill"></span></div><form id="addForm" class="panel" style="display:flex;gap:8px;flex-wrap:wrap"><input id="name" required placeholder="Item to buy" style="flex:1"/><input id="stores" placeholder="Stores (comma)"/><button type="submit">Add</button></form><div id="items" class="panel"></div></div></div><script>(function(){const K='sedhai_ledger_tok';let tok=localStorage.getItem(K)||'',st=null;async function api(u,m,b){const h={'Content-Type':'application/json'};if(tok)h['x-session-token']=tok;const r=await fetch(u,{method:m||'GET',headers:h,body:b?JSON.stringify(b):undefined});return r.json()}function render(){if(!st)return;document.getElementById('auth').style.display='none';document.getElementById('app').style.display='block';document.getElementById('who').textContent='👤 '+st.user.username;document.getElementById('meta').textContent=(st.storageWritable?'Disk':'Memory')+' • '+st.activeDataDir;const w=document.getElementById('warn');w.textContent=st.storageWarning||'';w.style.display=st.storageWarning?'block':'none';const box=document.getElementById('items');box.innerHTML='';(st.items||[]).filter(i=>!i.bought).forEach(i=>{const row=document.createElement('div');row.className='row';row.innerHTML='<div><strong>'+i.name+'</strong> <span class="pill">'+(i.stores||[]).join(', ')+'</span></div>';const b=document.createElement('button');b.textContent='Bought';b.onclick=async()=>{const d=await api('/api/items/'+i.id+'/toggle','POST',{});if(d.ok){st=d.snapshot;render()}};row.appendChild(b);box.appendChild(row)})}async function boot(){const s=await api('/api/auth/status');document.getElementById('authBtn').textContent=s.hasUsers?'PIN Login':'Create Leader';if(tok){const d=await api('/api/state');if(d.ok){st=d.snapshot;render();return}}document.getElementById('authForm').onsubmit=async e=>{e.preventDefault();const ep=s.hasUsers?'/api/auth/login':'/api/auth/setup';const d=await api(ep,'POST',{username:document.getElementById('u').value.trim(),pin:document.getElementById('p').value.trim()});if(d.ok){tok=d.token;localStorage.setItem(K,tok);st=d.snapshot;render()}else alert(d.error||'Auth failed')};document.getElementById('addForm').onsubmit=async e=>{e.preventDefault();const d=await api('/api/items','POST',{name:document.getElementById('name').value.trim(),stores:document.getElementById('stores').value.split(',').map(x=>x.trim()).filter(Boolean)});if(d.ok){st=d.snapshot;document.getElementById('name').value='';render()}}}boot()})()</script></body></html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "sedhai-ledger", version: APP_VERSION, storageReady: dataLayer.ready, storageWritable: dataLayer.writable, activeDataDir: dataLayer.activeDir, warning: dataLayer.warning });
  }
  if (req.method === "GET" && (url.pathname === "/assets/icon.svg" || url.pathname === "/favicon.ico")) {
    const p = path.join(ASSETS_DIR, "icon.svg");
    res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8" });
    return fs.existsSync(p) ? fs.createReadStream(p).pipe(res) : res.end(FALLBACK_SVG);
  }
  if (req.method === "GET" && url.pathname === "/api/auth/status") {
    return sendJson(res, 200, { ok: true, hasUsers: dataLayer.ledger.users.length > 0, storageReady: dataLayer.ready });
  }
  if (req.method === "POST" && (url.pathname === "/api/auth/setup" || url.pathname === "/api/auth/login")) {
    const body = await parseBody(req).catch(() => ({}));
    const username = String(body.username || "").trim().slice(0, 24);
    const pin = String(body.pin || "").trim();
    if (!username || pin.length < 4) return sendJson(res, 400, { ok: false, error: "Username & 4+ digit PIN required" });
    let user;
    if (url.pathname.endsWith("/setup")) {
      if (dataLayer.ledger.users.length > 0) return sendJson(res, 409, { ok: false, error: "Already set up" });
      user = { id: crypto.randomUUID().slice(0, 8), username, role: "Leader", pinHash: hashPin(pin) };
      dataLayer.ledger.users.push(user);
    } else {
      user = dataLayer.ledger.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
      if (!user || !verifyPin(pin, user.pinHash)) return sendJson(res, 401, { ok: false, error: "Invalid PIN" });
    }
    const token = crypto.randomBytes(24).toString("hex");
    dataLayer.ledger.sessions[token] = { userId: user.id, createdAt: new Date().toISOString() };
    markDirty(true);
    return sendJson(res, 200, { ok: true, token, snapshot: snapshot(user) });
  }
  const user = getUser(req, url);
  if (req.method === "GET" && url.pathname === "/api/stream") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write(`event: sync\ndata: ${JSON.stringify({ version: dataLayer.ledger.version })}\n\n`);
    dataLayer.sseClients.add(res);
    req.on("close", () => dataLayer.sseClients.delete(res));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/state") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }
  if (req.method === "POST" && url.pathname === "/api/items") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    const body = await parseBody(req).catch(() => ({}));
    const name = String(body.name || "").trim().slice(0, 80);
    if (!name) return sendJson(res, 400, { ok: false, error: "Name required" });
    dataLayer.ledger.items.unshift({ id: crypto.randomUUID().slice(0, 8), listId: getDefaultListId(), name, stores: normalizeList(body.stores), bought: false, addedBy: user.username });
    markDirty(false);
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }
  const tMatch = url.pathname.match(/^\/api\/items\/([a-zA-Z0-9-]+)\/toggle$/);
  if (req.method === "POST" && tMatch) {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    const item = dataLayer.ledger.items.find((x) => x.id === tMatch[1]);
    if (item) { item.bought = !item.bought; markDirty(false); }
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(CLIENT_HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Ledger (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
  setImmediate(initDataAsync);
});