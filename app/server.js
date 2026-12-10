Here is the updated app/server.js (v2.1.0) adding a dedicated Welcome / Landing Index View at the start (#landingView) before entering the game hub (#homeView) or live table (#gameView), complete with your /assets/icon.png and /assets/logo.png branding, a quick Enter Arcade button, a Quick Join by Room Code box, rotating UNO fun facts, and instant navigation back anytime via Welcome.
Complete app/server.js (v2.1.0)
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v2.1.0";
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
  "UNO was created in 1971 by Merle Robbins at his family kitchen table—the whole household played together!",
  "The word 'UNO' means 'one' in Italian and Spanish, celebrating the moment you are down to your last card.",
  "Shouting 'UNO!' when reaching one card keeps everyone alert and makes the final turn super exciting.",
  "Flip-style decks let you switch between bright and bold sides so a single card can flip the mood of the room.",
  "Calling 'LIAR!' at the right moment can turn a sneaky bluff into a big card penalty."
];

const MODES = [
  {
    id: "wonder",
    name: "UNO Wonder",
    tag: "Magic Twists",
    image: "/assets/logo.png",
    fact: "Wonder cards bring sparkling surprise effects so every round feels fresh and lively!",
    desc: "Wonder cards trigger Wonder Surge draws, Miracle Swaps, and dual-sided flips.",
    rules: [
      "Wonder Surge sends +2 cards to the next player; Miracle Swap trades hands.",
      "Flip any card in your hand in 3D with ↻ to see its alternate side.",
      "Match color, symbol, or play a Wild to keep playing."
    ],
    hint: "Use Miracle Swap when your hand has lots of cards and a rival has only a few."
  },
  {
    id: "liars",
    name: "UNO Liars",
    tag: "Bluff & Catch",
    image: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a2/UNO_reverse_card.png/241px-UNO_reverse_card.png",
    fact: "Spotting a bluff—or pulling off a sneaky move—makes Liars mode full of laughs!",
    desc: "Play bold moves and call LIAR! when you think someone is bluffing.",
    rules: [
      "Click LIAR! after an opponent plays if you think they are bluffing.",
      "Caught bluffers draw +3 penalty cards.",
      "If the accused player was honest, the accuser draws +3 cards!"
    ],
    hint: "Watch for players who play super fast or right after drawing."
  },
  {
    id: "flip",
    name: "UNO Flip!",
    tag: "Light & Dark",
    image: "https://upload.wikimedia.org/wikipedia/commons/thumb/7/7c/UNO_cards_deck.svg/320px-UNO_cards_deck.svg.png",
    fact: "Flipping between Light Side and Dark Side changes both card colors and action power!",
    desc: "Switch between bright Light Side and neon Dark Side with +5 and Skip Everyone.",
    rules: [
      "Flip cards switch the table between Light Side and Dark Side.",
      "Dark Side brings Pink, Teal, Orange, and Purple cards with bigger penalties."
    ],
    hint: "Flip the table when you hold strong Dark Side cards."
  },
  {
    id: "original",
    name: "Original UNO",
    tag: "Classic Fun",
    image: "https://upload.wikimedia.org/wikipedia/commons/thumb/7/7c/UNO_cards_deck.svg/320px-UNO_cards_deck.svg.png",
    fact: "Original UNO is easy to pick up in minutes and fun for players of all ages!",
    desc: "Classic UNO with Skip, Reverse, +2, Wild, and Wild +4.",
    rules: [
      "Match the top card by color, symbol, or play a Wild.",
      "Call UNO! at 1 card so you don't get a +2 penalty."
    ],
    hint: "Match the active color first and save Wild +4 cards for big moments."
  },
  {
    id: "super_mario",
    name: "Super Mario UNO",
    tag: "Power-Ups",
    image: "/assets/icon.png",
    fact: "Star shields and Bowser moments bring classic arcade excitement to card night!",
    desc: "Super Star shields draws, Bowser hits rivals, and Blooper splashes.",
    rules: [
      "Super Star shields your next draw penalty; Bowser hits rivals (+2); Blooper hits next (+2)."
    ],
    hint: "Keep a Super Star shield ready when draw piles start growing."
  },
  {
    id: "no_mercy",
    name: "UNO No Mercy",
    tag: "Big Stacks",
    image: "https://upload.wikimedia.org/wikipedia/commons/thumb/7/7c/UNO_cards_deck.svg/320px-UNO_cards_deck.svg.png",
    fact: "Stacking draw cards builds suspense as everyone wonders who will take the pile!",
    desc: "Heavy draw stacking, +6/+10 wilds, and 25-card knockout.",
    rules: [
      "Draw penalties stack together; reaching 25 cards knocks a player out."
    ],
    hint: "Pass a draw stack along if you have another draw card."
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
  if (isDark && card.darkColor) {
    return { color: card.darkColor, value: card.darkValue };
  }
  return { color: card.color, value: card.value };
}

function nextIndex(room, steps = 1) {
  const n = room.players.length;
  return (((room.turn + steps * room.dir) % n) + n) % n;
}

function pushEvent(room, text, tone = "info", sound = "play", ruleTriggered = null, playAnim = null) {
  room.version += 1;
  room.lastActivity = Date.now();
  room.log.unshift(text);
  if (room.log.length > 25) room.log.length = 25;
  room.lastEvent = {
    id: crypto.randomUUID().slice(0, 8),
    text,
    tone,
    sound,
    ruleTriggered,
    playAnim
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

  const limit = room.modeId === "no_mercy" ? 25 : 40;
  if (p.hand.length >= limit && room.players.filter((x) => !x.eliminated).length > 1) {
    p.eliminated = true;
    pushEvent(room, `${p.name} reached ${p.hand.length} cards — out for this round!`, "danger", "bonk", "Knockout Rule: Reaching the hand limit knocks a player out of the round.");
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
    log: [`Table ${code} opened — ${modeObj.name}`]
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
  pushEvent(room, "Game started — have fun!", "glow", "fanfare", "Match Rule: Match color, symbol, or play a Wild card.");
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
  if (!room.started || room.winner) return { ok: false, error: "Click Play / Deal to start!" };
  if (playerIdx !== room.turn) return { ok: false, error: "Not your turn yet!" };
  const player = room.players[playerIdx];
  if (!player || player.eliminated) return { ok: false, error: "Seat inactive." };

  const cardIdx = player.hand.findIndex((c) => c.id === cardId);
  if (cardIdx === -1) return { ok: false, error: "Card not found." };

  const card = player.hand[cardIdx];
  const actualFace = face(card, room.isDark);
  const claimedColor = chosenColor || actualFace.color;
  const claimedValue = actualFace.value;

  if (!canPlay(room, card, claimedColor, claimedValue)) {
    return { ok: false, error: "Try matching the color, symbol, or a Wild!" };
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

  const playAnim = { color: room.activeColor, value: claimedValue };
  let advance = 1;
  let sound = "play";
  let ruleTriggered = `Played ${claimedValue.toUpperCase()} (${room.activeColor.toUpperCase()})`;

  if (claimedValue === "wonder_surge") {
    const victimIdx = nextIndex(room, 1);
    drawCards(room, victimIdx, 2);
    sound = "star";
    ruleTriggered = `Wonder Surge: ${room.players[victimIdx].name} drew +2 cards!`;
    pushEvent(room, `${player.name} cast WONDER SURGE (+2 to ${room.players[victimIdx].name})`, "glow", sound, ruleTriggered, playAnim);
    advance = 2;
  }

  if (claimedValue === "miracle_swap" && room.players.length > 1) {
    const targetIdx = nextIndex(room, 1);
    const tmp = player.hand;
    player.hand = room.players[targetIdx].hand;
    room.players[targetIdx].hand = tmp;
    sound = "star";
    ruleTriggered = `Miracle Swap: Traded hands with ${room.players[targetIdx].name}!`;
    pushEvent(room, `${player.name} swapped hands with ${room.players[targetIdx].name}`, "glow", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "reverse") {
    if (room.players.length === 2) {
      advance = 2;
      ruleTriggered = "2-Player Reverse: Acts like Skip so you play again!";
      pushEvent(room, `${player.name} reversed & skipped`, "glow", "boing", ruleTriggered, playAnim);
    } else {
      room.dir *= -1;
      sound = "boing";
      ruleTriggered = "Reverse Rule: Turn direction flipped around the table.";
      pushEvent(room, `${player.name} reversed direction`, "glow", sound, ruleTriggered, playAnim);
    }
  }

  if (claimedValue === "skip") {
    advance = 2;
    sound = "boing";
    ruleTriggered = "Skip Rule: Next player skips their turn.";
    pushEvent(room, `${player.name} skipped next turn`, "glow", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "skip_all") {
    advance = 0;
    sound = "boing";
    ruleTriggered = "Skip Everyone: Everyone else is skipped—you go again!";
    pushEvent(room, `${player.name} played SKIP EVERYONE`, "glow", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "flip" || claimedValue === "wild_flip") {
    room.isDark = !room.isDark;
    room.activeColor = room.isDark ? DARK_COLORS[0] : LIGHT_COLORS[0];
    sound = "flip";
    ruleTriggered = `Flip Rule: Table flipped to ${room.isDark ? "Dark Side" : "Light Side"}!`;
    pushEvent(room, `Flipped to ${room.isDark ? "DARK SIDE" : "LIGHT SIDE"}`, "glow", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "star") {
    player.hasStar = true;
    sound = "star";
    ruleTriggered = "Super Star Rule: Blocks the next draw penalty!";
    pushEvent(room, `${player.name} got a SUPER STAR`, "glow", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "bowser") {
    room.players.forEach((other, idx) => {
      if (idx !== playerIdx && !other.eliminated) drawCards(room, idx, 2);
    });
    sound = "bonk";
    ruleTriggered = "Bowser Rule: Other players draw +2 cards!";
    pushEvent(room, `${player.name} played BOWSER (+2 to rivals)`, "danger", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "blooper") {
    const targetIdx = nextIndex(room, 1);
    drawCards(room, targetIdx, 2);
    sound = "blooper";
    ruleTriggered = "Blooper Rule: Next player draws +2 cards!";
    pushEvent(room, `${player.name} splashed ${room.players[targetIdx].name} (+2)`, "danger", sound, ruleTriggered, playAnim);
  }

  let drawAmount = 0;
  if (claimedValue === "draw2") drawAmount = 2;
  if (claimedValue === "draw5") drawAmount = 5;
  if (claimedValue === "wild4") drawAmount = 4;
  if (claimedValue === "wild5") drawAmount = 5;
  if (claimedValue === "wild6") drawAmount = 6;
  if (claimedValue === "wild10") drawAmount = 10;

  if (drawAmount > 0) {
    const canStack = ["no_mercy", "super_mario", "wonder"].includes(room.modeId);
    if (canStack) {
      room.pendingDraw += drawAmount;
      sound = "bonk";
      ruleTriggered = `Draw Stack: Added +${drawAmount} (total stack +${room.pendingDraw}).`;
      pushEvent(room, `${player.name} stacked +${drawAmount} (Stack: +${room.pendingDraw})`, "danger", sound, ruleTriggered, playAnim);
    } else {
      const victimIdx = nextIndex(room, 1);
      const victim = room.players[victimIdx];
      if (victim.hasStar) {
        victim.hasStar = false;
        sound = "star";
        ruleTriggered = "Star Shield: Blocked the draw penalty!";
        pushEvent(room, `${victim.name}'s Star blocked +${drawAmount}`, "glow", sound, ruleTriggered, playAnim);
      } else {
        drawCards(room, victimIdx, drawAmount);
        sound = "bonk";
        ruleTriggered = `Draw Penalty: ${victim.name} drew +${drawAmount} cards.`;
        pushEvent(room, `${victim.name} drew +${drawAmount} cards`, "info", sound, ruleTriggered, playAnim);
      }
      advance = 2;
    }
  }

  if (player.hand.length === 1 && !player.calledUno) {
    drawCards(room, playerIdx, 2);
    sound = "liar";
    ruleTriggered = "UNO Rule: Forgot UNO! at 1 card (+2 penalty).";
    pushEvent(room, `${player.name} forgot UNO! (+2 penalty)`, "danger", sound, ruleTriggered, playAnim);
  }

  if (!room.lastEvent || room.lastEvent.playAnim !== playAnim) {
    pushEvent(room, `${player.name} played ${claimedValue.toUpperCase()}`, "info", sound, ruleTriggered, playAnim);
  }

  if (player.hand.length === 0) {
    room.winner = player.name;
    recordMatchResult(room, player.name);
    pushEvent(room, `${player.name} wins the game!`, "glow", "fanfare", "Victory Rule: First to 0 cards wins!", playAnim);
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
  if (!room.started || room.winner) return { ok: false, error: "Click Play / Deal to start!" };
  if (playerIdx !== room.turn) return { ok: false, error: "Not your turn yet!" };
  const player = room.players[playerIdx];

  if (room.pendingDraw > 0) {
    if (player.hasStar) {
      player.hasStar = false;
      pushEvent(room, `${player.name} blocked +${room.pendingDraw} with a Star!`, "glow", "star", "Star Shield: Blocked the draw stack.");
    } else {
      drawCards(room, playerIdx, room.pendingDraw);
      pushEvent(room, `${player.name} drew +${room.pendingDraw} cards`, "danger", "bonk", "Draw Stack: Took the stacked draw cards.");
    }
    room.pendingDraw = 0;
    room.turn = nextIndex(room, 1);
    runBotTurns(room);
    return { ok: true, room };
  }

  drawCards(room, playerIdx, 1);
  pushEvent(room, `${player.name} drew a card`, "info", "draw", "Draw Rule: Drew a card from the deck.");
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
    pushEvent(room, `LIAR! ${target.name} drew +3 cards!`, "danger", "liar", "UNO Liars Rule: Caught bluff draws +3 cards.");
  } else {
    drawCards(room, challengerIdx, 3);
    pushEvent(room, `False LIAR call — ${accuser.name} drew +3 cards!`, "danger", "liar", "UNO Liars Rule: False call draws +3 cards.");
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
        return ["no_mercy", "super_mario", "wonder"].includes(room.modeId) &&
          (f.value.includes("draw") || f.value.includes("wild") || f.value.includes("wonder"));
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
      losses: Number(a.losses || 0),
      gamesPlayed: Number(a.gamesPlayed || 0),
      history: (a.history || []).slice(0, 10)
    }))
    .sort((a, b) => b.wins - a.wins || b.gamesPlayed - a.gamesPlayed)
    .slice(0, 30);
}

function getOpenRooms() {
  const now = Date.now();
  const list = [];
  for (const [code, r] of rooms.entries()) {
    if (now - r.lastActivity > 1000 * 60 * 90) {
      rooms.delete(code);
      continue;
    }
    list.push({
      code: r.code,
      modeName: r.modeName,
      started: r.started,
      winner: r.winner,
      playerCount: r.players.length
    });
  }
  return list.slice(0, 24);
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
      res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "public, max-age=3600" });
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
  <title>Sedhai Games — UNO Playground (${APP_VERSION})</title>
  <link rel="icon" type="image/png" href="/assets/icon.png" />
  <style>
    :root {
      --bg: #0c1220;
      --surface: rgba(21, 31, 50, 0.88);
      --border: rgba(255, 255, 255, 0.14);
      --text: #f8fafc;
      --muted: #94a3b8;
      --gold: #fbbf24;
      --mint: #34d399;
      --sky: #38bdf8;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: "Fredoka", "Nunito", ui-rounded, system-ui, -apple-system, sans-serif;
      color: var(--text);
      background:
        radial-gradient(circle at 12% 10%, rgba(251, 191, 36, 0.16), transparent 40%),
        radial-gradient(circle at 88% 15%, rgba(56, 189, 248, 0.18), transparent 42%),
        linear-gradient(180deg, #0d1424 0%, #080d17 100%);
      overflow-x: hidden;
    }
    body.dark-side {
      background:
        radial-gradient(circle at 50% 0%, rgba(168, 85, 247, 0.22), transparent 48%),
        linear-gradient(180deg, #130b22 0%, #090611 100%);
    }
    body.shake { animation: shakeAnim 0.32s ease; }
    @keyframes shakeAnim {
      0%, 100% { transform: translateX(0); }
      25% { transform: translateX(-5px); }
      75% { transform: translateX(5px); }
    }

    header {
      position: sticky; top: 0; z-index: 25;
      backdrop-filter: blur(16px);
      background: rgba(10, 16, 29, 0.84);
      border-bottom: 1px solid var(--border);
      padding: 12px 20px;
      display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-size: 20px; font-weight: 800; color: var(--gold); }
    .brand-icon { width: 32px; height: 32px; border-radius: 9px; object-fit: cover; border: 1px solid var(--border); }
    .brand-logo { height: 28px; width: auto; border-radius: 7px; object-fit: contain; }
    .pill {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 700;
      background: rgba(255, 255, 255, 0.08); border: 1px solid var(--border); color: var(--text);
    }
    .container { max-width: 1240px; margin: 0 auto; padding: 20px; }
    .panel {
      background: var(--surface); border: 1px solid var(--border);
      border-radius: 22px; padding: 20px;
      box-shadow: 0 18px 40px rgba(0, 0, 0, 0.35);
      animation: fadeUp 0.28s ease both;
    }
    @keyframes fadeUp {
      from { opacity: 0; transform: translateY(10px); }
      to { opacity: 1; transform: translateY(0); }
    }

    /* Welcome Landing Index Hero */
    .hero-card {
      text-align: center;
      padding: 36px 24px;
      border-radius: 26px;
      background:
        radial-gradient(circle at 50% 0%, rgba(251, 191, 36, 0.2), transparent 55%),
        rgba(21, 31, 50, 0.9);
      border: 1px solid var(--border);
      box-shadow: 0 24px 50px rgba(0, 0, 0, 0.42);
      animation: fadeUp 0.3s ease both;
    }
    .hero-logo {
      max-height: 86px; width: auto; border-radius: 14px;
      margin: 0 auto 14px; display: block;
    }
    .hero-features {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px;
      margin: 24px 0; text-align: left;
    }
    .hero-feat {
      background: rgba(12, 18, 30, 0.75); border: 1px solid var(--border);
      border-radius: 16px; padding: 14px;
    }

    input, select, button {
      font: inherit; border-radius: 12px; border: 1px solid var(--border);
      padding: 9px 13px; background: rgba(11, 17, 29, 0.9); color: var(--text);
      transition: transform 0.14s ease, filter 0.18s ease, border-color 0.18s ease;
    }
    button {
      cursor: pointer; font-weight: 700; font-size: 13px;
      background: linear-gradient(135deg, #fbbf24, #f59e0b); color: #0f172a; border: none;
    }
    button:hover { transform: translateY(-2px); filter: brightness(1.05); }
    button:active { transform: scale(0.98); }
    button.play-btn { background: linear-gradient(135deg, #34d399, #10b981); color: #06281e; }
    button.secondary { background: rgba(30, 41, 59, 0.85); color: var(--text); border: 1px solid var(--border); }
    button.warn { background: #f59e0b; color: #111827; }
    button.danger { background: #ef4444; color: #fff; }
    button.hint-btn { background: #38bdf8; color: #082f49; }

    .profile-bar {
      display: flex; gap: 10px; align-items: center; flex-wrap: wrap;
      margin-bottom: 18px; padding: 14px 16px; border-radius: 18px;
      background: rgba(15, 23, 42, 0.72); border: 1px solid var(--border);
    }

    .games-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 18px;
      margin-top: 14px;
    }
    .big-flip-scene { height: 285px; perspective: 1000px; }
    .big-flip-inner {
      position: relative; width: 100%; height: 100%;
      transform-style: preserve-3d; transition: transform 0.55s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .big-flip-inner.flipped { transform: rotateY(180deg); }
    .big-face {
      position: absolute; inset: 0; backface-visibility: hidden; -webkit-backface-visibility: hidden;
      border-radius: 22px; padding: 18px; border: 2px solid rgba(255,255,255,0.2);
      display: flex; flex-direction: column; justify-content: space-between;
      box-shadow: 0 16px 32px rgba(0,0,0,0.35);
    }
    .mode-thumb {
      width: 56px; height: 42px; border-radius: 10px; object-fit: cover;
      background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(255,255,255,0.35);
    }
    .big-back {
      transform: rotateY(180deg);
      background: linear-gradient(155deg, #1e293b, #0f172a);
      overflow-y: auto;
    }
    .g-wonder { background: linear-gradient(155deg, #6366f1, #8b5cf6); }
    .g-liars { background: linear-gradient(155deg, #e11d48, #be123c); }
    .g-flip { background: linear-gradient(155deg, #0ea5e9, #2563eb); }
    .g-original { background: linear-gradient(155deg, #10b981, #059669); }
    .g-super_mario { background: linear-gradient(155deg, #ef4444, #d97706); }
    .g-no_mercy { background: linear-gradient(155deg, #7c3aed, #db2777); }

    .felt-table {
      margin: 16px 0; padding: 20px 16px; border-radius: 26px;
      background: radial-gradient(ellipse at center, rgba(16, 185, 129, 0.25), rgba(10, 22, 28, 0.92));
      border: 1px solid rgba(52, 211, 153, 0.3);
    }
    .seats { display: flex; justify-content: center; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
    .seat {
      background: rgba(12, 18, 29, 0.85); border: 1px solid var(--border);
      border-radius: 16px; padding: 10px 14px; min-width: 145px; text-align: center;
      transition: transform 0.2s ease, border-color 0.2s ease;
    }
    .seat.active { border-color: var(--mint); transform: translateY(-3px); box-shadow: 0 0 20px rgba(52,211,153,0.28); }
    .mini-fan { display: flex; justify-content: center; height: 28px; margin-top: 6px; }
    .mini-card {
      width: 18px; height: 26px; border-radius: 4px;
      background: #1e293b; border: 1px solid rgba(255,255,255,0.55); margin-left: -8px;
    }
    .mini-card:first-child { margin-left: 0; }
    .center-area { display: flex; justify-content: center; align-items: center; gap: 22px; flex-wrap: wrap; }

    .flip-scene { width: 90px; height: 130px; perspective: 800px; animation: cardIn 0.25s ease both; }
    @keyframes cardIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
    .flip-card {
      position: relative; width: 100%; height: 100%;
      transform-style: preserve-3d; transition: transform 0.45s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .flip-card.flipped { transform: rotateY(180deg); }
    .uno-card {
      position: absolute; inset: 0; backface-visibility: hidden; -webkit-backface-visibility: hidden;
      border-radius: 14px; padding: 8px; display: flex; flex-direction: column; justify-content: space-between;
      font-weight: 800; border: 2px solid rgba(255,255,255,0.88); cursor: pointer; user-select: none;
      box-shadow: 0 10px 22px rgba(0,0,0,0.38); transition: transform 0.18s ease, box-shadow 0.18s ease;
    }
    .uno-card.back-face { transform: rotateY(180deg); }
    .flip-scene:hover .flip-card:not(.flipped) { transform: translateY(-8px); }
    .flip-scene:hover .flip-card.flipped { transform: rotateY(180deg) translateY(-8px); }
    .flip-scene.hinted .uno-card.front-face { border-color: var(--mint); box-shadow: 0 0 22px rgba(52,211,153,0.75); }
    .flip-btn {
      align-self: flex-start; padding: 2px 6px; font-size: 10px; border-radius: 6px;
      background: rgba(15,23,42,0.72); color: #fff; border: 1px solid rgba(255,255,255,0.35);
    }
    .card-emblem {
      width: 28px; height: 28px; border-radius: 7px; object-fit: contain;
      background: rgba(255,255,255,0.92); padding: 2px; align-self: center;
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
      padding: 16px 10px 8px; min-height: 152px;
    }
    .fanned-hand .flip-scene { margin-left: -18px; transition: margin 0.2s ease, transform 0.2s ease; }
    .fanned-hand .flip-scene:first-child { margin-left: 0; }
    .fanned-hand:hover .flip-scene { margin-left: 5px; }
    .fanned-hand:hover .flip-scene:first-child { margin-left: 0; }

    .helper-buddy {
      position: fixed; left: 18px; bottom: 18px; z-index: 35;
      display: flex; align-items: flex-end; gap: 10px; max-width: 340px;
      animation: floatBob 3.2s ease-in-out infinite;
    }
    @keyframes floatBob {
      0%, 100% { transform: translateY(0px); }
      50% { transform: translateY(-7px); }
    }
    .helper-avatar {
      width: 52px; height: 52px; border-radius: 50%; flex-shrink: 0;
      background: linear-gradient(135deg, #38bdf8, #818cf8);
      border: 2px solid #fff; display: flex; align-items: center; justify-content: center;
      overflow: hidden; cursor: pointer; box-shadow: 0 10px 24px rgba(56,189,248,0.4);
    }
    .helper-avatar img { width: 100%; height: 100%; object-fit: cover; }
    .helper-bubble {
      background: rgba(15, 23, 42, 0.94); border: 1px solid rgba(56, 189, 248, 0.45);
      border-radius: 16px; padding: 10px 13px; font-size: 12px; line-height: 1.4;
      box-shadow: 0 12px 28px rgba(0,0,0,0.45);
    }

    .subgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 18px; margin-top: 18px; }
    .list-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--border); font-size: 13px; }
    footer {
      max-width: 1240px; margin: 12px auto 32px; padding: 0 20px;
      display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;
      font-size: 12px; color: var(--muted);
    }
    .modal-backdrop {
      position: fixed; inset: 0; z-index: 45; display: none; align-items: center; justify-content: center;
      background: rgba(2, 6, 12, 0.72); backdrop-filter: blur(6px); padding: 16px;
    }
    .modal-backdrop.open { display: flex; }
    .modal-card {
      width: 100%; max-width: 400px; background: var(--surface); border: 1px solid var(--border);
      border-radius: 20px; padding: 22px; text-align: center;
    }
    .toast {
      position: fixed; right: 20px; bottom: 20px; z-index: 50;
      padding: 12px 16px; border-radius: 12px; font-weight: 700; font-size: 13px;
      background: #0f172a; border: 1px solid var(--gold); color: var(--text);
      opacity: 0; transform: translateY(10px); transition: all 0.2s ease; pointer-events: none;
    }
    .toast.show { opacity: 1; transform: translateY(0); }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <img src="/assets/icon.png" alt="Sedhai Games Icon" class="brand-icon" onerror="this.style.display='none'" />
      <img src="/assets/logo.png" alt="Sedhai Games Logo" class="brand-logo" onerror="this.style.display='none'" />
      <span>Sedhai Games</span>
      <span class="pill">uno.sedhai.com</span>
      <span class="pill" style="color:var(--gold)">${APP_VERSION}</span>
      <span class="pill" style="color:var(--mint)">100+ Players</span>
    </div>
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);cursor:pointer">
        <input id="rulesAsPlayedToggle" type="checkbox" checked />
        <span>Show Rules as Played</span>
      </label>
      <button id="soundToggleBtn" class="secondary" style="padding:7px 11px;font-size:12px">🔊 Sound</button>
      <button id="accountModalBtn" class="secondary" style="padding:7px 11px;font-size:12px">👤 Account</button>
      <button id="welcomeNavBtn" class="secondary" style="padding:7px 11px;font-size:12px">✨ Welcome</button>
      <button id="homeNavBtn" class="secondary" style="padding:7px 11px;font-size:12px">🃏 Games</button>
    </div>
  </header>

  <div class="container">
    <div class="profile-bar">
      <span style="font-size:12px;color:var(--muted)">Nickname:</span>
      <input id="nicknameInput" style="max-width:170px;font-weight:700" />
      <button id="shuffleNickBtn" class="secondary" title="Generate random nickname">🎲 Random</button>
      <button id="hardResetBtn" class="secondary" style="padding:8px 11px;font-size:12px">♻ Hard Reset Local</button>
      <span id="accountStatusPill" class="pill">Auto-Saved in Browser</span>
      <span style="margin-left:auto;font-size:12px;color:var(--muted)">
        Wins: <strong id="localWinsText" style="color:var(--mint)">0</strong> • Games: <strong id="localGamesText" style="color:var(--gold)">0</strong>
      </span>
    </div>

    <!-- LANDING / WELCOME INDEX PAGE -->
    <div id="landingView">
      <div class="hero-card">
        <img src="/assets/logo.png" alt="Sedhai Games" class="hero-logo" onerror="this.style.display='none'" />
        <span class="pill" style="color:var(--gold);margin-bottom:8px">Welcome to Sedhai Games • ${APP_VERSION}</span>
        <h1 style="margin:8px 0 10px 0;font-size:32px;color:var(--text)">Play UNO Together with Friends & Bots</h1>
        <p style="margin:0 auto;max-width:620px;font-size:15px;color:var(--muted);line-height:1.55">
          Flip 3D cards, explore UNO Wonder, UNO Liars, and UNO Flip!, pick up tips from Pip, and track wins on the leaderboard.
        </p>

        <div style="display:flex;justify-content:center;gap:12px;flex-wrap:wrap;margin-top:22px">
          <button id="enterArcadeBtn" class="play-btn" style="padding:12px 22px;font-size:15px">▶ Enter Game Hub</button>
          <input id="landingJoinCode" placeholder="Enter Room Code" style="width:155px;text-transform:uppercase;font-weight:700;text-align:center" />
          <button id="landingJoinBtn" class="secondary" style="padding:12px 18px">Join Table</button>
        </div>

        <div class="hero-features">
          <div class="hero-feat">
            <strong style="color:var(--gold)">🃏 3D Flip & Fanned Cards</strong>
            <p style="margin:6px 0 0 0;font-size:12px;color:var(--muted)">Flip cards in 3D, view rules and fun UNO facts, and play from your seat view.</p>
          </div>
          <div class="hero-feat">
            <strong style="color:var(--mint)">🏆 Stats & Leaderboard</strong>
            <p style="margin:6px 0 0 0;font-size:12px;color:var(--muted)">Auto-saves local progress in your browser or sync an optional account.</p>
          </div>
          <div class="hero-feat">
            <strong style="color:var(--sky)">🔊 Sounds & Pip Helper</strong>
            <p style="margin:6px 0 0 0;font-size:12px;color:var(--muted)">Tap Pip anytime for UNO trivia, hints, and playful sound effects.</p>
          </div>
        </div>

        <div id="landingFactBox" class="list-row" style="justify-content:center;border:none;color:#bae6fd;font-size:13px"></div>
      </div>
    </div>

    <!-- HOME / GAME SELECTOR VIEW -->
    <div id="homeView" style="display:none">
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div>
            <h2 style="margin:0;font-size:24px;color:var(--gold)">Pick a Card Game & Flip for Facts & Rules!</h2>
            <p style="margin:4px 0 0 0;font-size:13px;color:var(--muted)">Tap <strong>Flip Card</strong> to see rules and fun UNO facts, or click <strong>Play</strong> to jump in.</p>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <input id="quickJoinCode" placeholder="Room Code" style="width:125px;text-transform:uppercase;font-weight:700" />
            <button id="quickJoinBtn" class="secondary">Join Code</button>
          </div>
        </div>

        <div id="bigFlipGrid" class="games-grid"></div>
      </div>

      <div class="subgrid">
        <div class="panel">
          <h3 style="margin-top:0">🏆 Leaderboard</h3>
          <div id="leaderboardBox"></div>
        </div>

        <div class="panel">
          <h3 style="margin-top:0">📜 Your Match History</h3>
          <div id="historyBox"></div>
        </div>

        <div class="panel">
          <h3 style="margin-top:0">🌐 Active Rooms</h3>
          <div id="openRoomsBox"></div>
        </div>
      </div>
    </div>

    <!-- GAME TABLE VIEW -->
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
              Active Color: <strong id="activeColor" style="text-transform:uppercase;color:var(--text)"></strong>
              • <span id="perspectiveLabel">Seat View</span>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button id="flipAllBtn" class="secondary">↻ Flip Hand</button>
            <button id="qrBtn" class="secondary">Invite QR</button>
            <button id="addBotBtn" class="secondary">+ Bot</button>
            <button id="startBtn" class="play-btn">▶ Play / Deal</button>
            <button id="leaveBtn" class="secondary">Lobby</button>
          </div>
        </div>

        <div id="ruleAsPlayedBox" class="list-row" style="display:none;background:rgba(251,191,36,0.12);border:1px solid rgba(251,191,36,0.35);border-radius:12px;padding:10px 14px;margin-top:12px"></div>
        <div id="hintBanner" class="list-row" style="display:none;background:rgba(52,211,153,0.14);border:1px solid rgba(52,211,153,0.4);border-radius:12px;padding:10px 14px;margin-top:10px"></div>

        <div class="felt-table">
          <div id="opponentsRow" class="seats"></div>
          <div class="center-area">
            <div>
              <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:var(--muted);margin-bottom:6px;text-align:center">Discard</div>
              <div id="topCardBox"></div>
            </div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;max-width:430px">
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
    <span id="seedVersionText">Seed: ${APP_VERSION} • Ready</span>
  </footer>

  <div class="helper-buddy">
    <div id="helperAvatar" class="helper-avatar" title="Tap Pip for a tip or UNO fact!">
      <img src="/assets/icon.png" alt="Pip" onerror="this.parentNode.textContent='🃏'" />
    </div>
    <div id="helperBubble" class="helper-bubble">
      <strong>Pip:</strong> Welcome! Click <strong>Enter Game Hub</strong> or tap me for a fun UNO fact!
    </div>
  </div>

  <div id="accountModal" class="modal-backdrop">
    <div class="modal-card" style="text-align:left">
      <h3 style="margin-top:0">Player Account</h3>
      <p style="font-size:12px;color:var(--muted)">Local stats save automatically in your browser. Create or sign in with an account to track wins and match history on the leaderboard.</p>
      <div style="display:flex;flex-direction:column;gap:10px">
        <input id="accUserInput" placeholder="Account Username" />
        <input id="accPinInput" type="password" placeholder="Optional PIN / Passcode" />
        <button id="saveAccountBtn">Save / Sign In Account</button>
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
  const STORAGE_KEY = "sedhai_uno_local_" + BUILD_VERSION;

  function randomNickname() {
    const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
    const ani = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
    const num = Math.floor(10 + Math.random() * 89);
    return adj + ani + num;
  }

  function seedDefaultLocalProfile() {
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

  function loadLocalProfile() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      if (saved.buildVersion !== BUILD_VERSION) {
        return seedDefaultLocalProfile();
      }
      return {
        buildVersion: BUILD_VERSION,
        nickname: saved.nickname || randomNickname(),
        accountUsername: saved.accountUsername || "",
        wins: Number(saved.wins || 0),
        gamesPlayed: Number(saved.gamesPlayed || 0),
        history: Array.isArray(saved.history) ? saved.history : [],
        sound: saved.sound !== false,
        rulesAsPlayed: saved.rulesAsPlayed !== false
      };
    } catch {
      return seedDefaultLocalProfile();
    }
  }

  let localProfile = loadLocalProfile();
  function saveLocalProfile() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(localProfile)); } catch {}
    renderProfileBar();
  }

  let MODES = [];
  let FACTS = [];
  let session = { code: null, playerId: null };
  let latestRoom = null;
  let lastRenderedVersion = -1;
  let pollTimer = null;
  let lastEventId = null;
  let showHintHighlight = false;
  let flipAllCards = false;
  const flippedCardIds = new Set();
  const bigFlippedModes = new Set();
  let factIdx = 0;
  let audioCtx = null;

  function showView(viewId) {
    document.getElementById("landingView").style.display = viewId === "landing" ? "block" : "none";
    document.getElementById("homeView").style.display = viewId === "home" ? "block" : "none";
    document.getElementById("gameView").style.display = viewId === "game" ? "block" : "none";
  }

  function glyphFor(val) {
    if (val === "star") return "★";
    if (val === "bowser") return "♛";
    if (val === "blooper") return "❖";
    if (val.includes("wonder") || val.includes("miracle")) return "✦";
    return "◆";
  }

  function playSound(kind) {
    if (!localProfile.sound) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain); gain.connect(audioCtx.destination);
      if (kind === "boing" || kind === "flip") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(220, now);
        osc.frequency.exponentialRampToValueAtTime(520, now + 0.14);
        gain.gain.setValueAtTime(0.11, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        osc.start(now); osc.stop(now + 0.22);
      } else if (kind === "bonk" || kind === "liar") {
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(230, now);
        osc.frequency.exponentialRampToValueAtTime(90, now + 0.22);
        gain.gain.setValueAtTime(0.1, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
        osc.start(now); osc.stop(now + 0.24);
      } else if (kind === "star" || kind === "fanfare") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(523.25, now);
        osc.frequency.setValueAtTime(659.25, now + 0.08);
        osc.frequency.setValueAtTime(783.99, now + 0.16);
        gain.gain.setValueAtTime(0.11, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
        osc.start(now); osc.stop(now + 0.34);
      } else {
        osc.type = "sine";
        osc.frequency.setValueAtTime(420, now);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
        osc.start(now); osc.stop(now + 0.1);
      }
    } catch {}
  }

  function showToast(text) {
    const el = document.getElementById("toast");
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2200);
  }

  function setHelperMessage(msg) {
    document.getElementById("helperBubble").innerHTML = "<strong>Pip:</strong> " + msg;
  }

  document.getElementById("helperAvatar").onclick = () => {
    playSound("boing");
    if (FACTS.length > 0) {
      setHelperMessage("Fun UNO Fact: " + FACTS[factIdx % FACTS.length]);
      factIdx += 1;
    }
  };

  function renderProfileBar() {
    document.getElementById("nicknameInput").value = localProfile.nickname;
    document.getElementById("localWinsText").textContent = localProfile.wins;
    document.getElementById("localGamesText").textContent = localProfile.gamesPlayed;
    document.getElementById("soundToggleBtn").textContent = localProfile.sound ? "🔊 Sound" : "🔇 Mute";
    document.getElementById("rulesAsPlayedToggle").checked = localProfile.rulesAsPlayed;
    document.getElementById("seedVersionText").textContent = "Seed: " + BUILD_VERSION + " • Ready";
    document.getElementById("accountStatusPill").textContent = localProfile.accountUsername
      ? ("Account: " + localProfile.accountUsername)
      : "Auto-Saved in Browser";
  }

  function renderBigFlipCards() {
    const grid = document.getElementById("bigFlipGrid");
    grid.innerHTML = "";
    MODES.forEach((m) => {
      const isFlipped = bigFlippedModes.has(m.id);
      const scene = document.createElement("div");
      scene.className = "big-flip-scene";

      const inner = document.createElement("div");
      inner.className = "big-flip-inner" + (isFlipped ? " flipped" : "");

      const front = document.createElement("div");
      front.className = "big-face g-" + (m.id || "wonder");
      front.innerHTML =
        '<div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">' +
        '<span class="pill">' + (m.tag || "UNO") + '</span>' +
        '<img src="' + (m.image || "/assets/logo.png") + '" alt="' + m.name + '" class="mode-thumb" referrerpolicy="no-referrer" onerror="this.src=\'/assets/logo.png\'" />' +
        '</div>' +
        '<h3 style="margin:10px 0 6px 0;font-size:21px">' + m.name + '</h3>' +
        '<p style="margin:0;font-size:13px;opacity:0.95;line-height:1.4">' + m.desc + '</p>' +
        '</div>' +
        '<div style="display:flex;gap:8px;margin-top:12px"></div>';
      const frontActions = front.lastChild;

      const flipBtnFront = document.createElement("button");
      flipBtnFront.type = "button";
      flipBtnFront.className = "secondary";
      flipBtnFront.textContent = "↻ Flip Card";
      flipBtnFront.onclick = () => {
        bigFlippedModes.add(m.id);
        playSound("flip");
        renderBigFlipCards();
      };

      const playBtnFront = document.createElement("button");
      playBtnFront.type = "button";
      playBtnFront.className = "play-btn";
      playBtnFront.textContent = "▶ Play";
      playBtnFront.onclick = () => launchModeRoom(m.id);

      frontActions.appendChild(flipBtnFront);
      frontActions.appendChild(playBtnFront);

      const back = document.createElement("div");
      back.className = "big-face big-back";
      back.innerHTML =
        '<div><strong style="color:var(--gold);font-size:15px">' + m.name + ' — Rules & Facts</strong>' +
        '<p style="font-size:12px;color:#bae6fd;margin:6px 0">✨ ' + (m.fact || "") + '</p>' +
        '<ul style="margin:6px 0 0 16px;padding:0;font-size:12px;color:#e2e8f0;line-height:1.45">' +
        (m.rules || []).map(r => "<li>" + r + "</li>").join("") +
        '</ul></div><div style="display:flex;gap:8px;margin-top:10px"></div>';
      const backActions = back.lastChild;

      const flipBtnBack = document.createElement("button");
      flipBtnBack.type = "button";
      flipBtnBack.className = "secondary";
      flipBtnBack.textContent = "↺ Front";
      flipBtnBack.onclick = () => {
        bigFlippedModes.delete(m.id);
        playSound("flip");
        renderBigFlipCards();
      };

      const playBtnBack = document.createElement("button");
      playBtnBack.type = "button";
      playBtnBack.className = "play-btn";
      playBtnBack.textContent = "▶ Play";
      playBtnBack.onclick = () => launchModeRoom(m.id);

      backActions.appendChild(flipBtnBack);
      backActions.appendChild(playBtnBack);

      inner.appendChild(front);
      inner.appendChild(back);
      scene.appendChild(inner);
      grid.appendChild(scene);
    });
  }

  function renderLeaderboardAndHistory(leaderboard, openRooms) {
    const lbHtml = (leaderboard || []).length
      ? leaderboard.map((row, idx) =>
        '<div class="list-row"><span><strong>#' + (idx + 1) + ' ' + row.username + '</strong> <span style="color:var(--muted)">(' + row.gamesPlayed + 'g)</span></span><strong style="color:var(--mint)">' + row.wins + 'W</strong></div>'
      ).join("")
      : '<div style="font-size:12px;color:var(--muted)">No accounts yet—create one anytime!</div>';
    document.getElementById("leaderboardBox").innerHTML = lbHtml;
    document.getElementById("gameLeaderboardBox").innerHTML = lbHtml;

    const myAcc = (leaderboard || []).find(
      r => r.username.toLowerCase() === (localProfile.accountUsername || localProfile.nickname).toLowerCase()
    );
    const histItems = (myAcc?.history && myAcc.history.length) ? myAcc.history : localProfile.history;
    document.getElementById("historyBox").innerHTML = histItems.length
      ? histItems.slice(0, 8).map(h =>
        '<div class="list-row"><span>' + h.modeName + ' • <strong>' + h.winner + '</strong></span><span class="pill" style="color:' + (h.won ? "var(--mint)" : "var(--gold)") + '">' + (h.won ? "WON" : "PLAYED") + '</span></div>'
      ).join("")
      : '<div style="font-size:12px;color:var(--muted)">Play a match to start your history!</div>';

    document.getElementById("openRoomsBox").innerHTML = (openRooms || []).length
      ? openRooms.map(r =>
        '<div class="list-row"><span><strong>' + r.code + '</strong> • ' + r.modeName + ' (' + r.playerCount + 'p)</span><button class="secondary" style="padding:5px 10px;font-size:11px" onclick="joinByCode(\'' + r.code + '\')">Join</button></div>'
      ).join("")
      : '<div style="font-size:12px;color:var(--muted)">Tap Play on any card to open a room!</div>';
  }

  async function api(url, body) {
    const res = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {})
    });
    return res.json();
  }

  async function refreshHomeMeta() {
    const res = await fetch("/api/bootstrap");
    const data = await res.json();
    if (!data.ok) return;
    MODES = data.modes;
    FACTS = data.facts || [];
    if (FACTS.length > 0) {
      document.getElementById("landingFactBox").textContent = "✨ Did you know? " + FACTS[0];
    }
    renderBigFlipCards();
    renderLeaderboardAndHistory(data.leaderboard, data.openRooms);
  }

  async function launchModeRoom(modeId) {
    const nick = (document.getElementById("nicknameInput").value || localProfile.nickname || randomNickname()).trim();
    localProfile.nickname = nick;
    saveLocalProfile();
    const out = await api("/api/rooms/create", { name: nick, modeId });
    if (out.ok) {
      session = { code: out.room.code, playerId: out.playerId };
      enterRoom(out.room);
    }
  }

  window.joinByCode = async function(code) {
    const clean = (code || "").trim().toUpperCase();
    if (!clean) return;
    const nick = (document.getElementById("nicknameInput").value || localProfile.nickname || randomNickname()).trim();
    localProfile.nickname = nick;
    saveLocalProfile();
    const out = await api("/api/rooms/join", { name: nick, code: clean });
    if (out.ok) {
      session = { code: out.room.code, playerId: out.playerId };
      enterRoom(out.room);
    } else showToast(out.error || "Room not found");
  };

  function cardCenterHtml(val) {
    return '<img src="/assets/logo.png" alt="UNO" class="card-emblem" referrerpolicy="no-referrer" onerror="this.outerHTML=\'<span style=font-size:18px>' + val.toUpperCase() + '</span>\'" />';
  }

  function renderStaticCard(f) {
    const scene = document.createElement("div");
    scene.className = "flip-scene";
    scene.innerHTML =
      '<div class="flip-card"><div class="uno-card front-face c-' + (f.color || "wild") + '">' +
      '<span style="font-size:13px">' + f.value.toUpperCase() + '</span>' +
      cardCenterHtml(f.value) +
      '<span style="text-align:right;font-size:10px">' + (f.color || "WILD").toUpperCase() + '</span>' +
      '</div></div>';
    return scene;
  }

  function renderInteractiveFlipCard(cardObj, isHinted, fanAngle, onPlay) {
    const f = cardObj.face;
    const alt = cardObj.altFace || f;
    const isFlipped = flipAllCards || flippedCardIds.has(cardObj.id);
    const scene = document.createElement("div");
    scene.className = "flip-scene" + (isHinted ? " hinted" : "");
    scene.style.transform = "rotate(" + fanAngle + "deg)";

    const flipper = document.createElement("div");
    flipper.className = "flip-card" + (isFlipped ? " flipped" : "");

    const front = document.createElement("div");
    front.className = "uno-card front-face c-" + (f.color || "wild");
    const btnF = document.createElement("button");
    btnF.type = "button"; btnF.className = "flip-btn"; btnF.textContent = "↻";
    btnF.onclick = (e) => {
      e.stopPropagation();
      if (flippedCardIds.has(cardObj.id)) flippedCardIds.delete(cardObj.id); else flippedCardIds.add(cardObj.id);
      playSound("flip"); renderRoom(latestRoom, true);
    };
    front.appendChild(btnF);
    front.insertAdjacentHTML("beforeend",
      '<span style="font-size:13px">' + f.value.toUpperCase() + '</span>' +
      cardCenterHtml(f.value) +
      '<span style="text-align:right;font-size:10px">' + (f.color || "WILD").toUpperCase() + '</span>'
    );
    front.onclick = onPlay;

    const back = document.createElement("div");
    back.className = "uno-card back-face c-" + (alt.color || "wild");
    const btnB = document.createElement("button");
    btnB.type = "button"; btnB.className = "flip-btn"; btnB.textContent = "↺";
    btnB.onclick = (e) => {
      e.stopPropagation();
      flippedCardIds.delete(cardObj.id); flipAllCards = false;
      playSound("flip"); renderRoom(latestRoom, true);
    };
    back.appendChild(btnB);
    back.insertAdjacentHTML("beforeend",
      '<span style="font-size:13px">' + alt.value.toUpperCase() + '</span>' +
      cardCenterHtml(alt.value) +
      '<span style="text-align:right;font-size:10px">' + (alt.color || "WILD").toUpperCase() + '</span>'
    );
    back.onclick = onPlay;

    flipper.appendChild(front); flipper.appendChild(back); scene.appendChild(flipper);
    return scene;
  }

  function orderFromPerspective(players, myId) {
    const i = players.findIndex(p => p.id === myId);
    if (i === -1) return players;
    return players.slice(i + 1).concat(players.slice(0, i));
  }

  function enterRoom(room) {
    showHintHighlight = false; flipAllCards = false; flippedCardIds.clear();
    lastRenderedVersion = -1;
    document.getElementById("hintBanner").style.display = "none";
    showView("game");
    renderRoom(room, true);
    clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      if (!session.code) return;
      const res = await fetch("/api/rooms/" + session.code + "?playerId=" + session.playerId);
      const data = await res.json();
      if (data.ok && data.room.version !== lastRenderedVersion) {
        renderRoom(data.room, false);
      }
    }, 1050);
  }

  function renderRoom(room, force) {
    if (!room) return;
    if (!force && room.version === lastRenderedVersion) return;
    lastRenderedVersion = room.version;
    latestRoom = room;

    document.body.classList.toggle("dark-side", Boolean(room.isDark));
    document.getElementById("roomTitle").textContent = room.modeName + " — " + room.code;
    document.getElementById("activeColor").textContent = room.activeColor;
    document.getElementById("sideBadge").textContent = room.isDark ? "DARK SIDE" : "LIGHT SIDE";
    document.getElementById("dirBadge").textContent = room.dir === 1 ? "↻ CLOCKWISE" : "↺ COUNTER-CW";

    const me = room.players.find(p => p.id === session.playerId);
    document.getElementById("perspectiveLabel").textContent = me ? (me.name + "'s Seat") : "Room";

    const stackBadge = document.getElementById("stackBadge");
    if (room.pendingDraw > 0) { stackBadge.style.display = "inline-flex"; stackBadge.textContent = "STACK +" + room.pendingDraw; }
    else stackBadge.style.display = "none";

    document.getElementById("liarBtn").style.display = room.canChallengeLiar ? "inline-block" : "none";

    const ruleBox = document.getElementById("ruleAsPlayedBox");
    if (localProfile.rulesAsPlayed && room.lastEvent?.ruleTriggered) {
      ruleBox.style.display = "flex";
      ruleBox.innerHTML = "<span><strong>Rule in Play:</strong> " + room.lastEvent.ruleTriggered + "</span>";
    } else ruleBox.style.display = "none";

    const winEl = document.getElementById("winnerBanner");
    if (room.winner) {
      winEl.style.display = "block";
      winEl.textContent = "🏆 " + room.winner + " wins the game!";
      if (room.lastEvent && room.lastEvent.id !== lastEventId) {
        const won = me && room.winner === me.name;
        localProfile.gamesPlayed += 1;
        if (won) localProfile.wins += 1;
        localProfile.history = [
          { modeName: room.modeName, winner: room.winner, won },
          ...localProfile.history
        ].slice(0, 20);
        saveLocalProfile();
      }
    } else winEl.style.display = "none";

    if (room.lastEvent && room.lastEvent.id !== lastEventId) {
      lastEventId = room.lastEvent.id;
      showToast(room.lastEvent.text);
      setHelperMessage(room.lastEvent.text);
      playSound(room.lastEvent.sound || "play");
      if (room.lastEvent.tone === "danger") {
        document.body.classList.remove("shake"); void document.body.offsetWidth; document.body.classList.add("shake");
      }
    }

    document.getElementById("opponentsRow").innerHTML = orderFromPerspective(room.players, session.playerId).map(p => {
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
        (p.eliminated ? '<span class="pill" style="color:#fca5a5">OUT</span>' : '') +
        '</div></div>';
    }).join("");

    const topBox = document.getElementById("topCardBox");
    topBox.innerHTML = "";
    if (room.topCard) topBox.appendChild(renderStaticCard(room.topCard));

    const hand = me?.hand || [];
    const handBox = document.getElementById("handBox");
    handBox.innerHTML = "";
    hand.forEach((c, idx) => {
      const mid = (hand.length - 1) / 2;
      const angle = hand.length > 1 ? ((idx - mid) / Math.max(mid, 1)) * 8 : 0;
      const isHinted = showHintHighlight && room.hintCardId === c.id;
      handBox.appendChild(renderInteractiveFlipCard(c, isHinted, angle, async () => {
        showHintHighlight = false; document.getElementById("hintBanner").style.display = "none";
        const out = await api("/api/rooms/" + room.code + "/play", {
          playerId: session.playerId, cardId: c.id, chosenColor: document.getElementById("wildColorPick").value
        });
        if (!out.ok) { playSound("bonk"); showToast(out.error); }
        else { flippedCardIds.delete(c.id); renderRoom(out.room, true); }
      }));
    });

    document.getElementById("logBox").innerHTML = (room.log || []).map(l => '<div class="list-row"><span>' + l + '</span></div>').join("");
  }

  document.getElementById("nicknameInput").onchange = (e) => {
    localProfile.nickname = (e.target.value || "").trim() || randomNickname();
    saveLocalProfile();
  };
  document.getElementById("shuffleNickBtn").onclick = () => {
    localProfile.nickname = randomNickname();
    saveLocalProfile();
    playSound("pop");
  };
  document.getElementById("hardResetBtn").onclick = () => {
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    localProfile = seedDefaultLocalProfile();
    saveLocalProfile();
    playSound("boing");
    showToast("Hard reset complete — re-seeded " + BUILD_VERSION);
    refreshHomeMeta();
  };
  document.getElementById("soundToggleBtn").onclick = () => {
    localProfile.sound = !localProfile.sound;
    saveLocalProfile();
    if (localProfile.sound) playSound("play");
  };
  document.getElementById("rulesAsPlayedToggle").onchange = (e) => {
    localProfile.rulesAsPlayed = e.target.checked;
    saveLocalProfile();
    if (latestRoom) renderRoom(latestRoom, true);
  };
  document.getElementById("flipAllBtn").onclick = () => {
    flipAllCards = !flipAllCards; flippedCardIds.clear(); playSound("flip");
    if (latestRoom) renderRoom(latestRoom, true);
  };

  document.getElementById("enterArcadeBtn").onclick = () => {
    playSound("pop");
    showView("home");
    refreshHomeMeta();
  };
  document.getElementById("landingJoinBtn").onclick = () => joinByCode(document.getElementById("landingJoinCode").value);
  document.getElementById("quickJoinBtn").onclick = () => joinByCode(document.getElementById("quickJoinCode").value);

  document.getElementById("welcomeNavBtn").onclick = () => {
    clearInterval(pollTimer);
    session = { code: null, playerId: null }; latestRoom = null;
    document.body.classList.remove("dark-side");
    showView("landing");
    refreshHomeMeta();
  };

  document.getElementById("homeNavBtn").onclick = () => {
    clearInterval(pollTimer);
    session = { code: null, playerId: null }; latestRoom = null;
    document.body.classList.remove("dark-side");
    showView("home");
    refreshHomeMeta();
  };
  document.getElementById("leaveBtn").onclick = () => document.getElementById("homeNavBtn").click();

  document.getElementById("hintBtn").onclick = () => {
    if (!latestRoom) return;
    const m = MODES.find(x => x.id === latestRoom.modeId);
    const b = document.getElementById("hintBanner");
    b.style.display = "flex";
    if (latestRoom.hintCardId) {
      showHintHighlight = true;
      b.innerHTML = "<span><strong>💡 Hint:</strong> A playable card is glowing green! " + (m?.hint || "") + "</span>";
      renderRoom(latestRoom, true);
    } else {
      showHintHighlight = false;
      b.innerHTML = "<span><strong>💡 Hint:</strong> Click Draw Card. " + (m?.hint || "") + "</span>";
    }
    playSound("play");
  };

  document.getElementById("accountModalBtn").onclick = () => {
    document.getElementById("accUserInput").value = localProfile.accountUsername || localProfile.nickname;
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
      localProfile.accountUsername = out.account.username;
      localProfile.nickname = out.account.username;
      saveLocalProfile();
      document.getElementById("accountModal").classList.remove("open");
      showToast("Account ready: " + out.account.username);
      refreshHomeMeta();
    } else showToast(out.error || "Could not save account");
  };

  document.getElementById("qrBtn").onclick = () => {
    const shareUrl = location.origin + "/?room=" + session.code;
    document.getElementById("modalCode").textContent = session.code;
    document.getElementById("shareUrl").textContent = shareUrl;
    const size = 21;
    let hash = 2166136261;
    for (let i = 0; i < shareUrl.length; i++) { hash ^= shareUrl.charCodeAt(i); hash = Math.imul(hash, 16777619); }
    const rects = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const finder = (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);
        const on = finder ? (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4))
          : (((hash >>> ((r * size + c) % 24)) ^ (r * 31 + c * 17)) & 1) === 1;
        if (on) rects.push('<rect x="' + (c * 8 + 8) + '" y="' + (r * 8 + 8) + '" width="8" height="8" fill="#0f172a"/>');
      }
    }
    document.getElementById("qrBox").innerHTML = '<svg width="176" height="176" viewBox="0 0 184 184" style="background:#fff;border-radius:12px;padding:4px">' + rects.join("") + '</svg>';
    document.getElementById("qrModal").classList.add("open");
  };
  document.getElementById("closeQrBtn").onclick = () => document.getElementById("qrModal").classList.remove("open");

  document.getElementById("addBotBtn").onclick = async () => { const o = await api("/api/rooms/" + session.code + "/bot"); if (o.ok) renderRoom(o.room, true); };
  document.getElementById("startBtn").onclick = async () => {
    showHintHighlight = false; flipAllCards = false; flippedCardIds.clear();
    document.getElementById("hintBanner").style.display = "none";
    const o = await api("/api/rooms/" + session.code + "/start"); if (o.ok) renderRoom(o.room, true);
  };
  document.getElementById("drawBtn").onclick = async () => {
    const o = await api("/api/rooms/" + session.code + "/draw", { playerId: session.playerId });
    if (!o.ok) { playSound("bonk"); showToast(o.error); } else renderRoom(o.room, true);
  };
  document.getElementById("unoBtn").onclick = async () => {
    playSound("star");
    const o = await api("/api/rooms/" + session.code + "/uno", { playerId: session.playerId });
    if (o.ok) renderRoom(o.room, true);
  };
  document.getElementById("liarBtn").onclick = async () => {
    const o = await api("/api/rooms/" + session.code + "/liar", { playerId: session.playerId });
    if (!o.ok) { playSound("bonk"); showToast(o.error); } else renderRoom(o.room, true);
  };

  renderProfileBar();
  showView("landing");
  refreshHomeMeta();
</script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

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
      stats.accounts[key] = {
        username,
        pinHash,
        wins: 0,
        losses: 0,
        gamesPlayed: 0,
        history: []
      };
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
          pushEvent(room, `${room.players[pIdx].name} called UNO!`, "glow", "star", "UNO Callout: Marked safe at 1 card!");
        }
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
      }
      if (action === "liar") {
        const r = callLiar(room, pIdx);
        return sendJson(res, r.ok ? 200 : 400, r.ok ? { ok: true, room: sanitizeRoomForPlayer(room, playerId) } : r);
      }
    }
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(HTML);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Sedhai Games UNO (${APP_VERSION}) running on http://0.0.0.0:${PORT}`);
});

