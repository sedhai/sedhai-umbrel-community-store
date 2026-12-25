"use strict";

const { normalizeNicknames } = require("./storage");

function formatYearSpan(person) {
  const b = person.birth || {};
  const d = person.death || {};
  const fmt = (p, isBirth) => {
    if (!p || p.unknown) return isBirth ? "?" : "";
    const prefix = p.circa ? "c. " : "";
    if (p.yearFrom && p.yearTo && Number(p.yearFrom) !== Number(p.yearTo)) return `${prefix}${p.yearFrom}–${p.yearTo}`;
    const y = p.yearFrom || p.yearTo;
    return y ? `${prefix}${y}` : (isBirth ? "?" : "");
  };
  const bStr = fmt(b, true);
  if (d.living) return `${bStr} – present`;
  const dStr = fmt(d, false);
  return dStr ? `${bStr} – ${dStr}` : bStr;
}

function formatDisplayName(person, includeMaiden = true) {
  const nicks = normalizeNicknames(person.nicknames);
  const nickPart = nicks.length ? ` (${nicks.join(", ")})` : "";
  const maidenPart = includeMaiden && person.sex === "F" && person.maidenName ? ` [née ${person.maidenName}]` : "";
  return `${person.name}${nickPart}${maidenPart}`;
}

function findRelationshipPath(people, fromId, toId) {
  if (!fromId || !toId || fromId === toId) return { steps: 0, label: "Self", linked: true };
  const byId = new Map(people.map((p) => [p.id, p]));
  const queue = [[fromId]];
  const visited = new Set([fromId]);
  while (queue.length) {
    const curPath = queue.shift();
    const curId = curPath[curPath.length - 1];
    const p = byId.get(curId);
    if (!p) continue;
    const neighbors = [...(p.parents || []), ...(p.spouses || []), ...people.filter((o) => (o.parents || []).includes(curId)).map((o) => o.id)];
    for (const nid of neighbors) {
      if (visited.has(nid)) continue;
      const next = curPath.concat(nid);
      if (nid === toId) return { steps: next.length - 1, label: next.map((id) => byId.get(id)?.name || id).join(" → "), linked: true };
      visited.add(nid);
      queue.push(next);
    }
  }
  return { steps: -1, label: "Unlinked branch (verify relation)", linked: false };
}

function canViewPersonDetails(tree, user, person) {
  if (!user) return false;
  if (tree.nameOnlyByDefault === false) return true;
  if (user.role === "admin") return true;
  if (person.createdBy && person.createdBy === user.username) return true;
  if (person.publicDetails === true) return true;
  const grants = tree.accessGrants || [];
  return grants.some((g) =>
    g.status === "granted" &&
    g.granteeUserId === user.id &&
    ((g.scope === "person" && g.targetId === person.id) ||
     (g.scope === "family" && g.targetId === person.familyId))
  );
}

function redactPersonForUser(person, canView) {
  const nicks = normalizeNicknames(person.nicknames);
  if (canView) {
    const maiden = person.sex === "F" ? String(person.maidenName || "") : "";
    return Object.assign({}, person, {
      maidenName: maiden,
      nicknames: nicks,
      displayName: formatDisplayName(Object.assign({}, person, { maidenName: maiden, nicknames: nicks }), true),
      accessLevel: "full",
      redacted: false
    });
  }
  return {
    id: person.id,
    name: person.name,
    sex: person.sex || "U",
    maidenName: "",
    nicknames: nicks,
    displayName: nicks.length ? `${person.name} (${nicks.join(", ")})` : person.name,
    familyId: person.familyId,
    familyName: person.familyName,
    familyBranchLabel: person.familyBranchLabel,
    familyLineageCode: person.familyLineageCode,
    familyColor: person.familyColor,
    createdBy: person.createdBy || "system",
    updatedBy: person.updatedBy || "system",
    parents: [],
    spouses: [],
    spanLabel: "Name only (request access)",
    relFromFocus: person.relFromFocus,
    accessLevel: "name_only",
    redacted: true
  };
}

function buildFamilyConnections(tree) {
  const byId = new Map((tree.people || []).map((p) => [p.id, p]));
  const famMap = new Map((tree.families || []).map((f) => [f.id, f]));
  const pairKey = (a, b) => [a, b].sort().join("::");
  const map = new Map();

  const ensure = (a, b) => {
    if (!a || !b || a === b) return null;
    const k = pairKey(a, b);
    if (!map.has(k)) {
      map.set(k, {
        key: k,
        familyA: a,
        familyB: b,
        familyAName: famMap.get(a)?.name || a,
        familyBName: famMap.get(b)?.name || b,
        familyABranch: famMap.get(a)?.branchLabel || "",
        familyBBranch: famMap.get(b)?.branchLabel || "",
        links: []
      });
    }
    return map.get(k);
  };

  for (const al of tree.alliances || []) {
    const entry = ensure(al.familyA, al.familyB);
    if (entry) entry.links.push({ kind: "alliance", type: al.type || "Alliance", year: al.year || "", place: al.place || "" });
  }
  for (const p of tree.people || []) {
    for (const sid of p.spouses || []) {
      const sp = byId.get(sid);
      if (sp && sp.familyId && p.familyId && sp.familyId !== p.familyId) {
        const entry = ensure(p.familyId, sp.familyId);
        if (entry) entry.links.push({ kind: "marriage", type: "Spouse Link", personA: p.name, personB: sp.name });
      }
    }
    for (const pid of p.parents || []) {
      const par = byId.get(pid);
      if (par && par.familyId && p.familyId && par.familyId !== p.familyId) {
        const entry = ensure(par.familyId, p.familyId);
        if (entry) entry.links.push({ kind: "lineage", type: "Parent/Child", personA: par.name, personB: p.name });
      }
    }
  }
  return Array.from(map.values());
}

