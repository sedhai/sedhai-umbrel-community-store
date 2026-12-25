"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const { resolveStorage, safeParseJson, hashPin, verifyPin, normalizeNicknames, normalizeTree, createStore } = require("./lib/storage");
const { linkMembers, exportGedcom, buildSnapshot } = require("./lib/lineage");
const { normalizeCloudBackupConfig, runCloudBackup } = require("./lib/cloudBackup");

const APP_VERSION = "v5.3.0";
const PORT = Number(process.env.PORT || 3865);
const PREFERRED_DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "..", "assets");
const MAX_BODY_BYTES = 16 * 1024 * 1024;

const STORAGE = resolveStorage(PREFERRED_DATA_DIR);
const store = createStore(STORAGE);
const INDEX_HTML = fs.readFileSync(path.join(__dirname, "public", "index.html"), "utf8");
const ICON_SVG = fs.existsSync(path.join(ASSETS_DIR, "icon.svg")) ? fs.readFileSync(path.join(ASSETS_DIR, "icon.svg"), "utf8") : "";

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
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

function getUser(req, url) {
  const tree = store.getTree();
  const tok = String(req.headers["x-session-token"] || url.searchParams.get("token") || "").trim();
  const sess = tok && tree.sessions[tok];
  return sess ? tree.users.find((u) => u.id === sess.userId) || null : null;
}

function previewSnapshot() {
  const d = store.getTree();
  return {
    ok: true,
    locked: true,
    appVersion: APP_VERSION,
    hasUsers: (d.users || []).length > 0,
    allowSignup: d.allowSignup !== false,
    preview: {
      title: "Sedhai Lineage",
      familiesCount: (d.families || []).length,
      alliancesCount: (d.alliances || []).length,
      nameOnlyByDefault: d.nameOnlyByDefault !== false,
      message: "Sign in or register a member account to access the lineage flow chart."
    }
  };
}

function snap(user, opts = {}) {
  return buildSnapshot(store.getTree(), user, APP_VERSION, STORAGE.dataDir, store.getWarning(), store.listSnapshots(), opts);
}

