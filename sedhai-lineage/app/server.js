"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v2.0.0";
const PORT = Number(process.env.PORT || 3860);
const PREFERRED_DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "assets");
const MAX_BODY_BYTES = 16 * 1024 * 1024;

function safeMkdir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); return true; } catch { return false; }
}

function probeWritable(dir) {
  if (!safeMkdir(dir)) return false;
  const p = path.join(dir, `.probe-${process.pid}-${Date.now()}`);
  try { fs.writeFileSync(p, "ok", "utf8"); fs.unlinkSync(p); return true; }
  catch { try { fs.unlinkSync(p); } catch {} return false; }
}

function resolveStorage() {
  const candidates = [
    PREFERRED_DATA_DIR,
    path.join(PREFERRED_DATA_DIR, "sedhai-lineage"),
    "/tmp/sedhai-lineage-fallback"
  ];
  let activeDir = candidates[candidates.length - 1];
  let writable = false;
  let warning = "";

  for (const d of candidates) {
    if (probeWritable(d)) {
      activeDir = d;
      writable = true;
      if (d !== PREFERRED_DATA_DIR) {
        warning = `Write fallback active: '${PREFERRED_DATA_DIR}' not writable; using '${d}'.`;
      }
      break;
    }
  }
  if (!writable) warning = "Memory fallback active: no writable data directory found.";

  const backupsDir = path.join(activeDir, "backups");
  const photosDir = path.join(activeDir, "photos");
  if (writable) { safeMkdir(backupsDir); safeMkdir(photosDir); }

  return {
    dataDir: activeDir,
    backupsDir,
    photosDir,
    treeFile: path.join(activeDir, "tree.json"),
    backupFile: path.join(activeDir, "tree.json.bak"),
    writable,
    warning
  };
}

const STORAGE = resolveStorage();
safeMkdir(ASSETS_DIR);

const DEFAULT_AVATAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">
  <rect width="120" height="120" rx="24" fill="#172420"/>
  <circle cx="60" cy="44" r="20" fill="#34d399"/>
  <path d="M24 104c4-20 19-32 36-32s32 12 36 32" fill="#34d399"/>
