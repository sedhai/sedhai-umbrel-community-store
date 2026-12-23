"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v3.0.0";
const PORT = Number(process.env.PORT || 3860);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "assets");
const DB_FILE = path.join(DATA_DIR, "events.json");
const MAX_BODY_BYTES = 256 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

const FALLBACK_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">',
  '  <rect x="16" y="16" width="480" height="480" rx="112" fill="#111522" stroke="#fbbf24" stroke-width="8"/>',
  '  <rect x="108" y="128" width="296" height="224" rx="26" fill="#ffffff" stroke="#111827" stroke-width="10"/>',
  '  <line x1="108" y1="204" x2="404" y2="204" stroke="#2563eb" stroke-width="24"/>',
  '  <circle cx="256" cy="284" r="34" fill="#fbbf24" stroke="#111827" stroke-width="8"/>',
  '  <text x="256" y="440" text-anchor="middle" fill="#fde68a" font-size="30" font-weight="900" font-family="sans-serif">EVENTS</text>',
  '</svg>'
].join("\n");

const iconFile = path.join(ASSETS_DIR, "icon.svg");
try {
  if (!fs.existsSync(iconFile)) fs.writeFileSync(iconFile, FALLBACK_SVG, "utf8");
} catch {}

function hashPin(pin, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(String(pin), salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPin(pin, storedHash) {
  if (!storedHash || !storedHash.includes(":")) return false;
  const [salt, expectedHex] = storedHash.split(":");
  const actual = crypto.scryptSync(String(pin), salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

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
  const guestPinHash = hashPin("1234");
  const hostPinHash = hashPin("9999");
  return {
    brand: {
      name: "Event Pass Hub",
      tagline: "White-label multi-event invites, PIN access & live RSVP management.",
      accent: "#2563eb",
      about:
        "Each event runs as an isolated system with its own host PIN, guest list, QR passes, and RSVP records. Guests sign in once with their PIN to view every event they are invited to."
    },
    // Guest accounts keyed by normalized handle/email so one guest can belong to many events
    guestAccounts: [
      {
        id: "guest-demo",
        handle: "alex@example.com",
        name: "Alex Rivera",
        phone: "",
        pinHash: guestPinHash
      }
    ],
    sessions: {},
    events: [
      {
        id: "ev-1",
        slug: "summer-garden-gala",
        title: "Summer Garden Gala",
        hostLabel: "Hosting Committee",
        tagline: "Evening courtyard reception & live acoustic set.",
        dateText: "Saturday, June 19, 2027",
        timeText: "6:00 PM – 10:00 PM",
        venueName: "Botanical Courtyard",
        venueAddress: "14 Parkview Terrace",
        contactName: "Event Desk",
        contactPhone: "",
        accent: "#2563eb",
        listed: true,
        webhookUrl: "",
        hostPinHash: hostPinHash,
        guests: [
          {
            id: "g-101",
            code: "PASS101",
            firstName: "Alex",
            lastName: "Rivera",
            guestHandle: "alex@example.com",
            phone: "",
            email: "alex@example.com",
            status: "Awaiting",
            attendees: "2",
            allergies: "None",
            notes: "",
            rsvp: null
          }
        ]
      },
      {
        id: "ev-2",
        slug: "founders-summit-meetup",
        title: "Founders Summit Meetup",
        hostLabel: "Community Chapter",
        tagline: "Lightning talks, demos, and networking.",
        dateText: "Thursday, August 12, 2027",
        timeText: "5:30 PM – 8:30 PM",
        venueName: "Harbor Hall",
        venueAddress: "88 Wharf Road",
        contactName: "Operations",
        contactPhone: "",
        accent: "#0d9488",
        listed: true,
        webhookUrl: "",
        hostPinHash: hostPinHash,
        guests: [
          {
            id: "g-201",
            code: "PASS201",
            firstName: "Alex",
            lastName: "Rivera",
            guestHandle: "alex@example.com",
            phone: "",
            email: "alex@example.com",
            status: "Attending",
            attendees: "1",
            allergies: "None",
            notes: "Arriving 15m early",
            rsvp: {
              status: "Attending",
              guestName: "Alex Rivera",
              phone: "",
              email: "alex@example.com",
              attendees: "1",
              allergies: "None",
              notes: "Arriving 15m early",
              updatedAt: new Date().toISOString()
            }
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
      return {
        brand: Object.assign(base.brand, parsed.brand || {}),
        guestAccounts: Array.isArray(parsed.guestAccounts) ? parsed.guestAccounts : base.guestAccounts,
        sessions: parsed.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
        events: Array.isArray(parsed.events) ? parsed.events : base.events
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

function findEvent(slug) {
  const key = String(slug || "").trim().toLowerCase();
  return db.events.find((e) => e.slug.toLowerCase() === key || e.id.toLowerCase() === key) || null;
}

function publicEventSummary(ev) {
  return {
    id: ev.id,
    slug: ev.slug,
    title: ev.title,
    hostLabel: ev.hostLabel,
    tagline: ev.tagline,
    dateText: ev.dateText,
    timeText: ev.timeText,
    venueName: ev.venueName,
    venueAddress: ev.venueAddress,
    contactName: ev.contactName,
    contactPhone: ev.contactPhone,
    accent: ev.accent || "#2563eb",
    listed: ev.listed !== false,
    guestCount: (ev.guests || []).length,
    attendingCount: (ev.guests || []).filter((g) => g.status === "Attending").length
  };
}

function getGuestInvitations(handle) {
  const h = String(handle || "").trim().toLowerCase();
  if (!h) return [];
  const results = [];
  db.events.forEach((ev) => {
    const matches = (ev.guests || []).filter(
      (g) => (g.guestHandle && g.guestHandle.toLowerCase() === h) || (g.email && g.email.toLowerCase() === h)
    );
    if (matches.length) {
      results.push({
        event: publicEventSummary(ev),
        invites: matches.map((g) => ({
          id: g.id,
          code: g.code,
          firstName: g.firstName,
          lastName: g.lastName,
          status: g.status,
          attendees: g.attendees,
          allergies: g.allergies,
          notes: g.notes,
          rsvp: g.rsvp || null
        }))
      });
    }
  });
  return results;
}

function getSession(req, url) {
  const token = String(req.headers["x-session-token"] || url.searchParams.get("token") || "").trim();
  if (!token) return null;
  const sess = db.sessions[token];
  if (!sess) return null;
  sess.lastSeenAt = new Date().toISOString();
  return { token, ...sess };
}

function isEventHostAuthorized(req, ev) {
  if (!ev) return false;
  const hostPin = String(req.headers["x-event-pin"] || "").trim();
  if (hostPin && verifyPin(hostPin, ev.hostPinHash)) return true;
  const token = String(req.headers["x-session-token"] || "").trim();
  const sess = token ? db.sessions[token] : null;
  if (sess && sess.role === "host" && Array.isArray(sess.eventIds) && sess.eventIds.includes(ev.id)) {
    return true;
  }
  return false;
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

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(new Error("Body too large")); req.destroy(); return; }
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
    "  const SESS_KEY = 'sedhai_events_v3_session';",
    "  let token = '';",
    "  let sessionInfo = null;",
    "  let brand = {};",
    "  let eventsList = [];",
    "  let guestInvites = [];",
    "  let currentEvent = null;",
    "  let currentEventPin = '';",
    "  let selectedGuestIds = new Set();",
    "  let activeView = 'home'; // home | my-invites | create | about | event",
    "  let hostSubTab = 'guests'; // guests | settings | passes",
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
    "  function toast(msg){const t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');clearTimeout(t._t);t._t=setTimeout(function(){t.classList.remove('show');},2400);}",
    "  function eventUrl(slug){return window.location.origin + '/e/' + encodeURIComponent(slug);}",
    "",
    "  async function api(url, method, body, extraHeaders) {",
    "    const h = Object.assign({ 'Content-Type': 'application/json' }, extraHeaders || {});",
    "    if (token) h['x-session-token'] = token;",
    "    if (currentEventPin) h['x-event-pin'] = currentEventPin;",
    "    const r = await fetch(url, { method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined });",
    "    return r.json();",
    "  }",
    "",
    "  function setView(v) {",
    "    activeView = v;",
    "    ['home', 'my-invites', 'create', 'about', 'event'].forEach(function (id) {",
    "      document.getElementById('view_' + id).style.display = id === v ? 'block' : 'none';",
    "    });",
    "  }",
    "",
    "  function applyBrand() {",
    "    document.title = (brand.name || 'Event Pass Hub') + ' (' + document.body.dataset.version + ')';",
    "    document.getElementById('brandTitle').textContent = brand.name || 'Event Pass Hub';",
    "    document.getElementById('heroTitle').textContent = brand.name || 'Event Pass Hub';",
    "    document.getElementById('heroTagline').textContent = brand.tagline || '';",
    "    document.getElementById('aboutText').textContent = brand.about || '';",
    "    document.documentElement.style.setProperty('--accent', brand.accent || '#2563eb');",
    "    const badge = document.getElementById('sessionBadge');",
    "    if (sessionInfo) {",
    "      badge.textContent = (sessionInfo.role === 'host' ? 'Host' : 'Guest') + ': ' + sessionInfo.label;",
    "      badge.style.display = 'inline-flex';",
    "      document.getElementById('logoutBtn').style.display = 'inline-flex';",
    "      document.getElementById('openPinBtn').style.display = 'none';",
    "    } else {",
    "      badge.style.display = 'none';",
    "      document.getElementById('logoutBtn').style.display = 'none';",
    "      document.getElementById('openPinBtn').style.display = 'inline-flex';",
    "    }",
    "  }",
    "",
    "  function renderHome(query) {",
    "    const q = String(query || '').trim().toLowerCase();",
    "    const grid = document.getElementById('eventsGrid'); grid.innerHTML = '';",
    "    const list = eventsList.filter(function (ev) {",
    "      if (!q) return true;",
    "      return [ev.slug, ev.title, ev.hostLabel, ev.venueName, ev.dateText].join(' ').toLowerCase().indexOf(q) >= 0;",
    "    });",
    "    if (!list.length) { grid.innerHTML = '<div class=\"empty\">No matching events. Create one to get started.</div>'; return; }",
    "    list.forEach(function (ev) {",
    "      const card = document.createElement('article'); card.className = 'ev-card';",
    "      card.innerHTML = '<div class=\"ev-bar\" style=\"background:' + esc(ev.accent || '#2563eb') + '\"></div>' +",
    "        '<div class=\"ev-body\">' +",
    "          '<div class=\"ev-slug\">/e/' + esc(ev.slug) + '</div>' +",
    "          '<h3>' + esc(ev.title) + '</h3>' +",
    "          '<p>' + esc(ev.tagline || '') + '</p>' +",
    "          '<div class=\"ev-meta\">📅 ' + esc(ev.dateText || 'TBA') + ' • ' + esc(ev.attendingCount || 0) + '/' + esc(ev.guestCount || 0) + ' attending</div>' +",
    "          '<div class=\"ev-actions\">' +",
    "            '<button type=\"button\" class=\"open-ev\">Open</button>' +",
    "            '<button type=\"button\" class=\"ghost copy-ev\">Share</button>' +",
    "          '</div>' +",
    "        '</div>';",
    "      card.querySelector('.open-ev').onclick = function () { openEvent(ev.slug); };",
    "      card.querySelector('.copy-ev').onclick = function () { navigator.clipboard?.writeText(eventUrl(ev.slug)); toast('Link copied'); };",
    "      grid.appendChild(card);",
    "    });",
    "  }",
    "",
    "  function renderMyInvites() {",
    "    const box = document.getElementById('myInvitesList'); box.innerHTML = '';",
    "    if (!sessionInfo || sessionInfo.role !== 'guest') {",
    "      box.innerHTML = '<div class=\"empty\">Sign in with your Guest PIN to view all events you are invited to.</div>';",
    "      return;",
    "    }",
    "    if (!guestInvites.length) {",
    "      box.innerHTML = '<div class=\"empty\">No event invitations linked to ' + esc(sessionInfo.label) + ' yet.</div>';",
    "      return;",
    "    }",
    "    guestInvites.forEach(function (entry) {",
    "      const ev = entry.event;",
    "      const card = document.createElement('div'); card.className = 'invite-row';",
    "      const codes = entry.invites.map(function (i) { return i.code + ' (' + i.status + ')'; }).join(', ');",
    "      card.innerHTML = '<div><strong>' + esc(ev.title) + '</strong><div class=\"muted\">' + esc(ev.dateText) + ' • ' + esc(ev.venueName) + '</div><div class=\"badge\">' + esc(codes) + '</div></div>';",
    "      const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = 'Manage RSVP';",
    "      btn.onclick = function () { openEvent(ev.slug); };",
    "      card.appendChild(btn);",
    "      box.appendChild(card);",
    "    });",
    "  }",
    "",
    "  async function openEvent(slug) {",
    "    const d = await api('/api/events/' + encodeURIComponent(slug));",
    "    if (!d || !d.ok) return toast('Event not found');",
    "    currentEvent = d.event; selectedGuestIds.clear();",
    "    if (window.history.pushState) window.history.pushState({}, '', '/e/' + encodeURIComponent(currentEvent.slug));",
    "    document.documentElement.style.setProperty('--accent', currentEvent.accent || '#2563eb');",
    "    document.getElementById('evSlug').textContent = '/e/' + currentEvent.slug;",
    "    document.getElementById('evTitle').textContent = currentEvent.title;",
    "    document.getElementById('evMeta').textContent = '📅 ' + (currentEvent.dateText || '') + ' • ⏰ ' + (currentEvent.timeText || '') + ' • 📍 ' + (currentEvent.venueName || '');",
    "    document.getElementById('evQr').innerHTML = qrSvg(eventUrl(currentEvent.slug), 104);",
    "    setView('event');",
    "    await refreshCurrentEventState();",
    "  }",
    "",
    "  async function refreshCurrentEventState() {",
    "    if (!currentEvent) return;",
    "    const d = await api('/api/events/' + encodeURIComponent(currentEvent.slug) + '/state');",
    "    if (!d || !d.ok) return;",
    "    currentEvent = d.event;",
    "    const isHost = Boolean(d.isHost);",
    "    document.getElementById('evHostSection').style.display = isHost ? 'block' : 'none';",
    "    const myInv = d.myInvites || [];",
    "    const guestSec = document.getElementById('evGuestSection');",
    "    if (myInv.length) {",
    "      guestSec.style.display = 'block';",
    "      const first = myInv[0];",
    "      document.getElementById('evGuestPass').innerHTML = '<div class=\"pass-top\" style=\"background:' + esc(currentEvent.accent || '#2563eb') + '\">VIP PASS • ' + esc(myInv.map(function (x) { return x.code; }).join(' | ')) + '</div>' +",
    "        '<div class=\"pass-inner\"><h3>' + esc((first.firstName + ' ' + (first.lastName || '')).trim()) + '</h3><div class=\"muted\">Status: <strong>' + esc(first.status) + '</strong></div>' +",
    "        '<div class=\"qr-center\">' + qrSvg(eventUrl(currentEvent.slug) + '?code=' + encodeURIComponent(first.code), 104) + '</div></div>';",
    "      document.getElementById('rsvpStatus').value = first.status || 'Attending';",
    "      document.getElementById('rsvpAttendees').value = first.attendees || '1';",
    "      document.getElementById('rsvpAllergies').value = first.allergies || '';",
    "      document.getElementById('rsvpNotes').value = first.notes || '';",
    "    } else {",
    "      guestSec.style.display = 'none';",
    "    }",
    "    if (isHost) renderHostManage();",
    "  }",
    "",
    "  function renderHostManage() {",
    "    ['guests', 'settings', 'passes'].forEach(function (t) {",
    "      document.getElementById('hpanel_' + t).style.display = hostSubTab === t ? 'block' : 'none';",
    "      document.getElementById('htab_' + t).className = 'ghost sm' + (hostSubTab === t ? ' active-tab' : '');",
    "    });",
    "    ['title','hostLabel','tagline','dateText','timeText','venueName','venueAddress','contactName','contactPhone','webhookUrl','accent'].forEach(function (k) {",
    "      const inp = document.getElementById('he_' + k); if (inp) inp.value = currentEvent[k] || '';",
    "    });",
    "    const tbody = document.getElementById('hostGuestsBody'); tbody.innerHTML = '';",
    "    (currentEvent.guests || []).forEach(function (g) {",
    "      const tr = document.createElement('tr');",
    "      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = selectedGuestIds.has(g.id);",
    "      cb.onchange = function () { if (cb.checked) selectedGuestIds.add(g.id); else selectedGuestIds.delete(g.id); updateBulkCount(); };",
    "      const tdChk = document.createElement('td'); tdChk.appendChild(cb); tr.appendChild(tdChk);",
    "      tr.insertAdjacentHTML('beforeend', '<td><strong>' + esc(g.code) + '</strong></td><td>' + esc(g.firstName + ' ' + (g.lastName || '')) + '</td><td>' + esc(g.guestHandle || g.email || '-') + '</td><td>' + esc(g.status) + '</td><td>' + esc(g.attendees || '1') + '</td>');",
    "      const tdAct = document.createElement('td'); tdAct.className = 'row-btns';",
    "      const editB = document.createElement('button'); editB.type = 'button'; editB.className = 'ghost sm'; editB.textContent = 'Edit';",
    "      editB.onclick = function () { fillGuestModal(g); };",
    "      const delB = document.createElement('button'); delB.type = 'button'; delB.className = 'danger sm'; delB.textContent = 'Del';",
    "      delB.onclick = async function () { if (!confirm('Remove ' + g.code + '?')) return; const d = await api('/api/events/' + encodeURIComponent(currentEvent.slug) + '/guests/' + encodeURIComponent(g.id), 'DELETE'); if (d.ok) { currentEvent = d.event; renderHostManage(); } };",
    "      tdAct.appendChild(editB); tdAct.appendChild(delB); tr.appendChild(tdAct);",
    "      tbody.appendChild(tr);",
    "    });",
    "    updateBulkCount();",
    "    document.getElementById('hpanel_passes').innerHTML = '<div class=\"passes-grid\">' + (currentEvent.guests || []).map(function (g) {",
    "      return '<div class=\"pass-card\"><div class=\"pass-top\" style=\"background:' + esc(currentEvent.accent || '#2563eb') + '\">' + esc(g.code) + ' • ' + esc(g.status) + '</div><div class=\"pass-inner\"><h3>' + esc(g.firstName + ' ' + (g.lastName || '')) + '</h3><div class=\"qr-center\">' + qrSvg(eventUrl(currentEvent.slug) + '?code=' + encodeURIComponent(g.code), 96) + '</div></div></div>';",
    "    }).join('') + '</div>';",
    "  }",
    "",
    "  function updateBulkCount() { document.getElementById('bulkSelCount').textContent = selectedGuestIds.size + ' selected'; }",
    "",
    "  function fillGuestModal(g) {",
    "    document.getElementById('gm_id').value = g ? g.id : '';",
    "    document.getElementById('gm_code').value = g ? g.code : '';",
    "    document.getElementById('gm_first').value = g ? (g.firstName || '') : '';",
    "    document.getElementById('gm_last').value = g ? (g.lastName || '') : '';",
    "    document.getElementById('gm_handle').value = g ? (g.guestHandle || g.email || '') : '';",
    "    document.getElementById('gm_status').value = g ? (g.status || 'Awaiting') : 'Awaiting';",
    "    document.getElementById('gm_attendees').value = g ? (g.attendees || '1') : '1';",
    "    document.getElementById('guestModal').classList.add('open');",
    "  }",
    "",
    "  async function bootstrap() {",
    "    const r = await fetch('/api/bootstrap', { headers: token ? { 'x-session-token': token } : {} });",
    "    const d = await r.json();",
    "    if (d && d.ok) {",
    "      brand = d.brand || {}; eventsList = d.events || [];",
    "      sessionInfo = d.session || null; guestInvites = d.guestInvites || [];",
    "      applyBrand(); renderHome(document.getElementById('searchInput').value); renderMyInvites();",
    "    }",
    "  }",
    "",
    "  document.getElementById('navHome').onclick = function () { if (window.history.pushState) window.history.pushState({}, '', '/'); setView('home'); };",
    "  document.getElementById('navMyInvites').onclick = function () { if (!sessionInfo) { document.getElementById('pinModal').classList.add('open'); return; } setView('my-invites'); renderMyInvites(); };",
    "  document.getElementById('navCreate').onclick = function () { setView('create'); };",
    "  document.getElementById('navAbout').onclick = function () { setView('about'); };",
    "  document.getElementById('openPinBtn').onclick = function () { document.getElementById('pinModal').classList.add('open'); };",
    "  document.getElementById('closePinModal').onclick = function () { document.getElementById('pinModal').classList.remove('open'); };",
    "  document.getElementById('logoutBtn').onclick = async function () { await api('/api/auth/logout', 'POST'); localStorage.removeItem(SESS_KEY); token = ''; sessionInfo = null; guestInvites = []; currentEventPin = ''; applyBrand(); setView('home'); if (currentEvent) refreshCurrentEventState(); toast('Signed out'); };",
    "  document.getElementById('searchInput').oninput = function (e) { renderHome(e.target.value); };",
    "",
    "  document.getElementById('guestLoginForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const d = await api('/api/auth/guest', 'POST', { handle: document.getElementById('gl_handle').value.trim(), pin: document.getElementById('gl_pin').value.trim(), name: document.getElementById('gl_name').value.trim(), register: document.getElementById('gl_register').checked });",
    "    if (d && d.ok) { token = d.token; localStorage.setItem(SESS_KEY, token); document.getElementById('pinModal').classList.remove('open'); await bootstrap(); setView('my-invites'); if (currentEvent) refreshCurrentEventState(); toast('Signed in'); } else toast(d.error || 'PIN login failed');",
    "  };",
    "",
    "  document.getElementById('hostUnlockForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    if (!currentEvent) return;",
    "    const pin = document.getElementById('eh_pin').value.trim();",
    "    const d = await api('/api/events/' + encodeURIComponent(currentEvent.slug) + '/host-auth', 'POST', { pin: pin });",
    "    if (d && d.ok) { currentEventPin = pin; token = d.token || token; if (token) localStorage.setItem(SESS_KEY, token); document.getElementById('pinModal').classList.remove('open'); await bootstrap(); await refreshCurrentEventState(); toast('Host unlocked'); } else toast(d.error || 'Wrong host PIN');",
    "  };",
    "",
    "  document.getElementById('createEventForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const payload = {",
    "      title: document.getElementById('ce_title').value.trim(),",
    "      hostLabel: document.getElementById('ce_host').value.trim(),",
    "      tagline: document.getElementById('ce_tagline').value.trim(),",
    "      dateText: document.getElementById('ce_date').value.trim(),",
    "      timeText: document.getElementById('ce_time').value.trim(),",
    "      venueName: document.getElementById('ce_venue').value.trim(),",
    "      accent: document.getElementById('ce_accent').value,",
    "      hostPin: document.getElementById('ce_pin').value.trim()",
    "    };",
    "    const d = await api('/api/events', 'POST', payload);",
    "    if (d && d.ok) { currentEventPin = payload.hostPin; await bootstrap(); toast('Event created'); openEvent(d.event.slug); } else toast(d.error || 'Failed');",
    "  };",
    "",
    "  document.getElementById('evRsvpForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const d = await api('/api/events/' + encodeURIComponent(currentEvent.slug) + '/rsvp', 'POST', { status: document.getElementById('rsvpStatus').value, attendees: document.getElementById('rsvpAttendees').value, allergies: document.getElementById('rsvpAllergies').value, notes: document.getElementById('rsvpNotes').value });",
    "    if (d && d.ok) { await bootstrap(); await refreshCurrentEventState(); toast('RSVP updated'); } else toast(d.error || 'Sign in with Guest PIN first');",
    "  };",
    "",
    "  ['guests', 'settings', 'passes'].forEach(function (t) { document.getElementById('htab_' + t).onclick = function () { hostSubTab = t; renderHostManage(); }; });",
    "  document.getElementById('hostEditForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const patch = {};",
    "    ['title','hostLabel','tagline','dateText','timeText','venueName','venueAddress','contactName','contactPhone','webhookUrl','accent'].forEach(function (k) { patch[k] = document.getElementById('he_' + k).value.trim(); });",
    "    const d = await api('/api/events/' + encodeURIComponent(currentEvent.slug), 'PATCH', patch);",
    "    if (d && d.ok) { await bootstrap(); await refreshCurrentEventState(); toast('Event saved'); }",
    "  };",
    "  document.getElementById('openAddGuestBtn').onclick = function () { fillGuestModal(null); };",
    "  document.getElementById('closeGuestModal').onclick = function () { document.getElementById('guestModal').classList.remove('open'); };",
    "  document.getElementById('guestModalForm').onsubmit = async function (e) {",
    "    e.preventDefault();",
    "    const payload = { id: document.getElementById('gm_id').value || undefined, code: document.getElementById('gm_code').value.trim().toUpperCase(), firstName: document.getElementById('gm_first').value.trim(), lastName: document.getElementById('gm_last').value.trim(), guestHandle: document.getElementById('gm_handle').value.trim().toLowerCase(), status: document.getElementById('gm_status').value, attendees: document.getElementById('gm_attendees').value };",
    "    const d = await api('/api/events/' + encodeURIComponent(currentEvent.slug) + '/guests', 'POST', payload);",
    "    if (d && d.ok) { currentEvent = d.event; document.getElementById('guestModal').classList.remove('open'); renderHostManage(); toast('Guest saved'); }",
    "  };",
    "  document.getElementById('bulkStatusBtn').onclick = async function () {",
    "    const ids = Array.from(selectedGuestIds); if (!ids.length) return;",
    "    const d = await api('/api/events/' + encodeURIComponent(currentEvent.slug) + '/guests/bulk', 'POST', { ids: ids, status: document.getElementById('bulkStatusSelect').value });",
    "    if (d && d.ok) { currentEvent = d.event; selectedGuestIds.clear(); renderHostManage(); toast('Updated selected'); }",
    "  };",
    "  document.getElementById('evCopyBtn').onclick = function () { navigator.clipboard?.writeText(eventUrl(currentEvent.slug)); toast('Event link copied'); };",
    "  document.getElementById('evPrintBtn').onclick = function () { window.print(); };",
    "",
    "  (async function init() {",
    "    token = localStorage.getItem(SESS_KEY) || '';",
    "    await bootstrap();",
    "    const m = window.location.pathname.match(/^\\/e\\/([a-z0-9-]+)$/i);",
    "    const q = new URLSearchParams(window.location.search).get('event');",
    "    if ((m && m[1]) || q) await openEvent((m && m[1]) || q);",
    "  })();",
    "})();"
  ].join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Event Pass Hub (${APP_VERSION})</title>
  <link rel="icon" type="image/svg+xml" href="/assets/icon.svg" />
  <style>
    :root { --bg:#0c1019; --surface:#141a28; --surface2:#1d2538; --border:rgba(255,255,255,0.12); --text:#f8fafc; --muted:#94a3b8; --accent:#2563eb; --gold:#fbbf24; --mint:#22c55e; --danger:#dc2626; }
    * { box-sizing:border-box; }
    body[data-version] { margin:0; font-family:ui-sans-serif,system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); }
    header { position:sticky; top:0; z-index:10; backdrop-filter:blur(12px); background:rgba(12,16,25,0.92); border-bottom:1px solid var(--border); padding:12px 18px; display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; }
    .brand { display:flex; align-items:center; gap:10px; font-weight:800; font-size:17px; }
    .brand img { width:30px; height:30px; border-radius:8px; }
    .nav, .auth-bar { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
    .wrap { max-width:1080px; margin:0 auto; padding:22px 16px 64px; }
    .hero { text-align:center; background:var(--surface); border:1px solid var(--border); border-radius:22px; padding:30px 18px; margin-bottom:18px; }
    .hero h1 { margin:0; font-size:clamp(28px,4.5vw,44px); }
    .hero p { color:var(--muted); max-width:580px; margin:8px auto 16px; }
    input, select, textarea, button { font:inherit; border-radius:11px; border:1px solid var(--border); background:#0b0f18; color:var(--text); padding:9px 12px; font-size:13px; }
    button { cursor:pointer; font-weight:800; background:var(--accent); color:#fff; border:none; }
    button.ghost { background:var(--surface2); color:var(--text); border:1px solid var(--border); }
    button.green { background:var(--mint); color:#052e16; }
    button.danger { background:var(--danger); color:#fff; }
    button.sm { padding:5px 10px; font-size:12px; }
    button.active-tab { border-color:var(--gold); color:var(--gold); }
    .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); gap:16px; }
    .ev-card { background:var(--surface); border:1px solid var(--border); border-radius:18px; overflow:hidden; display:flex; flex-direction:column; }
    .ev-bar { height:7px; }
    .ev-body { padding:15px; display:flex; flex-direction:column; gap:7px; flex:1; }
    .ev-slug { font-size:11.5px; color:var(--gold); font-weight:700; }
    .ev-body h3 { margin:0; font-size:18px; }
    .ev-body p { margin:0; color:var(--muted); font-size:13px; flex:1; }
    .ev-meta { font-size:12px; color:#cbd5e1; }
    .ev-actions { display:flex; gap:8px; margin-top:6px; }
    .panel { background:var(--surface); border:1px solid var(--border); border-radius:20px; padding:18px; margin-bottom:16px; }
    .form-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(210px,1fr)); gap:10px; }
    .invite-row { display:flex; justify-content:space-between; align-items:center; gap:12px; padding:12px 0; border-bottom:1px solid var(--border); }
    .badge { display:inline-block; margin-top:4px; font-size:11.5px; color:var(--gold); font-weight:700; }
    .ev-head { display:flex; justify-content:space-between; align-items:center; gap:14px; flex-wrap:wrap; }
    .qr-box, .qr-center { display:flex; justify-content:center; background:#fff; padding:6px; border-radius:10px; width:fit-content; }
    .qr-center { margin:10px auto 0; }
    .pass-card { max-width:420px; margin:0 auto 14px; background:#fff; color:#111; border-radius:16px; overflow:hidden; border:3px solid #111; text-align:center; }
    .pass-top { color:#fff; padding:9px; font-weight:900; font-size:12.5px; }
    .pass-inner { padding:16px; }
    .pass-inner h3 { margin:0 0 4px; font-size:22px; }
    .bulk-bar { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin:10px 0; }
    .passes-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:14px; }
    table { width:100%; border-collapse:collapse; background:#fff; color:#111; border-radius:12px; overflow:hidden; font-size:12px; margin-top:8px; }
    th, td { padding:8px 9px; border-bottom:1px solid #e2e8f0; text-align:left; }
    .row-btns { display:flex; gap:5px; }
    .pill { padding:4px 10px; border-radius:999px; background:var(--surface2); border:1px solid var(--border); font-size:12px; font-weight:700; color:var(--gold); }
    .muted, .empty { color:var(--muted); font-size:13px; }
    .modal { position:fixed; inset:0; display:none; align-items:center; justify-content:center; background:rgba(0,0,0,0.82); z-index:50; padding:16px; }
    .modal.open { display:flex; }
    .modal-box { background:var(--surface); border:1px solid var(--border); border-radius:20px; padding:20px; width:100%; max-width:460px; }
    .toast { position:fixed; right:16px; bottom:16px; background:var(--surface2); border:1px solid var(--gold); border-radius:12px; padding:10px 14px; font-weight:700; opacity:0; transition:opacity 0.2s; pointer-events:none; }
    .toast.show { opacity:1; }
    @media print { header, .no-print, .toast { display:none !important; } body { background:#fff; } }
  </style>
</head>
<body data-version="${APP_VERSION}">
  <header>
    <div class="brand">
      <img src="/assets/icon.svg" alt="Events" />
      <span id="brandTitle">Event Pass Hub</span>
    </div>
    <nav class="nav">
      <button id="navHome" type="button" class="ghost sm">Events</button>
      <button id="navMyInvites" type="button" class="ghost sm">My Invites</button>
      <button id="navCreate" type="button" class="sm">Create Event</button>
      <button id="navAbout" type="button" class="ghost sm">About</button>
    </nav>
    <div class="auth-bar">
      <span id="sessionBadge" class="pill" style="display:none"></span>
      <button id="openPinBtn" type="button" class="ghost sm">PIN Sign In</button>
      <button id="logoutBtn" type="button" class="ghost sm" style="display:none">Sign Out</button>
    </div>
  </header>

  <main class="wrap">
    <section id="view_home">
      <div class="hero">
        <h1 id="heroTitle">Event Pass Hub</h1>
        <p id="heroTagline"></p>
        <input id="searchInput" placeholder="Search events, venues, dates, or slugs…" style="max-width:480px;width:100%" />
      </div>
      <div id="eventsGrid" class="grid"></div>
    </section>

    <section id="view_my-invites" class="panel" style="display:none">
      <h2 style="margin:0 0 8px">My Invited Events</h2>
      <div id="myInvitesList"></div>
    </section>

    <section id="view_create" class="panel" style="display:none">
      <h2 style="margin:0 0 12px">Create New Event System</h2>
      <form id="createEventForm" style="display:grid;gap:10px">
        <div class="form-grid">
          <input id="ce_title" required placeholder="Event Title *" />
          <input id="ce_host" placeholder="Host / Organizer Label" />
          <input id="ce_date" placeholder="Date (e.g. Oct 10, 2027)" />
          <input id="ce_time" placeholder="Time" />
          <input id="ce_venue" placeholder="Venue Name" />
          <input id="ce_pin" type="password" inputmode="numeric" required placeholder="Host PIN (4–8 digits) *" minlength="4" maxlength="8" />
        </div>
        <input id="ce_tagline" placeholder="Short description" />
        <div style="display:flex;gap:10px;align-items:center">
          <label class="muted">Accent</label>
          <input id="ce_accent" type="color" value="#2563eb" style="width:60px;padding:3px" />
          <button type="submit" class="green" style="margin-left:auto">Create Event</button>
        </div>
      </form>
    </section>

    <section id="view_about" class="panel" style="display:none">
      <h2 style="margin:0 0 8px">About</h2>
      <p id="aboutText" class="muted" style="line-height:1.6;margin:0"></p>
    </section>

    <section id="view_event" style="display:none">
      <div class="panel ev-head">
        <div>
          <div id="evSlug" class="ev-slug"></div>
          <h2 id="evTitle" style="margin:2px 0 4px"></h2>
          <div id="evMeta" class="muted"></div>
        </div>
        <div class="no-print" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <div id="evQr" class="qr-box"></div>
          <button id="evCopyBtn" type="button" class="ghost sm">Copy Link</button>
          <button id="evPrintBtn" type="button" class="ghost sm">Print</button>
        </div>
      </div>

      <div id="evGuestSection" style="display:none">
        <div id="evGuestPass" class="pass-card"></div>
        <form id="evRsvpForm" class="panel no-print" style="max-width:540px;margin:0 auto 16px;display:grid;gap:10px">
          <div class="form-grid">
            <select id="rsvpStatus">
              <option value="Attending">Attending</option>
              <option value="Maybe">Maybe</option>
              <option value="Declined">Declined</option>
            </select>
            <input id="rsvpAttendees" type="number" min="1" max="20" value="1" placeholder="Guests" />
            <input id="rsvpAllergies" placeholder="Dietary / Allergies" />
          </div>
          <input id="rsvpNotes" placeholder="Notes for host" />
          <button type="submit" class="green">Save RSVP</button>
        </form>
      </div>

      <div id="evHostSection" class="panel no-print" style="display:none">
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
          <button id="htab_guests" type="button" class="ghost sm active-tab">Guests</button>
          <button id="htab_settings" type="button" class="ghost sm">Event Settings</button>
          <button id="htab_passes" type="button" class="ghost sm">QR Passes</button>
        </div>

        <div id="hpanel_guests">
          <div class="bulk-bar">
            <button id="openAddGuestBtn" type="button" class="green sm">+ Add Guest</button>
            <span id="bulkSelCount" class="pill">0 selected</span>
            <select id="bulkStatusSelect">
              <option value="Attending">Set Attending</option>
              <option value="Maybe">Set Maybe</option>
              <option value="Declined">Set Declined</option>
              <option value="Awaiting">Set Awaiting</option>
            </select>
            <button id="bulkStatusBtn" type="button" class="sm">Apply</button>
          </div>
          <div style="overflow-x:auto">
            <table>
              <thead><tr><th></th><th>Code</th><th>Name</th><th>Account</th><th>Status</th><th>Total</th><th>Actions</th></tr></thead>
              <tbody id="hostGuestsBody"></tbody>
            </table>
          </div>
        </div>

        <div id="hpanel_settings" style="display:none">
          <form id="hostEditForm" style="display:grid;gap:10px">
            <div class="form-grid">
              <input id="he_title" placeholder="Title" />
              <input id="he_hostLabel" placeholder="Host Label" />
              <input id="he_dateText" placeholder="Date" />
              <input id="he_timeText" placeholder="Time" />
              <input id="he_venueName" placeholder="Venue" />
              <input id="he_venueAddress" placeholder="Address" />
              <input id="he_contactName" placeholder="Contact" />
              <input id="he_contactPhone" placeholder="Phone" />
              <input id="he_webhookUrl" placeholder="Webhook URL" />
              <input id="he_accent" type="color" style="width:70px;padding:3px" />
            </div>
            <input id="he_tagline" placeholder="Tagline" />
            <button type="submit" class="green">Save Event Changes</button>
          </form>
        </div>

        <div id="hpanel_passes" style="display:none"></div>
      </div>
    </section>
  </main>

  <div id="pinModal" class="modal">
    <div class="modal-box">
      <h3 style="margin:0 0 10px">PIN Sign In</h3>
      <form id="guestLoginForm" style="display:grid;gap:9px;margin-bottom:16px">
        <div class="muted">Guest Hub (sees all invited events — demo: <code>alex@example.com</code> / PIN <code>1234</code>)</div>
        <input id="gl_handle" required placeholder="Email or handle *" />
        <input id="gl_name" placeholder="Display name (for new account)" />
        <input id="gl_pin" type="password" inputmode="numeric" required placeholder="PIN (4–8 digits) *" minlength="4" maxlength="8" />
        <label class="muted" style="display:flex;gap:6px;align-items:center"><input id="gl_register" type="checkbox" /> Create new guest PIN account</label>
        <button type="submit" class="green">Sign In as Guest</button>
      </form>
      <form id="hostUnlockForm" style="display:grid;gap:9px;border-top:1px solid var(--border);padding-top:14px">
        <div class="muted">Current Event Host PIN (demo: <code>9999</code>)</div>
        <input id="eh_pin" type="password" inputmode="numeric" required placeholder="Event Host PIN" minlength="4" maxlength="8" />
        <button type="submit">Unlock Event Host</button>
      </form>
      <button id="closePinModal" type="button" class="ghost" style="width:100%;margin-top:10px">Close</button>
    </div>
  </div>

  <div id="guestModal" class="modal">
    <div class="modal-box">
      <h3 style="margin:0 0 10px">Add / Edit Guest</h3>
      <form id="guestModalForm" style="display:grid;gap:9px">
        <input type="hidden" id="gm_id" />
        <div class="form-grid">
          <input id="gm_code" placeholder="Code (blank = auto)" />
          <select id="gm_status">
            <option value="Awaiting">Awaiting</option>
            <option value="Attending">Attending</option>
            <option value="Maybe">Maybe</option>
            <option value="Declined">Declined</option>
          </select>
          <input id="gm_first" required placeholder="First Name *" />
          <input id="gm_last" placeholder="Last Name" />
          <input id="gm_handle" placeholder="Guest Email/Handle (links multi-event)" />
          <input id="gm_attendees" type="number" min="1" max="20" value="1" />
        </div>
        <div style="display:flex;gap:8px">
          <button id="closeGuestModal" type="button" class="ghost" style="flex:1">Cancel</button>
          <button type="submit" class="green" style="flex:1">Save</button>
        </div>
      </form>
    </div>
  </div>

  <div id="toast" class="toast"></div>
  <script>${scriptLines}</script>
</body>
</html>`;
}

const CACHED_HTML = buildClientHtml();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/health") return sendJson(res, 200, { ok: true, service: "sedhai-events", version: APP_VERSION });
  if (req.method === "GET" && (url.pathname === "/assets/icon.svg" || url.pathname === "/favicon.ico")) return serveIcon(res, ["icon.svg", "logo.png"]);

  const sess = getSession(req, url);

  if (req.method === "GET" && url.pathname === "/api/bootstrap") {
    const guestInvites = sess && sess.role === "guest" ? getGuestInvitations(sess.handle) : [];
    return sendJson(res, 200, {
      ok: true,
      brand: db.brand,
      events: db.events.filter((e) => e.listed !== false).map(publicEventSummary),
      session: sess ? { role: sess.role, label: sess.label, eventIds: sess.eventIds || [] } : null,
      guestInvites
    });
  }

  if (req.method === "POST" && url.pathname === "/api/auth/guest") {
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const handle = String(body.handle || "").trim().toLowerCase();
    const pin = String(body.pin || "").trim();
    if (!handle || pin.length < 4) return sendJson(res, 400, { ok: false, error: "Handle and 4+ digit PIN required." });
    let acc = db.guestAccounts.find((a) => a.handle.toLowerCase() === handle);
    if (!acc) {
      if (!body.register) return sendJson(res, 401, { ok: false, error: "Account not found. Check Create new guest PIN account." });
      acc = { id: `gacc-${crypto.randomUUID().slice(0, 6)}`, handle, name: String(body.name || handle).trim().slice(0, 60), phone: "", pinHash: hashPin(pin) };
      db.guestAccounts.push(acc);
      saveDb();
    } else if (!verifyPin(pin, acc.pinHash)) {
      return sendJson(res, 401, { ok: false, error: "Invalid PIN." });
    }
    const token = crypto.randomBytes(24).toString("hex");
    db.sessions[token] = { role: "guest", handle: acc.handle, label: acc.name || acc.handle, createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() };
    saveDb();
    return sendJson(res, 200, { ok: true, token });
  }

  if (req.method === "POST" && url.pathname === "/api/auth/logout") {
    if (sess && db.sessions[sess.token]) { delete db.sessions[sess.token]; saveDb(); }
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === "POST" && url.pathname === "/api/events") {
    let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const title = String(body.title || "").trim().slice(0, 90);
    const hostPin = String(body.hostPin || "").trim();
    if (!title || hostPin.length < 4) return sendJson(res, 400, { ok: false, error: "Title and 4+ digit Host PIN required." });
    let slug = slugify(body.slug || title);
    if (findEvent(slug)) slug = `${slug}-${crypto.randomBytes(2).toString("hex")}`;
    const ev = {
      id: `ev-${crypto.randomUUID().slice(0, 6)}`,
      slug,
      title,
      hostLabel: String(body.hostLabel || "Host").trim().slice(0, 60),
      tagline: String(body.tagline || "").trim().slice(0, 180),
      dateText: String(body.dateText || "TBA").trim().slice(0, 80),
      timeText: String(body.timeText || "TBA").trim().slice(0, 60),
      venueName: String(body.venueName || "TBA").trim().slice(0, 80),
      venueAddress: String(body.venueAddress || "").trim().slice(0, 140),
      contactName: "",
      contactPhone: "",
      accent: /^#[0-9a-fA-F]{6}$/.test(String(body.accent || "")) ? body.accent : "#2563eb",
      listed: true,
      webhookUrl: "",
      hostPinHash: hashPin(hostPin),
      guests: []
    };
    db.events.unshift(ev);
    const nextToken = sess ? sess.token : crypto.randomBytes(24).toString("hex");
    const existingIds = (sess && sess.role === "host" && Array.isArray(sess.eventIds)) ? sess.eventIds : [];
    db.sessions[nextToken] = {
      role: "host",
      label: ev.title,
      eventIds: Array.from(new Set([...existingIds, ev.id])),
      createdAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString()
    };
    saveDb();
    return sendJson(res, 200, { ok: true, token: nextToken, event: publicEventSummary(ev) });
  }

  const evMatch = url.pathname.match(/^\/api\/events\/([a-z0-9-]+)(?:\/(state|host-auth|rsvp|guests|guests\/bulk|guests\/([a-zA-Z0-9_-]+)))?$/i);
  if (evMatch) {
    const ev = findEvent(evMatch[1]);
    if (!ev) return sendJson(res, 404, { ok: false, error: "Event not found" });
    const sub = (evMatch[2] || "").toLowerCase();
    const guestIdParam = evMatch[3] || "";

    if (req.method === "GET" && !sub) {
      return sendJson(res, 200, { ok: true, event: publicEventSummary(ev) });
    }

    if (req.method === "POST" && sub === "host-auth") {
      let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      if (!verifyPin(String(body.pin || "").trim(), ev.hostPinHash)) return sendJson(res, 401, { ok: false, error: "Invalid host PIN." });
      const nextToken = sess ? sess.token : crypto.randomBytes(24).toString("hex");
      const prevIds = (sess && sess.role === "host" && Array.isArray(sess.eventIds)) ? sess.eventIds : [];
      db.sessions[nextToken] = {
        role: "host",
        label: ev.title,
        eventIds: Array.from(new Set([...prevIds, ev.id])),
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString()
      };
      saveDb();
      return sendJson(res, 200, { ok: true, token: nextToken });
    }

    if (req.method === "GET" && sub === "state") {
      const isHost = isEventHostAuthorized(req, ev);
      const myInvites = sess && sess.role === "guest"
        ? (ev.guests || []).filter((g) => (g.guestHandle || g.email || "").toLowerCase() === String(sess.handle || "").toLowerCase())
        : [];
      return sendJson(res, 200, {
        ok: true,
        isHost,
        myInvites,
        event: isHost
          ? Object.assign({}, publicEventSummary(ev), { webhookUrl: ev.webhookUrl || "", guests: ev.guests || [] })
          : publicEventSummary(ev)
      });
    }

    if (req.method === "POST" && sub === "rsvp") {
      if (!sess || sess.role !== "guest") return sendJson(res, 401, { ok: false, error: "Guest PIN sign-in required." });
      let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      const handle = String(sess.handle || "").toLowerCase();
      const rsvp = {
        status: String(body.status || "Attending"),
        attendees: String(body.attendees || "1"),
        allergies: String(body.allergies || "None"),
        notes: String(body.notes || "").trim(),
        updatedAt: new Date().toISOString()
      };
      let updated = 0;
      (ev.guests || []).forEach((g) => {
        if ((g.guestHandle || g.email || "").toLowerCase() === handle) {
          g.status = rsvp.status; g.attendees = rsvp.attendees; g.allergies = rsvp.allergies; g.notes = rsvp.notes; g.rsvp = rsvp;
          updated += 1;
        }
      });
      if (!updated) return sendJson(res, 403, { ok: false, error: "No invite on this event for your account." });
      saveDb();
      forwardWebhook(ev, { action: "rsvp", slug: ev.slug, handle, rsvp });
      return sendJson(res, 200, { ok: true, rsvp });
    }

    if (req.method === "PATCH" && !sub) {
      if (!isEventHostAuthorized(req, ev)) return sendJson(res, 403, { ok: false, error: "Host PIN required." });
      let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      ["title", "hostLabel", "tagline", "dateText", "timeText", "venueName", "venueAddress", "contactName", "contactPhone", "webhookUrl"].forEach((k) => {
        if (body[k] !== undefined) ev[k] = String(body[k]).trim().slice(0, 300);
      });
      if (body.accent && /^#[0-9a-fA-F]{6}$/.test(String(body.accent))) ev.accent = body.accent;
      saveDb();
      return sendJson(res, 200, { ok: true, event: Object.assign({}, publicEventSummary(ev), { webhookUrl: ev.webhookUrl || "", guests: ev.guests || [] }) });
    }

    if (req.method === "POST" && sub === "guests") {
      if (!isEventHostAuthorized(req, ev)) return sendJson(res, 403, { ok: false, error: "Host PIN required." });
      let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      const firstName = String(body.firstName || "").trim();
      if (!firstName) return sendJson(res, 400, { ok: false, error: "First name required." });
      const handle = String(body.guestHandle || "").trim().toLowerCase();
      if (body.id) {
        const g = ev.guests.find((x) => x.id === body.id);
        if (g) {
          g.code = String(body.code || g.code || randCode(6)).toUpperCase();
          g.firstName = firstName; g.lastName = String(body.lastName || "").trim();
          g.guestHandle = handle; g.email = handle; g.status = String(body.status || g.status);
          g.attendees = String(body.attendees || g.attendees || "1");
        }
      } else {
        ev.guests.push({
          id: `g-${crypto.randomUUID().slice(0, 6)}`,
          code: String(body.code || randCode(6)).trim().toUpperCase() || randCode(6),
          firstName,
          lastName: String(body.lastName || "").trim(),
          guestHandle: handle,
          email: handle,
          phone: "",
          status: String(body.status || "Awaiting"),
          attendees: String(body.attendees || "1"),
          allergies: "None",
          notes: "",
          rsvp: null
        });
      }
      saveDb();
      return sendJson(res, 200, { ok: true, event: Object.assign({}, publicEventSummary(ev), { webhookUrl: ev.webhookUrl || "", guests: ev.guests || [] }) });
    }

    if (req.method === "POST" && sub === "guests/bulk") {
      if (!isEventHostAuthorized(req, ev)) return sendJson(res, 403, { ok: false, error: "Host PIN required." });
      let body; try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
      const ids = new Set(Array.isArray(body.ids) ? body.ids.map(String) : []);
      const status = String(body.status || "Awaiting");
      ev.guests.forEach((g) => { if (ids.has(g.id)) g.status = status; });
      saveDb();
      return sendJson(res, 200, { ok: true, event: Object.assign({}, publicEventSummary(ev), { webhookUrl: ev.webhookUrl || "", guests: ev.guests || [] }) });
    }

    if (req.method === "DELETE" && guestIdParam) {
      if (!isEventHostAuthorized(req, ev)) return sendJson(res, 403, { ok: false, error: "Host PIN required." });
      ev.guests = ev.guests.filter((g) => g.id !== guestIdParam);
      saveDb();
      return sendJson(res, 200, { ok: true, event: Object.assign({}, publicEventSummary(ev), { webhookUrl: ev.webhookUrl || "", guests: ev.guests || [] }) });
    }
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(CACHED_HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Event Pass Hub (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});