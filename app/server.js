const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v2.7.0";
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
  "Calling LIAR! at the right moment turns a risky bluff into a +3 card penalty.",
  "Stacking draw cards in No Mercy builds tension until someone takes the pile or hits 25 cards."
];

const MODES = [
  {
    id: "wonder",
    name: "UNO Wonder",
    tag: "Magic Twists",
    image: "/assets/logo.png",
    fact: "Wonder cards bring surprise draws and hand swaps every round.",
    desc: "Wonder Surge draws, Miracle Swaps, and 3D flip cards.",
    rules: [
      "Wonder Surge sends +2 cards to the next player; Miracle Swap trades hands.",
      "Tap ↻ on any card in your hand to flip it in 3D.",
      "Match color, value, or play a Wild card."
    ],
    hint: "Use Miracle Swap when your hand is big and a rival has fewer cards."
  },
  {
    id: "liars",
    name: "UNO Liars",
    tag: "Bluff & Catch",
    image: "/assets/icon.png",
    fact: "Hit LIAR! whenever an opponent rushes a play or looks like they bluffed.",
    desc: "Play bold moves and call LIAR! to catch opponents.",
    rules: [
      "Tap LIAR! after an opponent plays to challenge their move.",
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
      "Tap UNO! when down to 1 card to avoid a +2 penalty."
    ],
    hint: "Match the active color first and keep Wild +4 cards in reserve."
  },
  {
    id: "super_mario",
    name: "Super Mario UNO",
    tag: "Power-Ups",
    image: "/assets/icon.png",
    fact: "Super Star shields block draw penalties while Bowser and Blooper hit rivals.",
    desc: "Super Star shields, Bowser rival hits, and Blooper splashes.",
    rules: [
      "Super Star blocks the next draw penalty.",
      "Bowser hits rivals (+2); Blooper hits the next player (+2)."
    ],
    hint: "Keep a Super Star shield ready when draw stacks grow."
  },
  {
    id: "no_mercy",
    name: "UNO No Mercy",
    tag: "Big Stacks",
    image: "/assets/logo.png",
    fact: "Stack draw penalties and watch out for the 25-card knockout rule.",
    desc: "Heavy draw stacking, +6/+10 wilds, and 25-card knockout.",
    rules: [
      "Draw penalties stack together in No Mercy.",
      "Reaching 25 cards knocks a player out of the round."
    ],
    hint: "Pass a draw stack along if you hold another draw card."
  }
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

  const limit = room.modeId === "no_mercy" ? 25 : 45;
  if (p.hand.length >= limit && room.players.filter((x) => !x.eliminated).length > 1) {
    p.eliminated = true;
    pushEvent(room, `${p.name} hit ${p.hand.length} cards — knocked out!`, "danger", "bonk", "Knockout Rule: Reaching 25 cards in No Mercy knocks a player out.");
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
    eliminated: false,
    hasStar: false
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
  pushEvent(room, "Match started — tap a matching card to play!", "glow", "fanfare", "Match Rule: Match color, value, or play a Wild.");
  runBotTurns(room);
}

function canPlay(room, card, claimedColor, claimedValue) {
  if (room.modeId === "liars") return true;
  const top = face(room.discard[room.discard.length - 1], room.isDark);
  const cColor = claimedColor || face(card, room.isDark).color;
  const cVal = claimedValue || face(card, room.isDark).value;

  if (room.pendingDraw > 0) {
    const canStack = ["no_mercy", "super_mario", "wonder"].includes(room.modeId);
    if (!canStack) return false;
    return cVal.includes("draw") || cVal.includes("wild") || cVal.includes("wonder");
  }

  if (cColor === "wild") return true;
  if (cColor === room.activeColor || cColor === top.color) return true;
  if (cVal === top.value) return true;
  return false;
}

function playCard(room, playerIdx, cardId, chosenColor = null) {
  if (!room.started || room.winner) return { ok: false, error: "Tap Deal to start!" };
  if (playerIdx !== room.turn) return { ok: false, error: "Wait for your turn!" };
  const player = room.players[playerIdx];
  if (!player || player.eliminated) return { ok: false, error: "Seat inactive." };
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
  } else if (claimedValue === "star") {
    player.hasStar = true;
    sound = "star";
    ruleTriggered = "Super Star Rule: Blocks the next draw penalty.";
    pushEvent(room, `${player.name} got a SUPER STAR shield`, "glow", sound, ruleTriggered);
  } else if (claimedValue === "bowser") {
    room.players.forEach((other, idx) => {
      if (idx !== playerIdx && !other.eliminated) drawCards(room, idx, 2);
    });
    sound = "bonk";
    ruleTriggered = "Bowser Rule: Rivals draw +2 cards.";
    pushEvent(room, `${player.name} played BOWSER (+2 to rivals)`, "danger", sound, ruleTriggered);
  } else if (claimedValue === "blooper") {
    const targetIdx = nextIndex(room, 1);
    drawCards(room, targetIdx, 2);
    sound = "bonk";
    ruleTriggered = `Blooper Rule: ${room.players[targetIdx].name} drew +2 cards.`;
    pushEvent(room, `${player.name} splashed ${room.players[targetIdx].name} (+2)`, "danger", sound, ruleTriggered);
    advance = 2;
  }

  let drawAmt = 0;
  if (claimedValue === "draw2") drawAmt = 2;
  if (claimedValue === "draw5") drawAmt = 5;
  if (claimedValue === "wild4") drawAmt = 4;
  if (claimedValue === "wild5") drawAmt = 5;
  if (claimedValue === "wild6") drawAmt = 6;
  if (claimedValue === "wild10") drawAmt = 10;

  if (drawAmt > 0) {
    const canStack = ["no_mercy", "super_mario", "wonder"].includes(room.modeId);
    if (canStack) {
      room.pendingDraw += drawAmt;
      sound = "bonk";
      ruleTriggered = `Draw Stack: Added +${drawAmt} (Stack +${room.pendingDraw}).`;
      pushEvent(room, `${player.name} stacked +${drawAmt} (Stack +${room.pendingDraw})`, "danger", sound, ruleTriggered);
    } else {
      const victimIdx = nextIndex(room, 1);
      const victim = room.players[victimIdx];
      if (victim.hasStar) {
        victim.hasStar = false;
        sound = "star";
        ruleTriggered = "Star Shield: Blocked draw penalty.";
        pushEvent(room, `${victim.name}'s Star blocked +${drawAmt}`, "glow", sound, ruleTriggered);
      } else {
        drawCards(room, victimIdx, drawAmt);
        sound = "bonk";
        ruleTriggered = `Draw Penalty: ${victim.name} drew +${drawAmt} cards.`;
        pushEvent(room, `${victim.name} drew +${drawAmt} cards`, "info", sound, ruleTriggered);
      }
      advance = 2;
    }
  }

  if (!["wonder_surge", "miracle_swap", "reverse", "skip", "skip_all", "flip", "wild_flip", "star", "bowser", "blooper"].includes(claimedValue) && drawAmt === 0) {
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
    pushEvent(room, `${player.name} wins the match!`, "glow", "fanfare", "First to 0 cards wins.");
    return { ok: true, room };
  }

  if (advance > 0) {
    room.turn = nextIndex(room, advance);
    while (room.players[room.turn]?.eliminated) room.turn = nextIndex(room, 1);
  }
  runBotTurns(room);
  return { ok: true, room };
}

