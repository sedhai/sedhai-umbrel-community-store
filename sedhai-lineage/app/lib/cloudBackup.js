"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const https = require("https");
const http = require("http");

function defaultCloudBackupConfig() {
  return {
    provider: "none",
    enabled: false,
    autoOnSave: false,
    intervalMinutes: 60,
    lastStatus: "Not configured",
    lastRunAt: "",
    lastError: "",
    googleSheets: { webhookUrl: "", sheetTab: "SedhaiLineageBackups" },
    s3: { uploadUrl: "", method: "PUT", headersJson: "{}" },
    webdav: { baseUrl: "", username: "", password: "", remotePath: "sedhai-lineage-backup.json" }
  };
}

function normalizeCloudBackupConfig(raw) {
  const base = defaultCloudBackupConfig();
  if (!raw || typeof raw !== "object") return base;
  return {
    provider: ["none", "google_sheets_webhook", "s3_presigned", "webdav"].includes(raw.provider) ? raw.provider : base.provider,
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : base.enabled,
    autoOnSave: raw.autoOnSave !== undefined ? Boolean(raw.autoOnSave) : base.autoOnSave,
    intervalMinutes: Math.max(5, Math.min(10080, Number(raw.intervalMinutes || 60))),
    lastStatus: String(raw.lastStatus || base.lastStatus),
    lastRunAt: String(raw.lastRunAt || ""),
    lastError: String(raw.lastError || ""),
    googleSheets: Object.assign({}, base.googleSheets, raw.googleSheets || {}),
    s3: Object.assign({}, base.s3, raw.s3 || {}),
    webdav: Object.assign({}, base.webdav, raw.webdav || {})
  };
}

function buildSpreadsheetRows(tree) {
  const rows = [["RecordType", "ID", "Name", "Sex", "MaidenName", "Nicknames", "FamilyBranch", "BirthSpan", "DeathSpan", "CreatedBy", "UpdatedBy", "Notes", "UpdatedAt"]];
  const famMap = new Map((tree.families || []).map((f) => [f.id, f.name]));
  for (const p of tree.people || []) {
    const b = p.birth || {};
    const d = p.death || {};
    const bSpan = `${b.circa ? "c. " : ""}${b.yearFrom || ""}${b.yearTo && b.yearTo !== b.yearFrom ? "-" + b.yearTo : ""}`.trim();
    const dSpan = d.living ? "Living" : `${d.circa ? "c. " : ""}${d.yearFrom || ""}${d.yearTo && d.yearTo !== d.yearFrom ? "-" + d.yearTo : ""}`.trim();
    const maiden = p.sex === "F" ? (p.maidenName || "") : "";
    const nicks = Array.isArray(p.nicknames) ? p.nicknames.join("|") : "";
    rows.push(["PERSON", p.id, p.name || "", p.sex || "U", maiden, nicks, famMap.get(p.familyId) || p.familyId || "", bSpan, dSpan, p.createdBy || "", p.updatedBy || "", String(p.notes || "").replace(/\s+/g, " ").slice(0, 400), tree.updatedAt || ""]);
  }
  for (const a of tree.alliances || []) {
    rows.push(["ALLIANCE", a.id, a.type || "Marriage", "", "", "", `${a.familyA || ""} <-> ${a.familyB || ""}`, a.year || "", a.place || "", a.createdBy || "", "", String(a.notes || "").replace(/\s+/g, " ").slice(0, 400), tree.updatedAt || ""]);
  }
  return rows;
}

function toCsvRows(rows) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return rows.map((r) => r.map(esc).join(",")).join("\n");
}

