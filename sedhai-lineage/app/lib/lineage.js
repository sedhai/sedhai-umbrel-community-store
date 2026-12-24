"use strict";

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

function findRelationshipPath(people, fromId, toId) {
  if (!fromId || !toId || fromId === toId) return { steps: 0, label: "Self" };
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
      if (nid === toId) return { steps: next.length - 1, label: next.map((id) => byId.get(id)?.name || id).join(" → ") };
      visited.add(nid);
      queue.push(next);
    }
  }
  return { steps: -1, label: "Allied / Unlinked" };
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
    const surname = (p.maidenName || (p.name || "").split(" ").pop() || "").replace(/\r?\n/g, " ");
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

  const people = tree.people.map((p) => Object.assign({}, p, {
    familyName: famMap.get(p.familyId)?.name || "Family",
    familyColor: famMap.get(p.familyId)?.color || "#34d399",
    spanLabel: formatYearSpan(p),
    relFromFocus: findRelationshipPath(tree.people, focusId, p.id).label
  }));

  return {
    version: tree.version,
    appVersion,
    updatedAt: tree.updatedAt,
    storageWarning,
    activeDataDir: storageDataDir,
    livingPrivacy: tree.livingPrivacy,
    governance: tree.governance,
    autoBackup: tree.autoBackup,
    cloudBackup: sanitizeCloudForClient(tree.cloudBackup, isAdmin),
    user: { id: user.id, username: user.username, role: user.role || "member", personId: user.personId },
    focusId,
    familyFilter,
    upGens,
    downGens,
    families: tree.families,
    alliances: tree.alliances,
    categories: tree.categories,
    auditLog: (tree.auditLog || []).slice().reverse().slice(0, 120),
    pendingApprovals: isAdmin ? (tree.pendingApprovals || []) : (tree.pendingApprovals || []).filter((a) => a.requestedById === user.id),
    people,
    perspective: buildPerspectiveTree(people, focusId, upGens, downGens, familyFilter),
    snapshots
  };
}

module.exports = { formatYearSpan, findRelationshipPath, buildPerspectiveTree, linkMembers, exportGedcom, buildSnapshot };
