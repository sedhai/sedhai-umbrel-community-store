const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v2.3.0";
const PORT = Number(process.env.PORT || 3840);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = path.join(__dirname, "assets");
const STATE_FILE = path.join(DATA_DIR, "state.json");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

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
  } catch {}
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
      acc.gamesPlayed += 1;
      if (won) acc.wins += 1;
      else acc.losses += 1;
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

const UNO_FACTS = [
  "UNO started in 1971 when Merle Robbins played it with his family around their kitchen table.",
  "Calling UNO! when dropping to one card keeps everyone alert right down to the final play.",
  "Flip-style decks switch between bright and bold sides so a single card changes the whole mood.",
  "Calling LIAR! at the right moment turns a risky bluff into a +3 card penalty."
];

const MODES = [
  {
    id: "wonder",
    name: "UNO Wonder",
    tag: "Magic Twists",
    image: "/assets/logo.png",
    fact: "Wonder cards bring surprise draws and hand swaps every round.",
    desc: "Wonder Surge draws, Miracle Swaps, and dual-sided 3D flip cards.",
    rules: [
      "Wonder Surge sends +2 cards to the next player; Miracle Swap trades hands.",
      "Click ↻ on any card in your hand to flip it in 3D.",
      "Match color, value, or play a Wild card."
    ],
    hint: "Use Miracle Swap when your hand is big and a rival has fewer cards."
  },
  {
    id: "liars",
    name: "UNO Liars",
    tag: "Bluff & Catch",
    image: "/assets/icon.png",
    fact: "Challenge with LIAR! whenever a player rushes a move or looks like they bluffed.",
    desc: "Play bold moves and click LIAR! to challenge opponents.",
    rules: [
      "Click LIAR! after an opponent plays to challenge their move.",
      "Caught bluffers draw +3 cards; false LIAR! calls cost the accuser +3 cards."
    ],
    hint: "Watch opponents right after they draw cards."
  },
  {
    id: "flip",
    name: "UNO Flip!",
    tag: "Light & Dark",
    image: "/assets/logo.png",
    fact: "Switching sides changes active colors and action penalties across the table.",
    desc: "Toggle between Light Side and Dark Side with bigger penalties.",
    rules: [
      "Flip cards switch between Light Side and Dark Side.",
      "Dark Side adds Pink, Teal, Orange, and Purple faces."
    ],
    hint: "Check the active side badge before playing."
  },
  {
    id: "original",
    name: "Original UNO",
    tag: "Classic Fun",
    image: "/assets/icon.png",
    fact: "Classic UNO is quick to learn and great for groups of any size.",
    desc: "Classic UNO with Skip, Reverse, +2, Wild, and Wild +4.",
    rules: [
      "Match color, value, or play a Wild card.",
      "Click UNO! when down to 1 card to avoid a +2 penalty."
    ],
    hint: "Match the active color first and keep Wild +4 cards in reserve."
  }
];

