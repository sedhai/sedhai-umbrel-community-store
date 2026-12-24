"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v1.9.1";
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
        warning = `Write fallback active: '${PREFERRED_DATA_DIR}' not writable; using '${dir}'.`;
      }
      break;
    }
  }

  if (!writable) {
    warning = "Memory fallback active: no writable data directory found.";
  }

  const backupsDir = path.join(activeDir, "backups");
  if (writable) safeMkdir(backupsDir);

  return {
    dataDir: activeDir,
    backupsDir,
    ledgerFile: path.join(activeDir, "ledger.json"),
    backupFile: path.join(activeDir, "ledger.json.bak"),
    writable,
    warning
  };
}

const STORAGE = resolveStoragePaths();
safeMkdir(ASSETS_DIR);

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
      { id: "list-everyday", name: "Everyday Shopping", kind: "everyday", location: "", isDefault: true },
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

function normalizeList(val, limit = 32) {
  const arr = Array.isArray(val) ? val : String(val || "").split(",");
  return Array.from(new Set(arr.map((s) => String(s || "").trim().slice(0, limit)).filter(Boolean)));
}

function safeJsonParse(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    const cut = Math.max(raw.lastIndexOf("}"), raw.lastIndexOf("]"));
    if (cut > 0) {
      try { return JSON.parse(raw.slice(0, cut + 1)); } catch {}
    }
    return null;
  }
}

function coerceLegacyPayload(raw) {
  const base = defaultLedger();
  if (!raw || typeof raw !== "object") return base;
  const root = raw.ledger || raw.backup || raw.snapshot || raw;
  const lists = Array.isArray(root.lists) && root.lists.length ? root.lists : base.lists;
  if (!lists.some((l) => l && l.isDefault)) lists[0].isDefault = true;
  const defaultId = (lists.find((l) => l.isDefault) || lists[0]).id;

  const notes = (Array.isArray(root.notes) ? root.notes : []).map((n) => ({
    id: (n && n.id) || crypto.randomUUID().slice(0, 8),
    scope: n && n.scope === "event" ? "event" : "everyday",
    listId: (n && n.listId) || defaultId,
    title: String((n && n.title) || "Note").slice(0, 80),
    body: String((n && n.body) || "").slice(0, 4000),
    pinned: Boolean(n && n.pinned),
    updatedAt: (n && n.updatedAt) || new Date().toISOString()
  }));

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
    notes,
    updatedAt: root.updatedAt || new Date().toISOString()
  });
}

let storageWarning = STORAGE.warning;

function writeSnapshotFile(target) {
  if (!STORAGE.writable) return;
  try {
    safeMkdir(STORAGE.backupsDir);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const out = path.join(STORAGE.backupsDir, `ledger-${stamp}.json`);
    fs.writeFileSync(out, JSON.stringify(Object.assign({}, target, { sessions: {} }), null, 2), "utf8");
  } catch {}
}

function saveLedger(target, createSnapshot = false) {
  const data = target || ledger;
  data.version = Number(data.version || 1) + 1;
  data.updatedAt = new Date().toISOString();
  if (!STORAGE.writable) return;
  const serialized = JSON.stringify(data, null, 2);
  const tmp = `${STORAGE.ledgerFile}.tmp.${process.pid}`;
  try {
    if (fs.existsSync(STORAGE.ledgerFile)) {
      try { fs.copyFileSync(STORAGE.ledgerFile, STORAGE.backupFile); } catch {}
    }
    fs.writeFileSync(tmp, serialized, "utf8");
    fs.renameSync(tmp, STORAGE.ledgerFile);
    if (createSnapshot) writeSnapshotFile(data);
    storageWarning = STORAGE.warning;
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    storageWarning = `Write fallback active (${err.message})`;
  }
}

function loadLedger() {
  const sources = [
    STORAGE.ledgerFile,
    path.join(PREFERRED_DATA_DIR, "ledger.json"),
    STORAGE.backupFile,
    path.join(PREFERRED_DATA_DIR, "ledger.json.bak")
  ];
  for (const src of sources) {
    try {
      if (fs.existsSync(src)) {
        const parsed = safeJsonParse(fs.readFileSync(src, "utf8"));
        if (parsed) return coerceLegacyPayload(parsed);
      }
    } catch {}
  }
  const initial = defaultLedger();
  saveLedger(initial, false);
  return initial;
}

