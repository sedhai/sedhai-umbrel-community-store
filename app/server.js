"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v3.0.0";
const PORT = Number(process.env.PORT || 3840);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = path.join(__dirname, "assets");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const MAX_BODY_BYTES = 64 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

/* ============================================================================
 * 1. EMBEDDED BM UNO SVG ICON FALLBACK
 * ========================================================================== */

const DEFAULT_ICON_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="BM UNO Logo">',
  '  <defs>',
  '    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">',
  '      <stop offset="0%" stop-color="#131e36"/>',
  '      <stop offset="100%" stop-color="#080d18"/>',
  '    </linearGradient>',
  '    <linearGradient id="c1" x1="0%" y1="0%" x2="100%" y2="100%">',
  '      <stop offset="0%" stop-color="#ef4444"/>',
  '      <stop offset="100%" stop-color="#b91c1c"/>',
  '    </linearGradient>',
  '    <linearGradient id="c2" x1="0%" y1="0%" x2="100%" y2="100%">',
  '      <stop offset="0%" stop-color="#fbbf24"/>',
  '      <stop offset="100%" stop-color="#f59e0b"/>',
  '    </linearGradient>',
  '    <linearGradient id="ring" x1="0%" y1="0%" x2="100%" y2="100%">',
  '      <stop offset="0%" stop-color="#38bdf8"/>',
  '      <stop offset="50%" stop-color="#34d399"/>',
  '      <stop offset="100%" stop-color="#fbbf24"/>',
  '    </linearGradient>',
  '  </defs>',
  '  <rect x="16" y="16" width="480" height="480" rx="108" fill="url(#bg)" stroke="#fbbf24" stroke-opacity="0.4" stroke-width="8"/>',
  '  <g transform="translate(198 248) rotate(-15)">',
  '    <rect x="-82" y="-118" width="164" height="236" rx="24" fill="url(#c1)" stroke="#fff" stroke-width="7"/>',
  '    <ellipse cx="0" cy="0" rx="54" ry="88" transform="rotate(22)" fill="none" stroke="#fde047" stroke-width="7"/>',
  '  </g>',
  '  <g transform="translate(288 242) rotate(13)">',
  '    <rect x="-82" y="-118" width="164" height="236" rx="24" fill="url(#c2)" stroke="#fff" stroke-width="7"/>',
  '    <ellipse cx="0" cy="0" rx="52" ry="86" transform="rotate(-20)" fill="#0f172a" stroke="#fff" stroke-width="5"/>',
  '    <path d="M-26 -34 C-8 -54, 24 -50, 32 -22 C20 -26, 6 -22, -6 -10 Z" fill="#38bdf8"/>',
  '    <path d="M26 34 C8 54, -24 50, -32 22 C-20 26, -6 22, 6 10 Z" fill="#34d399"/>',
  '  </g>',
  '  <g transform="translate(256 386)">',
  '    <rect x="-116" y="-42" width="232" height="84" rx="42" fill="#0b1222" stroke="url(#ring)" stroke-width="7"/>',
  '    <text x="0" y="15" text-anchor="middle" fill="#fff" font-family="system-ui, sans-serif" font-size="46" font-weight="900" letter-spacing="4">BM</text>',
  '  </g>',
  '</svg>'
].join("\n");

/* ============================================================================
 * 2. PERSISTENT STATE & LEADERBOARDS
 * ========================================================================== */

function defaultState() {
  return {
    gamesPlayed: 0,
    accounts: {},
    updatedAt: new Date().toISOString()
  };
}

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      return {
        gamesPlayed: Number(parsed.gamesPlayed || 0),
        accounts: parsed.accounts && typeof parsed.accounts === "object" ? parsed.accounts : {},
        updatedAt: parsed.updatedAt || new Date().toISOString()
      };
    }
  } catch (err) {
    console.error("State load warning:", err.message);
  }
  return defaultState();
}

const stats = loadState();
let saveTimer = null;

function scheduleSaveState() {
  stats.updatedAt = new Date().toISOString();
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.writeFileSync(STATE_FILE, JSON.stringify(stats, null, 2));
    } catch (err) {
      console.error("Failed saving state:", err.message);
    }
  }, 400);
}

function hashPin(pin) {
  if (!pin) return "";
  return crypto.createHash("sha256").update(String(pin)).digest("hex").slice(0, 24);
}

function recordMatchResult(room, winnerName) {
  if (room.resultRecorded) return;
  room.resultRecorded = true;
  stats.gamesPlayed += 1;

  const entry = {
    id: crypto.randomUUID().slice(0, 8),
    roomCode: room.code,
    modeId: room.modeId,
    modeName: room.modeName,
    winner: winnerName,
    players: room.players.map((p) => p.name),
    playedAt: new Date().toISOString()
  };

  room.players.forEach((p) => {
    if (p.isBot) return;
    const key = p.name.trim().toLowerCase();
    const acc = stats.accounts[key];
    if (acc) {
      const won = p.name === winnerName;
      acc.gamesPlayed = Number(acc.gamesPlayed || 0) + 1;
      if (won) acc.wins = Number(acc.wins || 0) + 1;
      else acc.losses = Number(acc.losses || 0) + 1;
      acc.history = [
        {
          id: entry.id,
          modeName: room.modeName,
          winner: winnerName,
          won,
          playedAt: entry.playedAt
        },
        ...(acc.history || [])
      ].slice(0, 25);
    }
  });

  scheduleSaveState();
}

/* ============================================================================
 * 3. GAME MODES, DECK & REAL-TIME SSE ENGINE
 * ========================================================================== */

const UNO_FACTS = [
  "UNO started in 1971 when Merle Robbins played it with his family around their kitchen table.",
  "Calling UNO! right at one card protects you from an instant +2 penalty.",
  "UNO Flip! transforms mild Light Side hands into high-stakes Dark Side +5 draws.",
  "In UNO Liars, toggling Bluff Play lets you sneak any card onto the pile—unless someone calls LIAR!",
  "In UNO No Mercy, draw cards stack relentlessly and hitting 25 cards knocks a player out!"
];

const MODES = [
  {
    id: "wonder",
    name: "UNO Wonder",
    tag: "Magic Twists",
    badge: "✨",
    image: "/assets/icon.svg",
    fact: "Wonder Surge forces +2 draws while Miracle Swap trades your entire hand!",
    desc: "Wonder Surge attacks, Miracle Hand Swaps, and dual-sided 3D flip cards.",
    rules: [
      "Wonder Surge deals +2 cards & skips; Miracle Swap trades hands with the next player.",
      "Tap ↻ on any card in your hand to inspect its alternate 3D face.",
      "Stack draw cards or match active color/value."
    ],
    hint: "Save Miracle Swap for when your hand gets big and an opponent drops to 1–2 cards."
  },
  {
    id: "liars",
    name: "UNO Liars",
    tag: "Bluff & Catch",
    badge: "🎭",
    image: "/assets/icon.svg",
    fact: "Toggle Bluff Play to disguise any card—get caught and draw +3, or bait a false call!",
    desc: "Sneak illegal cards with Bluff Mode or hit LIAR! to bust your rivals.",
    rules: [
      "Turn on '🎭 Bluff Play' to play ANY card while claiming it matches the active color.",
      "Tap LIAR! right after a suspicious move: caught bluffers draw +3; false accusers draw +3."
    ],
    hint: "Bait opponents by playing a legal card smoothly, or bluff when you have no matching color."
  },
  {
    id: "flip",
    name: "UNO Flip!",
    tag: "Light & Dark",
    badge: "🌓",
    image: "/assets/icon.svg",
    fact: "One Flip card rotates every hand in the room to Pink, Teal, Orange, and Purple!",
    desc: "Switch the entire table between Light Side and high-voltage Dark Side.",
    rules: [
      "Playing FLIP or WILD FLIP turns the whole table between Light and Dark palettes.",
      "Dark Side upgrades +2 into +5 and Skip into Skip Everyone (instant extra turn)."
    ],
    hint: "Tap ↻ on your cards anytime to preview what awaits on the Dark Side."
  },
  {
    id: "original",
    name: "Original UNO",
    tag: "Classic Arcade",
    badge: "🃏",
    image: "/assets/icon.svg",
    fact: "Pure, fast-paced classic rules—easy to jump into and ruthless at the finish.",
    desc: "Timeless UNO with Skip, Reverse, Draw +2, Wild, and Wild +4.",
    rules: [
      "Match the discard pile by color or value, or drop a Wild card to change colors.",
      "Hit UNO! before or when playing down to 1 card to avoid a +2 penalty."
    ],
    hint: "Hold onto a Wild +4 as an emergency color-breaker late in the round."
  },
  {
    id: "super_mario",
    name: "Super Mario UNO",
    tag: "Power-Ups",
    badge: "⭐",
    image: "/assets/icon.svg",
    fact: "Super Star shields nullify incoming draw stacks—even massive combos!",
    desc: "Super Star shields, Bowser table-wide attacks, and Blooper ink splashes.",
    rules: [
      "Super Star grants a shield that blocks your next incoming draw penalty.",
      "Bowser hits ALL rivals for +2 cards; Blooper splashes the next player for +2."
    ],
    hint: "Activate a Super Star early so you're immune when draw stacks start flying."
  },
  {
    id: "no_mercy",
    name: "UNO No Mercy",
    tag: "25-Card KO",
    badge: "🔥",
    image: "/assets/icon.svg",
    fact: "Stack +2, +4, +6, and +10 cards—if anyone hits 25 cards, they are knocked out!",
    desc: "Relentless draw stacking, Wild +6/+10 bombs, and 25-card sudden knockout.",
    rules: [
      "Stack draw cards onto incoming penalties to pass an even bigger bomb to the next seat.",
      "Any player reaching 25 or more cards is immediately eliminated; last survivor wins!"
    ],
    hint: "Always keep at least one Draw or Wild Draw card in reserve to deflect a stack."
  }
];

const LIGHT_COLORS = ["red", "yellow", "green", "blue"];
const DARK_COLORS = ["pink", "teal", "orange", "purple"];
const VALUES = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "skip", "reverse", "draw2"];
const MARIO_SPECIALS = ["star", "bowser", "blooper"];

const rooms = new Map();
const roomStreams = new Map(); // code -> Set<{ res, playerId }>

function randCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 5; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function makeCard(modeId) {
  const id = crypto.randomUUID().slice(0, 8);
  if (modeId === "wonder" && Math.random() < 0.24) {
    const wVals = ["wonder_surge", "miracle_swap", "wild4"];
    const val = wVals[Math.floor(Math.random() * wVals.length)];
    return {
      id,
      color: val === "wild4" ? "wild" : LIGHT_COLORS[Math.floor(Math.random() * LIGHT_COLORS.length)],
      value: val,
      darkColor: val === "wild4" ? "wild" : DARK_COLORS[Math.floor(Math.random() * DARK_COLORS.length)],
      darkValue: val === "wild4" ? "wild5" : "wonder_surge"
    };
  }
  if (modeId === "super_mario" && Math.random() < 0.18) {
    const sp = MARIO_SPECIALS[Math.floor(Math.random() * MARIO_SPECIALS.length)];
    return {
      id,
      color: LIGHT_COLORS[Math.floor(Math.random() * LIGHT_COLORS.length)],
      value: sp,
      darkColor: DARK_COLORS[Math.floor(Math.random() * DARK_COLORS.length)],
      darkValue: sp
    };
  }
  if (Math.random() < 0.15) {
    const isPlus = Math.random() < 0.48;
    return {
      id,
      color: "wild",
      value: isPlus ? (modeId === "no_mercy" ? "wild6" : "wild4") : "wild",
      darkColor: "wild",
      darkValue: isPlus ? (modeId === "no_mercy" ? "wild10" : "wild5") : "wild_flip"
    };
  }
  const color = LIGHT_COLORS[Math.floor(Math.random() * LIGHT_COLORS.length)];
  const valPool = modeId === "flip" || modeId === "wonder" ? [...VALUES, "flip"] : VALUES;
  const value = valPool[Math.floor(Math.random() * valPool.length)];
  const darkColor = DARK_COLORS[Math.floor(Math.random() * DARK_COLORS.length)];
  const darkValue = value === "draw2" ? "draw5" : value === "skip" ? "skip_all" : value;
  return { id, color, value, darkColor, darkValue };
}

function face(card, isDark) {
  if (isDark && card.darkColor) return { color: card.darkColor, value: card.darkValue };
  return { color: card.color, value: card.value };
}

function nextActiveIndex(room, fromTurn, steps = 1) {
  const n = room.players.length;
  if (n === 0) return 0;
  let idx = fromTurn;
  let remaining = Math.max(1, steps);
  let guard = 0;
  while (remaining > 0 && guard < n * 4) {
    guard += 1;
    idx = (((idx + room.dir) % n) + n) % n;
    if (!room.players[idx].eliminated) {
      remaining -= 1;
    }
  }
  return idx;
}

function broadcastRoom(room) {
  const subs = roomStreams.get(room.code);
  if (!subs || subs.size === 0) return;
  for (const client of subs) {
    try {
      const payload = JSON.stringify({
        ok: true,
        room: sanitizeRoomForPlayer(room, client.playerId)
      });
      client.res.write(`data: ${payload}\n\n`);
    } catch {
      subs.delete(client);
    }
  }
}

function pushEvent(room, text, tone = "info", sound = "play", ruleTriggered = null) {
  room.version += 1;
  room.lastActivity = Date.now();
  room.log.unshift(text);
  if (room.log.length > 30) room.log.length = 30;
  room.lastEvent = {
    id: crypto.randomUUID().slice(0, 8),
    text,
    tone,
    sound,
    ruleTriggered
  };
  broadcastRoom(room);
}