const LIGHT_COLORS = ["red", "yellow", "green", "blue"];
const DARK_COLORS = ["pink", "teal", "orange", "purple"];
const VALUES = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "skip", "reverse", "draw2"];
const rooms = new Map();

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
  if (Math.random() < 0.14) {
    const isPlus4 = Math.random() < 0.45;
    return {
      id,
      color: "wild",
      value: isPlus4 ? "wild4" : "wild",
      darkColor: "wild",
      darkValue: isPlus4 ? "wild5" : "wild_flip"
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

function nextIndex(room, steps = 1) {
  const n = room.players.length;
  return (((room.turn + steps * room.dir) % n) + n) % n;
}

function pushEvent(room, text, tone = "info", sound = "play", ruleTriggered = null) {
  room.version += 1;
  room.lastActivity = Date.now();
  room.log.unshift(text);
  if (room.log.length > 25) room.log.length = 25;
  room.lastEvent = {
    id: crypto.randomUUID().slice(0, 8),
    text,
    tone,
    sound,
    ruleTriggered
  };
}

function drawCards(room, playerIdx, count) {
  const p = room.players[playerIdx];
  const actual = Math.max(1, count);
  for (let i = 0; i < actual; i++) {
    if (room.deck.length < 4) {
      for (let k = 0; k < 40; k++) room.deck.push(makeCard(room.modeId));
    }
    p.hand.push(room.deck.pop());
  }
  if (p.hand.length > 1) p.calledUno = false;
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
    dir: 1,
    turn: 0,
    isDark: false,
    activeColor: LIGHT_COLORS[Math.floor(Math.random() * LIGHT_COLORS.length)],
    pendingDraw: 0,
    lastPlay: null,
    lastEvent: null,
    deck: [],
    discard: [],
    players: [],
    log: [`Room ${code} opened — ${modeObj.name}`]
  };
  for (let i = 0; i < 80; i++) room.deck.push(makeCard(validMode));
  room.discard.push(makeCard(validMode));
  const topFace = face(room.discard[0], false);
  room.activeColor = topFace.color === "wild" ? "red" : topFace.color;
  addPlayer(room, hostName || "Player 1", false);
  rooms.set(code, room);
  return room;
}

function addPlayer(room, name, isBot = false) {
  const cleanName = (name || (isBot ? `Bot ${room.players.length + 1}` : `Player ${room.players.length + 1}`)).slice(0, 18);
  const existingIdx = !isBot ? room.players.findIndex((p) => !p.isBot && p.name.toLowerCase() === cleanName.toLowerCase()) : -1;
  if (existingIdx !== -1) {
    room.version += 1;
    room.lastActivity = Date.now();
    return room.players[existingIdx];
  }
  const player = {
    id: crypto.randomUUID().slice(0, 8),
    name: cleanName,
    isBot,
    hand: [],
    calledUno: false,
    eliminated: false
  };
  for (let i = 0; i < 7; i++) player.hand.push(makeCard(room.modeId));
  room.players.push(player);
  pushEvent(room, `${player.name} joined the table`, "info", "pop");
  return player;
}

function startGame(room) {
  if (room.players.length < 2) addPlayer(room, "Pip Bot", true);
  room.started = true;
  room.winner = null;
  room.pendingDraw = 0;
  room.lastPlay = null;
  room.turn = 0;
  room.dir = 1;
  pushEvent(room, "Match started — play a matching card!", "glow", "fanfare", "Match Rule: Match color, value, or play a Wild.");
  runBotTurns(room);
}

function canPlay(room, card, claimedColor, claimedValue) {
  if (room.modeId === "liars") return true;
  const top = face(room.discard[room.discard.length - 1], room.isDark);
  const cColor = claimedColor || face(card, room.isDark).color;
  const cVal = claimedValue || face(card, room.isDark).value;
  if (room.pendingDraw > 0) {
    const canStack = ["wonder"].includes(room.modeId);
    if (!canStack) return false;
    return cVal.includes("draw") || cVal.includes("wild") || cVal.includes("wonder");
  }
  if (cColor === "wild") return true;
  if (cColor === room.activeColor || cColor === top.color) return true;
  if (cVal === top.value) return true;
  return false;
}

function playCard(room, playerIdx, cardId, chosenColor = null) {
  if (!room.started || room.winner) return { ok: false, error: "Click Play / Deal to start!" };
  if (playerIdx !== room.turn) return { ok: false, error: "Not your turn yet!" };
  const player = room.players[playerIdx];
  if (!player) return { ok: false, error: "Player not found." };
  const cardIdx = player.hand.findIndex((c) => c.id === cardId);
  if (cardIdx === -1) return { ok: false, error: "Card not in hand." };

  const card = player.hand[cardIdx];
  const actualFace = face(card, room.isDark);
  const claimedColor = chosenColor || actualFace.color;
  const claimedValue = actualFace.value;

  if (!canPlay(room, card, claimedColor, claimedValue)) {
    return { ok: false, error: "Match the active color, value, or play a Wild." };
  }

  const isBluff = room.modeId === "liars" &&
    claimedColor !== actualFace.color &&
    actualFace.color !== "wild" &&
    claimedValue !== actualFace.value;

  player.hand.splice(cardIdx, 1);
  room.discard.push(card);
  room.lastPlay = { playerIndex: playerIdx, playerName: player.name, isBluff };

  room.activeColor = claimedColor === "wild"
    ? (LIGHT_COLORS.includes(chosenColor) || DARK_COLORS.includes(chosenColor)
      ? chosenColor
      : (room.isDark ? DARK_COLORS[0] : LIGHT_COLORS[0]))
    : claimedColor;

  let advance = 1;
  let sound = "play";
  let ruleTriggered = `Played ${claimedValue.toUpperCase()} (${room.activeColor.toUpperCase()})`;

  if (claimedValue === "wonder_surge") {
    const victimIdx = nextIndex(room, 1);
    drawCards(room, victimIdx, 2);
    sound = "star";
    ruleTriggered = `Wonder Surge: ${room.players[victimIdx].name} drew +2 cards.`;
    pushEvent(room, `${player.name} cast WONDER SURGE (+2 to ${room.players[victimIdx].name})`, "glow", sound, ruleTriggered);
    advance = 2;
  } else if (claimedValue === "miracle_swap" && room.players.length > 1) {
    const targetIdx = nextIndex(room, 1);
    const tmp = player.hand;
    player.hand = room.players[targetIdx].hand;
    room.players[targetIdx].hand = tmp;
    sound = "star";
    ruleTriggered = `Miracle Swap: Hands swapped with ${room.players[targetIdx].name}.`;
    pushEvent(room, `${player.name} swapped hands with ${room.players[targetIdx].name}`, "glow", sound, ruleTriggered);
  } else if (claimedValue === "reverse") {
    if (room.players.length === 2) {
      advance = 2;
      ruleTriggered = "2-Player Reverse: Acts like Skip.";
      pushEvent(room, `${player.name} reversed & skipped`, "glow", "boing", ruleTriggered);
    } else {
      room.dir *= -1;
      sound = "boing";
      ruleTriggered = "Reverse Rule: Turn direction flipped.";
      pushEvent(room, `${player.name} reversed direction`, "glow", sound, ruleTriggered);
    }
  } else if (claimedValue === "skip") {
    advance = 2;
    sound = "boing";
    ruleTriggered = "Skip Rule: Next player skips turn.";
    pushEvent(room, `${player.name} skipped next turn`, "glow", sound, ruleTriggered);
  } else if (claimedValue === "skip_all") {
    advance = 0;
    sound = "boing";
    ruleTriggered = "Skip Everyone: Take another turn.";
    pushEvent(room, `${player.name} played SKIP EVERYONE`, "glow", sound, ruleTriggered);
  } else if (claimedValue === "flip" || claimedValue === "wild_flip") {
    room.isDark = !room.isDark;
    room.activeColor = room.isDark ? DARK_COLORS[0] : LIGHT_COLORS[0];
    sound = "flip";
    ruleTriggered = `Flip Rule: Switched to ${room.isDark ? "Dark Side" : "Light Side"}.`;
    pushEvent(room, `Flipped to ${room.isDark ? "DARK SIDE" : "LIGHT SIDE"}`, "glow", sound, ruleTriggered);
  } else if (claimedValue === "draw2" || claimedValue === "draw5" || claimedValue === "wild4" || claimedValue === "wild5") {
    const amt = claimedValue === "draw5" || claimedValue === "wild5" ? 5 : claimedValue === "wild4" ? 4 : 2;
    const victimIdx = nextIndex(room, 1);
    drawCards(room, victimIdx, amt);
    sound = "bonk";
    ruleTriggered = `Draw Penalty: ${room.players[victimIdx].name} drew +${amt} cards.`;
    pushEvent(room, `${room.players[victimIdx].name} drew +${amt} cards`, "info", sound, ruleTriggered);
    advance = 2;
  } else {
    pushEvent(room, `${player.name} played ${claimedValue.toUpperCase()}`, "info", sound, ruleTriggered);
  }

  if (player.hand.length === 1 && !player.calledUno) {
    drawCards(room, playerIdx, 2);
    sound = "liar";
    pushEvent(room, `${player.name} forgot UNO! (+2 penalty)`, "danger", sound, "UNO Rule: Forgot UNO! at 1 card (+2 penalty).");
  }

  if (player.hand.length === 0) {
    room.winner = player.name;
    recordMatchResult(room, player.name);
    pushEvent(room, `${player.name} wins the match!`, "glow", "fanfare", "Victory: First to 0 cards wins.");
    return { ok: true, room };
  }

  if (advance > 0) room.turn = nextIndex(room, advance);
  runBotTurns(room);
  return { ok: true, room };
}

function drawAction(room, playerIdx) {
  if (!room.started || room.winner) return { ok: false, error: "Click Play / Deal to start!" };
  if (playerIdx !== room.turn) return { ok: false, error: "Not your turn yet!" };
  drawCards(room, playerIdx, 1);
  pushEvent(room, `${room.players[playerIdx].name} drew a card`, "info", "draw", "Draw Rule: Drew 1 card from deck.");
  room.turn = nextIndex(room, 1);
  runBotTurns(room);
  return { ok: true, room };
}

function callLiar(room, challengerIdx) {
  if (!room.lastPlay || room.lastPlay.playerIndex === challengerIdx) {
    return { ok: false, error: "No move to challenge." };
  }
  const accuser = room.players[challengerIdx];
  const targetIdx = room.lastPlay.playerIndex;
  const target = room.players[targetIdx];
  if (room.lastPlay.isBluff) {
    drawCards(room, targetIdx, 3);
    pushEvent(room, `LIAR! ${target.name} drew +3 cards!`, "danger", "liar", "UNO Liars: Caught bluff draws +3 cards.");
  } else {
    drawCards(room, challengerIdx, 3);
    pushEvent(room, `False LIAR call — ${accuser.name} drew +3 cards!`, "danger", "liar", "UNO Liars: False call draws +3 cards.");
  }
  room.lastPlay.isBluff = false;
  runBotTurns(room);
  return { ok: true, room };
}

function runBotTurns(room) {
  let safety = 0;
  while (room.started && !room.winner && room.players[room.turn]?.isBot && safety < 15) {
    safety += 1;
    const botIdx = room.turn;
    const bot = room.players[botIdx];
    if (!bot) break;
    const playable = bot.hand.find((c) => canPlay(room, c, null, null));
    if (playable) {
      if (bot.hand.length === 2) bot.calledUno = true;
      const f = face(playable, room.isDark);
      const pickColor = f.color === "wild" ? (room.isDark ? DARK_COLORS[0] : LIGHT_COLORS[0]) : f.color;
      playCard(room, botIdx, playable.id, pickColor);
      break;
    } else {
      drawAction(room, botIdx);
    }
  }
}

function sanitizeRoomForPlayer(room, playerId) {
  const me = room.players.find((p) => p.id === playerId);
  const myTurn = Boolean(room.started && !room.winner && me && room.players[room.turn]?.id === playerId);
  const hintCard = myTurn && me.hand ? me.hand.find((c) => canPlay(room, c, null, null)) : null;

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
    topCard: face(room.discard[room.discard.length - 1], room.isDark),
    canChallengeLiar: Boolean(room.lastPlay && room.lastPlay.playerIndex !== room.players.findIndex((p) => p.id === playerId)),
    hintCardId: hintCard ? hintCard.id : null,
    lastEvent: room.lastEvent,
    log: room.log.slice(0, 15),
    players: room.players.map((p, idx) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      cardCount: p.hand.length,
      calledUno: p.calledUno,
      isTurn: room.started && !room.winner && room.turn === idx,
      hand: p.id === playerId
        ? p.hand.map((c) => ({ ...c, face: face(c, room.isDark), altFace: face(c, !room.isDark) }))
        : undefined
    }))
  };
}