function drawAction(room, playerIdx) {
  if (!room.started || room.winner) return { ok: false, error: "Tap Deal to start!" };
  if (playerIdx !== room.turn) return { ok: false, error: "Wait for your turn!" };
  const player = room.players[playerIdx];

  if (room.pendingDraw > 0) {
    if (player.hasStar) {
      player.hasStar = false;
      pushEvent(room, `${player.name} blocked +${room.pendingDraw} with a Star!`, "glow", "star", "Star Shield: Blocked draw stack.");
    } else {
      drawCards(room, playerIdx, room.pendingDraw);
      pushEvent(room, `${player.name} drew +${room.pendingDraw} cards`, "danger", "bonk", "Draw Stack: Took stacked draw cards.");
    }
    room.pendingDraw = 0;
    room.turn = nextIndex(room, 1);
    runBotTurns(room);
    return { ok: true, room };
  }

  drawCards(room, playerIdx, 1);
  pushEvent(room, `${player.name} drew a card`, "info", "draw", "Drew 1 card from deck.");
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
    pushEvent(room, `LIAR! ${target.name} drew +3 cards!`, "danger", "liar", "Caught bluff draws +3 cards.");
  } else {
    drawCards(room, challengerIdx, 3);
    pushEvent(room, `False LIAR call — ${accuser.name} drew +3 cards!`, "danger", "liar", "False LIAR call draws +3 cards.");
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
  const playableIds = myTurn && me.hand
    ? me.hand.filter((c) => canPlay(room, c, null, null)).map((c) => c.id)
    : [];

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
    playableIds,
    hintCardId: playableIds[0] || null,
    lastEvent: room.lastEvent,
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
      rooms.delete(code);
      continue;
    }
    list.push({ code: r.code, modeName: r.modeName, playerCount: r.players.length });
  }
  return list.slice(0, 15);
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
  <title>Sedhai Games (${APP_VERSION})</title>
  <link rel="icon" type="image/png" href="/assets/logo.png" />
  <style>
    :root {
      --surface: rgba(18, 28, 48, 0.9);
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
      background:
        radial-gradient(circle at 15% 10%, rgba(56, 189, 248, 0.18), transparent 42%),
        radial-gradient(circle at 85% 15%, rgba(251, 191, 36, 0.16), transparent 45%),
        linear-gradient(160deg, #0b1222 0%, #070b14 100%);
      overflow-x: hidden;
    }
    body.dark-side {
      background:
        radial-gradient(circle at 50% 0%, rgba(168, 85, 247, 0.24), transparent 52%),
        linear-gradient(160deg, #130924 0%, #07040d 100%);
    }
    header {
      position: sticky; top: 0; z-index: 20; backdrop-filter: blur(14px);
      background: rgba(8, 13, 24, 0.86); border-bottom: 1px solid var(--border);
      padding: 12px 16px; display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 8px; font-size: 18px; font-weight: 800; color: var(--gold); flex-wrap: wrap; }
    .brand img { height: 26px; width: auto; border-radius: 7px; object-fit: contain; }
    .pill {
      display: inline-flex; align-items: center; padding: 3px 9px; border-radius: 999px;
      font-size: 11px; font-weight: 700; background: rgba(255,255,255,0.09); border: 1px solid var(--border);
    }
    .container { max-width: 1160px; margin: 0 auto; padding: 16px; }
    .panel {
      background: var(--surface); border: 1px solid var(--border); border-radius: 20px; padding: 18px;
      box-shadow: 0 18px 40px rgba(0,0,0,0.4);
    }
    input, select, button {
      font: inherit; border-radius: 11px; border: 1px solid var(--border);
      padding: 9px 12px; background: rgba(10, 16, 28, 0.94); color: var(--text);
      transition: transform 0.16s ease, filter 0.16s ease;
    }
    button { cursor: pointer; font-weight: 700; font-size: 13px; background: var(--gold); color: #0f172a; border: none; }
    button:hover { transform: translateY(-1px); filter: brightness(1.06); }
    button.play-btn { background: linear-gradient(135deg, #34d399, #10b981); color: #05261c; }
    button.secondary { background: rgba(30, 41, 59, 0.9); color: var(--text); border: 1px solid var(--border); }
    button.warn { background: #f59e0b; color: #111827; }
    button.danger { background: #ef4444; color: #fff; }
    button.hint-btn { background: var(--sky); color: #082f49; }

    .bar {
      display: flex; gap: 8px; align-items: center; flex-wrap: wrap;
      margin-bottom: 16px; padding: 12px 14px; border-radius: 16px;
      background: rgba(15, 23, 42, 0.82); border: 1px solid var(--border);
    }
    .join-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }

    /* 3D Animated Game Flip Cards */
    .cards-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
      gap: 16px; margin-top: 16px;
    }
    .game-flip { height: 255px; perspective: 1100px; cursor: pointer; }
    .game-flip-inner {
      position: relative; width: 100%; height: 100%;
      transform-style: preserve-3d; transition: transform 0.65s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .game-flip:hover .game-flip-inner:not(.flipped) { transform: translateY(-6px) rotateY(10deg); }
    .game-flip-inner.flipped { transform: rotateY(180deg); }
    .game-side {
      position: absolute; inset: 0; backface-visibility: hidden; -webkit-backface-visibility: hidden;
      border-radius: 20px; padding: 16px; border: 2px solid rgba(255,255,255,0.22);
      display: flex; flex-direction: column; justify-content: space-between;
      box-shadow: 0 14px 28px rgba(0,0,0,0.35);
    }
    .game-back { transform: rotateY(180deg); background: linear-gradient(160deg, #1d2b47, #0e1626); overflow-y: auto; }
    .m-wonder { background: linear-gradient(145deg, #4f46e5, #9333ea); }
    .m-liars { background: linear-gradient(145deg, #e11d48, #f43f5e); }
    .m-flip { background: linear-gradient(145deg, #0284c7, #38bdf8); color: #061826; }
    .m-flip .pill { background: rgba(6,24,38,0.18); color: #061826; border-color: rgba(6,24,38,0.25); }
    .m-original { background: linear-gradient(145deg, #059669, #34d399); color: #05261c; }
    .m-original .pill { background: rgba(5,38,28,0.16); color: #05261c; border-color: rgba(5,38,28,0.25); }
    .m-super_mario { background: linear-gradient(145deg, #dc2626, #f59e0b); }
    .m-no_mercy { background: linear-gradient(145deg, #7c3aed, #db2777); }
    .mode-img { width: 42px; height: 34px; border-radius: 8px; object-fit: cover; background: rgba(0,0,0,0.25); }

    /* Table & Fanned Hand */
    .table-box {
      margin: 16px 0; padding: 18px 14px; border-radius: 22px;
      background: radial-gradient(ellipse at center, rgba(16,185,129,0.22), rgba(9,18,24,0.95));
      border: 1px solid rgba(52,211,153,0.32);
    }
    .seats { display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; margin-bottom: 16px; }
    .seat {
      background: rgba(13, 20, 36, 0.9); border: 1px solid var(--border); border-radius: 14px;
      padding: 10px 14px; min-width: 135px; text-align: center;
    }
    .seat.active { border-color: var(--mint); box-shadow: 0 0 16px rgba(52,211,153,0.28); }
    .center-row { display: flex; justify-content: center; align-items: center; gap: 18px; flex-wrap: wrap; }

    .card-wrap { width: 86px; height: 120px; perspective: 750px; transition: transform 0.16s ease; }
    .card-3d { position: relative; width: 100%; height: 100%; transform-style: preserve-3d; transition: transform 0.35s ease; }
    .card-3d.flipped { transform: rotateY(180deg); }
    .card-face {
      position: absolute; inset: 0; backface-visibility: hidden; -webkit-backface-visibility: hidden;
      border-radius: 13px; padding: 8px; display: flex; flex-direction: column; justify-content: space-between;
      font-weight: 800; border: 2px solid rgba(255,255,255,0.88); cursor: pointer; user-select: none;
    }
    .card-face.back { transform: rotateY(180deg); }
    .card-wrap.playable .card-face.front { border-color: var(--mint); box-shadow: 0 0 14px rgba(52,211,153,0.65); }
    .card-wrap:hover { transform: translateY(-6px); }
    .mini-flip {
      align-self: flex-start; padding: 2px 6px; font-size: 10px; border-radius: 6px;
      background: rgba(15,23,42,0.78); color: #fff; border: 1px solid rgba(255,255,255,0.35);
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

    .hand-fan {
      display: flex; justify-content: center; align-items: flex-end; flex-wrap: wrap;
      gap: 6px; padding: 14px 6px 6px; min-height: 138px;
    }

    .pip-helper {
      position: fixed; left: 14px; bottom: 14px; z-index: 30;
      display: flex; align-items: flex-end; gap: 8px; max-width: 300px;
    }
    .pip-btn {
      width: 42px; height: 42px; border-radius: 50%; padding: 0; overflow: hidden;
      border: 2px solid #fff; background: var(--sky); flex-shrink: 0;
    }
    .pip-btn img { width: 100%; height: 100%; object-fit: cover; }
    .pip-msg {
      background: rgba(16, 25, 43, 0.95); border: 1px solid rgba(56,189,248,0.45);
      border-radius: 13px; padding: 8px 11px; font-size: 12px; line-height: 1.35;
    }

    .three-col { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 14px; margin-top: 16px; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--border); font-size: 13px; }
    footer {
      max-width: 1160px; margin: 14px auto 76px; padding: 0 16px;
      display: flex; justify-content: space-between; font-size: 12px; color: var(--muted);
    }
    .modal {
      position: fixed; inset: 0; z-index: 45; display: none; align-items: center; justify-content: center;
      background: rgba(2,6,12,0.72); padding: 16px;
    }
    .modal.open { display: flex; }
    .modal-box {
      width: 100%; max-width: 380px; background: var(--surface); border: 1px solid var(--border);
      border-radius: 18px; padding: 20px; text-align: center;
    }
    .toast {
      position: fixed; right: 16px; bottom: 16px; z-index: 50;
      padding: 10px 14px; border-radius: 12px; font-weight: 700; font-size: 13px;
      background: #0f172a; border: 1px solid var(--gold); opacity: 0; transition: opacity 0.2s ease; pointer-events: none;
    }
    .toast.show { opacity: 1; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <img src="/assets/logo.png" alt="Sedhai Games" onerror="this.style.display='none'" />
      <span>Sedhai Games</span>
      <span class="pill">uno.sedhai.com</span>
      <span class="pill" style="color:var(--gold)">${APP_VERSION}</span>
    </div>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <label style="display:flex;align-items:center;gap:4px;font-size:12px;color:var(--muted);cursor:pointer">
        <input id="rulesToggle" type="checkbox" checked />
        <span>Rules</span>
      </label>
      <button id="soundBtn" class="secondary" style="padding:7px 10px;font-size:12px">🔊 Sound</button>
      <button id="accountBtn" class="secondary" style="padding:7px 10px;font-size:12px">👤 Account</button>
      <button id="hubBtn" class="secondary" style="padding:7px 10px;font-size:12px">🃏 Games</button>
    </div>
  </header>

  <div class="container">
    <div class="bar">
      <span style="font-size:12px;color:var(--muted)">Player:</span>
      <input id="nickInput" style="width:150px;max-width:100%;font-weight:700" />
      <button id="randNickBtn" class="secondary">🎲 Random</button>
      <button id="resetBtn" class="secondary">♻ Hard Reset</button>
      <span id="accBadge" class="pill">Local Save</span>
      <span style="margin-left:auto;font-size:12px;color:var(--muted)">
        Wins: <strong id="winsVal" style="color:var(--mint)">0</strong> • Games: <strong id="gamesVal" style="color:var(--gold)">0</strong>
      </span>
    </div>

    <div id="hubView">
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <h2 style="margin:0;color:var(--gold)">Choose a Game</h2>
            <div id="factLine" style="font-size:12px;color:#bae6fd;margin-top:4px"></div>
          </div>
          <div class="join-row">
            <input id="joinCodeInput" placeholder="Code" style="width:105px;text-transform:uppercase;font-weight:700" />
            <button id="joinCodeBtn" class="secondary">Join</button>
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

    <div id="tableView" style="display:none">
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div>
            <h2 id="tableTitle" style="margin:0">Table</h2>
            <div style="margin-top:5px;font-size:12px;color:var(--muted)">
              Color: <strong id="colorVal" style="text-transform:uppercase;color:var(--text)"></strong>
              • <span id="sideVal">LIGHT SIDE</span>
              • <span id="dirVal">↻ CW</span>
              <span id="stackBadge" class="pill" style="display:none;color:#fca5a5;border-color:#ef4444;margin-left:4px"></span>
              • <span id="turnStatus"></span>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button id="flipHandBtn" class="secondary">↻ Flip Hand</button>
            <button id="qrBtn" class="secondary">Invite</button>
            <button id="botBtn" class="secondary">+ Bot</button>
            <button id="dealBtn" class="play-btn">▶ Deal</button>
            <button id="backHubBtn" class="secondary">Games</button>
          </div>
        </div>

        <div id="ruleStrip" class="row" style="display:none;background:rgba(251,191,36,0.12);border-radius:10px;padding:8px 12px;margin-top:10px"></div>
        <div id="hintStrip" class="row" style="display:none;background:rgba(52,211,153,0.14);border-radius:10px;padding:8px 12px;margin-top:8px"></div>

        <div class="table-box">
          <div id="seatsRow" class="seats"></div>
          <div class="center-row">
            <div>
              <div style="font-size:11px;color:var(--muted);text-align:center;margin-bottom:5px">Discard</div>
              <div id="discardSlot"></div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;max-width:380px">
              <button id="drawBtn" class="secondary">Draw</button>
              <button id="hintBtn" class="hint-btn">💡 Hint</button>
              <button id="unoBtn" class="warn">UNO!</button>
              <button id="liarBtn" class="danger" style="display:none">LIAR!</button>
              <select id="wildPick">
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
          <div id="winBanner" style="display:none;margin-top:12px;padding:10px 14px;border-radius:12px;background:rgba(52,211,153,0.2);border:1px solid var(--mint);font-weight:800"></div>
        </div>

        <h3 style="margin:6px 0 0 0">Your Hand <span style="font-size:12px;font-weight:400;color:var(--muted)">(green = playable • ↻ = flip)</span></h3>
        <div id="handRow" class="hand-fan"></div>
      </div>

      <div class="panel" style="margin-top:14px">
        <h3 style="margin:0 0 8px 0">Table Log</h3>
        <div id="logList"></div>
      </div>
    </div>
  </div>

  <footer>
    <span>Sedhai Games • <strong>${APP_VERSION}</strong></span>
    <span>HTTPS Active</span>
  </footer>

  <div class="pip-helper">
    <button id="pipBtn" class="pip-btn" title="Tap Pip for an UNO fact!">
      <img src="/assets/logo.png" alt="Pip" onerror="this.outerHTML='🃏'" />
    </button>
    <div id="pipText" class="pip-msg"><strong>Pip:</strong> Tap <strong>Play</strong> on any card to start!</div>
  </div>

  <div id="accModal" class="modal">
    <div class="modal-box" style="text-align:left">
      <h3 style="margin-top:0">Player Account</h3>
      <p style="font-size:12px;color:var(--muted)">Local progress saves automatically. Add an account to sync wins and history.</p>
      <div style="display:flex;flex-direction:column;gap:10px">
        <input id="accUser" placeholder="Username" />
        <input id="accPin" type="password" placeholder="Optional PIN" />
        <button id="saveAccBtn">Save / Sign In</button>
        <button id="closeAccBtn" class="secondary">Close</button>
      </div>
    </div>
  </div>

  <div id="qrModal" class="modal">
    <div class="modal-box">
      <h3 style="margin-top:0">Invite Friends</h3>
      <p style="font-size:13px;color:var(--muted)">Room Code: <strong id="modalCode" style="color:var(--text)"></strong></p>
      <div id="shareUrl" style="font-size:12px;color:var(--sky);word-break:break-all;margin:12px 0"></div>
      <button id="closeQrBtn" class="secondary" style="width:100%">Close</button>
    </div>
  </div>

  <div id="toast" class="toast"></div>

<script>
  const BUILD_VERSION = "${APP_VERSION}";
  const ADJS = ["Sunny", "Turbo", "Cosmic", "Happy", "Zippy", "Clever", "Lucky", "Mighty"];
  const ANIMALS = ["Panda", "Gecko", "Fox", "Otter", "Falcon", "Koala", "Tiger", "Dolphin"];
  const STORE_KEY = "sedhai_uno_" + BUILD_VERSION;
  const COLORS = ["red", "yellow", "green", "blue"];
  const VALS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "skip", "reverse", "draw2", "wild"];

  const MODES = [
    {
      id: "wonder", name: "UNO Wonder", tag: "Magic Twists", image: "/assets/logo.png",
      fact: "Wonder cards bring surprise draws and hand swaps every round.",
      desc: "Wonder Surge draws, Miracle Swaps, and 3D flip cards.",
      rules: ["Wonder Surge sends +2 cards; Miracle Swap trades hands.", "Tap ↻ on any card to flip in 3D.", "Match color, value, or Wild."],
      hint: "Use Miracle Swap when your hand is big and a rival has fewer cards."
    },
    {
      id: "liars", name: "UNO Liars", tag: "Bluff & Catch", image: "/assets/icon.png",
      fact: "Hit LIAR! whenever an opponent rushes a play or looks like they bluffed.",
      desc: "Play bold moves and call LIAR! to catch opponents.",
      rules: ["Tap LIAR! after an opponent plays.", "Caught bluffers draw +3 cards; false calls cost +3."],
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
      rules: ["Match color, value, or play a Wild.", "Tap UNO! when down to 1 card."],
      hint: "Match the active color first and keep Wild +4 cards in reserve."
    },
    {
      id: "super_mario", name: "Super Mario UNO", tag: "Power-Ups", image: "/assets/icon.png",
      fact: "Super Star shields block draw penalties while Bowser and Blooper hit rivals.",
      desc: "Super Star shields, Bowser rival hits, and Blooper splashes.",
      rules: ["Super Star blocks the next draw penalty.", "Bowser hits rivals (+2); Blooper hits next (+2)."],
      hint: "Keep a Super Star shield ready when draw stacks grow."
    },
    {
      id: "no_mercy", name: "UNO No Mercy", tag: "Big Stacks", image: "/assets/logo.png",
      fact: "Stack draw penalties and watch out for the 25-card knockout rule.",
      desc: "Heavy draw stacking, +6/+10 wilds, and 25-card knockout.",
      rules: ["Draw penalties stack together.", "Reaching 25 cards knocks a player out."],
      hint: "Pass a draw stack along if you hold another draw card."
    }
  ];

  const FACTS = [
    "UNO started in 1971 when Merle Robbins played it with his family around their kitchen table.",
    "Calling UNO! when dropping to one card keeps everyone alert right down to the final play.",
    "Flip-style decks switch between bright and bold sides so a single card changes the whole mood.",
    "Stacking draw cards in No Mercy builds tension until someone takes the pile or hits 25 cards."
  ];

  function randNick() {
    return ADJS[Math.floor(Math.random() * ADJS.length)] +
      ANIMALS[Math.floor(Math.random() * ANIMALS.length)] +
      Math.floor(10 + Math.random() * 89);
  }

  function freshProfile() {
    return { buildVersion: BUILD_VERSION, nickname: randNick(), accountUsername: "", wins: 0, gamesPlayed: 0, history: [], sound: true, showRules: true };
  }

  function loadProfile() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
      if (s.buildVersion !== BUILD_VERSION) return freshProfile();
      return Object.assign(freshProfile(), s);
    } catch { return freshProfile(); }
  }

  let profile = loadProfile();
  function saveProfile() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(profile)); } catch {}
    drawHeaderStats();
  }

  let session = { code: null, playerId: null };
  let latestRoom = null;
  let lastVersion = -1;
  let pollId = null;
  let lastEventId = null;
  let flipHandAll = false;
  let highlightHint = false;
  const flippedIds = new Set();
  const flippedModeIds = new Set();
  let factPos = 0;
  let audioCtx = null;

  function makeLocalCard() {
    const c = COLORS[Math.floor(Math.random() * COLORS.length)];
    const v = VALS[Math.floor(Math.random() * VALS.length)];
    return {
      id: Math.random().toString(36).slice(2, 10),
      face: { color: v === "wild" ? "wild" : c, value: v },
      altFace: { color: "purple", value: v }
    };
  }

  function buildLocalFallbackRoom(modeId, nick) {
    const mode = MODES.find(m => m.id === modeId) || MODES[0];
    const hand = Array.from({ length: 7 }, makeLocalCard);
    return {
      code: "LOCAL",
      version: 1,
      modeId: mode.id,
      modeName: mode.name,
      started: true,
      winner: null,
      dir: 1,
      pendingDraw: 0,
      isDark: false,
      activeColor: hand[0].face.color === "wild" ? "red" : hand[0].face.color,
      topCard: { color: "red", value: "5" },
      canChallengeLiar: false,
      playableIds: hand.map(x => x.id),
      hintCardId: hand[0].id,
      lastEvent: { id: "init", text: "Local table ready — tap any card to play!", ruleTriggered: "Match color, value, or Wild." },
      log: ["Local table ready — " + mode.name],
      players: [
        { id: "me", name: nick, isBot: false, cardCount: hand.length, calledUno: false, isTurn: true, hand },
        { id: "bot1", name: "Pip Bot", isBot: true, cardCount: 7, calledUno: false, isTurn: false }
      ]
    };
  }

  function playTone(type) {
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
      osc.type = type === "bonk" || type === "liar" ? "sawtooth" : type === "flip" ? "triangle" : "sine";
      osc.frequency.setValueAtTime(type === "bonk" ? 210 : type === "star" ? 540 : 410, now);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc.start(now); osc.stop(now + 0.17);
    } catch {}
  }

  function toast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2000);
  }

  function drawHeaderStats() {
    document.getElementById("nickInput").value = profile.nickname;
    document.getElementById("winsVal").textContent = profile.wins;
    document.getElementById("gamesVal").textContent = profile.gamesPlayed;
    document.getElementById("soundBtn").textContent = profile.sound ? "🔊 Sound" : "🔇 Mute";
    document.getElementById("rulesToggle").checked = profile.showRules !== false;
    document.getElementById("accBadge").textContent = profile.accountUsername ? ("Account: " + profile.accountUsername) : "Local Save";
    document.getElementById("factLine").textContent = "✨ " + FACTS[factPos % FACTS.length];
  }

  function renderModeCards() {
    const box = document.getElementById("modeCards");
    if (!box) return;
    box.innerHTML = "";
    MODES.forEach((m) => {
      const isFlipped = flippedModeIds.has(m.id);
      const wrap = document.createElement("div");
      wrap.className = "game-flip";

      const inner = document.createElement("div");
      inner.className = "game-flip-inner" + (isFlipped ? " flipped" : "");

      const front = document.createElement("div");
      front.className = "game-side m-" + m.id;
      front.innerHTML =
        '<div><div style="display:flex;justify-content:space-between;align-items:center">' +
        '<span class="pill">' + m.tag + '</span>' +
        '<img src="' + m.image + '" alt="' + m.name + '" class="mode-img" onerror="this.style.display=\'none\'" /></div>' +
        '<h3 style="margin:10px 0 6px 0;font-size:20px">' + m.name + '</h3>' +
        '<p style="margin:0;font-size:13px;opacity:0.95">' + m.desc + '</p></div>' +
        '<div style="display:flex;gap:8px"></div>';

      const fBar = front.lastChild;
      const fFlip = document.createElement("button");
      fFlip.type = "button"; fFlip.className = "secondary"; fFlip.textContent = "↻ Rules";
      fFlip.onclick = (e) => { e.stopPropagation(); flippedModeIds.add(m.id); playTone("flip"); renderModeCards(); };
      const fPlay = document.createElement("button");
      fPlay.type = "button"; fPlay.className = "play-btn"; fPlay.textContent = "▶ Play";
      fPlay.onclick = (e) => { e.stopPropagation(); launchMode(m.id); };
      fBar.appendChild(fFlip); fBar.appendChild(fPlay);
      front.onclick = () => { flippedModeIds.add(m.id); playTone("flip"); renderModeCards(); };

      const back = document.createElement("div");
      back.className = "game-side game-back";
      back.innerHTML =
        '<div><strong style="color:var(--gold)">' + m.name + '</strong>' +
        '<p style="font-size:12px;color:#bae6fd;margin:6px 0">✨ ' + m.fact + '</p>' +
        '<ul style="margin:6px 0 0 16px;padding:0;font-size:12px;line-height:1.45">' +
        m.rules.map(r => "<li>" + r + "</li>").join("") + '</ul></div><div style="display:flex;gap:8px"></div>';

      const bBar = back.lastChild;
      const bFlip = document.createElement("button");
      bFlip.type = "button"; bFlip.className = "secondary"; bFlip.textContent = "↺ Card";
      bFlip.onclick = (e) => { e.stopPropagation(); flippedModeIds.delete(m.id); playTone("flip"); renderModeCards(); };
      const bPlay = document.createElement("button");
      bPlay.type = "button"; bPlay.className = "play-btn"; bPlay.textContent = "▶ Play";
      bPlay.onclick = (e) => { e.stopPropagation(); launchMode(m.id); };
      bBar.appendChild(bFlip); bBar.appendChild(bPlay);
      back.onclick = () => { flippedModeIds.delete(m.id); playTone("flip"); renderModeCards(); };

      inner.appendChild(front); inner.appendChild(back); wrap.appendChild(inner); box.appendChild(wrap);
    });
  }

  function renderLists(leaderboard, openRooms) {
    document.getElementById("leaderBox").innerHTML = (leaderboard || []).length
      ? leaderboard.map((r, i) => '<div class="row"><span><strong>#' + (i + 1) + ' ' + r.username + '</strong> (' + r.gamesPlayed + 'g)</span><strong style="color:var(--mint)">' + r.wins + 'W</strong></div>').join("")
      : '<div style="font-size:12px;color:var(--muted)">No accounts yet.</div>';

    const acc = (leaderboard || []).find(r => r.username.toLowerCase() === (profile.accountUsername || profile.nickname).toLowerCase());
    const hist = (acc?.history && acc.history.length) ? acc.history : profile.history;
    document.getElementById("histBox").innerHTML = hist.length
      ? hist.slice(0, 6).map(h => '<div class="row"><span>' + h.modeName + ' • <strong>' + h.winner + '</strong></span><span class="pill">' + (h.won ? "WON" : "PLAYED") + '</span></div>').join("")
      : '<div style="font-size:12px;color:var(--muted)">No matches played yet.</div>';

    document.getElementById("roomsBox").innerHTML = (openRooms || []).length
      ? openRooms.map(r => '<div class="row"><span><strong>' + r.code + '</strong> • ' + r.modeName + ' (' + r.playerCount + 'p)</span><button class="secondary" style="padding:4px 9px;font-size:11px" onclick="joinCode(\'' + r.code + '\')">Join</button></div>').join("")
      : '<div style="font-size:12px;color:var(--muted)">Tap Play on any card to open a room.</div>';
  }

  async function postJson(url, payload) {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload || {}) });
    return r.json();
  }

  async function syncHub() {
    renderModeCards();
    try {
      const r = await fetch("/api/bootstrap?_=" + Date.now());
      const d = await r.json();
      if (d.ok) renderLists(d.leaderboard, d.openRooms);
    } catch {}
  }

  async function launchMode(modeId) {
    const nick = (document.getElementById("nickInput").value || profile.nickname || randNick()).trim();
    profile.nickname = nick; saveProfile();
    try {
      const created = await postJson("/api/rooms/create", { name: nick, modeId });
      if (created && created.ok && created.room) {
        session = { code: created.room.code, playerId: created.playerId };
        const started = await postJson("/api/rooms/" + created.room.code + "/start", { playerId: created.playerId });
        openTable(started && started.ok && started.room ? started.room : created.room);
        return;
      }
    } catch {}
    session = { code: "LOCAL", playerId: "me" };
    openTable(buildLocalFallbackRoom(modeId, nick));
  }

  window.joinCode = async function(code) {
    const clean = (code || "").trim().toUpperCase();
    if (!clean) return;
    const nick = (document.getElementById("nickInput").value || profile.nickname || randNick()).trim();
    profile.nickname = nick; saveProfile();
    try {
      const out = await postJson("/api/rooms/join", { name: nick, code: clean });
      if (out && out.ok && out.room) {
        session = { code: out.room.code, playerId: out.playerId };
        openTable(out.room);
        return;
      }
    } catch {}
    toast("Room not found");
  };

  function makeCardEl(f, altFace, isPlayable, canFlip, cardId, onClick) {
    const flipped = cardId && (flipHandAll || flippedIds.has(cardId));
    const wrap = document.createElement("div");
    wrap.className = "card-wrap" + (isPlayable ? " playable" : "");

    const card3d = document.createElement("div");
    card3d.className = "card-3d" + (flipped ? " flipped" : "");

    const front = document.createElement("div");
    front.className = "card-face front c-" + (f.color || "wild");
    if (canFlip && cardId) {
      const fb = document.createElement("button");
      fb.type = "button"; fb.className = "mini-flip"; fb.textContent = "↻";
      fb.onclick = (e) => {
        e.stopPropagation();
        if (flippedIds.has(cardId)) flippedIds.delete(cardId); else flippedIds.add(cardId);
        playTone("flip"); drawTable(latestRoom, true);
      };
      front.appendChild(fb);
    }
    front.insertAdjacentHTML("beforeend",
      '<span style="font-size:13px">' + f.value.toUpperCase() + '</span>' +
      '<span style="text-align:center;font-size:18px">◆</span>' +
      '<span style="text-align:right;font-size:10px">' + (f.color || "WILD").toUpperCase() + '</span>'
    );
    if (onClick) front.onclick = onClick;

    card3d.appendChild(front);

    if (canFlip && cardId && altFace) {
      const back = document.createElement("div");
      back.className = "card-face back c-" + (altFace.color || "wild");
      const bb = document.createElement("button");
      bb.type = "button"; bb.className = "mini-flip"; bb.textContent = "↺";
      bb.onclick = (e) => {
        e.stopPropagation();
        flippedIds.delete(cardId); flipHandAll = false;
        playTone("flip"); drawTable(latestRoom, true);
      };
      back.appendChild(bb);
      back.insertAdjacentHTML("beforeend",
        '<span style="font-size:13px">' + altFace.value.toUpperCase() + '</span>' +
        '<span style="text-align:center;font-size:18px">✦</span>' +
        '<span style="text-align:right;font-size:10px">' + (altFace.color || "WILD").toUpperCase() + '</span>'
      );
      if (onClick) back.onclick = onClick;
      card3d.appendChild(back);
    }

    wrap.appendChild(card3d);
    return wrap;
  }

  function playLocalFallbackCard(cardId) {
    if (!latestRoom) return;
    const me = latestRoom.players.find(p => p.id === "me");
    const bot = latestRoom.players.find(p => p.id === "bot1");
    if (!me) return;
    const idx = me.hand.findIndex(c => c.id === cardId);
    if (idx === -1) return;
    const [played] = me.hand.splice(idx, 1);
    latestRoom.topCard = played.face;
    latestRoom.activeColor = played.face.color === "wild" ? document.getElementById("wildPick").value : played.face.color;
    if (me.hand.length === 0) {
      latestRoom.winner = me.name;
      latestRoom.lastEvent = { id: Date.now().toString(), text: me.name + " wins!", ruleTriggered: "First to 0 cards wins." };
    } else if (bot && bot.cardCount > 1) {
      bot.cardCount -= 1;
      latestRoom.lastEvent = { id: Date.now().toString(), text: me.name + " played " + played.face.value.toUpperCase(), ruleTriggered: "Played " + played.face.value.toUpperCase() };
    }
    latestRoom.version += 1;
    drawTable(latestRoom, true);
  }

  function openTable(room) {
    flipHandAll = false; highlightHint = false; flippedIds.clear(); lastVersion = -1;
    document.getElementById("hintStrip").style.display = "none";
    document.getElementById("hubView").style.display = "none";
    document.getElementById("tableView").style.display = "block";
    drawTable(room, true);
    clearInterval(pollId);
    if (session.code && session.code !== "LOCAL") {
      pollId = setInterval(async () => {
        if (!session.code || session.code === "LOCAL") return;
        try {
          const r = await fetch("/api/rooms/" + session.code + "?playerId=" + session.playerId + "&_=" + Date.now());
          const d = await r.json();
          if (d.ok && d.room.version !== lastVersion) drawTable(d.room, false);
        } catch {}
      }, 1050);
    }
  }

  function drawTable(room, force) {
    if (!room) return;
    if (!force && room.version === lastVersion) return;
    lastVersion = room.version;
    latestRoom = room;

    document.body.classList.toggle("dark-side", Boolean(room.isDark));
    document.getElementById("tableTitle").textContent = room.modeName + " • " + room.code;
    document.getElementById("colorVal").textContent = room.activeColor;
    document.getElementById("sideVal").textContent = room.isDark ? "DARK SIDE" : "LIGHT SIDE";
    document.getElementById("dirVal").textContent = room.dir === 1 ? "↻ CW" : "↺ CCW";

    const stackBadge = document.getElementById("stackBadge");
    if (room.pendingDraw > 0) { stackBadge.style.display = "inline-flex"; stackBadge.textContent = "STACK +" + room.pendingDraw; }
    else stackBadge.style.display = "none";

    const me = room.players.find(p => p.id === session.playerId);
    const myTurn = Boolean(room.started && !room.winner && me && me.isTurn);
    document.getElementById("turnStatus").textContent = room.winner
      ? (room.winner + " won")
      : (myTurn ? "Your Turn" : "Opponent Turn");
    document.getElementById("liarBtn").style.display = room.canChallengeLiar ? "inline-block" : "none";

    const ruleStrip = document.getElementById("ruleStrip");
    if (profile.showRules !== false && room.lastEvent?.ruleTriggered) {
      ruleStrip.style.display = "flex";
      ruleStrip.innerHTML = "<span><strong>Rule:</strong> " + room.lastEvent.ruleTriggered + "</span>";
    } else ruleStrip.style.display = "none";

    const winBanner = document.getElementById("winBanner");
    if (room.winner) {
      winBanner.style.display = "block";
      winBanner.textContent = "🏆 " + room.winner + " wins!";
      if (room.lastEvent && room.lastEvent.id !== lastEventId) {
        const won = me && room.winner === me.name;
        profile.gamesPlayed += 1;
        if (won) profile.wins += 1;
        profile.history = [{ modeName: room.modeName, winner: room.winner, won }, ...profile.history].slice(0, 20);
        saveProfile();
      }
    } else winBanner.style.display = "none";

    if (room.lastEvent && room.lastEvent.id !== lastEventId) {
      lastEventId = room.lastEvent.id;
      toast(room.lastEvent.text);
      document.getElementById("pipText").innerHTML = "<strong>Pip:</strong> " + room.lastEvent.text;
      playTone(room.lastEvent.sound || "play");
    }

    document.getElementById("seatsRow").innerHTML = room.players.map(p =>
      '<div class="seat ' + (p.isTurn ? "active" : "") + '">' +
      '<strong>' + p.name + '</strong> ' + (p.isBot ? '<span class="pill">BOT</span>' : '') +
      '<div style="margin-top:6px"><span class="pill">' + p.cardCount + ' cards</span> ' +
      (p.hasStar ? '<span class="pill" style="color:var(--gold)">★ STAR</span> ' : '') +
      (p.calledUno ? '<span class="pill" style="color:var(--gold)">UNO!</span>' : '') + '</div></div>'
    ).join("");

    const discardSlot = document.getElementById("discardSlot");
    discardSlot.innerHTML = "";
    if (room.topCard) discardSlot.appendChild(makeCardEl(room.topCard, null, false, false, null, null));

    const handRow = document.getElementById("handRow");
    handRow.innerHTML = "";
    const playableSet = new Set(room.playableIds || []);
    (me?.hand || []).forEach((c) => {
      const canPlayNow = playableSet.has(c.id) || (highlightHint && room.hintCardId === c.id);
      handRow.appendChild(makeCardEl(c.face, c.altFace, canPlayNow, true, c.id, async () => {
        highlightHint = false; document.getElementById("hintStrip").style.display = "none";
        if (session.code === "LOCAL") {
          playTone("play");
          playLocalFallbackCard(c.id);
          return;
        }
        try {
          const out = await postJson("/api/rooms/" + room.code + "/play", {
            playerId: session.playerId, cardId: c.id, chosenColor: document.getElementById("wildPick").value
          });
          if (!out.ok) { playTone("bonk"); toast(out.error); }
          else { flippedIds.delete(c.id); drawTable(out.room, true); }
        } catch {
          playLocalFallbackCard(c.id);
        }
      }));
    });

    document.getElementById("logList").innerHTML = (room.log || []).map(x => '<div class="row"><span>' + x + '</span></div>').join("");
  }

  document.getElementById("nickInput").onchange = (e) => { profile.nickname = (e.target.value || "").trim() || randNick(); saveProfile(); };
  document.getElementById("randNickBtn").onclick = () => { profile.nickname = randNick(); saveProfile(); playTone("pop"); };
  document.getElementById("resetBtn").onclick = () => {
    try { localStorage.clear(); sessionStorage.clear(); } catch {}
    const fresh = freshProfile();
    try { localStorage.setItem(STORE_KEY, JSON.stringify(fresh)); } catch {}
    const next = new URL(location.href);
    next.searchParams.set("r", Date.now().toString());
    location.replace(next.toString());
  };
  document.getElementById("soundBtn").onclick = () => { profile.sound = !profile.sound; saveProfile(); if (profile.sound) playTone("play"); };
  document.getElementById("rulesToggle").onchange = (e) => { profile.showRules = e.target.checked; saveProfile(); if (latestRoom) drawTable(latestRoom, true); };
  document.getElementById("flipHandBtn").onclick = () => { flipHandAll = !flipHandAll; flippedIds.clear(); playTone("flip"); if (latestRoom) drawTable(latestRoom, true); };
  document.getElementById("joinCodeBtn").onclick = () => joinCode(document.getElementById("joinCodeInput").value);
  document.getElementById("hubBtn").onclick = () => { clearInterval(pollId); session = { code: null, playerId: null }; latestRoom = null; document.body.classList.remove("dark-side"); document.getElementById("tableView").style.display = "none"; document.getElementById("hubView").style.display = "block"; syncHub(); };
  document.getElementById("backHubBtn").onclick = () => document.getElementById("hubBtn").click();
  document.getElementById("pipBtn").onclick = () => { factPos += 1; drawHeaderStats(); playTone("flip"); };

  document.getElementById("hintBtn").onclick = () => {
    if (!latestRoom) return;
    const m = MODES.find(x => x.id === latestRoom.modeId);
    const strip = document.getElementById("hintStrip");
    strip.style.display = "flex";
    if (latestRoom.hintCardId) {
      highlightHint = true;
      strip.innerHTML = "<span><strong>💡 Hint:</strong> Playable card highlighted. " + (m?.hint || "") + "</span>";
      drawTable(latestRoom, true);
    } else {
      highlightHint = false;
      strip.innerHTML = "<span><strong>💡 Hint:</strong> Click Draw to draw a card. " + (m?.hint || "") + "</span>";
    }
  };

  document.getElementById("qrBtn").onclick = () => {
    document.getElementById("modalCode").textContent = session.code;
    document.getElementById("shareUrl").textContent = location.origin + "/?room=" + session.code;
    document.getElementById("qrModal").classList.add("open");
  };
  document.getElementById("closeQrBtn").onclick = () => document.getElementById("qrModal").classList.remove("open");

  document.getElementById("accountBtn").onclick = () => {
    document.getElementById("accUser").value = profile.accountUsername || profile.nickname;
    document.getElementById("accPin").value = "";
    document.getElementById("accModal").classList.add("open");
  };
  document.getElementById("closeAccBtn").onclick = () => document.getElementById("accModal").classList.remove("open");
  document.getElementById("saveAccBtn").onclick = async () => {
    const username = (document.getElementById("accUser").value || "").trim();
    const pin = document.getElementById("accPin").value;
    if (!username) return;
    const out = await postJson("/api/accounts", { username, pin });
    if (out.ok) {
      profile.accountUsername = out.account.username; profile.nickname = out.account.username; saveProfile();
      document.getElementById("accModal").classList.remove("open");
      toast("Account saved: " + out.account.username);
      syncHub();
    } else toast(out.error || "Account error");
  };

  document.getElementById("botBtn").onclick = async () => {
    if (session.code === "LOCAL" && latestRoom) {
      latestRoom.players.push({ id: "bot" + Date.now(), name: "Bot", isBot: true, cardCount: 7, calledUno: false, isTurn: false });
      latestRoom.version += 1; drawTable(latestRoom, true); return;
    }
    const o = await postJson("/api/rooms/" + session.code + "/bot", { playerId: session.playerId }); if (o.ok) drawTable(o.room, true);
  };
  document.getElementById("dealBtn").onclick = async () => {
    flipHandAll = false; highlightHint = false; flippedIds.clear();
    if (session.code === "LOCAL" && latestRoom) {
      openTable(buildLocalFallbackRoom(latestRoom.modeId, profile.nickname)); return;
    }
    const o = await postJson("/api/rooms/" + session.code + "/start", { playerId: session.playerId }); if (o.ok) drawTable(o.room, true);
  };
  document.getElementById("drawBtn").onclick = async () => {
    if (session.code === "LOCAL" && latestRoom) {
      const me = latestRoom.players.find(p => p.id === "me");
      if (me) { me.hand.push(makeLocalCard()); latestRoom.version += 1; playTone("play"); drawTable(latestRoom, true); }
      return;
    }
    const o = await postJson("/api/rooms/" + session.code + "/draw", { playerId: session.playerId }); if (!o.ok) { playTone("bonk"); toast(o.error); } else drawTable(o.room, true);
  };
  document.getElementById("unoBtn").onclick = async () => {
    playTone("star");
    if (session.code === "LOCAL" && latestRoom) {
      const me = latestRoom.players.find(p => p.id === "me");
      if (me) { me.calledUno = true; toast("UNO!"); drawTable(latestRoom, true); }
      return;
    }
    const o = await postJson("/api/rooms/" + session.code + "/uno", { playerId: session.playerId }); if (o.ok) drawTable(o.room, true);
  };
  document.getElementById("liarBtn").onclick = async () => {
    const o = await postJson("/api/rooms/" + session.code + "/liar", { playerId: session.playerId }); if (!o.ok) { playTone("bonk"); toast(o.error); } else drawTable(o.room, true);
  };

  drawHeaderStats();
  syncHub();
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
          pushEvent(room, `${room.players[pIdx].name} called UNO!`, "glow", "star", "Marked safe at 1 card.");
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