</svg>`;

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

function formatYearSpan(person) {
  const b = person.birth || {};
  const d = person.death || {};
  const fmtPart = (p, isBirth) => {
    if (!p || p.unknown) return isBirth ? "?" : "";
    const prefix = p.circa ? "c. " : "";
    if (p.yearFrom && p.yearTo && Number(p.yearFrom) !== Number(p.yearTo)) {
      return `${prefix}${p.yearFrom}–${p.yearTo}`;
    }
    const y = p.yearFrom || p.yearTo;
    return y ? `${prefix}${y}` : (isBirth ? "?" : "");
  };
  const bStr = fmtPart(b, true);
  if (d.living) return `${bStr} – present`;
  const dStr = fmtPart(d, false);
  return dStr ? `${bStr} – ${dStr}` : bStr;
}

function defaultTree() {
  const gpId = "p-grandparent";
  const parId = "p-parent";
  const meId = "p-me";
  const spId = "p-spouse";
  const chId = "p-child";
  return {
    version: 2,
    users: [],
    sessions: {},
    categories: ["Core Bio", "Migration", "Occupation", "Stories", "Heirlooms", "Medical", "Sources"],
    livingPrivacy: true,
    people: [
      {
        id: gpId,
        name: "Grandparent Example",
        maidenName: "",
        sex: "M",
        photoUrl: "",
        gallery: [],
        birth: { yearFrom: 1938, yearTo: 1940, place: "Kathmandu", circa: true, unknown: false },
        death: { living: false, yearFrom: 2018, yearTo: 2018, place: "Sydney", circa: false, unknown: false },
        parents: [],
        spouses: [],
        unions: [],
        categories: ["Core Bio", "Migration"],
        profile: [
          { id: "f1", category: "Core Bio", label: "Birthplace", value: "Kathmandu" },
          { id: "f2", category: "Migration", label: "Arrived in Australia", value: "c. 1979" }
        ],
        events: [
          { id: "e1", type: "Migration", year: "c. 1979", place: "Sydney, NSW", notes: "Settled with family." }
        ],
        sources: [
          { id: "s1", title: "Family Oral History", citation: "Recorded 2015", confidence: "Medium" }
        ],
        notes: "Add real relatives, upload photos, and link your login account to your person node."
      },
      {
        id: parId,
        name: "Parent Example",
        maidenName: "",
        sex: "F",
        photoUrl: "",
        gallery: [],
        birth: { yearFrom: 1962, yearTo: 1962, place: "Kathmandu", circa: false, unknown: false },
        death: { living: true, yearFrom: null, yearTo: null, place: "", circa: false, unknown: true },
        parents: [gpId],
        spouses: [],
        unions: [],
        categories: ["Core Bio", "Occupation"],
        profile: [{ id: "f3", category: "Occupation", label: "Trade", value: "Teacher" }],
        events: [],
        sources: [],
        notes: ""
      },
      {
        id: meId,
        name: "You (Starter Node)",
        maidenName: "",
        sex: "U",
        photoUrl: "",
        gallery: [],
        birth: { yearFrom: 1988, yearTo: 1988, place: "Sydney", circa: false, unknown: false },
        death: { living: true, yearFrom: null, yearTo: null, place: "", circa: false, unknown: true },
        parents: [parId],
        spouses: [spId],
        unions: [{ spouseId: spId, status: "Married", year: "2016", place: "Sydney" }],
        categories: ["Core Bio", "Stories"],
        profile: [{ id: "f4", category: "Core Bio", label: "Role", value: "Family Archivist" }],
        events: [],
        sources: [],
        notes: ""
      },
      {
        id: spId,
        name: "Spouse / Partner Example",
        maidenName: "",
        sex: "U",
        photoUrl: "",
        gallery: [],
        birth: { yearFrom: 1989, yearTo: 1991, place: "Melbourne", circa: true, unknown: false },
        death: { living: true, yearFrom: null, yearTo: null, place: "", circa: false, unknown: true },
        parents: [],
        spouses: [meId],
        unions: [{ spouseId: meId, status: "Married", year: "2016", place: "Sydney" }],
        categories: ["Core Bio"],
        profile: [],
        events: [],
        sources: [],
        notes: ""
      },
      {
        id: chId,
        name: "Child Example",
        maidenName: "",
        sex: "U",
        photoUrl: "",
        gallery: [],
        birth: { yearFrom: 2019, yearTo: 2019, place: "Sydney", circa: false, unknown: false },
        death: { living: true, yearFrom: null, yearTo: null, place: "", circa: false, unknown: true },
        parents: [meId, spId],
        spouses: [],
        unions: [],
        categories: ["Core Bio"],
        profile: [],
        events: [],
        sources: [],
        notes: ""
      }
    ],
    updatedAt: new Date().toISOString()
  };
}

let storageWarning = STORAGE.warning;

function safeParseJson(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}

function normalizeTree(raw) {
  const base = defaultTree();
  if (!raw || typeof raw !== "object") return base;
  const people = Array.isArray(raw.people) && raw.people.length ? raw.people.map((p) => Object.assign({
    maidenName: "",
    sex: "U",
    gallery: [],
    unions: [],
    events: [],
    sources: [],
    profile: [],
    categories: ["Core Bio"]
  }, p)) : base.people;
  return Object.assign(base, raw, {
    version: Number(raw.version || 2),
    users: Array.isArray(raw.users) ? raw.users : [],
    sessions: raw.sessions && typeof raw.sessions === "object" ? raw.sessions : {},
    categories: Array.isArray(raw.categories) && raw.categories.length ? raw.categories : base.categories,
    livingPrivacy: raw.livingPrivacy !== undefined ? Boolean(raw.livingPrivacy) : true,
    people,
    updatedAt: raw.updatedAt || new Date().toISOString()
  });
}

function loadTree() {
  for (const fp of [STORAGE.treeFile, STORAGE.backupFile]) {
    try {
      if (fp && fs.existsSync(fp)) {
        const parsed = safeParseJson(fs.readFileSync(fp, "utf8"));
        if (parsed) return normalizeTree(parsed);
      }
    } catch {}
  }
  const initial = defaultTree();
  saveTree(initial, false);
  return initial;
}

let tree = loadTree();

function writeSnapshot(target) {
  if (!STORAGE.writable) return;
  try {
    safeMkdir(STORAGE.backupsDir);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    fs.writeFileSync(
      path.join(STORAGE.backupsDir, `tree-${stamp}.json`),
      JSON.stringify(Object.assign({}, target, { sessions: {} }), null, 2),
      "utf8"
    );
    const files = fs.readdirSync(STORAGE.backupsDir).filter((f) => f.endsWith(".json")).sort();
    while (files.length > 25) {
      try { fs.unlinkSync(path.join(STORAGE.backupsDir, files.shift())); } catch {}
    }
  } catch {}
}

function saveTree(target = tree, snap = false) {
  target.version = Number(target.version || 2) + 1;
  target.updatedAt = new Date().toISOString();
  if (!STORAGE.writable) return;
  const serialized = JSON.stringify(target, null, 2);
  const tmp = `${STORAGE.treeFile}.tmp.${process.pid}`;
  try {
    if (fs.existsSync(STORAGE.treeFile)) {
      try { fs.copyFileSync(STORAGE.treeFile, STORAGE.backupFile); } catch {}
    }
    fs.writeFileSync(tmp, serialized, "utf8");
    fs.renameSync(tmp, STORAGE.treeFile);
    if (snap) writeSnapshot(target);
    storageWarning = STORAGE.warning;
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    storageWarning = `Write fallback active (${err.message})`;
  }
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
  } catch { return []; }
}

function getAuthedUser(req, url) {
  const tok = String(req.headers["x-session-token"] || url.searchParams.get("token") || "").trim();
  const sess = tok && tree.sessions[tok];
  if (!sess) return null;
  return tree.users.find((u) => u.id === sess.userId) || null;
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "", bytes = 0;
    req.on("data", (c) => {
      bytes += c.length;
      if (bytes > MAX_BODY_BYTES) { reject(new Error("Too large")); req.destroy(); return; }
      raw += c.toString("utf8");
    });
    req.on("end", () => resolve(safeParseJson(raw) || {}));
    req.on("error", () => resolve({}));
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

function findRelationshipPath(fromId, toId) {
  if (!fromId || !toId || fromId === toId) return { steps: 0, label: "Self", path: [fromId] };
  const byId = new Map(tree.people.map((p) => [p.id, p]));
  const queue = [[fromId]];
  const visited = new Set([fromId]);
  while (queue.length) {
    const curPath = queue.shift();
    const curId = curPath[curPath.length - 1];
    const p = byId.get(curId);
    if (!p) continue;
    const neighbors = [];
    (p.parents || []).forEach((id) => neighbors.push({ id, rel: "parent" }));
    (p.spouses || []).forEach((id) => neighbors.push({ id, rel: "spouse" }));
    tree.people.forEach((other) => {
      if ((other.parents || []).includes(curId)) neighbors.push({ id: other.id, rel: "child" });
    });
    for (const n of neighbors) {
      if (visited.has(n.id)) continue;
      const nextPath = curPath.concat(n.id);
      if (n.id === toId) {
        const names = nextPath.map((id) => (byId.get(id) ? byId.get(id).name : id));
        return { steps: nextPath.length - 1, label: names.join(" -> "), path: nextPath };
      }
      visited.add(n.id);
      queue.push(nextPath);
    }
  }
  return { steps: -1, label: "No linked path", path: [] };
}

function findDuplicates() {
  const seen = new Map();
  const dupes = [];
  tree.people.forEach((p) => {
    const key = `${String(p.name || "").trim().toLowerCase()}|${(p.birth && p.birth.yearFrom) || ""}`;
    if (seen.has(key)) dupes.push({ a: seen.get(key), b: p.id, name: p.name });
    else seen.set(key, p.id);
  });
  return dupes;
}

function getUpcomingAnniversaries() {
  const now = new Date();
  const month = now.getMonth() + 1;
  const out = [];
  tree.people.forEach((p) => {
    const b = p.birth || {};
    if (b.yearFrom) out.push({ personId: p.id, name: p.name, type: "Birth Year", year: b.yearFrom, span: formatYearSpan(p) });
    (p.events || []).forEach((ev) => {
      if (ev && ev.year) out.push({ personId: p.id, name: p.name, type: ev.type || "Event", year: ev.year, place: ev.place || "" });
    });
  });
  return out.slice(0, 25);
}

function buildPerspectiveTree(focusId, generations = 3) {
  const byId = new Map(tree.people.map((p) => [p.id, p]));
  const focus = byId.get(focusId) || tree.people[0] || null;
  if (!focus) return { focus: null, ancestorTiers: [], spouses: [], siblings: [], descendantTiers: [] };

  const ancestorTiers = [];
  let currentLevel = (focus.parents || []).map((id) => byId.get(id)).filter(Boolean);
  const seenAnc = new Set(currentLevel.map((x) => x.id));
  for (let g = 1; g <= Math.max(1, Math.min(5, generations)); g++) {
    if (!currentLevel.length) break;
    ancestorTiers.push({ generation: g, label: g === 1 ? "Parents" : g === 2 ? "Grandparents" : `${g}x Great-Grandparents`, people: currentLevel });
    const next = [];
    currentLevel.forEach((person) => {
      (person.parents || []).forEach((pid) => {
        const anc = byId.get(pid);
        if (anc && !seenAnc.has(anc.id)) { seenAnc.add(anc.id); next.push(anc); }
      });
    });
    currentLevel = next;
  }

  const spouses = (focus.spouses || []).map((id) => byId.get(id)).filter(Boolean);
  const parentSet = new Set(focus.parents || []);
  const siblings = tree.people.filter((p) => p.id !== focus.id && (p.parents || []).some((pid) => parentSet.has(pid)));

  const descendantTiers = [];
  let descLevel = tree.people.filter((p) => (p.parents || []).includes(focus.id));
  const seenDesc = new Set(descLevel.map((x) => x.id));
  for (let g = 1; g <= Math.max(1, Math.min(4, generations)); g++) {
    if (!descLevel.length) break;
    descendantTiers.push({ generation: g, label: g === 1 ? "Children" : g === 2 ? "Grandchildren" : `${g}x Great-Grandchildren`, people: descLevel });
    const ids = new Set(descLevel.map((x) => x.id));
    const next = tree.people.filter((p) => !seenDesc.has(p.id) && (p.parents || []).some((pid) => ids.has(pid)));
    next.forEach((x) => seenDesc.add(x.id));
    descLevel = next;
  }

  return { focus, ancestorTiers, spouses, siblings, descendantTiers };
}

function exportGedcom() {
  const lines = ["0 HEAD", "1 SOUR SEDHAI_LINEAGE", `1 VERS ${APP_VERSION}`, "1 GEDC", "2 VERS 5.5.1", "2 FORM LINEAGE-LINKED", "1 CHAR UTF-8"];
  const byId = new Map(tree.people.map((p) => [p.id, p]));
  tree.people.forEach((p) => {
    lines.push(`0 @${p.id}@ INDI`);
    const surname = (p.maidenName || (p.name || "").split(" ").pop() || "").replace(/\r?\n/g, " ");
    lines.push(`1 NAME ${String(p.name || "Unknown").replace(/\r?\n/g, " ")} /${surname}/`);
    if (p.sex && ["M", "F"].includes(p.sex)) lines.push(`1 SEX ${p.sex}`);
    const b = p.birth || {};
    if (b.yearFrom || b.yearTo) {
      const tag = b.circa ? "ABT " : (b.yearTo && Number(b.yearTo) !== Number(b.yearFrom) ? `BET ${b.yearFrom} AND ` : "");
      lines.push("1 BIRT", `2 DATE ${tag}${b.yearTo || b.yearFrom}`);
      if (b.place) lines.push(`2 PLAC ${String(b.place).replace(/\r?\n/g, " ")}`);
    }
    const d = p.death || {};
    if (!d.living && (d.yearFrom || d.yearTo)) {
      const tag = d.circa ? "ABT " : (d.yearTo && Number(d.yearTo) !== Number(d.yearFrom) ? `BET ${d.yearFrom} AND ` : "");
      lines.push("1 DEAT", `2 DATE ${tag}${d.yearTo || d.yearFrom}`);
      if (d.place) lines.push(`2 PLAC ${String(d.place).replace(/\r?\n/g, " ")}`);
    }
    (p.sources || []).forEach((s) => {
      lines.push(`1 SOUR ${String(s.title || "Source").replace(/\r?\n/g, " ")}`);
      if (s.citation) lines.push(`2 PAGE ${String(s.citation).replace(/\r?\n/g, " ")}`);
    });
    (p.parents || []).forEach((pid) => { if (byId.has(pid)) lines.push(`1 FAMC @FAM_${pid}@`); });
  });
  lines.push("0 TRLR");
  return lines.join("\n");
}

function snapshot(user, focusOverride, generations = 3) {
  const focusId = focusOverride || user.personId || (tree.people[0] && tree.people[0].id) || "";
  const places = Array.from(new Set(tree.people.flatMap((p) => [
    p.birth && p.birth.place,
    p.death && p.death.place,
    ...(p.events || []).map((e) => e && e.place),
    ...(p.unions || []).map((u) => u && u.place)
  ]).map((x) => String(x || "").trim()).filter(Boolean)));
  const peopleWithMeta = tree.people.map((p) => Object.assign({}, p, {
    spanLabel: formatYearSpan(p),
    isLiving: Boolean(p.death && p.death.living),
    relFromFocus: findRelationshipPath(focusId, p.id).label
  }));
  return {
    version: tree.version,
    appVersion: APP_VERSION,
    updatedAt: tree.updatedAt,
    storageWarning,
    activeDataDir: STORAGE.dataDir,
    livingPrivacy: tree.livingPrivacy,
    user: { id: user.id, username: user.username, personId: user.personId },
    focusId,
    categories: tree.categories,
    places,
    duplicates: findDuplicates(),
    calendar: getUpcomingAnniversaries(),
    people: peopleWithMeta,
    perspective: buildPerspectiveTree(focusId, generations),
    snapshots: listSnapshots()
  };
}

const CLIENT_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Sedhai Lineage (${APP_VERSION})</title><style>
:root{--bg:#0b1110;--panel:#131c1a;--card:#1b2724;--border:rgba(255,255,255,.12);--text:#f3f7f5;--muted:#95a7a1;--mint:#34d399;--gold:#fbbf24;--sky:#38bdf8}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text)}
header{position:sticky;top:0;z-index:10;background:rgba(11,17,16,.92);backdrop-filter:blur(10px);border-bottom:1px solid var(--border);padding:12px 18px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
.wrap{max-width:1240px;margin:0 auto;padding:18px 16px 64px}
.panel{background:var(--panel);border:1px solid var(--border);border-radius:16px;padding:16px;margin-bottom:14px}
.warn{background:rgba(251,191,36,.15);border:1px solid var(--gold);color:var(--gold);border-radius:12px;padding:10px 14px;margin-bottom:12px;font-size:13px}
.grid{display:grid;grid-template-columns:1.35fr 1fr;gap:14px}@media(max-width:920px){.grid{grid-template-columns:1fr}}
.tier{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin:8px 0}
.node{width:205px;background:var(--card);border:1px solid var(--border);border-radius:14px;padding:10px;text-align:center;cursor:pointer}
.node.focus{border-color:var(--mint);box-shadow:0 0 0 2px rgba(52,211,153,.25)}
.node img{width:64px;height:64px;border-radius:14px;object-fit:cover;background:#0d1413}
.muted{color:var(--muted);font-size:12px}
.pill{display:inline-block;font-size:11px;padding:2px 8px;border-radius:999px;background:#0d1413;color:var(--mint);border:1px solid var(--border);margin:2px}
.tab{background:var(--card);color:var(--muted);border:1px solid var(--border);border-radius:999px;padding:6px 12px;font-size:12px;font-weight:700;cursor:pointer}
.tab.active{background:var(--mint);color:#05261b;border-color:transparent}
input,select,textarea,button{font:inherit;border-radius:10px;border:1px solid var(--border);background:#0d1413;color:var(--text);padding:8px 11px;font-size:13px}
button{background:var(--mint);color:#05261b;font-weight:800;border:none;cursor:pointer}
button.ghost{background:var(--card);color:var(--text);border:1px solid var(--border)}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px}
.timeline-item{padding:8px 10px;border-left:2px solid var(--mint);margin-bottom:8px;background:var(--card);border-radius:0 10px 10px 0}
</style></head><body>
<header>
  <div><strong>Sedhai Lineage</strong> <span class="pill">${APP_VERSION}</span> <span id="relBadge" class="pill" style="color:var(--sky)"></span></div>
  <div class="row" style="margin:0">
    <input id="searchInput" placeholder="Search people / places…" style="width:170px"/>
    <select id="focusSelect"></select>
    <select id="genSelect"><option value="2">2 Gens</option><option value="3" selected>3 Gens</option><option value="4">4 Gens</option></select>
    <button id="myTreeBtn" class="ghost" type="button">My Tree</button>
    <button id="tabTree" class="tab active" type="button">Tree</button>
    <button id="tabTimeline" class="tab" type="button">Timeline &amp; Places</button>
    <button id="tabTools" class="tab" type="button">Hints, Dupes &amp; Exports</button>
  </div>
</header>
<main class="wrap">
  <div id="warn" class="warn" style="display:none"></div>
  <div id="authPanel" class="panel" style="max-width:420px;margin:32px auto">
    <h2 style="margin:0 0 8px">Sign In to Your Family Tree</h2>
    <form id="authForm" style="display:grid;gap:10px">
      <input id="u" required placeholder="Username"/>
      <input id="p" type="password" required placeholder="PIN (4+ digits)" minlength="4"/>
      <button id="authBtn" type="submit">Continue</button>
    </form>
  </div>
  <div id="app" style="display:none">
    <div id="viewTree" class="grid">
      <section class="panel">
        <div class="row" style="justify-content:space-between">
          <div><h3 style="margin:0">Photo Family Tree (<span id="focusName"></span>)</h3><div class="muted">Pedigree &amp; Descendant View centered on signed-in / selected relative</div></div>
          <label class="muted"><input id="privacyChk" type="checkbox"/> Hide living details on export</label>
        </div>
        <div id="searchResults" class="row"></div>
        <div id="treeCanvas"></div>
      </section>
      <section>
        <div class="panel">
          <h3 style="margin:0 0 8px">Profile, Events, Sources &amp; Categories</h3>
          <form id="profileForm" style="display:grid;gap:8px">
            <div class="row">
              <input id="pName" required placeholder="Full name" style="flex:1"/>
              <input id="pMaiden" placeholder="Maiden/Birth surname" style="width:150px"/>
              <select id="pSex"><option value="U">Unspecified</option><option value="F">Female</option><option value="M">Male</option></select>
            </div>
            <div class="row">
              <input id="bFrom" type="number" placeholder="Birth year" style="width:100px"/>
              <input id="bTo" type="number" placeholder="Birth end" style="width:100px"/>
              <input id="bPlace" placeholder="Birthplace" style="flex:1"/>
              <label class="muted"><input id="bCirca" type="checkbox"/> c.</label>
            </div>
            <div class="row">
              <input id="dFrom" type="number" placeholder="Death year" style="width:100px"/>
              <input id="dTo" type="number" placeholder="Death end" style="width:100px"/>
              <input id="dPlace" placeholder="Death/Burial place" style="flex:1"/>
              <label class="muted"><input id="dLiving" type="checkbox"/> Living</label>
              <label class="muted"><input id="dCirca" type="checkbox"/> c.</label>
            </div>
            <div class="row">
              <input id="photoFile" type="file" accept="image/*" style="flex:1"/>
              <button id="linkMeBtn" class="ghost" type="button">Link to My Login</button>
            </div>
            <div class="row">
              <select id="parentSelect"><option value="">+ Add Parent…</option></select>
              <select id="spouseSelect"><option value="">+ Add Spouse…</option></select>
            </div>
            <div class="row">
              <input id="catInput" placeholder="Category" style="width:110px"/>
              <input id="fieldLabel" placeholder="Profile label" style="flex:1"/>
              <input id="fieldValue" placeholder="Value" style="flex:1"/>
              <button id="addFieldBtn" class="ghost" type="button">+ Detail</button>
            </div>
            <div id="fieldsList"></div>
            <div class="row">
              <input id="evType" placeholder="Event (Marriage, Census)" style="width:130px"/>
              <input id="evYear" placeholder="Year / c." style="width:90px"/>
              <input id="evPlace" placeholder="Place" style="flex:1"/>
              <button id="addEventBtn" class="ghost" type="button">+ Event</button>
            </div>
            <div id="eventsList"></div>
            <div class="row">
              <input id="srcTitle" placeholder="Source (Certificate, Archive)" style="flex:1"/>
              <input id="srcCite" placeholder="Citation / Notes" style="flex:1"/>
              <button id="addSourceBtn" class="ghost" type="button">+ Source</button>
            </div>
            <div id="sourcesList"></div>
            <textarea id="pNotes" rows="2" placeholder="Life stories, research notes…"></textarea>
            <button type="submit">Save Person</button>
          </form>
        </div>
        <div class="panel">
          <h3 style="margin:0 0 8px">Add Relative</h3>
          <form id="newPersonForm" class="row">
            <input id="npName" required placeholder="Relative's name" style="flex:1"/>
            <input id="npBirth" type="number" placeholder="Birth year" style="width:105px"/>
            <select id="npRel">
              <option value="parent">Parent</option>
              <option value="child">Child</option>
              <option value="spouse">Spouse</option>
              <option value="sibling">Sibling</option>
            </select>
            <button type="submit">Add</button>
          </form>
        </div>
      </section>
    </div>
    <div id="viewTimeline" class="panel" style="display:none">
      <h3 style="margin:0 0 8px">Life Events &amp; Anniversaries</h3>
      <div id="timelineBox"></div>
      <h3 style="margin:14px 0 6px">Places Directory</h3>
      <div id="placesBox"></div>
    </div>
    <div id="viewTools" class="panel" style="display:none">
      <div class="row">
        <button id="snapBtn" class="ghost" type="button">Save Snapshot</button>
        <button id="gedBtn" class="ghost" type="button">Export GEDCOM 5.5.1</button>
        <button id="jsonBtn" class="ghost" type="button">Export JSON</button>
      </div>
      <h3 style="margin:12px 0 6px">Research Hints &amp; Duplicate Check</h3>
      <div id="hintsBox"></div>
      <h3 style="margin:12px 0 6px">Snapshots</h3>
      <div id="snapshotsBox"></div>
    </div>
  </div>
</main>
<script>(function(){
  const K='sedhai_lineage_tok';
  let tok=localStorage.getItem(K)||'', st=null, selectedId='', pendingPhoto='', draftFields=[], draftEvents=[], draftSources=[], activeView='tree';
  const avatarFallback='data:image/svg+xml;utf8,'+encodeURIComponent(${JSON.stringify(DEFAULT_AVATAR_SVG)});
  async function api(u,m,b){const h={'Content-Type':'application/json'};if(tok)h['x-session-token']=tok;const r=await fetch(u,{method:m||'GET',headers:h,body:b?JSON.stringify(b):undefined});if(u==='/api/export/gedcom')return r.text();return r.json()}
  function renderTier(title,list){
    const wrap=document.createElement('div'); wrap.innerHTML='<div class="muted" style="text-align:center;margin-top:8px">'+title+'</div>';
    const tier=document.createElement('div'); tier.className='tier';
    (list||[]).forEach(p=>{
      const card=document.createElement('div'); card.className='node'+(p.id===st.focusId?' focus':'');
      const place=(p.birth&&p.birth.place)?' • '+p.birth.place:'';
      card.innerHTML='<img src="'+(p.photoUrl||avatarFallback)+'" alt=""/><div><strong>'+p.name+'</strong></div><div class="muted">'+(p.spanLabel||'')+place+'</div><div class="pill">'+(p.relFromFocus||'')+'</div>';
      card.onclick=()=>{selectedId=p.id;loadFocus(p.id)};
      tier.appendChild(card);
    });
    wrap.appendChild(tier); return wrap;
  }
  function loadFocus(id){
    const p=(st.people||[]).find(x=>x.id===id)||st.perspective.focus; if(!p) return;
    selectedId=p.id;
    document.getElementById('relBadge').textContent='Rel: '+(p.relFromFocus||'Focus');
    document.getElementById('pName').value=p.name||'';
    document.getElementById('pMaiden').value=p.maidenName||'';
    document.getElementById('pSex').value=p.sex||'U';
    document.getElementById('bFrom').value=(p.birth&&p.birth.yearFrom)||'';
    document.getElementById('bTo').value=(p.birth&&p.birth.yearTo)||'';
    document.getElementById('bPlace').value=(p.birth&&p.birth.place)||'';
    document.getElementById('bCirca').checked=Boolean(p.birth&&p.birth.circa);
    document.getElementById('dFrom').value=(p.death&&p.death.yearFrom)||'';
    document.getElementById('dTo').value=(p.death&&p.death.yearTo)||'';
    document.getElementById('dPlace').value=(p.death&&p.death.place)||'';
    document.getElementById('dLiving').checked=Boolean(p.death&&p.death.living);
    document.getElementById('dCirca').checked=Boolean(p.death&&p.death.circa);
    document.getElementById('pNotes').value=p.notes||'';
    draftFields=Array.isArray(p.profile)?p.profile.slice():[];
    draftEvents=Array.isArray(p.events)?p.events.slice():[];
    draftSources=Array.isArray(p.sources)?p.sources.slice():[];
    pendingPhoto=p.photoUrl||'';
    const fl=document.getElementById('fieldsList'); fl.innerHTML='';
    draftFields.forEach(f=>{const d=document.createElement('span');d.className='pill';d.textContent=(f.category||'Bio')+': '+f.label+' = '+f.value;fl.appendChild(d)});
    const elBox=document.getElementById('eventsList'); elBox.innerHTML='';
    draftEvents.forEach(ev=>{const d=document.createElement('span');d.className='pill';d.textContent=(ev.type||'Event')+' ('+(ev.year||'')+') '+(ev.place||'');elBox.appendChild(d)});
    const slBox=document.getElementById('sourcesList'); slBox.innerHTML='';
    draftSources.forEach(s=>{const d=document.createElement('span');d.className='pill';d.textContent='Src: '+s.title+' ('+(s.citation||'')+')';slBox.appendChild(d)});
  }
  function renderViews(){
    document.getElementById('viewTree').style.display=activeView==='tree'?'grid':'none';
    document.getElementById('viewTimeline').style.display=activeView==='timeline'?'block':'none';
    document.getElementById('viewTools').style.display=activeView==='tools'?'block':'none';
    document.getElementById('tabTree').className='tab'+(activeView==='tree'?' active':'');
    document.getElementById('tabTimeline').className='tab'+(activeView==='timeline'?' active':'');
    document.getElementById('tabTools').className='tab'+(activeView==='tools'?' active':'');
  }
  function render(){
    if(!st) return;
    document.getElementById('authPanel').style.display='none';
    document.getElementById('app').style.display='block';
    document.getElementById('privacyChk').checked=Boolean(st.livingPrivacy);
    const w=document.getElementById('warn'); w.textContent=st.storageWarning||''; w.style.display=st.storageWarning?'block':'none';
    const sel=document.getElementById('focusSelect'); sel.innerHTML='';
    (st.people||[]).forEach(p=>{const o=document.createElement('option');o.value=p.id;o.textContent=p.name+' ('+(p.spanLabel||'')+')';if(p.id===st.focusId)o.selected=true;sel.appendChild(o)});
    const ps=document.getElementById('parentSelect'), ss=document.getElementById('spouseSelect');
    ps.innerHTML='<option value="">+ Add Parent…</option>'; ss.innerHTML='<option value="">+ Add Spouse…</option>';
    (st.people||[]).forEach(p=>{const o1=document.createElement('option');o1.value=p.id;o1.textContent=p.name;ps.appendChild(o1);const o2=o1.cloneNode(true);ss.appendChild(o2)});
    const per=st.perspective||{};
    document.getElementById('focusName').textContent=(per.focus&&per.focus.name)||'';
    const canvas=document.getElementById('treeCanvas'); canvas.innerHTML='';
    (per.ancestorTiers||[]).slice().reverse().forEach(t=>canvas.appendChild(renderTier(t.label,t.people)));
    canvas.appendChild(renderTier('Focus & Spouses',(per.focus?[per.focus]:[]).concat(per.spouses||[])));
    if(per.siblings&&per.siblings.length) canvas.appendChild(renderTier('Siblings',per.siblings));
    (per.descendantTiers||[]).forEach(t=>canvas.appendChild(renderTier(t.label,t.people)));
    const q=document.getElementById('searchInput').value.trim().toLowerCase();
    const sr=document.getElementById('searchResults'); sr.innerHTML='';
    if(q){(st.people||[]).filter(p=>(p.name||'').toLowerCase().includes(q)||JSON.stringify(p.birth||'').toLowerCase().includes(q)).slice(0,8).forEach(p=>{const b=document.createElement('button');b.className='ghost';b.type='button';b.textContent=p.name+' ('+(p.spanLabel||'')+')';b.onclick=()=>{selectedId=p.id;loadFocus(p.id)};sr.appendChild(b)})}
    const tb=document.getElementById('timelineBox'); tb.innerHTML='';
    (st.calendar||[]).forEach(c=>{const d=document.createElement('div');d.className='timeline-item';d.innerHTML='<strong>'+c.name+'</strong> — '+c.type+' ('+(c.year||'')+') <span class="muted">'+(c.place||'')+'</span>';tb.appendChild(d)});
    const pb=document.getElementById('placesBox'); pb.innerHTML='';
    (st.places||[]).forEach(pl=>{const s=document.createElement('span');s.className='pill';s.textContent='📍 '+pl;pb.appendChild(s)});
    const hb=document.getElementById('hintsBox'); hb.innerHTML='';
    (st.people||[]).filter(p=>!(p.sources&&p.sources.length)).slice(0,10).forEach(p=>{const d=document.createElement('div');d.className='muted';d.textContent='Hint: Add a source citation for '+p.name;hb.appendChild(d)});
    (st.duplicates||[]).forEach(dp=>{const d=document.createElement('div');d.className='warn';d.textContent='Possible duplicate: '+dp.name+' ('+dp.a+' / '+dp.b+')';hb.appendChild(d)});
    const sb=document.getElementById('snapshotsBox'); sb.innerHTML='';
    (st.snapshots||[]).forEach(sn=>{const d=document.createElement('div');d.className='muted';d.textContent=sn.name+' ('+Math.round(sn.sizeBytes/1024)+' KB)';sb.appendChild(d)});
    loadFocus(selectedId||st.focusId);
    renderViews();
  }
  async function boot(){
    const s=await api('/api/auth/status');
    document.getElementById('authBtn').textContent=s.hasUsers?'PIN Login':'Create Account';
    if(tok){const d=await api('/api/state');if(d.ok){st=d.snapshot;render();return}}
    document.getElementById('authForm').onsubmit=async e=>{
      e.preventDefault();
      const d=await api(s.hasUsers?'/api/auth/login':'/api/auth/setup','POST',{username:document.getElementById('u').value.trim(),pin:document.getElementById('p').value.trim()});
      if(d.ok){tok=d.token;localStorage.setItem(K,tok);st=d.snapshot;render()}else alert(d.error||'Auth failed');
    };
  }
  document.getElementById('tabTree').onclick=()=>{activeView='tree';renderViews()};
  document.getElementById('tabTimeline').onclick=()=>{activeView='timeline';renderViews()};
  document.getElementById('tabTools').onclick=()=>{activeView='tools';renderViews()};
  document.getElementById('searchInput').oninput=()=>render();
  document.getElementById('genSelect').onchange=async e=>{const d=await api('/api/state?focusId='+encodeURIComponent(selectedId||st.focusId)+'&generations='+encodeURIComponent(e.target.value));if(d.ok){st=d.snapshot;render()}};
  document.getElementById('focusSelect').onchange=async e=>{const d=await api('/api/state?focusId='+encodeURIComponent(e.target.value)+'&generations='+encodeURIComponent(document.getElementById('genSelect').value));if(d.ok){st=d.snapshot;selectedId=e.target.value;render()}};
  document.getElementById('myTreeBtn').onclick=async()=>{const d=await api('/api/state');if(d.ok){st=d.snapshot;selectedId=st.user.personId||'';render()}};
  document.getElementById('privacyChk').onchange=async e=>{const d=await api('/api/settings','PATCH',{livingPrivacy:e.target.checked});if(d.ok){st=d.snapshot;render()}};
  document.getElementById('photoFile').onchange=e=>{const f=e.target.files&&e.target.files[0];if(!f)return;const r=new FileReader();r.onload=()=>{pendingPhoto=String(r.result||'');};r.readAsDataURL(f)};
  document.getElementById('addFieldBtn').onclick=()=>{const l=document.getElementById('fieldLabel').value.trim(),v=document.getElementById('fieldValue').value.trim();if(!l||!v)return;draftFields.push({id:Date.now().toString(36),category:document.getElementById('catInput').value.trim()||'Profile',label:l,value:v});document.getElementById('fieldLabel').value='';document.getElementById('fieldValue').value='';render()};
  document.getElementById('addEventBtn').onclick=()=>{const t=document.getElementById('evType').value.trim();if(!t)return;draftEvents.push({id:Date.now().toString(36),type:t,year:document.getElementById('evYear').value.trim(),place:document.getElementById('evPlace').value.trim()});document.getElementById('evType').value='';document.getElementById('evYear').value='';document.getElementById('evPlace').value='';render()};
  document.getElementById('addSourceBtn').onclick=()=>{const t=document.getElementById('srcTitle').value.trim();if(!t)return;draftSources.push({id:Date.now().toString(36),title:t,citation:document.getElementById('srcCite').value.trim()});document.getElementById('srcTitle').value='';document.getElementById('srcCite').value='';render()};
  document.getElementById('profileForm').onsubmit=async e=>{
    e.preventDefault();
    const id=selectedId||st.focusId;
    const body={
      name:document.getElementById('pName').value.trim(),
      maidenName:document.getElementById('pMaiden').value.trim(),
      sex:document.getElementById('pSex').value,
      photoUrl:pendingPhoto,
      birth:{yearFrom:Number(document.getElementById('bFrom').value)||null,yearTo:Number(document.getElementById('bTo').value)||Number(document.getElementById('bFrom').value)||null,place:document.getElementById('bPlace').value.trim(),circa:document.getElementById('bCirca').checked,unknown:!document.getElementById('bFrom').value},
      death:{living:document.getElementById('dLiving').checked,yearFrom:Number(document.getElementById('dFrom').value)||null,yearTo:Number(document.getElementById('dTo').value)||Number(document.getElementById('dFrom').value)||null,place:document.getElementById('dPlace').value.trim(),circa:document.getElementById('dCirca').checked,unknown:!document.getElementById('dFrom').value},
      addParentId:document.getElementById('parentSelect').value||'',
      addSpouseId:document.getElementById('spouseSelect').value||'',
      profile:draftFields,
      events:draftEvents,
      sources:draftSources,
      notes:document.getElementById('pNotes').value
    };
    const d=await api('/api/people/'+encodeURIComponent(id),'PATCH',body);
    if(d.ok){st=d.snapshot;render()}
  };
  document.getElementById('newPersonForm').onsubmit=async e=>{
    e.preventDefault();
    const d=await api('/api/people','POST',{name:document.getElementById('npName').value.trim(),birthYear:Number(document.getElementById('npBirth').value)||null,relation:document.getElementById('npRel').value,anchorId:selectedId||st.focusId});
    if(d.ok){st=d.snapshot;selectedId=d.createdId||selectedId;document.getElementById('npName').value='';document.getElementById('npBirth').value='';render()}
  };
  document.getElementById('linkMeBtn').onclick=async()=>{const d=await api('/api/me/link','POST',{personId:selectedId||st.focusId});if(d.ok){st=d.snapshot;render()}};
  document.getElementById('snapBtn').onclick=async()=>{const d=await api('/api/backups/snapshot','POST',{});if(d.ok){st=d.snapshot;alert('Snapshot saved ('+st.snapshots.length+')')}};
  document.getElementById('gedBtn').onclick=async()=>{const ged=await api('/api/export/gedcom');const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([ged],{type:'text/plain'}));a.download='sedhai-lineage.ged';a.click()};
  document.getElementById('jsonBtn').onclick=async()=>{const d=await api('/api/export/json');if(!d.ok)return;const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(d.tree,null,2)],{type:'application/json'}));a.download='sedhai-lineage.json';a.click()};
  boot();
})();</script></body></html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "sedhai-lineage", version: APP_VERSION, writable: STORAGE.writable, activeDataDir: STORAGE.dataDir, storageWarning });
  }
  if (req.method === "GET" && url.pathname === "/api/auth/status") {
    return sendJson(res, 200, { ok: true, hasUsers: tree.users.length > 0 });
  }
  if (req.method === "POST" && (url.pathname === "/api/auth/setup" || url.pathname === "/api/auth/login")) {
    const body = await parseBody(req).catch(() => ({}));
    const username = String(body.username || "").trim().slice(0, 32);
    const pin = String(body.pin || "").trim();
    if (!username || pin.length < 4) return sendJson(res, 400, { ok: false, error: "Username & 4+ digit PIN required" });
    let user;
    if (url.pathname.endsWith("/setup")) {
      if (tree.users.length > 0) return sendJson(res, 409, { ok: false, error: "Already set up" });
      const personId = (tree.people.find((p) => p.id === "p-me") || tree.people[0] || {}).id || "";
      user = { id: crypto.randomUUID().slice(0, 8), username, pinHash: hashPin(pin), personId };
      tree.users.push(user);
    } else {
      user = tree.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
      if (!user || !verifyPin(pin, user.pinHash)) return sendJson(res, 401, { ok: false, error: "Invalid PIN" });
    }
    const token = crypto.randomBytes(24).toString("hex");
    tree.sessions[token] = { userId: user.id, createdAt: new Date().toISOString() };
    saveTree(tree, true);
    return sendJson(res, 200, { ok: true, token, snapshot: snapshot(user) });
  }

  const user = getAuthedUser(req, url);
  if (!user && url.pathname.startsWith("/api/")) {
    return sendJson(res, 401, { ok: false, unauthorized: true });
  }

  if (req.method === "GET" && url.pathname === "/api/state") {
    const gens = Number(url.searchParams.get("generations") || 3);
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user, url.searchParams.get("focusId") || "", gens) });
  }
  if (req.method === "PATCH" && url.pathname === "/api/settings") {
    const body = await parseBody(req).catch(() => ({}));
    if (body.livingPrivacy !== undefined) tree.livingPrivacy = Boolean(body.livingPrivacy);
    saveTree(tree, false);
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }
  if (req.method === "POST" && url.pathname === "/api/me/link") {
    const body = await parseBody(req).catch(() => ({}));
    if (tree.people.some((p) => p.id === body.personId)) { user.personId = body.personId; saveTree(tree, false); }
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user, user.personId) });
  }
  if (req.method === "POST" && url.pathname === "/api/people") {
    const body = await parseBody(req).catch(() => ({}));
    const name = String(body.name || "").trim().slice(0, 80);
    if (!name) return sendJson(res, 400, { ok: false, error: "Name required" });
    const id = `p-${crypto.randomUUID().slice(0, 8)}`;
    const by = Number(body.birthYear) || null;
    const person = {
      id, name, maidenName: "", sex: "U", photoUrl: "", gallery: [],
      birth: { yearFrom: by, yearTo: by, place: "", circa: false, unknown: !by },
      death: { living: true, yearFrom: null, yearTo: null, place: "", circa: false, unknown: true },
      parents: [], spouses: [], unions: [], categories: ["Core Bio"], profile: [], events: [], sources: [], notes: ""
    };
    const anchor = tree.people.find((p) => p.id === body.anchorId);
    if (anchor) {
      if (body.relation === "parent") anchor.parents = Array.from(new Set((anchor.parents || []).concat(id)));
      if (body.relation === "child") person.parents = [anchor.id];
      if (body.relation === "spouse") {
        anchor.spouses = Array.from(new Set((anchor.spouses || []).concat(id)));
        person.spouses = [anchor.id];
      }
      if (body.relation === "sibling") person.parents = (anchor.parents || []).slice();
    }
    tree.people.push(person);
    saveTree(tree, false);
    return sendJson(res, 200, { ok: true, createdId: id, snapshot: snapshot(user, id) });
  }
  const pMatch = url.pathname.match(/^\/api\/people\/([a-zA-Z0-9-]+)$/);
  if (req.method === "PATCH" && pMatch) {
    const person = tree.people.find((p) => p.id === pMatch[1]);
    if (!person) return sendJson(res, 404, { ok: false, error: "Not found" });
    const body = await parseBody(req).catch(() => ({}));
    if (body.name) person.name = String(body.name).trim().slice(0, 80);
    if (typeof body.maidenName === "string") person.maidenName = body.maidenName.trim().slice(0, 80);
    if (typeof body.sex === "string") person.sex = body.sex;
    if (typeof body.photoUrl === "string") person.photoUrl = body.photoUrl;
    if (body.birth && typeof body.birth === "object") person.birth = body.birth;
    if (body.death && typeof body.death === "object") person.death = body.death;
    if (Array.isArray(body.profile)) person.profile = body.profile;
    if (Array.isArray(body.events)) person.events = body.events;
    if (Array.isArray(body.sources)) person.sources = body.sources;
    if (typeof body.notes === "string") person.notes = body.notes.slice(0, 6000);
    if (body.addParentId && body.addParentId !== person.id) {
      person.parents = Array.from(new Set((person.parents || []).concat(body.addParentId)));
    }
    if (body.addSpouseId && body.addSpouseId !== person.id) {
      person.spouses = Array.from(new Set((person.spouses || []).concat(body.addSpouseId)));
      const sp = tree.people.find((p) => p.id === body.addSpouseId);
      if (sp) sp.spouses = Array.from(new Set((sp.spouses || []).concat(person.id)));
    }
    saveTree(tree, false);
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user, person.id) });
  }
  if (req.method === "POST" && url.pathname === "/api/backups/snapshot") {
    writeSnapshot(tree);
    return sendJson(res, 200, { ok: true, snapshot: snapshot(user) });
  }
  if (req.method === "GET" && url.pathname === "/api/export/json") {
    const exported = Object.assign({}, tree, { sessions: {} });
    if (tree.livingPrivacy) {
      exported.people = exported.people.map((p) => (p.death && p.death.living) ? Object.assign({}, p, { notes: "", profile: [] }) : p);
    }
    return sendJson(res, 200, { ok: true, tree: exported });
  }
  if (req.method === "GET" && url.pathname === "/api/export/gedcom") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(exportGedcom());
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(CLIENT_HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Lineage (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});