function getLeaderboard() {
  return Object.values(stats.accounts || {})
    .map((a) => ({
      username: a.username,
      wins: Number(a.wins || 0),
      gamesPlayed: Number(a.gamesPlayed || 0),
      history: (a.history || []).slice(0, 10)
    }))
    .sort((a, b) => b.wins - a.wins || b.gamesPlayed - a.gamesPlayed)
    .slice(0, 20);
}

function getOpenRooms() {
  const list = [];
  for (const r of rooms.values()) {
    list.push({
      code: r.code,
      modeName: r.modeName,
      playerCount: r.players.length
    });
  }
  return list.slice(0, 20);
}

function parseBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      try { resolve(JSON.parse(raw || "{}")); } catch { resolve({}); }
    });
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

function serveAssetFile(res, filePath, contentType) {
  try {
    if (fs.existsSync(filePath)) {
      res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "public, max-age=300" });
      fs.createReadStream(filePath).pipe(res);
      return true;
    }
  } catch {}
  return false;
}

const HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Sedhai Games — UNO (${APP_VERSION})</title>
  <link rel="icon" type="image/png" href="/assets/icon.png" />
  <style>
    :root {
      --bg: #0b1120;
      --surface: rgba(20, 29, 48, 0.9);
      --border: rgba(255, 255, 255, 0.14);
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
      background: radial-gradient(circle at 20% 10%, rgba(251, 191, 36, 0.15), transparent 45%), #090e1a;
      overflow-x: hidden;
    }
    body.dark-side { background: radial-gradient(circle at 50% 0%, rgba(168, 85, 247, 0.22), transparent 50%), #0a0612; }
    header {
      position: sticky; top: 0; z-index: 20; backdrop-filter: blur(14px);
      background: rgba(9, 14, 26, 0.86); border-bottom: 1px solid var(--border);
      padding: 12px 20px; display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-size: 19px; font-weight: 800; color: var(--gold); }
    .brand img { height: 28px; width: auto; border-radius: 7px; object-fit: contain; }
    .pill {
      display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 999px;
      font-size: 11px; font-weight: 700; background: rgba(255,255,255,0.08); border: 1px solid var(--border);
    }
    .container { max-width: 1220px; margin: 0 auto; padding: 20px; }
    .panel {
      background: var(--surface); border: 1px solid var(--border); border-radius: 20px; padding: 20px;
      box-shadow: 0 16px 36px rgba(0,0,0,0.35); animation: fadeUp 0.25s ease both;
    }
    @keyframes fadeUp { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
    input, select, button {
      font: inherit; border-radius: 11px; border: 1px solid var(--border);
      padding: 9px 13px; background: rgba(11, 17, 29, 0.92); color: var(--text);
      transition: transform 0.14s ease, filter 0.16s ease;
    }
    button { cursor: pointer; font-weight: 700; font-size: 13px; background: var(--gold); color: #0f172a; border: none; }
    button:hover { transform: translateY(-1px); filter: brightness(1.06); }
    button.play-btn { background: var(--mint); color: #06281e; }
    button.secondary { background: rgba(30, 41, 59, 0.88); color: var(--text); border: 1px solid var(--border); }
    button.warn { background: #f59e0b; color: #111827; }
    button.danger { background: #ef4444; color: #fff; }
    button.hint-btn { background: var(--sky); color: #082f49; }

    .profile-bar {
      display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-bottom: 18px;
      padding: 12px 16px; border-radius: 16px; background: rgba(15, 23, 42, 0.75); border: 1px solid var(--border);
    }
    .welcome-strip {
      display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;
      margin-bottom: 16px; padding: 14px 18px; border-radius: 18px;
      background: linear-gradient(135deg, rgba(251,191,36,0.14), rgba(56,189,248,0.14));
      border: 1px solid var(--border);
    }

    .games-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; margin-top: 14px; }
    .big-flip-scene { height: 270px; perspective: 950px; }
    .big-flip-inner {
      position: relative; width: 100%; height: 100%;
      transform-style: preserve-3d; transition: transform 0.5s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .big-flip-inner.flipped { transform: rotateY(180deg); }
    .big-face {
      position: absolute; inset: 0; backface-visibility: hidden; -webkit-backface-visibility: hidden;
      border-radius: 20px; padding: 18px; border: 2px solid rgba(255,255,255,0.2);
      display: flex; flex-direction: column; justify-content: space-between;
    }
    .big-back { transform: rotateY(180deg); background: #131c2e; overflow-y: auto; }
    .g-wonder { background: linear-gradient(150deg, #4f46e5, #7c3aed); }
    .g-liars { background: linear-gradient(150deg, #e11d48, #be123c); }
    .g-flip { background: linear-gradient(150deg, #0284c7, #2563eb); }
    .g-original { background: linear-gradient(150deg, #059669, #047857); }
    .mode-thumb { width: 48px; height: 36px; border-radius: 8px; object-fit: cover; background: rgba(0,0,0,0.25); }

    /* Table View & Fanned Hand View */
    .felt-table {
      margin: 16px 0; padding: 20px 16px; border-radius: 24px;
      background: radial-gradient(ellipse at center, rgba(16,185,129,0.24), rgba(9,20,26,0.92));
      border: 1px solid rgba(52,211,153,0.3);
    }
    .seats { display: flex; justify-content: center; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
    .seat {
      background: rgba(11,17,29,0.86); border: 1px solid var(--border);
      border-radius: 15px; padding: 10px 14px; min-width: 145px; text-align: center;
      transition: transform 0.2s ease, border-color 0.2s ease;
    }
    .seat.active { border-color: var(--mint); transform: translateY(-3px); }
    .mini-fan { display: flex; justify-content: center; height: 26px; margin-top: 6px; }
    .mini-card {
      width: 17px; height: 24px; border-radius: 4px;
      background: #1e293b; border: 1px solid rgba(255,255,255,0.55); margin-left: -7px;
    }
    .mini-card:first-child { margin-left: 0; }
    .center-area { display: flex; justify-content: center; align-items: center; gap: 22px; flex-wrap: wrap; }

    .flip-scene { width: 90px; height: 128px; perspective: 800px; animation: cardIn 0.24s ease both; }
    @keyframes cardIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
    .flip-card {
      position: relative; width: 100%; height: 100%;
      transform-style: preserve-3d; transition: transform 0.44s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .flip-card.flipped { transform: rotateY(180deg); }
    .uno-card {
      position: absolute; inset: 0; backface-visibility: hidden; -webkit-backface-visibility: hidden;
      border-radius: 14px; padding: 8px; display: flex; flex-direction: column; justify-content: space-between;
      font-weight: 800; border: 2px solid rgba(255,255,255,0.88); cursor: pointer; user-select: none;
      transition: transform 0.16s ease, box-shadow 0.16s ease;
    }
    .uno-card.back-face { transform: rotateY(180deg); }
    .flip-scene:hover .flip-card:not(.flipped) { transform: translateY(-8px); }
    .flip-scene:hover .flip-card.flipped { transform: rotateY(180deg) translateY(-8px); }
    .flip-scene.hinted .uno-card.front-face { border-color: var(--mint); box-shadow: 0 0 20px rgba(52,211,153,0.75); }
    .flip-btn {
      align-self: flex-start; padding: 2px 6px; font-size: 10px; border-radius: 6px;
      background: rgba(15,23,42,0.72); color: #fff; border: 1px solid rgba(255,255,255,0.35);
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

    .fanned-hand {
      display: flex; justify-content: center; align-items: flex-end; flex-wrap: wrap;
      padding: 16px 10px 8px; min-height: 150px;
    }
    .fanned-hand .flip-scene { margin-left: -16px; transition: margin 0.2s ease, transform 0.2s ease; }
    .fanned-hand .flip-scene:first-child { margin-left: 0; }
    .fanned-hand:hover .flip-scene { margin-left: 6px; }
    .fanned-hand:hover .flip-scene:first-child { margin-left: 0; }

    .helper-buddy {
      position: fixed; left: 16px; bottom: 16px; z-index: 30;
      display: flex; align-items: flex-end; gap: 8px; max-width: 320px;
      animation: floatBob 3.2s ease-in-out infinite;
    }
    @keyframes floatBob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-6px); } }
    .helper-avatar {
      width: 46px; height: 46px; border-radius: 50%; flex-shrink: 0;
      background: #38bdf8; border: 2px solid #fff; overflow: hidden; cursor: pointer;
    }
    .helper-avatar img { width: 100%; height: 100%; object-fit: cover; }
    .helper-bubble {
      background: rgba(15,23,42,0.94); border: 1px solid rgba(56,189,248,0.45);
      border-radius: 14px; padding: 9px 12px; font-size: 12px; line-height: 1.35;
    }

    .subgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 18px; margin-top: 18px; }
    .list-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--border); font-size: 13px; }
    footer {
      max-width: 1220px; margin: 14px auto 28px; padding: 0 20px;
      display: flex; justify-content: space-between; font-size: 12px; color: var(--muted);
    }
    .modal-backdrop {
      position: fixed; inset: 0; z-index: 45; display: none; align-items: center; justify-content: center;
      background: rgba(2,6,12,0.72); backdrop-filter: blur(6px); padding: 16px;
    }
    .modal-backdrop.open { display: flex; }
    .modal-card {
      width: 100%; max-width: 400px; background: var(--surface); border: 1px solid var(--border);
      border-radius: 18px; padding: 20px; text-align: center;
    }
    .toast {
      position: fixed; right: 20px; bottom: 20px; z-index: 50;
      padding: 11px 16px; border-radius: 12px; font-weight: 700; font-size: 13px;
      background: #0f172a; border: 1px solid var(--gold); opacity: 0; transform: translateY(10px);
      transition: all 0.2s ease; pointer-events: none;
    }
    .toast.show { opacity: 1; transform: translateY(0); }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <img src="/assets/icon.png" alt="Icon" onerror="this.style.display='none'" />
      <img src="/assets/logo.png" alt="Logo" onerror="this.style.display='none'" />
      <span>Sedhai Games</span>
      <span class="pill">uno.sedhai.com</span>
      <span class="pill" style="color:var(--gold)">${APP_VERSION}</span>
    </div>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <label style="display:flex;align-items:center;gap:5px;font-size:12px;color:var(--muted);cursor:pointer">
        <input id="rulesAsPlayedToggle" type="checkbox" checked />
        <span>Rules as Played</span>
      </label>
      <button id="soundToggleBtn" class="secondary" style="padding:7px 10px;font-size:12px">🔊 Sound</button>
      <button id="accountModalBtn" class="secondary" style="padding:7px 10px;font-size:12px">👤 Account</button>
      <button id="hubNavBtn" class="secondary" style="padding:7px 10px;font-size:12px">🃏 Games</button>
    </div>
  </header>

  <div class="container">
    <div class="profile-bar">
      <span style="font-size:12px;color:var(--muted)">Nickname:</span>
      <input id="nicknameInput" style="max-width:165px;font-weight:700" />
      <button id="shuffleNickBtn" class="secondary">🎲 Random</button>
      <button id="hardResetBtn" class="secondary">♻ Hard Reset</button>
      <span id="accountStatusPill" class="pill">Auto-Saved</span>
      <span style="margin-left:auto;font-size:12px;color:var(--muted)">
        Wins: <strong id="localWinsText" style="color:var(--mint)">0</strong> • Games: <strong id="localGamesText" style="color:var(--gold)">0</strong>
      </span>
    </div>

    <div id="homeView">
      <div class="welcome-strip">
        <div>
          <strong style="color:var(--gold);font-size:16px">Welcome to Sedhai Games (${APP_VERSION})</strong>
          <div id="welcomeFact" style="font-size:12px;color:#bae6fd;margin-top:3px"></div>
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          <input id="quickJoinCode" placeholder="Room Code" style="width:120px;text-transform:uppercase;font-weight:700" />
          <button id="quickJoinBtn" class="secondary">Join Code</button>
        </div>
      </div>

      <div class="panel">
        <h2 style="margin:0;color:var(--gold)">Flip Cards for Rules & Facts — Click Play to Start!</h2>
        <div id="bigFlipGrid" class="games-grid"></div>
      </div>

      <div class="subgrid">
        <div class="panel">
          <h3 style="margin-top:0">🏆 Leaderboard</h3>
          <div id="leaderboardBox"></div>
        </div>
        <div class="panel">
          <h3 style="margin-top:0">📜 Match History</h3>
          <div id="historyBox"></div>
        </div>
        <div class="panel">
          <h3 style="margin-top:0">🌐 Active Rooms</h3>
          <div id="openRoomsBox"></div>
        </div>
      </div>
    </div>

    <div id="gameView" style="display:none">
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <h2 id="roomTitle" style="margin:0">Room</h2>
              <span id="sideBadge" class="pill">LIGHT SIDE</span>
              <span id="dirBadge" class="pill">↻ CLOCKWISE</span>
              <span id="stackBadge" class="pill" style="display:none;color:#fca5a5;border-color:#ef4444"></span>
            </div>
            <div style="margin-top:6px;font-size:13px;color:var(--muted)">
              Color: <strong id="activeColor" style="text-transform:uppercase;color:var(--text)"></strong>
              • <span id="perspectiveLabel">Seat View</span>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button id="flipAllBtn" class="secondary">↻ Flip Hand</button>
            <button id="qrBtn" class="secondary">Invite QR</button>
            <button id="addBotBtn" class="secondary">+ Bot</button>
            <button id="startBtn" class="play-btn">▶ Deal</button>
            <button id="leaveBtn" class="secondary">Games</button>
          </div>
        </div>

        <div id="ruleAsPlayedBox" class="list-row" style="display:none;background:rgba(251,191,36,0.12);border:1px solid rgba(251,191,36,0.35);border-radius:12px;padding:10px 14px;margin-top:12px"></div>
        <div id="hintBanner" class="list-row" style="display:none;background:rgba(52,211,153,0.14);border:1px solid rgba(52,211,153,0.4);border-radius:12px;padding:10px 14px;margin-top:10px"></div>

        <div class="felt-table">
          <div id="opponentsRow" class="seats"></div>
          <div class="center-area">
            <div>
              <div style="font-size:11px;text-transform:uppercase;color:var(--muted);margin-bottom:6px;text-align:center">Discard</div>
              <div id="topCardBox"></div>
            </div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;max-width:420px">
              <button id="drawBtn" class="secondary">Draw Card</button>
              <button id="hintBtn" class="hint-btn">💡 Hint</button>
              <button id="unoBtn" class="warn">UNO!</button>
              <button id="liarBtn" class="danger" style="display:none">LIAR!</button>
              <select id="wildColorPick">
                <option value="red">Red</option>
                <option value="blue">Blue</option>
                <option value="green">Green</option>
                <option value="yellow">Yellow</option>
                <option value="pink">Pink</option>
                <option value="teal">Teal</option>
                <option value="orange">Orange</option>
                <option value="purple">Purple</option>
              </select>
            </div>
          </div>
          <div id="winnerBanner" style="display:none;margin-top:14px;padding:12px 16px;border-radius:14px;background:rgba(52,211,153,0.2);border:1px solid var(--mint);font-weight:800;font-size:16px"></div>
        </div>

        <h3 style="margin:6px 0 0 0">Your Fanned Hand <span style="font-size:12px;font-weight:400;color:var(--muted)">(tap card to play • ↻ to flip)</span></h3>
        <div id="handBox" class="fanned-hand"></div>
      </div>

      <div class="subgrid">
        <div class="panel">
          <h3 style="margin-top:0">Room Log</h3>
          <div id="logBox"></div>
        </div>
        <div class="panel">
          <h3 style="margin-top:0">🏆 Leaderboard</h3>
          <div id="gameLeaderboardBox"></div>
        </div>
      </div>
    </div>
  </div>

  <footer>
    <span>Sedhai Games • <strong>${APP_VERSION}</strong></span>
    <span>HTTPS Enforced</span>
  </footer>

  <div class="helper-buddy">
    <div id="helperAvatar" class="helper-avatar" title="Tap Pip for an UNO fact!">
      <img src="/assets/icon.png" alt="Pip" onerror="this.parentNode.textContent='🃏'" />
    </div>
    <div id="helperBubble" class="helper-bubble">
      <strong>Pip:</strong> Click <strong>Play</strong> on any flip card to enter the table!
    </div>
  </div>

  <div id="accountModal" class="modal-backdrop">
    <div class="modal-card" style="text-align:left">
      <h3 style="margin-top:0">Player Account</h3>
      <p style="font-size:12px;color:var(--muted)">Local stats save automatically. Create or sign in to save wins and history.</p>
      <div style="display:flex;flex-direction:column;gap:10px">
        <input id="accUserInput" placeholder="Username" />
        <input id="accPinInput" type="password" placeholder="Optional PIN" />
        <button id="saveAccountBtn">Save / Sign In</button>
        <button id="closeAccountBtn" class="secondary">Close</button>
      </div>
    </div>
  </div>

  <div id="qrModal" class="modal-backdrop">
    <div class="modal-card">
      <h3 style="margin-top:0">Invite Friends</h3>
      <p style="font-size:13px;color:var(--muted)">Code: <strong id="modalCode" style="color:var(--text)"></strong></p>
      <div id="qrBox" style="display:flex;justify-content:center;margin:12px 0"></div>
      <div id="shareUrl" style="font-size:12px;color:var(--muted);word-break:break-all;margin-bottom:14px"></div>
      <button id="closeQrBtn" class="secondary" style="width:100%">Close</button>
    </div>
  </div>

  <div id="toast" class="toast"></div>

<script>
  const BUILD_VERSION = "${APP_VERSION}";
  const ADJECTIVES = ["Sunny", "Turbo", "Cosmic", "Happy", "Zippy", "Clever", "Lucky", "Mighty"];
  const ANIMALS = ["Panda", "Gecko", "Fox", "Otter", "Falcon", "Koala", "Tiger", "Dolphin"];
  const STORAGE_KEY = "sedhai_uno_profile_" + BUILD_VERSION;

  const MODES = [
    {
      id: "wonder", name: "UNO Wonder", tag: "Magic Twists", image: "/assets/logo.png",
      fact: "Wonder cards bring surprise draws and hand swaps every round.",
      desc: "Wonder Surge draws, Miracle Swaps, and dual-sided 3D flip cards.",
      rules: ["Wonder Surge sends +2 cards; Miracle Swap trades hands.", "Click ↻ on any card to flip in 3D.", "Match color, value, or Wild."],
      hint: "Use Miracle Swap when your hand is big and a rival has fewer cards."
    },
    {
      id: "liars", name: "UNO Liars", tag: "Bluff & Catch", image: "/assets/icon.png",
      fact: "Call LIAR! whenever a player rushes a move or looks like they bluffed.",
      desc: "Play bold moves and click LIAR! to challenge opponents.",
      rules: ["Click LIAR! after an opponent plays.", "Caught bluffers draw +3 cards; false calls cost +3."],
      hint: "Watch opponents right after they draw cards."
    },
    {
      id: "flip", name: "UNO Flip!", tag: "Light & Dark", image: "/assets/logo.png",
      fact: "Switching sides changes active colors and action penalties.",
      desc: "Toggle between Light Side and Dark Side with bigger penalties.",
      rules: ["Flip cards switch Light and Dark sides.", "Dark Side adds Pink, Teal, Orange, and Purple."],
      hint: "Check the active side badge before playing."
    },
    {
      id: "original", name: "Original UNO", tag: "Classic Fun", image: "/assets/icon.png",
      fact: "Classic UNO is quick to learn and great for groups of any size.",
      desc: "Classic UNO with Skip, Reverse, +2, Wild, and Wild +4.",
      rules: ["Match color, value, or play a Wild.", "Click UNO! when down to 1 card."],
      hint: "Match the active color first and keep Wild +4 cards in reserve."
    }
  ];

  const FACTS = [
    "UNO started in 1971 when Merle Robbins played it with his family around their kitchen table.",
    "Calling UNO! when dropping to one card keeps everyone alert right down to the final play.",
    "Flip-style decks switch between bright and bold sides so a single card changes the whole mood."
  ];

  function randomNickname() {
    return ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)] +
      ANIMALS[Math.floor(Math.random() * ANIMALS.length)] +
      Math.floor(10 + Math.random() * 89);
  }

  function seedProfile() {
    return {
      buildVersion: BUILD_VERSION,
      nickname: randomNickname(),
      accountUsername: "",
      wins: 0,
      gamesPlayed: 0,
      history: [],
      sound: true,
      rulesAsPlayed: true
    };
  }

  function loadProfile() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      if (saved.buildVersion !== BUILD_VERSION) return seedProfile();
      return Object.assign(seedProfile(), saved);
    } catch {
      return seedProfile();
    }
  }

  let profile = loadProfile();
  function saveProfile() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(profile)); } catch {}
    renderTopBar();
  }

  let session = { code: null, playerId: null };
  let latestRoom = null;
  let lastVersion = -1;
  let pollTimer = null;
  let lastEventId = null;
  let showHint = false;
  let flipAll = false;
  const flippedCards = new Set();
  const flippedModes = new Set();
  let factIndex = 0;
  let audioCtx = null;

  function showHub() {
    document.getElementById("gameView").style.display = "none";
    document.getElementById("homeView").style.display = "block";
  }

  function showGame() {
    document.getElementById("homeView").style.display = "none";
    document.getElementById("gameView").style.display = "block";
  }

  function playSound(kind) {
    if (!profile.sound) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.type = kind === "bonk" || kind === "liar" ? "sawtooth" : kind === "boing" || kind === "flip" ? "triangle" : "sine";
      osc.frequency.setValueAtTime(kind === "bonk" ? 210 : kind === "star" ? 540 : 400, now);
      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      osc.start(now); osc.stop(now + 0.19);
    } catch {}
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2200);
  }

  function renderTopBar() {
    document.getElementById("nicknameInput").value = profile.nickname;
    document.getElementById("localWinsText").textContent = profile.wins;
    document.getElementById("localGamesText").textContent = profile.gamesPlayed;
    document.getElementById("soundToggleBtn").textContent = profile.sound ? "🔊 Sound" : "🔇 Mute";
    document.getElementById("rulesAsPlayedToggle").checked = profile.rulesAsPlayed;
    document.getElementById("accountStatusPill").textContent = profile.accountUsername ? ("Account: " + profile.accountUsername) : "Auto-Saved";
    document.getElementById("welcomeFact").textContent = "✨ " + FACTS[factIndex % FACTS.length];
  }

  function renderModeCards() {
    const grid = document.getElementById("bigFlipGrid");
    grid.innerHTML = "";
    MODES.forEach((m) => {
      const isFlipped = flippedModes.has(m.id);
      const scene = document.createElement("div");
      scene.className = "big-flip-scene";

      const inner = document.createElement("div");
      inner.className = "big-flip-inner" + (isFlipped ? " flipped" : "");

      const front = document.createElement("div");
      front.className = "big-face g-" + m.id;
      front.innerHTML =
        '<div><div style="display:flex;justify-content:space-between;align-items:center"><span class="pill">' + m.tag + '</span>' +
        '<img src="' + m.image + '" alt="' + m.name + '" class="mode-thumb" onerror="this.style.display=\'none\'" /></div>' +
        '<h3 style="margin:10px 0 6px 0;font-size:20px">' + m.name + '</h3>' +
        '<p style="margin:0;font-size:13px;opacity:0.95">' + m.desc + '</p></div>' +
        '<div style="display:flex;gap:8px"></div>';
      const fBtns = front.lastChild;
      const fFlip = document.createElement("button");
      fFlip.type = "button"; fFlip.className = "secondary"; fFlip.textContent = "↻ Flip Card";
      fFlip.onclick = () => { flippedModes.add(m.id); playSound("flip"); renderModeCards(); };
      const fPlay = document.createElement("button");
      fPlay.type = "button"; fPlay.className = "play-btn"; fPlay.textContent = "▶ Play";
      fPlay.onclick = () => startRoomMode(m.id);
      fBtns.appendChild(fFlip); fBtns.appendChild(fPlay);

      const back = document.createElement("div");
      back.className = "big-face big-back";
      back.innerHTML =
        '<div><strong style="color:var(--gold)">' + m.name + ' — Rules & Fact</strong>' +
        '<p style="font-size:12px;color:#bae6fd;margin:6px 0">✨ ' + m.fact + '</p>' +
        '<ul style="margin:6px 0 0 16px;padding:0;font-size:12px;color:#e2e8f0;line-height:1.45">' +
        m.rules.map(r => "<li>" + r + "</li>").join("") + '</ul></div><div style="display:flex;gap:8px"></div>';
      const bBtns = back.lastChild;
      const bFlip = document.createElement("button");
      bFlip.type = "button"; bFlip.className = "secondary"; bFlip.textContent = "↺ Front";
      bFlip.onclick = () => { flippedModes.delete(m.id); playSound("flip"); renderModeCards(); };
      const bPlay = document.createElement("button");
      bPlay.type = "button"; bPlay.className = "play-btn"; bPlay.textContent = "▶ Play";
      bPlay.onclick = () => startRoomMode(m.id);
      bBtns.appendChild(bFlip); bBtns.appendChild(bPlay);

      inner.appendChild(front); inner.appendChild(back); scene.appendChild(inner); grid.appendChild(scene);
    });
  }

  function renderMeta(leaderboard, openRooms) {
    const lbHtml = (leaderboard || []).length
      ? leaderboard.map((r, i) => '<div class="list-row"><span><strong>#' + (i + 1) + ' ' + r.username + '</strong> (' + r.gamesPlayed + 'g)</span><strong style="color:var(--mint)">' + r.wins + 'W</strong></div>').join("")
      : '<div style="font-size:12px;color:var(--muted)">No accounts yet.</div>';
    document.getElementById("leaderboardBox").innerHTML = lbHtml;
    document.getElementById("gameLeaderboardBox").innerHTML = lbHtml;

    const myAcc = (leaderboard || []).find(r => r.username.toLowerCase() === (profile.accountUsername || profile.nickname).toLowerCase());
    const hist = (myAcc?.history && myAcc.history.length) ? myAcc.history : profile.history;
    document.getElementById("historyBox").innerHTML = hist.length
      ? hist.slice(0, 8).map(h => '<div class="list-row"><span>' + h.modeName + ' • <strong>' + h.winner + '</strong></span><span class="pill">' + (h.won ? "WON" : "PLAYED") + '</span></div>').join("")
      : '<div style="font-size:12px;color:var(--muted)">No matches played yet.</div>';

    document.getElementById("openRoomsBox").innerHTML = (openRooms || []).length
      ? openRooms.map(r => '<div class="list-row"><span><strong>' + r.code + '</strong> • ' + r.modeName + ' (' + r.playerCount + 'p)</span><button class="secondary" style="padding:5px 10px;font-size:11px" onclick="joinRoomCode(\'' + r.code + '\')">Join</button></div>').join("")
      : '<div style="font-size:12px;color:var(--muted)">Click Play on any game card to open a room.</div>';
  }

  async function api(url, body) {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
    return res.json();
  }

  async function refreshBootstrap() {
    renderModeCards();
    try {
      const res = await fetch("/api/bootstrap?_=" + Date.now());
      const data = await res.json();
      if (data.ok) renderMeta(data.leaderboard, data.openRooms);
    } catch {}
  }

  async function startRoomMode(modeId) {
    const nick = (document.getElementById("nicknameInput").value || profile.nickname || randomNickname()).trim();
    profile.nickname = nick; saveProfile();
    const created = await api("/api/rooms/create", { name: nick, modeId });
    if (!created.ok) return showToast(created.error || "Could not create room");
    session = { code: created.room.code, playerId: created.playerId };
    const started = await api("/api/rooms/" + created.room.code + "/start", { playerId: created.playerId });
    enterRoom(started.ok ? started.room : created.room);
  }

  window.joinRoomCode = async function(code) {
    const clean = (code || "").trim().toUpperCase();
    if (!clean) return;
    const nick = (document.getElementById("nicknameInput").value || profile.nickname || randomNickname()).trim();
    profile.nickname = nick; saveProfile();
    const out = await api("/api/rooms/join", { name: nick, code: clean });
    if (!out.ok) return showToast(out.error || "Room not found");
    session = { code: out.room.code, playerId: out.playerId };
    enterRoom(out.room);
  };

  function renderCard(f, isHinted, angle, onPlay, cardId) {
    const isFlipped = cardId && (flipAll || flippedCards.has(cardId));
    const scene = document.createElement("div");
    scene.className = "flip-scene" + (isHinted ? " hinted" : "");
    if (angle) scene.style.transform = "rotate(" + angle + "deg)";

    const flipper = document.createElement("div");
    flipper.className = "flip-card" + (isFlipped ? " flipped" : "");

    const front = document.createElement("div");
    front.className = "uno-card front-face c-" + (f.color || "wild");
    if (cardId) {
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "flip-btn"; btn.textContent = "↻";
      btn.onclick = (e) => {
        e.stopPropagation();
        if (flippedCards.has(cardId)) flippedCards.delete(cardId); else flippedCards.add(cardId);
        playSound("flip"); renderRoom(latestRoom, true);
      };
      front.appendChild(btn);
    }
    front.insertAdjacentHTML("beforeend",
      '<span style="font-size:13px">' + f.value.toUpperCase() + '</span>' +
      '<span style="text-align:center;font-size:18px">◆</span>' +
      '<span style="text-align:right;font-size:10px">' + (f.color || "WILD").toUpperCase() + '</span>'
    );
    if (onPlay) front.onclick = onPlay;

    flipper.appendChild(front);
    scene.appendChild(flipper);
    return scene;
  }

  function orderSeats(players, myId) {
    const i = players.findIndex(p => p.id === myId);
    if (i === -1) return players;
    return players.slice(i + 1).concat(players.slice(0, i));
  }

  function enterRoom(room) {
    showHint = false; flipAll = false; flippedCards.clear(); lastVersion = -1;
    document.getElementById("hintBanner").style.display = "none";
    showGame();
    renderRoom(room, true);
    clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      if (!session.code) return;
      try {
        const res = await fetch("/api/rooms/" + session.code + "?playerId=" + session.playerId + "&_=" + Date.now());
        const data = await res.json();
        if (data.ok && data.room.version !== lastVersion) renderRoom(data.room, false);
      } catch {}
    }, 1050);
  }

  function renderRoom(room, force) {
    if (!room) return;
    if (!force && room.version === lastVersion) return;
    lastVersion = room.version;
    latestRoom = room;

    document.body.classList.toggle("dark-side", Boolean(room.isDark));
    document.getElementById("roomTitle").textContent = room.modeName + " — " + room.code;
    document.getElementById("activeColor").textContent = room.activeColor;
    document.getElementById("sideBadge").textContent = room.isDark ? "DARK SIDE" : "LIGHT SIDE";
    document.getElementById("dirBadge").textContent = room.dir === 1 ? "↻ CLOCKWISE" : "↺ COUNTER-CW";

    const me = room.players.find(p => p.id === session.playerId);
    document.getElementById("perspectiveLabel").textContent = me ? (me.name + "'s Seat") : "Table View";
    document.getElementById("liarBtn").style.display = room.canChallengeLiar ? "inline-block" : "none";

    const ruleBox = document.getElementById("ruleAsPlayedBox");
    if (profile.rulesAsPlayed && room.lastEvent?.ruleTriggered) {
      ruleBox.style.display = "flex";
      ruleBox.innerHTML = "<span><strong>Rule in Play:</strong> " + room.lastEvent.ruleTriggered + "</span>";
    } else ruleBox.style.display = "none";

    const winEl = document.getElementById("winnerBanner");
    if (room.winner) {
      winEl.style.display = "block";
      winEl.textContent = "🏆 " + room.winner + " wins the match!";
      if (room.lastEvent && room.lastEvent.id !== lastEventId) {
        const won = me && room.winner === me.name;
        profile.gamesPlayed += 1;
        if (won) profile.wins += 1;
        profile.history = [{ modeName: room.modeName, winner: room.winner, won }, ...profile.history].slice(0, 20);
        saveProfile();
      }
    } else winEl.style.display = "none";

    if (room.lastEvent && room.lastEvent.id !== lastEventId) {
      lastEventId = room.lastEvent.id;
      showToast(room.lastEvent.text);
      document.getElementById("helperBubble").innerHTML = "<strong>Pip:</strong> " + room.lastEvent.text;
      playSound(room.lastEvent.sound || "play");
    }

    document.getElementById("opponentsRow").innerHTML = orderSeats(room.players, session.playerId).map(p => {
      const backs = Math.min(Math.max(p.cardCount, 1), 6);
      const fan = Array.from({ length: backs }).map((_, i) =>
        '<div class="mini-card" style="transform:rotate(' + ((i - (backs - 1) / 2) * 8) + 'deg)"></div>'
      ).join("");
      return '<div class="seat ' + (p.isTurn ? "active" : "") + '">' +
        '<div style="display:flex;justify-content:space-between;gap:6px"><strong style="font-size:13px">' + p.name + '</strong>' + (p.isBot ? '<span class="pill">BOT</span>' : '') + '</div>' +
        '<div class="mini-fan">' + fan + '</div>' +
        '<div style="margin-top:6px;display:flex;gap:4px;justify-content:center;flex-wrap:wrap">' +
        '<span class="pill">' + p.cardCount + ' cards</span>' +
        (p.isTurn ? '<span class="pill" style="color:var(--mint);border-color:var(--mint)">TURN</span>' : '') +
        (p.calledUno ? '<span class="pill" style="color:var(--gold)">UNO!</span>' : '') +
        '</div></div>';
    }).join("");

    const topBox = document.getElementById("topCardBox");
    topBox.innerHTML = "";
    if (room.topCard) topBox.appendChild(renderCard(room.topCard, false, 0, null, null));

    const hand = me?.hand || [];
    const handBox = document.getElementById("handBox");
    handBox.innerHTML = "";
    hand.forEach((c, idx) => {
      const mid = (hand.length - 1) / 2;
      const angle = hand.length > 1 ? ((idx - mid) / Math.max(mid, 1)) * 7 : 0;
      const isHinted = showHint && room.hintCardId === c.id;
      handBox.appendChild(renderCard(c.face, isHinted, angle, async () => {
        showHint = false; document.getElementById("hintBanner").style.display = "none";
        const out = await api("/api/rooms/" + room.code + "/play", {
          playerId: session.playerId, cardId: c.id, chosenColor: document.getElementById("wildColorPick").value
        });
        if (!out.ok) { playSound("bonk"); showToast(out.error); }
        else { flippedCards.delete(c.id); renderRoom(out.room, true); }
      }, c.id));
    });

    document.getElementById("logBox").innerHTML = (room.log || []).map(l => '<div class="list-row"><span>' + l + '</span></div>').join("");
  }

  document.getElementById("nicknameInput").onchange = (e) => {
    profile.nickname = (e.target.value || "").trim() || randomNickname();
    saveProfile();
  };
  document.getElementById("shuffleNickBtn").onclick = () => { profile.nickname = randomNickname(); saveProfile(); playSound("pop"); };
  document.getElementById("hardResetBtn").onclick = () => {
    try { localStorage.clear(); sessionStorage.clear(); } catch {}
    const fresh = seedProfile();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh)); } catch {}
    const nextUrl = new URL(location.href);
    nextUrl.searchParams.set("reset", Date.now().toString());
    location.replace(nextUrl.toString());
  };
  document.getElementById("soundToggleBtn").onclick = () => { profile.sound = !profile.sound; saveProfile(); if (profile.sound) playSound("play"); };
  document.getElementById("rulesAsPlayedToggle").onchange = (e) => { profile.rulesAsPlayed = e.target.checked; saveProfile(); if (latestRoom) renderRoom(latestRoom, true); };
  document.getElementById("flipAllBtn").onclick = () => { flipAll = !flipAll; flippedCards.clear(); playSound("flip"); if (latestRoom) renderRoom(latestRoom, true); };
  document.getElementById("quickJoinBtn").onclick = () => joinRoomCode(document.getElementById("quickJoinCode").value);
  document.getElementById("hubNavBtn").onclick = () => { clearInterval(pollTimer); session = { code: null, playerId: null }; latestRoom = null; document.body.classList.remove("dark-side"); showHub(); refreshBootstrap(); };
  document.getElementById("leaveBtn").onclick = () => document.getElementById("hubNavBtn").click();
  document.getElementById("helperAvatar").onclick = () => { factIndex += 1; renderTopBar(); playSound("boing"); };

  document.getElementById("hintBtn").onclick = () => {
    if (!latestRoom) return;
    const m = MODES.find(x => x.id === latestRoom.modeId);
    const b = document.getElementById("hintBanner");
    b.style.display = "flex";
    if (latestRoom.hintCardId) {
      showHint = true;
      b.innerHTML = "<span><strong>💡 Hint:</strong> Playable card highlighted. " + (m?.hint || "") + "</span>";
      renderRoom(latestRoom, true);
    } else {
      showHint = false;
      b.innerHTML = "<span><strong>💡 Hint:</strong> Click Draw Card. " + (m?.hint || "") + "</span>";
    }
  };

  document.getElementById("accountModalBtn").onclick = () => {
    document.getElementById("accUserInput").value = profile.accountUsername || profile.nickname;
    document.getElementById("accPinInput").value = "";
    document.getElementById("accountModal").classList.add("open");
  };
  document.getElementById("closeAccountBtn").onclick = () => document.getElementById("accountModal").classList.remove("open");
  document.getElementById("saveAccountBtn").onclick = async () => {
    const username = (document.getElementById("accUserInput").value || "").trim();
    const pin = document.getElementById("accPinInput").value;
    if (!username) return;
    const out = await api("/api/accounts", { username, pin });
    if (out.ok) {
      profile.accountUsername = out.account.username; profile.nickname = out.account.username; saveProfile();
      document.getElementById("accountModal").classList.remove("open");
      showToast("Account ready: " + out.account.username);
      refreshBootstrap();
    } else showToast(out.error || "Could not save account");
  };

  document.getElementById("qrBtn").onclick = () => {
    document.getElementById("modalCode").textContent = session.code;
    document.getElementById("shareUrl").textContent = location.origin + "/?room=" + session.code;
    document.getElementById("qrBox").innerHTML = '<span class="pill" style="font-size:16px;padding:10px 16px">' + session.code + '</span>';
    document.getElementById("qrModal").classList.add("open");
  };
  document.getElementById("closeQrBtn").onclick = () => document.getElementById("qrModal").classList.remove("open");

  document.getElementById("addBotBtn").onclick = async () => { const o = await api("/api/rooms/" + session.code + "/bot", { playerId: session.playerId }); if (o.ok) renderRoom(o.room, true); };
  document.getElementById("startBtn").onclick = async () => { showHint = false; flipAll = false; flippedCards.clear(); const o = await api("/api/rooms/" + session.code + "/start", { playerId: session.playerId }); if (o.ok) renderRoom(o.room, true); };
  document.getElementById("drawBtn").onclick = async () => { const o = await api("/api/rooms/" + session.code + "/draw", { playerId: session.playerId }); if (!o.ok) { playSound("bonk"); showToast(o.error); } else renderRoom(o.room, true); };
  document.getElementById("unoBtn").onclick = async () => { playSound("star"); const o = await api("/api/rooms/" + session.code + "/uno", { playerId: session.playerId }); if (o.ok) renderRoom(o.room, true); };
  document.getElementById("liarBtn").onclick = async () => { const o = await api("/api/rooms/" + session.code + "/liar", { playerId: session.playerId }); if (!o.ok) { playSound("bonk"); showToast(o.error); } else renderRoom(o.room, true); };

  renderTopBar();
  showHub();
  refreshBootstrap();
