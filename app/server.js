const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 3840);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const STATE_FILE = path.join(DATA_DIR, "state.json");

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    }
  } catch {}
  return { wins: {}, gamesPlayed: 0, updatedAt: new Date().toISOString() };
}

function saveState(stats) {
  stats.updatedAt = new Date().toISOString();
  fs.writeFileSync(STATE_FILE, JSON.stringify(stats, null, 2));
}

const stats = loadState();

const MODES = [
  { id: "original", name: "Original UNO", desc: "Classic 108-style rules with Skip, Reverse, +2, Wild, and Wild +4." },
  { id: "flip", name: "UNO Flip!", desc: "Switch between Light Side and harsher Dark Side (+5, Skip Everyone)." },
  { id: "liars", name: "Liar's UNO", desc: "Play cards face-down as a bluff or call LIAR! on suspicious plays." },
  { id: "super_mario", name: "Super Mario UNO", desc: "Super Star blocks penalties, Bowser forces draws, Blooper clouds vision." },
  { id: "no_mercy", name: "UNO No Mercy", desc: "Heavy stacking penalties, +6/+10 wilds, and 25-card knockout!" },
  { id: "attack", name: "UNO Attack", desc: "Draw actions fire a random blaster burst of 1 to 6 cards." },
  { id: "seven_zero", name: "7-0 Swap & Rotate", desc: "7 swaps hands with a player; 0 rotates all hands around the table." },
  { id: "stacking", name: "Draw Stacking", desc: "Stack +2 on +2 and +4 on +4 to pass growing draw penalties." },
  { id: "jump_in", name: "Jump-In", desc: "Play an exact matching card out of turn to jump right in." },
  { id: "all_wild", name: "UNO All Wild!", desc: "Every card is Wild—pure action skips, reverses, swaps, and draws." },
  { id: "teams", name: "UNO Teams (2v2)", desc: "Even/odd seats team up—first team member out wins for the pair." },
  { id: "speed", name: "UNO Speed / Blitz", desc: "Fast-paced rounds with quick turns and rapid card shedding." },
  { id: "progressive_draw", name: "Progressive Draw", desc: "Draw until you get a playable card (up to 6 cards)." },
  { id: "swap_wild", name: "Swap Hands Wild", desc: "Wild cards let you swap hands or rotate everyone's hand." },
  { id: "roulette", name: "UNO Roulette", desc: "High-stakes penalty swings with extra Wild Draw actions." },
  { id: "mystery_hand", name: "Mystery Hand", desc: "Keep opponents guessing with frequent bluffs and hidden draws." },
  { id: "reverse_chaos", name: "Reverse Chaos", desc: "Extra Reverse cards keep flipping table direction." },
  { id: "first_out_elim", name: "First-Out Elimination", desc: "Winners exit early while remaining players battle for rankings." },
  { id: "custom", name: "Custom House Rules", desc: "Combines stacking, jump-in, flip, and bluffing in one chaotic room." },
  { id: "junior", name: "UNO Junior", desc: "Streamlined fast rounds with smaller hands and quick finishes." },
  { id: "blitz_duel", name: "Party Showdown", desc: "Action-packed multi-player party mode with bonus penalties." }
];

const LIGHT_COLORS = ["red", "yellow", "green", "blue"];
const DARK_COLORS = ["pink", "teal", "orange", "purple"];
const VALUES = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "skip", "reverse", "draw2"];
const MARIO_SPECIALS = ["star", "bowser", "blooper"];

const rooms = new Map();

function randCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 5; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function makeCard(modeId, isDark = false) {
  const palette = isDark ? DARK_COLORS : LIGHT_COLORS;
  const id = crypto.randomUUID().slice(0, 8);

  if (modeId === "all_wild") {
    const wildVals = ["wild", "wild4", "reverse", "skip", "swap"];
    return {
      id,
      color: "wild",
      value: wildVals[Math.floor(Math.random() * wildVals.length)],
      darkColor: "wild",
      darkValue: "wild5"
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

  if (Math.random() < 0.14) {
    const isPlus4 = Math.random() < 0.45;
    return {
      id,
      color: "wild",
      value: isPlus4 ? (modeId === "no_mercy" ? "wild6" : "wild4") : "wild",
      darkColor: "wild",
      darkValue: isPlus4 ? (modeId === "no_mercy" ? "wild10" : "wild5") : "wild_flip"
    };
  }

  const color = palette[Math.floor(Math.random() * palette.length)];
  const valPool = modeId === "flip" ? [...VALUES, "flip"] : VALUES;
  const value = valPool[Math.floor(Math.random() * valPool.length)];
  const darkColor = DARK_COLORS[Math.floor(Math.random() * DARK_COLORS.length)];
  const darkValue = value === "draw2" ? "draw5" : value === "skip" ? "skip_all" : value;

  return { id, color, value, darkColor, darkValue };
}

function face(card, isDark) {
  if (isDark && card.darkColor) {
    return { color: card.darkColor, value: card.darkValue };
  }
  return { color: card.color, value: card.value };
}

function nextIndex(room, steps = 1) {
  const n = room.players.length;
  return (((room.turn + steps * room.dir) % n) + n) % n;
}

function drawCards(room, playerIdx, count) {
  const p = room.players[playerIdx];
  const actual = Math.max(1, count);
  for (let i = 0; i < actual; i++) {
    if (room.deck.length < 4) {
      for (let k = 0; k < 40; k++) room.deck.push(makeCard(room.modeId, room.isDark));
    }
    p.hand.push(room.deck.pop());
  }
  if (p.hand.length > 1) p.calledUno = false;

  const mercyLimit = room.modeId === "no_mercy" ? 25 : 40;
  if (p.hand.length >= mercyLimit && room.players.filter((x) => !x.eliminated).length > 1) {
    p.eliminated = true;
    room.log.unshift(`${p.name} hit ${p.hand.length} cards and was knocked out!`);
  }
}

function createRoom(hostName, modeId = "original") {
  let code = randCode();
  while (rooms.has(code)) code = randCode();

  const validMode = MODES.some((m) => m.id === modeId) ? modeId : "original";
  const room = {
    code,
    modeId: validMode,
    createdAt: Date.now(),
    started: false,
    winner: null,
    dir: 1,
    turn: 0,
    isDark: false,
    activeColor: LIGHT_COLORS[Math.floor(Math.random() * LIGHT_COLORS.length)],
    pendingDraw: 0,
    lastPlay: null, // { playerIndex, card, claimedFace, bluff }
    deck: [],
    discard: [],
    players: [],
    log: [`Room ${code} created (${MODES.find((m) => m.id === validMode).name}).`]
  };

  for (let i = 0; i < 80; i++) room.deck.push(makeCard(validMode, false));
  room.discard.push(makeCard(validMode, false));
  const topFace = face(room.discard[0], false);
  room.activeColor = topFace.color === "wild" ? "red" : topFace.color;

  addPlayer(room, hostName || "Player 1", false);
  rooms.set(code, room);
  return room;
}

function addPlayer(room, name, isBot = false) {
  const player = {
    id: crypto.randomUUID().slice(0, 8),
    name: (name || (isBot ? `Bot ${room.players.length + 1}` : `Player ${room.players.length + 1}`)).slice(0, 18),
    isBot,
    hand: [],
    calledUno: false,
    eliminated: false
  };
  for (let i = 0; i < 7; i++) player.hand.push(makeCard(room.modeId, room.isDark));
  room.players.push(player);
  room.log.unshift(`${player.name} joined the table.`);
  return player;
}

function startGame(room) {
  if (room.players.length < 2) {
    addPlayer(room, "UNO Bot", true);
  }
  room.started = true;
  room.winner = null;
  room.pendingDraw = 0;
  room.lastPlay = null;
  room.turn = 0;
  room.dir = 1;
  room.log.unshift("Game started! Good luck.");
  runBotTurns(room);
}

function canPlay(room, card, claimedColor, claimedValue) {
  if (room.modeId === "liars" || room.modeId === "mystery_hand") {
    return true;
  }
  const top = face(room.discard[room.discard.length - 1], room.isDark);
  const cColor = claimedColor || face(card, room.isDark).color;
  const cVal = claimedValue || face(card, room.isDark).value;

  if (room.pendingDraw > 0) {
    const canStack = ["stacking", "no_mercy", "custom", "super_mario", "roulette"].includes(room.modeId);
    if (!canStack) return false;
    return cVal.includes("draw") || cVal.includes("wild");
  }

  if (cColor === "wild" || room.modeId === "all_wild") return true;
  if (cColor === room.activeColor || cColor === top.color) return true;
  if (cVal === top.value) return true;
  return false;
}

function playCard(room, playerIdx, cardId, chosenColor = null, bluffClaim = null) {
  if (!room.started || room.winner) return { ok: false, error: "Game is not active." };
  if (playerIdx !== room.turn) return { ok: false, error: "Not your turn." };
  const player = room.players[playerIdx];
  if (!player || player.eliminated) return { ok: false, error: "Player inactive." };

  const cardIdx = player.hand.findIndex((c) => c.id === cardId);
  if (cardIdx === -1) return { ok: false, error: "Card not found in hand." };

  const card = player.hand[cardIdx];
  const actualFace = face(card, room.isDark);
  const topFace = face(room.discard[room.discard.length - 1], room.isDark);

  let claimedColor = chosenColor || actualFace.color;
  let claimedValue = actualFace.value;
  let isBluff = false;

  if (room.modeId === "liars" && bluffClaim) {
    claimedColor = bluffClaim.color || room.activeColor;
    claimedValue = bluffClaim.value || topFace.value;
    isBluff = claimedColor !== actualFace.color && actualFace.color !== "wild" && claimedValue !== actualFace.value;
  }

  if (!canPlay(room, card, claimedColor, claimedValue)) {
    return { ok: false, error: "Card does not match color or value." };
  }

  player.hand.splice(cardIdx, 1);
  room.discard.push(card);
  room.lastPlay = {
    playerIndex: playerIdx,
    playerName: player.name,
    card,
    claimedColor,
    claimedValue,
    isBluff
  };

  if (claimedColor === "wild") {
    room.activeColor = LIGHT_COLORS.includes(chosenColor) || DARK_COLORS.includes(chosenColor)
      ? chosenColor
      : (room.isDark ? DARK_COLORS[0] : LIGHT_COLORS[0]);
  } else {
    room.activeColor = claimedColor;
  }

  let advance = 1;

  // Special mode & card effects
  if (claimedValue === "reverse" || room.modeId === "reverse_chaos") {
    if (room.players.length === 2) {
      advance = 2;
    } else {
      room.dir *= -1;
      room.log.unshift(`${player.name} reversed direction!`);
    }
  }

  if (claimedValue === "skip") {
    advance = 2;
    room.log.unshift(`${player.name} skipped the next player!`);
  }

  if (claimedValue === "skip_all") {
    advance = 0; // same player goes again
    room.log.unshift(`${player.name} played Skip Everyone!`);
  }

  if (claimedValue === "flip" || claimedValue === "wild_flip" || room.modeId === "flip") {
    if (claimedValue === "flip" || claimedValue === "wild_flip") {
      room.isDark = !room.isDark;
      room.activeColor = room.isDark ? DARK_COLORS[0] : LIGHT_COLORS[0];
      room.log.unshift(`TABLE FLIPPED to ${room.isDark ? "DARK SIDE" : "LIGHT SIDE"}!`);
    }
  }

  if (claimedValue === "star") {
    player.hasStar = true;
    room.log.unshift(`${player.name} grabbed a Super Star (blocks next draw penalty)!`);
  }

  if (claimedValue === "bowser") {
    room.players.forEach((other, idx) => {
      if (idx !== playerIdx && !other.eliminated) drawCards(room, idx, 2);
    });
    room.log.unshift(`${player.name} summoned BOWSER! Opponents draw 2!`);
  }

  if (claimedValue === "blooper") {
    const targetIdx = nextIndex(room, 1);
    drawCards(room, targetIdx, 2);
    room.log.unshift(`${player.name} sprayed Blooper ink on ${room.players[targetIdx].name} (+2 cards)!`);
  }

  if (claimedValue === "swap" && room.players.length > 1) {
    const targetIdx = nextIndex(room, 1);
    const tmp = player.hand;
    player.hand = room.players[targetIdx].hand;
    room.players[targetIdx].hand = tmp;
    room.log.unshift(`${player.name} swapped hands with ${room.players[targetIdx].name}!`);
  }

  // Draw penalties
  let drawAmount = 0;
  if (claimedValue === "draw2") drawAmount = room.modeId === "attack" ? 1 + Math.floor(Math.random() * 5) : 2;
  if (claimedValue === "draw5") drawAmount = 5;
  if (claimedValue === "wild4") drawAmount = 4;
  if (claimedValue === "wild5") drawAmount = 5;
  if (claimedValue === "wild6") drawAmount = 6;
  if (claimedValue === "wild10") drawAmount = 10;

  if (drawAmount > 0) {
    const canStack = ["stacking", "no_mercy", "custom", "super_mario", "roulette"].includes(room.modeId);
    if (canStack) {
      room.pendingDraw += drawAmount;
      room.log.unshift(`${player.name} added +${drawAmount} to the stack (Total: +${room.pendingDraw})!`);
    } else {
      const victimIdx = nextIndex(room, 1);
      const victim = room.players[victimIdx];
      if (victim.hasStar) {
        victim.hasStar = false;
        room.log.unshift(`${victim.name}'s Super Star blocked +${drawAmount}!`);
      } else {
        drawCards(room, victimIdx, drawAmount);
        room.log.unshift(`${victim.name} drew ${drawAmount} cards.`);
      }
      advance = 2;
    }
  }

  // UNO check
  if (player.hand.length === 1 && !player.calledUno) {
    drawCards(room, playerIdx, 2);
    room.log.unshift(`${player.name} forgot UNO! Drew 2 penalty cards.`);
  }

  // Win check
  if (player.hand.length === 0) {
    room.winner = player.name;
    stats.gamesPlayed += 1;
    stats.wins[player.name] = (stats.wins[player.name] || 0) + 1;
    saveState(stats);
    room.log.unshift(`🏆 ${player.name} wins the game!`);
    return { ok: true, room };
  }

  if (advance > 0) {
    room.turn = nextIndex(room, advance);
    while (room.players[room.turn]?.eliminated) {
      room.turn = nextIndex(room, 1);
    }
  }

  runBotTurns(room);
  return { ok: true, room };
}

function drawAction(room, playerIdx) {
  if (!room.started || room.winner) return { ok: false, error: "Game is not active." };
  if (playerIdx !== room.turn) return { ok: false, error: "Not your turn." };
  const player = room.players[playerIdx];

  if (room.pendingDraw > 0) {
    if (player.hasStar) {
      player.hasStar = false;
      room.log.unshift(`${player.name} used a Super Star to dodge +${room.pendingDraw}!`);
    } else {
      drawCards(room, playerIdx, room.pendingDraw);
      room.log.unshift(`${player.name} took the +${room.pendingDraw} draw stack!`);
    }
    room.pendingDraw = 0;
    room.turn = nextIndex(room, 1);
    runBotTurns(room);
    return { ok: true, room };
  }

  const maxDraws = room.modeId === "progressive_draw" ? 6 : 1;
  let drew = 0;
  while (drew < maxDraws) {
    drawCards(room, playerIdx, 1);
    drew += 1;
    const newest = player.hand[player.hand.length - 1];
    if (room.modeId === "progressive_draw" && canPlay(room, newest, null, null)) {
      break;
    }
  }
  room.log.unshift(`${player.name} drew ${drew} card${drew > 1 ? "s" : ""}.`);
  room.turn = nextIndex(room, 1);
  runBotTurns(room);
  return { ok: true, room };
}

function callLiar(room, challengerIdx) {
  if (!room.lastPlay || room.lastPlay.playerIndex === challengerIdx) {
    return { ok: false, error: "Nothing to challenge." };
  }
  const accuser = room.players[challengerIdx];
  const targetIdx = room.lastPlay.playerIndex;
  const target = room.players[targetIdx];

  if (room.lastPlay.isBluff) {
    drawCards(room, targetIdx, 3);
    room.log.unshift(`🚨 LIAR CAUGHT! ${target.name} was bluffing and drew 3 cards!`);
  } else {
    drawCards(room, challengerIdx, 3);
    room.log.unshift(`❌ False accusation! ${target.name} was telling the truth—${accuser.name} drew 3 cards!`);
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
    if (!bot || bot.eliminated) {
      room.turn = nextIndex(room, 1);
      continue;
    }

    if (room.pendingDraw > 0) {
      const stackable = bot.hand.find((c) => {
        const f = face(c, room.isDark);
        return ["stacking", "no_mercy", "custom", "super_mario", "roulette"].includes(room.modeId) &&
          (f.value.includes("draw") || f.value.includes("wild"));
      });
      if (stackable) {
        if (bot.hand.length === 2) bot.calledUno = true;
        playCard(room, botIdx, stackable.id, room.activeColor);
        break;
      } else {
        drawAction(room, botIdx);
        continue;
      }
    }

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
  return {
    code: room.code,
    modeId: room.modeId,
    modeName: MODES.find((m) => m.id === room.modeId)?.name || room.modeId,
    started: room.started,
    winner: room.winner,
    dir: room.dir,
    turn: room.turn,
    isDark: room.isDark,
    activeColor: room.activeColor,
    pendingDraw: room.pendingDraw,
    topCard: face(room.discard[room.discard.length - 1], room.isDark),
    canChallengeLiar: Boolean(room.lastPlay && room.lastPlay.playerIndex !== room.players.findIndex((p) => p.id === playerId)),
    log: room.log.slice(0, 12),
    players: room.players.map((p, idx) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      cardCount: p.hand.length,
      calledUno: p.calledUno,
      eliminated: p.eliminated,
      hasStar: Boolean(p.hasStar),
      isTurn: room.started && !room.winner && room.turn === idx,
      hand: p.id === playerId ? p.hand.map((c) => ({ ...c, face: face(c, room.isDark) })) : undefined
    }))
  };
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
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

const HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>UNO Multiplayer Suite — umbrelOS</title>
  <style>
    :root {
      --bg: #0f1219; --panel: #181d29; --card: #22293a; --text: #f3f6fc; --muted: #9aa6bd;
      --red: #e53935; --yellow: #fbc02d; --green: #2e7d32; --blue: #1e88e5;
      --pink: #ec407a; --teal: #00897b; --orange: #fb8c00; --purple: #8e24aa; --wild: #374151;
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); }
    header { display: flex; justify-content: space-between; align-items: center; padding: 14px 20px; background: var(--panel); border-bottom: 1px solid #2b3448; flex-wrap: wrap; gap: 10px; }
    .container { max-width: 1120px; margin: 0 auto; padding: 18px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 16px; }
    .panel { background: var(--panel); border: 1px solid #2b3448; border-radius: 12px; padding: 16px; }
    input, select, button { font: inherit; border-radius: 8px; border: 1px solid #39445e; padding: 9px 12px; background: #111622; color: var(--text); }
    button { cursor: pointer; background: #2962ff; border-color: #2962ff; font-weight: 600; }
    button.secondary { background: #262f45; border-color: #3a4663; }
    button.warn { background: #d97706; border-color: #d97706; }
    button.danger { background: #dc2626; border-color: #dc2626; }
    .mode-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px; max-height: 260px; overflow: auto; margin-top: 10px; }
    .mode-item { background: #121722; border: 1px solid #283146; padding: 8px 10px; border-radius: 8px; cursor: pointer; }
    .mode-item.active { border-color: #60a5fa; background: #19263d; }
    .table-top { display: flex; gap: 20px; align-items: center; flex-wrap: wrap; justify-content: space-between; }
    .uno-card {
      min-width: 78px; height: 114px; border-radius: 12px; padding: 8px;
      display: flex; flex-direction: column; justify-content: space-between;
      font-weight: 800; border: 3px solid rgba(255,255,255,0.85); cursor: pointer;
      box-shadow: 0 6px 16px rgba(0,0,0,0.35); transition: transform 0.12s;
    }
    .uno-card:hover { transform: translateY(-5px); }
    .c-red { background: var(--red); color: #fff; }
    .c-yellow { background: var(--yellow); color: #111; }
    .c-green { background: var(--green); color: #fff; }
    .c-blue { background: var(--blue); color: #fff; }
    .c-pink { background: var(--pink); color: #fff; }
    .c-teal { background: var(--teal); color: #fff; }
    .c-orange { background: var(--orange); color: #111; }
    .c-purple { background: var(--purple); color: #fff; }
    .c-wild { background: linear-gradient(135deg, #e53935, #fbc02d, #2e7d32, #1e88e5); color: #fff; text-shadow: 0 1px 3px #000; }
    .hand { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 12px; }
    .players { display: flex; gap: 10px; flex-wrap: wrap; margin: 12px 0; }
    .pill { background: #121722; border: 1px solid #2b354b; padding: 8px 12px; border-radius: 10px; }
    .pill.turn { border-color: #34d399; box-shadow: 0 0 0 1px #34d399; }
    .log { font-size: 13px; color: var(--muted); max-height: 150px; overflow: auto; }
    .log div { padding: 3px 0; border-bottom: 1px solid #20283a; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; background: #263147; }
  </style>
</head>
<body>
  <header>
    <div>
      <strong>UNO Multiplayer Suite</strong> <span class="badge">umbrelOS • 21 Modes</span>
    </div>
    <div id="roomHeader" class="muted">Not in a room</div>
  </header>

  <div class="container">
    <div id="lobbyView" class="grid">
      <div class="panel">
        <h2>Create a Game Room</h2>
        <div style="display:flex;flex-direction:column;gap:10px">
          <input id="createName" placeholder="Your Name" value="Player 1" />
          <select id="modeSelect"></select>
          <p id="modeDesc" style="margin:0;font-size:13px;color:var(--muted)"></p>
          <button id="createBtn">Create Room & Get Join Code</button>
        </div>
      </div>

      <div class="panel">
        <h2>Join Existing Room</h2>
        <p style="font-size:13px;color:var(--muted)">Enter a 5-letter room code from a friend on Wi-Fi / LAN / Tailscale.</p>
        <div style="display:flex;flex-direction:column;gap:10px">
          <input id="joinName" placeholder="Your Name" value="Player 2" />
          <input id="joinCode" placeholder="Room Code (e.g. K7M2P)" style="text-transform:uppercase" />
          <button id="joinBtn" class="secondary">Join Room</button>
        </div>
        <hr style="border-color:#2b3448;margin:16px 0" />
        <div><strong>Total Games Played:</strong> <span id="statGames">0</span></div>
      </div>
    </div>

    <div id="gameView" style="display:none">
      <div class="panel" style="margin-bottom:16px">
        <div class="table-top">
          <div>
            <h2 id="roomTitle" style="margin:0 0 6px 0">Room</h2>
            <div>
              Active Color: <strong id="activeColor" style="text-transform:uppercase"></strong>
              <span id="sideBadge" class="badge" style="margin-left:8px">LIGHT SIDE</span>
              <span id="stackBadge" class="badge" style="margin-left:8px;display:none"></span>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button id="addBotBtn" class="secondary">+ Add Bot</button>
            <button id="startBtn">Start / Restart Game</button>
            <button id="leaveBtn" class="secondary">Leave</button>
          </div>
        </div>

        <div id="playersList" class="players"></div>

        <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;margin-top:12px">
          <div>
            <div style="font-size:12px;color:var(--muted);margin-bottom:4px">Discard Pile</div>
            <div id="topCardBox"></div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button id="drawBtn" class="secondary">Draw Card</button>
            <button id="unoBtn" class="warn">Call UNO!</button>
            <button id="liarBtn" class="danger" style="display:none">Call LIAR!</button>
            <select id="wildColorPick">
              <option value="red">Wild: Red</option>
              <option value="blue">Wild: Blue</option>
              <option value="green">Wild: Green</option>
              <option value="yellow">Wild: Yellow</option>
              <option value="pink">Dark: Pink</option>
              <option value="teal">Dark: Teal</option>
              <option value="orange">Dark: Orange</option>
              <option value="purple">Dark: Purple</option>
            </select>
          </div>
        </div>

        <div id="winnerBanner" style="margin-top:12px;font-size:18px;font-weight:700;color:#34d399"></div>
      </div>

      <div class="grid">
        <div class="panel" style="grid-column: span 2">
          <h3 style="margin-top:0">Your Hand</h3>
          <div id="handBox" class="hand"></div>
        </div>
        <div class="panel">
          <h3 style="margin-top:0">Table Log</h3>
          <div id="logBox" class="log"></div>
        </div>
      </div>
    </div>
  </div>

<script>
  let MODES = [];
  let session = { code: null, playerId: null };
  let pollTimer = null;

  const modeSelect = document.getElementById("modeSelect");
  const modeDesc = document.getElementById("modeDesc");

  function renderCardEl(f, onClick) {
    const el = document.createElement("div");
    el.className = "uno-card c-" + (f.color || "wild");
    el.innerHTML = "<span>" + f.value.toUpperCase() + "</span><span style='text-align:right;font-size:12px'>" + (f.color || "WILD").toUpperCase() + "</span>";
    if (onClick) el.onclick = onClick;
    return el;
  }

  async function init() {
    const res = await fetch("/api/bootstrap");
    const data = await res.json();
    MODES = data.modes;
    document.getElementById("statGames").textContent = data.stats.gamesPlayed || 0;
    modeSelect.innerHTML = MODES.map(m => '<option value="' + m.id + '">' + m.name + '</option>').join("");
    updateModeDesc();
    modeSelect.onchange = updateModeDesc;
  }

  function updateModeDesc() {
    const m = MODES.find(x => x.id === modeSelect.value);
    modeDesc.textContent = m ? m.desc : "";
  }

  async function api(url, body) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    });
    return res.json();
  }

  document.getElementById("createBtn").onclick = async () => {
    const name = document.getElementById("createName").value;
    const modeId = modeSelect.value;
    const data = await api("/api/rooms/create", { name, modeId });
    if (data.ok) {
      session = { code: data.room.code, playerId: data.playerId };
      enterRoom(data.room);
    }
  };

  document.getElementById("joinBtn").onclick = async () => {
    const name = document.getElementById("joinName").value;
    const code = document.getElementById("joinCode").value.trim().toUpperCase();
    const data = await api("/api/rooms/join", { name, code });
    if (data.ok) {
      session = { code: data.room.code, playerId: data.playerId };
      enterRoom(data.room);
    } else {
      alert(data.error || "Could not join room");
    }
  };

  function enterRoom(room) {
    document.getElementById("lobbyView").style.display = "none";
    document.getElementById("gameView").style.display = "block";
    renderRoom(room);
    clearInterval(pollTimer);
    pollTimer = setInterval(refreshRoom, 1200);
  }

  async function refreshRoom() {
    if (!session.code) return;
    const res = await fetch("/api/rooms/" + session.code + "?playerId=" + session.playerId);
    const data = await res.json();
    if (data.ok) renderRoom(data.room);
  }

  function renderRoom(room) {
    document.getElementById("roomHeader").innerHTML = "Room Code: <strong>" + room.code + "</strong> • " + room.modeName;
    document.getElementById("roomTitle").textContent = "Room " + room.code + " — " + room.modeName;
    document.getElementById("activeColor").textContent = room.activeColor;
    document.getElementById("sideBadge").textContent = room.isDark ? "DARK SIDE" : "LIGHT SIDE";

    const stackBadge = document.getElementById("stackBadge");
    if (room.pendingDraw > 0) {
      stackBadge.style.display = "inline-block";
      stackBadge.textContent = "DRAW STACK: +" + room.pendingDraw;
    } else {
      stackBadge.style.display = "none";
    }

    document.getElementById("liarBtn").style.display = room.canChallengeLiar ? "inline-block" : "none";
    document.getElementById("winnerBanner").textContent = room.winner ? ("🏆 Winner: " + room.winner) : "";

    const topBox = document.getElementById("topCardBox");
    topBox.innerHTML = "";
    if (room.topCard) topBox.appendChild(renderCardEl(room.topCard));

    const playersList = document.getElementById("playersList");
    playersList.innerHTML = room.players.map(p =>
      '<div class="pill ' + (p.isTurn ? "turn" : "") + '">' +
      '<strong>' + p.name + '</strong> ' + (p.isBot ? '<span class="badge">BOT</span>' : '') +
      (p.hasStar ? ' <span class="badge">⭐ STAR</span>' : '') +
      (p.calledUno ? ' <span class="badge">UNO!</span>' : '') +
      (p.eliminated ? ' <span class="badge">OUT</span>' : '') +
      '<div style="font-size:12px;color:var(--muted)">Cards: ' + p.cardCount + '</div></div>'
    ).join("");

    const me = room.players.find(p => p.id === session.playerId);
    const handBox = document.getElementById("handBox");
    handBox.innerHTML = "";
    (me?.hand || []).forEach(c => {
      handBox.appendChild(renderCardEl(c.face, async () => {
        const chosenColor = document.getElementById("wildColorPick").value;
        const out = await api("/api/rooms/" + room.code + "/play", {
          playerId: session.playerId,
          cardId: c.id,
          chosenColor
        });
        if (!out.ok) alert(out.error);
        else renderRoom(out.room);
      }));
    });

    document.getElementById("logBox").innerHTML = (room.log || []).map(line => "<div>" + line + "</div>").join("");
  }

  document.getElementById("addBotBtn").onclick = async () => {
    const out = await api("/api/rooms/" + session.code + "/bot", {});
    if (out.ok) renderRoom(out.room);
  };
  document.getElementById("startBtn").onclick = async () => {
    const out = await api("/api/rooms/" + session.code + "/start", {});
    if (out.ok) renderRoom(out.room);
  };
  document.getElementById("drawBtn").onclick = async () => {
    const out = await api("/api/rooms/" + session.code + "/draw", { playerId: session.playerId });
    if (!out.ok) alert(out.error);
    else renderRoom(out.room);
  };
  document.getElementById("unoBtn").onclick = async () => {
    const out = await api("/api/rooms/" + session.code + "/uno", { playerId: session.playerId });
    if (out.ok) renderRoom(out.room);
  };
  document.getElementById("liarBtn").onclick = async () => {
    const out = await api("/api/rooms/" + session.code + "/liar", { playerId: session.playerId });
    if (!out.ok) alert(out.error);
    else renderRoom(out.room);
  };
  document.getElementById("leaveBtn").onclick = () => {
    clearInterval(pollTimer);
    session = { code: null, playerId: null };
    document.getElementById("gameView").style.display = "none";
    document.getElementById("lobbyView").style.display = "grid";
    document.getElementById("roomHeader").textContent = "Not in a room";
  };

  init();
</script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/api/bootstrap") {
    return sendJson(res, 200, { ok: true, modes: MODES, stats });
  }

  if (req.method === "POST" && url.pathname === "/api/rooms/create") {
    const body = await parseBody(req);
    const room = createRoom(body.name, body.modeId);
    const hostPlayer = room.players[0];
    return sendJson(res, 200, { ok: true, playerId: hostPlayer.id, room: sanitizeRoomForPlayer(room, hostPlayer.id) });
  }

  if (req.method === "POST" && url.pathname === "/api/rooms/join") {
    const body = await parseBody(req);
    const room = rooms.get((body.code || "").toUpperCase());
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
      const playerId = url.searchParams.get("playerId");
      return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
    }

    if (req.method === "POST") {
      const body = await parseBody(req);
      const playerId = body.playerId;
      const pIdx = room.players.findIndex((p) => p.id === playerId);

      if (action === "bot") {
        addPlayer(room, null, true);
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
      }
      if (action === "start") {
        startGame(room);
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
      }
      if (action === "play") {
        const result = playCard(room, pIdx, body.cardId, body.chosenColor, body.bluffClaim);
        if (!result.ok) return sendJson(res, 400, result);
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
      }
      if (action === "draw") {
        const result = drawAction(room, pIdx);
        if (!result.ok) return sendJson(res, 400, result);
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
      }
      if (action === "uno") {
        if (room.players[pIdx]) {
          room.players[pIdx].calledUno = true;
          room.log.unshift(`${room.players[pIdx].name} shouted UNO!`);
        }
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
      }
      if (action === "liar") {
        const result = callLiar(room, pIdx);
        if (!result.ok) return sendJson(res, 400, result);
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
      }
    }
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`UNO Multiplayer Suite running on http://0.0.0.0:${PORT}`);
});
