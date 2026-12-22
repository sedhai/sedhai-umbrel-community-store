"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v2.0.0";
const PORT = Number(process.env.PORT || 3860);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "assets");
const DB_FILE = path.join(DATA_DIR, "events.json");
const MAX_BODY_BYTES = 256 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

const FALLBACK_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">',
  '  <rect x="16" y="16" width="480" height="480" rx="112" fill="#141320" stroke="#fbbf24" stroke-width="8"/>',
  '  <rect x="108" y="128" width="296" height="224" rx="26" fill="#ffffff" stroke="#111827" stroke-width="10"/>',
  '  <line x1="108" y1="204" x2="404" y2="204" stroke="#e52521" stroke-width="24"/>',
  '  <circle cx="256" cy="284" r="34" fill="#fbbf24" stroke="#111827" stroke-width="8"/>',
  '  <text x="256" y="440" text-anchor="middle" fill="#fde68a" font-size="30" font-weight="900" font-family="sans-serif">EVENTS</text>',
  '</svg>'
].join("\n");

const iconFile = path.join(ASSETS_DIR, "icon.svg");
try {
  if (!fs.existsSync(iconFile)) fs.writeFileSync(iconFile, FALLBACK_SVG, "utf8");
} catch {}

function slugify(input) {
  const base = String(input || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || `event-${crypto.randomBytes(3).toString("hex")}`;
}

function randCode(len = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < len; i++) out += chars[crypto.randomInt(0, chars.length)];
  return out;
}

function defaultDb() {
  return {
    brand: {
      name: "Sedhai Events",
      tagline: "White-label event pages, QR VIP passes & live RSVPs.",
      accent: "#e52521",
      aboutText: "Sedhai Events lets you publish clean, shareable pages for birthdays, celebrations, and gatherings—each with its own VIP codes, printable/digital QR passes, RSVP updates, and optional webhook sync."
    },
    events: [
      {
        slug: "manab-9th-birthday",
        title: "Manab's 9th Birthday",
        honoree: "Manab",
        milestone: "9th Birthday",
        tagline: "Level 9 VIP celebration — bring your pass & party energy!",
        dateText: "Wednesday, January 6, 2027",
        timeText: "2:00 PM – 5:00 PM",
        venueName: "Venue To Be Announced",
        venueAddress: "Details updating soon!",
        contactName: "Bibek Sedhai",
        contactPhone: "0428880821",
        accent: "#e52521",
        listed: true,
        webhookUrl: "",
        hostCode: "HOST9",
        guests: [
          {
            code: "VIP901",
            firstName: "Aarav",
            lastName: "Sharma",
            parent: "Priya Sharma",
            phone: "0400111222",
            email: "",
            status: "Awaiting",
            attendees: "1",
            allergies: "None",
            notes: "",
            rsvp: null
          }
        ]
      }
    ]
  };
}

function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
      const base = defaultDb();
      const events = Array.isArray(parsed.events) && parsed.events.length ? parsed.events : base.events;
      return {
        brand: Object.assign(base.brand, parsed.brand || {}),
        events
      };
    }
  } catch {}
  const initial = defaultDb();
  saveDb(initial);
  return initial;
}

let db = loadDb();

function saveDb() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  } catch (err) {
    console.error("Failed saving events db:", err.message);
  }
}

async function forwardWebhook(ev, payload) {
  const url = String((ev && ev.webhookUrl) || "").trim();
  if (!url || !/^https?:\/\//i.test(url)) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000)
    });
  } catch {}
}

function publicEventSummary(ev) {
  return {
    slug: ev.slug,
    title: ev.title,
    honoree: ev.honoree,
    milestone: ev.milestone,
    tagline: ev.tagline,
    dateText: ev.dateText,
    timeText: ev.timeText,
    venueName: ev.venueName,
    venueAddress: ev.venueAddress,
    accent: ev.accent || "#e52521",
    listed: ev.listed !== false
  };
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(new Error("Too large")); req.destroy(); return; }
      raw += chunk.toString("utf8");
    });
    req.on("end", () => { try { resolve(JSON.parse(raw || "{}")); } catch { resolve({}); } });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

function serveIcon(res, names) {
  for (const n of names) {
    const p = path.join(ASSETS_DIR, n);
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        const mime = n.endsWith(".svg") ? "image/svg+xml; charset=utf-8" : "image/png";
        res.writeHead(200, { "Content-Type": mime, "Cache-Control": "public, max-age=300" });
        fs.createReadStream(p).pipe(res);
        return;
      }
    } catch {}
  }
  res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=300" });
  res.end(FALLBACK_SVG);
}