</script>
</body>
</html>`;

function isHttpsRequest(req) {
  if (req.socket && req.socket.encrypted) return true;
  const xfProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (xfProto === "https") return true;
  const cfVisitor = String(req.headers["cf-visitor"] || "");
  if (cfVisitor.includes('"scheme":"https"')) return true;
  return false;
}

const server = http.createServer(async (req, res) => {
  const hostHeader = String(req.headers.host || "localhost");
  const isLoopback = hostHeader.startsWith("localhost") || hostHeader.startsWith("127.0.0.1");

  if (!isHttpsRequest(req) && !isLoopback && req.url !== "/health") {
    res.writeHead(301, {
      Location: `https://${hostHeader}${req.url || "/"}`,
      "Cache-Control": "no-store"
    });
    return res.end();
  }

  const url = new URL(req.url || "/", `https://${hostHeader}`);

  if (req.method === "GET" && url.pathname === "/assets/icon.png") {
    if (serveAssetFile(res, path.join(ASSETS_DIR, "icon.png"), "image/png")) return;
  }

  if (req.method === "GET" && url.pathname === "/assets/logo.png") {
    if (serveAssetFile(res, path.join(ASSETS_DIR, "logo.png"), "image/png")) return;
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
    const body = await parseBody(req);
    const username = String(body.username || "").trim().slice(0, 18);
    if (!username) return sendJson(res, 400, { ok: false, error: "Username required." });
    const key = username.toLowerCase();
    const pinHash = hashPin(body.pin || "");

    if (!stats.accounts[key]) {
      stats.accounts[key] = { username, pinHash, wins: 0, losses: 0, gamesPlayed: 0, history: [] };
      scheduleSaveState();
    } else if (stats.accounts[key].pinHash && stats.accounts[key].pinHash !== pinHash) {
      return sendJson(res, 403, { ok: false, error: "Incorrect PIN for this account." });
    }

    return sendJson(res, 200, { ok: true, account: stats.accounts[key] });
  }

  if (req.method === "POST" && url.pathname === "/api/rooms/create") {
    const body = await parseBody(req);
    const room = createRoom(body.name, body.modeId);
    const hostPlayer = room.players[0];
    return sendJson(res, 200, { ok: true, playerId: hostPlayer.id, room: sanitizeRoomForPlayer(room, hostPlayer.id) });
  }

  if (req.method === "POST" && url.pathname === "/api/rooms/join") {
    const body = await parseBody(req);
    const room = rooms.get(String(body.code || "").toUpperCase());
    if (!room) return sendJson(res, 404, { ok: false, error: "Room not found." });
    const player = addPlayer(room, body.name, false);
    return sendJson(res, 200, { ok: true, playerId: player.id, room: sanitizeRoomForPlayer(room, player.id) });
  }

  const roomMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)(?:\/(bot|start|play|draw|uno|liar))?$/);
  if (roomMatch) {
    const code = roomMatch[1];
    const action = roomMatch[2];
    const room = rooms.get(code);
    if (!room) return sendJson(res, 404, { ok: false, error: "Room not found." });

    if (req.method === "GET" && !action) {
      return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, url.searchParams.get("playerId")) });
    }

    if (req.method === "POST") {
      const body = await parseBody(req);
      const playerId = body.playerId;
      const pIdx = room.players.findIndex((p) => p.id === playerId);

      if (action === "bot") { addPlayer(room, null, true); return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) }); }
      if (action === "start") { startGame(room); return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) }); }
      if (action === "play") {
        const r = playCard(room, pIdx, body.cardId, body.chosenColor);
        return sendJson(res, r.ok ? 200 : 400, r.ok ? { ok: true, room: sanitizeRoomForPlayer(room, playerId) } : r);
      }
      if (action === "draw") {
        const r = drawAction(room, pIdx);
        return sendJson(res, r.ok ? 200 : 400, r.ok ? { ok: true, room: sanitizeRoomForPlayer(room, playerId) } : r);
      }
      if (action === "uno") {
        if (room.players[pIdx]) {
          room.players[pIdx].calledUno = true;
          pushEvent(room, `${room.players[pIdx].name} called UNO!`, "glow", "star", "UNO Callout: Marked safe at 1 card.");
        }
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
      }
      if (action === "liar") {
        const r = callLiar(room, pIdx);
        return sendJson(res, r.ok ? 200 : 400, r.ok ? { ok: true, room: sanitizeRoomForPlayer(room, playerId) } : r);
      }
    }
  }

  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains"
  });
  res.end(HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Games UNO (${APP_VERSION}) running on http://0.0.0.0:${PORT}`);
});