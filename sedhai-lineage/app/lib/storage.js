"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { defaultCloudBackupConfig, normalizeCloudBackupConfig } = require("./cloudBackup");

function safeMkdir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); return true; } catch { return false; }
}

function probeWritable(dir) {
  if (!dir || !safeMkdir(dir)) return false;
  const probe = path.join(dir, `.probe-${process.pid}-${Date.now()}`);
  try { fs.writeFileSync(probe, "ok", "utf8"); fs.unlinkSync(probe); return true; }
  catch { try { fs.unlinkSync(probe); } catch {} return false; }
}

function resolveStorage(preferredDataDir) {
  const candidates = [
    preferredDataDir,
    path.join(preferredDataDir, "sedhai-lineage"),
    "/tmp/sedhai-lineage-fallback"
  ];
  let activeDir = candidates[candidates.length - 1];
  let writable = false;
  let warning = "";

  for (const dir of candidates) {
    if (probeWritable(dir)) {
      activeDir = dir;
      writable = true;
      if (dir !== preferredDataDir) {
        warning = `Write fallback active: '${preferredDataDir}' not writable; using '${dir}'. Run: sudo chown -R 1000:1000 ${preferredDataDir}`;
      }
      break;
    }
  }
  if (!writable) warning = "Memory fallback active: no writable data directory found.";

  const backupsDir = path.join(activeDir, "backups");
  const autoBackupsDir = path.join(backupsDir, "auto");
  const photosDir = path.join(activeDir, "photos");
  if (writable) {
    safeMkdir(backupsDir);
    safeMkdir(autoBackupsDir);
    safeMkdir(photosDir);
  }

  return {
    dataDir: activeDir,
    backupsDir,
    autoBackupsDir,
    photosDir,
    treeFile: path.join(activeDir, "tree.json"),
    backupFile: path.join(activeDir, "tree.json.bak"),
    writable,
    warning
  };
}

