"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v1.0.0";
const PORT = Number(process.env.PORT || 3860);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = process.env.ASSETS_DIR || path.join(__dirname, "assets");
const DB_FILE = path.join(DATA_DIR, "events.json");
const MAX_BODY_BYTES = 256 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

const FALLBACK_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">',
  '  <rect x="16" y="16" width="480" height="480" rx="112" fill="#180e24" stroke="#fbbf24" stroke-width="8"/>',
  '  <text x="256" y="276" text-anchor="middle" fill="#fbbf24" font-size="112" font-weight="900" font-family="sans-serif">VIP</text>',
  '</svg>'
].join("\n");

const iconFile = path.join(ASSETS_DIR, "icon.svg");
try {
  if (!fs.existsSync(iconFile)) fs.writeFileSync(iconFile, FALLBACK_SVG, "utf8");
} catch {}

function defaultStore() {
  return {
    event: {
      title: "Manab's 9th Birthday",
      childName: "Manab",
      age: "9th",
      dateText: "Wednesday, January 6, 2027",
      timeText: "2:00 PM – 5:00 PM",
      venueName: "Venue To Be Announced",
      venueAddress: "Details updating soon!",
      contactName: "Bibek Sedhai",
      contactPhone: "0428880821",
      webhookUrl: ""
    },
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
        role: "Guest",
        rsvp: null
      },
      {
        code: "VIP902",
        firstName: "Maya",
        lastName: "Patel",
        parent: "Raj Patel",
        phone: "0400333444",
        email: "",
        status: "Attending",
        attendees: "2",
        allergies: "None",
        notes: "Bringing a gift!",
        role: "Guest",
        rsvp: {
          status: "Attending",
          childName: "Maya Patel",
          parentName: "Raj Patel",
          phone: "0400333444",
          email: "",
          attendees: "2",
          allergies: "None",
          notes: "Bringing a gift!"
        }
      }
    ]
  };
}

function loadStore() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
      const base = defaultStore();
      return {
        event: Object.assign(base.event, parsed.event || {}),
        hostCode: String(parsed.hostCode || base.hostCode).toUpperCase(),
        guests: Array.isArray(parsed.guests) ? parsed.guests : base.guests
      };
    }
  } catch {}
  const initial = defaultStore();
  saveStore(initial);
  return initial;
}

let store = loadStore();

function saveStore() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(store, null, 2));
  } catch (err) {
    console.error("Failed saving events store:", err.message);
  }
}

async function forwardWebhook(payload) {
  const url = String(store.event.webhookUrl || "").trim();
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
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Payload too large"));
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

function randCode(len = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < len; i++) out += chars[crypto.randomInt(0, chars.length)];
  return out;
}

