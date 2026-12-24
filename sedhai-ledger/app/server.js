"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v3.0.0";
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
    version: 3,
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

  const history = Array.isArray(root.history)
    ? root.history
    : Array.isArray(root.purchases)
      ? root.purchases.map((p) => ({
          id: (p && p.id) || crypto.randomUUID().slice(0, 8),
          listId: (p && p.listId) || defaultId,
          name: (p && p.name) || "Item",
          variant: (p && p.variant) || "",
          stores: normalizeList(p && (p.stores || p.store)),
          store: (p && p.store) || "General",
          salePrice: p && p.salePrice != null ? p.salePrice : null,
          boughtBy: (p && p.boughtBy) || "Family",
          boughtAt: (p && p.boughtAt) || new Date().toISOString()
        }))
      : [];

  return Object.assign(base, root, {
    version: Number(root.version || 3),
    users: Array.isArray(root.users) ? root.users : [],
    sessions: root.sessions && typeof root.sessions === "object" ? root.sessions : {},
    shares: root.shares && typeof root.shares === "object" ? root.shares : {},
    lists,
    stores: Array.isArray(root.stores) && root.stores.length ? root.stores : base.stores,
    locations: Array.isArray(root.locations) && root.locations.length ? root.locations : base.locations,
    items: Array.isArray(root.items) ? root.items : [],
    history,
    notes,
    updatedAt: root.updatedAt || new Date().toISOString()
  });
}

let storageWarning = STORAGE.warning;

function ensureShareToken(listId) {
  const found = Object.entries(ledger.shares).find(([, v]) => v && v.listId === listId);
  if (found) return found[0];
  const token = crypto.randomBytes(8).toString("hex");
  ledger.shares[token] = { listId, createdAt: new Date().toISOString() };
  return token;
}