function checkSurvivorWin(room) {
  if (room.winner) return true;
  const alive = room.players.filter((x) => !x.eliminated);
  if (room.started && room.players.length > 1 && alive.length === 1) {
    room.winner = alive[0].name;
    clearRoomBotTimer(room);
    recordMatchResult(room, room.winner);
    pushEvent(
      room,
      `${room.winner} wins by Knockout Survival!`,
      "glow",
      "fanfare",
      "Survivor Victory: All other players exceeded the card limit!"
    );
    return true;
  }
  return false;
}

function drawCards(room, playerIdx, count) {
  const p = room.players[playerIdx];
  if (!p || p.eliminated) return;
  const actual = Math.max(1, count);
  for (let i = 0; i < actual; i++) {
    if (room.deck.length < 4) {
      for (let k = 0; k < 45; k++) room.deck.push(makeCard(room.modeId));
    }
    p.hand.push(room.deck.pop());
  }
  if (p.hand.length > 1) p.calledUno = false;

  const limit = room.modeId === "no_mercy" ? 25 : 45;
  if (p.hand.length >= limit && room.players.filter((x) => !x.eliminated).length > 1) {
    p.eliminated = true;
    pushEvent(
      room,
      `${p.name} reached ${p.hand.length} cards — KNOCKED OUT!`,
      "danger",
      "bonk",
      `Knockout Rule: Reaching ${limit}+ cards eliminates the player.`
    );
    checkSurvivorWin(room);
  }
}

function createRoom(hostName, modeId = "wonder") {
  let code = randCode();
  while (rooms.has(code)) code = randCode();
  const validMode = MODES.some((m) => m.id === modeId) ? modeId : "wonder";
  const modeObj = MODES.find((m) => m.id === validMode);
  const room = {
    code,
    modeId: validMode,
    modeName: modeObj.name,
    version: 1,
    createdAt: Date.now(),
    lastActivity: Date.now(),
    started: false,
    winner: null,
    resultRecorded: false,
    dir: 1,
    turn: 0,
    isDark: false,
    activeColor: "red",
    pendingDraw: 0,
    lastPlay: null,
    lastEvent: null,
    botTimer: null,
    deck: [],
    discard: [],
    players: [],
    log: [`Room ${code} opened — ${modeObj.name}`]
  };
  for (let i = 0; i < 84; i++) room.deck.push(makeCard(validMode));
  let firstDiscard = makeCard(validMode);
  while (face(firstDiscard, false).color === "wild") {
    firstDiscard = makeCard(validMode);
  }
  room.discard.push(firstDiscard);
  room.activeColor = face(firstDiscard, false).color;
  addPlayer(room, hostName || "Player 1", false);
  rooms.set(code, room);
  return room;
}

function addPlayer(room, name, isBot = false) {
  const rawName = String(name || (isBot ? `Pip Bot ${room.players.length}` : `Player ${room.players.length + 1}`)).trim();
  const cleanName = (rawName || "Player").replace(/\s+/g, " ").slice(0, 18);

  const existingIdx = !isBot
    ? room.players.findIndex((p) => !p.isBot && p.name.toLowerCase() === cleanName.toLowerCase())
    : -1;
  if (existingIdx !== -1) {
    room.version += 1;
    room.lastActivity = Date.now();
    broadcastRoom(room);
    return room.players[existingIdx];
  }

  const player = {
    id: crypto.randomUUID().slice(0, 8),
    name: cleanName,
    isBot,
    hand: [],
    calledUno: false,
    eliminated: false,
    hasStar: false
  };
  for (let i = 0; i < 7; i++) player.hand.push(makeCard(room.modeId));
  room.players.push(player);
  pushEvent(room, `${player.name} took a seat`, "info", "pop");
  return player;
}

function clearRoomBotTimer(room) {
  if (room.botTimer) {
    clearTimeout(room.botTimer);
    room.botTimer = null;
  }
}

function startGame(room) {
  clearRoomBotTimer(room);
  if (room.players.length < 2) addPlayer(room, "Pip Bot", true);

  room.started = true;
  room.winner = null;
  room.resultRecorded = false;
  room.pendingDraw = 0;
  room.lastPlay = null;
  room.turn = 0;
  room.dir = 1;
  room.isDark = false;

  room.deck = [];
  for (let i = 0; i < 84; i++) room.deck.push(makeCard(room.modeId));
  let firstDiscard = makeCard(room.modeId);
  while (face(firstDiscard, false).color === "wild") {
    firstDiscard = makeCard(room.modeId);
  }
  room.discard = [firstDiscard];
  room.activeColor = face(firstDiscard, false).color;

  room.players.forEach((p) => {
    p.hand = [];
    for (let i = 0; i < 7; i++) p.hand.push(makeCard(room.modeId));
    p.calledUno = false;
    p.eliminated = false;
    p.hasStar = false;
  });

  pushEvent(
    room,
    "Cards dealt! Tap a glowing card to play or tap the Deck to draw.",
    "glow",
    "fanfare",
    "Match Rule: Match active color, symbol/number, or drop a Wild."
  );
  scheduleBotTurn(room);
}

function isLegalStandardPlay(room, card) {
  const top = face(room.discard[room.discard.length - 1], room.isDark);
  const f = face(card, room.isDark);

  if (room.pendingDraw > 0) {
    const canStack = ["no_mercy", "super_mario", "wonder"].includes(room.modeId);
    if (!canStack) return false;
    return f.value.includes("draw") || f.value.includes("wild") || f.value.includes("wonder");
  }

  if (f.color === "wild") return true;
  if (f.color === room.activeColor || f.color === top.color) return true;
  if (f.value === top.value) return true;
  return false;
}

function canPlay(room, card, bluffRequested = false) {
  if (isLegalStandardPlay(room, card)) return true;
  if (room.modeId === "liars" && bluffRequested && room.pendingDraw === 0) return true;
  return false;
}

function playCard(room, playerIdx, cardId, chosenColor = null, bluffRequested = false) {
  if (!room.started || room.winner) return { ok: false, error: "Tap Deal to start a new round!" };
  if (playerIdx !== room.turn) return { ok: false, error: "Hold on — wait for your turn!" };

  const player = room.players[playerIdx];
  if (!player || player.eliminated) return { ok: false, error: "Your seat is knocked out this round." };

  const cardIdx = player.hand.findIndex((c) => c.id === cardId);
  if (cardIdx === -1) return { ok: false, error: "Card not found in hand." };

  const card = player.hand[cardIdx];
  const legalMove = isLegalStandardPlay(room, card);

  if (!legalMove && !(room.modeId === "liars" && bluffRequested && room.pendingDraw === 0)) {
    return {
      ok: false,
      error: room.pendingDraw > 0
        ? `Stack a Draw card or tap Draw to take +${room.pendingDraw}!`
        : room.modeId === "liars"
          ? "Doesn't match! Enable '🎭 Bluff Play' to sneak it anyway."
          : "Match the active color, value, or play a Wild card."
    };
  }

  const actualFace = face(card, room.isDark);
  const isBluff = room.modeId === "liars" && !legalMove;
  const topFace = face(room.discard[room.discard.length - 1], room.isDark);

  const palette = room.isDark ? DARK_COLORS : LIGHT_COLORS;
  const validChosen = palette.includes(chosenColor) ? chosenColor : palette[0];

  const effectiveColor = isBluff
    ? (palette.includes(chosenColor) ? chosenColor : room.activeColor)
    : actualFace.color === "wild"
      ? validChosen
      : actualFace.color;

  const effectiveValue = isBluff ? topFace.value : actualFace.value;

  // Auto-protect if player has 2 cards and already clicked UNO or has 1 card left
  player.hand.splice(cardIdx, 1);
  room.discard.push(card);
  room.lastPlay = {
    playerIndex: playerIdx,
    playerName: player.name,
    isBluff,
    challenged: false
  };
  room.activeColor = effectiveColor;

  let advance = 1;
  let sound = "play";
  let ruleTriggered = isBluff
    ? `Claimed ${effectiveValue.toUpperCase()} (${room.activeColor.toUpperCase()})`
    : `Played ${effectiveValue.toUpperCase()} (${room.activeColor.toUpperCase()})`;

  if (effectiveValue === "wonder_surge") {
    const victimIdx = nextActiveIndex(room, room.turn, 1);
    drawCards(room, victimIdx, 2);
    sound = "star";
    ruleTriggered = `Wonder Surge: ${room.players[victimIdx].name} drew +2 & lost turn.`;
    pushEvent(room, `${player.name} unleashed WONDER SURGE (+2 to ${room.players[victimIdx].name})`, "glow", sound, ruleTriggered);
    advance = 2;
  } else if (effectiveValue === "miracle_swap" && room.players.filter((x) => !x.eliminated).length > 1) {
    const targetIdx = nextActiveIndex(room, room.turn, 1);
    const tmp = player.hand;
    player.hand = room.players[targetIdx].hand;
    room.players[targetIdx].hand = tmp;
    sound = "star";
    ruleTriggered = `Miracle Swap: Traded hands with ${room.players[targetIdx].name}.`;
    pushEvent(room, `${player.name} swapped hands with ${room.players[targetIdx].name}!`, "glow", sound, ruleTriggered);
  } else if (effectiveValue === "reverse") {
    const activeCount = room.players.filter((x) => !x.eliminated).length;
    if (activeCount === 2) {
      advance = 2;
      sound = "boing";
      ruleTriggered = "2-Player Reverse: Acts as a Skip!";
      pushEvent(room, `${player.name} played REVERSE (Skip!)`, "glow", sound, ruleTriggered);
    } else {
      room.dir *= -1;
      sound = "boing";
      ruleTriggered = "Reverse Rule: Table direction reversed.";
      pushEvent(room, `${player.name} reversed direction`, "glow", sound, ruleTriggered);
    }
  } else if (effectiveValue === "skip") {
    advance = 2;
    sound = "boing";
    ruleTriggered = "Skip Rule: Next player skipped.";
    pushEvent(room, `${player.name} skipped the next seat`, "glow", sound, ruleTriggered);
  } else if (effectiveValue === "skip_all") {
    advance = 0;
    sound = "boing";
    ruleTriggered = "Skip Everyone: Instant bonus turn!";
    pushEvent(room, `${player.name} played SKIP EVERYONE (goes again!)`, "glow", sound, ruleTriggered);
  } else if (effectiveValue === "flip" || effectiveValue === "wild_flip") {
    room.isDark = !room.isDark;
    const nextPalette = room.isDark ? DARK_COLORS : LIGHT_COLORS;
    room.activeColor = nextPalette.includes(chosenColor) ? chosenColor : nextPalette[0];
    sound = "flip";
    ruleTriggered = `Flip Rule: Table flipped to ${room.isDark ? "DARK SIDE" : "LIGHT SIDE"}!`;
    pushEvent(room, `${player.name} flipped to ${room.isDark ? "DARK SIDE" : "LIGHT SIDE"}!`, "glow", sound, ruleTriggered);
  } else if (effectiveValue === "star") {
    player.hasStar = true;
    sound = "star";
    ruleTriggered = "Super Star: Shield active against next draw penalty.";
    pushEvent(room, `${player.name} activated a SUPER STAR shield!`, "glow", sound, ruleTriggered);
  } else if (effectiveValue === "bowser") {
    room.players.forEach((other, idx) => {
      if (idx !== playerIdx && !other.eliminated) drawCards(room, idx, 2);
    });
    sound = "bonk";
    ruleTriggered = "Bowser Attack: Every opponent drew +2 cards!";
    pushEvent(room, `${player.name} summoned BOWSER (+2 to all rivals!)`, "danger", sound, ruleTriggered);
  } else if (effectiveValue === "blooper") {
    const targetIdx = nextActiveIndex(room, room.turn, 1);
    drawCards(room, targetIdx, 2);
    sound = "bonk";
    ruleTriggered = `Blooper Splash: ${room.players[targetIdx].name} drew +2 & skipped.`;
    pushEvent(room, `${player.name} inked ${room.players[targetIdx].name} (+2)!`, "danger", sound, ruleTriggered);
    advance = 2;
  }

  let drawAmt = 0;
  if (effectiveValue === "draw2") drawAmt = 2;
  if (effectiveValue === "draw5") drawAmt = 5;
  if (effectiveValue === "wild4") drawAmt = 4;
  if (effectiveValue === "wild5") drawAmt = 5;
  if (effectiveValue === "wild6") drawAmt = 6;
  if (effectiveValue === "wild10") drawAmt = 10;

  if (drawAmt > 0) {
    const canStack = ["no_mercy", "super_mario", "wonder"].includes(room.modeId);
    if (canStack) {
      room.pendingDraw += drawAmt;
      sound = "bonk";
      ruleTriggered = `Draw Stack: Added +${drawAmt} (Total Stack: +${room.pendingDraw}).`;
      pushEvent(room, `${player.name} stacked +${drawAmt} (Stack at +${room.pendingDraw}!)`, "danger", sound, ruleTriggered);
    } else {
      const victimIdx = nextActiveIndex(room, room.turn, 1);
      const victim = room.players[victimIdx];
      if (victim.hasStar) {
        victim.hasStar = false;
        sound = "star";
        ruleTriggered = "Star Shield: Blocked incoming draw penalty!";
        pushEvent(room, `${victim.name}'s Star Shield blocked +${drawAmt}!`, "glow", sound, ruleTriggered);
      } else {
        drawCards(room, victimIdx, drawAmt);
        sound = "bonk";
        ruleTriggered = `Draw Penalty: ${victim.name} drew +${drawAmt} & lost turn.`;
        pushEvent(room, `${victim.name} drew +${drawAmt} cards`, "info", sound, ruleTriggered);
      }
      advance = 2;
    }
  }

  const specialHandled = [
    "wonder_surge", "miracle_swap", "reverse", "skip",
    "skip_all", "flip", "wild_flip", "star", "bowser", "blooper"
  ].includes(effectiveValue) || drawAmt > 0;

  if (!specialHandled) {
    pushEvent(
      room,
      `${player.name} played ${effectiveValue.toUpperCase()} (${room.activeColor.toUpperCase()})`,
      "info",
      sound,
      ruleTriggered
    );
  }

  if (checkSurvivorWin(room)) {
    return { ok: true, room };
  }

  if (player.hand.length === 1 && !player.calledUno) {
    drawCards(room, playerIdx, 2);
    pushEvent(
      room,
      `${player.name} forgot to call UNO! (+2 penalty)`,
      "danger",
      "liar",
      "UNO Penalty: Tap UNO! before dropping to 1 card."
    );
  }

  if (player.hand.length === 0) {
    room.winner = player.name;
    clearRoomBotTimer(room);
    recordMatchResult(room, player.name);
    pushEvent(room, `${player.name} emptied their hand and WINS!`, "glow", "fanfare", "Victory: First player to 0 cards wins!");
    return { ok: true, room };
  }

  if (advance > 0) {
    room.turn = nextActiveIndex(room, room.turn, advance);
  } else {
    broadcastRoom(room);
  }

  scheduleBotTurn(room);
  return { ok: true, room };
}