function buildClientHtml() {
  const scriptLines = [
    "(function () {",
    "  'use strict';",
    "  const STORAGE_KEY = 'sedhai_events_code';",
    "  let eventCfg = {};",
    "  let currentCode = '';",
    "  let isHost = false;",
    "  let guests = [];",
    "  let family = [];",
    "  let savedRsvp = null;",
    "  let isReturning = false;",
    "  let hostTab = 'list';",
    "  let botTimer = null;",
    "  let bots = [];",
    "",
    "  /* ---- ZERO-DEPENDENCY ISO-18004 SVG QR (V1-V6, ECC-L) ---- */",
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
    "  function baseUrl(){return window.location.origin + window.location.pathname;}",
    "  function inviteUrl(code){return baseUrl() + '?code=' + encodeURIComponent(code);}",
    "",
    "  function toast(msg){const t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');clearTimeout(t._t);t._t=setTimeout(function(){t.classList.remove('show');},2400);}",
    "",
    "  function playTune(){",
    "    try {",
    "      const Ctx = window.AudioContext || window.webkitAudioContext;",
    "      if (!Ctx) return;",
    "      const ctx = new Ctx();",
    "      const notes = [392, 392, 440, 392, 523.25, 493.88];",
    "      notes.forEach(function (freq, i) {",
    "        const o = ctx.createOscillator(); const g = ctx.createGain();",
    "        o.type = 'square'; o.frequency.value = freq;",
    "        g.gain.setValueAtTime(0.05, ctx.currentTime + i * 0.16);",
    "        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.16 + 0.22);",
    "        o.connect(g); g.connect(ctx.destination);",
    "        o.start(ctx.currentTime + i * 0.16); o.stop(ctx.currentTime + i * 0.16 + 0.24);",
    "      });",
    "    } catch (e) {}",
    "  }",
    "",
    "  function buildPassHtml(name, code, status) {",
    "    const isAtt = String(status || '').toLowerCase() === 'attending';",
    "    const title = esc((eventCfg.childName || 'EVENT').toUpperCase() + \"'S \" + (eventCfg.age || '').toUpperCase() + ' BIRTHDAY');",
    "    const badge = isAtt ? '<div class=\"att-badge\">✅ ATTENDING</div>' : '';",
    "    return '<article class=\"vip-pass\">' +",
    "      '<div class=\"studs\"></div>' +",
    "      '<div class=\"pass-banner\">🎈 VIP PARTY PASS 🎈</div>' +",
    "      '<div class=\"pass-body\">' +",
    "        '<div class=\"muted-sm\">SPECIALLY INVITED GUEST</div>' +",
    "        '<h3 class=\"guest-name\">' + esc(name) + '</h3>' + badge +",
    "        '<div class=\"event-sub\">' + title + '</div>' +",
    "        '<div class=\"details-box\">' +",
    "          '<div>📅 <strong>Date:</strong> ' + esc(eventCfg.dateText || '') + '</div>' +",
    "          '<div>⏰ <strong>Time:</strong> ' + esc(eventCfg.timeText || '') + '</div>' +",
    "          '<div>📍 <strong>Location:</strong> ' + esc(eventCfg.venueName || '') + ' — ' + esc(eventCfg.venueAddress || '') + '</div>' +",
    "          '<div>📞 <strong>RSVP:</strong> ' + esc(eventCfg.contactName || '') + ' — ' + esc(eventCfg.contactPhone || '') + '</div>' +",
    "        '</div>' +",
    "        '<div class=\"qr-strip\">' +",
    "          '<div><div class=\"qr-cap\">' + (isAtt ? '✅ RSVP Confirmed!' : '🎈 Scan QR to RSVP') + '</div><div class=\"code-chip\">CODE: ' + esc(code) + '</div></div>' +",
    "          '<div class=\"qr-frame\">' + qrSvg(inviteUrl(code), 88) + '</div>' +",
    "        '</div>' +",
    "      '</div>' +",
    "      '<div class=\"barcode\"></div>' +",
    "    '</article>';",
    "  }",
    "",
    "  function applyEventHeader() {",
    "    document.title = (eventCfg.title || 'Sedhai Events') + ' — VIP Pass & RSVP';",
    "    document.getElementById('gateTitle').textContent = eventCfg.title || 'Birthday VIP Pass';",
    "    document.getElementById('rsvpHeading').textContent = 'Join ' + (eventCfg.title || 'the Party') + '!';",
    "    document.getElementById('contactLine').textContent = (eventCfg.contactName || '') + ' (' + (eventCfg.contactPhone || '') + ')';",
    "    document.getElementById('callLink').href = 'tel:' + (eventCfg.contactPhone || '');",
    "    document.getElementById('smsLink').href = 'sms:' + (eventCfg.contactPhone || '');",
    "  }",
    "",
    "  async function verifyCode(codeRaw, isAuto) {",
    "    const code = String(codeRaw || '').trim().toUpperCase();",
    "    if (code === 'LOGOUT') { logout(true); return; }",
    "    if (!code) { showGateError('Enter a VIP or Host code.'); return; }",
    "    const res = await fetch('/api/verify?code=' + encodeURIComponent(code));",
    "    const data = await res.json();",
    "    if (!data.valid) { try { localStorage.removeItem(STORAGE_KEY); } catch (e) {} showGateError('Code \"' + code + '\" not found.'); return; }",
    "    currentCode = code;",
    "    try { localStorage.setItem(STORAGE_KEY, code); } catch (e) {}",
    "    eventCfg = data.event || {};",
    "    applyEventHeader();",
    "    document.getElementById('gateModal').style.display = 'none';",
    "    if (data.isHost) {",
    "      isHost = true; guests = data.guests || [];",
    "      document.getElementById('guestView').style.display = 'none';",
    "      document.getElementById('hostView').style.display = 'block';",
    "      fillEventForm(); renderHost();",
    "    } else {",
    "      isHost = false; family = data.family || []; savedRsvp = data.rsvp || null; isReturning = Boolean(data.alreadyRsvp);",
    "      document.getElementById('hostView').style.display = 'none';",
    "      document.getElementById('guestView').style.display = 'block';",
    "      renderGuestView(isAuto);",
    "    }",
    "  }",
    "",
    "  function showGateError(msg){const e=document.getElementById('gateError');e.textContent=msg;e.style.display='block';}",
    "",
    "  function logout(showBanner) {",
    "    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}",
    "    currentCode = ''; isHost = false; stopBots();",
    "    if (window.history.replaceState) window.history.replaceState({}, document.title, baseUrl());",
    "    document.getElementById('guestView').style.display = 'none';",
    "    document.getElementById('hostView').style.display = 'none';",
    "    document.getElementById('gateModal').style.display = 'flex';",
    "    document.getElementById('gateError').style.display = 'none';",
    "    document.getElementById('codeInput').value = '';",
    "    document.getElementById('logoutBanner').style.display = showBanner ? 'block' : 'none';",
    "  }",
    "",
    "  function renderGuestView(isAuto) {",
    "    const codes = family.map(function (f) { return f.code; });",
    "    const childNames = family.map(function (f) { return f.firstName; }).join(' & ');",
    "    const fullNames = family.map(function (f) { return (f.firstName + ' ' + (f.lastName || '')).trim(); }).join(' & ');",
    "    const status = savedRsvp ? savedRsvp.status : 'Awaiting';",
    "    document.getElementById('badgeCode').textContent = codes.join(' | ');",
    "    document.getElementById('childPrompt').textContent = childNames;",
    "    document.getElementById('rsvpChildName').value = childNames;",
    "    document.getElementById('guestPassSlot').innerHTML = buildPassHtml(fullNames || childNames, codes[0] || currentCode, status);",
    "    const pill = document.getElementById('statusPill');",
    "    pill.textContent = status === 'Attending' ? '✅ ATTENDING' : status === 'Maybe' ? '🤔 MAYBE' : status === 'Declined' ? '😢 DECLINED' : '⏳ PENDING';",
    "    if (isReturning && savedRsvp) {",
    "      document.getElementById('savedCard').style.display = 'block';",
    "      document.getElementById('savedParent').textContent = savedRsvp.parentName || '-';",
    "      document.getElementById('savedPhone').textContent = savedRsvp.phone || '-';",
    "      document.getElementById('savedEmail').textContent = savedRsvp.email || '-';",
    "      document.getElementById('savedAttendees').textContent = savedRsvp.attendees || '1';",
    "      document.getElementById('savedAllergies').textContent = savedRsvp.allergies || 'None';",
    "      document.getElementById('savedNotes').textContent = savedRsvp.notes || 'None';",
    "      document.getElementById('rsvpCard').style.display = 'none';",
    "    } else {",
    "      document.getElementById('savedCard').style.display = 'none';",
    "      document.getElementById('rsvpCard').style.display = 'block';",
    "    }",
    "    startBots();",
    "    if (!isAuto) playTune();",
    "  }",
    "",
    "  function fillEventForm() {",
    "    ['title','childName','age','dateText','timeText','venueName','venueAddress','contactName','contactPhone','webhookUrl'].forEach(function (k) {",
    "      const elInp = document.getElementById('ev_' + k);",
    "      if (elInp) elInp.value = eventCfg[k] || '';",
    "    });",
    "  }",
    "",
    "  function renderHost() {",
    "    const att = guests.filter(function (g) { return g.status === 'Attending'; });",
    "    const headcount = att.reduce(function (s, g) { return s + (parseInt(g.attendees, 10) || 1); }, 0);",
    "    document.getElementById('hostStats').innerHTML = '<div class=\"stat\"><span>Guests</span><strong>' + guests.length + '</strong></div>' +",
    "      '<div class=\"stat\"><span>Attending</span><strong>' + att.length + '</strong></div>' +",
    "      '<div class=\"stat\"><span>Headcount</span><strong>' + headcount + '</strong></div>' +",
    "      '<div class=\"stat\"><span>Maybe</span><strong>' + guests.filter(function (g) { return g.status === 'Maybe'; }).length + '</strong></div>';",
    "    document.getElementById('hostListTab').style.display = hostTab === 'list' ? 'block' : 'none';",
    "    document.getElementById('hostPassesTab').style.display = hostTab === 'passes' ? 'grid' : 'none';",
    "    document.getElementById('hostEventTab').style.display = hostTab === 'event' ? 'block' : 'none';",
    "    const tbody = document.getElementById('guestTbody'); tbody.innerHTML = '';",
    "    guests.forEach(function (g) {",
    "      const tr = document.createElement('tr');",
    "      tr.innerHTML = '<td><strong>' + esc(g.code) + '</strong></td>' +",
    "        '<td>' + esc(g.firstName + ' ' + (g.lastName || '')) + '</td>' +",
    "        '<td>' + esc(g.status || 'Awaiting') + '</td>' +",
    "        '<td>' + esc(g.parent || '-') + '</td>' +",
    "        '<td>' + esc(g.phone || '-') + '</td>' +",
    "        '<td>' + esc(g.attendees || '1') + '</td>' +",
    "        '<td class=\"row-btns\"></td>';",
    "      const btns = tr.querySelector('.row-btns');",
    "      const copyB = document.createElement('button'); copyB.className = 'ghost sm'; copyB.textContent = 'Link';",
    "      copyB.onclick = function () { navigator.clipboard?.writeText(inviteUrl(g.code)); toast('Copied invite link for ' + g.code); };",
    "      const editB = document.createElement('button'); editB.className = 'ghost sm'; editB.textContent = 'Edit';",
    "      editB.onclick = function () { openGuestEditor(g); };",
    "      const delB = document.createElement('button'); delB.className = 'danger sm'; delB.textContent = 'Del';",
    "      delB.onclick = async function () { if (!confirm('Delete ' + g.code + '?')) return; const r = await fetch('/api/host/guests/' + encodeURIComponent(g.code), { method: 'DELETE', headers: { 'x-host-code': currentCode } }); const d = await r.json(); if (d.ok) { guests = d.guests; renderHost(); } };",
    "      btns.appendChild(copyB); btns.appendChild(editB); btns.appendChild(delB);",
    "      tbody.appendChild(tr);",
    "    });",
    "    document.getElementById('hostPassesTab').innerHTML = guests.map(function (g) {",
    "      return buildPassHtml((g.firstName + ' ' + (g.lastName || '')).trim(), g.code, g.status);",
    "    }).join('');",
    "  }",
    "",
    "  function openGuestEditor(g) {",
    "    document.getElementById('g_oldCode').value = g ? g.code : '';",
    "    document.getElementById('g_code').value = g ? g.code : '';",
    "    document.getElementById('g_firstName').value = g ? (g.firstName || '') : '';",
    "    document.getElementById('g_lastName').value = g ? (g.lastName || '') : '';",
    "    document.getElementById('g_parent').value = g ? (g.parent || '') : '';",
    "    document.getElementById('g_phone').value = g ? (g.phone || '') : '';",
    "    document.getElementById('g_email').value = g ? (g.email || '') : '';",
    "    document.getElementById('g_status').value = g ? (g.status || 'Awaiting') : 'Awaiting';",
    "    document.getElementById('guestModal').classList.add('open');",
    "  }",
    "",
    "  function startBots() {",
    "    const stage = document.getElementById('botStage'); stage.innerHTML = ''; bots = [];",
    "    const colors = ['#e52521', '#0066ff', '#eab308', '#22c55e'];",
    "    for (let i = 0; i < 6; i++) {",
    "      const d = document.createElement('div'); d.className = 'bot'; d.style.background = colors[i % colors.length]; d.textContent = '•‿•';",
    "      stage.appendChild(d);",
    "      bots.push({ el: d, x: Math.random() * (window.innerWidth - 50), y: 120 + i * 40, vx: (Math.random() - 0.5) * 4, vy: 2 });",
    "    }",
    "    clearInterval(botTimer);",
    "    botTimer = setInterval(function () {",
    "      bots.forEach(function (b) {",
    "        b.x += b.vx; b.y += b.vy; b.vy += 0.25;",
    "        if (b.x < 0 || b.x > window.innerWidth - 46) b.vx *= -1;",
    "        if (b.y > window.innerHeight - 66) { b.y = window.innerHeight - 66; b.vy = -7; }",
    "        b.el.style.transform = 'translate3d(' + b.x + 'px,' + b.y + 'px,0)';",
    "      });",
    "    }, 35);",
    "  }",
    "  function stopBots(){ clearInterval(botTimer); document.getElementById('botStage').innerHTML = ''; }",
    "",
    "  document.getElementById('verifyBtn').addEventListener('click', function () { verifyCode(document.getElementById('codeInput').value, false); });",
    "  document.getElementById('codeInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') verifyCode(e.target.value, false); });",
    "  document.getElementById('logoutBtn').addEventListener('click', function () { logout(true); });",
    "  document.getElementById('hostLogoutBtn').addEventListener('click', function () { logout(true); });",
    "  document.getElementById('printBtn').addEventListener('click', function () { window.print(); });",
    "  document.getElementById('shareBtn').addEventListener('click', async function () {",
    "    const url = inviteUrl(currentCode);",
    "    if (navigator.share) { try { await navigator.share({ title: eventCfg.title, url: url }); return; } catch (e) {} }",
    "    navigator.clipboard?.writeText(url); toast('Invite link copied!');",
    "  });",
    "  document.getElementById('amendBtn').addEventListener('click', function () {",
    "    document.getElementById('savedCard').style.display = 'none';",
    "    document.getElementById('rsvpCard').style.display = 'block';",
    "    if (savedRsvp) {",
    "      document.getElementById('rsvpStatus').value = savedRsvp.status || 'Attending';",
    "      document.getElementById('rsvpParent').value = savedRsvp.parentName || '';",
    "      document.getElementById('rsvpPhone').value = savedRsvp.phone || '';",
    "      document.getElementById('rsvpEmail').value = savedRsvp.email || '';",
    "      document.getElementById('rsvpAttendees').value = savedRsvp.attendees || '1';",
    "      document.getElementById('rsvpAllergies').value = savedRsvp.allergies || '';",
    "      document.getElementById('rsvpNotes').value = savedRsvp.notes || '';",
    "    }",
    "  });",
    "  document.getElementById('rsvpForm').addEventListener('submit', async function (e) {",
    "    e.preventDefault();",
    "    const payload = {",
    "      codes: family.map(function (f) { return f.code; }),",
    "      status: document.getElementById('rsvpStatus').value,",
    "      parentName: document.getElementById('rsvpParent').value.trim(),",
    "      phone: document.getElementById('rsvpPhone').value.trim(),",
    "      email: document.getElementById('rsvpEmail').value.trim(),",
    "      attendees: document.getElementById('rsvpAttendees').value || '1',",
    "      allergies: document.getElementById('rsvpAllergies').value.trim() || 'None',",
    "      notes: document.getElementById('rsvpNotes').value.trim()",
    "    };",
    "    const r = await fetch('/api/rsvp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });",
    "    const d = await r.json();",
    "    if (d.ok) { savedRsvp = d.rsvp; isReturning = true; renderGuestView(false); toast('RSVP saved!'); }",
    "  });",
    "  ['list', 'passes', 'event'].forEach(function (t) {",
    "    document.getElementById('htab_' + t).addEventListener('click', function () { hostTab = t; renderHost(); });",
    "  });",
    "  document.getElementById('addGuestBtn').addEventListener('click', function () { openGuestEditor(null); });",
    "  document.getElementById('cancelGuestBtn').addEventListener('click', function () { document.getElementById('guestModal').classList.remove('open'); });",
    "  document.getElementById('guestForm').addEventListener('submit', async function (e) {",
    "    e.preventDefault();",
    "    const payload = {",
    "      oldCode: document.getElementById('g_oldCode').value.trim().toUpperCase(),",
    "      guest: {",
    "        code: document.getElementById('g_code').value.trim().toUpperCase(),",
    "        firstName: document.getElementById('g_firstName').value.trim(),",
    "        lastName: document.getElementById('g_lastName').value.trim(),",
    "        parent: document.getElementById('g_parent').value.trim(),",
    "        phone: document.getElementById('g_phone').value.trim(),",
    "        email: document.getElementById('g_email').value.trim(),",
    "        status: document.getElementById('g_status').value",
    "      }",
    "    };",
    "    const r = await fetch('/api/host/guests', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-host-code': currentCode }, body: JSON.stringify(payload) });",
    "    const d = await r.json();",
    "    if (d.ok) { guests = d.guests; document.getElementById('guestModal').classList.remove('open'); renderHost(); toast('Guest saved'); }",
    "  });",
    "  document.getElementById('eventForm').addEventListener('submit', async function (e) {",
    "    e.preventDefault();",
    "    const nextEvent = {};",
    "    ['title','childName','age','dateText','timeText','venueName','venueAddress','contactName','contactPhone','webhookUrl'].forEach(function (k) {",
    "      nextEvent[k] = document.getElementById('ev_' + k).value.trim();",
    "    });",
    "    const r = await fetch('/api/host/event', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-host-code': currentCode }, body: JSON.stringify(nextEvent) });",
    "    const d = await r.json();",
    "    if (d.ok) { eventCfg = d.event; applyEventHeader(); toast('Event details updated!'); }",
    "  });",
    "",
    "  (async function init() {",
    "    const r = await fetch('/api/event'); const d = await r.json(); if (d.ok) { eventCfg = d.event; applyEventHeader(); }",
    "    const params = new URLSearchParams(window.location.search);",
    "    const qCode = (params.get('code') || params.get('c') || '').trim().toUpperCase();",
    "    if (qCode === 'LOGOUT') { logout(true); return; }",
    "    const saved = (function () { try { return (localStorage.getItem(STORAGE_KEY) || '').trim().toUpperCase(); } catch (e) { return ''; } })();",
    "    const bootCode = qCode || saved;",
    "    if (bootCode) { document.getElementById('codeInput').value = bootCode; await verifyCode(bootCode, true); }",
    "  })();",
    "})();"
  ].join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Sedhai Events — VIP Pass &amp; RSVP (${APP_VERSION})</title>
  <link rel="icon" type="image/svg+xml" href="/assets/icon.svg" />
  <style>
    :root { --bg:#0e1117; --card:#161a23; --border:rgba(255,255,255,0.14); --text:#f8fafc; --muted:#94a3b8; --red:#e52521; --blue:#0066ff; --gold:#fbbf24; --mint:#22c55e; }
    * { box-sizing:border-box; }
    body { margin:0; min-height:100vh; font-family:ui-sans-serif,system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--text); }
    .gate { position:fixed; inset:0; display:flex; align-items:center; justify-content:center; padding:16px; background:rgba(0,0,0,0.92); z-index:40; }
    .card { background:var(--card); border:2px solid var(--border); border-radius:20px; padding:22px; max-width:460px; width:100%; }
    .wide { max-width:1080px; margin:20px auto; padding:0 16px 64px; }
    .studs { height:12px; background:#b91c1c; border-bottom:2px solid #111; }
    input, select, textarea, button { font:inherit; border-radius:11px; border:1px solid var(--border); background:#0d1118; color:var(--text); padding:10px 12px; font-size:13px; }
    button { cursor:pointer; font-weight:800; background:var(--red); color:#fff; border:none; }
    button.blue { background:var(--blue); }
    button.green { background:var(--mint); color:#052e16; }
    button.ghost { background:#232a3a; color:var(--text); border:1px solid var(--border); }
    button.danger { background:#dc2626; color:#fff; }
    button.sm { padding:5px 9px; font-size:11.5px; }
    .code-input { width:100%; font-size:28px; text-align:center; letter-spacing:0.3em; text-transform:uppercase; font-weight:900; margin:12px 0; }
    .banner { display:none; padding:10px 12px; border-radius:12px; background:rgba(34,197,94,0.18); border:1px solid var(--mint); font-size:12.5px; margin-bottom:10px; }
    .error-msg { display:none; color:#fca5a5; font-size:12.5px; margin-top:8px; }
    .top-bar { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; background:var(--card); border:1px solid var(--border); border-radius:16px; padding:12px 16px; margin-bottom:16px; }
    .pill { background:#0d1118; border:1px solid var(--border); border-radius:999px; padding:4px 10px; font-size:12px; font-weight:700; }
    .vip-pass { background:#fff; color:#111827; border:4px solid #111; border-radius:18px; overflow:hidden; text-align:center; box-shadow:0 16px 36px rgba(0,0,0,0.55); }
    .pass-banner { background:var(--red); color:#fff; padding:10px; font-weight:900; letter-spacing:0.12em; }
    .pass-body { padding:18px; }
    .guest-name { margin:6px 0; font-size:28px; color:var(--blue); font-weight:900; }
    .att-badge { display:inline-block; background:var(--mint); color:#052e16; font-weight:900; font-size:11px; padding:3px 10px; border-radius:999px; border:2px solid #111; }
    .event-sub { font-size:12px; font-weight:800; margin-top:4px; }
    .details-box { text-align:left; background:#f1f5f9; border:1px solid #cbd5e1; border-radius:12px; padding:10px 12px; margin:12px 0; font-size:12px; display:grid; gap:3px; }
    .qr-strip { display:flex; justify-content:space-between; align-items:center; gap:10px; background:#fde047; border:2px solid #111; border-radius:12px; padding:10px 12px; text-align:left; }
    .qr-cap { font-size:11px; font-weight:900; color:#b91c1c; }
    .code-chip { display:inline-block; margin-top:4px; background:#111; color:#fde047; padding:3px 8px; border-radius:6px; font-weight:900; font-size:12px; }
    .qr-frame { background:#fff; padding:4px; border:2px solid #111; border-radius:8px; }
    .barcode { height:20px; background:repeating-linear-gradient(90deg,#000,#000 2px,transparent 2px,transparent 6px); }
    .grid-2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:10px; margin-bottom:12px; }
    .stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); gap:10px; margin-bottom:16px; }
    .stat { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:14px; text-align:center; }
    .stat strong { display:block; font-size:24px; color:var(--gold); margin-top:4px; }
    .passes-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:16px; }
    table { width:100%; border-collapse:collapse; background:#fff; color:#111; border-radius:12px; overflow:hidden; font-size:12px; }
    th, td { padding:9px 10px; border-bottom:1px solid #e2e8f0; text-align:left; }
    th { background:#f8fafc; font-weight:800; }
    .row-btns { display:flex; gap:5px; }
    .modal { position:fixed; inset:0; display:none; align-items:center; justify-content:center; background:rgba(0,0,0,0.85); z-index:60; padding:16px; }
    .modal.open { display:flex; }
    #botStage { position:fixed; inset:0; pointer-events:none; z-index:20; overflow:hidden; }
    .bot { position:absolute; width:44px; height:58px; border-radius:10px; border:2px solid #111; display:flex; align-items:center; justify-content:center; font-weight:900; color:#111; font-size:11px; }
    .toast { position:fixed; right:16px; bottom:16px; z-index:70; background:#111827; border:1px solid var(--gold); border-radius:12px; padding:10px 14px; font-weight:700; opacity:0; transition:opacity 0.2s; pointer-events:none; }
    .toast.show { opacity:1; }
    @media print { .no-print, #botStage, .toast { display:none !important; } body { background:#fff; } }
  </style>
</head>
<body>
  <div id="botStage"></div>

  <div id="gateModal" class="gate">
    <div class="card" style="text-align:center">
      <img src="/assets/icon.svg" alt="Sedhai Events" style="width:54px;height:54px;border-radius:12px;margin:0 auto 8px;display:block" />
      <h1 id="gateTitle" style="margin:0;font-size:24px">Birthday VIP Pass</h1>
      <p style="color:var(--muted);font-size:13px;margin:6px 0 0">Enter your VIP code (or <strong>LOGOUT</strong> to reset).</p>
      <div id="logoutBanner" class="banner">🚪 Session cleared. Scan or enter another code.</div>
      <input id="codeInput" class="code-input" maxlength="12" placeholder="VIP901" />
      <button id="verifyBtn" type="button" style="width:100%;padding:13px">OPEN VIP PASS &amp; RSVP</button>
      <div id="gateError" class="error-msg"></div>
    </div>
  </div>

  <main id="guestView" class="wide" style="display:none">
    <div class="top-bar no-print">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <span class="pill">Code: <strong id="badgeCode" style="color:var(--gold)"></strong></span>
        <span id="statusPill" class="pill">⏳ PENDING</span>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button id="shareBtn" type="button" class="blue sm">📲 Share Invite</button>
        <button id="printBtn" type="button" class="ghost sm">🖨️ Print Pass</button>
        <button id="logoutBtn" type="button" class="ghost sm">🚪 Switch Code</button>
      </div>
    </div>

    <div id="guestPassSlot" style="max-width:480px;margin:0 auto 18px"></div>

    <section id="savedCard" class="card no-print" style="max-width:560px;margin:0 auto 18px;display:none">
      <h3 style="margin:0 0 10px;color:var(--gold)">Saved RSVP for <span id="childPrompt"></span></h3>
      <div class="grid-2" style="font-size:13px">
        <div><strong>Parent:</strong> <span id="savedParent"></span></div>
        <div><strong>Phone:</strong> <span id="savedPhone"></span></div>
        <div><strong>Email:</strong> <span id="savedEmail"></span></div>
        <div><strong>Attendees:</strong> <span id="savedAttendees"></span></div>
        <div style="grid-column:1/-1"><strong>Allergies:</strong> <span id="savedAllergies"></span></div>
        <div style="grid-column:1/-1"><strong>Notes:</strong> <span id="savedNotes"></span></div>
      </div>
      <button id="amendBtn" type="button" class="blue" style="width:100%">✏️ Amend / Update RSVP</button>
    </section>

    <section id="rsvpCard" class="card no-print" style="max-width:560px;margin:0 auto">
      <h3 id="rsvpHeading" style="margin:0 0 4px">Join the Party!</h3>
      <p style="color:var(--muted);font-size:12.5px;margin:0 0 12px">Direct RSVP: <strong id="contactLine" style="color:var(--gold)"></strong></p>
      <form id="rsvpForm" style="display:grid;gap:10px">
        <div class="grid-2">
          <input id="rsvpChildName" readonly />
          <select id="rsvpStatus">
            <option value="Attending">✅ Attending</option>
            <option value="Maybe">🤔 Maybe</option>
            <option value="Declined">😢 Can't attend</option>
          </select>
        </div>
        <div class="grid-2">
          <input id="rsvpParent" required placeholder="Parent's Name *" />
          <input id="rsvpPhone" required placeholder="Parent's Phone *" />
        </div>
        <div class="grid-2">
          <input id="rsvpEmail" type="email" placeholder="Email (optional)" />
          <input id="rsvpAttendees" type="number" min="1" max="12" value="1" placeholder="Attendees" />
        </div>
        <input id="rsvpAllergies" placeholder="Allergies / Dietary (e.g. None)" />
        <textarea id="rsvpNotes" rows="2" placeholder="Notes for the host..."></textarea>
        <button type="submit" class="green" style="padding:13px">✉️ Send RSVP</button>
      </form>
      <div style="display:flex;gap:8px;margin-top:12px">
        <a id="callLink" href="#" class="pill" style="text-decoration:none">📞 Call Host</a>
        <a id="smsLink" href="#" class="pill" style="text-decoration:none">💬 Text RSVP</a>
      </div>
    </section>
  </main>

  <main id="hostView" class="wide" style="display:none">
    <div class="top-bar no-print">
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button id="htab_list" type="button" class="blue sm">📋 Guests</button>
        <button id="htab_passes" type="button" class="ghost sm">🎟️ QR Passes</button>
        <button id="htab_event" type="button" class="ghost sm">⚙️ Edit Event</button>
        <button id="addGuestBtn" type="button" class="green sm">➕ Add Guest</button>
      </div>
      <button id="hostLogoutBtn" type="button" class="ghost sm">🚪 Logout</button>
    </div>

    <div id="hostStats" class="stats"></div>

    <section id="hostListTab" style="overflow-x:auto">
      <table>
        <thead><tr><th>Code</th><th>Guest</th><th>Status</th><th>Parent</th><th>Phone</th><th>Total</th><th>Actions</th></tr></thead>
        <tbody id="guestTbody"></tbody>
      </table>
    </section>

    <section id="hostPassesTab" class="passes-grid" style="display:none"></section>

    <section id="hostEventTab" class="card" style="max-width:680px;display:none">
      <h3 style="margin:0 0 12px">Manual Event Settings</h3>
      <form id="eventForm" style="display:grid;gap:10px">
        <div class="grid-2">
          <input id="ev_title" placeholder="Event Title" />
          <input id="ev_childName" placeholder="Honoree Name" />
        </div>
        <div class="grid-2">
          <input id="ev_age" placeholder="Age / Milestone (e.g. 9th)" />
          <input id="ev_dateText" placeholder="Date Text" />
        </div>
        <div class="grid-2">
          <input id="ev_timeText" placeholder="Time Text" />
          <input id="ev_venueName" placeholder="Venue Name" />
        </div>
        <input id="ev_venueAddress" placeholder="Venue Address" />
        <div class="grid-2">
          <input id="ev_contactName" placeholder="RSVP Contact Name" />
          <input id="ev_contactPhone" placeholder="RSVP Contact Phone" />
        </div>
        <input id="ev_webhookUrl" placeholder="Optional Google Apps Script Webhook URL" />
        <button type="submit" class="green">Save Event Details</button>
      </form>
    </section>
  </main>

  <div id="guestModal" class="modal">
    <div class="card">
      <h3 style="margin:0 0 10px">Add / Edit Guest</h3>
      <form id="guestForm" style="display:grid;gap:9px">
        <input type="hidden" id="g_oldCode" />
        <div class="grid-2">
          <input id="g_code" maxlength="10" placeholder="Code (blank = auto)" />
          <select id="g_status">
            <option value="Awaiting">Awaiting</option>
            <option value="Attending">Attending</option>
            <option value="Maybe">Maybe</option>
            <option value="Declined">Declined</option>
          </select>
        </div>
        <div class="grid-2">
          <input id="g_firstName" required placeholder="First Name *" />
          <input id="g_lastName" placeholder="Last Name" />
        </div>
        <input id="g_parent" placeholder="Parent Name" />
        <div class="grid-2">
          <input id="g_phone" placeholder="Phone" />
          <input id="g_email" placeholder="Email" />
        </div>
        <div style="display:flex;gap:8px;margin-top:4px">
          <button id="cancelGuestBtn" type="button" class="ghost" style="flex:1">Cancel</button>
          <button type="submit" class="green" style="flex:1">Save Guest</button>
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

  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, { ok: true, service: "sedhai-events", version: APP_VERSION });
  }
  if (req.method === "GET" && (url.pathname === "/assets/icon.svg" || url.pathname === "/favicon.ico")) {
    return serveIcon(res, ["icon.svg", "logo.png"]);
  }
  if (req.method === "GET" && url.pathname === "/api/event") {
    return sendJson(res, 200, { ok: true, event: store.event });
  }

  if (req.method === "GET" && url.pathname === "/api/verify") {
    const code = String(url.searchParams.get("code") || "").trim().toUpperCase();
    if (!code) return sendJson(res, 200, { valid: false });
    if (code === store.hostCode) {
      return sendJson(res, 200, { valid: true, isHost: true, event: store.event, guests: store.guests });
    }
    const found = store.guests.find((g) => g.code.toUpperCase() === code);
    if (!found) return sendJson(res, 200, { valid: false });
    const family = found.parent
      ? store.guests.filter((g) => g.parent && g.parent.toLowerCase() === found.parent.toLowerCase())
      : [found];
    return sendJson(res, 200, {
      valid: true,
      isHost: false,
      event: store.event,
      family,
      alreadyRsvp: Boolean(found.rsvp),
      rsvp: found.rsvp || null
    });
  }

  if (req.method === "POST" && url.pathname === "/api/rsvp") {
    let body;
    try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const codes = Array.isArray(body.codes) && body.codes.length ? body.codes.map((c) => String(c).toUpperCase()) : [];
    const rsvp = {
      status: String(body.status || "Attending"),
      parentName: String(body.parentName || "").trim(),
      phone: String(body.phone || "").trim(),
      email: String(body.email || "").trim(),
      attendees: String(body.attendees || "1"),
      allergies: String(body.allergies || "None"),
      notes: String(body.notes || "").trim(),
      updatedAt: new Date().toISOString()
    };
    store.guests.forEach((g) => {
      if (codes.includes(g.code.toUpperCase())) {
        g.status = rsvp.status;
        g.parent = rsvp.parentName || g.parent;
        g.phone = rsvp.phone || g.phone;
        g.email = rsvp.email || g.email;
        g.attendees = rsvp.attendees;
        g.allergies = rsvp.allergies;
        g.notes = rsvp.notes;
        g.rsvp = rsvp;
      }
    });
    saveStore();
    forwardWebhook({ action: "rsvp", codes, rsvp });
    return sendJson(res, 200, { ok: true, rsvp });
  }

  const hostAuthed = String(req.headers["x-host-code"] || "").trim().toUpperCase() === store.hostCode;

  if (req.method === "POST" && url.pathname === "/api/host/event") {
    if (!hostAuthed) return sendJson(res, 403, { ok: false, error: "Unauthorized" });
    let body;
    try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    store.event = Object.assign({}, store.event, body);
    saveStore();
    forwardWebhook({ action: "updateEvent", event: store.event });
    return sendJson(res, 200, { ok: true, event: store.event });
  }

  if (req.method === "POST" && url.pathname === "/api/host/guests") {
    if (!hostAuthed) return sendJson(res, 403, { ok: false, error: "Unauthorized" });
    let body;
    try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Too large" }); }
    const g = body.guest || {};
    const oldCode = String(body.oldCode || "").trim().toUpperCase();
    const nextCode = String(g.code || "").trim().toUpperCase() || randCode(6);
    const record = {
      code: nextCode,
      firstName: String(g.firstName || "").trim() || "Guest",
      lastName: String(g.lastName || "").trim(),
      parent: String(g.parent || "").trim(),
      phone: String(g.phone || "").trim(),
      email: String(g.email || "").trim(),
      status: String(g.status || "Awaiting"),
      attendees: String(g.attendees || "1"),
      allergies: String(g.allergies || "None"),
      notes: String(g.notes || ""),
      role: "Guest",
      rsvp: null
    };
    if (oldCode) {
      const idx = store.guests.findIndex((x) => x.code.toUpperCase() === oldCode);
      if (idx >= 0) {
        record.rsvp = store.guests[idx].rsvp;
        store.guests[idx] = record;
      } else {
        store.guests.push(record);
      }
    } else {
      store.guests.push(record);
    }
    saveStore();
    forwardWebhook({ action: oldCode ? "updateGuest" : "addGuest", oldCode, guest: record });
    return sendJson(res, 200, { ok: true, guests: store.guests });
  }

  const delMatch = url.pathname.match(/^\/api\/host\/guests\/([A-Z0-9_-]+)$/i);
  if (req.method === "DELETE" && delMatch) {
    if (!hostAuthed) return sendJson(res, 403, { ok: false, error: "Unauthorized" });
    const target = delMatch[1].toUpperCase();
    store.guests = store.guests.filter((g) => g.code.toUpperCase() !== target);
    saveStore();
    forwardWebhook({ action: "deleteGuest", code: target });
    return sendJson(res, 200, { ok: true, guests: store.guests });
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(CACHED_HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Events (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});