function buildClientHtml() {
  const scriptLines = [
    "(function () {",
    "  'use strict';",
    "  let brand = {};",
    "  let eventsList = [];",
    "  let activeView = 'home'; // home | about | create | event",
    "  let currentEvent = null;",
    "  let hostAuthed = false;",
    "  let hostCode = '';",
    "  let guestFamily = [];",
    "  let savedRsvp = null;",
    "  let isReturning = false;",
    "",
    "  const QR_V=[null,{dc:19,ec:7,b:1},{dc:34,ec:10,b:1},{dc:55,ec:15,b:1},{dc:80,ec:20,b:1},{dc:108,ec:26,b:1},{dc:136,ec:18,b:2}];",
    "  const GF_E=new Array(512),GF_L=new Array(256);",
    "  (function(){let v=1;for(let i=0;i<255;i++){GF_E[i]=v;GF_L[v]=i;v<<=1;if(v&0x100)v^=0x11d;}for(let i=255;i<512;i++)GF_E[i]=GF_E[i-255];})();",
    "  function gm(a,b){return(a===0||b===0)?0:GF_E[GF_L[a]+GF_L[b]];}",
    "  function rs(d,e){let g=[1];for(let i=0;i<e;i++){const n=new Array(g.length+1).fill(0);for(let j=0;j<g.length;j++){n[j]^=g[j];n[j+1]^=gm(g[j],GF_E[i]);}g=n;}const r=new Array(e).fill(0);for(let i=0;i<d.length;i++){const f=d[i]^r[0];r.shift();r.push(0);if(f)for(let j=0;j<e;j++)r[j]^=gm(g[j+1],f);}return r;}",
    "  function qm(m,r,c){return m===0?(r+c)%2===0:m===1?r%2===0:m===2?c%3===0:m===3?(r+c)%3===0:m===4?(Math.floor(r/2)+Math.floor(c/3))%2===0:((r*c)%2+(r*c)%3)===0;}",
    "  function qf(g,n,m){const d=(1<<3)|m;let r=d<<10;for(let i=14;i>=10;i--)if((r>>i)&1)r^=(0x537<<(i-10));const f=((d<<10)|r)^0x5412;const tl=[[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]];for(let i=0;i<15;i++){const b=((f>>(14-i))&1)===1;g[tl[i][0]][tl[i][1]]=b;if(i<7)g[n-1-i][8]=b;else g[8][n-15+i]=b;}}",
    "  function qsc(g,n){let p=0;for(let r=0;r<n;r++){let rc=1,rr=1;for(let c=1;c<n;c++){if(g[r][c]===g[r][c-1]){rr++;if(rr===5)p+=3;else if(rr>5)p++;}else rr=1;if(g[c][r]===g[c-1][r]){rc++;if(rc===5)p+=3;else if(rc>5)p++;}else rc=1;}}for(let r=0;r<n-1;r++)for(let c=0;c<n-1;c++){const v=g[r][c];if(v===g[r][c+1]&&v===g[r+1][c]&&v===g[r+1][c+1])p+=3;}return p;}",
    "  function qrSvg(text,size){const bytes=Array.from(new TextEncoder().encode(String(text||'')));let ver=1;while(ver<=6&&bytes.length+2>QR_V[ver].dc)ver++;if(ver>6){ver=6;bytes.length=QR_V[6].dc-2;}const cfg=QR_V[ver],n=17+ver*4,bits=[];const pb=function(v,l){for(let i=l-1;i>=0;i--)bits.push((v>>i)&1);};pb(4,4);pb(bytes.length,8);bytes.forEach(function(b){pb(b,8);});while(bits.length%8!==0)bits.push(0);const dc=[];for(let i=0;i<bits.length;i+=8){let x=0;for(let j=0;j<8;j++)x=(x<<1)|bits[i+j];dc.push(x);}let pi=0;while(dc.length<cfg.dc){dc.push(pi%2===0?0xec:0x11);pi++;}const fc=dc.concat(rs(dc,cfg.ec));const base=Array.from({length:n},function(){return new Array(n).fill(false);});const resv=Array.from({length:n},function(){return new Array(n).fill(false);});const sm=function(r,c,dk){if(r>=0&&r<n&&c>=0&&c<n){base[r][c]=dk;resv[r][c]=true;}};const pf=function(r0,c0){for(let dr=-1;dr<=7;dr++)for(let dc=-1;dc<=7;dc++){const in7=dr>=0&&dr<=6&&dc>=0&&dc<=6;sm(r0+dr,c0+dc,in7&&(dr===0||dr===6||dc===0||dc===6||(dr>=2&&dr<=4&&dc>=2&&dc<=4)));}};pf(0,0);pf(0,n-7);pf(n-7,0);for(let i=8;i<n-8;i++){if(!resv[6][i])sm(6,i,i%2===0);if(!resv[i][6])sm(i,6,i%2===0);}sm(n-8,8,true);for(let i=0;i<9;i++){resv[8][i]=true;resv[i][8]=true;}for(let i=0;i<8;i++){resv[8][n-1-i]=true;if(i<7)resv[n-1-i][8]=true;}const sb=[];fc.forEach(function(cw){for(let b=7;b>=0;b--)sb.push((cw>>b)&1);});let bp=0,up=true;for(let col=n-1;col>=1;col-=2){if(col===6)col=5;for(let st=0;st<n;st++){const r=up?(n-1-st):st;for(let dx=0;dx<2;dx++){const c=col-dx;if(!resv[r][c]){base[r][c]=bp<sb.length?(sb[bp]===1):false;bp++;}}}up=!up;}let best=null,bs=Infinity;for(let m=0;m<6;m++){const cand=base.map(function(row,r){return row.map(function(v,c){return resv[r][c]?v:(qm(m,r,c)?!v:v);});});qf(cand,n,m);const sc=qsc(cand,n);if(sc<bs){bs=sc;best=cand;}}const q=3,tot=n+q*2;let d='';for(let r=0;r<n;r++)for(let c=0;c<n;c++)if(best[r][c])d+='M'+(c+q)+' '+(r+q)+'h1v1h-1z';return '<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 '+tot+' '+tot+'\" width=\"'+(size||92)+'\" height=\"'+(size||92)+'\" shape-rendering=\"crispEdges\"><rect width=\"'+tot+'\" height=\"'+tot+'\" fill=\"#fff\"/><path d=\"'+d+'\" fill=\"#111\"/></svg>';}",
    "",
    "  function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\"/g,'&quot;');}",
    "  function toast(msg){const t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');clearTimeout(t._t);t._t=setTimeout(function(){t.classList.remove('show');},2200);}",
    "  function eventUrl(slug){return window.location.origin + '/e/' + encodeURIComponent(slug);}",
    "",
    "  function applyBrand() {",
    "    document.getElementById('brandName').textContent = brand.name || 'Sedhai Events';",
    "    document.getElementById('heroTitle').textContent = brand.name || 'Sedhai Events';",
    "    document.getElementById('heroTagline').textContent = brand.tagline || 'White-label event pages, QR VIP passes & live RSVPs.';",
    "    document.getElementById('aboutBody').textContent = brand.aboutText || '';",
    "    document.documentElement.style.setProperty('--accent', brand.accent || '#e52521');",
    "  }",
    "",
    "  function setView(v) {",
    "    activeView = v;",
    "    ['home', 'about', 'create', 'event'].forEach(function (id) {",
    "      document.getElementById('view_' + id).style.display = id === v ? 'block' : 'none';",
    "    });",
    "  }",
    "",
    "  function renderShowcase(query) {",
    "    const q = String(query || '').trim().toLowerCase();",
    "    const grid = document.getElementById('eventsGrid'); grid.innerHTML = '';",
    "    const matches = eventsList.filter(function (ev) {",
    "      if (!q) return true;",
    "      return [ev.slug, ev.title, ev.honoree, ev.venueName, ev.dateText].join(' ').toLowerCase().indexOf(q) >= 0;",
    "    });",
    "    if (!matches.length) {",
    "      grid.innerHTML = '<div class=\"empty\">No matching events. Tap Create Event to launch one.</div>';",
    "      return;",
    "    }",
    "    matches.forEach(function (ev) {",
    "      const card = document.createElement('article'); card.className = 'ev-card';",
    "      card.innerHTML = '<div class=\"ev-bar\" style=\"background:' + esc(ev.accent || '#e52521') + '\"></div>' +",
    "        '<div class=\"ev-body\">' +",
    "          '<div class=\"ev-slug\">/e/' + esc(ev.slug) + '</div>' +",
    "          '<h3>' + esc(ev.title) + '</h3>' +",
    "          '<p>' + esc(ev.tagline || ev.dateText || '') + '</p>' +",
    "          '<div class=\"ev-meta\">📅 ' + esc(ev.dateText || 'TBA') + ' • 📍 ' + esc(ev.venueName || 'TBA') + '</div>' +",
    "          '<div class=\"ev-actions\">' +",
    "            '<button type=\"button\" class=\"open-ev\">Open Page</button>' +",
    "            '<button type=\"button\" class=\"ghost copy-ev\">Share</button>' +",
    "          '</div>' +",
    "        '</div>';",
    "      card.querySelector('.open-ev').onclick = function () { openEventPage(ev.slug); };",
    "      card.querySelector('.copy-ev').onclick = function () { navigator.clipboard?.writeText(eventUrl(ev.slug)); toast('Event link copied'); };",
    "      grid.appendChild(card);",
    "    });",
    "  }",
    "",
    "  async function openEventPage(slug) {",
    "    const r = await fetch('/api/events/' + encodeURIComponent(slug));",
    "    const d = await r.json();",
    "    if (!d || !d.ok) return toast('Event not found');",
    "    currentEvent = d.event; hostAuthed = false; hostCode = ''; guestFamily = []; savedRsvp = null; isReturning = false;",
    "    if (window.history.pushState) window.history.pushState({}, '', '/e/' + encodeURIComponent(currentEvent.slug));",
    "    document.documentElement.style.setProperty('--accent', currentEvent.accent || brand.accent || '#e52521');",
    "    document.getElementById('evPageTitle').textContent = currentEvent.title;",
    "    document.getElementById('evPageSlug').textContent = '/e/' + currentEvent.slug;",
    "    document.getElementById('evPageMeta').textContent = '📅 ' + (currentEvent.dateText || '') + ' • ⏰ ' + (currentEvent.timeText || '') + ' • 📍 ' + (currentEvent.venueName || '');",
    "    document.getElementById('evQrBox').innerHTML = qrSvg(eventUrl(currentEvent.slug), 112);",
    "    document.getElementById('evGuestPanel').style.display = 'none';",
    "    document.getElementById('evHostPanel').style.display = 'none';",
    "    document.getElementById('evGateCard').style.display = 'block';",
    "    setView('event');",
    "  }",
    "",
    "  async function verifyEventCode(codeRaw) {",
    "    if (!currentEvent) return;",
    "    const code = String(codeRaw || '').trim().toUpperCase();",
    "    if (code === 'LOGOUT') { hostAuthed = false; guestFamily = []; savedRsvp = null; document.getElementById('evGuestPanel').style.display = 'none'; document.getElementById('evHostPanel').style.display = 'none'; toast('Session reset'); return; }",
    "    const r = await fetch('/api/events/' + encodeURIComponent(currentEvent.slug) + '/verify?code=' + encodeURIComponent(code));",
    "    const d = await r.json();",
    "    if (!d.valid) return toast('Code not found for this event');",
    "    if (d.isHost) {",
    "      hostAuthed = true; hostCode = code; currentEvent = d.event;",
    "      document.getElementById('evGuestPanel').style.display = 'none';",
    "      document.getElementById('evHostPanel').style.display = 'block';",
    "      renderHostPanel();",
    "    } else {",
    "      guestFamily = d.family || []; savedRsvp = d.rsvp || null; isReturning = Boolean(d.alreadyRsvp);",
    "      document.getElementById('evHostPanel').style.display = 'none';",
    "      document.getElementById('evGuestPanel').style.display = 'block';",
    "      renderGuestPanel();",
    "    }",
    "  }",
    "",
    "  function renderGuestPanel() {",
    "    const names = guestFamily.map(function (g) { return (g.firstName + ' ' + (g.lastName || '')).trim(); }).join(' & ');",
    "    const codes = guestFamily.map(function (g) { return g.code; });",
    "    const st = savedRsvp ? savedRsvp.status : 'Awaiting';",
    "    document.getElementById('guestPassCard').innerHTML = '<div class=\"pass-top\" style=\"background:' + esc(currentEvent.accent || '#e52521') + '\">VIP PASS • ' + esc(codes.join(' | ')) + '</div>' +",
    "      '<div class=\"pass-inner\"><h3>' + esc(names) + '</h3><div class=\"muted\">' + esc(currentEvent.title) + ' • Status: <strong>' + esc(st) + '</strong></div>' +",
    "      '<div class=\"qr-center\">' + qrSvg(eventUrl(currentEvent.slug) + '?code=' + encodeURIComponent(codes[0] || ''), 108) + '</div></div>';",
    "    document.getElementById('rsvpChild').value = names;",
    "    if (savedRsvp) {",
    "      document.getElementById('rsvpStatus').value = savedRsvp.status || 'Attending';",
    "      document.getElementById('rsvpParent').value = savedRsvp.parentName || '';",
    "      document.getElementById('rsvpPhone').value = savedRsvp.phone || '';",
    "      document.getElementById('rsvpAttendees').value = savedRsvp.attendees || '1';",
    "      document.getElementById('rsvpNotes').value = savedRsvp.notes || '';",
    "    }",
    "  }",
    "",
    "  function renderHostPanel() {",
    "    ['title','honoree','milestone','tagline','dateText','timeText','venueName','venueAddress','contactName','contactPhone','webhookUrl'].forEach(function (k) {",
    "      const inp = document.getElementById('edit_' + k); if (inp) inp.value = currentEvent[k] || '';",
    "    });",
    "    const tbody = document.getElementById('hostGuestRows'); tbody.innerHTML = '';",
    "    (currentEvent.guests || []).forEach(function (g) {",
    "      const tr = document.createElement('tr');",
    "      tr.innerHTML = '<td>' + esc(g.code) + '</td><td>' + esc(g.firstName + ' ' + (g.lastName || '')) + '</td><td>' + esc(g.status || 'Awaiting') + '</td><td>' + esc(g.attendees || '1') + '</td>';",
    "      tbody.appendChild(tr);",
    "    });",
    "  }",
    "",
    "  document.getElementById('navHome').onclick = function () { if (window.history.pushState) window.history.pushState({}, '', '/'); setView('home'); };",
    "  document.getElementById('navAbout').onclick = function () { setView('about'); };",
    "  document.getElementById('navCreate').onclick = function () { setView('create'); };",
    "  document.getElementById('searchInput').oninput = function (e) { renderShowcase(e.target.value); };",
    "  document.getElementById('searchGoBtn').onclick = function () {",
    "    const q = document.getElementById('searchInput').value.trim().toLowerCase();",
    "    const exact = eventsList.find(function (ev) { return ev.slug === q; });",
    "    if (exact) openEventPage(exact.slug); else renderShowcase(q);",
    "  };",
    "  document.getElementById('createForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const payload = {",
    "      title: document.getElementById('c_title').value.trim(),",
    "      honoree: document.getElementById('c_honoree').value.trim(),",
    "      milestone: document.getElementById('c_milestone').value.trim() || 'Birthday',",
    "      tagline: document.getElementById('c_tagline').value.trim(),",
    "      dateText: document.getElementById('c_date').value.trim(),",
    "      timeText: document.getElementById('c_time').value.trim(),",
    "      venueName: document.getElementById('c_venue').value.trim(),",
    "      contactName: document.getElementById('c_contact').value.trim(),",
    "      accent: document.getElementById('c_accent').value || '#e52521',",
    "      hostCode: document.getElementById('c_hostCode').value.trim().toUpperCase() || undefined",
    "    };",
    "    const r = await fetch('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });",
    "    const d = await r.json();",
    "    if (d && d.ok) { eventsList = d.events; renderShowcase(''); toast('Created! Host code: ' + d.hostCode); openEventPage(d.event.slug); }",
    "    else toast(d.error || 'Could not create event');",
    "  };",
    "  document.getElementById('evVerifyBtn').onclick = function () { verifyEventCode(document.getElementById('evCodeInput').value); };",
    "  document.getElementById('evShareBtn').onclick = function () { navigator.clipboard?.writeText(eventUrl(currentEvent.slug)); toast('Event page URL copied'); };",
    "  document.getElementById('rsvpForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const r = await fetch('/api/events/' + encodeURIComponent(currentEvent.slug) + '/rsvp', {",
    "      method: 'POST', headers: { 'Content-Type': 'application/json' },",
    "      body: JSON.stringify({ codes: guestFamily.map(function (g) { return g.code; }), status: document.getElementById('rsvpStatus').value, parentName: document.getElementById('rsvpParent').value.trim(), phone: document.getElementById('rsvpPhone').value.trim(), attendees: document.getElementById('rsvpAttendees').value || '1', notes: document.getElementById('rsvpNotes').value.trim() })",
    "    });",
    "    const d = await r.json();",
    "    if (d && d.ok) { savedRsvp = d.rsvp; isReturning = true; renderGuestPanel(); toast('RSVP saved'); }",
    "  };",
    "  document.getElementById('editEventForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const patch = {};",
    "    ['title','honoree','milestone','tagline','dateText','timeText','venueName','venueAddress','contactName','contactPhone','webhookUrl'].forEach(function (k) {",
    "      patch[k] = document.getElementById('edit_' + k).value.trim();",
    "    });",
    "    const r = await fetch('/api/events/' + encodeURIComponent(currentEvent.slug), { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-host-code': hostCode }, body: JSON.stringify(patch) });",
    "    const d = await r.json();",
    "    if (d && d.ok) { currentEvent = d.event; renderHostPanel(); toast('Event updated'); }",
    "  };",
    "  document.getElementById('addGuestForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const r = await fetch('/api/events/' + encodeURIComponent(currentEvent.slug) + '/guests', {",
    "      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-host-code': hostCode },",
    "      body: JSON.stringify({ firstName: document.getElementById('ng_first').value.trim(), lastName: document.getElementById('ng_last').value.trim(), parent: document.getElementById('ng_parent').value.trim(), code: document.getElementById('ng_code').value.trim().toUpperCase() })",
    "    });",
    "    const d = await r.json();",
    "    if (d && d.ok) { currentEvent = d.event; document.getElementById('ng_first').value = ''; document.getElementById('ng_last').value = ''; document.getElementById('ng_parent').value = ''; document.getElementById('ng_code').value = ''; renderHostPanel(); toast('Guest added'); }",
    "  };",
    "",
    "  (async function boot() {",
    "    const r = await fetch('/api/events'); const d = await r.json();",
    "    if (d && d.ok) { brand = d.brand || {}; eventsList = d.events || []; applyBrand(); renderShowcase(''); }",
    "    const pathMatch = window.location.pathname.match(/^\\/e\\/([a-z0-9-]+)$/i);",
    "    const qSlug = new URLSearchParams(window.location.search).get('event');",
    "    const slug = (pathMatch && pathMatch[1]) || qSlug;",
    "    if (slug) await openEventPage(slug);",
    "  })();",
    "})();"
  ].join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Sedhai Events (${APP_VERSION})</title>
  <link rel="icon" type="image/svg+xml" href="/assets/icon.svg" />
  <style>
    :root { --bg:#0d1018; --surface:#151a26; --surface2:#1e2536; --border:rgba(255,255,255,0.12); --text:#f8fafc; --muted:#94a3b8; --accent:#e52521; --gold:#fbbf24; --mint:#22c55e; }
    * { box-sizing:border-box; }
    body { margin:0; min-height:100vh; font-family:ui-sans-serif,system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); }
    header { position:sticky; top:0; z-index:10; backdrop-filter:blur(12px); background:rgba(13,16,24,0.9); border-bottom:1px solid var(--border); padding:13px 20px; display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; }
    .brand { display:flex; align-items:center; gap:10px; font-weight:800; font-size:18px; }
    .brand img { width:32px; height:32px; border-radius:8px; }
    .nav { display:flex; gap:8px; flex-wrap:wrap; }
    .wrap { max-width:1040px; margin:0 auto; padding:26px 16px 64px; }
    .hero { text-align:center; padding:34px 18px; background:var(--surface); border:1px solid var(--border); border-radius:24px; margin-bottom:20px; }
    .hero h1 { margin:0; font-size:clamp(30px,5vw,48px); letter-spacing:-0.02em; }
    .hero p { color:var(--muted); max-width:560px; margin:10px auto 20px; font-size:15px; line-height:1.5; }
    .search-row { display:flex; gap:8px; max-width:520px; margin:0 auto; }
    input, select, textarea, button { font:inherit; border-radius:12px; border:1px solid var(--border); background:#0c0f17; color:var(--text); padding:10px 13px; font-size:13.5px; }
    button { cursor:pointer; font-weight:800; background:var(--accent); color:#fff; border:none; }
    button.ghost { background:var(--surface2); color:var(--text); border:1px solid var(--border); }
    button.green { background:var(--mint); color:#052e16; }
    .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); gap:16px; }
    .ev-card { background:var(--surface); border:1px solid var(--border); border-radius:20px; overflow:hidden; display:flex; flex-direction:column; }
    .ev-bar { height:8px; }
    .ev-body { padding:16px; display:flex; flex-direction:column; gap:8px; flex:1; }
    .ev-slug { font-size:11.5px; color:var(--gold); font-weight:700; }
    .ev-body h3 { margin:0; font-size:19px; }
    .ev-body p { margin:0; color:var(--muted); font-size:13px; flex:1; }
    .ev-meta { font-size:12px; color:#cbd5e1; }
    .ev-actions { display:flex; gap:8px; margin-top:6px; }
    .panel { background:var(--surface); border:1px solid var(--border); border-radius:20px; padding:20px; margin-bottom:16px; }
    .form-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:10px; }
    .ev-head { display:flex; justify-content:space-between; align-items:center; gap:14px; flex-wrap:wrap; }
    .qr-box { background:#fff; padding:8px; border-radius:12px; }
    .pass-card { max-width:460px; margin:0 auto 16px; background:#fff; color:#111; border-radius:18px; overflow:hidden; border:3px solid #111; text-align:center; }
    .pass-top { color:#fff; padding:10px; font-weight:900; letter-spacing:0.08em; }
    .pass-inner { padding:18px; }
    .pass-inner h3 { margin:0 0 4px; font-size:24px; }
    .qr-center { display:flex; justify-content:center; margin-top:12px; }
    table { width:100%; border-collapse:collapse; background:#fff; color:#111; border-radius:12px; overflow:hidden; font-size:12.5px; margin-top:12px; }
    th, td { padding:9px 10px; border-bottom:1px solid #e2e8f0; text-align:left; }
    .muted, .empty { color:var(--muted); font-size:13px; }
    .toast { position:fixed; right:16px; bottom:16px; background:var(--surface2); border:1px solid var(--gold); border-radius:12px; padding:10px 14px; font-weight:700; opacity:0; transition:opacity 0.2s; pointer-events:none; }
    .toast.show { opacity:1; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <img src="/assets/icon.svg" alt="Events Logo" />
      <span id="brandName">Sedhai Events</span>
    </div>
    <nav class="nav">
      <button id="navHome" type="button" class="ghost">Events</button>
      <button id="navAbout" type="button" class="ghost">About</button>
      <button id="navCreate" type="button">Create Event</button>
    </nav>
  </header>

  <main class="wrap">
    <section id="view_home">
      <div class="hero">
        <h1 id="heroTitle">Sedhai Events</h1>
        <p id="heroTagline">White-label event pages, QR VIP passes &amp; live RSVPs.</p>
        <div class="search-row">
          <input id="searchInput" placeholder="Search events or slug (e.g. manab-9th-birthday)..." style="flex:1" />
          <button id="searchGoBtn" type="button">Find</button>
        </div>
      </div>
      <div id="eventsGrid" class="grid"></div>
    </section>

    <section id="view_about" class="panel" style="display:none">
      <h2 style="margin:0 0 8px">About</h2>
      <p id="aboutBody" style="color:var(--muted);line-height:1.6;margin:0"></p>
    </section>

    <section id="view_create" class="panel" style="display:none">
      <h2 style="margin:0 0 12px">Create Event Page</h2>
      <form id="createForm" style="display:grid;gap:10px">
        <div class="form-grid">
          <input id="c_title" required placeholder="Event Title (e.g. Maya's 7th Birthday)" />
          <input id="c_honoree" required placeholder="Honoree Name" />
          <input id="c_milestone" placeholder="Milestone (e.g. 7th Birthday)" />
          <input id="c_date" placeholder="Date (e.g. Saturday, May 15, 2027)" />
          <input id="c_time" placeholder="Time (e.g. 1:00 PM – 4:00 PM)" />
          <input id="c_venue" placeholder="Venue Name" />
          <input id="c_contact" placeholder="RSVP Contact" />
          <input id="c_hostCode" placeholder="Host Code (optional)" />
        </div>
        <input id="c_tagline" placeholder="Short invite tagline" />
        <div style="display:flex;align-items:center;gap:10px">
          <label class="muted">Accent Color</label>
          <input id="c_accent" type="color" value="#e52521" style="width:64px;padding:3px" />
          <button type="submit" class="green" style="margin-left:auto">Publish Event Page</button>
        </div>
      </form>
    </section>

    <section id="view_event" style="display:none">
      <div class="panel ev-head">
        <div>
          <div id="evPageSlug" class="ev-slug"></div>
          <h2 id="evPageTitle" style="margin:2px 0 4px"></h2>
          <div id="evPageMeta" class="muted"></div>
        </div>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <div id="evQrBox" class="qr-box"></div>
          <button id="evShareBtn" type="button" class="ghost">Copy Page Link</button>
        </div>
      </div>

      <div id="evGateCard" class="panel" style="max-width:480px;margin:0 auto 16px">
        <h3 style="margin:0 0 8px">VIP or Host Code</h3>
        <div style="display:flex;gap:8px">
          <input id="evCodeInput" placeholder="VIP901 or HOST9" style="flex:1;text-transform:uppercase;font-weight:800" />
          <button id="evVerifyBtn" type="button">Unlock</button>
        </div>
      </div>

      <div id="evGuestPanel" style="display:none">
        <div id="guestPassCard" class="pass-card"></div>
        <form id="rsvpForm" class="panel" style="max-width:520px;margin:0 auto;display:grid;gap:10px">
          <div class="form-grid">
            <input id="rsvpChild" readonly />
            <select id="rsvpStatus">
              <option value="Attending">Attending</option>
              <option value="Maybe">Maybe</option>
              <option value="Declined">Declined</option>
            </select>
            <input id="rsvpParent" required placeholder="Parent Name *" />
            <input id="rsvpPhone" required placeholder="Phone *" />
            <input id="rsvpAttendees" type="number" min="1" max="12" value="1" />
          </div>
          <input id="rsvpNotes" placeholder="Notes / Allergies" />
          <button type="submit" class="green">Save RSVP</button>
        </form>
      </div>

      <div id="evHostPanel" class="panel" style="display:none">
        <h3 style="margin:0 0 10px">Host Controls</h3>
        <form id="editEventForm" style="display:grid;gap:10px">
          <div class="form-grid">
            <input id="edit_title" placeholder="Title" />
            <input id="edit_honoree" placeholder="Honoree" />
            <input id="edit_milestone" placeholder="Milestone" />
            <input id="edit_dateText" placeholder="Date" />
            <input id="edit_timeText" placeholder="Time" />
            <input id="edit_venueName" placeholder="Venue" />
            <input id="edit_venueAddress" placeholder="Address" />
            <input id="edit_contactName" placeholder="Contact Name" />
            <input id="edit_contactPhone" placeholder="Contact Phone" />
            <input id="edit_webhookUrl" placeholder="Webhook URL" />
          </div>
          <input id="edit_tagline" placeholder="Tagline" />
          <button type="submit" class="green">Update Event</button>
        </form>

        <form id="addGuestForm" class="form-grid" style="margin-top:14px">
          <input id="ng_first" required placeholder="Guest First Name *" />
          <input id="ng_last" placeholder="Last Name" />
          <input id="ng_parent" placeholder="Parent Name" />
          <input id="ng_code" placeholder="Code (auto if blank)" />
          <button type="submit">+ Add Guest</button>
        </form>

        <table>
          <thead><tr><th>Code</th><th>Guest</th><th>Status</th><th>Total</th></tr></thead>
          <tbody id="hostGuestRows"></tbody>
        </table>
      </div>
    </section>
  </main>

  <div id="toast" class="toast"></div>
  <script>${scriptLines}</script>
</body>
</html>`;
}

const CACHED_HTML = buildClientHtml();

function findEvent(slug) {
  const key = String(slug || "").trim().toLowerCase();
  return db.events.find((e) => e.slug.toLowerCase() === key) || null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "sedhai-events", version: APP_VERSION });
  }
  if (req.method === "GET" && (url.pathname === "/assets/icon.svg" || url.pathname === "/favicon.ico")) {
    return serveIcon(res, ["icon.svg", "logo.png"]);
  }

  if (req.method === "GET" && url.pathname === "/api/events") {
    return sendJson(res, 200, {
      ok: true,
      brand: db.brand,
      events: db.events.filter((e) => e.listed !== false).map(publicEventSummary)
    });
  }

  if (req.method === "POST" && url.pathname === "/api/events") {
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const title = String(body.title || "").trim().slice(0, 90);
    if (!title) return sendJson(res, 400, { ok: false, error: "Title required" });
    let slug = slugify(body.slug || title);
    if (findEvent(slug)) slug = `${slug}-${crypto.randomBytes(2).toString("hex")}`;
    const hostCode = String(body.hostCode || randCode(6)).trim().toUpperCase().slice(0, 12);
    const ev = {
      slug,
      title,
      honoree: String(body.honoree || title).trim().slice(0, 60),
      milestone: String(body.milestone || "Event").trim().slice(0, 40),
      tagline: String(body.tagline || "").trim().slice(0, 160),
      dateText: String(body.dateText || "TBA").trim().slice(0, 80),
      timeText: String(body.timeText || "TBA").trim().slice(0, 60),
      venueName: String(body.venueName || "TBA").trim().slice(0, 80),
      venueAddress: String(body.venueAddress || "").trim().slice(0, 140),
      contactName: String(body.contactName || "").trim().slice(0, 60),
      contactPhone: String(body.contactPhone || "").trim().slice(0, 30),
      accent: /^#[0-9a-fA-F]{6}$/.test(String(body.accent || "")) ? body.accent : "#e52521",
      listed: true,
      webhookUrl: String(body.webhookUrl || "").trim().slice(0, 300),
      hostCode,
      guests: []
    };
    db.events.unshift(ev);
    saveDb();
    return sendJson(res, 200, { ok: true, slug, hostCode, event: publicEventSummary(ev), events: db.events.map(publicEventSummary) });
  }

  const evMatch = url.pathname.match(/^\/api\/events\/([a-z0-9-]+)(?:\/(verify|rsvp|guests))?$/i);
  if (evMatch) {
    const ev = findEvent(evMatch[1]);
    if (!ev) return sendJson(res, 404, { ok: false, error: "Event not found" });
    const sub = (evMatch[2] || "").toLowerCase();

    if (req.method === "GET" && !sub) {
      return sendJson(res, 200, { ok: true, event: publicEventSummary(ev) });
    }

    if (req.method === "GET" && sub === "verify") {
      const code = String(url.searchParams.get("code") || "").trim().toUpperCase();
      if (code === ev.hostCode.toUpperCase()) {
        return sendJson(res, 200, { valid: true, isHost: true, event: ev });
      }
      const g = ev.guests.find((x) => x.code.toUpperCase() === code);
      if (!g) return sendJson(res, 200, { valid: false });
      const family = g.parent ? ev.guests.filter((x) => x.parent && x.parent.toLowerCase() === g.parent.toLowerCase()) : [g];
      return sendJson(res, 200, { valid: true, isHost: false, event: publicEventSummary(ev), family, alreadyRsvp: Boolean(g.rsvp), rsvp: g.rsvp || null });
    }

    if (req.method === "POST" && sub === "rsvp") {
      let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      const codes = Array.isArray(body.codes) ? body.codes.map((c) => String(c).toUpperCase()) : [];
      const rsvp = {
        status: String(body.status || "Attending"),
        parentName: String(body.parentName || "").trim(),
        phone: String(body.phone || "").trim(),
        attendees: String(body.attendees || "1"),
        notes: String(body.notes || "").trim(),
        updatedAt: new Date().toISOString()
      };
      ev.guests.forEach((g) => {
        if (codes.includes(g.code.toUpperCase())) {
          g.status = rsvp.status; g.parent = rsvp.parentName || g.parent; g.phone = rsvp.phone || g.phone;
          g.attendees = rsvp.attendees; g.notes = rsvp.notes; g.rsvp = rsvp;
        }
      });
      saveDb();
      forwardWebhook(ev, { action: "rsvp", slug: ev.slug, codes, rsvp });
      return sendJson(res, 200, { ok: true, rsvp });
    }

    const isHost = String(req.headers["x-host-code"] || "").trim().toUpperCase() === ev.hostCode.toUpperCase();

    if (req.method === "PATCH" && !sub) {
      if (!isHost) return sendJson(res, 403, { ok: false, error: "Unauthorized" });
      let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      ["title", "honoree", "milestone", "tagline", "dateText", "timeText", "venueName", "venueAddress", "contactName", "contactPhone", "webhookUrl"].forEach((k) => {
        if (body[k] !== undefined) ev[k] = String(body[k]).trim().slice(0, 300);
      });
      saveDb();
      return sendJson(res, 200, { ok: true, event: ev });
    }

    if (req.method === "POST" && sub === "guests") {
      if (!isHost) return sendJson(res, 403, { ok: false, error: "Unauthorized" });
      let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      const firstName = String(body.firstName || "").trim();
      if (!firstName) return sendJson(res, 400, { ok: false, error: "First name required" });
      const code = String(body.code || randCode(6)).trim().toUpperCase().slice(0, 12);
      ev.guests.push({
        code,
        firstName,
        lastName: String(body.lastName || "").trim(),
        parent: String(body.parent || "").trim(),
        phone: "",
        email: "",
        status: "Awaiting",
        attendees: "1",
        allergies: "None",
        notes: "",
        rsvp: null
      });
      saveDb();
      return sendJson(res, 200, { ok: true, event: ev });
    }
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(CACHED_HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Events (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});