function drawAction(room, playerIdx) {
  if (!room.started || room.winner) return { ok: false, error: "Tap Deal to start!" };
  if (playerIdx !== room.turn) return { ok: false, error: "Wait for your turn!" };
  const player = room.players[playerIdx];
  if (!player || player.eliminated) return { ok: false, error: "Seat eliminated." };

  if (room.pendingDraw > 0) {
    const amt = room.pendingDraw;
    room.pendingDraw = 0;
    if (player.hasStar) {
      player.hasStar = false;
      pushEvent(room, `${player.name} blocked +${amt} with Super Star!`, "glow", "star", "Star Shield: Nullified the entire draw stack.");
    } else {
      drawCards(room, playerIdx, amt);
      pushEvent(room, `${player.name} absorbed the +${amt} draw stack!`, "danger", "bonk", `Draw Stack: Absorbed +${amt} cards.`);
    }
    if (!room.winner) {
      room.turn = nextActiveIndex(room, room.turn, 1);
      scheduleBotTurn(room);
    }
    return { ok: true, room };
  }

  drawCards(room, playerIdx, 1);
  if (!room.winner) {
    pushEvent(room, `${player.name} drew 1 card`, "info", "draw", "Draw Rule: Drew 1 card and passed turn.");
    room.turn = nextActiveIndex(room, room.turn, 1);
    scheduleBotTurn(room);
  }
  return { ok: true, room };
}

function callLiar(room, challengerIdx) {
  if (room.modeId !== "liars") {
    return { ok: false, error: "LIAR challenges are only active in UNO Liars!" };
  }
  if (!room.lastPlay || room.lastPlay.challenged || room.lastPlay.playerIndex === challengerIdx) {
    return { ok: false, error: "No recent opponent move to challenge!" };
  }

  room.lastPlay.challenged = true;
  const accuser = room.players[challengerIdx];
  const targetIdx = room.lastPlay.playerIndex;
  const target = room.players[targetIdx];

  if (room.lastPlay.isBluff) {
    drawCards(room, targetIdx, 3);
    pushEvent(
      room,
      `CAUGHT! ${target.name} was bluffing and drew +3 cards!`,
      "glow",
      "liar",
      "LIAR Caught: Bluffing player penalized +3 cards!"
    );
  } else {
    drawCards(room, challengerIdx, 3);
    pushEvent(
      room,
      `FALSE ALARM! ${target.name} played honestly — ${accuser.name} drew +3!`,
      "danger",
      "liar",
      "False Accusation: Challenger penalized +3 cards!"
    );
  }

  scheduleBotTurn(room);
  return { ok: true, room };
}

function scheduleBotTurn(room) {
  clearRoomBotTimer(room);
  if (!room.started || room.winner) return;

  const current = room.players[room.turn];
  if (!current) return;

  if (current.eliminated) {
    room.turn = nextActiveIndex(room, room.turn, 1);
    broadcastRoom(room);
    scheduleBotTurn(room);
    return;
  }

  if (!current.isBot) return;

  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    if (!room.started || room.winner) return;
    const botIdx = room.turn;
    const bot = room.players[botIdx];
    if (!bot || !bot.isBot || bot.eliminated) return;

    const palette = room.isDark ? DARK_COLORS : LIGHT_COLORS;
    const legalCard = bot.hand.find((c) => isLegalStandardPlay(room, c));

    if (legalCard) {
      if (bot.hand.length === 2) bot.calledUno = true;
      const f = face(legalCard, room.isDark);
      const preferredColor = f.color === "wild"
        ? palette[Math.floor(Math.random() * palette.length)]
        : f.color;
      playCard(room, botIdx, legalCard.id, preferredColor, false);
      return;
    }

    // In UNO Liars, bots occasionally bluff when stuck!
    if (room.modeId === "liars" && room.pendingDraw === 0 && bot.hand.length > 0 && Math.random() < 0.45) {
      if (bot.hand.length === 2) bot.calledUno = true;
      const sneaky = bot.hand[Math.floor(Math.random() * bot.hand.length)];
      playCard(room, botIdx, sneaky.id, room.activeColor, true);
      return;
    }

    drawAction(room, botIdx);
  }, 750);
}

function sanitizeRoomForPlayer(room, playerId) {
  const meIdx = room.players.findIndex((p) => p.id === playerId);
  const me = meIdx !== -1 ? room.players[meIdx] : null;
  const myTurn = Boolean(room.started && !room.winner && me && !me.eliminated && room.turn === meIdx);
  const playableIds = myTurn && me.hand
    ? me.hand.filter((c) => isLegalStandardPlay(room, c)).map((c) => c.id)
    : [];

  const canChallengeLiar = Boolean(
    room.modeId === "liars" &&
    room.started &&
    !room.winner &&
    room.lastPlay &&
    !room.lastPlay.challenged &&
    room.lastPlay.playerIndex !== meIdx
  );

  return {
    code: room.code,
    version: room.version,
    appVersion: APP_VERSION,
    modeId: room.modeId,
    modeName: room.modeName,
    started: room.started,
    winner: room.winner,
    dir: room.dir,
    turn: room.turn,
    isDark: room.isDark,
    activeColor: room.activeColor,
    pendingDraw: room.pendingDraw,
    deckCount: room.deck.length,
    topCard: face(room.discard[room.discard.length - 1], room.isDark),
    canChallengeLiar,
    playableIds,
    hintCardId: playableIds[0] || null,
    lastEvent: room.lastEvent,
    log: room.log.slice(0, 14),
    players: room.players.map((p, idx) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      cardCount: p.hand.length,
      calledUno: p.calledUno,
      eliminated: p.eliminated,
      hasStar: Boolean(p.hasStar),
      isTurn: Boolean(room.started && !room.winner && room.turn === idx),
      hand: p.id === playerId
        ? p.hand.map((c) => ({
            id: c.id,
            face: face(c, room.isDark),
            altFace: face(c, !room.isDark)
          }))
        : undefined
    }))
  };
}

function getLeaderboard() {
  return Object.values(stats.accounts || {})
    .map((a) => ({
      username: String(a.username || "Player"),
      wins: Number(a.wins || 0),
      gamesPlayed: Number(a.gamesPlayed || 0),
      history: (a.history || []).slice(0, 8)
    }))
    .sort((a, b) => b.wins - a.wins || b.gamesPlayed - a.gamesPlayed)
    .slice(0, 15);
}

function getOpenRooms() {
  const now = Date.now();
  const list = [];
  for (const [code, r] of rooms.entries()) {
    if (now - r.lastActivity > 1000 * 60 * 90) {
      clearRoomBotTimer(r);
      rooms.delete(code);
      roomStreams.delete(code);
      continue;
    }
    list.push({
      code: r.code,
      modeName: r.modeName,
      playerCount: r.players.length,
      started: r.started
    });
  }
  return list.slice(0, 15);
}

/* ============================================================================
 * 4. ZERO-ESCAPE, XSS-SAFE CLIENT HTML BUILDER
 * ========================================================================== */