function listSnapshots() {
  if (!STORAGE.writable) return [];
  try {
    return fs.readdirSync(STORAGE.backupsDir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .reverse()
      .map((name) => {
        const st = fs.statSync(path.join(STORAGE.backupsDir, name));
        return { name, sizeBytes: st.size, modifiedAt: st.mtime.toISOString() };
      });
  } catch {
    return [];
  }
}

function writeSnapshotFile(target) {
  if (!STORAGE.writable) return;
  try {
    safeMkdir(STORAGE.backupsDir);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const out = path.join(STORAGE.backupsDir, `ledger-${stamp}.json`);
    fs.writeFileSync(out, JSON.stringify(Object.assign({}, target, { sessions: {} }), null, 2), "utf8");
    const files = fs.readdirSync(STORAGE.backupsDir).filter((f) => f.endsWith(".json")).sort();
    while (files.length > 25) {
      const oldest = files.shift();
      try { fs.unlinkSync(path.join(STORAGE.backupsDir, oldest)); } catch {}
    }
  } catch {}
}

function saveLedger(target, createSnapshot = false) {
  const data = target || ledger;
  data.version = Number(data.version || 3) + 1;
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

function dataLayerUser(username) {
  return ledger.users.find((u) => u.username.toLowerCase() === String(username || "").toLowerCase()) || null;
}

function scanRecoveryCandidates(maxDepth = 3) {
  const roots = [
    STORAGE.dataDir,
    PREFERRED_DATA_DIR,
    STORAGE.backupsDir,
    "/app",
    "/data",
    path.resolve(PREFERRED_DATA_DIR, "..")
  ];
  const seenDirs = new Set();
  const seenFiles = new Set();
  const candidates = [];

  function walk(dir, depth) {
    if (depth > maxDepth || candidates.length >= 80) return;
    let realDir = dir;
    try { realDir = fs.realpathSync(dir); } catch {}
    if (seenDirs.has(realDir)) return;
    seenDirs.add(realDir);

    let entries;
    try { entries = fs.readdirSync(realDir, { withFileTypes: true }); } catch { return; }

    for (const ent of entries) {
      if (candidates.length >= 80) break;
      if (ent.name === "node_modules" || ent.name === ".git") continue;
      const full = path.join(realDir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        if (seenFiles.has(full)) continue;
        seenFiles.add(full);
        const lower = ent.name.toLowerCase();
        const looksLikeData =
          lower.includes("ledger") ||
          lower.includes("backup") ||
          lower.includes("snapshot") ||
          lower.endsWith(".bak") ||
          lower.includes(".tmp") ||
          lower.endsWith(".json");
        if (!looksLikeData) continue;
        try {
          const st = fs.statSync(full);
          if (st.size === 0 || st.size > 20 * 1024 * 1024) continue;
          const parsed = safeJsonParse(fs.readFileSync(full, "utf8"));
          if (!parsed || typeof parsed !== "object") continue;
          const coerced = coerceLegacyPayload(parsed);
          candidates.push({
            path: full,
            name: ent.name,
            sizeBytes: st.size,
            modifiedAt: st.mtime.toISOString(),
            counts: {
              lists: coerced.lists.length,
              items: coerced.items.length,
              history: coerced.history.length,
              notes: coerced.notes.length,
              users: coerced.users.length
            }
          });
        } catch {}
      }
    }
  }

  for (const r of roots) walk(r, 0);
  return candidates;
}

function mergeLedgerData(incoming) {
  const src = coerceLegacyPayload(incoming);
  const itemIds = new Set(ledger.items.map((i) => i.id));
  for (const item of src.items) {
    if (!itemIds.has(item.id)) { ledger.items.push(item); itemIds.add(item.id); }
  }
  const histKeys = new Set(ledger.history.map((h) => h.id || `${h.name}|${h.boughtAt}`));
  for (const h of src.history) {
    const k = h.id || `${h.name}|${h.boughtAt}`;
    if (!histKeys.has(k)) { ledger.history.push(h); histKeys.add(k); }
  }
  const noteIds = new Set(ledger.notes.map((n) => n.id));
  for (const n of src.notes) {
    if (!noteIds.has(n.id)) { ledger.notes.push(n); noteIds.add(n.id); }
  }
  const listIds = new Set(ledger.lists.map((l) => l.id));
  for (const l of src.lists) {
    if (!listIds.has(l.id)) { ledger.lists.push(Object.assign({}, l, { isDefault: false })); listIds.add(l.id); }
  }
  ledger.stores = normalizeList(ledger.stores.concat(src.stores));
  ledger.locations = normalizeList(ledger.locations.concat(src.locations));
  ledger.shares = Object.assign({}, src.shares, ledger.shares);
}

function buildHistoryCsv() {
  const header = "name,variant,store,boughtBy,boughtAt,salePrice";
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = (ledger.history || []).map((h) =>
    [h.name, h.variant || "", h.store || "", h.boughtBy || "", h.boughtAt || "", h.salePrice ?? ""].map(esc).join(",")
  );
  return [header].concat(lines).join("\n");
}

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
  const shares = {};
  ledger.lists.forEach((l) => { shares[l.id] = ensureShareToken(l.id); });
  return {
    version: ledger.version,
    appVersion: APP_VERSION,
    updatedAt: ledger.updatedAt,
    storageWarning,
    activeDataDir: STORAGE.dataDir,
    user: { id: user.id, username: user.username, role: user.role },
    lists: ledger.lists,
    shares,
    stores: ledger.stores,
    locations: ledger.locations,
    items: ledger.items,
    history: ledger.history.slice(0, 300),
    notes: ledger.notes,
    snapshots: listSnapshots()
  };
}

function buildShareHtml(shareToken, listObj) {
  const safeName = String(listObj.name || "Shared Checklist").replace(/[<>&"]/g, "");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${safeName} — note.sedhai.com</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#0b1110;color:#f3f7f5}.wrap{max-width:760px;margin:0 auto;padding:20px}.panel{background:#131c1a;border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:14px}.row{display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:12px;margin-bottom:8px;background:#1b2724;cursor:pointer}.row.bought{opacity:.75;text-decoration:line-through;color:#a7f3d0}.chk{width:22px;height:22px;border-radius:6px;border:2px solid #34d399;display:flex;align-items:center;justify-content:center;font-weight:900}</style></head><body><div class="wrap"><h2 id="t">${safeName}</h2><div id="box" class="panel"></div></div><script>(function(){const tok=${JSON.stringify(shareToken)};async function load(){const r=await fetch('/api/share/'+encodeURIComponent(tok));const d=await r.json();if(!d.ok)return;document.getElementById('t').textContent=d.list.name;const box=document.getElementById('box');box.innerHTML='';(d.items||[]).forEach(i=>{const row=document.createElement('div');row.className='row'+(i.bought?' bought':'');const chk=document.createElement('div');chk.className='chk';chk.textContent=i.bought?'✓':'';const span=document.createElement('span');span.textContent=i.name+(i.variant?' ('+i.variant+')':'');row.appendChild(chk);row.appendChild(span);row.onclick=async()=>{await fetch('/api/share/'+encodeURIComponent(tok)+'/toggle/'+encodeURIComponent(i.id),{method:'POST'});load()};box.appendChild(row)})}load();setInterval(load,8000)})()</script></body></html>`;
}

const CLIENT_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Sedhai Ledger (${APP_VERSION})</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#0b1110;color:#f3f7f5}.wrap{max-width:960px;margin:0 auto;padding:20px}.panel{background:#131c1a;border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:16px;margin-bottom:12px}.warn{background:rgba(251,191,36,.15);border:1px solid #fbbf24;color:#fbbf24;border-radius:12px;padding:10px 14px;margin-bottom:12px;font-size:13px}input,button{font:inherit;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:#0d1413;color:#f3f7f5;padding:9px 12px}button{background:#34d399;color:#05261b;font-weight:800;border:none;cursor:pointer}button.ghost{background:#1b2724;color:#f3f7f5;border:1px solid rgba(255,255,255,.12)}.row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:9px 0;border-top:1px solid rgba(255,255,255,.08);flex-wrap:wrap}.pill{font-size:11px;padding:3px 9px;border-radius:999px;background:#1b2724;color:#34d399}.bought{text-decoration:line-through;color:#a7f3d0}</style></head><body><div class="wrap"><div id="warn" class="warn" style="display:none"></div><div id="auth" class="panel"><h2>Sedhai Ledger (${APP_VERSION})</h2><form id="authForm" style="display:flex;gap:8px;flex-wrap:wrap"><input id="u" required placeholder="Username"/><input id="p" type="password" required placeholder="PIN (4+)" minlength="4"/><button id="authBtn" type="submit">Continue</button></form></div><div id="app" style="display:none"><div class="panel" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><strong id="who"></strong><span id="meta" class="pill"></span><div style="display:flex;gap:6px;flex-wrap:wrap"><button id="snapBtn" class="ghost" type="button">Snapshot</button><button id="csvBtn" class="ghost" type="button">CSV</button><button id="scanBtn" class="ghost" type="button">Scan Recovery</button><button id="shareBtn" type="button">Share List</button></div></div><form id="addForm" class="panel" style="display:flex;gap:8px;flex-wrap:wrap"><input id="name" required placeholder="Item to buy" style="flex:1"/><input id="stores" placeholder="Stores (comma)"/><button type="submit">Add</button></form><div id="items" class="panel"></div><div id="recovery" class="panel" style="display:none"></div></div></div><script>(function(){const K='sedhai_ledger_tok';let tok=localStorage.getItem(K)||'',st=null;async function api(u,m,b){const h={'Content-Type':'application/json'};if(tok)h['x-session-token']=tok;const r=await fetch(u,{method:m||'GET',headers:h,body:b?JSON.stringify(b):undefined});if(u==='/api/export/csv')return r.text();return r.json()}function render(){if(!st)return;document.getElementById('auth').style.display='none';document.getElementById('app').style.display='block';document.getElementById('who').textContent='👤 '+st.user.username;document.getElementById('meta').textContent=st.activeDataDir;const w=document.getElementById('warn');w.textContent=st.storageWarning||'';w.style.display=st.storageWarning?'block':'none';const box=document.getElementById('items');box.innerHTML='';(st.items||[]).forEach(i=>{const row=document.createElement('div');row.className='row';row.innerHTML='<span class="'+(i.bought?'bought':'')+'"><strong>'+i.name+'</strong> <span class="pill">'+(i.stores||[]).join(', ')+'</span></span>';const b=document.createElement('button');b.textContent=i.bought?'✓':'Bought';b.onclick=async()=>{const d=await api('/api/items/'+i.id+'/toggle','POST',{});if(d.ok){st=d.snapshot;render()}};row.appendChild(b);box.appendChild(row)})}async function boot(){const s=await api('/api/auth/status');document.getElementById('authBtn').textContent=s.hasUsers?'PIN Login':'Create Leader';if(tok){const d=await api('/api/state');if(d.ok){st=d.snapshot;render();return}}document.getElementById('authForm').onsubmit=async e=>{e.preventDefault();const ep=s.hasUsers?'/api/auth/login':'/api/auth/setup';const d=await api(ep,'POST',{username:document.getElementById('u').value.trim(),pin:document.getElementById('p').value.trim()});if(d.ok){tok=d.token;localStorage.setItem(K,tok);st=d.snapshot;render()}else alert(d.error||'Auth failed')};document.getElementById('addForm').onsubmit=async e=>{e.preventDefault();const d=await api('/api/items','POST',{name:document.getElementById('name').value.trim(),stores:document.getElementById('stores').value.split(',').map(x=>x.trim()).filter(Boolean)});if(d.ok){st=d.snapshot;document.getElementById('name').value='';render()}};document.getElementById('snapBtn').onclick=async()=>{const d=await api('/api/backups/snapshot','POST',{});if(d.ok){st=d.snapshot;alert('Snapshot saved ('+st.snapshots.length+' total)')}};document.getElementById('csvBtn').onclick=async()=>{const csv=await api('/api/export/csv');const blob=new Blob([csv],{type:'text/csv'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='sedhai-ledger-history.csv';a.click()};document.getElementById('scanBtn').onclick=async()=>{const d=await api('/api/recovery/scan');const box=document.getElementById('recovery');box.style.display='block';box.innerHTML='<h3>Recovery Candidates</h3>';(d.candidates||[]).forEach(c=>{const r=document.createElement('div');r.className='row';r.innerHTML='<span><strong>'+c.name+'</strong> ('+c.counts.items+' items, '+c.counts.history+' history)</span>';const b=document.createElement('button');b.textContent='Merge';b.onclick=async()=>{const imp=await api('/api/recovery/import','POST',{path:c.path,mode:'merge'});if(imp.ok){st=imp.snapshot;render()}};r.appendChild(b);box.appendChild(r)})};document.getElementById('shareBtn').onclick=()=>{const def=(st.lists||[]).find(l=>l.isDefault)||(st.lists||[])[0];const tokShare=def&&st.shares&&st.shares[def.id];const url='https://note.sedhai.com/s/'+(tokShare||'');navigator.clipboard?.writeText(url);alert('Share link: '+url)}}boot()})()</script></body></html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "sedhai-ledger", version: APP_VERSION, writable: STORAGE.writable, activeDataDir: STORAGE.dataDir, storageWarning });
  }
  if (req.method === "GET" && (url.pathname === "/assets/icon.svg" || url.pathname === "/favicon.ico")) {
    res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8" });
    return fs.existsSync(iconPath) ? fs.createReadStream(iconPath).pipe(res) : res.end(FALLBACK_SVG);
  }

  const shareMatch = url.pathname.match(/^\/s\/([a-f0-9]+)$/i);
  if (req.method === "GET" && shareMatch) {
    const share = ledger.shares[shareMatch[1]];
    const listObj = share ? ledger.lists.find((l) => l.id === share.listId) : null;
    if (!share || !listObj) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("Shared list not found"); }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(buildShareHtml(shareMatch[1], listObj));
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
        saveLedger(ledger, false);
        broadcastSync();
      }
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === "GET") return sendJson(res, 200, { ok: true, list: listObj, items: ledger.items.filter((i) => i.listId === listObj.id) });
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
  if (req.method === "GET" && url.pathname === "/api/export/csv") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(buildHistoryCsv());
  }
  if (req.method === "POST" && url.pathname === "/api/backups/snapshot") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    writeSnapshotFile(ledger);
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }
  if (req.method === "POST" && url.pathname === "/api/backups/restore-snapshot") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    const body = await parseBody(req).catch(() => ({}));
    const name = path.basename(String(body.name || ""));
    const full = path.join(STORAGE.backupsDir, name);
    if (!name.endsWith(".json") || !fs.existsSync(full)) return sendJson(res, 404, { ok: false, error: "Snapshot not found" });
    const restored = coerceLegacyPayload(safeJsonParse(fs.readFileSync(full, "utf8")));
    restored.users = ledger.users;
    restored.sessions = ledger.sessions;
    ledger = restored;
    saveLedger(ledger, true);
    broadcastSync();
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }
  if (req.method === "GET" && url.pathname === "/api/recovery/scan") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    return sendJson(res, 200, { ok: true, candidates: scanRecoveryCandidates(3) });
  }
  if (req.method === "POST" && url.pathname === "/api/recovery/import") {
    if (!user) return sendJson(res, 401, { ok: false, unauthorized: true });
    const body = await parseBody(req).catch(() => ({}));
    let incoming = body.backup;
    if (!incoming && body.path) {
      const resolved = path.resolve(String(body.path));
      if (!fs.existsSync(resolved)) return sendJson(res, 404, { ok: false, error: "File not found" });
      incoming = safeJsonParse(fs.readFileSync(resolved, "utf8"));
    }
    if (!incoming) return sendJson(res, 400, { ok: false, error: "No valid JSON data" });
    if (body.mode === "replace") {
      const restored = coerceLegacyPayload(incoming);
      restored.users = ledger.users.length ? ledger.users : restored.users;
      restored.sessions = ledger.sessions;
      ledger = restored;
    } else {
      mergeLedgerData(incoming);
    }
    saveLedger(ledger, true);
    broadcastSync();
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
    if (item) {
      item.bought = !item.bought;
      if (item.bought) {
        ledger.history.unshift({ id: crypto.randomUUID().slice(0, 8), listId: item.listId, name: item.name, variant: item.variant || "", stores: item.stores || [], store: (item.stores && item.stores[0]) || "General", salePrice: item.onSale ? item.salePrice : null, boughtBy: user.username, boughtAt: new Date().toISOString() });
        ledger.history = ledger.history.slice(0, 300);
      }
      saveLedger(ledger, false);
      broadcastSync();
    }
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(CLIENT_HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Ledger (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});
