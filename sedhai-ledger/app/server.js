"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v1.0.0";
const PORT = Number(process.env.PORT || 3855);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "assets");
const LEDGER_FILE = path.join(DATA_DIR, "ledger.json");
const MAX_BODY_BYTES = 128 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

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

function defaultLedger() {
  return {
    stores: ["Woolworths", "Coles", "Aldi", "Costco", "Chemist"],
    items: [
      {
        id: "seed-1",
        name: "Olive Oil (1L)",
        stores: ["Woolworths", "Coles"],
        qty: "1",
        regularPrice: 18,
        salePrice: 12.5,
        onSale: true,
        note: "Look for cold-pressed",
        bought: false,
        lastBoughtAt: null,
        lastBoughtStore: null
      }
    ],
    history: [],
    notes: [
      {
        id: "note-1",
        title: "Weekend Errands",
        body: "Check pantry before heading out; buy sale olive oil at whichever supermarket is on the way.",
        pinned: true,
        updatedAt: new Date().toISOString()
      }
    ]
  };
}

function loadLedger() {
  try {
    if (fs.existsSync(LEDGER_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LEDGER_FILE, "utf8"));
      return Object.assign(defaultLedger(), parsed, {
        stores: Array.isArray(parsed.stores) && parsed.stores.length ? parsed.stores : defaultLedger().stores,
        items: Array.isArray(parsed.items) ? parsed.items : [],
        history: Array.isArray(parsed.history) ? parsed.history : [],
        notes: Array.isArray(parsed.notes) ? parsed.notes : []
      });
    }
  } catch {}
  const initial = defaultLedger();
  saveLedger(initial);
  return initial;
}

let ledger = loadLedger();

function saveLedger(data = ledger) {
  try {
    fs.writeFileSync(LEDGER_FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error("Failed saving ledger:", err.message);
  }
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Body too large"));
        req.destroy();
        return;
      }
      raw += chunk.toString("utf8");
    });
    req.on("end", () => {
      try { resolve(JSON.parse(raw || "{}")); } catch { resolve({}); }
    });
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

function normalizeStores(stores) {
  const arr = Array.isArray(stores) ? stores : String(stores || "").split(",");
  const cleaned = arr
    .map((s) => String(s || "").trim())
    .filter(Boolean)
    .map((s) => s.slice(0, 32));
  const unique = Array.from(new Set(cleaned));
  return unique.length ? unique : ["General"];
}