function buildClientHtml() {
  const clientConfigJson = JSON.stringify({
    version: APP_VERSION,
    modes: MODES,
    facts: UNO_FACTS,
    lightColors: LIGHT_COLORS,
    darkColors: DARK_COLORS
  });

  // Pure JS lines with NO nested backtick escaping traps
  const clientScript = [
    "(function () {",
    "  'use strict';",
    "  const CONFIG = " + clientConfigJson + ";",
    "  const BUILD_VERSION = CONFIG.version;",
    "  const MODES = CONFIG.modes;",
    "  const FACTS = CONFIG.facts;",
    "  const LIGHT_COLORS = CONFIG.lightColors;",
    "  const DARK_COLORS = CONFIG.darkColors;",
    "  const STORE_KEY = 'sedhai_bm_uno_' + BUILD_VERSION;",
    "  const ADJS = ['Sunny', 'Turbo', 'Cosmic', 'Royal', 'Zippy', 'Clever', 'Lucky', 'Mighty'];",
    "  const ANIMALS = ['Panda', 'Gecko', 'Fox', 'Otter', 'Falcon', 'Koala', 'Tiger', 'Dolphin'];",
    "",
    "  function el(tag, className, text) {",
    "    const node = document.createElement(tag);",
    "    if (className) node.className = className;",
    "    if (text !== undefined && text !== null) node.textContent = String(text);",
    "    return node;",
    "  }",
    "",
    "  function randNick() {",
    "    return ADJS[Math.floor(Math.random() * ADJS.length)] +",
    "      ANIMALS[Math.floor(Math.random() * ANIMALS.length)] +",
    "      Math.floor(10 + Math.random() * 89);",
    "  }",
    "",
    "  function freshProfile() {",
    "    return {",
    "      buildVersion: BUILD_VERSION,",
    "      nickname: randNick(),",
    "      accountUsername: '',",
    "      wins: 0,",
    "      gamesPlayed: 0,",
    "      history: [],",
    "      sound: true,",
    "      showRules: true",
    "    };",
    "  }",
    "",
    "  function loadProfile() {",
    "    try {",
    "      const parsed = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');",
    "      if (parsed.buildVersion !== BUILD_VERSION) return freshProfile();",
    "      return Object.assign(freshProfile(), parsed);",
    "    } catch (e) {",
    "      return freshProfile();",
    "    }",
    "  }",
    "",
    "  let profile = loadProfile();",
    "  function saveProfile() {",
    "    try { localStorage.setItem(STORE_KEY, JSON.stringify(profile)); } catch (e) {}",
    "    drawHeaderStats();",
    "  }",
    "",
    "  let session = { code: null, playerId: null };",
    "  let latestRoom = null;",
    "  let lastVersion = -1;",
    "  let lastEventId = null;",
    "  let recordedWinKey = null;",
    "  let pollId = null;",
    "  let sse = null;",
    "  let flipHandAll = false;",
    "  let highlightHint = false;",
    "  let bluffArmed = false;",
    "  let pendingWildCardId = null;",
    "  const flippedIds = new Set();",
    "  const flippedModeIds = new Set();",
    "  let factPos = 0;",
    "  let audioCtx = null;",
    "",
    "  function playTone(type) {",
    "    if (!profile.sound) return;",
    "    try {",
    "      const Ctx = window.AudioContext || window.webkitAudioContext;",
    "      if (!Ctx) return;",
    "      if (!audioCtx) audioCtx = new Ctx();",
    "      if (audioCtx.state === 'suspended') audioCtx.resume();",
    "      const now = audioCtx.currentTime;",
    "      const osc = audioCtx.createOscillator();",
    "      const gain = audioCtx.createGain();",
    "      osc.connect(gain);",
    "      gain.connect(audioCtx.destination);",
    "      if (type === 'fanfare') {",
    "        osc.type = 'triangle';",
    "        osc.frequency.setValueAtTime(440, now);",
    "        osc.frequency.setValueAtTime(554, now + 0.08);",
    "        osc.frequency.setValueAtTime(659, now + 0.16);",
    "        gain.gain.setValueAtTime(0.1, now);",
    "        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);",
    "        osc.start(now);",
    "        osc.stop(now + 0.33);",
    "        return;",
    "      }",
    "      osc.type = (type === 'bonk' || type === 'liar') ? 'sawtooth' : (type === 'flip' || type === 'boing') ? 'triangle' : 'sine';",
    "      const freq = type === 'bonk' ? 185 : type === 'liar' ? 150 : type === 'star' ? 580 : type === 'flip' ? 480 : 410;",
    "      osc.frequency.setValueAtTime(freq, now);",
    "      gain.gain.setValueAtTime(0.08, now);",
    "      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);",
    "      osc.start(now);",
    "      osc.stop(now + 0.19);",
    "    } catch (e) {}",
    "  }",
    "",
    "  function toast(msg) {",
    "    const t = document.getElementById('toast');",
    "    if (!t) return;",
    "    t.textContent = msg;",
    "    t.classList.add('show');",
    "    clearTimeout(t._timer);",
    "    t._timer = setTimeout(function () { t.classList.remove('show'); }, 2400);",
    "  }",
    "",
    "  function setPipMessage(prefix, text) {",
    "    const box = document.getElementById('pipText');",
    "    if (!box) return;",
    "    box.innerHTML = '';",
    "    const b = el('strong', null, prefix + ': ');",
    "    const s = el('span', null, text);",
    "    box.appendChild(b);",
    "    box.appendChild(s);",
    "  }",
    "",
    "  function drawHeaderStats() {",
    "    document.getElementById('nickInput').value = profile.nickname;",
    "    document.getElementById('winsVal').textContent = String(profile.wins);",
    "    document.getElementById('gamesVal').textContent = String(profile.gamesPlayed);",
    "    document.getElementById('soundBtn').textContent = profile.sound ? '🔊 Sound' : '🔇 Muted';",
    "    document.getElementById('rulesToggle').checked = profile.showRules !== false;",
    "    document.getElementById('accBadge').textContent = profile.accountUsername ? ('👤 ' + profile.accountUsername) : 'Local Save';",
    "    document.getElementById('factLine').textContent = '✨ ' + FACTS[factPos % FACTS.length];",
    "  }",
    "",
    "  /* ---- 3D ANIMATED GAME HUB FLIP CARDS ---- */",
    "  function renderModeCards() {",
    "    const grid = document.getElementById('modeCards');",
    "    if (!grid) return;",
    "    grid.innerHTML = '';",
    "",
    "    MODES.forEach(function (m) {",
    "      const isFlipped = flippedModeIds.has(m.id);",
    "      const scene = el('div', 'game-flip');",
    "      const inner = el('div', 'game-flip-inner' + (isFlipped ? ' flipped' : ''));",
    "",
    "      /* Front Side */",
    "      const front = el('div', 'game-side m-' + m.id);",
    "      const fTop = el('div');",
    "      const fHead = el('div', 'card-top-row');",
    "      fHead.appendChild(el('span', 'pill', m.tag));",
    "      const badgeWrap = el('div', 'mode-emblem', m.badge || '🃏');",
    "      fHead.appendChild(badgeWrap);",
    "      fTop.appendChild(fHead);",
    "      fTop.appendChild(el('h3', 'mode-title', m.name));",
    "      fTop.appendChild(el('p', 'mode-desc', m.desc));",
    "",
    "      const fActions = el('div', 'card-btn-row');",
    "      const btnRules = el('button', 'secondary', '↻ Flip Rules');",
    "      btnRules.type = 'button';",
    "      btnRules.addEventListener('click', function (ev) {",
    "        ev.stopPropagation();",
    "        flippedModeIds.add(m.id);",
    "        playTone('flip');",
    "        inner.classList.add('flipped');",
    "      });",
    "      const btnPlay = el('button', 'play-btn', '▶ Play Now');",
    "      btnPlay.type = 'button';",
    "      btnPlay.addEventListener('click', function (ev) {",
    "        ev.stopPropagation();",
    "        launchMode(m.id);",
    "      });",
    "      fActions.appendChild(btnRules);",
    "      fActions.appendChild(btnPlay);",
    "      front.appendChild(fTop);",
    "      front.appendChild(fActions);",
    "      front.addEventListener('click', function () {",
    "        flippedModeIds.add(m.id);",
    "        playTone('flip');",
    "        inner.classList.add('flipped');",
    "      });",
    "",
    "      /* Back Side */",
    "      const back = el('div', 'game-side game-back');",
    "      const bTop = el('div');",
    "      bTop.appendChild(el('div', 'back-title', m.badge + ' ' + m.name + ' — Rules'));",
    "      bTop.appendChild(el('p', 'back-fact', '💡 ' + m.fact));",
    "      const ul = el('ul', 'back-rules');",
    "      (m.rules || []).forEach(function (ruleText) {",
    "        ul.appendChild(el('li', null, ruleText));",
    "      });",
    "      bTop.appendChild(ul);",
    "",
    "      const bActions = el('div', 'card-btn-row');",
    "      const btnFront = el('button', 'secondary', '↺ Flip Front');",
    "      btnFront.type = 'button';",
    "      btnFront.addEventListener('click', function (ev) {",
    "        ev.stopPropagation();",
    "        flippedModeIds.delete(m.id);",
    "        playTone('flip');",
    "        inner.classList.remove('flipped');",
    "      });",
    "      const btnPlayBack = el('button', 'play-btn', '▶ Play Now');",
    "      btnPlayBack.type = 'button';",
    "      btnPlayBack.addEventListener('click', function (ev) {",
    "        ev.stopPropagation();",
    "        launchMode(m.id);",
    "      });",
    "      bActions.appendChild(btnFront);",
    "      bActions.appendChild(btnPlayBack);",
    "      back.appendChild(bTop);",
    "      back.appendChild(bActions);",
    "      back.addEventListener('click', function () {",
    "        flippedModeIds.delete(m.id);",
    "        playTone('flip');",
    "        inner.classList.remove('flipped');",
    "      });",
    "",
    "      inner.appendChild(front);",
    "      inner.appendChild(back);",
    "      scene.appendChild(inner);",
    "      grid.appendChild(scene);",
    "    });",
    "  }",
    "",
    "  function renderLists(leaderboard, openRooms) {",
    "    const lbBox = document.getElementById('leaderBox');",
    "    lbBox.innerHTML = '';",
    "    if (leaderboard && leaderboard.length) {",
    "      leaderboard.forEach(function (r, idx) {",
    "        const row = el('div', 'row');",
    "        const left = el('span');",
    "        left.appendChild(el('strong', null, '#' + (idx + 1) + ' ' + r.username));",
    "        left.appendChild(el('span', 'muted-inline', ' (' + r.gamesPlayed + 'g)'));",
    "        const right = el('strong', 'mint-text', r.wins + 'W');",
    "        row.appendChild(left);",
    "        row.appendChild(right);",
    "        lbBox.appendChild(row);",
    "      });",
    "    } else {",
    "      lbBox.appendChild(el('div', 'empty-note', 'Sign in via Account to rank on the global board.'));",
    "    }",
    "",
    "    const histBox = document.getElementById('histBox');",
    "    histBox.innerHTML = '';",
    "    const targetUser = (profile.accountUsername || profile.nickname || '').toLowerCase();",
    "    const acc = (leaderboard || []).find(function (r) { return r.username.toLowerCase() === targetUser; });",
    "    const hist = (acc && acc.history && acc.history.length) ? acc.history : profile.history;",
    "    if (hist && hist.length) {",
    "      hist.slice(0, 6).forEach(function (h) {",
    "        const row = el('div', 'row');",
    "        row.appendChild(el('span', null, h.modeName + ' • Winner: ' + h.winner));",
    "        row.appendChild(el('span', 'pill', h.won ? '🏆 WON' : 'PLAYED'));",
    "        histBox.appendChild(row);",
    "      });",
    "    } else {",
    "      histBox.appendChild(el('div', 'empty-note', 'Play any game card above to log your matches.'));",
    "    }",
    "",
    "    const roomsBox = document.getElementById('roomsBox');",
    "    roomsBox.innerHTML = '';",
    "    if (openRooms && openRooms.length) {",
    "      openRooms.forEach(function (r) {",
    "        const row = el('div', 'row');",
    "        row.appendChild(el('span', null, r.code + ' • ' + r.modeName + ' (' + r.playerCount + 'p)'));",
    "        const jBtn = el('button', 'secondary sm-btn', 'Join');",
    "        jBtn.type = 'button';",
    "        jBtn.addEventListener('click', function () { joinCode(r.code); });",
    "        row.appendChild(jBtn);",
    "        roomsBox.appendChild(row);",
    "      });",
    "    } else {",
    "      roomsBox.appendChild(el('div', 'empty-note', 'No open lobbies yet — tap Play Now to host!'));",
    "    }",
    "  }",
    "",
    "  async function postJson(url, payload) {",
    "    const r = await fetch(url, {",
    "      method: 'POST',",
    "      headers: { 'Content-Type': 'application/json' },",
    "      body: JSON.stringify(payload || {})",
    "    });",
    "    return r.json();",
    "  }",
    "",
    "  async function syncHub() {",
    "    renderModeCards();",
    "    try {",
    "      const r = await fetch('/api/bootstrap?_=' + Date.now());",
    "      const d = await r.json();",
    "      if (d && d.ok) renderLists(d.leaderboard, d.openRooms);",
    "    } catch (e) {}",
    "  }",
    "",
    "  /* ---- LOCAL OFFLINE FALLBACK ENGINE ---- */",
    "  function makeLocalCard() {",
    "    const vals = ['1','2','3','4','5','6','7','8','9','skip','reverse','draw2','wild'];",
    "    const c = LIGHT_COLORS[Math.floor(Math.random() * LIGHT_COLORS.length)];",
    "    const dc = DARK_COLORS[Math.floor(Math.random() * DARK_COLORS.length)];",
    "    const v = vals[Math.floor(Math.random() * vals.length)];",
    "    return {",
    "      id: Math.random().toString(36).slice(2, 10),",
    "      face: { color: v === 'wild' ? 'wild' : c, value: v },",
    "      altFace: { color: v === 'wild' ? 'wild' : dc, value: v === 'draw2' ? 'draw5' : v }",
    "    };",
    "  }",
    "",
    "  function buildLocalFallbackRoom(modeId, nick) {",
    "    const mode = MODES.find(function (m) { return m.id === modeId; }) || MODES[0];",
    "    const hand = Array.from({ length: 7 }, makeLocalCard);",
    "    return {",
    "      code: 'LOCAL',",
    "      version: 1,",
    "      modeId: mode.id,",
    "      modeName: mode.name,",
    "      started: true,",
    "      winner: null,",
    "      dir: 1,",
    "      pendingDraw: 0,",
    "      deckCount: 68,",
    "      isDark: false,",
    "      activeColor: 'red',",
    "      topCard: { color: 'red', value: '7' },",
    "      canChallengeLiar: false,",
    "      playableIds: hand.map(function (x) { return x.id; }),",
    "      hintCardId: hand[0].id,",
    "      lastEvent: { id: 'local_init', text: 'Offline Table Ready — tap any card!', ruleTriggered: 'Offline Practice Mode' },",
    "      log: ['Offline Practice Table — ' + mode.name],",
    "      players: [",
    "        { id: 'me', name: nick, isBot: false, cardCount: hand.length, calledUno: false, isTurn: true, hand: hand },",
    "        { id: 'bot1', name: 'Pip Bot', isBot: true, cardCount: 7, calledUno: false, isTurn: false }",
    "      ]",
    "    };",
    "  }",
    "",
    "  async function launchMode(modeId) {",
    "    const nick = (document.getElementById('nickInput').value || profile.nickname || randNick()).trim();",
    "    profile.nickname = nick;",
    "    saveProfile();",
    "    try {",
    "      const created = await postJson('/api/rooms/create', { name: nick, modeId: modeId });",
    "      if (created && created.ok && created.room) {",
    "        session = { code: created.room.code, playerId: created.playerId };",
    "        const started = await postJson('/api/rooms/' + created.room.code + '/start', { playerId: created.playerId });",
    "        openTable((started && started.ok && started.room) ? started.room : created.room);",
    "        return;",
    "      }",
    "    } catch (e) {}",
    "    session = { code: 'LOCAL', playerId: 'me' };",
    "    openTable(buildLocalFallbackRoom(modeId, nick));",
    "  }",
    "",
    "  async function joinCode(rawCode) {",
    "    const clean = String(rawCode || '').trim().toUpperCase();",
    "    if (!clean) return toast('Enter a 5-character room code');",
    "    const nick = (document.getElementById('nickInput').value || profile.nickname || randNick()).trim();",
    "    profile.nickname = nick;",
    "    saveProfile();",
    "    try {",
    "      const out = await postJson('/api/rooms/join', { name: nick, code: clean });",
    "      if (out && out.ok && out.room) {",
    "        session = { code: out.room.code, playerId: out.playerId };",
    "        openTable(out.room);",
    "        return;",
    "      }",
    "      toast((out && out.error) || 'Room not found');",
    "    } catch (e) {",
    "      toast('Could not connect to room');",
    "    }",
    "  }",
    "",
    "  function closeRealtime() {",
    "    clearInterval(pollId);",
    "    pollId = null;",
    "    if (sse) {",
    "      try { sse.close(); } catch (e) {}",
    "      sse = null;",
    "    }",
    "  }",
    "",
    "  function connectRealtime() {",
    "    closeRealtime();",
    "    if (!session.code || session.code === 'LOCAL') return;",
    "    if (window.EventSource) {",
    "      try {",
    "        sse = new EventSource('/api/rooms/' + session.code + '/stream?playerId=' + encodeURIComponent(session.playerId));",
    "        sse.onmessage = function (ev) {",
    "          try {",
    "            const d = JSON.parse(ev.data);",
    "            if (d && d.ok && d.room && d.room.version !== lastVersion) {",
    "              drawTable(d.room, false);",
    "            }",
    "          } catch (e) {}",
    "        };",
    "      } catch (e) {}",
    "    }",
    "    /* Lightweight fallback poll in case proxy buffers SSE */",
    "    pollId = setInterval(async function () {",
    "      if (!session.code || session.code === 'LOCAL') return;",
    "      try {",
    "        const r = await fetch('/api/rooms/' + session.code + '?playerId=' + encodeURIComponent(session.playerId) + '&_=' + Date.now());",
    "        const d = await r.json();",
    "        if (d && d.ok && d.room && d.room.version !== lastVersion) drawTable(d.room, false);",
    "      } catch (e) {}",
    "    }, 1800);",
    "  }",
    "",
    "  function formatCardSymbol(val) {",
    "    const map = {",
    "      skip: '⊘ SKIP',",
    "      skip_all: '⊘ ALL',",
    "      reverse: '⇄ REV',",
    "      draw2: '+2',",
    "      draw5: '+5',",
    "      wild: 'WILD',",
    "      wild4: 'W +4',",
    "      wild5: 'W +5',",
    "      wild6: 'W +6',",
    "      wild10: 'W +10',",
    "      wild_flip: 'W FLIP',",
    "      flip: '🌓 FLIP',",
    "      wonder_surge: '⚡ +2',",
    "      miracle_swap: '⇄ SWAP',",
    "      star: '★ STAR',",
    "      bowser: '🔥 +2',",
    "      blooper: '🦑 +2'",
    "    };",
    "    return map[val] || String(val || '').toUpperCase();",
    "  }",
    "",
    "  function makeCardEl(f, altFace, isPlayable, canFlip, cardId, fanAngle, onClick) {",
    "    const flipped = Boolean(cardId && (flipHandAll || flippedIds.has(cardId)));",
    "    const wrap = el('div', 'card-wrap' + (isPlayable ? ' playable' : ''));",
    "    if (fanAngle) wrap.style.setProperty('--fan-angle', fanAngle + 'deg');",
    "",
    "    const card3d = el('div', 'card-3d' + (flipped ? ' flipped' : ''));",
    "    const front = el('div', 'card-face front c-' + (f.color || 'wild'));",
    "",
    "    const topBar = el('div', 'card-corner-top');",
    "    topBar.appendChild(el('span', null, formatCardSymbol(f.value)));",
    "    if (canFlip && cardId) {",
    "      const fb = el('button', 'mini-flip', '↻');",
    "      fb.type = 'button';",
    "      fb.title = 'Flip 3D Card';",
    "      fb.addEventListener('click', function (ev) {",
    "        ev.stopPropagation();",
    "        if (flippedIds.has(cardId)) flippedIds.delete(cardId);",
    "        else flippedIds.add(cardId);",
    "        playTone('flip');",
    "        drawTable(latestRoom, true);",
    "      });",
    "      topBar.appendChild(fb);",
    "    }",
    "    front.appendChild(topBar);",
    "    front.appendChild(el('div', 'card-center-gem', formatCardSymbol(f.value)));",
    "    front.appendChild(el('div', 'card-corner-bot', String(f.color || 'wild').toUpperCase()));",
    "    if (onClick) front.addEventListener('click', onClick);",
    "    card3d.appendChild(front);",
    "",
    "    const backData = altFace || { color: 'wild', value: 'BM' };",
    "    const back = el('div', 'card-face back c-' + (backData.color || 'wild'));",
    "    const bTop = el('div', 'card-corner-top');",
    "    bTop.appendChild(el('span', null, formatCardSymbol(backData.value)));",
    "    if (canFlip && cardId) {",
    "      const bb = el('button', 'mini-flip', '↺');",
    "      bb.type = 'button';",
    "      bb.addEventListener('click', function (ev) {",
    "        ev.stopPropagation();",
    "        flippedIds.delete(cardId);",
    "        flipHandAll = false;",
    "        playTone('flip');",
    "        drawTable(latestRoom, true);",
    "      });",
    "      bTop.appendChild(bb);",
    "    }",
    "    back.appendChild(bTop);",
    "    back.appendChild(el('div', 'card-center-gem', '✦ ' + formatCardSymbol(backData.value)));",
    "    back.appendChild(el('div', 'card-corner-bot', 'ALT SIDE'));",
    "    if (onClick) back.addEventListener('click', onClick);",
    "    card3d.appendChild(back);",
    "",
    "    wrap.appendChild(card3d);",
    "    return wrap;",
    "  }",
    "",
    "  /* ---- WILD COLOR PICKER MODAL ---- */",
    "  function promptWildColor(cardId) {",
    "    pendingWildCardId = cardId;",
    "    const palette = (latestRoom && latestRoom.isDark) ? DARK_COLORS : LIGHT_COLORS;",
    "    const box = document.getElementById('colorChoices');",
    "    box.innerHTML = '';",
    "    palette.forEach(function (col) {",
    "      const btn = el('button', 'color-choice-btn c-' + col, col.toUpperCase());",
    "      btn.type = 'button';",
    "      btn.addEventListener('click', function () {",
    "        const cid = pendingWildCardId;",
    "        pendingWildCardId = null;",
    "        document.getElementById('colorModal').classList.remove('open');",
    "        if (cid) submitCardPlay(cid, col);",
    "      });",
    "      box.appendChild(btn);",
    "    });",
    "    document.getElementById('colorModal').classList.add('open');",
    "  }",
    "",
    "  function playLocalFallbackCard(cardId, chosenColor) {",
    "    if (!latestRoom) return;",
    "    const me = latestRoom.players.find(function (p) { return p.id === 'me'; });",
    "    const bot = latestRoom.players.find(function (p) { return p.id === 'bot1'; });",
    "    if (!me) return;",
    "    const idx = me.hand.findIndex(function (c) { return c.id === cardId; });",
    "    if (idx === -1) return;",
    "    const played = me.hand.splice(idx, 1)[0];",
    "    me.cardCount = me.hand.length;",
    "    latestRoom.topCard = played.face;",
    "    latestRoom.activeColor = played.face.color === 'wild' ? (chosenColor || 'red') : played.face.color;",
    "    if (me.hand.length === 0) {",
    "      latestRoom.winner = me.name;",
    "      latestRoom.lastEvent = { id: String(Date.now()), text: me.name + ' wins!', sound: 'fanfare', ruleTriggered: '0 Cards Remaining!' };",
    "    } else {",
    "      if (bot && bot.cardCount > 1) bot.cardCount -= 1;",
    "      latestRoom.lastEvent = { id: String(Date.now()), text: me.name + ' played ' + formatCardSymbol(played.face.value), sound: 'play', ruleTriggered: 'Active color: ' + latestRoom.activeColor.toUpperCase() };",
    "    }",
    "    latestRoom.playableIds = me.hand.map(function (x) { return x.id; });",
    "    latestRoom.version += 1;",
    "    drawTable(latestRoom, true);",
    "  }",
    "",
    "  async function submitCardPlay(cardId, chosenColor) {",
    "    if (!latestRoom) return;",
    "    highlightHint = false;",
    "    document.getElementById('hintStrip').style.display = 'none';",
    "    if (session.code === 'LOCAL') {",
    "      playLocalFallbackCard(cardId, chosenColor);",
    "      return;",
    "    }",
    "    try {",
    "      const useBluff = Boolean(latestRoom.modeId === 'liars' && bluffArmed);",
    "      const out = await postJson('/api/rooms/' + latestRoom.code + '/play', {",
    "        playerId: session.playerId,",
    "        cardId: cardId,",
    "        chosenColor: chosenColor || latestRoom.activeColor,",
    "        bluff: useBluff",
    "      });",
    "      if (!out || !out.ok) {",
    "        playTone('bonk');",
    "        toast((out && out.error) || 'Cannot play that card');",
    "      } else {",
    "        bluffArmed = false;",
    "        flippedIds.delete(cardId);",
    "        drawTable(out.room, true);",
    "      }",
    "    } catch (e) {",
    "      toast('Network hiccup — retry move');",
    "    }",
    "  }",
    "",
    "  function openTable(room) {",
    "    flipHandAll = false;",
    "    highlightHint = false;",
    "    bluffArmed = false;",
    "    recordedWinKey = null;",
    "    flippedIds.clear();",
    "    lastVersion = -1;",
    "    document.getElementById('hintStrip').style.display = 'none';",
    "    document.getElementById('hubView').style.display = 'none';",
    "    document.getElementById('tableView').style.display = 'block';",
    "    drawTable(room, true);",
    "    connectRealtime();",
    "  }",
    "",
    "  function drawTable(room, force) {",
    "    if (!room) return;",
    "    if (!force && room.version === lastVersion) return;",
    "    lastVersion = room.version;",
    "    latestRoom = room;",
    "",
    "    document.body.classList.toggle('dark-side', Boolean(room.isDark));",
    "    document.getElementById('tableTitle').textContent = room.modeName + ' • ' + room.code;",
    "    const colorBadge = document.getElementById('colorVal');",
    "    colorBadge.textContent = String(room.activeColor || '').toUpperCase();",
    "    colorBadge.className = 'pill active-color-pill c-' + (room.activeColor || 'wild');",
    "",
    "    document.getElementById('sideVal').textContent = room.isDark ? '🌙 DARK SIDE' : '☀️ LIGHT SIDE';",
    "    document.getElementById('dirVal').textContent = room.dir === 1 ? '↻ CW' : '↺ CCW';",
    "    document.getElementById('deckCountLabel').textContent = (room.deckCount || 40) + ' left';",
    "",
    "    const stackBadge = document.getElementById('stackBadge');",
    "    if (room.pendingDraw > 0) {",
    "      stackBadge.style.display = 'inline-flex';",
    "      stackBadge.textContent = '🔥 STACK +' + room.pendingDraw;",
    "    } else {",
    "      stackBadge.style.display = 'none';",
    "    }",
    "",
    "    const me = (room.players || []).find(function (p) { return p.id === session.playerId; });",
    "    const myTurn = Boolean(room.started && !room.winner && me && me.isTurn);",
    "    const turnEl = document.getElementById('turnStatus');",
    "    turnEl.textContent = room.winner ? ('🏆 ' + room.winner + ' Won!') : (myTurn ? '🟢 YOUR TURN' : '⏳ Opponent Turn...');",
    "    turnEl.style.color = myTurn ? 'var(--mint)' : 'var(--gold)';",
    "",
    "    document.getElementById('liarBtn').style.display = room.canChallengeLiar ? 'inline-flex' : 'none';",
    "    const bluffBtn = document.getElementById('bluffToggleBtn');",
    "    if (room.modeId === 'liars') {",
    "      bluffBtn.style.display = 'inline-flex';",
    "      bluffBtn.className = bluffArmed ? 'danger' : 'secondary';",
    "      bluffBtn.textContent = bluffArmed ? '🎭 Bluff: ON' : '🎭 Bluff: OFF';",
    "    } else {",
    "      bluffBtn.style.display = 'none';",
    "    }",
    "",
    "    const ruleStrip = document.getElementById('ruleStrip');",
    "    if (profile.showRules !== false && room.lastEvent && room.lastEvent.ruleTriggered) {",
    "      ruleStrip.style.display = 'flex';",
    "      ruleStrip.textContent = '📘 ' + room.lastEvent.ruleTriggered;",
    "    } else {",
    "      ruleStrip.style.display = 'none';",
    "    }",
    "",
    "    const winBanner = document.getElementById('winBanner');",
    "    if (room.winner) {",
    "      winBanner.style.display = 'flex';",
    "      winBanner.textContent = '🏆 ' + room.winner + ' wins the round! Tap ▶ Deal to play again.';",
    "      const winKey = room.code + ':' + room.winner + ':' + room.version;",
    "      if (recordedWinKey !== room.code + ':' + room.winner) {",
    "        recordedWinKey = room.code + ':' + room.winner;",
    "        const won = Boolean(me && room.winner === me.name);",
    "        profile.gamesPlayed += 1;",
    "        if (won) profile.wins += 1;",
    "        profile.history = [{ modeName: room.modeName, winner: room.winner, won: won }].concat(profile.history).slice(0, 20);",
    "        saveProfile();",
    "      }",
    "    } else {",
    "      winBanner.style.display = 'none';",
    "    }",
    "",
    "    if (room.lastEvent && room.lastEvent.id !== lastEventId) {",
    "      lastEventId = room.lastEvent.id;",
    "      toast(room.lastEvent.text);",
    "      setPipMessage('Pip', room.lastEvent.text);",
    "      playTone(room.lastEvent.sound || 'play');",
    "    }",
    "",
    "    /* Seats */",
    "    const seatsRow = document.getElementById('seatsRow');",
    "    seatsRow.innerHTML = '';",
    "    (room.players || []).forEach(function (p) {",
    "      const seat = el('div', 'seat' + (p.isTurn ? ' active' : '') + (p.eliminated ? ' ko' : ''));",
    "      const titleRow = el('div', 'seat-top');",
    "      titleRow.appendChild(el('strong', null, p.name));",
    "      if (p.isBot) titleRow.appendChild(el('span', 'pill', 'BOT'));",
    "      seat.appendChild(titleRow);",
    "",
    "      const fan = el('div', 'mini-fan');",
    "      const count = Math.min(Math.max(p.cardCount, 0), 6);",
    "      for (let i = 0; i < count; i++) {",
    "        const mc = el('div', 'mini-card');",
    "        mc.style.transform = 'rotate(' + ((i - (count - 1) / 2) * 8) + 'deg)';",
    "        fan.appendChild(mc);",
    "      }",
    "      seat.appendChild(fan);",
    "",
    "      const badges = el('div', 'seat-badges');",
    "      badges.appendChild(el('span', 'pill', p.eliminated ? '💀 KO' : (p.cardCount + ' cards')));",
    "      if (p.hasStar) badges.appendChild(el('span', 'pill gold-pill', '★ STAR'));",
    "      if (p.calledUno) badges.appendChild(el('span', 'pill gold-pill', 'UNO!'));",
    "      seat.appendChild(badges);",
    "      seatsRow.appendChild(seat);",
    "    });",
    "",
    "    /* Discard */",
    "    const discardSlot = document.getElementById('discardSlot');",
    "    discardSlot.innerHTML = '';",
    "    if (room.topCard) {",
    "      discardSlot.appendChild(makeCardEl(room.topCard, null, false, false, null, 0, null));",
    "    }",
    "",
    "    /* Player Fanned Hand */",
    "    const handRow = document.getElementById('handRow');",
    "    handRow.innerHTML = '';",
    "    const playableSet = new Set(room.playableIds || []);",
    "    const hand = (me && me.hand) ? me.hand : [];",
    "    const mid = (hand.length - 1) / 2;",
    "",
    "    hand.forEach(function (c, idx) {",
    "      const canPlayNow = playableSet.has(c.id) || (myTurn && room.modeId === 'liars' && bluffArmed) || (highlightHint && room.hintCardId === c.id);",
    "      const angle = hand.length > 1 ? ((idx - mid) / Math.max(mid, 1)) * 6 : 0;",
    "      const cardNode = makeCardEl(c.face, c.altFace, canPlayNow, true, c.id, angle, function () {",
    "        const isWild = c.face.color === 'wild';",
    "        const useBluff = Boolean(room.modeId === 'liars' && bluffArmed && !playableSet.has(c.id));",
    "        if (isWild || useBluff) {",
    "          promptWildColor(c.id);",
    "        } else {",
    "          submitCardPlay(c.id, null);",
    "        }",
    "      });",
    "      handRow.appendChild(cardNode);",
    "    });",
    "",
    "    /* Room Log */",
    "    const logList = document.getElementById('logList');",
    "    logList.innerHTML = '';",
    "    (room.log || []).forEach(function (entry) {",
    "      const r = el('div', 'row');",
    "      r.appendChild(el('span', null, entry));",
    "      logList.appendChild(r);",
    "    });",
    "  }",
    "",
    "  /* ---- EVENT LISTENERS ---- */",
    "  document.getElementById('nickInput').addEventListener('change', function (e) {",
    "    profile.nickname = (e.target.value || '').trim().slice(0, 18) || randNick();",
    "    saveProfile();",
    "  });",
    "  document.getElementById('randNickBtn').addEventListener('click', function () {",
    "    profile.nickname = randNick();",
    "    saveProfile();",
    "    playTone('pop');",
    "  });",
    "  document.getElementById('resetBtn').addEventListener('click', function () {",
    "    closeRealtime();",
    "    try { localStorage.clear(); sessionStorage.clear(); } catch (e) {}",
    "    const fresh = freshProfile();",
    "    try { localStorage.setItem(STORE_KEY, JSON.stringify(fresh)); } catch (e) {}",
    "    const next = new URL(window.location.href);",
    "    next.searchParams.delete('room');",
    "    next.searchParams.set('r', String(Date.now()));",
    "    window.location.replace(next.toString());",
    "  });",
    "  document.getElementById('soundBtn').addEventListener('click', function () {",
    "    profile.sound = !profile.sound;",
    "    saveProfile();",
    "    if (profile.sound) playTone('play');",
    "  });",
    "  document.getElementById('rulesToggle').addEventListener('change', function (e) {",
    "    profile.showRules = e.target.checked;",
    "    saveProfile();",
    "    if (latestRoom) drawTable(latestRoom, true);",
    "  });",
    "  document.getElementById('flipHandBtn').addEventListener('click', function () {",
    "    flipHandAll = !flipHandAll;",
    "    flippedIds.clear();",
    "    playTone('flip');",
    "    if (latestRoom) drawTable(latestRoom, true);",
    "  });",
    "  document.getElementById('bluffToggleBtn').addEventListener('click', function () {",
    "    bluffArmed = !bluffArmed;",
    "    playTone('flip');",
    "    if (latestRoom) drawTable(latestRoom, true);",
    "  });",
    "  document.getElementById('joinCodeBtn').addEventListener('click', function () {",
    "    joinCode(document.getElementById('joinCodeInput').value);",
    "  });",
    "  document.getElementById('hubBtn').addEventListener('click', function () {",
    "    closeRealtime();",
    "    session = { code: null, playerId: null };",
    "    latestRoom = null;",
    "    document.body.classList.remove('dark-side');",
    "    document.getElementById('tableView').style.display = 'none';",
    "    document.getElementById('hubView').style.display = 'block';",
    "    syncHub();",
    "  });",
    "  document.getElementById('backHubBtn').addEventListener('click', function () {",
    "    document.getElementById('hubBtn').click();",
    "  });",
    "  document.getElementById('pipBtn').addEventListener('click', function () {",
    "    factPos += 1;",
    "    drawHeaderStats();",
    "    setPipMessage('Pip Fact', FACTS[factPos % FACTS.length]);",
    "    playTone('flip');",
    "  });",
    "",
    "  document.getElementById('hintBtn').addEventListener('click', function () {",
    "    if (!latestRoom) return;",
    "    const m = MODES.find(function (x) { return x.id === latestRoom.modeId; });",
    "    const strip = document.getElementById('hintStrip');",
    "    strip.style.display = 'flex';",
    "    if (latestRoom.hintCardId) {",
    "      highlightHint = true;",
    "      strip.textContent = '💡 Hint: Glowing green card can be played right now! ' + ((m && m.hint) || '');",
    "      drawTable(latestRoom, true);",
    "    } else {",
    "      highlightHint = false;",
    "      strip.textContent = '💡 Hint: No matching card — tap the Draw Deck! ' + ((m && m.hint) || '');",
    "    }",
    "  });",
    "",
    "  document.getElementById('qrBtn').addEventListener('click', function () {",
    "    const url = window.location.origin + '/?room=' + encodeURIComponent(session.code || '');",
    "    document.getElementById('modalCode').textContent = session.code || 'LOCAL';",
    "    document.getElementById('shareUrl').textContent = url;",
    "    document.getElementById('qrModal').classList.add('open');",
    "  });",
    "  document.getElementById('copyInviteBtn').addEventListener('click', function () {",
    "    const url = document.getElementById('shareUrl').textContent;",
    "    if (navigator.clipboard && url) {",
    "      navigator.clipboard.writeText(url).then(function () { toast('Invite link copied!'); }).catch(function () {});",
    "    }",
    "  });",
    "  document.getElementById('closeQrBtn').addEventListener('click', function () {",
    "    document.getElementById('qrModal').classList.remove('open');",
    "  });",
    "  document.getElementById('cancelColorBtn').addEventListener('click', function () {",
    "    pendingWildCardId = null;",
    "    document.getElementById('colorModal').classList.remove('open');",
    "  });",
    "",
    "  document.getElementById('accountBtn').addEventListener('click', function () {",
    "    document.getElementById('accUser').value = profile.accountUsername || profile.nickname;",
    "    document.getElementById('accPin').value = '';",
    "    document.getElementById('accModal').classList.add('open');",
    "  });",
    "  document.getElementById('closeAccBtn').addEventListener('click', function () {",
    "    document.getElementById('accModal').classList.remove('open');",
    "  });",
    "  document.getElementById('saveAccBtn').addEventListener('click', async function () {",
    "    const username = (document.getElementById('accUser').value || '').trim();",
    "    const pin = document.getElementById('accPin').value;",
    "    if (!username) return toast('Enter a username');",
    "    try {",
    "      const out = await postJson('/api/accounts', { username: username, pin: pin });",
    "      if (out && out.ok) {",
    "        profile.accountUsername = out.account.username;",
    "        profile.nickname = out.account.username;",
    "        saveProfile();",
    "        document.getElementById('accModal').classList.remove('open');",
    "        toast('Signed in as ' + out.account.username);",
    "        syncHub();",
    "      } else {",
    "        toast((out && out.error) || 'Could not save account');",
    "      }",
    "    } catch (e) {",
    "      toast('Account request failed');",
    "    }",
    "  });",
    "",
    "  async function triggerDraw() {",
    "    if (!latestRoom) return;",
    "    if (session.code === 'LOCAL') {",
    "      const me = latestRoom.players.find(function (p) { return p.id === 'me'; });",
    "      if (me) {",
    "        me.hand.push(makeLocalCard());",
    "        me.cardCount = me.hand.length;",
    "        latestRoom.playableIds = me.hand.map(function (x) { return x.id; });",
    "        latestRoom.version += 1;",
    "        playTone('play');",
    "        drawTable(latestRoom, true);",
    "      }",
    "      return;",
    "    }",
    "    const o = await postJson('/api/rooms/' + session.code + '/draw', { playerId: session.playerId });",
    "    if (!o || !o.ok) { playTone('bonk'); toast((o && o.error) || 'Cannot draw'); }",
    "    else drawTable(o.room, true);",
    "  }",
    "",
    "  document.getElementById('drawBtn').addEventListener('click', triggerDraw);",
    "  document.getElementById('deckPileBtn').addEventListener('click', triggerDraw);",
    "",
    "  document.getElementById('botBtn').addEventListener('click', async function () {",
    "    if (session.code === 'LOCAL' && latestRoom) {",
    "      latestRoom.players.push({ id: 'bot' + Date.now(), name: 'Bot ' + latestRoom.players.length, isBot: true, cardCount: 7, calledUno: false, isTurn: false });",
    "      latestRoom.version += 1;",
    "      drawTable(latestRoom, true);",
    "      return;",
    "    }",
    "    const o = await postJson('/api/rooms/' + session.code + '/bot', { playerId: session.playerId });",
    "    if (o && o.ok) drawTable(o.room, true);",
    "  });",
    "  document.getElementById('dealBtn').addEventListener('click', async function () {",
    "    flipHandAll = false;",
    "    highlightHint = false;",
    "    bluffArmed = false;",
    "    recordedWinKey = null;",
    "    flippedIds.clear();",
    "    if (session.code === 'LOCAL' && latestRoom) {",
    "      openTable(buildLocalFallbackRoom(latestRoom.modeId, profile.nickname));",
    "      return;",
    "    }",
    "    const o = await postJson('/api/rooms/' + session.code + '/start', { playerId: session.playerId });",
    "    if (o && o.ok) drawTable(o.room, true);",
    "  });",
    "  document.getElementById('unoBtn').addEventListener('click', async function () {",
    "    playTone('star');",
    "    if (session.code === 'LOCAL' && latestRoom) {",
    "      const me = latestRoom.players.find(function (p) { return p.id === 'me'; });",
    "      if (me) { me.calledUno = true; toast('UNO! Safe at 1 card!'); drawTable(latestRoom, true); }",
    "      return;",
    "    }",
    "    const o = await postJson('/api/rooms/' + session.code + '/uno', { playerId: session.playerId });",
    "    if (o && o.ok) drawTable(o.room, true);",
    "  });",
    "  document.getElementById('liarBtn').addEventListener('click', async function () {",
    "    const o = await postJson('/api/rooms/' + session.code + '/liar', { playerId: session.playerId });",
    "    if (!o || !o.ok) { playTone('bonk'); toast((o && o.error) || 'Cannot challenge'); }",
    "    else drawTable(o.room, true);",
    "  });",
    "",
    "  /* ---- INITIAL BOOT & ?room= AUTO-JOIN ---- */",
    "  drawHeaderStats();",
    "  syncHub();",
    "  try {",
    "    const params = new URLSearchParams(window.location.search);",
    "    const inviteRoom = params.get('room');",
    "    if (inviteRoom) {",
    "      document.getElementById('joinCodeInput').value = inviteRoom.toUpperCase();",
    "      joinCode(inviteRoom);",
    "    }",
    "  } catch (e) {}",
    "})();"
  ].join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Sedhai Games — BM UNO (${APP_VERSION})</title>
  <link rel="icon" type="image/svg+xml" href="/assets/icon.svg" />
  <link rel="alternate icon" type="image/png" href="/assets/logo.png" />
  <style>
    :root {
      --surface: rgba(17, 25, 44, 0.92);
      --border: rgba(255, 255, 255, 0.15);
      --text: #f8fafc;
      --muted: #94a3b8;
      --gold: #fbbf24;
      --mint: #34d399;
      --sky: #38bdf8;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh;
      font-family: ui-rounded, system-ui, -apple-system, sans-serif;
      color: var(--text);
      background:
        radial-gradient(circle at 14% 10%, rgba(56, 189, 248, 0.2), transparent 42%),
        radial-gradient(circle at 86% 12%, rgba(251, 191, 36, 0.18), transparent 44%),
        linear-gradient(160deg, #0b1325 0%, #060a13 100%);
      overflow-x: hidden;
    }
    body.dark-side {
      background:
        radial-gradient(circle at 50% 0%, rgba(192, 132, 252, 0.28), transparent 52%),
        linear-gradient(160deg, #160929 0%, #07030e 100%);
    }
    header {
      position: sticky; top: 0; z-index: 25; backdrop-filter: blur(14px);
      background: rgba(8, 13, 24, 0.88); border-bottom: 1px solid var(--border);
      padding: 11px 16px; display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 9px; font-size: 18px; font-weight: 900; color: var(--gold); flex-wrap: wrap; }
    .brand img { height: 30px; width: 30px; border-radius: 8px; object-fit: cover; }
    .pill {
      display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 999px;
      font-size: 11px; font-weight: 800; background: rgba(255,255,255,0.1); border: 1px solid var(--border);
    }
    .gold-pill { color: var(--gold); border-color: rgba(251,191,36,0.5); }
    .mint-text { color: var(--mint); }
    .muted-inline { color: var(--muted); font-size: 12px; }
    .empty-note { font-size: 12px; color: var(--muted); padding: 6px 0; }

    .container { max-width: 1180px; margin: 0 auto; padding: 16px; }
    .panel {
      background: var(--surface); border: 1px solid var(--border); border-radius: 22px; padding: 18px;
      box-shadow: 0 18px 42px rgba(0,0,0,0.42);
    }
    input, select, button {
      font: inherit; border-radius: 12px; border: 1px solid var(--border);
      padding: 9px 13px; background: rgba(10, 16, 28, 0.95); color: var(--text);
      transition: transform 0.15s ease, filter 0.15s ease, box-shadow 0.15s ease;
    }
    button { cursor: pointer; font-weight: 800; font-size: 13px; background: var(--gold); color: #0f172a; border: none; }
    button:hover { transform: translateY(-1px); filter: brightness(1.07); }
    button.play-btn { background: linear-gradient(135deg, #34d399, #10b981); color: #042419; box-shadow: 0 6px 16px rgba(16,185,129,0.3); }
    button.secondary { background: rgba(30, 41, 59, 0.92); color: var(--text); border: 1px solid var(--border); }
    button.warn { background: #f59e0b; color: #111827; }
    button.danger { background: #ef4444; color: #fff; }
    button.hint-btn { background: var(--sky); color: #082f49; }
    button.sm-btn { padding: 4px 10px; font-size: 11px; }

    .bar {
      display: flex; gap: 8px; align-items: center; flex-wrap: wrap;
      margin-bottom: 16px; padding: 12px 14px; border-radius: 18px;
      background: rgba(15, 23, 42, 0.84); border: 1px solid var(--border);
    }
    .join-row { display: flex; gap: 8px; align-items: center; }

    /* 3D Animated Game Hub Flip Cards */
    .cards-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(255px, 1fr));
      gap: 18px; margin-top: 18px;
    }
    .game-flip { height: 265px; perspective: 1100px; cursor: pointer; }
    .game-flip-inner {
      position: relative; width: 100%; height: 100%;
      transform-style: preserve-3d; -webkit-transform-style: preserve-3d;
      transition: transform 0.62s cubic-bezier(0.22, 1, 0.36, 1);
    }
    @media (hover: hover) {
      .game-flip:hover .game-flip-inner:not(.flipped) { transform: translateY(-6px) rotateY(8deg); }
    }
    .game-flip-inner.flipped { transform: rotateY(180deg); }
    .game-side {
      position: absolute; inset: 0;
      backface-visibility: hidden; -webkit-backface-visibility: hidden;
      border-radius: 20px; padding: 18px; border: 2px solid rgba(255,255,255,0.24);
      display: flex; flex-direction: column; justify-content: space-between;
      box-shadow: 0 14px 30px rgba(0,0,0,0.38);
    }
    .game-back {
      transform: rotateY(180deg);
      background: linear-gradient(160deg, #1b2946, #0d1424);
      overflow-y: auto;
    }
    .card-top-row { display: flex; justify-content: space-between; align-items: center; }
    .mode-emblem {
      width: 40px; height: 40px; border-radius: 12px; display: flex; align-items: center; justify-content: center;
      font-size: 21px; background: rgba(0,0,0,0.25); border: 1px solid rgba(255,255,255,0.22);
    }
    .mode-title { margin: 12px 0 6px; font-size: 21px; font-weight: 900; }
    .mode-desc { margin: 0; font-size: 13px; line-height: 1.4; opacity: 0.95; }
    .card-btn-row { display: flex; gap: 8px; margin-top: 10px; }
    .card-btn-row button { flex: 1; }
    .back-title { color: var(--gold); font-weight: 900; font-size: 15px; }
    .back-fact { font-size: 12px; color: #bae6fd; margin: 6px 0; line-height: 1.35; }
    .back-rules { margin: 4px 0 0 16px; padding: 0; font-size: 12px; line-height: 1.42; color: #e2e8f0; }

    .m-wonder { background: linear-gradient(145deg, #4f46e5, #9333ea); }
    .m-liars { background: linear-gradient(145deg, #e11d48, #be123c); }
    .m-flip { background: linear-gradient(145deg, #0284c7, #38bdf8); color: #041521; }
    .m-flip .pill { background: rgba(4,21,33,0.18); color: #041521; border-color: rgba(4,21,33,0.28); }
    .m-original { background: linear-gradient(145deg, #059669, #34d399); color: #042218; }
    .m-original .pill { background: rgba(4,34,24,0.16); color: #042218; border-color: rgba(4,34,24,0.28); }
    .m-super_mario { background: linear-gradient(145deg, #dc2626, #d97706); }
    .m-no_mercy { background: linear-gradient(145deg, #7c3aed, #db2777); }

    /* Table View & Felt Arena */
    .table-box {
      margin: 14px 0; padding: 20px 14px; border-radius: 24px;
      background: radial-gradient(ellipse at center, rgba(16,185,129,0.24), rgba(8,16,24,0.96));
      border: 1px solid rgba(52,211,153,0.34);
    }
    .seats { display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; margin-bottom: 18px; }
    .seat {
      background: rgba(12, 19, 34, 0.92); border: 1px solid var(--border); border-radius: 16px;
      padding: 10px 14px; min-width: 142px; text-align: center; transition: transform 0.2s ease, border-color 0.2s ease;
    }
    .seat.active { border-color: var(--mint); transform: translateY(-3px); box-shadow: 0 0 18px rgba(52,211,153,0.3); }
    .seat.ko { opacity: 0.48; }
    .seat-top { display: flex; justify-content: center; align-items: center; gap: 6px; font-size: 13px; }
    .seat-badges { margin-top: 6px; display: flex; gap: 4px; justify-content: center; flex-wrap: wrap; }
    .mini-fan { display: flex; justify-content: center; height: 24px; margin-top: 6px; }
    .mini-card {
      width: 16px; height: 23px; border-radius: 4px;
      background: linear-gradient(145deg, #ef4444, #991b1b);
      border: 1px solid rgba(255,255,255,0.7); margin-left: -6px;
    }
    .mini-card:first-child { margin-left: 0; }

    .center-row { display: flex; justify-content: center; align-items: center; gap: 22px; flex-wrap: wrap; }
    .pile-col { display: flex; flex-direction: column; align-items: center; gap: 5px; }
    .pile-label { font-size: 11px; font-weight: 800; color: var(--muted); text-transform: uppercase; letter-spacing: 0.5px; }

    .deck-pile {
      width: 88px; height: 124px; border-radius: 14px; cursor: pointer;
      background: linear-gradient(145deg, #1e293b, #0f172a);
      border: 2px solid var(--gold); color: var(--gold);
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
      font-weight: 900; box-shadow: -4px 4px 0 rgba(251,191,36,0.28), 0 10px 20px rgba(0,0,0,0.4);
    }
    .deck-pile:hover { transform: translateY(-4px) scale(1.02); }

    /* Interactive 3D Playing Cards */
    .card-wrap {
      width: 88px; height: 124px; perspective: 780px;
      transform: rotate(var(--fan-angle, 0deg));
      transition: transform 0.18s ease;
    }
    .card-wrap:hover { transform: translateY(-10px) rotate(0deg) scale(1.04); z-index: 5; }
    .card-3d {
      position: relative; width: 100%; height: 100%;
      transform-style: preserve-3d; -webkit-transform-style: preserve-3d;
      transition: transform 0.4s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .card-3d.flipped { transform: rotateY(180deg); }
    .card-face {
      position: absolute; inset: 0;
      backface-visibility: hidden; -webkit-backface-visibility: hidden;
      border-radius: 14px; padding: 8px;
      display: flex; flex-direction: column; justify-content: space-between;
      font-weight: 900; border: 2px solid rgba(255,255,255,0.88);
      cursor: pointer; user-select: none; box-shadow: 0 8px 18px rgba(0,0,0,0.35);
    }
    .card-face.back { transform: rotateY(180deg); }
    .card-wrap.playable .card-face.front {
      border-color: var(--mint);
      box-shadow: 0 0 0 2px rgba(52,211,153,0.45), 0 0 18px rgba(52,211,153,0.75);
    }
    .card-corner-top { display: flex; justify-content: space-between; align-items: center; font-size: 11px; }
    .card-center-gem { text-align: center; font-size: 16px; letter-spacing: 0.5px; }
    .card-corner-bot { text-align: right; font-size: 9px; opacity: 0.9; }
    .mini-flip {
      padding: 1px 5px; font-size: 10px; border-radius: 6px;
      background: rgba(15,23,42,0.8); color: #fff; border: 1px solid rgba(255,255,255,0.4);
    }

    .c-red { background: linear-gradient(155deg, #f43f5e, #be123c); color: #fff; }
    .c-yellow { background: linear-gradient(155deg, #fde047, #eab308); color: #111827; }
    .c-green { background: linear-gradient(155deg, #34d399, #059669); color: #fff; }
    .c-blue { background: linear-gradient(155deg, #60a5fa, #2563eb); color: #fff; }
    .c-pink { background: linear-gradient(155deg, #f472b6, #db2777); color: #fff; }
    .c-teal { background: linear-gradient(155deg, #2dd4bf, #0d9488); color: #fff; }
    .c-orange { background: linear-gradient(155deg, #fb923c, #ea580c); color: #111827; }
    .c-purple { background: linear-gradient(155deg, #c084fc, #7e22ce); color: #fff; }
    .c-wild { background: linear-gradient(135deg, #1e293b, #475569); color: var(--gold); border-color: var(--gold); }
    .active-color-pill { font-size: 11px; padding: 3px 10px; border-width: 1px; }

    .hand-fan {
      display: flex; justify-content: center; align-items: flex-end; flex-wrap: wrap;
      gap: 6px; padding: 18px 8px 8px; min-height: 148px;
    }

    /* Color Picker Modal Grid */
    .color-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 14px 0; }
    .color-choice-btn { padding: 16px; font-size: 14px; font-weight: 900; border-radius: 14px; border: 2px solid rgba(255,255,255,0.8); }

    .pip-helper {
      position: fixed; left: 14px; bottom: 14px; z-index: 30;
      display: flex; align-items: flex-end; gap: 8px; max-width: 310px;
    }
    .pip-btn {
      width: 44px; height: 44px; border-radius: 50%; padding: 0; overflow: hidden;
      border: 2px solid var(--gold); background: #0f172a; flex-shrink: 0;
    }
    .pip-btn img { width: 100%; height: 100%; object-fit: cover; }
    .pip-msg {
      background: rgba(15, 23, 42, 0.96); border: 1px solid rgba(56,189,248,0.45);
      border-radius: 14px; padding: 8px 12px; font-size: 12px; line-height: 1.35;
    }

    .three-col { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 14px; margin-top: 16px; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--border); font-size: 13px; }
    footer {
      max-width: 1180px; margin: 14px auto 80px; padding: 0 16px;
      display: flex; justify-content: space-between; font-size: 12px; color: var(--muted);
    }
    .modal {
      position: fixed; inset: 0; z-index: 45; display: none; align-items: center; justify-content: center;
      background: rgba(2,6,12,0.76); backdrop-filter: blur(5px); padding: 16px;
    }
    .modal.open { display: flex; }
    .modal-box {
      width: 100%; max-width: 380px; background: var(--surface); border: 1px solid var(--border);
      border-radius: 20px; padding: 20px; text-align: center;
    }
    .toast {
      position: fixed; right: 16px; bottom: 16px; z-index: 50;
      padding: 10px 15px; border-radius: 13px; font-weight: 800; font-size: 13px;
      background: #0f172a; border: 1px solid var(--gold); opacity: 0; transition: opacity 0.2s ease; pointer-events: none;
    }
    .toast.show { opacity: 1; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <img src="/assets/icon.svg" alt="BM Logo" />
      <span>Sedhai Games</span>
      <span class="pill">BM UNO</span>
      <span class="pill gold-pill">${APP_VERSION}</span>
    </div>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <label style="display:flex;align-items:center;gap:4px;font-size:12px;color:var(--muted);cursor:pointer">
        <input id="rulesToggle" type="checkbox" checked />
        <span>Live Rules</span>
      </label>
      <button id="soundBtn" type="button" class="secondary" style="padding:7px 10px;font-size:12px">🔊 Sound</button>
      <button id="accountBtn" type="button" class="secondary" style="padding:7px 10px;font-size:12px">👤 Account</button>
      <button id="hubBtn" type="button" class="secondary" style="padding:7px 10px;font-size:12px">🃏 Games</button>
    </div>
  </header>

  <div class="container">
    <div class="bar">
      <span style="font-size:12px;color:var(--muted)">Player:</span>
      <input id="nickInput" aria-label="Nickname" style="width:155px;max-width:100%;font-weight:800" />
      <button id="randNickBtn" type="button" class="secondary">🎲 Random</button>
      <button id="resetBtn" type="button" class="secondary">♻ Hard Reset</button>
      <span id="accBadge" class="pill">Local Save</span>
      <span style="margin-left:auto;font-size:12px;color:var(--muted)">
        Wins: <strong id="winsVal" style="color:var(--mint)">0</strong> • Games: <strong id="gamesVal" style="color:var(--gold)">0</strong>
      </span>
    </div>

    <!-- HUB VIEW -->
    <div id="hubView">
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <h2 style="margin:0;color:var(--gold)">Choose a Game Mode (Tap Card to Flip 3D Rules)</h2>
            <div id="factLine" style="font-size:12px;color:#bae6fd;margin-top:4px"></div>
          </div>
          <div class="join-row">
            <input id="joinCodeInput" placeholder="CODE" maxlength="6" style="width:105px;text-transform:uppercase;font-weight:800;text-align:center" />
            <button id="joinCodeBtn" type="button" class="secondary">Join Room</button>
          </div>
        </div>
        <div id="modeCards" class="cards-grid"></div>
      </div>

      <div class="three-col">
        <div class="panel">
          <h3 style="margin:0 0 8px 0">🏆 Leaderboard</h3>
          <div id="leaderBox"></div>
        </div>
        <div class="panel">
          <h3 style="margin:0 0 8px 0">📜 Recent Matches</h3>
          <div id="histBox"></div>
        </div>
        <div class="panel">
          <h3 style="margin:0 0 8px 0">🌐 Active Rooms</h3>
          <div id="roomsBox"></div>
        </div>
      </div>
    </div>

    <!-- TABLE VIEW -->
    <div id="tableView" style="display:none">
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div>
            <h2 id="tableTitle" style="margin:0">Table</h2>
            <div style="margin-top:6px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--muted)">
              <span>Color:</span>
              <span id="colorVal" class="pill active-color-pill">RED</span>
              <span id="sideVal" class="pill">☀️ LIGHT SIDE</span>
              <span id="dirVal" class="pill">↻ CW</span>
              <span id="stackBadge" class="pill" style="display:none;color:#fecaca;border-color:#ef4444;background:rgba(239,68,68,0.2)"></span>
              <strong id="turnStatus" style="margin-left:4px"></strong>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button id="flipHandBtn" type="button" class="secondary">↻ Flip Hand</button>
            <button id="qrBtn" type="button" class="secondary">🔗 Invite</button>
            <button id="botBtn" type="button" class="secondary">+ Bot</button>
            <button id="dealBtn" type="button" class="play-btn">▶ Deal</button>
            <button id="backHubBtn" type="button" class="secondary">← Games</button>
          </div>
        </div>

        <div id="ruleStrip" class="row" style="display:none;background:rgba(251,191,36,0.12);border-radius:10px;padding:8px 12px;margin-top:10px;border-bottom:none"></div>
        <div id="hintStrip" class="row" style="display:none;background:rgba(52,211,153,0.14);border-radius:10px;padding:8px 12px;margin-top:8px;border-bottom:none"></div>

        <div class="table-box">
          <div id="seatsRow" class="seats"></div>
          <div class="center-row">
            <div class="pile-col">
              <span class="pile-label">Draw Deck</span>
              <button id="deckPileBtn" type="button" class="deck-pile" title="Tap to Draw Card">
                <span style="font-size:20px">🃏</span>
                <span>BM UNO</span>
                <span id="deckCountLabel" style="font-size:10px;color:var(--muted)">60 left</span>
              </button>
            </div>

            <div class="pile-col">
              <span class="pile-label">Discard</span>
              <div id="discardSlot"></div>
            </div>

            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;max-width:340px">
              <button id="drawBtn" type="button" class="secondary">Draw</button>
              <button id="hintBtn" type="button" class="hint-btn">💡 Hint</button>
              <button id="unoBtn" type="button" class="warn">UNO!</button>
              <button id="bluffToggleBtn" type="button" class="secondary" style="display:none">🎭 Bluff: OFF</button>
              <button id="liarBtn" type="button" class="danger" style="display:none">🚨 LIAR!</button>
            </div>
          </div>

          <div id="winBanner" style="display:none;margin-top:14px;padding:11px 15px;border-radius:14px;background:rgba(52,211,153,0.2);border:1px solid var(--mint);font-weight:900;justify-content:center"></div>
        </div>

        <h3 style="margin:6px 0 0 0">Your Hand <span style="font-size:12px;font-weight:500;color:var(--muted)">(green glow = playable • tap ↻ to flip 3D)</span></h3>
        <div id="handRow" class="hand-fan"></div>
      </div>

      <div class="panel" style="margin-top:14px">
        <h3 style="margin:0 0 8px 0">Table Action Log</h3>
        <div id="logList"></div>
      </div>
    </div>
  </div>

  <footer>
    <span>Sedhai Games • BM UNO <strong>${APP_VERSION}</strong></span>
    <span>Real-Time SSE • LAN & HTTPS Ready</span>
  </footer>

  <div class="pip-helper">
    <button id="pipBtn" type="button" class="pip-btn" title="Tap Pip for an UNO tip!">
      <img src="/assets/icon.svg" alt="Pip" />
    </button>
    <div id="pipText" class="pip-msg"><strong>Pip:</strong> Tap any game card to flip its 3D rules, or tap Play Now!</div>
  </div>

  <!-- WILD COLOR PICKER MODAL -->
  <div id="colorModal" class="modal">
    <div class="modal-box">
      <h3 style="margin-top:0;color:var(--gold)">Choose Active Color</h3>
      <div id="colorChoices" class="color-grid"></div>
      <button id="cancelColorBtn" type="button" class="secondary" style="width:100%">Cancel</button>
    </div>
  </div>

  <!-- ACCOUNT MODAL -->
  <div id="accModal" class="modal">
    <div class="modal-box" style="text-align:left">
      <h3 style="margin-top:0">Player Account</h3>
      <p style="font-size:12px;color:var(--muted)">Progress saves locally automatically. Sign in to record wins on the server leaderboard.</p>
      <div style="display:flex;flex-direction:column;gap:10px">
        <input id="accUser" placeholder="Username" maxlength="18" />
        <input id="accPin" type="password" placeholder="Optional PIN" maxlength="24" />
        <button id="saveAccBtn" type="button">Save / Sign In</button>
        <button id="closeAccBtn" type="button" class="secondary">Close</button>
      </div>
    </div>
  </div>

  <!-- INVITE MODAL -->
  <div id="qrModal" class="modal">
    <div class="modal-box">
      <h3 style="margin-top:0">Invite Friends</h3>
      <p style="font-size:13px;color:var(--muted)">Room Code: <strong id="modalCode" style="color:var(--gold);font-size:18px"></strong></p>
      <div id="shareUrl" style="font-size:12px;color:var(--sky);word-break:break-all;margin:12px 0;padding:10px;border-radius:10px;background:rgba(0,0,0,0.3)"></div>
      <div style="display:flex;gap:8px">
        <button id="copyInviteBtn" type="button" class="play-btn" style="flex:1">Copy Link</button>
        <button id="closeQrBtn" type="button" class="secondary" style="flex:1">Close</button>
      </div>
    </div>
  </div>

  <div id="toast" class="toast"></div>
  <script>${clientScript}</script>
</body>
</html>`;
}

const CACHED_CLIENT_HTML = buildClientHtml();

/* ============================================================================
 * 5. HTTP SERVER, SMART LAN/HTTPS REDIRECT, SSE & ASSETS
 * ========================================================================== */

function isHttpsRequest(req) {
  if (req.socket && req.socket.encrypted) return true;
  const xfProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (xfProto === "https") return true;
  const cfVisitor = String(req.headers["cf-visitor"] || "");
  if (cfVisitor.includes('"scheme":"https"')) return true;
  return false;
}

function isLocalOrLanHost(hostHeader) {
  const hostname = String(hostHeader || "").split(":")[0].trim().toLowerCase();
  if (!hostname) return true;
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") return true;
  if (hostname.endsWith(".local") || !hostname.includes(".")) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(hostname)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(hostname)) return true;
  return false;
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let bytes = 0;
    req.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      raw += chunk.toString("utf8");
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(raw || "{}"));
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(payload));
}

function serveAssetOrDefaultSvg(res, fileNames) {
  for (const name of fileNames) {
    const full = path.join(ASSETS_DIR, name);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        const ext = path.extname(name).toLowerCase();
        const type = ext === ".svg" ? "image/svg+xml" : "image/png";
        res.writeHead(200, {
          "Content-Type": type,
          "Cache-Control": "public, max-age=300"
        });
        fs.createReadStream(full).pipe(res);
        return;
      }
    } catch {}
  }
  res.writeHead(200, {
    "Content-Type": "image/svg+xml; charset=utf-8",
    "Cache-Control": "public, max-age=300"
  });
  res.end(DEFAULT_ICON_SVG);
}

const server = http.createServer(async (req, res) => {
  const hostHeader = String(req.headers.host || "localhost");

  if (req.url === "/health") {
    return sendJson(res, 200, { ok: true, version: APP_VERSION });
  }

  // Enforce HTTPS auto-redirect on public domains while allowing local Umbrel LAN access
  if (!isHttpsRequest(req) && !isLocalOrLanHost(hostHeader)) {
    res.writeHead(301, {
      Location: `https://${hostHeader}${req.url || "/"}`,
      "Cache-Control": "no-store"
    });
    return res.end();
  }

  const url = new URL(req.url || "/", `http://${hostHeader}`);

  // Icon & Logo routes with built-in BM SVG fallback
  if (req.method === "GET" && url.pathname === "/assets/icon.svg") {
    return serveAssetOrDefaultSvg(res, ["icon.svg"]);
  }
  if (req.method === "GET" && url.pathname === "/assets/icon.png") {
    return serveAssetOrDefaultSvg(res, ["icon.png", "logo.png", "icon.svg"]);
  }
  if (req.method === "GET" && url.pathname === "/assets/logo.png") {
    return serveAssetOrDefaultSvg(res, ["logo.png", "icon.png", "icon.svg"]);
  }
  if (req.method === "GET" && url.pathname === "/favicon.ico") {
    return serveAssetOrDefaultSvg(res, ["icon.png", "logo.png", "icon.svg"]);
  }

  if (req.method === "GET" && url.pathname === "/api/bootstrap") {
    return sendJson(res, 200, {
      ok: true,
      appVersion: APP_VERSION,
      modes: MODES,
      facts: UNO_FACTS,
      leaderboard: getLeaderboard(),
      openRooms: getOpenRooms()
    });
  }

  if (req.method === "POST" && url.pathname === "/api/accounts") {
    let body;
    try {
      body = await parseBody(req);
    } catch {
      return sendJson(res, 413, { ok: false, error: "Request too large." });
    }
    const username = String(body.username || "").trim().replace(/\s+/g, " ").slice(0, 18);
    if (!username) return sendJson(res, 400, { ok: false, error: "Username required." });
    const key = username.toLowerCase();
    const pinHash = hashPin(body.pin || "");

    if (!stats.accounts[key]) {
      stats.accounts[key] = { username, pinHash, wins: 0, losses: 0, gamesPlayed: 0, history: [] };
      scheduleSaveState();
    } else if (stats.accounts[key].pinHash && stats.accounts[key].pinHash !== pinHash) {
      return sendJson(res, 403, { ok: false, error: "Incorrect PIN for this account." });
    }

    const safeAcc = {
      username: stats.accounts[key].username,
      wins: stats.accounts[key].wins,
      losses: stats.accounts[key].losses,
      gamesPlayed: stats.accounts[key].gamesPlayed,
      history: (stats.accounts[key].history || []).slice(0, 15)
    };
    return sendJson(res, 200, { ok: true, account: safeAcc });
  }

  if (req.method === "POST" && url.pathname === "/api/rooms/create") {
    let body;
    try {
      body = await parseBody(req);
    } catch {
      return sendJson(res, 413, { ok: false, error: "Request too large." });
    }
    const room = createRoom(body.name, body.modeId);
    const hostPlayer = room.players[0];
    return sendJson(res, 200, {
      ok: true,
      playerId: hostPlayer.id,
      room: sanitizeRoomForPlayer(room, hostPlayer.id)
    });
  }

  if (req.method === "POST" && url.pathname === "/api/rooms/join") {
    let body;
    try {
      body = await parseBody(req);
    } catch {
      return sendJson(res, 413, { ok: false, error: "Request too large." });
    }
    const room = rooms.get(String(body.code || "").trim().toUpperCase());
    if (!room) return sendJson(res, 404, { ok: false, error: "Room not found." });
    const player = addPlayer(room, body.name, false);
    return sendJson(res, 200, {
      ok: true,
      playerId: player.id,
      room: sanitizeRoomForPlayer(room, player.id)
    });
  }

  // Real-time Server-Sent Events stream
  const streamMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/stream$/);
  if (req.method === "GET" && streamMatch) {
    const code = streamMatch[1];
    const room = rooms.get(code);
    if (!room) return sendJson(res, 404, { ok: false, error: "Room not found." });

    const playerId = String(url.searchParams.get("playerId") || "");
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });

    const client = { res, playerId };
    if (!roomStreams.has(code)) roomStreams.set(code, new Set());
    roomStreams.get(code).add(client);

    res.write(`data: ${JSON.stringify({ ok: true, room: sanitizeRoomForPlayer(room, playerId) })}\n\n`);

    const heartbeat = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(heartbeat);
      }
    }, 20000);

    req.on("close", () => {
      clearInterval(heartbeat);
      const set = roomStreams.get(code);
      if (set) {
        set.delete(client);
        if (set.size === 0) roomStreams.delete(code);
      }
    });
    return;
  }

  const roomMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)(?:\/(bot|start|play|draw|uno|liar))?$/);
  if (roomMatch) {
    const code = roomMatch[1];
    const action = roomMatch[2];
    const room = rooms.get(code);
    if (!room) return sendJson(res, 404, { ok: false, error: "Room not found." });

    if (req.method === "GET" && !action) {
      return sendJson(res, 200, {
        ok: true,
        room: sanitizeRoomForPlayer(room, url.searchParams.get("playerId"))
      });
    }

    if (req.method === "POST") {
      let body;
      try {
        body = await parseBody(req);
      } catch {
        return sendJson(res, 413, { ok: false, error: "Request too large." });
      }
      const playerId = body.playerId;
      const pIdx = room.players.findIndex((p) => p.id === playerId);

      if (action === "bot") {
        if (room.players.length >= 6) return sendJson(res, 400, { ok: false, error: "Table is full (max 6 seats)." });
        addPlayer(room, null, true);
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
      }
      if (action === "start") {
        startGame(room);
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
      }
      if (action === "play") {
        const r = playCard(room, pIdx, body.cardId, body.chosenColor, Boolean(body.bluff));
        return sendJson(res, r.ok ? 200 : 400, r.ok ? { ok: true, room: sanitizeRoomForPlayer(room, playerId) } : r);
      }
      if (action === "draw") {
        const r = drawAction(room, pIdx);
        return sendJson(res, r.ok ? 200 : 400, r.ok ? { ok: true, room: sanitizeRoomForPlayer(room, playerId) } : r);
      }
      if (action === "uno") {
        if (room.players[pIdx] && !room.players[pIdx].eliminated) {
          room.players[pIdx].calledUno = true;
          pushEvent(room, `${room.players[pIdx].name} shouted UNO!`, "glow", "star", "UNO Safe: Protected from the 1-card penalty.");
        }
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
      }
      if (action === "liar") {
        const r = callLiar(room, pIdx);
        return sendJson(res, r.ok ? 200 : 400, r.ok ? { ok: true, room: sanitizeRoomForPlayer(room, playerId) } : r);
      }
    }
  }

  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store, max-age=0"
  };
  if (!isLocalOrLanHost(hostHeader)) {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }
  res.writeHead(200, headers);
  res.end(CACHED_CLIENT_HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Games BM UNO (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});