function buildSameSurnameBranches(tree) {
  const bySurname = new Map();
  for (const p of tree.people || []) {
    const parts = String(p.name || "").trim().split(/\s+/);
    const surname = (parts[parts.length - 1] || "").toLowerCase();
    if (!surname) continue;
    if (!bySurname.has(surname)) bySurname.set(surname, new Set());
    bySurname.get(surname).add(p.familyId);
  }
  return Array.from(bySurname.entries())
    .filter(([, s]) => s.size > 1)
    .map(([surname, s]) => ({ surname, branchCount: s.size, familyIds: Array.from(s) }));
}

function buildPerspectiveTree(people, focusId, upGens = 3, downGens = 2, familyFilter = "") {
  const pool = familyFilter ? people.filter((p) => p.familyId === familyFilter || p.id === focusId) : people;
  const byId = new Map(people.map((p) => [p.id, p]));
  const focus = byId.get(focusId) || pool[0] || people[0] || null;
  if (!focus) return { focus: null, ancestorTiers: [], spouses: [], siblings: [], descendantTiers: [] };

  const ancestorTiers = [];
  let level = (focus.parents || []).map((id) => byId.get(id)).filter(Boolean);
  const seenAnc = new Set(level.map((x) => x.id));
  for (let g = 1; g <= Math.max(0, Math.min(6, upGens)); g++) {
    if (!level.length) break;
    ancestorTiers.push({ generation: g, label: g === 1 ? "Parents" : g === 2 ? "Grandparents" : `${g - 1}x Great-Grandparents`, people: level });
    const next = [];
    for (const person of level) {
      for (const pid of person.parents || []) {
        const anc = byId.get(pid);
        if (anc && !seenAnc.has(anc.id)) { seenAnc.add(anc.id); next.push(anc); }
      }
    }
    level = next;
  }

  const spouses = (focus.spouses || []).map((id) => byId.get(id)).filter(Boolean);
  const parentSet = new Set(focus.parents || []);
  const siblings = people.filter((p) => p.id !== focus.id && (p.parents || []).some((pid) => parentSet.has(pid)));

  const descendantTiers = [];
  let dLevel = people.filter((p) => (p.parents || []).includes(focus.id));
  const seenDesc = new Set(dLevel.map((x) => x.id));
  for (let g = 1; g <= Math.max(0, Math.min(6, downGens)); g++) {
    if (!dLevel.length) break;
    descendantTiers.push({ generation: g, label: g === 1 ? "Children" : g === 2 ? "Grandchildren" : `${g - 1}x Great-Grandchildren`, people: dLevel });
    const ids = new Set(dLevel.map((x) => x.id));
    const next = people.filter((p) => !seenDesc.has(p.id) && (p.parents || []).some((pid) => ids.has(pid)));
    next.forEach((x) => seenDesc.add(x.id));
    dLevel = next;
  }

  return { focus, ancestorTiers, spouses, siblings, descendantTiers };
}

function linkMembers(people, sourceId, targetId, relation) {
  const src = people.find((p) => p.id === sourceId);
  const dst = people.find((p) => p.id === targetId);
  if (!src || !dst || src.id === dst.id) return false;
  if (relation === "parent") src.parents = Array.from(new Set((src.parents || []).concat(dst.id)));
  else if (relation === "child") dst.parents = Array.from(new Set((dst.parents || []).concat(src.id)));
  else if (relation === "spouse") {
    src.spouses = Array.from(new Set((src.spouses || []).concat(dst.id)));
    dst.spouses = Array.from(new Set((dst.spouses || []).concat(src.id)));
  } else if (relation === "sibling") {
    const merged = Array.from(new Set((src.parents || []).concat(dst.parents || [])));
    src.parents = merged.slice(); dst.parents = merged.slice();
  } else if (relation === "unlink_parent") {
    src.parents = (src.parents || []).filter((id) => id !== dst.id);
    dst.parents = (dst.parents || []).filter((id) => id !== src.id);
  } else if (relation === "unlink_spouse") {
    src.spouses = (src.spouses || []).filter((id) => id !== dst.id);
    dst.spouses = (dst.spouses || []).filter((id) => id !== src.id);
  }
  return true;
}