let ledger = loadLedger();
const sseClients = new Set();

function broadcastSync() {
  const frame = `event: sync\ndata: ${JSON.stringify({ version: ledger.version, updatedAt: ledger.updatedAt })}\n\n`;
  for (const res of sseClients) {
    try { res.write(frame); } catch { sseClients.delete(res); }
  }
}

function getUser(req, url) {
  const tok = String(req.headers["x-session-token"] || url.searchParams.get("token") || "").trim();
  const sess = tok && ledger.sessions[tok];
  if (!sess) return null;
  return ledger.users.find((u) => u.id === sess.userId) || null;
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "", size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) { reject(new Error("Too large")); req.destroy(); return; }
      raw += c.toString("utf8");
    });
    req.on("end", () => resolve(safeJsonParse(raw) || {}));
    req.on("error", () => resolve({}));
  });
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}

function snapshot(user) {
  return {
    version: ledger.version,
    appVersion: APP_VERSION,
    updatedAt: ledger.updatedAt,
    storageWarning,
    activeDataDir: STORAGE.dataDir,
    user: { id: user.id, username: user.username, role: user.role },
    lists: ledger.lists,
    stores: ledger.stores,
    locations: ledger.locations,
    items: ledger.items,
    history: ledger.history.slice(0, 300),
    notes: ledger.notes
  };
}