function buildClientHtml() {
  const clientScript = [
    "(function () {",
    "  'use strict';",
    "  const LS_KEY = 'sedhai_ledger_cache_v1';",
    "  let state = { stores: [], items: [], history: [], notes: [] };",
    "  let activeStoreFilter = 'ALL';",
    "  let activeTab = 'shopping';",
    "",
    "  function el(tag, cls, text) {",
    "    const n = document.createElement(tag);",
    "    if (cls) n.className = cls;",
    "    if (text !== undefined && text !== null) n.textContent = String(text);",
    "    return n;",
    "  }",
    "",
    "  function fmtMoney(v) {",
    "    if (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) return '';",
    "    return '$' + Number(v).toFixed(2);",
    "  }",
    "",
    "  function fmtDate(iso) {",
    "    if (!iso) return 'Never';",
    "    const d = new Date(iso);",
    "    if (Number.isNaN(d.getTime())) return String(iso);",
    "    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });",
    "  }",
    "",
    "  async function api(url, method, body) {",
    "    const opts = { method: method || 'GET', headers: { 'Content-Type': 'application/json' } };",
    "    if (body) opts.body = JSON.stringify(body);",
    "    const res = await fetch(url, opts);",
    "    return res.json();",
    "  }",
    "",
    "  function saveCache() {",
    "    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) {}",
    "  }",
    "",
    "  function loadCache() {",
    "    try {",
    "      const raw = JSON.parse(localStorage.getItem(LS_KEY) || 'null');",
    "      if (raw && Array.isArray(raw.items)) state = raw;",
    "    } catch (e) {}",
    "  }",
    "",
    "  async function refreshState() {",
    "    try {",
    "      const d = await api('/api/state');",
    "      if (d && d.ok) { state = d.ledger; saveCache(); }",
    "    } catch (e) { loadCache(); }",
    "    renderAll();",
    "  }",
    "",
    "  function renderStoreCheckboxes() {",
    "    const box = document.getElementById('storeCheckboxes');",
    "    box.innerHTML = '';",
    "    (state.stores || []).forEach(function (st, i) {",
    "      const lbl = el('label', 'store-check');",
    "      const cb = document.createElement('input');",
    "      cb.type = 'checkbox';",
    "      cb.value = st;",
    "      if (i === 0) cb.checked = true;",
    "      lbl.appendChild(cb);",
    "      lbl.appendChild(el('span', null, st));",
    "      box.appendChild(lbl);",
    "    });",
    "  }",
    "",
    "  function renderFilterChips() {",
    "    const box = document.getElementById('filterChips');",
    "    box.innerHTML = '';",
    "    const openItems = (state.items || []).filter(function (x) { return !x.bought; });",
    "    const allChip = el('button', 'chip' + (activeStoreFilter === 'ALL' ? ' active' : ''), 'All Stores (' + openItems.length + ')');",
    "    allChip.type = 'button';",
    "    allChip.addEventListener('click', function () { activeStoreFilter = 'ALL'; renderShoppingGroups(); renderFilterChips(); });",
    "    box.appendChild(allChip);",
    "",
    "    (state.stores || []).forEach(function (st) {",
    "      const count = openItems.filter(function (x) { return (x.stores || []).indexOf(st) >= 0; }).length;",
    "      const chip = el('button', 'chip' + (activeStoreFilter === st ? ' active' : ''), st + (count ? ' (' + count + ')' : ''));",
    "      chip.type = 'button';",
    "      chip.addEventListener('click', function () { activeStoreFilter = st; renderShoppingGroups(); renderFilterChips(); });",
    "      box.appendChild(chip);",
    "    });",
    "  }",
    "",
    "  function renderShoppingGroups() {",
    "    const box = document.getElementById('shoppingGroups');",
    "    box.innerHTML = '';",
    "    const openItems = (state.items || []).filter(function (x) { return !x.bought; });",
    "    const storesToShow = activeStoreFilter === 'ALL' ? (state.stores || []) : [activeStoreFilter];",
    "    let renderedAny = false;",
    "",
    "    storesToShow.forEach(function (st) {",
    "      const matching = openItems.filter(function (x) { return (x.stores || []).indexOf(st) >= 0; });",
    "      if (!matching.length && activeStoreFilter === 'ALL') return;",
    "      renderedAny = true;",
    "",
    "      const card = el('section', 'group-card');",
    "      const head = el('div', 'group-head');",
    "      head.appendChild(el('h3', null, st));",
    "      head.appendChild(el('span', 'count-pill', matching.length + ' items'));",
    "      card.appendChild(head);",
    "",
    "      if (!matching.length) {",
    "        card.appendChild(el('div', 'empty', 'Nothing queued for ' + st + '.'));",
    "      } else {",
    "        matching.forEach(function (item) {",
    "          const row = el('div', 'item-row');",
    "          const left = el('div', 'item-main');",
    "          const titleRow = el('div', 'item-title-row');",
    "          titleRow.appendChild(el('strong', null, item.name));",
    "          if (item.qty) titleRow.appendChild(el('span', 'meta-tag', '×' + item.qty));",
    "          if (item.onSale && item.salePrice !== null && item.salePrice !== undefined) {",
    "            titleRow.appendChild(el('span', 'sale-tag', 'SALE ' + fmtMoney(item.salePrice)));",
    "          } else if (item.regularPrice) {",
    "            titleRow.appendChild(el('span', 'meta-tag', fmtMoney(item.regularPrice)));",
    "          }",
    "          left.appendChild(titleRow);",
    "",
    "          const tags = el('div', 'tags-line');",
    "          (item.stores || []).forEach(function (sName) {",
    "            tags.appendChild(el('span', 'store-pill' + (sName === st ? ' primary' : ''), sName));",
    "          });",
    "          if (item.lastBoughtAt) {",
    "            tags.appendChild(el('span', 'history-hint', 'Last bought: ' + fmtDate(item.lastBoughtAt) + (item.lastBoughtStore ? ' @ ' + item.lastBoughtStore : '')));",
    "          }",
    "          if (item.note) tags.appendChild(el('span', 'note-hint', item.note));",
    "          left.appendChild(tags);",
    "",
    "          const actions = el('div', 'item-actions');",
    "          const saleBtn = el('button', 'ghost sm', item.onSale ? 'Edit Sale' : '+ Sale');",
    "          saleBtn.type = 'button';",
    "          saleBtn.addEventListener('click', async function () {",
    "            const val = window.prompt('Sale price for ' + item.name + ' (leave blank to clear):', item.salePrice || '');",
    "            if (val === null) return;",
    "            const trimmed = val.trim();",
    "            const salePrice = trimmed === '' ? null : Number(trimmed);",
    "            const d = await api('/api/items/' + item.id, 'PATCH', { salePrice: salePrice, onSale: salePrice !== null && !Number.isNaN(salePrice) });",
    "            if (d && d.ok) { state = d.ledger; saveCache(); renderAll(); }",
    "          });",
    "          const buyBtn = el('button', 'buy-btn sm', 'Bought');",
    "          buyBtn.type = 'button';",
    "          buyBtn.addEventListener('click', async function () {",
    "            const d = await api('/api/items/' + item.id + '/buy', 'POST', { store: st });",
    "            if (d && d.ok) { state = d.ledger; saveCache(); renderAll(); }",
    "          });",
    "          const delBtn = el('button', 'ghost sm danger-text', '×');",
    "          delBtn.type = 'button';",
    "          delBtn.addEventListener('click', async function () {",
    "            const d = await api('/api/items/' + item.id, 'DELETE');",
    "            if (d && d.ok) { state = d.ledger; saveCache(); renderAll(); }",
    "          });",
    "          actions.appendChild(saleBtn); actions.appendChild(buyBtn); actions.appendChild(delBtn);",
    "          row.appendChild(left); row.appendChild(actions);",
    "          card.appendChild(row);",
    "        });",
    "      }",
    "      box.appendChild(card);",
    "    });",
    "",
    "    if (!renderedAny) {",
    "      box.appendChild(el('div', 'empty-card', 'Your shopping list is clear. Add an item above to start.'));",
    "    }",
    "  }",
    "",
    "  function renderHistory() {",
    "    const box = document.getElementById('historyList');",
    "    box.innerHTML = '';",
    "    const hist = state.history || [];",
    "    if (!hist.length) {",
    "      box.appendChild(el('div', 'empty-card', 'No purchases logged yet. Tap Bought on any item to record when it was bought.'));",
    "      return;",
    "    }",
    "    hist.forEach(function (h) {",
    "      const row = el('div', 'history-row');",
    "      const left = el('div');",
    "      left.appendChild(el('strong', null, h.name));",
    "      const sub = el('div', 'muted-sm', 'Bought ' + fmtDate(h.boughtAt) + (h.store ? (' at ' + h.store) : '') + (h.salePrice ? (' • Sale ' + fmtMoney(h.salePrice)) : ''));",
    "      left.appendChild(sub);",
    "      const reBtn = el('button', 'ghost sm', 'Re-add');",
    "      reBtn.type = 'button';",
    "      reBtn.addEventListener('click', async function () {",
    "        const d = await api('/api/items', 'POST', {",
    "          name: h.name,",
    "          stores: h.stores && h.stores.length ? h.stores : [h.store || (state.stores && state.stores[0]) || 'General'],",
    "          regularPrice: h.regularPrice || null,",
    "          salePrice: null,",
    "          onSale: false",
    "        });",
    "        if (d && d.ok) { state = d.ledger; saveCache(); activeTab = 'shopping'; renderAll(); }",
    "      });",
    "      row.appendChild(left); row.appendChild(reBtn);",
    "      box.appendChild(row);",
    "    });",
    "  }",
    "",
    "  function renderNotes() {",
    "    const box = document.getElementById('notesList');",
    "    box.innerHTML = '';",
    "    const notes = (state.notes || []).slice().sort(function (a, b) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0); });",
    "    if (!notes.length) {",
    "      box.appendChild(el('div', 'empty-card', 'No family notes yet.'));",
    "      return;",
    "    }",
    "    notes.forEach(function (n) {",
    "      const card = el('article', 'note-card' + (n.pinned ? ' pinned' : ''));",
    "      const top = el('div', 'note-top');",
    "      top.appendChild(el('h4', null, (n.pinned ? '📌 ' : '') + n.title));",
    "      const right = el('div', 'note-actions');",
    "      const pinBtn = el('button', 'ghost sm', n.pinned ? 'Unpin' : 'Pin');",
    "      pinBtn.type = 'button';",
    "      pinBtn.addEventListener('click', async function () {",
    "        const d = await api('/api/notes/' + n.id, 'PATCH', { pinned: !n.pinned });",
    "        if (d && d.ok) { state = d.ledger; saveCache(); renderNotes(); }",
    "      });",
    "      const delBtn = el('button', 'ghost sm danger-text', 'Delete');",
    "      delBtn.type = 'button';",
    "      delBtn.addEventListener('click', async function () {",
    "        const d = await api('/api/notes/' + n.id, 'DELETE');",
    "        if (d && d.ok) { state = d.ledger; saveCache(); renderNotes(); }",
    "      });",
    "      right.appendChild(pinBtn); right.appendChild(delBtn);",
    "      top.appendChild(right);",
    "      card.appendChild(top);",
    "      card.appendChild(el('p', 'note-body', n.body));",
    "      card.appendChild(el('div', 'muted-sm', 'Updated ' + fmtDate(n.updatedAt)));",
    "      box.appendChild(card);",
    "    });",
    "  }",
    "",
    "  function renderAll() {",
    "    document.getElementById('view_shopping').style.display = activeTab === 'shopping' ? 'block' : 'none';",
    "    document.getElementById('view_history').style.display = activeTab === 'history' ? 'block' : 'none';",
    "    document.getElementById('view_notes').style.display = activeTab === 'notes' ? 'block' : 'none';",
    "    ['shopping', 'history', 'notes'].forEach(function (t) {",
    "      document.getElementById('tab_' + t).className = 'nav-tab' + (activeTab === t ? ' active' : '');",
    "    });",
    "    renderStoreCheckboxes();",
    "    renderFilterChips();",
    "    renderShoppingGroups();",
    "    renderHistory();",
    "    renderNotes();",
    "  }",
    "",
    "  document.getElementById('itemForm').addEventListener('submit', async function (e) {",
    "    e.preventDefault();",
    "    const name = document.getElementById('itemName').value.trim();",
    "    if (!name) return;",
    "    const checked = Array.from(document.querySelectorAll('#storeCheckboxes input:checked')).map(function (c) { return c.value; });",
    "    const qty = document.getElementById('itemQty').value.trim();",
    "    const regularRaw = document.getElementById('itemRegular').value.trim();",
    "    const saleRaw = document.getElementById('itemSale').value.trim();",
    "    const note = document.getElementById('itemNote').value.trim();",
    "    const salePrice = saleRaw === '' ? null : Number(saleRaw);",
    "    const regularPrice = regularRaw === '' ? null : Number(regularRaw);",
    "    const d = await api('/api/items', 'POST', {",
    "      name: name,",
    "      stores: checked.length ? checked : [(state.stores && state.stores[0]) || 'General'],",
    "      qty: qty,",
    "      regularPrice: regularPrice,",
    "      salePrice: salePrice,",
    "      onSale: salePrice !== null && !Number.isNaN(salePrice),",
    "      note: note",
    "    });",
    "    if (d && d.ok) {",
    "      state = d.ledger; saveCache();",
    "      document.getElementById('itemName').value = '';",
    "      document.getElementById('itemQty').value = '';",
    "      document.getElementById('itemRegular').value = '';",
    "      document.getElementById('itemSale').value = '';",
    "      document.getElementById('itemNote').value = '';",
    "      renderAll();",
    "    }",
    "  });",
    "",
    "  document.getElementById('addStoreBtn').addEventListener('click', async function () {",
    "    const inp = document.getElementById('newStoreInput');",
    "    const val = inp.value.trim();",
    "    if (!val) return;",
    "    const d = await api('/api/stores', 'POST', { name: val });",
    "    if (d && d.ok) { state = d.ledger; saveCache(); inp.value = ''; renderAll(); }",
    "  });",
    "",
    "  document.getElementById('noteForm').addEventListener('submit', async function (e) {",
    "    e.preventDefault();",
    "    const title = document.getElementById('noteTitle').value.trim() || 'Family Note';",
    "    const body = document.getElementById('noteBody').value.trim();",
    "    if (!body) return;",
    "    const d = await api('/api/notes', 'POST', { title: title, body: body });",
    "    if (d && d.ok) {",
    "      state = d.ledger; saveCache();",
    "      document.getElementById('noteTitle').value = '';",
    "      document.getElementById('noteBody').value = '';",
    "      renderNotes();",
    "    }",
    "  });",
    "",
    "  ['shopping', 'history', 'notes'].forEach(function (t) {",
    "    document.getElementById('tab_' + t).addEventListener('click', function () { activeTab = t; renderAll(); });",
    "  });",
    "",
    "  refreshState();",
    "})();"
  ].join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Sedhai Ledger — Family Notes &amp; Shopping (${APP_VERSION})</title>
  <link rel="icon" type="image/svg+xml" href="/assets/icon.svg" />
  <style>
    :root {
      --bg: #0b1110;
      --surface: #131c1a;
      --surface-2: #1b2724;
      --border: rgba(255, 255, 255, 0.11);
      --text: #f3f7f5;
      --muted: #95a7a1;
      --mint: #34d399;
      --gold: #fbbf24;
      --rose: #fb7185;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); }
    header {
      position: sticky; top: 0; z-index: 10; backdrop-filter: blur(12px);
      background: rgba(11, 17, 16, 0.9); border-bottom: 1px solid var(--border);
      padding: 14px 20px; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 800; font-size: 18px; }
    .brand img { width: 32px; height: 32px; border-radius: 8px; }
    .nav-tabs { display: flex; gap: 6px; }
    .nav-tab { background: var(--surface-2); color: var(--muted); border: 1px solid var(--border); border-radius: 999px; padding: 7px 14px; font: inherit; font-size: 13px; font-weight: 700; cursor: pointer; }
    .nav-tab.active { background: var(--mint); color: #05261b; border-color: transparent; }

    .wrap { max-width: 960px; margin: 0 auto; padding: 20px 16px 64px; }
    .panel { background: var(--surface); border: 1px solid var(--border); border-radius: 18px; padding: 16px; margin-bottom: 16px; }
    .row-grid { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; gap: 8px; }
    @media (max-width: 720px) { .row-grid { grid-template-columns: 1fr 1fr; } }

    input, textarea, button {
      font: inherit; border-radius: 11px; border: 1px solid var(--border);
      background: #0d1413; color: var(--text); padding: 9px 12px; font-size: 13px;
    }
    button { cursor: pointer; font-weight: 700; background: var(--mint); color: #05261b; border: none; }
    button.ghost { background: var(--surface-2); color: var(--text); border: 1px solid var(--border); }
    button.buy-btn { background: #10b981; color: #042419; }
    button.sm { padding: 5px 10px; font-size: 12px; }
    .danger-text { color: var(--rose); }

    .store-checks { display: flex; gap: 8px; flex-wrap: wrap; margin: 10px 0; }
    .store-check { display: inline-flex; align-items: center; gap: 6px; padding: 6px 11px; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--border); font-size: 12.5px; cursor: pointer; }
    .store-bar { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; }
    .chips { display: flex; gap: 6px; flex-wrap: wrap; }
    .chip { background: var(--surface-2); color: var(--muted); border: 1px solid var(--border); border-radius: 999px; padding: 6px 12px; font-size: 12px; }
    .chip.active { background: rgba(52, 211, 153, 0.18); color: var(--mint); border-color: var(--mint); }

    .group-card { background: var(--surface); border: 1px solid var(--border); border-radius: 18px; padding: 14px 16px; margin-bottom: 14px; }
    .group-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
    .group-head h3 { margin: 0; font-size: 16px; }
    .count-pill { font-size: 12px; color: var(--muted); }
    .item-row, .history-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid rgba(255,255,255,0.07); }
    .item-main { flex: 1; min-width: 0; }
    .item-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .meta-tag { font-size: 11.5px; color: var(--muted); }
    .sale-tag { font-size: 11.5px; font-weight: 800; padding: 2px 8px; border-radius: 999px; background: rgba(251, 191, 36, 0.18); color: var(--gold); border: 1px solid rgba(251, 191, 36, 0.4); }
    .tags-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 5px; }
    .store-pill { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--surface-2); color: var(--muted); }
    .store-pill.primary { color: var(--mint); border: 1px solid rgba(52,211,153,0.35); }
    .history-hint, .note-hint, .muted-sm { font-size: 11.5px; color: var(--muted); }
    .item-actions, .note-actions { display: flex; gap: 6px; flex-shrink: 0; }

    .note-card { background: var(--surface); border: 1px solid var(--border); border-radius: 16px; padding: 14px 16px; margin-bottom: 12px; }
    .note-card.pinned { border-color: rgba(251, 191, 36, 0.45); }
    .note-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .note-top h4 { margin: 0; font-size: 15px; }
    .note-body { margin: 8px 0; line-height: 1.45; white-space: pre-wrap; }
    .empty, .empty-card { color: var(--muted); font-size: 13px; padding: 8px 0; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <img src="/assets/icon.svg" alt="Sedhai Ledger" />
      <span>Sedhai Ledger</span>
    </div>
    <nav class="nav-tabs">
      <button id="tab_shopping" type="button" class="nav-tab active">Shopping</button>
      <button id="tab_history" type="button" class="nav-tab">Bought History</button>
      <button id="tab_notes" type="button" class="nav-tab">Family Notes</button>
    </nav>
  </header>

  <main class="wrap">
    <section id="view_shopping">
      <form id="itemForm" class="panel">
        <div class="row-grid">
          <input id="itemName" placeholder="Item (e.g. Milk, Paper towels)" required />
          <input id="itemQty" placeholder="Qty (e.g. 2)" />
          <input id="itemRegular" type="number" step="0.01" min="0" placeholder="Normal $" />
          <input id="itemSale" type="number" step="0.01" min="0" placeholder="Sale price $" />
        </div>
        <div id="storeCheckboxes" class="store-checks"></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <input id="itemNote" placeholder="Optional note (e.g. size, brand, aisle)" style="flex:1;min-width:200px" />
          <button type="submit">Add to List</button>
        </div>
      </form>

      <div class="store-bar">
        <div id="filterChips" class="chips"></div>
        <div style="display:flex;gap:6px">
          <input id="newStoreInput" placeholder="Add store..." style="width:140px" />
          <button id="addStoreBtn" type="button" class="ghost sm">+ Store</button>
        </div>
      </div>

      <div id="shoppingGroups"></div>
    </section>

    <section id="view_history" style="display:none">
      <div id="historyList"></div>
    </section>

    <section id="view_notes" style="display:none">
      <form id="noteForm" class="panel" style="display:flex;flex-direction:column;gap:8px">
        <input id="noteTitle" placeholder="Note title (e.g. Pantry check, Vet visit)" />
        <textarea id="noteBody" rows="3" placeholder="Write a note for the family..." required></textarea>
        <div style="display:flex;justify-content:flex-end">
          <button type="submit">Save Note</button>
        </div>
      </form>
      <div id="notesList"></div>
    </section>
  </main>

  <script>${clientScript}</script>
</body>
</html>`;
}

const CACHED_HTML = buildClientHtml();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "sedhai-ledger", version: APP_VERSION });
  }
  if (req.method === "GET" && (url.pathname === "/assets/icon.svg" || url.pathname === "/favicon.ico")) {
    return serveIcon(res, ["icon.svg", "logo.png"]);
  }
  if (req.method === "GET" && url.pathname === "/api/state") {
    return sendJson(res, 200, { ok: true, ledger });
  }

  if (req.method === "POST" && url.pathname === "/api/stores") {
    let body;
    try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const name = String(body.name || "").trim().slice(0, 32);
    if (!name) return sendJson(res, 400, { ok: false, error: "Store name required" });
    if (!ledger.stores.some((s) => s.toLowerCase() === name.toLowerCase())) {
      ledger.stores.push(name);
      saveLedger();
    }
    return sendJson(res, 200, { ok: true, ledger });
  }

  if (req.method === "POST" && url.pathname === "/api/items") {
    let body;
    try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const name = String(body.name || "").trim().slice(0, 80);
    if (!name) return sendJson(res, 400, { ok: false, error: "Item name required" });
    const stores = normalizeStores(body.stores);
    stores.forEach((s) => {
      if (!ledger.stores.some((existing) => existing.toLowerCase() === s.toLowerCase())) {
        ledger.stores.push(s);
      }
    });
    const salePrice = body.salePrice === null || body.salePrice === "" || Number.isNaN(Number(body.salePrice)) ? null : Number(body.salePrice);
    const regularPrice = body.regularPrice === null || body.regularPrice === "" || Number.isNaN(Number(body.regularPrice)) ? null : Number(body.regularPrice);
    const prev = ledger.history.find((h) => h.name.toLowerCase() === name.toLowerCase());
    const item = {
      id: crypto.randomUUID().slice(0, 8),
      name,
      stores,
      qty: String(body.qty || "").trim().slice(0, 20),
      regularPrice,
      salePrice,
      onSale: salePrice !== null,
      note: String(body.note || "").trim().slice(0, 140),
      bought: false,
      lastBoughtAt: prev ? prev.boughtAt : null,
      lastBoughtStore: prev ? prev.store : null
    };
    ledger.items.unshift(item);
    saveLedger();
    return sendJson(res, 200, { ok: true, ledger });
  }

  const buyMatch = url.pathname.match(/^\/api\/items\/([a-zA-Z0-9-]+)\/buy$/);
  if (req.method === "POST" && buyMatch) {
    let body;
    try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const item = ledger.items.find((x) => x.id === buyMatch[1]);
    if (!item) return sendJson(res, 404, { ok: false, error: "Not found" });
    const now = new Date().toISOString();
    const storeUsed = String(body.store || (item.stores && item.stores[0]) || "General");
    item.bought = true;
    item.lastBoughtAt = now;
    item.lastBoughtStore = storeUsed;
    ledger.history.unshift({
      id: crypto.randomUUID().slice(0, 8),
      itemId: item.id,
      name: item.name,
      stores: item.stores,
      store: storeUsed,
      regularPrice: item.regularPrice,
      salePrice: item.onSale ? item.salePrice : null,
      boughtAt: now
    });
    ledger.history = ledger.history.slice(0, 200);
    saveLedger();
    return sendJson(res, 200, { ok: true, ledger });
  }

  const itemMatch = url.pathname.match(/^\/api\/items\/([a-zA-Z0-9-]+)$/);
  if (itemMatch) {
    const idx = ledger.items.findIndex((x) => x.id === itemMatch[1]);
    if (idx === -1) return sendJson(res, 404, { ok: false, error: "Not found" });
    if (req.method === "PATCH") {
      let body;
      try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      if (typeof body.onSale === "boolean") ledger.items[idx].onSale = body.onSale;
      if (body.salePrice === null || body.salePrice === "") {
        ledger.items[idx].salePrice = null;
        ledger.items[idx].onSale = false;
      } else if (body.salePrice !== undefined && !Number.isNaN(Number(body.salePrice))) {
        ledger.items[idx].salePrice = Number(body.salePrice);
        ledger.items[idx].onSale = true;
      }
      saveLedger();
      return sendJson(res, 200, { ok: true, ledger });
    }
    if (req.method === "DELETE") {
      ledger.items.splice(idx, 1);
      saveLedger();
      return sendJson(res, 200, { ok: true, ledger });
    }
  }

  if (req.method === "POST" && url.pathname === "/api/notes") {
    let body;
    try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const text = String(body.body || "").trim().slice(0, 2000);
    if (!text) return sendJson(res, 400, { ok: false, error: "Note body required" });
    ledger.notes.unshift({
      id: crypto.randomUUID().slice(0, 8),
      title: String(body.title || "Family Note").trim().slice(0, 80) || "Family Note",
      body: text,
      pinned: false,
      updatedAt: new Date().toISOString()
    });
    saveLedger();
    return sendJson(res, 200, { ok: true, ledger });
  }

  const noteMatch = url.pathname.match(/^\/api\/notes\/([a-zA-Z0-9-]+)$/);
  if (noteMatch) {
    const idx = ledger.notes.findIndex((n) => n.id === noteMatch[1]);
    if (idx === -1) return sendJson(res, 404, { ok: false, error: "Not found" });
    if (req.method === "PATCH") {
      let body;
      try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      if (typeof body.pinned === "boolean") ledger.notes[idx].pinned = body.pinned;
      ledger.notes[idx].updatedAt = new Date().toISOString();
      saveLedger();
      return sendJson(res, 200, { ok: true, ledger });
    }
    if (req.method === "DELETE") {
      ledger.notes.splice(idx, 1);
      saveLedger();
      return sendJson(res, 200, { ok: true, ledger });
    }
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(CACHED_HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Ledger (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});