function exportGedcom(tree, appVersion) {
  const lines = ["0 HEAD", "1 SOUR SEDHAI_LINEAGE", `1 VERS ${appVersion}`, "1 GEDC", "2 VERS 5.5.1", "2 FORM LINEAGE-LINKED", "1 CHAR UTF-8"];
  for (const p of tree.people) {
    lines.push(`0 @${p.id}@ INDI`);
    const surname = (p.sex === "F" && p.maidenName ? p.maidenName : (p.name || "").split(" ").pop() || "").replace(/\r?\n/g, " ");
    lines.push(`1 NAME ${String(p.name || "Unknown").replace(/\r?\n/g, " ")} /${surname}/`);
    if (p.sex && ["M", "F"].includes(p.sex)) lines.push(`1 SEX ${p.sex}`);
  }
  lines.push("0 TRLR");
  return lines.join("\n");
}

function sanitizeCloudForClient(cfg, isAdmin) {
  const c = cfg || {};
  return {
    provider: c.provider || "none",
    enabled: Boolean(c.enabled),
    autoOnSave: Boolean(c.autoOnSave),
    intervalMinutes: Number(c.intervalMinutes || 60),
    lastStatus: c.lastStatus || "",
    lastRunAt: c.lastRunAt || "",
    lastError: c.lastError || "",
    googleSheets: {
      webhookUrl: isAdmin ? (c.googleSheets?.webhookUrl || "") : (c.googleSheets?.webhookUrl ? "[configured]" : ""),
      sheetTab: c.googleSheets?.sheetTab || "SedhaiLineageBackups"
    },
    s3: {
      uploadUrl: isAdmin ? (c.s3?.uploadUrl || "") : (c.s3?.uploadUrl ? "[configured]" : ""),
      method: c.s3?.method || "PUT",
      headersJson: isAdmin ? (c.s3?.headersJson || "{}") : "{}"
    },
    webdav: {
      baseUrl: isAdmin ? (c.webdav?.baseUrl || "") : (c.webdav?.baseUrl ? "[configured]" : ""),
      username: isAdmin ? (c.webdav?.username || "") : "",
      password: "",
      remotePath: c.webdav?.remotePath || "sedhai-lineage-backup.json"
    }
  };
}

function buildSnapshot(tree, user, appVersion, storageDataDir, storageWarning, snapshots, opts = {}) {
  const isAdmin = user.role === "admin";
  const focusId = opts.focusId || user.personId || (tree.people[0] && tree.people[0].id) || "";
  const upGens = Number(opts.upGens ?? 3);
  const downGens = Number(opts.downGens ?? 2);
  const familyFilter = opts.familyId || "";
  const famMap = new Map((tree.families || []).map((f) => [f.id, f]));

  const people = tree.people.map((p) => {
    const fam = famMap.get(p.familyId);
    const enriched = Object.assign({}, p, {
      familyName: fam?.name || "Family",
      familyBranchLabel: fam?.branchLabel || "",
      familyLineageCode: fam?.lineageCode || "",
      familyColor: fam?.color || "#34d399",
      spanLabel: formatYearSpan(p),
      relFromFocus: findRelationshipPath(tree.people, focusId, p.id).label
    });
    return redactPersonForUser(enriched, canViewPersonDetails(tree, user, p));
  });

  const myGrants = (tree.accessGrants || []).filter((g) => g.granteeUserId === user.id);
  const accessRequests = isAdmin
    ? (tree.accessRequests || [])
    : (tree.accessRequests || []).filter((r) => r.requesterId === user.id);

  return {
    version: tree.version,
    appVersion,
    updatedAt: tree.updatedAt,
    storageWarning,
    activeDataDir: storageDataDir,
    livingPrivacy: tree.livingPrivacy,
    nameOnlyByDefault: tree.nameOnlyByDefault !== false,
    allowSignup: tree.allowSignup !== false,
    governance: tree.governance,
    autoBackup: tree.autoBackup,
    cloudBackup: sanitizeCloudForClient(tree.cloudBackup, isAdmin),
    user: { id: user.id, username: user.username, role: user.role || "member", personId: user.personId },
    usersList: isAdmin ? (tree.users || []).map((u) => ({ id: u.id, username: u.username, role: u.role || "member" })) : [],
    focusId,
    familyFilter,
    upGens,
    downGens,
    families: tree.families,
    alliances: tree.alliances,
    familyConnections: buildFamilyConnections(tree),
    sameSurnameBranches: buildSameSurnameBranches(tree),
    myGrants,
    accessRequests,
    categories: tree.categories,
    auditLog: (tree.auditLog || []).slice().reverse().slice(0, 120),
    pendingApprovals: isAdmin ? (tree.pendingApprovals || []) : (tree.pendingApprovals || []).filter((a) => a.requestedById === user.id),
    people,
    perspective: buildPerspectiveTree(people, focusId, upGens, downGens, familyFilter),
    snapshots
  };
}

module.exports = { formatYearSpan, formatDisplayName, findRelationshipPath, buildPerspectiveTree, linkMembers, exportGedcom, buildSnapshot };