function safeParseJson(raw) {
  try { return JSON.parse(raw); } catch { return null; }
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

function normalizeNicknames(val) {
  if (Array.isArray(val)) return val.map((x) => String(x).trim()).filter(Boolean).slice(0, 12);
  return String(val || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 12);
}

function defaultTree() {
  return {
    version: 5.3,
    users: [],
    sessions: {},
    allowSignup: true,
    families: [
      { id: "fam-sedhai-a", name: "Sedhai", branchLabel: "Primary Branch (Unlinked)", lineageCode: "SED-1", clan: "Gotra / Clan", origin: "Nepal", color: "#34d399" },
      { id: "fam-sedhai-b", name: "Sedhai", branchLabel: "Separate Line (Same Surname)", lineageCode: "SED-2", clan: "Gotra / Clan", origin: "Regional", color: "#38bdf8" },
      { id: "fam-allied", name: "Allied House", branchLabel: "Matrimonial Alliance", lineageCode: "ALY-1", clan: "Clan", origin: "Regional", color: "#fbbf24" }
    ],
    alliances: [
      {
        id: "ally-1",
        type: "Marriage",
        familyA: "fam-sedhai-a",
        familyB: "fam-allied",
        personA: "p-me",
        personB: "p-spouse",
        year: "c. 2016",
        place: "Sydney",
        notes: "Primary inter-family marriage alliance.",
        createdBy: "system"
      }
    ],
    categories: ["Core Bio", "Migration", "Occupation", "Stories", "Heirlooms", "Medical", "Sources"],
    livingPrivacy: true,
    nameOnlyByDefault: true,
    accessGrants: [],
    accessRequests: [],
    governance: {
      massiveChangeThreshold: 5,
      requireAdminPreviewOnImport: true,
      requireAdminApprovalOnMassiveChange: true,
      encourageUserBackupOnSession: true
    },
    autoBackup: { enabled: true, intervalSeconds: 120, keepCount: 40, lastAutoAt: "" },
    cloudBackup: defaultCloudBackupConfig(),
    auditLog: [],
    pendingApprovals: [],
    people: [
      {
        id: "p-gp",
        name: "Grandparent Example",
        familyId: "fam-sedhai-a",
        maidenName: "",
        nicknames: [],
        sex: "M",
        photoUrl: "",
        publicDetails: false,
        birth: { yearFrom: 1938, yearTo: 1942, place: "Kathmandu", circa: true, unknown: false },
        death: { living: false, yearFrom: 2018, yearTo: 2018, place: "Sydney", circa: false, unknown: false },
        parents: [],
        spouses: [],
        profile: [{ id: "f1", category: "Migration", label: "Origin", value: "Nepal" }],
        events: [{ id: "e1", type: "Migration", year: "c. 1979", place: "Sydney", notes: "Family settlement." }],
        sources: [{ id: "s1", title: "Family Oral History", citation: "Recorded 2016" }],
        notes: "",
        createdBy: "system",
        updatedBy: "system"
      },
      {
        id: "p-par",
        name: "Parent Example",
        familyId: "fam-sedhai-a",
        maidenName: "",
        nicknames: [],
        sex: "F",
        photoUrl: "",
        publicDetails: false,
        birth: { yearFrom: 1962, yearTo: 1962, place: "Kathmandu", circa: false, unknown: false },
        death: { living: true, yearFrom: null, yearTo: null, place: "", circa: false, unknown: true },
        parents: ["p-gp"],
        spouses: [],
        profile: [],
        events: [],
        sources: [],
        notes: "",
        createdBy: "system",
        updatedBy: "system"
      },
      {
        id: "p-me",
        name: "You (Starter Node)",
        familyId: "fam-sedhai-a",
        maidenName: "",
        nicknames: [],
        sex: "U",
        photoUrl: "",
        publicDetails: false,
        birth: { yearFrom: 1988, yearTo: 1988, place: "Sydney", circa: false, unknown: false },
        death: { living: true, yearFrom: null, yearTo: null, place: "", circa: false, unknown: true },
        parents: ["p-par"],
        spouses: ["p-spouse"],
        profile: [],
        events: [],
        sources: [],
        notes: "",
        createdBy: "system",
        updatedBy: "system"
      },
      {
        id: "p-spouse",
        name: "Spouse / Allied Member",
        familyId: "fam-allied",
        maidenName: "",
        nicknames: [],
        sex: "U",
        photoUrl: "",
        publicDetails: false,
        birth: { yearFrom: 1989, yearTo: 1991, place: "Melbourne", circa: true, unknown: false },
        death: { living: true, yearFrom: null, yearTo: null, place: "", circa: false, unknown: true },
        parents: [],
        spouses: ["p-me"],
        profile: [],
        events: [],
        sources: [],
        notes: "",
        createdBy: "system",
        updatedBy: "system"
      }
    ],
    updatedAt: new Date().toISOString()
  };
}

function normalizeTree(raw) {
  const base = defaultTree();
  if (!raw || typeof raw !== "object") return base;
  const families = Array.isArray(raw.families) && raw.families.length
    ? raw.families.map((f, i) => Object.assign({
        branchLabel: `Branch ${i + 1}`,
        lineageCode: `BR-${i + 1}`,
        clan: "Gotra / Clan",
        origin: "",
        color: "#34d399"
      }, f))
    : base.families;
  const defaultFamId = families[0].id;
  const users = Array.isArray(raw.users)
    ? raw.users.map((u, idx) => Object.assign({ role: idx === 0 ? "admin" : "member" }, u))
    : [];
  const people = Array.isArray(raw.people) && raw.people.length
    ? raw.people.map((p) => {
        const sex = ["M", "F", "U"].includes(p.sex) ? p.sex : "U";
        return Object.assign({
          familyId: defaultFamId,
          maidenName: "",
          nicknames: [],
          sex: "U",
          photoUrl: "",
          publicDetails: false,
          profile: [],
          events: [],
          sources: [],
          notes: "",
          createdBy: "system",
          updatedBy: "system"
        }, p, {
          sex,
          maidenName: sex === "F" ? String(p.maidenName || "").trim() : "",
          nicknames: normalizeNicknames(p.nicknames)
        });
      })
    : base.people;

  return Object.assign(base, raw, {
    version: Number(raw.version || 5.3),
    users,
    sessions: raw.sessions && typeof raw.sessions === "object" ? raw.sessions : {},
    allowSignup: raw.allowSignup !== undefined ? Boolean(raw.allowSignup) : true,
    families,
    alliances: Array.isArray(raw.alliances) ? raw.alliances : [],
    categories: Array.isArray(raw.categories) && raw.categories.length ? raw.categories : base.categories,
    livingPrivacy: raw.livingPrivacy !== undefined ? Boolean(raw.livingPrivacy) : true,
    nameOnlyByDefault: raw.nameOnlyByDefault !== undefined ? Boolean(raw.nameOnlyByDefault) : true,
    accessGrants: Array.isArray(raw.accessGrants) ? raw.accessGrants : [],
    accessRequests: Array.isArray(raw.accessRequests) ? raw.accessRequests : [],
    governance: Object.assign({}, base.governance, raw.governance || {}),
    autoBackup: Object.assign({ enabled: true, intervalSeconds: 120, keepCount: 40, lastAutoAt: "" }, raw.autoBackup || {}),
    cloudBackup: normalizeCloudBackupConfig(raw.cloudBackup),
    auditLog: Array.isArray(raw.auditLog) ? raw.auditLog.slice(-500) : [],
    pendingApprovals: Array.isArray(raw.pendingApprovals) ? raw.pendingApprovals : [],
    people,
    updatedAt: raw.updatedAt || new Date().toISOString()
  });
}

function createStore(storage) {
  let storageWarning = storage.warning;
  let lastAutoWriteMs = 0;

  function appendAudit(target, entry) {
    const rec = {
      id: `aud-${crypto.randomUUID().slice(0, 8)}`,
      at: new Date().toISOString(),
      actorId: entry.actorId || "system",
      actorName: entry.actorName || "system",
      role: entry.role || "member",
      action: entry.action || "update",
      entityType: entry.entityType || "person",
      entityId: entry.entityId || "",
      summary: entry.summary || ""
    };
    target.auditLog = Array.isArray(target.auditLog) ? target.auditLog : [];
    target.auditLog.push(rec);
    if (target.auditLog.length > 500) target.auditLog = target.auditLog.slice(-500);
    return rec;
  }

  function writeSnapshot(target, isAuto = false) {
    if (!storage.writable) return null;
    try {
      const dir = isAuto ? storage.autoBackupsDir : storage.backupsDir;
      safeMkdir(dir);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const filename = `${isAuto ? "auto-tree" : "tree"}-${stamp}.json`;
      fs.writeFileSync(path.join(dir, filename), JSON.stringify(Object.assign({}, target, { sessions: {} }), null, 2), "utf8");
      const keep = isAuto ? Math.max(5, Math.min(200, Number(target.autoBackup?.keepCount || 40))) : 35;
      const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
      while (files.length > keep) {
        try { fs.unlinkSync(path.join(dir, files.shift())); } catch {}
      }
      if (isAuto) target.autoBackup = Object.assign({}, target.autoBackup, { lastAutoAt: new Date().toISOString() });
      return filename;
    } catch { return null; }
  }

  function maybeAutoBackup(target, force = false) {
    const cfg = target.autoBackup || {};
    if (!cfg.enabled) return;
    const intervalMs = Math.max(15, Number(cfg.intervalSeconds || 120)) * 1000;
    const now = Date.now();
    if (!force && now - lastAutoWriteMs < intervalMs) return;
    lastAutoWriteMs = now;
    writeSnapshot(target, true);
  }

  function save(target, snap = false) {
    target.version = Number(target.version || 5.3) + 1;
    target.updatedAt = new Date().toISOString();
    if (!storage.writable) return;
    const serialized = JSON.stringify(target, null, 2);
    const tmp = `${storage.treeFile}.tmp.${process.pid}`;
    try {
      if (fs.existsSync(storage.treeFile)) {
        try { fs.copyFileSync(storage.treeFile, storage.backupFile); } catch {}
      }
      fs.writeFileSync(tmp, serialized, "utf8");
      fs.renameSync(tmp, storage.treeFile);
      if (snap) writeSnapshot(target, false);
      maybeAutoBackup(target, false);
      storageWarning = storage.warning;
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch {}
      storageWarning = `Write fallback active (${err.message})`;
    }
  }

  function load() {
    for (const fp of [storage.treeFile, storage.backupFile]) {
      try {
        if (fp && fs.existsSync(fp)) {
          const parsed = safeParseJson(fs.readFileSync(fp, "utf8"));
          if (parsed) return normalizeTree(parsed);
        }
      } catch {}
    }
    const initial = defaultTree();
    save(initial, false);
    return initial;
  }

  function listSnapshots() {
    if (!storage.writable) return [];
    const out = [];
    for (const [dir, kind] of [[storage.backupsDir, "manual"], [storage.autoBackupsDir, "auto"]]) {
      try {
        for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
          const st = fs.statSync(path.join(dir, name));
          out.push({ name, kind, sizeBytes: st.size, modifiedAt: st.mtime.toISOString() });
        }
      } catch {}
    }
    return out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, 50);
  }

  let tree = load();

  return {
    getTree: () => tree,
    setTree: (next) => { tree = normalizeTree(next); },
    getWarning: () => storageWarning,
    appendAudit,
    save,
    writeSnapshot,
    maybeAutoBackup,
    listSnapshots
  };
}

module.exports = { resolveStorage, safeParseJson, hashPin, verifyPin, normalizeNicknames, normalizeTree, createStore };