async function persistAndMaybeCloud(tree, snapFlag = false) {
  store.save(tree, snapFlag);
  if (tree.cloudBackup?.enabled && tree.cloudBackup?.autoOnSave) {
    tree.cloudBackup = await runCloudBackup(STORAGE, tree, tree.cloudBackup);
    store.save(tree, false);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const tree = store.getTree();

  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "sedhai-lineage", version: APP_VERSION, writable: STORAGE.writable, activeDataDir: STORAGE.dataDir, storageWarning: store.getWarning() });
  }
  if (req.method === "GET" && (url.pathname === "/assets/icon.svg" || url.pathname === "/favicon.ico")) {
    const diskIcon = path.join(ASSETS_DIR, "icon.svg");
    res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=3600" });
    return fs.existsSync(diskIcon) ? fs.createReadStream(diskIcon).pipe(res) : res.end(ICON_SVG);
  }
  if (req.method === "GET" && url.pathname === "/api/auth/status") {
    return sendJson(res, 200, { ok: true, hasUsers: tree.users.length > 0, allowSignup: tree.allowSignup !== false });
  }
  if (req.method === "GET" && url.pathname === "/api/preview") {
    return sendJson(res, 200, previewSnapshot());
  }
  if (req.method === "POST" && (url.pathname === "/api/auth/setup" || url.pathname === "/api/auth/signup" || url.pathname === "/api/auth/login")) {
    const body = await parseBody(req).catch(() => ({}));
    const username = String(body.username || "").trim().slice(0, 32);
    const pin = String(body.pin || "").trim();
    if (!username || pin.length < 4) return sendJson(res, 400, { ok: false, error: "Username & 4+ digit PIN required" });
    let user;
    if (url.pathname.endsWith("/setup")) {
      if (tree.users.length > 0) return sendJson(res, 409, { ok: false, error: "Already set up" });
      user = { id: crypto.randomUUID().slice(0, 8), username, role: "admin", pinHash: hashPin(pin), personId: tree.people[0]?.id || "" };
      tree.users.push(user);
      store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "setup", summary: "Created admin account" });
    } else if (url.pathname.endsWith("/signup")) {
      if (tree.allowSignup === false) return sendJson(res, 403, { ok: false, error: "Member signup is disabled by admin" });
      const exists = tree.users.some((u) => u.username.toLowerCase() === username.toLowerCase());
      if (exists) return sendJson(res, 409, { ok: false, error: "Username already exists" });
      const role = tree.users.length === 0 ? "admin" : "member";
      user = { id: crypto.randomUUID().slice(0, 8), username, role, pinHash: hashPin(pin), personId: "" };
      tree.users.push(user);
      store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "signup", summary: `Registered ${role} account` });
    } else {
      user = tree.users.find((u) => u.username.toLowerCase() === username.toLowerCase());
      if (!user || !verifyPin(pin, user.pinHash)) return sendJson(res, 401, { ok: false, error: "Invalid PIN" });
      store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "login", summary: "Signed in" });
    }
    const token = crypto.randomBytes(24).toString("hex");
    tree.sessions[token] = { userId: user.id, createdAt: new Date().toISOString() };
    store.save(tree, true);
    return sendJson(res, 200, { ok: true, token, snapshot: snap(user) });
  }

  const user = getUser(req, url);
  if (!user && url.pathname.startsWith("/api/")) return sendJson(res, 401, { ok: false, unauthorized: true });
  const isAdmin = user?.role === "admin";

  if (req.method === "POST" && url.pathname === "/api/auth/logout") {
    const tok = String(req.headers["x-session-token"] || "").trim();
    if (tok && tree.sessions[tok]) {
      delete tree.sessions[tok];
      store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "logout", summary: "Signed out" });
      store.save(tree, false);
    }
    return sendJson(res, 200, { ok: true, preview: previewSnapshot() });
  }
  if (req.method === "GET" && url.pathname === "/api/state") {
    return sendJson(res, 200, { ok: true, snapshot: snap(user, { focusId: url.searchParams.get("focusId") || "", familyId: url.searchParams.get("familyId") || "", upGens: url.searchParams.get("upGens") || 3, downGens: url.searchParams.get("downGens") || 2 }) });
  }
  if (req.method === "PATCH" && url.pathname === "/api/admin/settings") {
    if (!isAdmin) return sendJson(res, 403, { ok: false, error: "Admin required" });
    const body = await parseBody(req).catch(() => ({}));
    if (typeof body.allowSignup === "boolean") tree.allowSignup = body.allowSignup;
    if (typeof body.nameOnlyByDefault === "boolean") tree.nameOnlyByDefault = body.nameOnlyByDefault;
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "settings", summary: `Updated signup=${tree.allowSignup}, nameOnly=${tree.nameOnlyByDefault}` });
    store.save(tree, false);
    return sendJson(res, 200, { ok: true, snapshot: snap(user) });
  }
  if (req.method === "POST" && url.pathname === "/api/access-requests") {
    const body = await parseBody(req).catch(() => ({}));
    const scope = body.scope === "family" ? "family" : "person";
    const targetId = String(body.targetId || "").trim();
    if (!targetId) return sendJson(res, 400, { ok: false, error: "targetId required" });
    const exists = scope === "family" ? tree.families.some((f) => f.id === targetId) : tree.people.some((p) => p.id === targetId);
    if (!exists) return sendJson(res, 404, { ok: false, error: "Target not found" });
    tree.accessRequests = Array.isArray(tree.accessRequests) ? tree.accessRequests : [];
    const dup = tree.accessRequests.find((r) => r.requesterId === user.id && r.scope === scope && r.targetId === targetId && r.status === "pending");
    if (dup) return sendJson(res, 200, { ok: true, duplicate: true, snapshot: snap(user) });
    const reqItem = { id: `req-${crypto.randomUUID().slice(0, 8)}`, requesterId: user.id, requesterName: user.username, scope, targetId, note: String(body.note || "").trim().slice(0, 300), status: "pending", createdAt: new Date().toISOString() };
    tree.accessRequests.unshift(reqItem);
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "access_request", summary: `Requested ${scope} access to ${targetId}` });
    store.save(tree, false);
    return sendJson(res, 200, { ok: true, request: reqItem, snapshot: snap(user) });
  }
  const accMatch = url.pathname.match(/^\/api\/access-requests\/([a-zA-Z0-9-]+)\/decide$/);
  if (req.method === "POST" && accMatch) {
    if (!isAdmin) return sendJson(res, 403, { ok: false, error: "Admin required" });
    const body = await parseBody(req).catch(() => ({}));
    const r = (tree.accessRequests || []).find((x) => x.id === accMatch[1]);
    if (!r) return sendJson(res, 404, { ok: false, error: "Request not found" });
    const approve = body.decision === "approve";
    r.status = approve ? "approved" : "denied";
    r.reviewedBy = user.username;
    r.reviewedAt = new Date().toISOString();
    if (approve) {
      tree.accessGrants = Array.isArray(tree.accessGrants) ? tree.accessGrants : [];
      tree.accessGrants.push({ id: `gr-${crypto.randomUUID().slice(0, 8)}`, scope: r.scope, targetId: r.targetId, granteeUserId: r.requesterId, status: "granted", grantedBy: user.username, grantedAt: new Date().toISOString() });
    }
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "access_decide", summary: `${approve ? "Approved" : "Denied"} ${r.scope} access for ${r.requesterName}` });
    store.save(tree, false);
    return sendJson(res, 200, { ok: true, snapshot: snap(user) });
  }
  if (req.method === "POST" && url.pathname === "/api/families") {
    const body = await parseBody(req).catch(() => ({}));
    const name = String(body.name || "").trim().slice(0, 60);
    if (!name) return sendJson(res, 400, { ok: false, error: "Surname / branch name required" });
    const palette = ["#34d399", "#fbbf24", "#38bdf8", "#f472b6", "#a78bfa"];
    const fam = {
      id: `fam-${crypto.randomUUID().slice(0, 6)}`,
      name,
      branchLabel: String(body.branchLabel || `Branch ${tree.families.length + 1}`).trim().slice(0, 80),
      lineageCode: String(body.lineageCode || `BR-${tree.families.length + 1}`).trim().slice(0, 24),
      clan: String(body.clan || "Gotra / Clan").trim().slice(0, 60),
      origin: String(body.origin || "").trim().slice(0, 80),
      color: /^#[0-9a-fA-F]{6}$/.test(String(body.color || "")) ? body.color : palette[tree.families.length % palette.length]
    };
    tree.families.push(fam);
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "create_family", entityType: "family", entityId: fam.id, summary: `Added branch ${name} (${fam.branchLabel})` });
    await persistAndMaybeCloud(tree, false);
    return sendJson(res, 200, { ok: true, family: fam, snapshot: snap(user) });
  }
  if (req.method === "POST" && url.pathname === "/api/alliances") {
    const body = await parseBody(req).catch(() => ({}));
    const ally = {
      id: `ally-${crypto.randomUUID().slice(0, 6)}`,
      type: String(body.type || "Marriage").slice(0, 40),
      familyA: String(body.familyA || ""),
      familyB: String(body.familyB || ""),
      year: String(body.year || "").slice(0, 24),
      place: String(body.place || "").slice(0, 80),
      notes: String(body.notes || "").slice(0, 500),
      createdBy: user.username
    };
    tree.alliances.unshift(ally);
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "create_alliance", entityType: "alliance", entityId: ally.id, summary: `Linked ${ally.type} alliance` });
    await persistAndMaybeCloud(tree, false);
    return sendJson(res, 200, { ok: true, alliance: ally, snapshot: snap(user) });
  }
  if (req.method === "POST" && url.pathname === "/api/people") {
    const body = await parseBody(req).catch(() => ({}));
    const name = String(body.name || "").trim().slice(0, 80);
    if (!name) return sendJson(res, 400, { ok: false, error: "Name required" });
    const sex = ["M", "F", "U"].includes(body.sex) ? body.sex : "U";
    const id = `p-${crypto.randomUUID().slice(0, 8)}`;
    const by = Number(body.birthYear) || null;
    const person = {
      id, name,
      familyId: body.familyId || tree.families[0]?.id || "fam-sedhai-a",
      sex,
      maidenName: sex === "F" ? String(body.maidenName || "").trim().slice(0, 60) : "",
      nicknames: normalizeNicknames(body.nicknames),
      photoUrl: "", publicDetails: false,
      birth: { yearFrom: by, yearTo: by, place: "", circa: false, unknown: !by },
      death: { living: true, yearFrom: null, yearTo: null, place: "", circa: false, unknown: true },
      parents: [], spouses: [], profile: [], events: [], sources: [], notes: "",
      createdBy: user.username, updatedBy: user.username
    };
    const anchor = tree.people.find((p) => p.id === body.anchorId);
    if (anchor && body.relation === "child") person.parents = [anchor.id];
    tree.people.push(person);
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "create_person", entityType: "person", entityId: id, summary: `Added ${name}` });
    await persistAndMaybeCloud(tree, false);
    return sendJson(res, 200, { ok: true, createdId: id, snapshot: snap(user, { focusId: id }) });
  }
  const personMatch = url.pathname.match(/^\/api\/people\/([a-zA-Z0-9-]+)$/);
  if (req.method === "PATCH" && personMatch) {
    const body = await parseBody(req).catch(() => ({}));
    const p = tree.people.find((x) => x.id === personMatch[1]);
    if (!p) return sendJson(res, 404, { ok: false, error: "Member not found" });
    const canEdit = isAdmin || (p.createdBy && p.createdBy === user.username);
    if (!canEdit) return sendJson(res, 403, { ok: false, error: "Only admin or record author can edit inline" });
    if (typeof body.name === "string" && body.name.trim()) p.name = body.name.trim().slice(0, 80);
    if (typeof body.familyId === "string" && tree.families.some((f) => f.id === body.familyId)) p.familyId = body.familyId;
    if (typeof body.notes === "string") p.notes = body.notes.slice(0, 2000);
    if (typeof body.publicDetails === "boolean") p.publicDetails = body.publicDetails;
    if (body.sex && ["M", "F", "U"].includes(body.sex)) p.sex = body.sex;
    if (p.sex === "F") {
      if (typeof body.maidenName === "string") p.maidenName = body.maidenName.trim().slice(0, 60);
    } else {
      p.maidenName = "";
    }
    if (body.nicknames !== undefined) p.nicknames = normalizeNicknames(body.nicknames);
    if (body.birthYear !== undefined) {
      const y = Number(body.birthYear) || null;
      p.birth = Object.assign({}, p.birth || {}, { yearFrom: y, yearTo: y, unknown: !y });
    }
    if (typeof body.living === "boolean") p.death = Object.assign({}, p.death || {}, { living: body.living });
    p.updatedBy = user.username;
    p.updatedAt = new Date().toISOString();
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "update_person", entityType: "person", entityId: p.id, summary: `Edited ${p.name} inline` });
    await persistAndMaybeCloud(tree, false);
    return sendJson(res, 200, { ok: true, snapshot: snap(user, { focusId: p.id }) });
  }
  if (req.method === "POST" && url.pathname === "/api/links") {
    const body = await parseBody(req).catch(() => ({}));
    const ok = linkMembers(tree.people, String(body.sourceId || ""), String(body.targetId || ""), String(body.relation || ""));
    if (!ok) return sendJson(res, 400, { ok: false, error: "Invalid link" });
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "link", summary: `Linked ${body.sourceId} (${body.relation}) ${body.targetId}` });
    await persistAndMaybeCloud(tree, false);
    return sendJson(res, 200, { ok: true, snapshot: snap(user, { focusId: user.personId }) });
  }
  if (req.method === "POST" && url.pathname === "/api/backups/snapshot") {
    store.writeSnapshot(tree, false);
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "snapshot", summary: "Created server snapshot" });
    store.save(tree, false);
    return sendJson(res, 200, { ok: true, snapshot: snap(user) });
  }
  if (req.method === "PATCH" && url.pathname === "/api/cloud-backup") {
    if (!isAdmin) return sendJson(res, 403, { ok: false, error: "Admin required" });
    const body = await parseBody(req).catch(() => ({}));
    tree.cloudBackup = normalizeCloudBackupConfig(Object.assign({}, tree.cloudBackup, body, {
      googleSheets: Object.assign({}, tree.cloudBackup?.googleSheets, body.googleSheets || {}),
      s3: Object.assign({}, tree.cloudBackup?.s3, body.s3 || {}),
      webdav: Object.assign({}, tree.cloudBackup?.webdav, body.webdav || {})
    }));
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "cloud_config", summary: `Updated cloud backup (${tree.cloudBackup.provider})` });
    store.save(tree, false);
    return sendJson(res, 200, { ok: true, snapshot: snap(user) });
  }
  if (req.method === "POST" && url.pathname === "/api/cloud-backup/run") {
    if (!isAdmin) return sendJson(res, 403, { ok: false, error: "Admin required" });
    tree.cloudBackup = await runCloudBackup(STORAGE, tree, tree.cloudBackup);
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "cloud_run", summary: tree.cloudBackup.lastStatus });
    store.save(tree, false);
    return sendJson(res, 200, { ok: true, snapshot: snap(user) });
  }
  if (req.method === "GET" && url.pathname === "/api/export/json") {
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "export_json", summary: isAdmin ? "Admin exported JSON backup" : "User exported JSON backup" });
    store.save(tree, false);
    return sendJson(res, 200, { ok: true, promptNote: isAdmin ? "Admin export ready" : "User backup copy ready", tree: Object.assign({}, tree, { sessions: {} }) });
  }
  if (req.method === "GET" && url.pathname === "/api/export/gedcom") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(exportGedcom(tree, APP_VERSION));
  }
  if (req.method === "POST" && url.pathname === "/api/import/json") {
    const body = await parseBody(req).catch(() => ({}));
    const incoming = body.tree || body.backup || body;
    if (!incoming || !Array.isArray(incoming.people)) return sendJson(res, 400, { ok: false, error: "Invalid tree JSON" });
    const count = incoming.people.length;
    const threshold = Number(tree.governance?.massiveChangeThreshold || 5);
    if (!isAdmin || (tree.governance?.requireAdminApprovalOnMassiveChange && count >= threshold)) {
      const item = { id: `appr-${crypto.randomUUID().slice(0, 8)}`, kind: "import_json", requestedById: user.id, requestedByName: user.username, createdAt: new Date().toISOString(), summary: `${count} people`, payload: incoming };
      tree.pendingApprovals.unshift(item);
      store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "import_queued", summary: `Queued import of ${count} people for admin preview` });
      store.save(tree, false);
      return sendJson(res, 200, { ok: true, queued: true, snapshot: snap(user) });
    }
    store.writeSnapshot(tree, false);
    const next = normalizeTree(incoming);
    next.users = tree.users; next.sessions = tree.sessions;
    store.setTree(next);
    store.appendAudit(store.getTree(), { actorId: user.id, actorName: user.username, role: user.role, action: "import_applied", summary: `Admin imported ${count} people` });
    await persistAndMaybeCloud(store.getTree(), true);
    return sendJson(res, 200, { ok: true, queued: false, snapshot: snap(user) });
  }
  const apprMatch = url.pathname.match(/^\/api\/approvals\/([a-zA-Z0-9-]+)\/decide$/);
  if (req.method === "POST" && apprMatch) {
    if (!isAdmin) return sendJson(res, 403, { ok: false, error: "Admin required" });
    const body = await parseBody(req).catch(() => ({}));
    const idx = tree.pendingApprovals.findIndex((a) => a.id === apprMatch[1]);
    if (idx === -1) return sendJson(res, 404, { ok: false, error: "Not found" });
    const item = tree.pendingApprovals[idx];
    tree.pendingApprovals.splice(idx, 1);
    if (body.decision === "approve" && item.kind === "import_json" && item.payload) {
      store.writeSnapshot(tree, false);
      const ids = new Set(tree.people.map((p) => p.id));
      for (const p of item.payload.people || []) {
        if (!ids.has(p.id)) tree.people.push(Object.assign({}, p, { createdBy: item.requestedByName, updatedBy: user.username }));
      }
      store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "approve_import", summary: `Approved import by ${item.requestedByName}` });
      await persistAndMaybeCloud(tree, true);
    } else {
      store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "reject_import", summary: `Rejected import by ${item.requestedByName}` });
      store.save(tree, false);
    }
    return sendJson(res, 200, { ok: true, snapshot: snap(user) });
  }
  if (req.method === "POST" && url.pathname === "/api/admin/purge-user-data") {
    if (!isAdmin) return sendJson(res, 403, { ok: false, error: "Admin required" });
    const body = await parseBody(req).catch(() => ({}));
    const actorId = String(body.actorId || "");
    const targetUser = tree.users.find((u) => u.id === actorId);
    const actorName = targetUser?.username || actorId;
    store.writeSnapshot(tree, false);
    const before = tree.people.length;
    tree.people = tree.people.filter((p) => p.createdBy !== actorName && p.createdBy !== actorId);
    tree.alliances = tree.alliances.filter((a) => a.createdBy !== actorName && a.createdBy !== actorId);
    tree.auditLog = tree.auditLog.filter((a) => a.actorId !== actorId && a.actorName !== actorName);
    store.appendAudit(tree, { actorId: user.id, actorName: user.username, role: user.role, action: "purge_spam", summary: `Purged ${before - tree.people.length} records by ${actorName}` });
    store.save(tree, true);
    return sendJson(res, 200, { ok: true, snapshot: snap(user) });
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(INDEX_HTML);
});

setInterval(() => { if (STORAGE.writable) store.maybeAutoBackup(store.getTree(), false); }, 30000);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Lineage (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});
