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
  {
    id: "wonder",
    name: "UNO Wonder",
    desc: "Enchanted Wonder cards trigger Wonder Surge draws, Miracle Swaps, and Starlight Wilds.",
    rules: [
      "Wonder cards unleash Wonder Surge (+2 to the next player) or Miracle Hand Swap.",
      "Every card has a dual-sided face—flip any card in your hand to inspect its alternate side.",
      "Match color, symbol, or play a Wild to keep the Wonder streak alive."
    ],
    hint: "Use Wonder cards when your hand is small to swing momentum in your favor."
  },
  {
    id: "liars",
    name: "UNO Liars",
    desc: "Bluff with bold claims or call LIAR! to catch sneaky opponents.",
    rules: [
      "Play bold moves—opponents can challenge you by clicking LIAR!.",
      "If caught bluffing, the liar draws +3 penalty cards.",
      "If the accused player was telling the truth, the accuser draws +3 penalty cards!"
    ],
    hint: "Call LIAR! when an opponent plays right after drawing or looks like they're bluffing."
  },
  {
    id: "flip",
    name: "UNO Flip!",
    desc: "Flip between bright Light Side and neon Dark Side (+5, Skip Everyone).",
    rules: [
      "Flip cards switch the whole table between Light Side and Dark Side.",
      "Dark Side features Pink, Teal, Orange, and Purple with harsher +5 and Skip Everyone plays.",
      "Click the flip icon on any card to flip it in 3D before or after playing."
    ],
    hint: "Watch for Dark Side +5 cards—they pack serious punch."
  },
  {
    id: "original",
    name: "Original UNO",
    desc: "Classic rules with Skip, Reverse, +2, Wild, and Wild +4.",
    rules: [
      "Match the top card by color, value, or play a Wild.",
      "Skip skips the next player; Reverse flips direction (acts like Skip in 2-player).",
      "Call UNO! when down to 1 card—forgetting costs +2 penalty cards."
    ],
    hint: "Match the active color first and save Wild +4 cards for crucial turns."
  },
  {
    id: "super_mario",
    name: "Super Mario UNO",
    desc: "Super Star shields draws, Bowser hits rivals, Blooper splashes.",
    rules: [
      "Super Star shields you from the next draw penalty.",
      "Bowser forces all other active players to draw +2 cards.",
      "Blooper hits the next player with +2 penalty cards."
    ],
    hint: "Save a Super Star when draw penalties start building up."
  },
  {
    id: "no_mercy",
    name: "UNO No Mercy",
    desc: "Heavy draw stacking, +6/+10 wilds, and 25-card knockout.",
    rules: [
      "Draw cards stack together to build huge penalties.",
      "Includes +6 and +10 wilds; reaching 25 cards knocks a player out."
    ],
    hint: "Pass a draw stack along if you hold another draw card."
  },
  {
    id: "attack",
    name: "UNO Attack",
    desc: "Draw actions fire a random blaster burst of 1 to 6 cards.",
    rules: [
      "Draw actions fire a surprise burst of 1 to 6 cards instead of a fixed draw."
    ],
    hint: "Keep color matches handy so you aren't caught off guard."
  },
  {
    id: "seven_zero",
    name: "7-0 Swap & Rotate",
    desc: "7 swaps hands; 0 rotates everyone's hand around the table.",
    rules: [
      "7 swaps hands with an opponent; 0 rotates all hands in the current direction."
    ],
    hint: "Play a 0 when you have a big hand and someone else has fewer cards."
  },
  {
    id: "stacking",
    name: "Draw Stacking",
    desc: "Stack +2 on +2 and +4 on +4 to pass growing penalties.",
    rules: [
      "Answer draw cards with another draw/wild card to grow the stack."
    ],
    hint: "Check the top STACK badge before deciding whether to play or draw."
  },
  {
    id: "all_wild",
    name: "UNO All Wild!",
    desc: "Every card is Wild—nonstop skips, reverses, swaps, and draws.",
    rules: [
      "Every card is Wild—no color matching required."
    ],
    hint: "Chain action wilds to keep opponents from reaching 1 card."
  },
  {
    id: "teams",
    name: "UNO Teams (2v2)",
    desc: "Alternating seats team up for fast party play.",
    rules: [
      "Players alternate turns around the table and race to empty their hand."
    ],
    hint: "Use Skips and Draw cards on rivals who are low on cards."
  },
  {
    id: "speed",
    name: "UNO Blitz",
    desc: "Fast-paced rounds with quick turns and rapid card shedding.",
    rules: [
      "Quick rounds designed for lively multiplayer sessions."
    ],
    hint: "Hit UNO! right as you drop to your final card."
  },
  {
    id: "progressive_draw",
    name: "Progressive Draw",
    desc: "Draw until you find a playable card (up to 6 cards).",
    rules: [
      "Drawing pulls up to 6 cards until a playable card appears."
    ],
    hint: "Click Draw Card when stuck—it stops as soon as you pull a match."
  },
  {
    id: "swap_wild",
    name: "Swap Hands Wild",
    desc: "Wild cards let you swap hands with opponents.",
    rules: [
      "Swap cards trade hands with the next player."
    ],
    hint: "Time swaps when your hand is lighter than the next player's."
  },
  {
    id: "roulette",
    name: "UNO Roulette",
    desc: "High-stakes penalty swings with extra Wild Draw actions.",
    rules: [
      "High-risk draw stacking keeps every turn exciting."
    ],
    hint: "Watch out for big draw stacks on your turn."
  },
  {
    id: "mystery_hand",
    name: "Mystery Hand",
    desc: "Unpredictable plays and bluffs keep everyone guessing.",
    rules: [
      "Play creatively and watch opponents' card counts closely."
    ],
    hint: "Keep a mix of numbers and action cards."
  },
  {
    id: "reverse_chaos",
    name: "Reverse Chaos",
    desc: "Extra direction flips keep turn order lively.",
    rules: [
      "Reverse cards flip turn order (or act as Skip in 2-player games)."
    ],
    hint: "Check the glowing turn ring on player cards each round."
  },
  {
    id: "first_out_elim",
    name: "First-Out Showdown",
    desc: "First player to empty their hand claims the victory.",
    rules: [
      "Empty your hand to win the match."
    ],
    hint: "Save action cards to block players at 1 or 2 cards."
  },
  {
    id: "custom",
    name: "Custom House Rules",
    desc: "Combines stacking, flip, wonder, and bluff mechanics.",
    rules: [
      "House-rule mix with draw stacking, flips, and lively action cards."
    ],
    hint: "Use Rules & Hints anytime to check active mode tips."
  },
  {
    id: "junior",
    name: "UNO Junior",
    desc: "Streamlined, easy-to-play rounds for quick games.",
    rules: [
      "Match color or symbol and call UNO! at 1 card."
    ],
    hint: "Any glowing or matching card in your hand can be clicked to play."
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

function makeCard(modeId, isDark = false) {
  const palette = isDark ? DARK_COLORS : LIGHT_COLORS;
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
  room.log.unshift(text);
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
      for (let k = 0; k < 40; k++) room.deck.push(makeCard(room.modeId, room.isDark));
    }
    p.hand.push(room.deck.pop());
  }
  if (p.hand.length > 1) p.calledUno = false;

  const mercyLimit = room.modeId === "no_mercy" ? 25 : 40;
  if (p.hand.length >= mercyLimit && room.players.filter((x) => !x.eliminated).length > 1) {
    p.eliminated = true;
    pushEvent(
      room,
      `${p.name} hit ${p.hand.length} cards — KNOCKED OUT!`,
      "danger",
      "bonk",
      "Knockout Rule: Reaching the hand limit knocks a player out of the match."
    );
  }
}