function httpRequest(targetUrl, { method = "POST", headers = {}, body = "", timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(targetUrl); } catch { return reject(new Error("Invalid URL")); }
    const mod = parsed.protocol === "https:" ? https : http;
    const req = mod.request(parsed, { method, headers, timeout: timeoutMs }, (res) => {
      let data = "";
      res.on("data", (c) => { data += c.toString("utf8"); });
      res.on("end", () => {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve({ status: res.statusCode, body: data.slice(0, 500) });
        else reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 200)}`));
      });
    });
    req.on("timeout", () => { req.destroy(); reject(new Error("Request timed out")); });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function writeOutboxBundle(storage, tree, provider) {
  if (!storage || !storage.writable) return null;
  const outboxDir = path.join(storage.dataDir, "cloud-outbox");
  fs.mkdirSync(outboxDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonPayload = JSON.stringify(Object.assign({}, tree, { sessions: {} }), null, 2);
  const csvPayload = toCsvRows(buildSpreadsheetRows(tree));
  const sha256 = crypto.createHash("sha256").update(jsonPayload).digest("hex");
  const jsonFile = path.join(outboxDir, `lineage-${provider}-${stamp}.json`);
  const csvFile = path.join(outboxDir, `lineage-${provider}-${stamp}.csv`);
  fs.writeFileSync(jsonFile, jsonPayload, "utf8");
  fs.writeFileSync(csvFile, csvPayload, "utf8");
  return { outboxDir, jsonFile, csvFile, sha256, jsonPayload, csvPayload };
}

async function runCloudBackup(storage, tree, cfgInput) {
  const cfg = normalizeCloudBackupConfig(cfgInput);
  const bundle = writeOutboxBundle(storage, tree, cfg.provider || "local");
  const rows = buildSpreadsheetRows(tree);
  const nowIso = new Date().toISOString();

  if (!cfg.enabled || cfg.provider === "none") {
    return Object.assign({}, cfg, {
      lastRunAt: nowIso,
      lastError: "",
      lastStatus: bundle ? `Saved local outbox bundle (${path.basename(bundle.jsonFile)})` : "Cloud backup disabled"
    });
  }

  try {
    if (cfg.provider === "google_sheets_webhook") {
      const url = String(cfg.googleSheets.webhookUrl || "").trim();
      if (!url) throw new Error("Google Sheets webhook URL required");
      const payload = JSON.stringify({
        app: "sedhai-lineage", version: tree.version, exportedAt: nowIso,
        sha256: bundle ? bundle.sha256 : "", sheetTab: cfg.googleSheets.sheetTab || "SedhaiLineageBackups",
        rows, csv: bundle ? bundle.csvPayload : toCsvRows(rows),
        tree: Object.assign({}, tree, { sessions: {} })
      });
      const res = await httpRequest(url, { method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }, body: payload });
      return Object.assign({}, cfg, { lastRunAt: nowIso, lastError: "", lastStatus: `Google Sheets synced (HTTP ${res.status})` });
    }
    if (cfg.provider === "s3_presigned") {
      const url = String(cfg.s3.uploadUrl || "").trim();
      if (!url) throw new Error("S3/R2/B2 presigned URL required");
      let extraHeaders = {};
      try { extraHeaders = JSON.parse(cfg.s3.headersJson || "{}"); } catch {}
      const body = bundle ? bundle.jsonPayload : JSON.stringify(Object.assign({}, tree, { sessions: {} }));
      const res = await httpRequest(url, { method: (cfg.s3.method || "PUT").toUpperCase(), headers: Object.assign({ "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }, extraHeaders), body });
      return Object.assign({}, cfg, { lastRunAt: nowIso, lastError: "", lastStatus: `Object storage uploaded (HTTP ${res.status})` });
    }
    if (cfg.provider === "webdav") {
      const base = String(cfg.webdav.baseUrl || "").trim().replace(/\/+$/, "");
      const rel = String(cfg.webdav.remotePath || "sedhai-lineage-backup.json").replace(/^\/+/, "");
      if (!base) throw new Error("WebDAV base URL required");
      const body = bundle ? bundle.jsonPayload : JSON.stringify(Object.assign({}, tree, { sessions: {} }));
      const headers = { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) };
      if (cfg.webdav.username) headers.Authorization = `Basic ${Buffer.from(`${cfg.webdav.username}:${cfg.webdav.password || ""}`).toString("base64")}`;
      const res = await httpRequest(`${base}/${rel}`, { method: "PUT", headers, body });
      return Object.assign({}, cfg, { lastRunAt: nowIso, lastError: "", lastStatus: `WebDAV uploaded (HTTP ${res.status})` });
    }
    throw new Error("Unsupported provider");
  } catch (err) {
    return Object.assign({}, cfg, { lastRunAt: nowIso, lastError: err.message, lastStatus: `Cloud backup failed: ${err.message}` });
  }
}

module.exports = { defaultCloudBackupConfig, normalizeCloudBackupConfig, buildSpreadsheetRows, toCsvRows, runCloudBackup };