const CLIENT_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Sedhai Ledger (${APP_VERSION})</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#0b1110;color:#f3f7f5}.wrap{max-width:920px;margin:0 auto;padding:20px}.panel{background:#131c1a;border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:16px;margin-bottom:12px}.warn{background:rgba(251,191,36,.15);border:1px solid #fbbf24;color:#fbbf24;border-radius:12px;padding:10px 14px;margin-bottom:12px;font-size:13px}input,button{font:inherit;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:#0d1413;color:#f3f7f5;padding:9px 12px}button{background:#34d399;color:#05261b;font-weight:800;border:none;cursor:pointer}.row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 0;border-top:1px solid rgba(255,255,255,.08)}</style></head><body><div class="wrap"><div id="warn" class="warn" style="display:none"></div><div id="auth" class="panel"><h2>Sedhai Ledger (${APP_VERSION})</h2><form id="authForm" style="display:flex;gap:8px;flex-wrap:wrap"><input id="u" required placeholder="Username"/><input id="p" type="password" required placeholder="PIN (4+)" minlength="4"/><button id="authBtn" type="submit">Continue</button></form></div><div id="app" style="display:none"><div class="panel" style="display:flex;justify-content:space-between"><strong id="who"></strong><span id="meta"></span></div><form id="addForm" class="panel" style="display:flex;gap:8px;flex-wrap:wrap"><input id="name" required placeholder="Item to buy" style="flex:1"/><input id="stores" placeholder="Stores (comma)"/><button type="submit">Add</button></form><div id="items" class="panel"></div></div></div><script>(function(){const K='sedhai_ledger_tok';let tok=localStorage.getItem(K)||'',st=null;async function api(u,m,b){const h={'Content-Type':'application/json'};if(tok)h['x-session-token']=tok;const r=await fetch(u,{method:m||'GET',headers:h,body:b?JSON.stringify(b):undefined});return r.json()}function render(){if(!st)return;document.getElementById('auth').style.display='none';document.getElementById('app').style.display='block';document.getElementById('who').textContent='👤 '+st.user.username;document.getElementById('meta').textContent=st.activeDataDir;const w=document.getElementById('warn');w.textContent=st.storageWarning||'';w.style.display=st.storageWarning?'block':'none';const box=document.getElementById('items');box.innerHTML='';(st.items||[]).filter(i=>!i.bought).forEach(i=>{const row=document.createElement('div');row.className='row';row.innerHTML='<strong>'+i.name+'</strong> <span>'+(i.stores||[]).join(', ')+'</span>';const b=document.createElement('button');b.textContent='Bought';b.onclick=async()=>{const d=await api('/api/items/'+i.id+'/toggle','POST',{});if(d.ok){st=d.snapshot;render()}};row.appendChild(b);box.appendChild(row)})}async function boot(){const s=await api('/api/auth/status');document.getElementById('authBtn').textContent=s.hasUsers?'PIN Login':'Create Leader';if(tok){const d=await api('/api/state');if(d.ok){st=d.snapshot;render();return}}document.getElementById('authForm').onsubmit=async e=>{e.preventDefault();const ep=s.hasUsers?'/api/auth/login':'/api/auth/setup';const d=await api(ep,'POST',{username:document.getElementById('u').value.trim(),pin:document.getElementById('p').value.trim()});if(d.ok){tok=d.token;localStorage.setItem(K,tok);st=d.snapshot;render()}else alert(d.error||'Auth failed')};document.getElementById('addForm').onsubmit=async e=>{e.preventDefault();const d=await api('/api/items','POST',{name:document.getElementById('name').value.trim(),stores:document.getElementById('stores').value.split(',').map(x=>x.trim()).filter(Boolean)});if(d.ok){st=d.snapshot;document.getElementById('name').value='';render()}}}boot()})()</script></body></html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "sedhai-ledger", version: APP_VERSION, writable: STORAGE.writable, activeDataDir: STORAGE.dataDir, storageWarning });
  }
  if (req.method === "GET" && (url.pathname === "/assets/icon.svg" || url.pathname === "/favicon.ico")) {
    res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8" });
    return fs.existsSync(iconPath) ? fs.createReadStream(iconPath).pipe(res) : res.end(FALLBACK_SVG);
  }
  if (req.method === "GET" && url.pathname === "/api/auth/status") {
    return sendJson(res, 200, { ok: true, hasUsers: ledger.users.length > 0 });
  }
  if (req.method === "POST" && (url.pathname === "/api/auth/setup" || url.pathname === "/api/auth/login")) {
    const body = await parseBody(req).catch(() => ({}));
    const username = String(body.username || "").trim().slice(0, 24);
    const pin = String(body.pin || "").trim();
    if (!username || pin.length < 4) return sendJson(res, 400, { ok: false, error: "Username & 4+ digit PIN required" });
    let user;
    if (url.pathname.endsWith("/setup")) {
      if (ledger.users.length > 0) return sendJson(res, 409, { ok: false, error: "Already set up" });
      user = { id: crypto.randomUUID().slice(0, 8), username, role: "Leader", pinHash: hashPin(pin) };
      ledger.users.push(user);
    } else {
      user = dataLayerUser(username);
      if (!user || !verifyPin(pin, user.pinHash)) return sendJson(res, 401, { ok: false, error: "Invalid PIN" });
    }
    const token = crypto.randomBytes(24).toString("hex");
    ledger.sessions[token] = { userId: user.id, createdAt: new Date().toISOString() };
    saveLedger(ledger, true);
    return sendJson(res, 200, { ok: true, token, snapshot: snapshot(user) });
  }
  const user = getUser(req, url);
  if (req.method === "GET" && url.pathname === "/api/stream") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write(`event: sync\ndata: ${JSON.stringify({ version: ledger.version })}\n\n`);
    sseClients.add(res);
    req.on("close", () => sseClients.delete(res));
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
    const defaultId = (ledger.lists.find((l) => l.isDefault) || ledger.lists[0] || { id: "list-everyday" }).id;
    ledger.items.unshift({ id: crypto.randomUUID().slice(0, 8), listId: defaultId, name, stores: normalizeList(body.stores), bought: false, addedBy: user.username });
    saveLedger(ledger, false);
    broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }
  const tMatch = url.pathname.match(/^\/api\/items\/([a-zA-Z0-9-]+)\/toggle$/);
  if (req.method === "POST" && tMatch) {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    const item = ledger.items.find((x) => x.id === tMatch[1]);
    if (item) { item.bought = !item.bought; saveLedger(ledger, false); broadcastSync(); }
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(CLIENT_HTML);
});

function dataLayerUser(username) {
  return ledger.users.find((u) => u.username.toLowerCase() === username.toLowerCase()) || null;
}

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Ledger (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});