function createRoom(hostName, modeId = "wonder") {
  let code = randCode();
  while (rooms.has(code)) code = randCode();

  const validMode = MODES.some((m) => m.id === modeId) ? modeId : "wonder";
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
    lastPlay: null,
    lastEvent: null,
    deck: [],
    discard: [],
    players: [],
    log: [`Room ${code} ready — ${MODES.find((m) => m.id === validMode).name}`]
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
  pushEvent(room, `${player.name} joined the table`, "info", "pop");
  return player;
}

function startGame(room) {
  if (room.players.length < 2) {
    addPlayer(room, "Sedhai Bot", true);
  }
  room.started = true;
  room.winner = null;
  room.pendingDraw = 0;
  room.lastPlay = null;
  room.turn = 0;
  room.dir = 1;
  pushEvent(room, "Match started — let's play!", "glow", "fanfare", "Turn Order: Match the top card by color, value, or Wild.");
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
    const canStack = ["stacking", "no_mercy", "custom", "super_mario", "roulette", "wonder"].includes(room.modeId);
    if (!canStack) return false;
    return cVal.includes("draw") || cVal.includes("wild") || cVal.includes("wonder");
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
    return { ok: false, error: "Card doesn't match active color or value." };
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

  const playAnim = {
    fromPlayerId: player.id,
    color: room.activeColor,
    value: claimedValue
  };

  let advance = 1;
  let sound = "play";
  let ruleTriggered = `Matched ${claimedValue.toUpperCase()} (${room.activeColor.toUpperCase()})`;

  if (claimedValue === "wonder_surge") {
    const victimIdx = nextIndex(room, 1);
    drawCards(room, victimIdx, 2);
    sound = "star";
    ruleTriggered = `UNO Wonder Surge: ${room.players[victimIdx].name} drew +2 enchanted cards!`;
    pushEvent(room, `${player.name} cast WONDER SURGE on ${room.players[victimIdx].name}!`, "glow", sound, ruleTriggered, playAnim);
    advance = 2;
  }

  if (claimedValue === "miracle_swap" && room.players.length > 1) {
    const targetIdx = nextIndex(room, 1);
    const tmp = player.hand;
    player.hand = room.players[targetIdx].hand;
    room.players[targetIdx].hand = tmp;
    sound = "star";
    ruleTriggered = `UNO Wonder Miracle Swap: Traded hands with ${room.players[targetIdx].name}!`;
    pushEvent(room, `${player.name} triggered MIRACLE SWAP with ${room.players[targetIdx].name}!`, "glow", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "reverse" || room.modeId === "reverse_chaos") {
    if (room.players.length === 2) {
      advance = 2;
      ruleTriggered = "2-Player Reverse: Acts like Skip and gives you another turn.";
      pushEvent(room, `${player.name} reversed & skipped in 2P!`, "glow", "boing", ruleTriggered, playAnim);
    } else {
      room.dir *= -1;
      sound = "boing";
      ruleTriggered = "Reverse Rule: Turn direction around the table is flipped.";
      pushEvent(room, `${player.name} flipped direction!`, "glow", sound, ruleTriggered, playAnim);
    }
  }

  if (claimedValue === "skip") {
    advance = 2;
    sound = "boing";
    ruleTriggered = "Skip Rule: The next player in turn order loses their turn.";
    pushEvent(room, `${player.name} skipped next turn!`, "glow", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "skip_all") {
    advance = 0;
    sound = "boing";
    ruleTriggered = "Skip Everyone: All other players are skipped—you go again!";
    pushEvent(room, `${player.name} played SKIP EVERYONE!`, "glow", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "flip" || claimedValue === "wild_flip") {
    room.isDark = !room.isDark;
    room.activeColor = room.isDark ? DARK_COLORS[0] : LIGHT_COLORS[0];
    sound = "flip";
    ruleTriggered = `Flip Rule: Table switched to ${room.isDark ? "Dark Side" : "Light Side"}.`;
    pushEvent(room, `FLIPPED TO ${room.isDark ? "DARK SIDE" : "LIGHT SIDE"}!`, "glow", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "star") {
    player.hasStar = true;
    sound = "star";
    ruleTriggered = "Super Star Rule: Shields you from the next draw penalty.";
    pushEvent(room, `${player.name} picked up a SUPER STAR!`, "glow", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "bowser") {
    room.players.forEach((other, idx) => {
      if (idx !== playerIdx && !other.eliminated) drawCards(room, idx, 2);
    });
    sound = "bonk";
    ruleTriggered = "Bowser Rule: Every rival draws +2 cards.";
    pushEvent(room, `${player.name} unleashed BOWSER (+2 to rivals)!`, "danger", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "blooper") {
    const targetIdx = nextIndex(room, 1);
    drawCards(room, targetIdx, 2);
    sound = "blooper";
    ruleTriggered = "Blooper Rule: Next player gets +2 penalty cards.";
    pushEvent(room, `${player.name} splashed ${room.players[targetIdx].name} with BLOOPER!`, "danger", sound, ruleTriggered, playAnim);
  }

  if (claimedValue === "swap" && room.players.length > 1) {
    const targetIdx = nextIndex(room, 1);
    const tmp = player.hand;
    player.hand = room.players[targetIdx].hand;
    room.players[targetIdx].hand = tmp;
    sound = "boing";
    ruleTriggered = "Swap Rule: Hands are traded with the next player.";
    pushEvent(room, `${player.name} swapped hands with ${room.players[targetIdx].name}!`, "glow", sound, ruleTriggered, playAnim);
  }

  let drawAmount = 0;
  if (claimedValue === "draw2") drawAmount = room.modeId === "attack" ? 1 + Math.floor(Math.random() * 5) : 2;
  if (claimedValue === "draw5") drawAmount = 5;
  if (claimedValue === "wild4") drawAmount = 4;
  if (claimedValue === "wild5") drawAmount = 5;
  if (claimedValue === "wild6") drawAmount = 6;
  if (claimedValue === "wild10") drawAmount = 10;

  if (drawAmount > 0) {
    const canStack = ["stacking", "no_mercy", "custom", "super_mario", "roulette", "wonder"].includes(room.modeId);
    if (canStack) {
      room.pendingDraw += drawAmount;
      sound = "bonk";
      ruleTriggered = `Draw Stacking: Added +${drawAmount} to the active draw stack (now +${room.pendingDraw}).`;
      pushEvent(room, `${player.name} stacked +${drawAmount} (Stack: +${room.pendingDraw})`, "danger", sound, ruleTriggered, playAnim);
    } else {
      const victimIdx = nextIndex(room, 1);
      const victim = room.players[victimIdx];
      if (victim.hasStar) {
        victim.hasStar = false;
        sound = "star";
        ruleTriggered = "Super Star Shield: Blocked the incoming draw penalty!";
        pushEvent(room, `${victim.name}'s STAR blocked +${drawAmount}!`, "glow", sound, ruleTriggered, playAnim);
      } else {
        drawCards(room, victimIdx, drawAmount);
        sound = "bonk";
        ruleTriggered = `Draw Penalty: ${victim.name} drew +${drawAmount} cards and lost a turn.`;
        pushEvent(room, `${victim.name} drew +${drawAmount} cards`, "info", sound, ruleTriggered, playAnim);
      }
      advance = 2;
    }
  }

  if (player.hand.length === 1 && !player.calledUno) {
    drawCards(room, playerIdx, 2);
    sound = "liar";
    ruleTriggered = "UNO Penalty: Dropping to 1 card without calling UNO! adds +2 cards.";
    pushEvent(room, `${player.name} missed UNO! +2 penalty`, "danger", sound, ruleTriggered, playAnim);
  }

  if (!room.lastEvent || room.lastEvent.playAnim !== playAnim) {
    pushEvent(room, `${player.name} played ${claimedValue.toUpperCase()}`, "info", sound, ruleTriggered, playAnim);
  }

  if (player.hand.length === 0) {
    room.winner = player.name;
    stats.gamesPlayed += 1;
    stats.wins[player.name] = (stats.wins[player.name] || 0) + 1;
    saveState(stats);
    pushEvent(room, `${player.name} wins the match!`, "glow", "fanfare", "Winning Rule: First player to empty their hand wins.", playAnim);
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
      pushEvent(room, `${player.name} dodged +${room.pendingDraw} with a STAR!`, "glow", "star", "Super Star Shield: Dodged the draw stack.");
    } else {
      drawCards(room, playerIdx, room.pendingDraw);
      pushEvent(room, `${player.name} took +${room.pendingDraw} cards!`, "danger", "bonk", "Draw Stack Resolution: Took all stacked penalty cards.");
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
  pushEvent(
    room,
    `${player.name} drew ${drew} card${drew > 1 ? "s" : ""}`,
    "info",
    "draw",
    room.modeId === "progressive_draw"
      ? "Progressive Draw: Drew until finding a playable card (up to 6)."
      : "Draw Rule: Drew from the deck when passing or unable to play."
  );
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
    pushEvent(room, `LIAR CAUGHT! ${target.name} drew +3 cards!`, "danger", "liar", "UNO Liars Challenge: Caught bluff draws +3 cards.");
  } else {
    drawCards(room, challengerIdx, 3);
    pushEvent(room, `False LIAR call! ${accuser.name} drew +3 cards!`, "danger", "liar", "UNO Liars Challenge: Wrong accusation costs the challenger +3 cards.");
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
        return ["stacking", "no_mercy", "custom", "super_mario", "roulette", "wonder"].includes(room.modeId) &&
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
  const hintCard = myTurn && me.hand
    ? me.hand.find((c) => canPlay(room, c, null, null))
    : null;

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
    hintCardId: hintCard ? hintCard.id : null,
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
        ? p.hand.map((c) => ({
            ...c,
            face: face(c, room.isDark),
            altFace: face(c, !room.isDark)
          }))
        : undefined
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
  <title>Sedhai Games — UNO Multiplayer</title>
  <style>
    :root {
      --bg: #090d16;
      --glass: rgba(18, 25, 42, 0.76);
      --glass-border: rgba(255, 255, 255, 0.12);
      --text: #f8fafc;
      --muted: #94a3b8;
      --glow: #3b82f6;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      color: var(--text);
      background:
        radial-gradient(circle at 18% 12%, color-mix(in srgb, var(--glow) 34%, transparent), transparent 44%),
        radial-gradient(circle at 85% 80%, rgba(168, 85, 247, 0.2), transparent 45%),
        var(--bg);
      transition: background 0.45s ease;
      overflow-x: hidden;
    }
    body.dark-side {
      --bg: #070510;
      --glass: rgba(25, 13, 43, 0.82);
      --glass-border: rgba(244, 114, 182, 0.26);
    }
    body.shake { animation: screenShake 0.36s ease; }
    @keyframes screenShake {
      0%, 100% { transform: translate3d(0, 0, 0); }
      20% { transform: translate3d(-7px, 3px, 0); }
      40% { transform: translate3d(7px, -3px, 0); }
      60% { transform: translate3d(-5px, -2px, 0); }
      80% { transform: translate3d(5px, 2px, 0); }
    }
    header {
      position: sticky; top: 0; z-index: 20;
      backdrop-filter: blur(18px);
      background: rgba(11, 16, 29, 0.78);
      border-bottom: 1px solid var(--glass-border);
      padding: 13px 22px;
      display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 800; letter-spacing: -0.02em; font-size: 18px; }
    .brand-dot {
      width: 12px; height: 12px; border-radius: 50%;
      background: var(--glow); box-shadow: 0 0 16px var(--glow);
      animation: pulseDot 2s infinite ease-in-out;
    }
    @keyframes pulseDot {
      0%, 100% { transform: scale(1); opacity: 1; }
      50% { transform: scale(1.25); opacity: 0.75; }
    }
    .container { max-width: 1220px; margin: 0 auto; padding: 20px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(310px, 1fr)); gap: 18px; }
    .panel {
      background: var(--glass);
      backdrop-filter: blur(16px);
      border: 1px solid var(--glass-border);
      border-radius: 18px;
      padding: 20px;
      box-shadow: 0 18px 40px rgba(0, 0, 0, 0.35);
      animation: fadeUp 0.35s cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    @keyframes fadeUp {
      from { opacity: 0; transform: translateY(12px); }
      to { opacity: 1; transform: translateY(0); }
    }
    input, select, button {
      font: inherit; border-radius: 11px; border: 1px solid var(--glass-border);
      padding: 10px 14px; background: rgba(15, 23, 42, 0.82); color: var(--text);
      transition: transform 0.14s ease, box-shadow 0.2s ease, background 0.2s ease, border-color 0.2s ease;
    }
    input:focus, select:focus { outline: none; border-color: var(--glow); box-shadow: 0 0 0 3px color-mix(in srgb, var(--glow) 25%, transparent); }
    button {
      cursor: pointer; font-weight: 700;
      background: linear-gradient(135deg, #3b82f6, #6366f1);
      border: none; box-shadow: 0 8px 20px rgba(59, 130, 246, 0.3);
    }
    button:hover { transform: translateY(-2px); box-shadow: 0 12px 24px rgba(59, 130, 246, 0.42); }
    button:active { transform: translateY(0) scale(0.98); }
    button.secondary { background: rgba(30, 41, 59, 0.85); border: 1px solid var(--glass-border); box-shadow: none; }
    button.warn { background: linear-gradient(135deg, #f59e0b, #ea580c); box-shadow: 0 8px 20px rgba(245, 158, 11, 0.28); }
    button.danger { background: linear-gradient(135deg, #ef4444, #be123c); box-shadow: 0 8px 20px rgba(239, 68, 68, 0.3); }
    button.hint-btn { background: linear-gradient(135deg, #10b981, #059669); box-shadow: 0 8px 20px rgba(16, 185, 129, 0.28); }

    .rule-banner {
      margin-top: 12px; padding: 11px 14px; border-radius: 13px;
      background: rgba(99, 102, 241, 0.16); border: 1px solid rgba(129, 140, 248, 0.35);
      font-size: 13px; color: #e0e7ff;
      animation: popIn 0.25s cubic-bezier(0.22, 1, 0.36, 1);
    }
    @keyframes popIn {
      from { opacity: 0; transform: scale(0.96); }
      to { opacity: 1; transform: scale(1); }
    }

    .badge {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700;
      background: rgba(255, 255, 255, 0.09); border: 1px solid rgba(255, 255, 255, 0.12);
    }

    /* Group Table Perspective Arena */
    .table-arena {
      position: relative;
      margin: 16px 0;
      padding: 20px 16px 26px;
      border-radius: 28px;
      background:
        radial-gradient(ellipse at center, color-mix(in srgb, var(--glow) 18%, rgba(16, 185, 129, 0.1)), rgba(9, 15, 28, 0.85));
      border: 2px solid color-mix(in srgb, var(--glow) 40%, rgba(255,255,255,0.12));
      box-shadow: inset 0 0 50px rgba(0, 0, 0, 0.55), 0 16px 36px rgba(0, 0, 0, 0.35);
      overflow: hidden;
    }
    .opponents-row {
      display: flex; justify-content: center; gap: 14px; flex-wrap: wrap;
      margin-bottom: 18px;
    }
    .seat-card {
      background: rgba(15, 23, 42, 0.82);
      border: 1px solid var(--glass-border);
      border-radius: 16px;
      padding: 10px 14px;
      min-width: 148px;
      text-align: center;
      transition: transform 0.22s ease, border-color 0.25s ease, box-shadow 0.25s ease;
    }
    .seat-card.active-seat {
      border-color: #34d399;
      transform: translateY(-4px) scale(1.03);
      box-shadow: 0 0 24px rgba(52, 211, 153, 0.35);
    }
    .mini-fan {
      display: flex; justify-content: center; align-items: center;
      height: 34px; margin-top: 6px;
    }
    .mini-back {
      width: 20px; height: 30px; border-radius: 5px;
      background: linear-gradient(145deg, #1e293b, #0f172a);
      border: 1.5px solid rgba(255,255,255,0.55);
      margin-left: -9px;
      box-shadow: 0 3px 8px rgba(0,0,0,0.4);
      transition: transform 0.2s ease;
    }
    .mini-back:first-child { margin-left: 0; }
    .seat-card.active-seat .mini-back { transform: translateY(-3px); }

    .center-spot {
      display: flex; justify-content: center; align-items: center; gap: 22px; flex-wrap: wrap;
      padding: 12px 0;
    }
    .flying-card {
      position: fixed; z-index: 45; pointer-events: none;
      width: 82px; height: 118px; border-radius: 14px;
      display: flex; align-items: center; justify-content: center;
      font-weight: 900; font-size: 14px; color: #fff;
      border: 3px solid #fff;
      box-shadow: 0 18px 36px rgba(0,0,0,0.6);
      animation: flyToTable 0.46s cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    @keyframes flyToTable {
      0% { transform: translate(-50%, 95px) scale(0.85) rotate(-14deg); opacity: 0.95; }
      65% { transform: translate(-50%, -18px) scale(1.12) rotate(6deg); opacity: 1; }
      100% { transform: translate(-50%, 0px) scale(1) rotate(0deg); opacity: 0; }
    }

    /* 3D Flip Card System */
    .flip-scene {
      width: 92px; height: 134px; perspective: 800px;
      animation: dealCard 0.28s cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    @keyframes dealCard {
      from { opacity: 0; transform: translateY(18px) scale(0.88) rotate(-4deg); }
      to { opacity: 1; transform: translateY(0) scale(1) rotate(0deg); }
    }
    .flip-card {
      position: relative; width: 100%; height: 100%;
      transform-style: preserve-3d;
      transition: transform 0.48s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .flip-card.flipped { transform: rotateY(180deg); }
    .uno-card {
      position: absolute; inset: 0;
      backface-visibility: hidden; -webkit-backface-visibility: hidden;
      border-radius: 15px; padding: 9px;
      display: flex; flex-direction: column; justify-content: space-between;
      font-weight: 900; letter-spacing: -0.02em;
      border: 3px solid rgba(255, 255, 255, 0.88);
      cursor: pointer; user-select: none;
      box-shadow: 0 12px 24px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255,255,255,0.45);
      transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.2s ease;
    }
    .uno-card.back-face { transform: rotateY(180deg); }
    .flip-scene:hover .flip-card:not(.flipped) { transform: translateY(-10px) scale(1.05); }
    .flip-scene:hover .flip-card.flipped { transform: rotateY(180deg) translateY(-10px) scale(1.05); }
    .flip-scene.hinted .uno-card.front-face {
      border-color: #34d399;
      box-shadow: 0 0 26px rgba(52, 211, 153, 0.78);
      animation: hintPulse 0.95s infinite ease-in-out;
    }
    @keyframes hintPulse {
      0%, 100% { box-shadow: 0 0 18px rgba(52, 211, 153, 0.55); }
      50% { box-shadow: 0 0 30px rgba(52, 211, 153, 0.95); }
    }
    .uno-card::after {
      content: ""; position: absolute; inset: 6px; border-radius: 10px;
      border: 1.5px dashed rgba(255, 255, 255, 0.35); pointer-events: none;
    }
    .flip-mini-btn {
      position: relative; z-index: 3;
      align-self: flex-start;
      padding: 2px 6px; font-size: 10px; border-radius: 7px;
      background: rgba(15, 23, 42, 0.65); color: #fff; border: 1px solid rgba(255,255,255,0.35);
      box-shadow: none;
    }
    .flip-mini-btn:hover { transform: scale(1.08); box-shadow: none; }

    .c-red { background: linear-gradient(155deg, #f87171, #dc2626); color: #fff; }
    .c-yellow { background: linear-gradient(155deg, #fef08a, #eab308); color: #111827; }
    .c-green { background: linear-gradient(155deg, #4ade80, #16a34a); color: #fff; }
    .c-blue { background: linear-gradient(155deg, #60a5fa, #2563eb); color: #fff; }
    .c-pink { background: linear-gradient(155deg, #f9a8d4, #db2777); color: #fff; }
    .c-teal { background: linear-gradient(155deg, #5eead4, #0d9488); color: #fff; }
    .c-orange { background: linear-gradient(155deg, #fdba74, #ea580c); color: #111827; }
    .c-purple { background: linear-gradient(155deg, #d8b4fe, #7e22ce); color: #fff; }
    .c-wild {
      background: conic-gradient(from 120deg, #ef4444, #eab308, #22c55e, #3b82f6, #ef4444);
      color: #fff; text-shadow: 0 2px 6px rgba(0,0,0,0.65);
    }

    /* Real Fanned Hand View */
    .fanned-hand {
      display: flex;
      justify-content: center;
      align-items: flex-end;
      flex-wrap: wrap;
      padding: 18px 12px 10px;
      min-height: 162px;
    }
    .fanned-hand .flip-scene {
      margin-left: -20px;
      transform-origin: bottom center;
      transition: margin 0.2s ease, transform 0.2s ease;
    }
    .fanned-hand .flip-scene:first-child { margin-left: 0; }
    .fanned-hand:hover .flip-scene { margin-left: 4px; }
    .fanned-hand:hover .flip-scene:first-child { margin-left: 0; }

    .log { font-size: 13px; color: var(--muted); max-height: 185px; overflow: auto; }
    .log div { padding: 6px 2px; border-bottom: 1px solid rgba(255,255,255,0.06); }
    .rules-list { margin: 8px 0 0 18px; padding: 0; font-size: 13px; color: #cbd5e1; line-height: 1.5; }
    .rules-list li { margin-bottom: 6px; }

    .toast {
      position: fixed; right: 20px; bottom: 20px; z-index: 50;
      padding: 13px 18px; border-radius: 14px; font-weight: 800;
      backdrop-filter: blur(16px); border: 1px solid var(--glass-border);
      background: rgba(15, 23, 42, 0.92); box-shadow: 0 16px 36px rgba(0,0,0,0.45);
      transform: translateY(16px); opacity: 0; pointer-events: none;
      transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.25s ease;
    }
    .toast.show { transform: translateY(0); opacity: 1; }
    .toast.glow { border-color: #34d399; color: #a7f3d0; }
    .toast.danger { border-color: #f87171; color: #fecaca; }

    .modal-backdrop {
      position: fixed; inset: 0; z-index: 40; display: none; align-items: center; justify-content: center;
      background: rgba(2, 6, 23, 0.72); backdrop-filter: blur(8px); padding: 16px;
    }
    .modal-backdrop.open { display: flex; }
    .modal-card {
      width: 100%; max-width: 360px; text-align: center;
      background: var(--glass); border: 1px solid var(--glass-border); border-radius: 20px; padding: 22px;
      animation: fadeUp 0.22s ease both;
    }
    .winner-banner {
      margin-top: 14px; padding: 14px 18px; border-radius: 14px;
      background: linear-gradient(135deg, rgba(16, 185, 129, 0.22), rgba(59, 130, 246, 0.22));
      border: 1px solid rgba(52, 211, 153, 0.45); font-size: 18px; font-weight: 800; color: #ecfdf5;
    }
    .toggle-row { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--muted); cursor: pointer; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span class="brand-dot"></span>
      <span>Sedhai Games</span>
      <span class="badge">uno.sedhai.com</span>
    </div>
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <label class="toggle-row">
        <input id="rulesAsPlayedToggle" type="checkbox" checked />
        <span>Show Rules as Played</span>
      </label>
      <button id="soundToggleBtn" class="secondary" style="padding:7px 11px;font-size:12px">🔊 Sounds ON</button>
      <div id="roomHeader" style="color:var(--muted);font-size:13px">Sedhai Games Arcade</div>
    </div>
  </header>

  <div class="container">
    <div id="lobbyView" class="grid">
      <div class="panel">
        <h2 style="margin-top:0">Create Game Room</h2>
        <div style="display:flex;flex-direction:column;gap:12px">
          <input id="createName" placeholder="Your Name" value="Player 1" />
          <select id="modeSelect"></select>
          <p id="modeDesc" style="margin:0;font-size:13px;color:var(--muted);line-height:1.45"></p>
          <div style="background:rgba(15,23,42,0.55);border:1px solid var(--glass-border);border-radius:12px;padding:12px">
            <strong style="font-size:12px;text-transform:uppercase;letter-spacing:0.06em;color:#93c5fd">Mode Rules</strong>
            <ul id="lobbyRulesList" class="rules-list"></ul>
          </div>
          <button id="createBtn">Create Room & Get Code</button>
        </div>
      </div>

      <div class="panel">
        <h2 style="margin-top:0">Join Room</h2>
        <p style="font-size:13px;color:var(--muted);margin-top:0">Enter a 5-character room code or scan the host's QR code.</p>
        <div style="display:flex;flex-direction:column;gap:12px">
          <input id="joinName" placeholder="Your Name" value="Player 2" />
          <input id="joinCode" placeholder="Room Code (e.g. K7M2P)" style="text-transform:uppercase;letter-spacing:0.12em;font-weight:700" />
          <button id="joinBtn" class="secondary">Join Room</button>
        </div>
        <hr style="border:none;border-top:1px solid var(--glass-border);margin:18px 0" />
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span style="color:var(--muted);font-size:13px">Matches Completed</span>
          <strong id="statGames" style="font-size:18px">0</strong>
        </div>
      </div>
    </div>

    <div id="gameView" style="display:none">
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap">
          <div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <h2 id="roomTitle" style="margin:0">Room</h2>
              <span id="sideBadge" class="badge">LIGHT SIDE</span>
              <span id="dirBadge" class="badge">↻ CLOCKWISE</span>
              <span id="stackBadge" class="badge" style="display:none;background:rgba(239,68,68,0.25);border-color:#f87171"></span>
            </div>
            <div style="margin-top:6px;font-size:14px;color:var(--muted)">
              Active Color: <strong id="activeColor" style="text-transform:uppercase;color:var(--text)"></strong>
              • <span id="perspectiveLabel" style="color:#93c5fd">Your Seat View</span>
            </div>
          </div>

          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button id="flipAllBtn" class="secondary">🔄 Flip Hand</button>
            <button id="rulesBtn" class="secondary">Rules & Hints</button>
            <button id="qrBtn" class="secondary">QR / Code</button>
            <button id="addBotBtn" class="secondary">+ Bot</button>
            <button id="startBtn">Start / Deal</button>
            <button id="leaveBtn" class="secondary">Lobby</button>
          </div>
        </div>

        <div id="ruleAsPlayedBox" class="rule-banner" style="display:none"></div>
        <div id="hintBanner" class="rule-banner" style="display:none;background:rgba(16,185,129,0.15);border-color:rgba(52,211,153,0.4);color:#d1fae5"></div>

        <div class="table-arena">
          <div id="opponentsRow" class="opponents-row"></div>
          <div class="center-spot">
            <div>
              <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:var(--muted);margin-bottom:6px;text-align:center">Center Pile</div>
              <div id="topCardBox"></div>
            </div>

            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;max-width:440px">
              <button id="drawBtn" class="secondary">Draw Card</button>
              <button id="hintBtn" class="hint-btn">💡 Hint</button>
              <button id="unoBtn" class="warn">UNO!</button>
              <button id="liarBtn" class="danger" style="display:none">LIAR!</button>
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
          <div id="winnerBanner" class="winner-banner" style="display:none"></div>
        </div>
      </div>

      <div class="grid" style="margin-top:18px">
        <div class="panel" style="grid-column: span 2">
          <h3 style="margin:0">Your Fanned Hand <span style="font-size:12px;font-weight:500;color:var(--muted)">(click card to play • ↻ to flip in 3D)</span></h3>
          <div id="handBox" class="fanned-hand"></div>
        </div>
        <div class="panel">
          <h3 style="margin:0 0 8px 0">Table Activity</h3>
          <div id="logBox" class="log"></div>
        </div>
      </div>
    </div>
  </div>

  <div id="rulesModal" class="modal-backdrop">
    <div class="modal-card" style="max-width:440px;text-align:left">
      <h3 id="rulesModalTitle" style="margin-top:0">Rules & Hints</h3>
      <p id="rulesModalTip" style="font-size:13px;color:#6ee7b7;margin:0 0 10px 0"></p>
      <ul id="rulesModalList" class="rules-list"></ul>
      <button id="closeRulesBtn" class="secondary" style="width:100%;margin-top:14px">Got It</button>
    </div>
  </div>

  <div id="qrModal" class="modal-backdrop">
    <div class="modal-card">
      <h3 style="margin-top:0">Invite Players</h3>
      <p style="font-size:13px;color:var(--muted)">Scan or share room code <strong id="modalCode" style="color:var(--text)"></strong></p>
      <div id="qrBox" style="display:flex;justify-content:center;margin:14px 0"></div>
      <div id="shareUrl" style="font-size:12px;color:var(--muted);word-break:break-all;margin-bottom:14px"></div>
      <button id="closeQrBtn" class="secondary" style="width:100%">Close</button>
    </div>
  </div>

  <div id="toast" class="toast"></div>

<script>
  const COLOR_HEX = {
    red: "#ef4444", yellow: "#eab308", green: "#22c55e", blue: "#3b82f6",
    pink: "#ec4899", teal: "#14b8a6", orange: "#fb923c", purple: "#a855f7", wild: "#6366f1"
  };

  let MODES = [];
  let session = { code: null, playerId: null };
  let latestRoom = null;
  let pollTimer = null;
  let lastEventId = null;
  let soundEnabled = true;
  let showHintHighlight = false;
  let flipAllCards = false;
  const flippedIds = new Set();
  let audioCtx = null;

  const modeSelect = document.getElementById("modeSelect");
  const modeDesc = document.getElementById("modeDesc");

  function glyphFor(val) {
    if (val === "star") return "★";
    if (val === "bowser") return "👑";
    if (val === "blooper") return "🦑";
    if (val.includes("wonder") || val.includes("miracle")) return "✦";
    return "◆";
  }

  function playFunnySound(kind) {
    if (!soundEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume();

      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);

      if (kind === "boing" || kind === "flip") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(190, now);
        osc.frequency.exponentialRampToValueAtTime(520, now + 0.14);
        osc.frequency.exponentialRampToValueAtTime(260, now + 0.28);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
        osc.start(now); osc.stop(now + 0.3);
      } else if (kind === "bonk" || kind === "blooper") {
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(240, now);
        osc.frequency.exponentialRampToValueAtTime(75, now + 0.25);
        gain.gain.setValueAtTime(0.13, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.27);
        osc.start(now); osc.stop(now + 0.27);
      } else if (kind === "liar") {
        osc.type = "square";
        osc.frequency.setValueAtTime(330, now);
        osc.frequency.setValueAtTime(233, now + 0.12);
        osc.frequency.setValueAtTime(174, now + 0.24);
        gain.gain.setValueAtTime(0.11, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
        osc.start(now); osc.stop(now + 0.42);
      } else if (kind === "star" || kind === "fanfare") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(523.25, now);
        osc.frequency.setValueAtTime(659.25, now + 0.08);
        osc.frequency.setValueAtTime(783.99, now + 0.16);
        osc.frequency.setValueAtTime(1046.5, now + 0.24);
        gain.gain.setValueAtTime(0.12, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
        osc.start(now); osc.stop(now + 0.42);
      } else if (kind === "draw") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(280, now);
        osc.frequency.linearRampToValueAtTime(420, now + 0.11);
        gain.gain.setValueAtTime(0.1, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
        osc.start(now); osc.stop(now + 0.13);
      } else {
        osc.type = "sine";
        osc.frequency.setValueAtTime(440, now);
        osc.frequency.exponentialRampToValueAtTime(580, now + 0.09);
        gain.gain.setValueAtTime(0.09, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
        osc.start(now); osc.stop(now + 0.11);
      }
    } catch {}
  }

  function triggerShake() {
    document.body.classList.remove("shake");
    void document.body.offsetWidth;
    document.body.classList.add("shake");
  }

  function spawnFlyingCard(animInfo) {
    if (!animInfo) return;
    const flyer = document.createElement("div");
    flyer.className = "flying-card c-" + (animInfo.color || "wild");
    flyer.style.left = "50%";
    flyer.style.top = "44%";
    flyer.textContent = (animInfo.value || "CARD").toUpperCase();
    document.body.appendChild(flyer);
    setTimeout(() => flyer.remove(), 480);
  }

  function showToast(text, tone = "info") {
    const el = document.getElementById("toast");
    el.textContent = text;
    el.className = "toast show " + tone;
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.className = "toast"; }, 2400);
  }

  function renderQrSvg(text) {
    const size = 21;
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const cells = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const finder = (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);
        const on = finder
          ? (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4))
          : (((hash >>> ((r * size + c) % 24)) ^ (r * 31 + c * 17)) & 1) === 1;
        if (on) cells.push('<rect x="' + (c * 8 + 8) + '" y="' + (r * 8 + 8) + '" width="8" height="8" fill="#0f172a"/>');
      }
    }
    return '<svg width="184" height="184" viewBox="0 0 184 184" style="background:#fff;border-radius:12px;padding:4px">' + cells.join("") + '</svg>';
  }

  function renderStaticCard(f) {
    const scene = document.createElement("div");
    scene.className = "flip-scene";
    scene.innerHTML =
      '<div class="flip-card">' +
      '<div class="uno-card front-face c-' + (f.color || "wild") + '">' +
      '<span style="font-size:16px">' + f.value.toUpperCase() + '</span>' +
      '<span style="text-align:center;font-size:20px">' + glyphFor(f.value) + '</span>' +
      '<span style="text-align:right;font-size:11px">' + (f.color || "WILD").toUpperCase() + '</span>' +
      '</div></div>';
    return scene;
  }

  function renderInteractiveFlipCard(cardObj, isHinted, fanAngle, onPlay) {
    const f = cardObj.face;
    const alt = cardObj.altFace || f;
    const isFlipped = flipAllCards || flippedIds.has(cardObj.id);

    const scene = document.createElement("div");
    scene.className = "flip-scene" + (isHinted ? " hinted" : "");
    scene.style.transform = "rotate(" + fanAngle + "deg)";

    const flipper = document.createElement("div");
    flipper.className = "flip-card" + (isFlipped ? " flipped" : "");

    const front = document.createElement("div");
    front.className = "uno-card front-face c-" + (f.color || "wild");

    const flipBtnFront = document.createElement("button");
    flipBtnFront.type = "button";
    flipBtnFront.className = "flip-mini-btn";
    flipBtnFront.textContent = "↻ Flip";
    flipBtnFront.onclick = (e) => {
      e.stopPropagation();
      if (flippedIds.has(cardObj.id)) flippedIds.delete(cardObj.id);
      else flippedIds.add(cardObj.id);
      playFunnySound("flip");
      renderRoom(latestRoom);
    };

    front.appendChild(flipBtnFront);
    front.insertAdjacentHTML(
      "beforeend",
      '<span style="font-size:15px">' + f.value.toUpperCase() + '</span>' +
      '<span style="text-align:center;font-size:19px">' + glyphFor(f.value) + '</span>' +
      '<span style="text-align:right;font-size:10px;opacity:0.9">' + (f.color || "WILD").toUpperCase() + '</span>'
    );
    front.onclick = onPlay;

    const back = document.createElement("div");
    back.className = "uno-card back-face c-" + (alt.color || "wild");

    const flipBtnBack = document.createElement("button");
    flipBtnBack.type = "button";
    flipBtnBack.className = "flip-mini-btn";
    flipBtnBack.textContent = "↺ Front";
    flipBtnBack.onclick = (e) => {
      e.stopPropagation();
      flippedIds.delete(cardObj.id);
      flipAllCards = false;
      playFunnySound("flip");
      renderRoom(latestRoom);
    };

    back.appendChild(flipBtnBack);
    back.insertAdjacentHTML(
      "beforeend",
      '<span style="font-size:15px">' + alt.value.toUpperCase() + '</span>' +
      '<span style="text-align:center;font-size:19px">' + glyphFor(alt.value) + '</span>' +
      '<span style="text-align:right;font-size:10px;opacity:0.9">' + (alt.color || "WILD").toUpperCase() + '</span>'
    );
    back.onclick = onPlay;

    flipper.appendChild(front);
    flipper.appendChild(back);
    scene.appendChild(flipper);
    return scene;
  }

  async function init() {
    const res = await fetch("/api/bootstrap");
    const data = await res.json();
    MODES = data.modes;
    document.getElementById("statGames").textContent = data.stats.gamesPlayed || 0;
    modeSelect.innerHTML = MODES.map(m => '<option value="' + m.id + '">' + m.name + '</option>').join("");
    updateModeDesc();
    modeSelect.onchange = updateModeDesc;

    const params = new URLSearchParams(location.search);
    const presetCode = params.get("room");
    if (presetCode) document.getElementById("joinCode").value = presetCode.toUpperCase();
  }

  function updateModeDesc() {
    const m = MODES.find(x => x.id === modeSelect.value);
    modeDesc.textContent = m ? m.desc : "";
    document.getElementById("lobbyRulesList").innerHTML = (m?.rules || []).map(r => "<li>" + r + "</li>").join("");
  }

  async function api(url, body) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    });
    return res.json();
  }

  document.getElementById("soundToggleBtn").onclick = () => {
    soundEnabled = !soundEnabled;
    document.getElementById("soundToggleBtn").textContent = soundEnabled ? "🔊 Sounds ON" : "🔇 Muted";
    if (soundEnabled) playFunnySound("pop");
  };

  document.getElementById("rulesAsPlayedToggle").onchange = () => {
    if (latestRoom) renderRoom(latestRoom);
  };

  document.getElementById("flipAllBtn").onclick = () => {
    flipAllCards = !flipAllCards;
    flippedIds.clear();
    playFunnySound("flip");
    if (latestRoom) renderRoom(latestRoom);
  };

  document.getElementById("createBtn").onclick = async () => {
    const data = await api("/api/rooms/create", {
      name: document.getElementById("createName").value,
      modeId: modeSelect.value
    });
    if (data.ok) {
      session = { code: data.room.code, playerId: data.playerId };
      enterRoom(data.room);
    }
  };

  document.getElementById("joinBtn").onclick = async () => {
    const code = document.getElementById("joinCode").value.trim().toUpperCase();
    const data = await api("/api/rooms/join", {
      name: document.getElementById("joinName").value,
      code
    });
    if (data.ok) {
      session = { code: data.room.code, playerId: data.playerId };
      enterRoom(data.room);
    } else {
      showToast(data.error || "Could not join room", "danger");
    }
  };

  function enterRoom(room) {
    showHintHighlight = false;
    flipAllCards = false;
    flippedIds.clear();
    document.getElementById("hintBanner").style.display = "none";
    document.getElementById("lobbyView").style.display = "none";
    document.getElementById("gameView").style.display = "block";
    renderRoom(room);
    clearInterval(pollTimer);
    pollTimer = setInterval(refreshRoom, 1100);
  }

  async function refreshRoom() {
    if (!session.code) return;
    const res = await fetch("/api/rooms/" + session.code + "?playerId=" + session.playerId);
    const data = await res.json();
    if (data.ok) renderRoom(data.room);
  }

  function orderFromMyPerspective(players, myId) {
    const myIdx = players.findIndex(p => p.id === myId);
    if (myIdx === -1) return players;
    return players.slice(myIdx + 1).concat(players.slice(0, myIdx));
  }

  function renderRoom(room) {
    latestRoom = room;
    document.body.classList.toggle("dark-side", Boolean(room.isDark));
    document.documentElement.style.setProperty("--glow", COLOR_HEX[room.activeColor] || "#3b82f6");

    document.getElementById("roomHeader").innerHTML = "Code: <strong>" + room.code + "</strong> • " + room.modeName;
    document.getElementById("roomTitle").textContent = room.modeName + " — " + room.code;
    document.getElementById("activeColor").textContent = room.activeColor;
    document.getElementById("sideBadge").textContent = room.isDark ? "DARK SIDE" : "LIGHT SIDE";
    document.getElementById("dirBadge").textContent = room.dir === 1 ? "↻ CLOCKWISE" : "↺ COUNTER-CW";

    const me = room.players.find(p => p.id === session.playerId);
    document.getElementById("perspectiveLabel").textContent = me ? ("Viewing from " + me.name + "'s Seat") : "Table View";

    const stackBadge = document.getElementById("stackBadge");
    if (room.pendingDraw > 0) {
      stackBadge.style.display = "inline-flex";
      stackBadge.textContent = "STACK +" + room.pendingDraw;
    } else {
      stackBadge.style.display = "none";
    }

    document.getElementById("liarBtn").style.display = room.canChallengeLiar ? "inline-block" : "none";

    const rulesAsPlayedEnabled = document.getElementById("rulesAsPlayedToggle").checked;
    const ruleBox = document.getElementById("ruleAsPlayedBox");
    if (rulesAsPlayedEnabled && room.lastEvent?.ruleTriggered) {
      ruleBox.style.display = "block";
      ruleBox.innerHTML = "<strong>📖 Rule in Play:</strong> " + room.lastEvent.ruleTriggered;
    } else {
      ruleBox.style.display = "none";
    }

    const winEl = document.getElementById("winnerBanner");
    if (room.winner) {
      winEl.style.display = "block";
      winEl.textContent = "🏆 " + room.winner + " wins the match!";
    } else {
      winEl.style.display = "none";
    }

    if (room.lastEvent && room.lastEvent.id !== lastEventId) {
      lastEventId = room.lastEvent.id;
      showToast(room.lastEvent.text, room.lastEvent.tone);
      playFunnySound(room.lastEvent.sound || "play");
      if (room.lastEvent.playAnim) spawnFlyingCard(room.lastEvent.playAnim);
      if (room.lastEvent.tone === "danger") triggerShake();
    }

    // Other seats around the table from your perspective
    const otherSeats = orderFromMyPerspective(room.players, session.playerId);
    const opponentsRow = document.getElementById("opponentsRow");
    opponentsRow.innerHTML = otherSeats.map(p => {
      const backs = Math.min(Math.max(p.cardCount, 1), 7);
      const fanHtml = Array.from({ length: backs }).map((_, i) => {
        const rot = (i - (backs - 1) / 2) * 8;
        return '<div class="mini-back" style="transform:rotate(' + rot + 'deg)"></div>';
      }).join("");

      return (
        '<div class="seat-card ' + (p.isTurn ? "active-seat" : "") + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px">' +
        '<strong style="font-size:13px">' + p.name + '</strong>' +
        (p.isBot ? '<span class="badge">BOT</span>' : '') +
        '</div>' +
        '<div class="mini-fan">' + fanHtml + '</div>' +
        '<div style="margin-top:6px;display:flex;gap:5px;justify-content:center;flex-wrap:wrap">' +
        '<span class="badge">' + p.cardCount + ' cards</span>' +
        (p.isTurn ? '<span class="badge" style="background:rgba(52,211,153,0.22);border-color:#34d399">TURN</span>' : '') +
        (p.hasStar ? '<span class="badge">★ STAR</span>' : '') +
        (p.calledUno ? '<span class="badge" style="background:rgba(245,158,11,0.25)">UNO!</span>' : '') +
        (p.eliminated ? '<span class="badge" style="background:rgba(239,68,68,0.25)">OUT</span>' : '') +
        '</div></div>'
      );
    }).join("");

    const topBox = document.getElementById("topCardBox");
    topBox.innerHTML = "";
    if (room.topCard) topBox.appendChild(renderStaticCard(room.topCard));

    // Your fanned real-card hand
    const hand = me?.hand || [];
    const handBox = document.getElementById("handBox");
    handBox.innerHTML = "";
    hand.forEach((c, idx) => {
      const mid = (hand.length - 1) / 2;
      const fanAngle = hand.length > 1 ? ((idx - mid) / Math.max(mid, 1)) * 9 : 0;
      const isHinted = showHintHighlight && room.hintCardId === c.id;

      handBox.appendChild(renderInteractiveFlipCard(c, isHinted, fanAngle, async () => {
        showHintHighlight = false;
        document.getElementById("hintBanner").style.display = "none";
        const chosenColor = document.getElementById("wildColorPick").value;
        const out = await api("/api/rooms/" + room.code + "/play", {
          playerId: session.playerId,
          cardId: c.id,
          chosenColor
        });
        if (!out.ok) {
          playFunnySound("bonk");
          showToast(out.error, "danger");
        } else {
          flippedIds.delete(c.id);
          renderRoom(out.room);
        }
      }));
    });

    document.getElementById("logBox").innerHTML = (room.log || []).map(line => "<div>" + line + "</div>").join("");
  }

  document.getElementById("hintBtn").onclick = () => {
    if (!latestRoom) return;
    const modeObj = MODES.find(m => m.id === latestRoom.modeId);
    const hintBanner = document.getElementById("hintBanner");
    if (latestRoom.hintCardId) {
      showHintHighlight = true;
      hintBanner.style.display = "block";
      hintBanner.innerHTML = "<strong>💡 Hint:</strong> A playable card is glowing green in your hand! " + (modeObj?.hint || "");
      renderRoom(latestRoom);
    } else {
      showHintHighlight = false;
      hintBanner.style.display = "block";
      hintBanner.innerHTML = "<strong>💡 Hint:</strong> " + (latestRoom.pendingDraw > 0
        ? "No stack card in hand—click Draw Card to take +" + latestRoom.pendingDraw + "."
        : "No direct match in hand—click Draw Card. " + (modeObj?.hint || ""));
    }
    playFunnySound("pop");
  };

  document.getElementById("rulesBtn").onclick = () => {
    const modeId = latestRoom?.modeId || modeSelect.value;
    const m = MODES.find(x => x.id === modeId) || MODES[0];
    document.getElementById("rulesModalTitle").textContent = m.name + " — Rules & Hints";
    document.getElementById("rulesModalTip").textContent = "💡 Tip: " + m.hint;
    document.getElementById("rulesModalList").innerHTML = m.rules.map(r => "<li>" + r + "</li>").join("");
    document.getElementById("rulesModal").classList.add("open");
  };
  document.getElementById("closeRulesBtn").onclick = () => document.getElementById("rulesModal").classList.remove("open");

  document.getElementById("qrBtn").onclick = () => {
    const shareUrl = location.origin + "/?room=" + session.code;
    document.getElementById("modalCode").textContent = session.code;
    document.getElementById("shareUrl").textContent = shareUrl;
    document.getElementById("qrBox").innerHTML = renderQrSvg(shareUrl);
    document.getElementById("qrModal").classList.add("open");
  };
  document.getElementById("closeQrBtn").onclick = () => document.getElementById("qrModal").classList.remove("open");

  document.getElementById("addBotBtn").onclick = async () => {
    const out = await api("/api/rooms/" + session.code + "/bot", {});
    if (out.ok) renderRoom(out.room);
  };
  document.getElementById("startBtn").onclick = async () => {
    showHintHighlight = false;
    flipAllCards = false;
    flippedIds.clear();
    document.getElementById("hintBanner").style.display = "none";
    const out = await api("/api/rooms/" + session.code + "/start", {});
    if (out.ok) renderRoom(out.room);
  };
  document.getElementById("drawBtn").onclick = async () => {
    showHintHighlight = false;
    document.getElementById("hintBanner").style.display = "none";
    const out = await api("/api/rooms/" + session.code + "/draw", { playerId: session.playerId });
    if (!out.ok) {
      playFunnySound("bonk");
      showToast(out.error, "danger");
    } else {
      renderRoom(out.room);
    }
  };
  document.getElementById("unoBtn").onclick = async () => {
    playFunnySound("star");
    const out = await api("/api/rooms/" + session.code + "/uno", { playerId: session.playerId });
    if (out.ok) renderRoom(out.room);
  };
  document.getElementById("liarBtn").onclick = async () => {
    const out = await api("/api/rooms/" + session.code + "/liar", { playerId: session.playerId });
    if (!out.ok) {
      playFunnySound("bonk");
      showToast(out.error, "danger");
    } else {
      renderRoom(out.room);
    }
  };
  document.getElementById("leaveBtn").onclick = () => {
    clearInterval(pollTimer);
    session = { code: null, playerId: null };
    latestRoom = null;
    document.body.classList.remove("dark-side");
    document.getElementById("gameView").style.display = "none";
    document.getElementById("lobbyView").style.display = "grid";
    document.getElementById("roomHeader").textContent = "Sedhai Games Arcade";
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
          pushEvent(room, `${room.players[pIdx].name} shouted UNO!`, "glow", "star", "UNO Callout: Marked safe for having 1 card left.");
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
  console.log(`Sedhai Games UNO running on http://0.0.0.0:${PORT}`);
});
