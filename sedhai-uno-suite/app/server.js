"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const APP_VERSION = "v4.0.0";
const PORT = Number(process.env.PORT || 3840);
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const ASSETS_DIR = path.join(__dirname, "assets");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const MAX_BODY_BYTES = 64 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

/* ============================================================================
 * 1. EMBEDDED BM ARCADE SVG ICON FALLBACK
 * ========================================================================== */

const DEFAULT_ICON_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="BM Arcade Logo">',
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
  '  <g transform="translate(192 242) rotate(-15)">',
  '    <rect x="-78" y="-112" width="156" height="224" rx="24" fill="url(#c1)" stroke="#fff" stroke-width="7"/>',
  '    <circle cx="-30" cy="-45" r="12" fill="#fde047"/>',
  '    <circle cx="30" cy="45" r="12" fill="#fde047"/>',
  '    <circle cx="0" cy="0" r="12" fill="#fff"/>',
  '  </g>',
  '  <g transform="translate(292 238) rotate(13)">',
  '    <rect x="-78" y="-112" width="156" height="224" rx="24" fill="url(#c2)" stroke="#fff" stroke-width="7"/>',
  '    <ellipse cx="0" cy="0" rx="50" ry="82" transform="rotate(-20)" fill="#0f172a" stroke="#fff" stroke-width="5"/>',
  '    <path d="M-24 -32 C-6 -50, 22 -48, 30 -20 C18 -24, 6 -20, -6 -8 Z" fill="#38bdf8"/>',
  '    <path d="M24 32 C6 50, -22 48, -30 20 C-18 24, -6 20, 6 8 Z" fill="#34d399"/>',
  '  </g>',
  '  <g transform="translate(256 390)">',
  '    <rect x="-124" y="-42" width="248" height="84" rx="42" fill="#0b1222" stroke="url(#ring)" stroke-width="7"/>',
  '    <text x="0" y="15" text-anchor="middle" fill="#fff" font-family="system-ui, sans-serif" font-size="44" font-weight="900" letter-spacing="4">BM 36</text>',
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
    category: room.category,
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
      ].slice(0, 30);
    }
  });

  scheduleSaveState();
}

/* ============================================================================
 * 3. 36 GAME MODES CATALOG (12 CARDS + 12 LUDO + 12 SNAKES & LADDERS)
 * ========================================================================== */

const ARCADE_FACTS = [
  "36 Games Unlocked: Switch tabs between 12 Card Games, 12 Ludo Variants, and 12 Snakes & Ladders!",
  "Ludo originated from the ancient royal game Pachisi—capturing a rival token grants an instant bonus roll!",
  "Snakes & Ladders ('Moksha Patam') rewards bold climbs, unless Boss Snake 99 sends you sliding down!",
  "In 7-0 Swap UNO, playing a 7 trades hands with the next player while 0 rotates every hand around the table!",
  "In Crazy Eights mode, every single 8 acts as a color-changing Wild card!"
];

const MODES = [
  /* ==================== 12 CARD VARIANTS ==================== */
  {
    id: "wonder", category: "cards", theme: "violet", badge: "✨",
    name: "UNO Wonder", tag: "Magic Twists",
    fact: "Wonder Surge forces +2 draws while Miracle Swap trades your entire hand!",
    desc: "Wonder Surge attacks, Miracle Hand Swaps, and dual-sided 3D flip cards.",
    rules: ["Wonder Surge deals +2 & skips.", "Miracle Swap trades hands with next seat.", "Tap ↻ on cards to inspect 3D alternate faces."],
    hint: "Save Miracle Swap for when your hand gets big and a rival drops to 1–2 cards."
  },
  {
    id: "liars", category: "cards", theme: "crimson", badge: "🎭",
    name: "UNO Liars", tag: "Bluff & Catch",
    fact: "Toggle Bluff Play to sneak any card—get caught for +3, or bait a false call!",
    desc: "Sneak illegal cards with Bluff Mode or hit LIAR! to bust suspicious rivals.",
    rules: ["Toggle '🎭 Bluff' to play ANY card.", "Tap LIAR! after an opponent's move.", "Caught bluffer or false accuser draws +3."],
    hint: "Bluff when stuck without the active color, or play honest cards to bait false accusations."
  },
  {
    id: "flip", category: "cards", theme: "ocean", badge: "🌓",
    name: "UNO Flip!", tag: "Light & Dark",
    fact: "One Flip card rotates every hand to Pink, Teal, Orange, and Purple!",
    desc: "Switch the entire table between Light Side and high-voltage Dark Side.",
    rules: ["FLIP cards toggle Light and Dark decks.", "Dark Side turns +2 into +5.", "Dark Skip becomes Skip Everyone (extra turn)."],
    hint: "Tap ↻ on your cards anytime to preview what awaits on the Dark Side."
  },
  {
    id: "original", category: "cards", theme: "emerald", badge: "🃏",
    name: "Original UNO", tag: "Classic Arcade",
    fact: "Pure, fast-paced classic rules—easy to learn and ruthless at 1 card.",
    desc: "Timeless UNO with Skip, Reverse, Draw +2, Wild, and Wild +4.",
    rules: ["Match color, number, or symbol.", "Wilds switch the active color.", "Call UNO! before dropping to 1 card."],
    hint: "Hold onto a Wild +4 as an emergency color-breaker late in the round."
  },
  {
    id: "super_mario", category: "cards", theme: "amber", badge: "⭐",
    name: "Super Mario UNO", tag: "Power-Ups",
    fact: "Super Star shields nullify incoming draw stacks—even massive combos!",
    desc: "Super Star shields, Bowser table-wide attacks, and Blooper ink splashes.",
    rules: ["Super Star blocks your next draw penalty.", "Bowser hits ALL rivals for +2.", "Blooper splashes next player for +2 & skip."],
    hint: "Activate a Super Star early so you're immune when draw stacks start flying."
  },
  {
    id: "no_mercy", category: "cards", theme: "magenta", badge: "🔥",
    name: "UNO No Mercy", tag: "25-Card KO",
    fact: "Stack +2, +4, +6, and +10 bombs—hitting 25 cards knocks a player out!",
    desc: "Relentless draw stacking, Wild +6/+10 bombs, and 25-card sudden knockout.",
    rules: ["Stack draw cards to pass bigger penalties.", "Reaching 25+ cards eliminates the player.", "Last survivor or 0 cards wins!"],
    hint: "Always keep one Draw or Wild Draw card in reserve to deflect a stack."
  },
  {
    id: "crazy_eights", category: "cards", theme: "indigo", badge: "🎱",
    name: "Crazy Eights", tag: "8s Are Wild",
    fact: "Classic shedding card game where every 8 bends the table color to your will!",
    desc: "Every 8 is an instant color-changing Wild alongside classic skips and +2s.",
    rules: ["Match suit/color or rank.", "All 8s are Wild and can be played anytime.", "First player to shed all cards wins."],
    hint: "Save your 8s to escape color traps when opponents switch colors."
  },
  {
    id: "speed_blitz", category: "cards", theme: "teal", badge: "⚡",
    name: "Speed Blitz Cards", tag: "4-Card Sprint",
    fact: "Starts with just 4 cards per player—matches explode in under a minute!",
    desc: " Turbo 4-card starting hands loaded with extra Skips, Reverses, and +2s.",
    rules: ["Everyone starts with only 4 cards.", "Action card frequency is boosted.", "Call UNO! early—blink and the round is over!"],
    hint: "Hit the UNO! button as soon as you reach 2 cards so you aren't penalized on your winning setup."
  },
  {
    id: "all_wild", category: "cards", theme: "gold", badge: "🌈",
    name: "All Wild Chaos", tag: "100% Wilds",
    fact: "No color matching required—every single card in the deck is a Wild action!",
    desc: "Pure action mayhem: every card plays on anything with skips, swaps, and +4s.",
    rules: ["Every card is Wild and playable on your turn.", "Includes Wild Skip, Wild Reverse, Wild +2, and Wild +4.", "Pure tactical action timing!"],
    hint: "Unleash multi-draw and skip cards first to keep bots from emptying their hands."
  },
  {
    id: "uno_attack", category: "cards", theme: "crimson", badge: "💥",
    name: "Card Launcher Attack", tag: "Random Blasts",
    fact: "Tapping Draw triggers the card launcher: safe 0-card click or up to +6 blast!",
    desc: "Suspenseful launcher draws! Drawing can misfire 0 cards or blast 1–5 cards!",
    rules: ["Drawing triggers the unpredictable Launcher.", "35% chance of 0 cards (Lucky Click!).", "65% chance the launcher fires 2 to 5 cards!"],
    hint: "Sometimes pressing Draw when stuck gives you a 0-card free pass!"
  },
  {
    id: "seven_zero", category: "cards", theme: "violet", badge: "🔄",
    name: "7-0 Swap & Rotate", tag: "Hand Rotation",
    fact: "Every 7 swaps hands with a rival, and every 0 rotates ALL hands around the table!",
    desc: "House-rule favorite! Play a 7 to trade hands or a 0 to rotate every hand!",
    rules: ["Playing a 7 swaps your hand with the next active player.", "Playing a 0 rotates EVERY player's hand in turn order.", "Standard matching & UNO rules apply."],
    hint: "Never play a 7 or 0 when you only have 2 cards unless the next player has 1!"
  },
  {
    id: "double_deck", category: "cards", theme: "ocean", badge: "📚",
    name: "Double Deck Marathon", tag: "11-Card Epic",
    fact: "Massive 11-card starting hands with stackable draws and giant 160-card shoe.",
    desc: "Big-hand tactical marathon: 11 starting cards, draw stacking, and deep combos.",
    rules: ["Players start with 11 cards from a double shoe.", "Draw penalties stack (+2, +4, +6).", "35-card knockout ceiling keeps big hands tense."],
    hint: "Trim high-count colors first before firing off your stacked draw bombs."
  },

  /* ==================== 12 LUDO VARIANTS ==================== */
  {
    id: "ludo_classic", category: "ludo", theme: "emerald", badge: "🎲",
    name: "Classic Ludo", tag: "4-Token Royal",
    fact: "Roll a 6 to deploy from base, race 57 steps, and capture rivals on open tiles!",
    desc: "Traditional 4-token cross-board Ludo with star safe zones and bonus rolls.",
    rules: ["Roll a 6 to bring a token out of base & earn a bonus roll.", "Landing on an opponent on non-star tiles sends them back to base.", "Get all 4 tokens to Home (57) to win!"],
    hint: "Spread tokens across Safe Stars (★) so rivals can't send you back to base."
  },
  {
    id: "ludo_quick", category: "ludo", theme: "teal", badge: "⚡",
    name: "Quick Ludo Sprint", tag: "2-Token Fast",
    fact: "Starts with 1 token already on the track and only 2 tokens needed to win!",
    desc: "Fast 5-minute Ludo: 2 tokens per player with 1 token pre-deployed at start.",
    rules: ["Each seat plays with 2 tokens (1 starts on the board).", "Roll 6 to unlock your 2nd token.", "First player to guide both tokens Home wins!"],
    hint: "Escort your pre-deployed token to a Star tile before taking risky chases."
  },
  {
    id: "ludo_master", category: "ludo", theme: "gold", badge: "👑",
    name: "Ludo Master", tag: "Capture Boost",
    fact: "Capturing an opponent catapults your token +4 extra tiles forward!",
    desc: "Tactical pro Ludo where every capture grants a +4 tile surge and a bonus roll!",
    rules: ["Roll 6 to exit base.", "Capturing an enemy token boosts your token +4 steps forward + extra roll!", "Safe Stars protect tokens from captures."],
    hint: "Hunt rival tokens near corners for a free +4 shortcut and bonus turn."
  },
  {
    id: "ludo_battle", category: "ludo", theme: "crimson", badge: "⚔️",
    name: "Ludo Battle Royale", tag: "No Safe Zones",
    fact: "Zero safe stars on the outer ring—every single square is open combat!",
    desc: "Ruthless arena Ludo: NO safe star tiles anywhere outside the home stretch!",
    rules: ["Roll 5 or 6 to deploy from base.", "No safe squares on the main 52-tile loop!", "Captures award an immediate bonus dice roll."],
    hint: "Dash straight for your colored Home Stretch—nowhere on the main track is safe!"
  },
  {
    id: "ludo_blitz", category: "ludo", theme: "amber", badge: "🚀",
    name: "Ludo Blitz Exit", tag: "Easy Launch",
    fact: "Roll a 4, 5, or 6 to launch tokens out of base—non-stop track action!",
    desc: "No waiting in base! Roll 4, 5, or 6 to deploy tokens onto the track immediately.",
    rules: ["Tokens exit base on a 4, 5, OR 6!", "Rolling a 6 or capturing grants a bonus turn.", "First to bring 3 tokens Home wins."],
    hint: "Flood the track early with all 3 tokens so you always have flexible moves."
  },
  {
    id: "ludo_kingpin", category: "ludo", theme: "violet", badge: "💎",
    name: "Ludo Kingpin", tag: "Double Sixes",
    fact: "Rolling a 6 on an active token moves it DOUBLE distance (12 steps)!",
    desc: "High-roller Ludo: rolling a 6 moves active track tokens 12 full spaces!",
    rules: ["6 deploys from base OR moves an active token 12 spaces!", "Exact roll not required to enter Home.", "All 4 tokens Home wins."],
    hint: "Use 12-step mega jumps to leapfrog straight past dangerous opponent clusters."
  },
  {
    id: "ludo_warp", category: "ludo", theme: "indigo", badge: "🌀",
    name: "Ludo Warp Portals", tag: "Hyper Jumps",
    fact: "Warp pads on steps 10, 23, and 36 teleport tokens +7 spaces ahead!",
    desc: "Sci-fi Ludo with glowing Warp Tiles that catapult your token +7 steps forward!",
    rules: ["Landing on steps 10, 23, or 36 triggers a +7 Warp Jump!", "Roll 6 to exit base.", "Bring all 4 tokens Home to win."],
    hint: "Aim for Warp pads to shave 21 steps off a token's lap around the board!"
  },
  {
    id: "ludo_bomb", category: "ludo", theme: "magenta", badge: "💣",
    name: "Ludo Minefield", tag: "Hazard Tiles",
    fact: "Watch your step—hidden blast tiles knock tokens back 6 spaces!",
    desc: "Explosive Ludo! Bomb tiles knock careless tokens back 6 spaces on impact.",
    rules: ["Hazard tiles at track spots 15, 29, and 43 knock tokens back -6 steps!", "Safe Stars remain immune.", "3 tokens Home wins."],
    hint: "Move an alternate token if a roll would drop your lead runner onto a Bomb tile."
  },
  {
    id: "ludo_reverse", category: "ludo", theme: "ocean", badge: "⏪",
    name: "Ludo Tactical Retreat", tag: "1s Step Back",
    fact: "Rolling a 1 pulls a token backward 2 steps—perfect for surprise ambushes!",
    desc: "Twisted Ludo where rolling a 1 moves back 2 spaces to ambush trailing foes!",
    rules: ["Roll 5 or 6 to deploy.", "Rolling a 1 moves an active token backward 2 spaces (can capture!).", "3 tokens Home wins."],
    hint: "Use a 1-roll backward hop to snipe an opponent who thought they were safe behind you!"
  },
  {
    id: "ludo_shield", category: "ludo", theme: "emerald", badge: "🛡️",
    name: "Ludo Iron Shield", tag: "1-Hit Armor",
    fact: "Every freshly deployed token enters with a 1-hit Shield against its first capture!",
    desc: "Armored Ludo: every token leaves base with a Shield that blocks 1 capture!",
    rules: ["Newly deployed tokens carry an Iron Shield.", "If hit while shielded, the shield breaks instead of returning to base!", "4 tokens Home wins."],
    hint: "Push unshielded tokens to Home first while shielded decoys block the rear."
  },
  {
    id: "ludo_sudden", category: "ludo", theme: "crimson", badge: "🏆",
    name: "Ludo Sudden Death", tag: "1st Home Wins",
    fact: "All 4 tokens start unlocked—the very FIRST token to reach Home wins instantly!",
    desc: "High-stakes 1-lap showdown! First player to get ANY single token Home wins!",
    rules: ["2 tokens start ready at the gate; 2 in base.", "Every capture resets a rival's sprint.", "First single token to reach step 57 wins immediately!"],
    hint: "Keep a chaser behind the leader's runner to snipe them before the Home Stretch!"
  },
  {
    id: "ludo_superdice", category: "ludo", theme: "gold", badge: "🎰",
    name: "Ludo Octa-Dice (D8)", tag: "1–8 Mega Die",
    fact: "Uses an 8-sided Super Die! Roll 6, 7, or 8 to deploy and earn bonus turns!",
    desc: "Supercharged 8-sided dice Ludo! Deploy and earn bonus turns on 6, 7, or 8!",
    rules: ["Rolls range from 1 to 8!", "6, 7, or 8 deploys from base & grants an extra roll.", "All 4 tokens Home wins."],
    hint: "Combo streaks of 6, 7, and 8 can take a token half-way around the board in one turn!"
  },

  /* ==================== 12 SNAKES & LADDERS VARIANTS ==================== */
  {
    id: "snl_classic", category: "snakes", theme: "emerald", badge: "🐍",
    name: "Classic Snakes & Ladders", tag: "100-Tile Original",
    fact: "Balanced ladders and classic vipers all the way to square 100!",
    desc: "The beloved 10×10 board: climb golden ladders, dodge vipers, and reach 100!",
    rules: ["Roll 1–6 to advance up the 100-tile serpentine board.", "Ladders boost you up; Snake heads slide you down.", "Reach tile 100 to win!"],
    hint: "Rolling a 6 grants a bonus roll—chain two 6s to clear the mid-board snakes!"
  },
  {
    id: "snl_viper_pit", category: "snakes", theme: "crimson", badge: "🩸",
    name: "Viper Pit Survival", tag: "12 Brutal Snakes",
    fact: "Twice the snakes and scarce ladders—only the luckiest explorers reach 100!",
    desc: "Hardcore jungle board packed with 12 venomous snakes and high-risk shortcuts.",
    rules: ["12 dense snakes guard the upper rows (including 98, 95, and 92!).", "3 rare Mega-Ladders offer massive rescues.", "First to 100 survives!"],
    hint: "Hold onto hope—Mega Ladder 28 leaps straight to 84 past half the pit!"
  },
  {
    id: "snl_sky_ladders", category: "snakes", theme: "ocean", badge: "🪜",
    name: "Sky Ladders Express", tag: "12 Rocket Ladders",
    fact: "Loaded with 12 towering sky-ladders for thrilling back-and-forth comebacks!",
    desc: "High-flying race with 12 giant ladders and just 4 sneaky trap snakes!",
    rules: ["12 Rocket Ladders launch players across multiple rows.", "Rolling a 6 awards a bonus roll.", "Fastest climb to 100 wins!"],
    hint: "Even from tile 4, a single ladder launch puts you right back in contention."
  },
  {
    id: "snl_bounce", category: "snakes", theme: "amber", badge: "🪃",
    name: "Exact 100 Bounce-Back", tag: "Precision Finish",
    fact: "Overshooting 100 bounces you BACKWARD—right toward the tile 97 snake!",
    desc: "Tournament rule: you must hit 100 by exact count or bounce backward!",
    rules: ["Overshooting 100 rebounds backward by the extra pips!", "Bouncing onto 97 triggers a snake slide!", "Exact landing on 100 wins."],
    hint: "Sitting on 98? Pray for a 2—a 5 bounces you back to 97!"
  },
  {
    id: "snl_portals", category: "snakes", theme: "violet", badge: "🌌",
    name: "Quantum Portal Grid", tag: "Mystery Warps",
    fact: "Portal tiles randomly phase-shift you +15 tiles forward or -10 backward!",
    desc: "Cosmic 10×10 grid with unstable Quantum Portals alongside snakes & ladders!",
    rules: ["Every multiple of 15 (15, 30, 45, 60, 75, 90) is a Quantum Portal!", "Portals warp +14 forward (65%) or -9 back (35%).", "Reach 100 to stabilize!"],
    hint: "Quantum Portals favor bold climbers two-thirds of the time."
  },
  {
    id: "snl_antidote", category: "snakes", theme: "teal", badge: "🧪",
    name: "Venom & Antidote", tag: "Snake Immunity",
    fact: "Climbing any ladder brews an Antidote vial that blocks your next snake bite!",
    desc: "Every ladder climb grants an Antidote Shield that cancels 1 snake slide!",
    rules: ["Climbing a Ladder awards 1 Antidote Shield (🧪).", "Landing on a Snake with Antidote burns the vial and keeps you safe!", "First to 100 wins."],
    hint: "Once you hold an Antidote vial, fearless high rolls carry zero snake risk!"
  },
  {
    id: "snl_turbo", category: "snakes", theme: "gold", badge: "🏎️",
    name: "Turbo Double-Dice", tag: "2D6 Roll (2–12)",
    fact: "Roll TWO dice (2–12) every turn—blistering speed from start to finish!",
    desc: "High-octane race rolling 2d6 (2 to 12 steps per turn) across all 100 squares!",
    rules: ["Rolls simulate 2d6 (2 through 12 steps)!", "Rolling 11 or 12 grants an instant Turbo Bonus Roll!", "First to 100 takes the checkered flag."],
    hint: "With 2–12 range, nobody is ever out of reach—one lucky 12 + ladder spans 70 tiles!"
  },
  {
    id: "snl_boss99", category: "snakes", theme: "magenta", badge: "🐉",
    name: "Hydra Boss 99", tag: "99 → Tile 5!",
    fact: "Tiles 96, 98, and 99 are guarded by the Hydra—99 drops all the way to tile 5!",
    desc: "Heart-pounding finale! A colossal Hydra guards 99 (99 → 5) right before victory!",
    rules: ["Generous ladders speed everyone into the 90s.", "Tile 99 drops to 5; 98 drops to 42; 96 drops to 64!", "Thread the needle to 100!"],
    hint: "Jumping from 94 with a 6 is the cleanest way to bypass the entire Hydra nest!"
  },
  {
    id: "snl_swap", category: "snakes", theme: "indigo", badge: "🔀",
    name: "Body-Swap Ladders", tag: "Rival Collisions",
    fact: "Landing on an opponent's square hijacks their spot or knocks them back 10!",
    desc: "Interactive PvP board! Landing on a rival knocks them back 10 tiles!",
    rules: ["Landing on an occupied tile blasts that opponent -10 tiles backward!", "Rolling a 1 while behind swaps places with the player directly ahead of you (25% proc)!", "First to 100 wins."],
    hint: "Trailing in last place? A lucky 1 can trigger a position hijack!"
  },
  {
    id: "snl_gold_rush", category: "snakes", theme: "gold", badge: "🪙",
    name: "Treasure Climb 100", tag: "Boost Chests",
    fact: "Golden Chests on 20, 40, 60, and 80 fire a +8 cannon boost!",
    desc: "Adventure board with Treasure Chests every 20 tiles that fire +8 boosts!",
    rules: ["Squares 20, 40, 60, and 80 hold Treasure Cannons (+8 tiles!).", "Classic ladders and snakes remain active.", "First adventurer to 100 wins."],
    hint: "Chaining tile 20's cannon (+8 → 28) links straight into Ladder 28 → 76!"
  },
  {
    id: "snl_storm", category: "snakes", theme: "ocean", badge: "⛈️",
    name: "Shifting Storm Grid", tag: "Dynamic Wind",
    fact: "Tailwinds on even turns push +2 extra steps on rolls of 5 or 6!",
    desc: "Weather-charged climb where Storm Gusts push high rolls +2 bonus spaces!",
    rules: ["Rolling a 5 or 6 catches a Storm Tailwind for +2 bonus tiles!", "Snakes and ladders trigger after wind drift.", "First to 100 wins."],
    hint: "Account for the +2 tailwind on 5s and 6s when approaching top-row ladders!"
  },
  {
    id: "snl_duel", category: "snakes", theme: "crimson", badge: "🎯",
    name: "Knockback Duel 100", tag: "PvP Bumps",
    fact: "Landing on a rival sends them all the way back to the nearest multiple of 10!",
    desc: "Cutthroat race where landing on any rival bumps them back to Base-10 checkpoints!",
    rules: ["Every 10th tile (10, 20, ... 90) is an anchor checkpoint.", "Landing on a rival knocks them back to their previous checkpoint!", "Reach 100 to win."],
    hint: "Park on multiples of 10—anchors can't lose progress when bumped!"
  }
];

/* ============================================================================
 * 4. MULTI-ENGINE BACKEND: CARDS + LUDO + SNAKES & LADDERS
 * ========================================================================== */

const LIGHT_COLORS = ["red", "yellow", "green", "blue"];
const DARK_COLORS = ["pink", "teal", "orange", "purple"];
const SEAT_COLORS = ["red", "green", "yellow", "blue"];
const CARD_VALUES = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "skip", "reverse", "draw2"];
const MARIO_SPECIALS = ["star", "bowser", "blooper"];

// Ludo Safe Global Track Indices (0..51): Starts (0,13,26,39) + Stars (8,21,34,47)
const LUDO_SAFE_SPOTS = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

function buildSnakesBoardConfig(modeId) {
  const presets = {
    snl_viper_pit: {
      ladders: { 4: 38, 28: 84, 51: 91 },
      snakes: { 19: 6, 33: 11, 47: 25, 58: 36, 66: 44, 73: 52, 81: 60, 88: 49, 92: 70, 95: 56, 97: 63, 98: 22 }
    },
    snl_sky_ladders: {
      ladders: { 3: 24, 8: 31, 14: 46, 21: 59, 29: 68, 36: 74, 44: 82, 53: 87, 62: 93, 71: 94, 78: 96, 85: 99 },
      snakes: { 49: 27, 67: 45, 89: 69, 97: 77 }
    },
    snl_boss99: {
      ladders: { 5: 27, 13: 48, 22: 61, 35: 74, 50: 86, 65: 91 },
      snakes: { 43: 18, 69: 47, 84: 63, 96: 64, 98: 42, 99: 5 }
    },
    snl_gold_rush: {
      ladders: { 6: 25, 28: 76, 45: 79, 68: 92 },
      snakes: { 32: 12, 54: 34, 77: 57, 94: 72, 98: 78 }
    }
  };
  return presets[modeId] || {
    ladders: { 4: 25, 13: 46, 28: 76, 33: 52, 42: 63, 50: 69, 62: 81, 74: 92 },
    snakes: { 27: 7, 40: 19, 49: 30, 66: 45, 79: 58, 89: 53, 95: 75, 98: 64 }
  };
}

const rooms = new Map();
const roomStreams = new Map();

function randCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 5; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function clearRoomBotTimer(room) {
  if (room.botTimer) {
    clearTimeout(room.botTimer);
    room.botTimer = null;
  }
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

/* ---- CARD GENERATION ---- */
function makeCard(modeId) {
  const id = crypto.randomUUID().slice(0, 8);

  if (modeId === "all_wild") {
    const awPool = ["wild", "wild", "wild_skip", "wild_reverse", "wild2", "wild4"];
    const v = awPool[Math.floor(Math.random() * awPool.length)];
    return { id, color: "wild", value: v, darkColor: "wild", darkValue: v };
  }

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

  if (modeId === "crazy_eights" && Math.random() < 0.18) {
    return { id, color: "wild", value: "8", darkColor: "wild", darkValue: "8" };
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
  const valPool = modeId === "flip" || modeId === "wonder"
    ? [...CARD_VALUES, "flip"]
    : modeId === "speed_blitz"
      ? ["1", "2", "3", "4", "5", "skip", "skip", "reverse", "draw2", "draw2"]
      : CARD_VALUES;

  const value = valPool[Math.floor(Math.random() * valPool.length)];
  if (modeId === "crazy_eights" && value === "8") {
    return { id, color: "wild", value: "8", darkColor: "wild", darkValue: "8" };
  }
  const darkColor = DARK_COLORS[Math.floor(Math.random() * DARK_COLORS.length)];
  const darkValue = value === "draw2" ? "draw5" : value === "skip" ? "skip_all" : value;
  return { id, color, value, darkColor, darkValue };
}

function face(card, isDark) {
  if (isDark && card.darkColor) return { color: card.darkColor, value: card.darkValue };
  return { color: card.color, value: card.value };
}

function getStartingHandSize(modeId) {
  if (modeId === "speed_blitz") return 4;
  if (modeId === "double_deck") return 11;
  return 7;
}

function getLudoTokenSetup(modeId) {
  if (modeId === "ludo_quick") {
    return [
      { idx: 0, step: 0, shield: false },
      { idx: 1, step: -1, shield: false }
    ];
  }
  if (modeId === "ludo_blitz" || modeId === "ludo_bomb" || modeId === "ludo_reverse") {
    return [0, 1, 2].map((i) => ({ idx: i, step: -1, shield: false }));
  }
  if (modeId === "ludo_sudden") {
    return [
      { idx: 0, step: 0, shield: false },
      { idx: 1, step: 0, shield: false },
      { idx: 2, step: -1, shield: false },
      { idx: 3, step: -1, shield: false }
    ];
  }
  return [0, 1, 2, 3].map((i) => ({
    idx: i,
    step: -1,
    shield: modeId === "ludo_shield"
  }));
}

function createRoom(hostName, modeId = "wonder") {
  let code = randCode();
  while (rooms.has(code)) code = randCode();
  const modeObj = MODES.find((m) => m.id === modeId) || MODES[0];

  const room = {
    code,
    modeId: modeObj.id,
    modeName: modeObj.name,
    category: modeObj.category,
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
    // Card state
    deck: [],
    discard: [],
    // Board dice state (Ludo & Snakes)
    dice: null,
    awaitingMove: false,
    movableTokens: [],
    boardConfig: modeObj.category === "snakes" ? buildSnakesBoardConfig(modeObj.id) : null,
    players: [],
    log: [`Room ${code} opened — ${modeObj.name}`]
  };

  if (room.category === "cards") {
    const shoeSize = room.modeId === "double_deck" ? 150 : 88;
    for (let i = 0; i < shoeSize; i++) room.deck.push(makeCard(room.modeId));
    let first = makeCard(room.modeId);
    if (room.modeId !== "all_wild") {
      let tries = 0;
      while (face(first, false).color === "wild" && tries < 15) {
        first = makeCard(room.modeId);
        tries += 1;
      }
    }
    room.discard.push(first);
    const f0 = face(first, false);
    room.activeColor = f0.color === "wild" ? "red" : f0.color;
  }

  addPlayer(room, hostName || "Player 1", false);
  rooms.set(code, room);
  return room;
}

function addPlayer(room, name, isBot = false) {
  const maxSeats = room.category === "ludo" ? 4 : 6;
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

  if (room.players.length >= maxSeats) {
    return room.players[room.players.length - 1];
  }

  const seatIdx = room.players.length;
  const player = {
    id: crypto.randomUUID().slice(0, 8),
    name: cleanName,
    isBot,
    seatColor: SEAT_COLORS[seatIdx % SEAT_COLORS.length],
    // Cards
    hand: [],
    calledUno: false,
    eliminated: false,
    hasStar: false,
    // Ludo
    tokens: room.category === "ludo" ? getLudoTokenSetup(room.modeId) : [],
    // Snakes & Ladders
    snlPos: 1,
    antidote: 0
  };

  if (room.category === "cards") {
    const count = getStartingHandSize(room.modeId);
    for (let i = 0; i < count; i++) player.hand.push(makeCard(room.modeId));
  }

  room.players.push(player);
  pushEvent(room, `${player.name} joined (${player.seatColor.toUpperCase()})`, "info", "pop");
  return player;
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
  room.dice = null;
  room.awaitingMove = false;
  room.movableTokens = [];

  if (room.category === "cards") {
    room.deck = [];
    const shoeSize = room.modeId === "double_deck" ? 150 : 88;
    for (let i = 0; i < shoeSize; i++) room.deck.push(makeCard(room.modeId));
    let first = makeCard(room.modeId);
    if (room.modeId !== "all_wild") {
      let tries = 0;
      while (face(first, false).color === "wild" && tries < 15) {
        first = makeCard(room.modeId);
        tries += 1;
      }
    }
    room.discard = [first];
    const f0 = face(first, false);
    room.activeColor = f0.color === "wild" ? "red" : f0.color;

    const handCount = getStartingHandSize(room.modeId);
    room.players.forEach((p) => {
      p.hand = [];
      for (let i = 0; i < handCount; i++) p.hand.push(makeCard(room.modeId));
      p.calledUno = false;
      p.eliminated = false;
      p.hasStar = false;
    });
    pushEvent(room, `Cards dealt (${room.modeName}) — tap a glowing card!`, "glow", "fanfare", "Match active color/value or drop a Wild!");
  } else if (room.category === "ludo") {
    room.players.forEach((p, idx) => {
      p.seatColor = SEAT_COLORS[idx % 4];
      p.tokens = getLudoTokenSetup(room.modeId);
      p.eliminated = false;
    });
    pushEvent(room, `${room.modeName} started — tap 🎲 Roll Dice!`, "glow", "fanfare", "Roll to deploy tokens and race to Home (57)!");
  } else if (room.category === "snakes") {
    room.boardConfig = buildSnakesBoardConfig(room.modeId);
    room.players.forEach((p, idx) => {
      p.seatColor = SEAT_COLORS[idx % 4];
      p.snlPos = 1;
      p.antidote = 0;
      p.eliminated = false;
    });
    pushEvent(room, `${room.modeName} started — tap 🎲 Roll Dice to climb to 100!`, "glow", "fanfare", "Climb golden ladders & dodge snakes to reach 100!");
  }

  scheduleBotTurn(room);
}

/* ============================================================================
 * 4A. CARD ENGINE LOGIC
 * ========================================================================== */

function checkSurvivorWin(room) {
  if (room.winner) return true;
  const alive = room.players.filter((x) => !x.eliminated);
  if (room.started && room.players.length > 1 && alive.length === 1) {
    room.winner = alive[0].name;
    clearRoomBotTimer(room);
    recordMatchResult(room, room.winner);
    pushEvent(room, `${room.winner} wins by Knockout Survival!`, "glow", "fanfare", "Survivor Victory!");
    return true;
  }
  return false;
}

function drawCards(room, playerIdx, count) {
  const p = room.players[playerIdx];
  if (!p || p.eliminated) return;
  const actual = Math.max(0, count);
  for (let i = 0; i < actual; i++) {
    if (room.deck.length < 4) {
      for (let k = 0; k < 45; k++) room.deck.push(makeCard(room.modeId));
    }
    p.hand.push(room.deck.pop());
  }
  if (p.hand.length > 1) p.calledUno = false;

  const limit = room.modeId === "no_mercy" ? 25 : room.modeId === "double_deck" ? 35 : 48;
  if (p.hand.length >= limit && room.players.filter((x) => !x.eliminated).length > 1) {
    p.eliminated = true;
    pushEvent(room, `${p.name} hit ${p.hand.length} cards — KNOCKED OUT!`, "danger", "bonk", `Knockout at ${limit}+ cards!`);
    checkSurvivorWin(room);
  }
}

function isLegalStandardPlay(room, card) {
  if (room.category !== "cards") return false;
  const top = face(room.discard[room.discard.length - 1], room.isDark);
  const f = face(card, room.isDark);

  if (room.pendingDraw > 0) {
    const canStack = ["no_mercy", "super_mario", "wonder", "double_deck"].includes(room.modeId);
    if (!canStack) return false;
    return f.value.includes("draw") || f.value.includes("wild") || f.value.includes("wonder");
  }

  if (room.modeId === "all_wild") return true;
  if (room.modeId === "crazy_eights" && f.value === "8") return true;
  if (f.color === "wild") return true;
  if (f.color === room.activeColor || f.color === top.color) return true;
  if (f.value === top.value) return true;
  return false;
}

function playCard(room, playerIdx, cardId, chosenColor = null, bluffRequested = false) {
  if (room.category !== "cards") return { ok: false, error: "Not a card room." };
  if (!room.started || room.winner) return { ok: false, error: "Tap Deal to start!" };
  if (playerIdx !== room.turn) return { ok: false, error: "Wait for your turn!" };

  const player = room.players[playerIdx];
  if (!player || player.eliminated) return { ok: false, error: "Seat knocked out." };

  const cardIdx = player.hand.findIndex((c) => c.id === cardId);
  if (cardIdx === -1) return { ok: false, error: "Card not in hand." };

  const card = player.hand[cardIdx];
  const legalMove = isLegalStandardPlay(room, card);

  if (!legalMove && !(room.modeId === "liars" && bluffRequested && room.pendingDraw === 0)) {
    return {
      ok: false,
      error: room.pendingDraw > 0
        ? `Stack a Draw card or tap Draw (+${room.pendingDraw})!`
        : room.modeId === "liars"
          ? "Doesn't match! Toggle '🎭 Bluff' to sneak it."
          : "Match color/value or play a Wild."
    };
  }

  const actualFace = face(card, room.isDark);
  const isBluff = room.modeId === "liars" && !legalMove;
  const topFace = face(room.discard[room.discard.length - 1], room.isDark);
  const palette = room.isDark ? DARK_COLORS : LIGHT_COLORS;
  const validChosen = palette.includes(chosenColor) ? chosenColor : palette[0];

  const isWildCard = actualFace.color === "wild" || (room.modeId === "crazy_eights" && actualFace.value === "8");
  const effectiveColor = isBluff
    ? (palette.includes(chosenColor) ? chosenColor : room.activeColor)
    : isWildCard
      ? validChosen
      : actualFace.color;
  const effectiveValue = isBluff ? topFace.value : actualFace.value;

  player.hand.splice(cardIdx, 1);
  room.discard.push(card);
  room.lastPlay = { playerIndex: playerIdx, playerName: player.name, isBluff, challenged: false };
  room.activeColor = effectiveColor;

  let advance = 1;
  let sound = "play";
  let ruleTriggered = `Played ${effectiveValue.toUpperCase()} (${room.activeColor.toUpperCase()})`;

  if (effectiveValue === "wonder_surge") {
    const victimIdx = nextActiveIndex(room, room.turn, 1);
    drawCards(room, victimIdx, 2);
    sound = "star";
    ruleTriggered = `Wonder Surge: ${room.players[victimIdx].name} drew +2 & skipped.`;
    pushEvent(room, `${player.name} cast WONDER SURGE (+2 to ${room.players[victimIdx].name})`, "glow", sound, ruleTriggered);
    advance = 2;
  } else if ((effectiveValue === "miracle_swap" || (room.modeId === "seven_zero" && effectiveValue === "7")) && room.players.filter((x) => !x.eliminated).length > 1) {
    const targetIdx = nextActiveIndex(room, room.turn, 1);
    const tmp = player.hand;
    player.hand = room.players[targetIdx].hand;
    room.players[targetIdx].hand = tmp;
    sound = "star";
    ruleTriggered = `Hand Swap: Traded hands with ${room.players[targetIdx].name}!`;
    pushEvent(room, `${player.name} swapped hands with ${room.players[targetIdx].name}!`, "glow", sound, ruleTriggered);
  } else if (room.modeId === "seven_zero" && effectiveValue === "0" && room.players.filter((x) => !x.eliminated).length > 1) {
    const active = room.players.filter((x) => !x.eliminated);
    if (room.dir === 1) {
      const lastH = active[active.length - 1].hand;
      for (let i = active.length - 1; i > 0; i--) active[i].hand = active[i - 1].hand;
      active[0].hand = lastH;
    } else {
      const firstH = active[0].hand;
      for (let i = 0; i < active.length - 1; i++) active[i].hand = active[i + 1].hand;
      active[active.length - 1].hand = firstH;
    }
    sound = "flip";
    ruleTriggered = "0-Rotate Rule: Every player rotated hands around the table!";
    pushEvent(room, `${player.name} played 0 — ALL HANDS ROTATED!`, "glow", sound, ruleTriggered);
  } else if (effectiveValue === "reverse" || effectiveValue === "wild_reverse") {
    const activeCount = room.players.filter((x) => !x.eliminated).length;
    if (activeCount === 2) {
      advance = 2;
      sound = "boing";
      pushEvent(room, `${player.name} played REVERSE (2P Skip!)`, "glow", sound, "2-Player Reverse acts as Skip.");
    } else {
      room.dir *= -1;
      sound = "boing";
      pushEvent(room, `${player.name} reversed direction`, "glow", sound, "Direction flipped.");
    }
  } else if (effectiveValue === "skip" || effectiveValue === "wild_skip") {
    advance = 2;
    sound = "boing";
    pushEvent(room, `${player.name} skipped next seat`, "glow", sound, "Next seat skipped.");
  } else if (effectiveValue === "skip_all") {
    advance = 0;
    sound = "boing";
    pushEvent(room, `${player.name} played SKIP EVERYONE (bonus turn!)`, "glow", sound, "Skip Everyone grants an instant extra turn.");
  } else if (effectiveValue === "flip" || effectiveValue === "wild_flip") {
    room.isDark = !room.isDark;
    const np = room.isDark ? DARK_COLORS : LIGHT_COLORS;
    room.activeColor = np.includes(chosenColor) ? chosenColor : np[0];
    sound = "flip";
    pushEvent(room, `${player.name} flipped to ${room.isDark ? "DARK SIDE" : "LIGHT SIDE"}!`, "glow", sound, "Deck flipped!");
  } else if (effectiveValue === "star") {
    player.hasStar = true;
    sound = "star";
    pushEvent(room, `${player.name} activated SUPER STAR shield!`, "glow", sound, "Star blocks next draw penalty.");
  } else if (effectiveValue === "bowser") {
    room.players.forEach((other, idx) => {
      if (idx !== playerIdx && !other.eliminated) drawCards(room, idx, 2);
    });
    sound = "bonk";
    pushEvent(room, `${player.name} summoned BOWSER (+2 to all rivals!)`, "danger", sound, "Bowser hits every rival for +2.");
  } else if (effectiveValue === "blooper") {
    const targetIdx = nextActiveIndex(room, room.turn, 1);
    drawCards(room, targetIdx, 2);
    sound = "bonk";
    pushEvent(room, `${player.name} inked ${room.players[targetIdx].name} (+2)!`, "danger", sound, "Blooper deals +2 & skips.");
    advance = 2;
  }

  let drawAmt = 0;
  if (effectiveValue === "draw2" || effectiveValue === "wild2") drawAmt = 2;
  if (effectiveValue === "draw5") drawAmt = 5;
  if (effectiveValue === "wild4") drawAmt = 4;
  if (effectiveValue === "wild5") drawAmt = 5;
  if (effectiveValue === "wild6") drawAmt = 6;
  if (effectiveValue === "wild10") drawAmt = 10;

  if (drawAmt > 0) {
    const canStack = ["no_mercy", "super_mario", "wonder", "double_deck"].includes(room.modeId);
    if (canStack) {
      room.pendingDraw += drawAmt;
      pushEvent(room, `${player.name} stacked +${drawAmt} (Stack +${room.pendingDraw}!)`, "danger", "bonk", `Stack now at +${room.pendingDraw}.`);
    } else {
      const victimIdx = nextActiveIndex(room, room.turn, 1);
      const victim = room.players[victimIdx];
      if (victim.hasStar) {
        victim.hasStar = false;
        pushEvent(room, `${victim.name}'s Star blocked +${drawAmt}!`, "glow", "star", "Star Shield blocked draw!");
      } else {
        drawCards(room, victimIdx, drawAmt);
        pushEvent(room, `${victim.name} drew +${drawAmt} cards`, "info", "bonk", `+${drawAmt} draw penalty & skip.`);
      }
      advance = 2;
    }
  } else if (![
    "wonder_surge", "miracle_swap", "reverse", "wild_reverse", "skip",
    "wild_skip", "skip_all", "flip", "wild_flip", "star", "bowser", "blooper"
  ].includes(effectiveValue) && !(room.modeId === "seven_zero" && (effectiveValue === "7" || effectiveValue === "0"))) {
    pushEvent(room, `${player.name} played ${effectiveValue.toUpperCase()} (${room.activeColor.toUpperCase()})`, "info", sound, ruleTriggered);
  }

  if (checkSurvivorWin(room)) return { ok: true, room };

  if (player.hand.length === 1 && !player.calledUno) {
    drawCards(room, playerIdx, 2);
    pushEvent(room, `${player.name} forgot UNO! (+2 penalty)`, "danger", "liar", "Forgot UNO! at 1 card.");
  }

  if (player.hand.length === 0) {
    room.winner = player.name;
    clearRoomBotTimer(room);
    recordMatchResult(room, player.name);
    pushEvent(room, `${player.name} emptied their hand and WINS!`, "glow", "fanfare", "0 Cards Remaining — Winner!");
    return { ok: true, room };
  }

  if (advance > 0) room.turn = nextActiveIndex(room, room.turn, advance);
  else broadcastRoom(room);

  scheduleBotTurn(room);
  return { ok: true, room };
}

function drawAction(room, playerIdx) {
  if (room.category !== "cards") return { ok: false, error: "Use Roll Dice in board modes." };
  if (!room.started || room.winner) return { ok: false, error: "Tap Deal to start!" };
  if (playerIdx !== room.turn) return { ok: false, error: "Wait for your turn!" };
  const player = room.players[playerIdx];

  if (room.pendingDraw > 0) {
    const amt = room.pendingDraw;
    room.pendingDraw = 0;
    if (player.hasStar) {
      player.hasStar = false;
      pushEvent(room, `${player.name} blocked +${amt} with Super Star!`, "glow", "star", "Star nullified draw stack!");
    } else {
      drawCards(room, playerIdx, amt);
      pushEvent(room, `${player.name} took the +${amt} stack!`, "danger", "bonk", `Absorbed +${amt} stack.`);
    }
    if (!room.winner) {
      room.turn = nextActiveIndex(room, room.turn, 1);
      scheduleBotTurn(room);
    }
    return { ok: true, room };
  }

  if (room.modeId === "uno_attack") {
    const misfire = Math.random() < 0.35;
    if (misfire) {
      pushEvent(room, `Launcher CLICKED! ${player.name} drew 0 cards!`, "glow", "star", "Card Launcher Misfire: 0 cards drawn!");
    } else {
      const blast = 2 + Math.floor(Math.random() * 4);
      drawCards(room, playerIdx, blast);
      pushEvent(room, `Launcher BLASTED ${player.name} with +${blast} cards!`, "danger", "bonk", `Launcher fired +${blast} cards!`);
    }
    if (!room.winner) {
      room.turn = nextActiveIndex(room, room.turn, 1);
      scheduleBotTurn(room);
    }
    return { ok: true, room };
  }

  drawCards(room, playerIdx, 1);
  if (!room.winner) {
    pushEvent(room, `${player.name} drew 1 card`, "info", "draw", "Drew 1 card.");
    room.turn = nextActiveIndex(room, room.turn, 1);
    scheduleBotTurn(room);
  }
  return { ok: true, room };
}

function callLiar(room, challengerIdx) {
  if (room.modeId !== "liars") return { ok: false, error: "Only active in UNO Liars!" };
  if (!room.lastPlay || room.lastPlay.challenged || room.lastPlay.playerIndex === challengerIdx) {
    return { ok: false, error: "No move to challenge!" };
  }
  room.lastPlay.challenged = true;
  const accuser = room.players[challengerIdx];
  const targetIdx = room.lastPlay.playerIndex;
  const target = room.players[targetIdx];

  if (room.lastPlay.isBluff) {
    drawCards(room, targetIdx, 3);
    pushEvent(room, `CAUGHT! ${target.name} bluffed and drew +3!`, "glow", "liar", "Bluffer penalized +3 cards!");
  } else {
    drawCards(room, challengerIdx, 3);
    pushEvent(room, `HONEST PLAY! ${accuser.name} drew +3 for false call!`, "danger", "liar", "False LIAR call penalized +3!");
  }
  scheduleBotTurn(room);
  return { ok: true, room };
}

/* ============================================================================
 * 4B. LUDO ENGINE LOGIC (12 VARIANTS)
 * ========================================================================== */

function canUnlockLudo(modeId, roll) {
  if (modeId === "ludo_blitz") return roll >= 4;
  if (modeId === "ludo_battle" || modeId === "ludo_reverse") return roll >= 5;
  if (modeId === "ludo_superdice") return roll >= 6;
  return roll === 6;
}

function getMovableLudoTokens(room, player, roll) {
  const list = [];
  player.tokens.forEach((t) => {
    if (t.step === 57) return;
    if (t.step === -1) {
      if (canUnlockLudo(room.modeId, roll)) list.push(t.idx);
      return;
    }
    if (room.modeId === "ludo_reverse" && roll === 1) {
      if (t.step >= 2 && t.step <= 50) list.push(t.idx);
      else if (t.step + 1 <= 57) list.push(t.idx);
      return;
    }
    const dist = (room.modeId === "ludo_kingpin" && roll === 6) ? 12 : roll;
    if (room.modeId === "ludo_kingpin") {
      list.push(t.idx);
    } else if (t.step + dist <= 57) {
      list.push(t.idx);
    }
  });
  return list;
}

function ludoGlobalIndex(seatIdx, step) {
  if (step < 0 || step > 50) return -1;
  return ((seatIdx * 13) + step) % 52;
}

function rollBoardDice(room, playerIdx) {
  if (!room.started || room.winner) return { ok: false, error: "Tap Restart / Play to start!" };
  if (playerIdx !== room.turn) return { ok: false, error: "Wait for your turn!" };
  if (room.category === "ludo" && room.awaitingMove) {
    return { ok: false, error: "Tap one of your glowing tokens to move!" };
  }

  const player = room.players[playerIdx];

  if (room.category === "ludo") {
    const maxDie = room.modeId === "ludo_superdice" ? 8 : 6;
    const roll = 1 + Math.floor(Math.random() * maxDie);
    room.dice = roll;

    const movable = getMovableLudoTokens(room, player, roll);
    if (movable.length === 0) {
      room.awaitingMove = false;
      room.movableTokens = [];
      pushEvent(room, `${player.name} rolled ${roll} — no legal token moves`, "info", "draw", `Rolled ${roll} (No valid moves).`);
      room.turn = nextActiveIndex(room, room.turn, 1);
      scheduleBotTurn(room);
      return { ok: true, room };
    }

    // Auto-move if only 1 distinct choice or bot
    if (movable.length === 1 && !player.isBot) {
      return moveLudoToken(room, playerIdx, movable[0]);
    }

    room.awaitingMove = true;
    room.movableTokens = movable;
    pushEvent(room, `${player.name} rolled a ${roll}! Select a token to move.`, "glow", "pop", `Rolled ${roll} — pick a glowing token.`);
    if (player.isBot) scheduleBotTurn(room);
    return { ok: true, room };
  }

  if (room.category === "snakes") {
    return executeSnakesRoll(room, playerIdx);
  }

  return { ok: false, error: "Invalid board action." };
}

function moveLudoToken(room, playerIdx, tokenIdx) {
  if (room.category !== "ludo") return { ok: false, error: "Not a Ludo room." };
  if (!room.started || room.winner) return { ok: false, error: "Game not active." };
  if (playerIdx !== room.turn) return { ok: false, error: "Not your turn!" };
  if (!room.dice) return { ok: false, error: "Roll the dice first!" };

  const player = room.players[playerIdx];
  const roll = room.dice;
  const movable = getMovableLudoTokens(room, player, roll);
  if (!movable.includes(Number(tokenIdx))) {
    return { ok: false, error: "That token cannot move on this roll." };
  }

  const token = player.tokens.find((t) => t.idx === Number(tokenIdx));
  room.awaitingMove = false;
  room.movableTokens = [];

  let ruleNote = `${player.name} moved Token #${token.idx + 1}`;
  let captured = false;
  let reachedHome = false;

  if (token.step === -1) {
    token.step = 0;
    ruleNote = `${player.name} deployed Token #${token.idx + 1} onto the track!`;
  } else if (room.modeId === "ludo_reverse" && roll === 1 && token.step >= 2 && token.step <= 50) {
    token.step -= 2;
    ruleNote = `${player.name} retreated Token #${token.idx + 1} back 2 steps!`;
  } else {
    const dist = (room.modeId === "ludo_kingpin" && roll === 6) ? 12 : roll;
    token.step = Math.min(57, token.step + dist);
    ruleNote = `${player.name} advanced Token #${token.idx + 1} (+${dist})`;
  }

  // Special Variant Tile Effects
  if (room.modeId === "ludo_warp" && [10, 23, 36].includes(token.step)) {
    token.step = Math.min(56, token.step + 7);
    ruleNote += " → 🌀 WARP +7!";
  }
  if (room.modeId === "ludo_bomb" && [15, 29, 43].includes(token.step)) {
    token.step = Math.max(0, token.step - 6);
    ruleNote += " → 💣 MINE -6!";
  }

  // Capture Check on Main Ring (0..50)
  const gIdx = ludoGlobalIndex(playerIdx, token.step);
  const isSafeTile = room.modeId !== "ludo_battle" && LUDO_SAFE_SPOTS.has(gIdx);

  if (gIdx !== -1 && !isSafeTile) {
    room.players.forEach((other, oSeat) => {
      if (oSeat === playerIdx) return;
      other.tokens.forEach((ot) => {
        if (ot.step >= 0 && ot.step <= 50 && ludoGlobalIndex(oSeat, ot.step) === gIdx) {
          if (ot.shield) {
            ot.shield = false;
            ruleNote += ` (Cracked ${other.name}'s Shield!)`;
          } else {
            ot.step = -1;
            captured = true;
            ruleNote += ` & CAPTURED ${other.name}!`;
          }
        }
      });
    });
  }

  if (captured && room.modeId === "ludo_master" && token.step < 57) {
    token.step = Math.min(57, token.step + 4);
    ruleNote += " (+4 Master Boost!)";
  }

  if (token.step === 57) {
    reachedHome = true;
    ruleNote += " 🏠 HOME!";
  }

  // Victory Check
  const homeCount = player.tokens.filter((t) => t.step === 57).length;
  const winTarget = room.modeId === "ludo_sudden" ? 1 : player.tokens.length;

  if (homeCount >= winTarget) {
    room.winner = player.name;
    clearRoomBotTimer(room);
    recordMatchResult(room, player.name);
    pushEvent(room, `🏆 ${player.name} wins ${room.modeName}!`, "glow", "fanfare", ruleNote);
    return { ok: true, room };
  }

  const bonusRoll = captured || reachedHome || (room.modeId === "ludo_superdice" ? roll >= 6 : roll === 6);
  room.dice = roll;

  if (bonusRoll) {
    pushEvent(room, `${ruleNote} — BONUS ROLL!`, "glow", captured ? "bonk" : "star", "Bonus Turn earned!");
  } else {
    pushEvent(room, ruleNote, "info", "play", ruleNote);
    room.turn = nextActiveIndex(room, room.turn, 1);
  }

  scheduleBotTurn(room);
  return { ok: true, room };
}

/* ============================================================================
 * 4C. SNAKES & LADDERS ENGINE LOGIC (12 VARIANTS)
 * ========================================================================== */

function executeSnakesRoll(room, playerIdx) {
  const player = room.players[playerIdx];
  const isTwoDice = room.modeId === "snl_turbo";
  const roll = isTwoDice
    ? (2 + Math.floor(Math.random() * 6) + Math.floor(Math.random() * 6))
    : (1 + Math.floor(Math.random() * 6));

  room.dice = roll;
  let pos = player.snlPos;
  let note = `${player.name} rolled ${roll}`;
  let sound = "play";

  // Body-Swap behind hijack on 1
  if (room.modeId === "snl_swap" && roll === 1) {
    const ahead = room.players
      .filter((p, idx) => idx !== playerIdx && p.snlPos > pos)
      .sort((a, b) => a.snlPos - b.snlPos)[0];
    if (ahead && Math.random() < 0.35) {
      const tmp = ahead.snlPos;
      ahead.snlPos = pos;
      player.snlPos = tmp;
      pushEvent(room, `🔀 ${player.name} rolled 1 & SWAPPED places with ${ahead.name} (Tile ${tmp})!`, "glow", "flip", "Swap Hijack!");
      room.turn = nextActiveIndex(room, room.turn, 1);
      scheduleBotTurn(room);
      return { ok: true, room };
    }
  }

  let delta = roll;
  if (room.modeId === "snl_storm" && roll >= 5) {
    delta += 2;
    note += " (+2 Storm Tailwind)";
  }

  let nextPos = pos + delta;
  if (nextPos > 100) {
    if (room.modeId === "snl_bounce") {
      const over = nextPos - 100;
      nextPos = 100 - over;
      note += ` → Bounced back to ${nextPos}!`;
      sound = "boing";
    } else {
      nextPos = 100;
    }
  } else {
    note += ` → Tile ${nextPos}`;
  }

  const cfg = room.boardConfig || buildSnakesBoardConfig(room.modeId);

  // Treasure Chests
  if (room.modeId === "snl_gold_rush" && [20, 40, 60, 80].includes(nextPos)) {
    nextPos = Math.min(100, nextPos + 8);
    note += ` → 🪙 Chest Cannon to ${nextPos}!`;
    sound = "star";
  }

  // Quantum Portals
  if (room.modeId === "snl_portals" && nextPos < 100 && nextPos % 15 === 0) {
    const boost = Math.random() < 0.65 ? 14 : -9;
    nextPos = Math.max(1, Math.min(99, nextPos + boost));
    note += ` → 🌌 Portal warped to ${nextPos}!`;
    sound = "flip";
  }

  // Ladders
  if (cfg.ladders[nextPos]) {
    const dest = cfg.ladders[nextPos];
    note += ` → 🪜 LADDER UP to ${dest}!`;
    nextPos = dest;
    sound = "star";
    if (room.modeId === "snl_antidote") {
      player.antidote += 1;
      note += " (+1 🧪 Antidote)";
    }
  } else if (cfg.snakes[nextPos]) {
    // Snakes
    if (room.modeId === "snl_antidote" && player.antidote > 0) {
      player.antidote -= 1;
      note += ` → 🧪 Antidote blocked Snake at ${nextPos}!`;
      sound = "star";
    } else {
      const dest = cfg.snakes[nextPos];
      note += ` → 🐍 SNAKE SLIDE to ${dest}!`;
      nextPos = dest;
      sound = "bonk";
    }
  }

  player.snlPos = nextPos;

  // PvP Collisions
  if (nextPos > 1 && nextPos < 100 && (room.modeId === "snl_swap" || room.modeId === "snl_duel")) {
    room.players.forEach((other, oIdx) => {
      if (oIdx === playerIdx) return;
      if (other.snlPos === nextPos) {
        if (room.modeId === "snl_duel") {
          other.snlPos = Math.max(1, Math.floor((nextPos - 1) / 10) * 10 || 1);
          note += ` (🎯 Bumped ${other.name} to ${other.snlPos}!)`;
        } else {
          other.snlPos = Math.max(1, other.snlPos - 10);
          note += ` (💥 Knocked ${other.name} to ${other.snlPos}!)`;
        }
      }
    });
  }

  if (player.snlPos >= 100) {
    player.snlPos = 100;
    room.winner = player.name;
    clearRoomBotTimer(room);
    recordMatchResult(room, player.name);
    pushEvent(room, `🏆 ${player.name} reached 100 and WINS!`, "glow", "fanfare", note);
    return { ok: true, room };
  }

  const bonus = isTwoDice ? roll >= 11 : roll === 6;
  if (bonus) {
    pushEvent(room, `${note} — BONUS ROLL!`, "glow", sound, "High Roll Bonus Turn!");
  } else {
    pushEvent(room, note, sound === "bonk" ? "danger" : "info", sound, note);
    room.turn = nextActiveIndex(room, room.turn, 1);
  }

  scheduleBotTurn(room);
  return { ok: true, room };
}

/* ============================================================================
 * 4D. UNIFIED PACED BOT AI (CARDS + LUDO + SNAKES)
 * ========================================================================== */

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

    if (room.category === "cards") {
      const palette = room.isDark ? DARK_COLORS : LIGHT_COLORS;
      const legal = bot.hand.find((c) => isLegalStandardPlay(room, c));
      if (legal) {
        if (bot.hand.length === 2) bot.calledUno = true;
        const f = face(legal, room.isDark);
        const col = (f.color === "wild" || f.value === "8")
          ? palette[Math.floor(Math.random() * palette.length)]
          : f.color;
        playCard(room, botIdx, legal.id, col, false);
        return;
      }
      if (room.modeId === "liars" && room.pendingDraw === 0 && bot.hand.length > 0 && Math.random() < 0.42) {
        if (bot.hand.length === 2) bot.calledUno = true;
        const sneaky = bot.hand[Math.floor(Math.random() * bot.hand.length)];
        playCard(room, botIdx, sneaky.id, room.activeColor, true);
        return;
      }
      drawAction(room, botIdx);
      return;
    }

    if (room.category === "ludo") {
      if (!room.awaitingMove) {
        rollBoardDice(room, botIdx);
        return;
      }
      // Smart Ludo Bot: prefer Home finish -> deploy from base -> furthest runner
      const choices = room.movableTokens || [];
      let pick = choices[0];
      let bestScore = -999;
      choices.forEach((tIdx) => {
        const tok = bot.tokens.find((t) => t.idx === tIdx);
        if (!tok) return;
        let score = tok.step;
        if (tok.step + room.dice === 57) score += 200;
        if (tok.step === -1) score += 80;
        if (score > bestScore) {
          bestScore = score;
          pick = tIdx;
        }
      });
      moveLudoToken(room, botIdx, pick);
      return;
    }

    if (room.category === "snakes") {
      rollBoardDice(room, botIdx);
    }
  }, 750);
}

/* ============================================================================
 * 4E. ROOM SANITIZER FOR REAL-TIME CLIENTS
 * ========================================================================== */

function sanitizeRoomForPlayer(room, playerId) {
  const meIdx = room.players.findIndex((p) => p.id === playerId);
  const me = meIdx !== -1 ? room.players[meIdx] : null;
  const myTurn = Boolean(room.started && !room.winner && me && !me.eliminated && room.turn === meIdx);

  const playableIds = (room.category === "cards" && myTurn && me && me.hand)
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
    category: room.category,
    started: room.started,
    winner: room.winner,
    dir: room.dir,
    turn: room.turn,
    isDark: room.isDark,
    activeColor: room.activeColor,
    pendingDraw: room.pendingDraw,
    deckCount: room.deck.length,
    topCard: room.category === "cards" && room.discard.length
      ? face(room.discard[room.discard.length - 1], room.isDark)
      : null,
    dice: room.dice,
    awaitingMove: room.awaitingMove,
    movableTokens: myTurn ? room.movableTokens : [],
    boardConfig: room.boardConfig,
    canChallengeLiar,
    playableIds,
    hintCardId: playableIds[0] || null,
    lastEvent: room.lastEvent,
    log: room.log.slice(0, 14),
    players: room.players.map((p, idx) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      seatIdx: idx,
      seatColor: p.seatColor,
      cardCount: p.hand.length,
      calledUno: p.calledUno,
      eliminated: p.eliminated,
      hasStar: Boolean(p.hasStar),
      tokens: p.tokens,
      snlPos: p.snlPos,
      antidote: p.antidote,
      isTurn: Boolean(room.started && !room.winner && room.turn === idx),
      hand: (room.category === "cards" && p.id === playerId)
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
      category: r.category,
      playerCount: r.players.length
    });
  }
  return list.slice(0, 15);
}

/* ============================================================================
 * 5. ZERO-ESCAPE, XSS-SAFE CLIENT HTML & SVG BOARD RENDERERS
 * ========================================================================== */

function buildClientHtml() {
  const clientConfigJson = JSON.stringify({
    version: APP_VERSION,
    modes: MODES,
    facts: ARCADE_FACTS,
    lightColors: LIGHT_COLORS,
    darkColors: DARK_COLORS
  });

  const clientScript = [
    "(function () {",
    "  'use strict';",
    "  const CONFIG = " + clientConfigJson + ";",
    "  const BUILD_VERSION = CONFIG.version;",
    "  const MODES = CONFIG.modes;",
    "  const FACTS = CONFIG.facts;",
    "  const LIGHT_COLORS = CONFIG.lightColors;",
    "  const DARK_COLORS = CONFIG.darkColors;",
    "  const STORE_KEY = 'sedhai_bm_arcade_' + BUILD_VERSION;",
    "  const ADJS = ['Sunny', 'Turbo', 'Cosmic', 'Royal', 'Zippy', 'Clever', 'Lucky', 'Mighty'];",
    "  const ANIMALS = ['Panda', 'Gecko', 'Fox', 'Otter', 'Falcon', 'Koala', 'Tiger', 'Dolphin'];",
    "",
    "  /* Exact 52-tile 15x15 Ludo Outer Perimeter Coordinates [col, row] */",
    "  const LUDO_MAIN_PATH = [",
    "    [1,6],[2,6],[3,6],[4,6],[5,6], [6,5],[6,4],[6,3],[6,2],[6,1],[6,0], [7,0],[8,0],",
    "    [8,1],[8,2],[8,3],[8,4],[8,5], [9,6],[10,6],[11,6],[12,6],[13,6],[14,6], [14,7],[14,8],",
    "    [13,8],[12,8],[11,8],[10,8],[9,8], [8,9],[8,10],[8,11],[8,12],[8,13],[8,14], [7,14],[6,14],",
    "    [6,13],[6,12],[6,11],[6,10],[6,9], [5,8],[4,8],[3,8],[2,8],[1,8],[0,8], [0,7],[0,6]",
    "  ];",
    "  const LUDO_HOME_LANES = [",
    "    [[1,7],[2,7],[3,7],[4,7],[5,7],[6,7]],",
    "    [[7,1],[7,2],[7,3],[7,4],[7,5],[7,6]],",
    "    [[13,7],[12,7],[11,7],[10,7],[9,7],[8,7]],",
    "    [[7,13],[7,12],[7,11],[7,10],[7,9],[7,8]]",
    "  ];",
    "  const LUDO_BASE_SPOTS = [",
    "    [[1.8,1.8],[3.8,1.8],[1.8,3.8],[3.8,3.8]],",
    "    [[10.2,1.8],[12.2,1.8],[10.2,3.8],[12.2,3.8]],",
    "    [[10.2,10.2],[12.2,10.2],[10.2,12.2],[12.2,12.2]],",
    "    [[1.8,10.2],[3.8,10.2],[1.8,12.2],[3.8,12.2]]",
    "  ];",
    "  const SEAT_HEX = ['#ef4444', '#22c55e', '#eab308', '#3b82f6'];",
    "",
    "  function el(tag, className, text) {",
    "    const node = document.createElement(tag);",
    "    if (className) node.className = className;",
    "    if (text !== undefined && text !== null) node.textContent = String(text);",
    "    return node;",
    "  }",
    "",
    "  function svgEl(tag, attrs) {",
    "    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);",
    "    if (attrs) {",
    "      Object.keys(attrs).forEach(function (k) { node.setAttribute(k, String(attrs[k])); });",
    "    }",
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
    "    } catch (e) { return freshProfile(); }",
    "  }",
    "",
    "  let profile = loadProfile();",
    "  function saveProfile() {",
    "    try { localStorage.setItem(STORE_KEY, JSON.stringify(profile)); } catch (e) {}",
    "    drawHeaderStats();",
    "  }",
    "",
    "  let activeCategory = 'cards';",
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
    "        osc.start(now); osc.stop(now + 0.33);",
    "        return;",
    "      }",
    "      osc.type = (type === 'bonk' || type === 'liar') ? 'sawtooth' : (type === 'flip' || type === 'boing') ? 'triangle' : 'sine';",
    "      const freq = type === 'bonk' ? 185 : type === 'liar' ? 150 : type === 'star' ? 580 : type === 'flip' ? 480 : 410;",
    "      osc.frequency.setValueAtTime(freq, now);",
    "      gain.gain.setValueAtTime(0.08, now);",
    "      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);",
    "      osc.start(now); osc.stop(now + 0.19);",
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
    "    box.appendChild(el('strong', null, prefix + ': '));",
    "    box.appendChild(el('span', null, text));",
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
    "  /* ---- CATEGORY TABS & 36 3D FLIP CARDS ---- */",
    "  function setCategory(cat) {",
    "    activeCategory = cat;",
    "    ['cards', 'ludo', 'snakes', 'all'].forEach(function (id) {",
    "      const btn = document.getElementById('tab_' + id);",
    "      if (btn) btn.className = (id === cat) ? 'tab-btn active' : 'tab-btn secondary';",
    "    });",
    "    renderModeCards();",
    "  }",
    "",
    "  function renderModeCards() {",
    "    const grid = document.getElementById('modeCards');",
    "    if (!grid) return;",
    "    grid.innerHTML = '';",
    "    const filtered = MODES.filter(function (m) {",
    "      return activeCategory === 'all' || m.category === activeCategory;",
    "    });",
    "",
    "    filtered.forEach(function (m) {",
    "      const isFlipped = flippedModeIds.has(m.id);",
    "      const scene = el('div', 'game-flip');",
    "      const inner = el('div', 'game-flip-inner' + (isFlipped ? ' flipped' : ''));",
    "",
    "      const front = el('div', 'game-side theme-' + (m.theme || 'violet'));",
    "      const fTop = el('div');",
    "      const fHead = el('div', 'card-top-row');",
    "      fHead.appendChild(el('span', 'pill', m.tag));",
    "      fHead.appendChild(el('div', 'mode-emblem', m.badge || '🎲'));",
    "      fTop.appendChild(fHead);",
    "      fTop.appendChild(el('h3', 'mode-title', m.name));",
    "      fTop.appendChild(el('p', 'mode-desc', m.desc));",
    "",
    "      const fActions = el('div', 'card-btn-row');",
    "      const btnRules = el('button', 'secondary', '↻ Rules');",
    "      btnRules.type = 'button';",
    "      btnRules.addEventListener('click', function (ev) {",
    "        ev.stopPropagation();",
    "        flippedModeIds.add(m.id);",
    "        playTone('flip');",
    "        inner.classList.add('flipped');",
    "      });",
    "      const btnPlay = el('button', 'play-btn', '▶ Play');",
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
    "      const back = el('div', 'game-side game-back');",
    "      const bTop = el('div');",
    "      bTop.appendChild(el('div', 'back-title', m.badge + ' ' + m.name));",
    "      bTop.appendChild(el('p', 'back-fact', '💡 ' + m.fact));",
    "      const ul = el('ul', 'back-rules');",
    "      (m.rules || []).forEach(function (rText) { ul.appendChild(el('li', null, rText)); });",
    "      bTop.appendChild(ul);",
    "",
    "      const bActions = el('div', 'card-btn-row');",
    "      const btnFront = el('button', 'secondary', '↺ Front');",
    "      btnFront.type = 'button';",
    "      btnFront.addEventListener('click', function (ev) {",
    "        ev.stopPropagation();",
    "        flippedModeIds.delete(m.id);",
    "        playTone('flip');",
    "        inner.classList.remove('flipped');",
    "      });",
    "      const btnPlayBack = el('button', 'play-btn', '▶ Play');",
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
    "        row.appendChild(left);",
    "        row.appendChild(el('strong', 'mint-text', r.wins + 'W'));",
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
    "        row.appendChild(el('span', null, h.modeName + ' • ' + h.winner));",
    "        row.appendChild(el('span', 'pill', h.won ? '🏆 WON' : 'PLAYED'));",
    "        histBox.appendChild(row);",
    "      });",
    "    } else {",
    "      histBox.appendChild(el('div', 'empty-note', 'Play any of the 36 games above to log matches!'));",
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
    "      roomsBox.appendChild(el('div', 'empty-note', 'No open lobbies — tap Play on any card to host!'));",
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
    "    toast('Offline mode — starting local match');",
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
    "    } catch (e) { toast('Could not connect to room'); }",
    "  }",
    "",
    "  function closeRealtime() {",
    "    clearInterval(pollId); pollId = null;",
    "    if (sse) { try { sse.close(); } catch (e) {} sse = null; }",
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
    "            if (d && d.ok && d.room && d.room.version !== lastVersion) drawTable(d.room, false);",
    "          } catch (e) {}",
    "        };",
    "      } catch (e) {}",
    "    }",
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
    "  /* ---- SVG LUDO BOARD RENDERER ---- */",
    "  function getLudoTokenCoords(seatIdx, tok) {",
    "    const s = seatIdx % 4;",
    "    if (tok.step === -1) return LUDO_BASE_SPOTS[s][tok.idx % 4];",
    "    if (tok.step === 57) {",
    "      const offsets = [[6.6,7],[7,6.6],[7.4,7],[7,7.4]];",
    "      return offsets[s];",
    "    }",
    "    if (tok.step >= 51) {",
    "      const laneIdx = Math.min(5, tok.step - 51);",
    "      return LUDO_HOME_LANES[s][laneIdx];",
    "    }",
    "    const gIdx = ((s * 13) + tok.step) % 52;",
    "    return LUDO_MAIN_PATH[gIdx];",
    "  }",
    "",
    "  function renderLudoBoard(room) {",
    "    const box = document.getElementById('boardSvgBox');",
    "    box.innerHTML = '';",
    "    const S = 30;",
    "    const svg = svgEl('svg', { viewBox: '0 0 450 450', class: 'board-svg' });",
    "    svg.appendChild(svgEl('rect', { x: 0, y: 0, width: 450, height: 450, rx: 16, fill: '#0f172a' }));",
    "",
    "    /* 4 Corner Bases */",
    "    const bases = [",
    "      { x: 0, y: 0, c: '#ef4444' },",
    "      { x: 9 * S, y: 0, c: '#22c55e' },",
    "      { x: 9 * S, y: 9 * S, c: '#eab308' },",
    "      { x: 0, y: 9 * S, c: '#3b82f6' }",
    "    ];",
    "    bases.forEach(function (b) {",
    "      svg.appendChild(svgEl('rect', { x: b.x + 3, y: b.y + 3, width: 6 * S - 6, height: 6 * S - 6, rx: 14, fill: b.c, 'fill-opacity': '0.24', stroke: b.c, 'stroke-width': 2 }));",
    "    });",
    "",
    "    /* 52 Main Track Cells */",
    "    const safeSet = new Set([0, 8, 13, 21, 26, 34, 39, 47]);",
    "    LUDO_MAIN_PATH.forEach(function (pt, idx) {",
    "      let fill = '#1e293b';",
    "      if (idx === 0) fill = 'rgba(239,68,68,0.45)';",
    "      else if (idx === 13) fill = 'rgba(34,197,94,0.45)';",
    "      else if (idx === 26) fill = 'rgba(234,179,8,0.45)';",
    "      else if (idx === 39) fill = 'rgba(59,130,246,0.45)';",
    "      svg.appendChild(svgEl('rect', { x: pt[0] * S + 1, y: pt[1] * S + 1, width: S - 2, height: S - 2, rx: 5, fill: fill, stroke: 'rgba(255,255,255,0.16)', 'stroke-width': 1 }));",
    "      if (room.modeId !== 'ludo_battle' && safeSet.has(idx)) {",
    "        const st = svgEl('text', { x: pt[0] * S + 15, y: pt[1] * S + 20, 'text-anchor': 'middle', fill: '#fbbf24', 'font-size': '13', 'font-weight': '900' });",
    "        st.textContent = '★';",
    "        svg.appendChild(st);",
    "      }",
    "    });",
    "",
    "    /* Home Stretch Colored Lanes */",
    "    LUDO_HOME_LANES.forEach(function (lane, sIdx) {",
    "      lane.slice(0, 5).forEach(function (pt) {",
    "        svg.appendChild(svgEl('rect', { x: pt[0] * S + 1, y: pt[1] * S + 1, width: S - 2, height: S - 2, rx: 5, fill: SEAT_HEX[sIdx], 'fill-opacity': '0.38', stroke: SEAT_HEX[sIdx], 'stroke-width': 1 }));",
    "      });",
    "    });",
    "",
    "    /* Center Crown Home */",
    "    svg.appendChild(svgEl('rect', { x: 6 * S + 2, y: 6 * S + 2, width: 3 * S - 4, height: 3 * S - 4, rx: 12, fill: '#1e293b', stroke: '#fbbf24', 'stroke-width': 2.5 }));",
    "    const crown = svgEl('text', { x: 225, y: 232, 'text-anchor': 'middle', fill: '#fbbf24', 'font-size': '22' });",
    "    crown.textContent = '👑';",
    "    svg.appendChild(crown);",
    "",
    "    /* Draw Player Tokens */",
    "    const movableSet = new Set(room.movableTokens || []);",
    "    (room.players || []).forEach(function (p, sIdx) {",
    "      const isMe = p.id === session.playerId;",
    "      (p.tokens || []).forEach(function (tok) {",
    "        const coords = getLudoTokenCoords(sIdx, tok);",
    "        const jitter = (tok.idx - 1.5) * 3.2;",
    "        const cx = coords[0] * S + 15 + (tok.step >= 0 && tok.step < 57 ? jitter : 0);",
    "        const cy = coords[1] * S + 15 + (tok.step >= 0 && tok.step < 57 ? jitter : 0);",
    "        const canClick = isMe && room.awaitingMove && movableSet.has(tok.idx);",
    "",
    "        const g = svgEl('g', { style: canClick ? 'cursor:pointer' : 'cursor:default' });",
    "        if (canClick) {",
    "          g.appendChild(svgEl('circle', { cx: cx, cy: cy, r: 14, fill: 'none', stroke: '#34d399', 'stroke-width': 3, 'stroke-dasharray': '4 2' }));",
    "          g.addEventListener('click', async function () {",
    "            const out = await postJson('/api/rooms/' + room.code + '/move', { playerId: session.playerId, tokenIdx: tok.idx });",
    "            if (!out || !out.ok) { playTone('bonk'); toast((out && out.error) || 'Cannot move'); }",
    "            else drawTable(out.room, true);",
    "          });",
    "        }",
    "        g.appendChild(svgEl('circle', { cx: cx, cy: cy, r: 10, fill: SEAT_HEX[sIdx % 4], stroke: '#ffffff', 'stroke-width': 2.2 }));",
    "        const lbl = svgEl('text', { x: cx, y: cy + 3.5, 'text-anchor': 'middle', fill: '#0f172a', 'font-size': '9.5', 'font-weight': '900' });",
    "        lbl.textContent = tok.shield ? '🛡' : String(tok.idx + 1);",
    "        g.appendChild(lbl);",
    "        svg.appendChild(g);",
    "      });",
    "    });",
    "",
    "    box.appendChild(svg);",
    "  }",
    "",
    "  /* ---- SVG SNAKES & LADDERS 10x10 RENDERER ---- */",
    "  function snlTileCenter(n) {",
    "    const idx = Math.max(1, Math.min(100, n)) - 1;",
    "    const rowFromBottom = Math.floor(idx / 10);",
    "    const rem = idx % 10;",
    "    const col = (rowFromBottom % 2 === 0) ? rem : (9 - rem);",
    "    const row = 9 - rowFromBottom;",
    "    return [col * 45 + 22.5, row * 45 + 22.5];",
    "  }",
    "",
    "  function renderSnakesBoard(room) {",
    "    const box = document.getElementById('boardSvgBox');",
    "    box.innerHTML = '';",
    "    const svg = svgEl('svg', { viewBox: '0 0 450 450', class: 'board-svg' });",
    "    svg.appendChild(svgEl('rect', { x: 0, y: 0, width: 450, height: 450, rx: 16, fill: '#0f172a' }));",
    "",
    "    for (let n = 1; n <= 100; n++) {",
    "      const c = snlTileCenter(n);",
    "      const x = c[0] - 22.5;",
    "      const y = c[1] - 22.5;",
    "      const even = n % 2 === 0;",
    "      const fill = n === 100 ? 'rgba(251,191,36,0.35)' : (even ? '#17233b' : '#111a2e');",
    "      svg.appendChild(svgEl('rect', { x: x + 1, y: y + 1, width: 43, height: 43, rx: 6, fill: fill, stroke: 'rgba(255,255,255,0.1)' }));",
    "      const num = svgEl('text', { x: x + 6, y: y + 13, fill: n === 100 ? '#fbbf24' : '#64748b', 'font-size': '10', 'font-weight': '800' });",
    "      num.textContent = n === 100 ? '👑100' : String(n);",
    "      svg.appendChild(num);",
    "    }",
    "",
    "    const cfg = room.boardConfig || { ladders: {}, snakes: {} };",
    "    /* Draw Ladders */",
    "    Object.keys(cfg.ladders || {}).forEach(function (fromStr) {",
    "      const from = Number(fromStr);",
    "      const to = cfg.ladders[fromStr];",
    "      const p1 = snlTileCenter(from);",
    "      const p2 = snlTileCenter(to);",
    "      svg.appendChild(svgEl('line', { x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1], stroke: '#34d399', 'stroke-width': 6, 'stroke-linecap': 'round', 'stroke-opacity': '0.55', 'stroke-dasharray': '6 5' }));",
    "    });",
    "",
    "    /* Draw Snakes */",
    "    Object.keys(cfg.snakes || {}).forEach(function (headStr) {",
    "      const head = Number(headStr);",
    "      const tail = cfg.snakes[headStr];",
    "      const p1 = snlTileCenter(head);",
    "      const p2 = snlTileCenter(tail);",
    "      const mx = (p1[0] + p2[0]) / 2 + 18;",
    "      const my = (p1[1] + p2[1]) / 2;",
    "      svg.appendChild(svgEl('path', { d: 'M ' + p1[0] + ' ' + p1[1] + ' Q ' + mx + ' ' + my + ' ' + p2[0] + ' ' + p2[1], fill: 'none', stroke: '#f43f5e', 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-opacity': '0.65' }));",
    "      const sh = svgEl('text', { x: p1[0], y: p1[1] + 5, 'text-anchor': 'middle', 'font-size': '13' });",
    "      sh.textContent = '🐍';",
    "      svg.appendChild(sh);",
    "    });",
    "",
    "    /* Draw Players */",
    "    (room.players || []).forEach(function (p, idx) {",
    "      const pt = snlTileCenter(p.snlPos || 1);",
    "      const ox = ((idx % 2) - 0.5) * 12;",
    "      const oy = (Math.floor(idx / 2) - 0.5) * 12;",
    "      svg.appendChild(svgEl('circle', { cx: pt[0] + ox, cy: pt[1] + oy, r: 10, fill: SEAT_HEX[idx % 4], stroke: '#fff', 'stroke-width': 2.2 }));",
    "      const t = svgEl('text', { x: pt[0] + ox, y: pt[1] + oy + 3.5, 'text-anchor': 'middle', fill: '#0f172a', 'font-size': '9.5', 'font-weight': '900' });",
    "      t.textContent = p.name.slice(0, 2).toUpperCase();",
    "      svg.appendChild(t);",
    "    });",
    "",
    "    box.appendChild(svg);",
    "  }",
    "",
    "  /* ---- CARD FORMATTING & RENDERER ---- */",
    "  function formatCardSymbol(val) {",
    "    const map = {",
    "      skip: '⊘ SKIP', wild_skip: 'W SKIP', skip_all: '⊘ ALL',",
    "      reverse: '⇄ REV', wild_reverse: 'W REV',",
    "      draw2: '+2', wild2: 'W +2', draw5: '+5',",
    "      wild: 'WILD', wild4: 'W +4', wild5: 'W +5', wild6: 'W +6', wild10: 'W +10',",
    "      wild_flip: 'W FLIP', flip: '🌓 FLIP',",
    "      wonder_surge: '⚡ +2', miracle_swap: '⇄ SWAP',",
    "      star: '★ STAR', bowser: '🔥 +2', blooper: '🦑 +2'",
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
    "    const topBar = el('div', 'card-corner-top');",
    "    topBar.appendChild(el('span', null, formatCardSymbol(f.value)));",
    "    if (canFlip && cardId) {",
    "      const fb = el('button', 'mini-flip', '↻');",
    "      fb.type = 'button';",
    "      fb.addEventListener('click', function (ev) {",
    "        ev.stopPropagation();",
    "        if (flippedIds.has(cardId)) flippedIds.delete(cardId); else flippedIds.add(cardId);",
    "        playTone('flip'); drawTable(latestRoom, true);",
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
    "        flippedIds.delete(cardId); flipHandAll = false;",
    "        playTone('flip'); drawTable(latestRoom, true);",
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
    "  async function submitCardPlay(cardId, chosenColor) {",
    "    if (!latestRoom) return;",
    "    highlightHint = false;",
    "    document.getElementById('hintStrip').style.display = 'none';",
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
    "    } catch (e) { toast('Network hiccup — retry'); }",
    "  }",
    "",
    "  function openTable(room) {",
    "    flipHandAll = false; highlightHint = false; bluffArmed = false;",
    "    recordedWinKey = null; flippedIds.clear(); lastVersion = -1;",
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
    "    const isCards = room.category === 'cards';",
    "    document.body.classList.toggle('dark-side', Boolean(isCards && room.isDark));",
    "    document.getElementById('tableTitle').textContent = room.modeName + ' • ' + room.code;",
    "",
    "    document.getElementById('cardArenaSection').style.display = isCards ? 'block' : 'none';",
    "    document.getElementById('handSection').style.display = isCards ? 'block' : 'none';",
    "    document.getElementById('flipHandBtn').style.display = isCards ? 'inline-flex' : 'none';",
    "    document.getElementById('boardArenaSection').style.display = isCards ? 'none' : 'flex';",
    "    document.getElementById('cardMetaBadges').style.display = isCards ? 'inline-flex' : 'none';",
    "",
    "    const me = (room.players || []).find(function (p) { return p.id === session.playerId; });",
    "    const myTurn = Boolean(room.started && !room.winner && me && me.isTurn);",
    "    const turnEl = document.getElementById('turnStatus');",
    "    turnEl.textContent = room.winner ? ('🏆 ' + room.winner + ' Won!') : (myTurn ? '🟢 YOUR TURN' : '⏳ Opponent Turn...');",
    "    turnEl.style.color = myTurn ? 'var(--mint)' : 'var(--gold)';",
    "",
    "    const ruleStrip = document.getElementById('ruleStrip');",
    "    if (profile.showRules !== false && room.lastEvent && room.lastEvent.ruleTriggered) {",
    "      ruleStrip.style.display = 'flex';",
    "      ruleStrip.textContent = '📘 ' + room.lastEvent.ruleTriggered;",
    "    } else { ruleStrip.style.display = 'none'; }",
    "",
    "    const winBanner = document.getElementById('winBanner');",
    "    if (room.winner) {",
    "      winBanner.style.display = 'flex';",
    "      winBanner.textContent = '🏆 ' + room.winner + ' wins! Tap ▶ Restart to play again.';",
    "      if (recordedWinKey !== room.code + ':' + room.winner) {",
    "        recordedWinKey = room.code + ':' + room.winner;",
    "        const won = Boolean(me && room.winner === me.name);",
    "        profile.gamesPlayed += 1;",
    "        if (won) profile.wins += 1;",
    "        profile.history = [{ modeName: room.modeName, winner: room.winner, won: won }].concat(profile.history).slice(0, 25);",
    "        saveProfile();",
    "      }",
    "    } else { winBanner.style.display = 'none'; }",
    "",
    "    if (room.lastEvent && room.lastEvent.id !== lastEventId) {",
    "      lastEventId = room.lastEvent.id;",
    "      toast(room.lastEvent.text);",
    "      setPipMessage('Pip', room.lastEvent.text);",
    "      playTone(room.lastEvent.sound || 'play');",
    "    }",
    "",
    "    /* Render Seats */",
    "    const seatsRow = document.getElementById('seatsRow');",
    "    seatsRow.innerHTML = '';",
    "    (room.players || []).forEach(function (p, sIdx) {",
    "      const seat = el('div', 'seat' + (p.isTurn ? ' active' : '') + (p.eliminated ? ' ko' : ''));",
    "      const top = el('div', 'seat-top');",
    "      const dot = el('span', 'color-dot');",
    "      dot.style.background = SEAT_HEX[sIdx % 4];",
    "      top.appendChild(dot);",
    "      top.appendChild(el('strong', null, p.name));",
    "      if (p.isBot) top.appendChild(el('span', 'pill', 'BOT'));",
    "      seat.appendChild(top);",
    "",
    "      const badges = el('div', 'seat-badges');",
    "      if (isCards) {",
    "        badges.appendChild(el('span', 'pill', p.eliminated ? '💀 KO' : (p.cardCount + ' cards')));",
    "        if (p.hasStar) badges.appendChild(el('span', 'pill gold-pill', '★ STAR'));",
    "        if (p.calledUno) badges.appendChild(el('span', 'pill gold-pill', 'UNO!'));",
    "      } else if (room.category === 'ludo') {",
    "        const homeN = (p.tokens || []).filter(function (t) { return t.step === 57; }).length;",
    "        badges.appendChild(el('span', 'pill', '🏠 ' + homeN + '/' + (p.tokens || []).length));",
    "      } else {",
    "        badges.appendChild(el('span', 'pill', 'Tile ' + (p.snlPos || 1) + '/100'));",
    "        if (p.antidote > 0) badges.appendChild(el('span', 'pill gold-pill', '🧪x' + p.antidote));",
    "      }",
    "      seat.appendChild(badges);",
    "      seatsRow.appendChild(seat);",
    "    });",
    "",
    "    if (isCards) {",
    "      const colorBadge = document.getElementById('colorVal');",
    "      colorBadge.textContent = String(room.activeColor || '').toUpperCase();",
    "      colorBadge.className = 'pill active-color-pill c-' + (room.activeColor || 'wild');",
    "      document.getElementById('sideVal').textContent = room.isDark ? '🌙 DARK' : '☀️ LIGHT';",
    "      document.getElementById('dirVal').textContent = room.dir === 1 ? '↻ CW' : '↺ CCW';",
    "      document.getElementById('deckCountLabel').textContent = (room.deckCount || 40) + ' left';",
    "",
    "      const stackBadge = document.getElementById('stackBadge');",
    "      if (room.pendingDraw > 0) {",
    "        stackBadge.style.display = 'inline-flex';",
    "        stackBadge.textContent = '🔥 STACK +' + room.pendingDraw;",
    "      } else { stackBadge.style.display = 'none'; }",
    "",
    "      document.getElementById('liarBtn').style.display = room.canChallengeLiar ? 'inline-flex' : 'none';",
    "      const bluffBtn = document.getElementById('bluffToggleBtn');",
    "      if (room.modeId === 'liars') {",
    "        bluffBtn.style.display = 'inline-flex';",
    "        bluffBtn.className = bluffArmed ? 'danger' : 'secondary';",
    "        bluffBtn.textContent = bluffArmed ? '🎭 Bluff: ON' : '🎭 Bluff: OFF';",
    "      } else { bluffBtn.style.display = 'none'; }",
    "",
    "      const discardSlot = document.getElementById('discardSlot');",
    "      discardSlot.innerHTML = '';",
    "      if (room.topCard) discardSlot.appendChild(makeCardEl(room.topCard, null, false, false, null, 0, null));",
    "",
    "      const handRow = document.getElementById('handRow');",
    "      handRow.innerHTML = '';",
    "      const playableSet = new Set(room.playableIds || []);",
    "      const hand = (me && me.hand) ? me.hand : [];",
    "      const mid = (hand.length - 1) / 2;",
    "      hand.forEach(function (c, idx) {",
    "        const canPlayNow = playableSet.has(c.id) || (myTurn && room.modeId === 'liars' && bluffArmed) || (highlightHint && room.hintCardId === c.id);",
    "        const angle = hand.length > 1 ? ((idx - mid) / Math.max(mid, 1)) * 5 : 0;",
    "        handRow.appendChild(makeCardEl(c.face, c.altFace, canPlayNow, true, c.id, angle, function () {",
    "          const needsColor = c.face.color === 'wild' || (room.modeId === 'crazy_eights' && c.face.value === '8') || Boolean(room.modeId === 'liars' && bluffArmed && !playableSet.has(c.id));",
    "          if (needsColor) promptWildColor(c.id);",
    "          else submitCardPlay(c.id, null);",
    "        }));",
    "      });",
    "    } else {",
    "      /* Board Dice & Interactive SVG */",
    "      document.getElementById('diceDisplay').textContent = room.dice ? ('🎲 ' + room.dice) : '🎲 -';",
    "      const rollBtn = document.getElementById('rollDiceBtn');",
    "      rollBtn.disabled = !myTurn || Boolean(room.awaitingMove);",
    "      rollBtn.textContent = room.awaitingMove ? '👆 Tap Glowing Token!' : (myTurn ? '🎲 Roll Dice!' : 'Waiting...');",
    "",
    "      const tokenBtns = document.getElementById('tokenQuickBtns');",
    "      tokenBtns.innerHTML = '';",
    "      if (room.category === 'ludo' && myTurn && room.awaitingMove && room.movableTokens) {",
    "        room.movableTokens.forEach(function (tIdx) {",
    "          const b = el('button', 'play-btn', 'Move Token #' + (tIdx + 1));",
    "          b.type = 'button';",
    "          b.addEventListener('click', async function () {",
    "            const out = await postJson('/api/rooms/' + room.code + '/move', { playerId: session.playerId, tokenIdx: tIdx });",
    "            if (out && out.ok) drawTable(out.room, true);",
    "          });",
    "          tokenBtns.appendChild(b);",
    "        });",
    "      }",
    "",
    "      if (room.category === 'ludo') renderLudoBoard(room);",
    "      else renderSnakesBoard(room);",
    "    }",
    "",
    "    const logList = document.getElementById('logList');",
    "    logList.innerHTML = '';",
    "    (room.log || []).forEach(function (entry) {",
    "      const r = el('div', 'row');",
    "      r.appendChild(el('span', null, entry));",
    "      logList.appendChild(r);",
    "    });",
    "  }",
    "",
    "  /* ---- LISTENERS ---- */",
    "  ['cards', 'ludo', 'snakes', 'all'].forEach(function (cat) {",
    "    document.getElementById('tab_' + cat).addEventListener('click', function () { setCategory(cat); playTone('pop'); });",
    "  });",
    "  document.getElementById('nickInput').addEventListener('change', function (e) {",
    "    profile.nickname = (e.target.value || '').trim().slice(0, 18) || randNick(); saveProfile();",
    "  });",
    "  document.getElementById('randNickBtn').addEventListener('click', function () {",
    "    profile.nickname = randNick(); saveProfile(); playTone('pop');",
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
    "    profile.sound = !profile.sound; saveProfile(); if (profile.sound) playTone('play');",
    "  });",
    "  document.getElementById('rulesToggle').addEventListener('change', function (e) {",
    "    profile.showRules = e.target.checked; saveProfile(); if (latestRoom) drawTable(latestRoom, true);",
    "  });",
    "  document.getElementById('flipHandBtn').addEventListener('click', function () {",
    "    flipHandAll = !flipHandAll; flippedIds.clear(); playTone('flip'); if (latestRoom) drawTable(latestRoom, true);",
    "  });",
    "  document.getElementById('bluffToggleBtn').addEventListener('click', function () {",
    "    bluffArmed = !bluffArmed; playTone('flip'); if (latestRoom) drawTable(latestRoom, true);",
    "  });",
    "  document.getElementById('joinCodeBtn').addEventListener('click', function () {",
    "    joinCode(document.getElementById('joinCodeInput').value);",
    "  });",
    "  document.getElementById('hubBtn').addEventListener('click', function () {",
    "    closeRealtime();",
    "    session = { code: null, playerId: null }; latestRoom = null;",
    "    document.body.classList.remove('dark-side');",
    "    document.getElementById('tableView').style.display = 'none';",
    "    document.getElementById('hubView').style.display = 'block';",
    "    syncHub();",
    "  });",
    "  document.getElementById('backHubBtn').addEventListener('click', function () { document.getElementById('hubBtn').click(); });",
    "  document.getElementById('pipBtn').addEventListener('click', function () {",
    "    factPos += 1; drawHeaderStats(); setPipMessage('Pip Tip', FACTS[factPos % FACTS.length]); playTone('flip');",
    "  });",
    "",
    "  document.getElementById('rollDiceBtn').addEventListener('click', async function () {",
    "    if (!session.code) return;",
    "    const out = await postJson('/api/rooms/' + session.code + '/roll', { playerId: session.playerId });",
    "    if (!out || !out.ok) { playTone('bonk'); toast((out && out.error) || 'Cannot roll'); }",
    "    else drawTable(out.room, true);",
    "  });",
    "",
    "  async function triggerDraw() {",
    "    if (!latestRoom) return;",
    "    const o = await postJson('/api/rooms/' + session.code + '/draw', { playerId: session.playerId });",
    "    if (!o || !o.ok) { playTone('bonk'); toast((o && o.error) || 'Cannot draw'); }",
    "    else drawTable(o.room, true);",
    "  }",
    "  document.getElementById('drawBtn').addEventListener('click', triggerDraw);",
    "  document.getElementById('deckPileBtn').addEventListener('click', triggerDraw);",
    "",
    "  document.getElementById('hintBtn').addEventListener('click', function () {",
    "    if (!latestRoom) return;",
    "    const m = MODES.find(function (x) { return x.id === latestRoom.modeId; });",
    "    const strip = document.getElementById('hintStrip');",
    "    strip.style.display = 'flex';",
    "    if (latestRoom.hintCardId) {",
    "      highlightHint = true;",
    "      strip.textContent = '💡 Hint: Glowing green card is playable! ' + ((m && m.hint) || '');",
    "      drawTable(latestRoom, true);",
    "    } else {",
    "      highlightHint = false;",
    "      strip.textContent = '💡 Hint: ' + ((m && m.hint) || 'Tap Draw Deck if you have no match!');",
    "    }",
    "  });",
    "",
    "  document.getElementById('qrBtn').addEventListener('click', function () {",
    "    const url = window.location.origin + '/?room=' + encodeURIComponent(session.code || '');",
    "    document.getElementById('modalCode').textContent = session.code || '';",
    "    document.getElementById('shareUrl').textContent = url;",
    "    document.getElementById('qrModal').classList.add('open');",
    "  });",
    "  document.getElementById('copyInviteBtn').addEventListener('click', function () {",
    "    const url = document.getElementById('shareUrl').textContent;",
    "    if (navigator.clipboard && url) navigator.clipboard.writeText(url).then(function () { toast('Invite link copied!'); });",
    "  });",
    "  document.getElementById('closeQrBtn').addEventListener('click', function () { document.getElementById('qrModal').classList.remove('open'); });",
    "  document.getElementById('cancelColorBtn').addEventListener('click', function () { pendingWildCardId = null; document.getElementById('colorModal').classList.remove('open'); });",
    "",
    "  document.getElementById('accountBtn').addEventListener('click', function () {",
    "    document.getElementById('accUser').value = profile.accountUsername || profile.nickname;",
    "    document.getElementById('accPin').value = '';",
    "    document.getElementById('accModal').classList.add('open');",
    "  });",
    "  document.getElementById('closeAccBtn').addEventListener('click', function () { document.getElementById('accModal').classList.remove('open'); });",
    "  document.getElementById('saveAccBtn').addEventListener('click', async function () {",
    "    const username = (document.getElementById('accUser').value || '').trim();",
    "    const pin = document.getElementById('accPin').value;",
    "    if (!username) return toast('Enter a username');",
    "    const out = await postJson('/api/accounts', { username: username, pin: pin });",
    "    if (out && out.ok) {",
    "      profile.accountUsername = out.account.username; profile.nickname = out.account.username; saveProfile();",
    "      document.getElementById('accModal').classList.remove('open');",
    "      toast('Signed in as ' + out.account.username); syncHub();",
    "    } else toast((out && out.error) || 'Account error');",
    "  });",
    "",
    "  document.getElementById('botBtn').addEventListener('click', async function () {",
    "    const o = await postJson('/api/rooms/' + session.code + '/bot', { playerId: session.playerId });",
    "    if (o && o.ok) drawTable(o.room, true); else if (o && o.error) toast(o.error);",
    "  });",
    "  document.getElementById('dealBtn').addEventListener('click', async function () {",
    "    flipHandAll = false; highlightHint = false; bluffArmed = false; recordedWinKey = null; flippedIds.clear();",
    "    const o = await postJson('/api/rooms/' + session.code + '/start', { playerId: session.playerId });",
    "    if (o && o.ok) drawTable(o.room, true);",
    "  });",
    "  document.getElementById('unoBtn').addEventListener('click', async function () {",
    "    playTone('star');",
    "    const o = await postJson('/api/rooms/' + session.code + '/uno', { playerId: session.playerId });",
    "    if (o && o.ok) drawTable(o.room, true);",
    "  });",
    "  document.getElementById('liarBtn').addEventListener('click', async function () {",
    "    const o = await postJson('/api/rooms/' + session.code + '/liar', { playerId: session.playerId });",
    "    if (!o || !o.ok) { playTone('bonk'); toast((o && o.error) || 'Cannot challenge'); }",
    "    else drawTable(o.room, true);",
    "  });",
    "",
    "  drawHeaderStats();",
    "  syncHub();",
    "  try {",
    "    const params = new URLSearchParams(window.location.search);",
    "    const inviteRoom = params.get('room');",
    "    if (inviteRoom) { document.getElementById('joinCodeInput').value = inviteRoom.toUpperCase(); joinCode(inviteRoom); }",
    "  } catch (e) {}",
    "})();"
  ].join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Sedhai Games — BM 36-Game Suite (${APP_VERSION})</title>
  <link rel="icon" type="image/svg+xml" href="/assets/icon.svg" />
  <link rel="alternate icon" type="image/png" href="/assets/logo.png" />
  <style>
    :root {
      --surface: rgba(17, 25, 44, 0.93);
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

    .container { max-width: 1200px; margin: 0 auto; padding: 16px; }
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
    button:hover:not(:disabled) { transform: translateY(-1px); filter: brightness(1.07); }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    button.play-btn { background: linear-gradient(135deg, #34d399, #10b981); color: #042419; box-shadow: 0 6px 16px rgba(16,185,129,0.28); }
    button.secondary { background: rgba(30, 41, 59, 0.92); color: var(--text); border: 1px solid var(--border); }
    button.warn { background: #f59e0b; color: #111827; }
    button.danger { background: #ef4444; color: #fff; }
    button.hint-btn { background: var(--sky); color: #082f49; }
    button.sm-btn { padding: 4px 10px; font-size: 11px; }

    .tabs-bar { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px; }
    .tab-btn { padding: 9px 15px; border-radius: 999px; font-size: 13px; }
    .tab-btn.active { background: linear-gradient(135deg, #fbbf24, #f59e0b); color: #0f172a; box-shadow: 0 0 16px rgba(251,191,36,0.4); }

    .bar {
      display: flex; gap: 8px; align-items: center; flex-wrap: wrap;
      margin-bottom: 16px; padding: 12px 14px; border-radius: 18px;
      background: rgba(15, 23, 42, 0.84); border: 1px solid var(--border);
    }
    .join-row { display: flex; gap: 8px; align-items: center; }

    /* 36 Animated 3D Game Flip Cards */
    .cards-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(245px, 1fr));
      gap: 16px; margin-top: 16px;
    }
    .game-flip { height: 255px; perspective: 1100px; cursor: pointer; }
    .game-flip-inner {
      position: relative; width: 100%; height: 100%;
      transform-style: preserve-3d; -webkit-transform-style: preserve-3d;
      transition: transform 0.6s cubic-bezier(0.22, 1, 0.36, 1);
    }
    @media (hover: hover) {
      .game-flip:hover .game-flip-inner:not(.flipped) { transform: translateY(-5px) rotateY(7deg); }
    }
    .game-flip-inner.flipped { transform: rotateY(180deg); }
    .game-side {
      position: absolute; inset: 0;
      backface-visibility: hidden; -webkit-backface-visibility: hidden;
      border-radius: 20px; padding: 16px; border: 2px solid rgba(255,255,255,0.22);
      display: flex; flex-direction: column; justify-content: space-between;
      box-shadow: 0 14px 28px rgba(0,0,0,0.38);
    }
    .game-back {
      transform: rotateY(180deg);
      background: linear-gradient(160deg, #1b2946, #0d1424);
      overflow-y: auto;
    }
    .card-top-row { display: flex; justify-content: space-between; align-items: center; }
    .mode-emblem {
      width: 38px; height: 38px; border-radius: 11px; display: flex; align-items: center; justify-content: center;
      font-size: 20px; background: rgba(0,0,0,0.26); border: 1px solid rgba(255,255,255,0.22);
    }
    .mode-title { margin: 10px 0 5px; font-size: 19px; font-weight: 900; }
    .mode-desc { margin: 0; font-size: 12.5px; line-height: 1.38; opacity: 0.95; }
    .card-btn-row { display: flex; gap: 8px; margin-top: 8px; }
    .card-btn-row button { flex: 1; }
    .back-title { color: var(--gold); font-weight: 900; font-size: 14.5px; }
    .back-fact { font-size: 11.5px; color: #bae6fd; margin: 5px 0; line-height: 1.32; }
    .back-rules { margin: 4px 0 0 16px; padding: 0; font-size: 11.5px; line-height: 1.38; color: #e2e8f0; }

    .theme-violet { background: linear-gradient(145deg, #4f46e5, #9333ea); }
    .theme-crimson { background: linear-gradient(145deg, #e11d48, #9f1239); }
    .theme-ocean { background: linear-gradient(145deg, #0284c7, #1d4ed8); }
    .theme-emerald { background: linear-gradient(145deg, #059669, #047857); }
    .theme-amber { background: linear-gradient(145deg, #d97706, #b45309); }
    .theme-magenta { background: linear-gradient(145deg, #9333ea, #db2777); }
    .theme-indigo { background: linear-gradient(145deg, #3730a3, #6d28d9); }
    .theme-teal { background: linear-gradient(145deg, #0d9488, #0369a1); }
    .theme-gold { background: linear-gradient(145deg, #ca8a04, #ea580c); }

    /* Table & Board Arena */
    .table-box {
      margin: 14px 0; padding: 18px 14px; border-radius: 24px;
      background: radial-gradient(ellipse at center, rgba(16,185,129,0.22), rgba(8,16,24,0.96));
      border: 1px solid rgba(52,211,153,0.34);
    }
    .seats { display: flex; justify-content: center; gap: 10px; flex-wrap: wrap; margin-bottom: 16px; }
    .seat {
      background: rgba(12, 19, 34, 0.92); border: 1px solid var(--border); border-radius: 15px;
      padding: 9px 13px; min-width: 138px; text-align: center;
    }
    .seat.active { border-color: var(--mint); box-shadow: 0 0 16px rgba(52,211,153,0.3); }
    .seat.ko { opacity: 0.45; }
    .seat-top { display: flex; justify-content: center; align-items: center; gap: 6px; font-size: 13px; }
    .color-dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; border: 1px solid #fff; }
    .seat-badges { margin-top: 6px; display: flex; gap: 4px; justify-content: center; flex-wrap: wrap; }

    .board-arena {
      display: flex; justify-content: center; align-items: center; gap: 22px; flex-wrap: wrap;
    }
    .board-svg-wrap { width: 100%; max-width: 440px; aspect-ratio: 1 / 1; }
    .board-svg { width: 100%; height: 100%; border-radius: 16px; box-shadow: 0 14px 34px rgba(0,0,0,0.5); border: 2px solid rgba(255,255,255,0.16); }
    .dice-panel {
      display: flex; flex-direction: column; align-items: center; gap: 10px;
      background: rgba(11, 18, 32, 0.9); border: 1px solid var(--border);
      padding: 18px 22px; border-radius: 20px; min-width: 210px;
    }
    .dice-readout { font-size: 34px; font-weight: 900; color: var(--gold); }

    .center-row { display: flex; justify-content: center; align-items: center; gap: 22px; flex-wrap: wrap; }
    .pile-col { display: flex; flex-direction: column; align-items: center; gap: 5px; }
    .pile-label { font-size: 11px; font-weight: 800; color: var(--muted); text-transform: uppercase; }
    .deck-pile {
      width: 88px; height: 124px; border-radius: 14px; cursor: pointer;
      background: linear-gradient(145deg, #1e293b, #0f172a);
      border: 2px solid var(--gold); color: var(--gold);
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; font-weight: 900;
    }

    .card-wrap { width: 88px; height: 124px; perspective: 780px; transform: rotate(var(--fan-angle, 0deg)); transition: transform 0.18s ease; }
    .card-wrap:hover { transform: translateY(-10px) rotate(0deg) scale(1.04); z-index: 5; }
    .card-3d { position: relative; width: 100%; height: 100%; transform-style: preserve-3d; -webkit-transform-style: preserve-3d; transition: transform 0.4s ease; }
    .card-3d.flipped { transform: rotateY(180deg); }
    .card-face {
      position: absolute; inset: 0; backface-visibility: hidden; -webkit-backface-visibility: hidden;
      border-radius: 14px; padding: 8px; display: flex; flex-direction: column; justify-content: space-between;
      font-weight: 900; border: 2px solid rgba(255,255,255,0.88); cursor: pointer; user-select: none;
    }
    .card-face.back { transform: rotateY(180deg); }
    .card-wrap.playable .card-face.front { border-color: var(--mint); box-shadow: 0 0 0 2px rgba(52,211,153,0.45), 0 0 18px rgba(52,211,153,0.75); }
    .card-corner-top { display: flex; justify-content: space-between; align-items: center; font-size: 11px; }
    .card-center-gem { text-align: center; font-size: 15px; }
    .card-corner-bot { text-align: right; font-size: 9px; }
    .mini-flip { padding: 1px 5px; font-size: 10px; border-radius: 6px; background: rgba(15,23,42,0.8); color: #fff; border: 1px solid rgba(255,255,255,0.4); }

    .c-red { background: linear-gradient(155deg, #f43f5e, #be123c); color: #fff; }
    .c-yellow { background: linear-gradient(155deg, #fde047, #eab308); color: #111827; }
    .c-green { background: linear-gradient(155deg, #34d399, #059669); color: #fff; }
    .c-blue { background: linear-gradient(155deg, #60a5fa, #2563eb); color: #fff; }
    .c-pink { background: linear-gradient(155deg, #f472b6, #db2777); color: #fff; }
    .c-teal { background: linear-gradient(155deg, #2dd4bf, #0d9488); color: #fff; }
    .c-orange { background: linear-gradient(155deg, #fb923c, #ea580c); color: #111827; }
    .c-purple { background: linear-gradient(155deg, #c084fc, #7e22ce); color: #fff; }
    .c-wild { background: linear-gradient(135deg, #1e293b, #475569); color: var(--gold); border-color: var(--gold); }
    .active-color-pill { font-size: 11px; padding: 3px 10px; }

    .hand-fan { display: flex; justify-content: center; align-items: flex-end; flex-wrap: wrap; gap: 6px; padding: 18px 8px 8px; min-height: 148px; }
    .color-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 14px 0; }
    .color-choice-btn { padding: 16px; font-size: 14px; font-weight: 900; border-radius: 14px; border: 2px solid #fff; }

    .pip-helper { position: fixed; left: 14px; bottom: 14px; z-index: 30; display: flex; align-items: flex-end; gap: 8px; max-width: 310px; }
    .pip-btn { width: 44px; height: 44px; border-radius: 50%; padding: 0; overflow: hidden; border: 2px solid var(--gold); background: #0f172a; flex-shrink: 0; }
    .pip-btn img { width: 100%; height: 100%; object-fit: cover; }
    .pip-msg { background: rgba(15, 23, 42, 0.96); border: 1px solid rgba(56,189,248,0.45); border-radius: 14px; padding: 8px 12px; font-size: 12px; line-height: 1.35; }

    .three-col { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 14px; margin-top: 16px; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--border); font-size: 13px; }
    footer { max-width: 1200px; margin: 14px auto 80px; padding: 0 16px; display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); }
    .modal { position: fixed; inset: 0; z-index: 45; display: none; align-items: center; justify-content: center; background: rgba(2,6,12,0.76); backdrop-filter: blur(5px); padding: 16px; }
    .modal.open { display: flex; }
    .modal-box { width: 100%; max-width: 380px; background: var(--surface); border: 1px solid var(--border); border-radius: 20px; padding: 20px; text-align: center; }
    .toast { position: fixed; right: 16px; bottom: 16px; z-index: 50; padding: 10px 15px; border-radius: 13px; font-weight: 800; font-size: 13px; background: #0f172a; border: 1px solid var(--gold); opacity: 0; transition: opacity 0.2s ease; pointer-events: none; }
    .toast.show { opacity: 1; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <img src="/assets/icon.svg" alt="BM Logo" />
      <span>Sedhai Games</span>
      <span class="pill">36-Game Arcade</span>
      <span class="pill gold-pill">${APP_VERSION}</span>
    </div>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <label style="display:flex;align-items:center;gap:4px;font-size:12px;color:var(--muted);cursor:pointer">
        <input id="rulesToggle" type="checkbox" checked />
        <span>Live Rules</span>
      </label>
      <button id="soundBtn" type="button" class="secondary" style="padding:7px 10px;font-size:12px">🔊 Sound</button>
      <button id="accountBtn" type="button" class="secondary" style="padding:7px 10px;font-size:12px">👤 Account</button>
      <button id="hubBtn" type="button" class="secondary" style="padding:7px 10px;font-size:12px">🎮 All Games</button>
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
            <h2 style="margin:0;color:var(--gold)">BM 36-Game Multiplayer Suite (Tap Card to Flip 3D Rules)</h2>
            <div id="factLine" style="font-size:12px;color:#bae6fd;margin-top:4px"></div>
          </div>
          <div class="join-row">
            <input id="joinCodeInput" placeholder="CODE" maxlength="6" style="width:105px;text-transform:uppercase;font-weight:800;text-align:center" />
            <button id="joinCodeBtn" type="button" class="secondary">Join Room</button>
          </div>
        </div>

        <div class="tabs-bar">
          <button id="tab_cards" type="button" class="tab-btn active">🃏 Card Games (12)</button>
          <button id="tab_ludo" type="button" class="tab-btn secondary">🎲 Ludo Variants (12)</button>
          <button id="tab_snakes" type="button" class="tab-btn secondary">🐍 Snakes &amp; Ladders (12)</button>
          <button id="tab_all" type="button" class="tab-btn secondary">✨ Show All (36)</button>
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

    <!-- TABLE / BOARD VIEW -->
    <div id="tableView" style="display:none">
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
          <div>
            <h2 id="tableTitle" style="margin:0">Arena</h2>
            <div style="margin-top:6px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--muted)">
              <span id="cardMetaBadges" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap">
                <span>Color:</span>
                <span id="colorVal" class="pill active-color-pill">RED</span>
                <span id="sideVal" class="pill">☀️ LIGHT</span>
                <span id="dirVal" class="pill">↻ CW</span>
                <span id="stackBadge" class="pill" style="display:none;color:#fecaca;border-color:#ef4444;background:rgba(239,68,68,0.2)"></span>
              </span>
              <strong id="turnStatus" style="margin-left:4px"></strong>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button id="flipHandBtn" type="button" class="secondary">↻ Flip Hand</button>
            <button id="qrBtn" type="button" class="secondary">🔗 Invite</button>
            <button id="botBtn" type="button" class="secondary">+ Bot</button>
            <button id="dealBtn" type="button" class="play-btn">▶ Restart</button>
            <button id="backHubBtn" type="button" class="secondary">← Games</button>
          </div>
        </div>

        <div id="ruleStrip" class="row" style="display:none;background:rgba(251,191,36,0.12);border-radius:10px;padding:8px 12px;margin-top:10px;border-bottom:none"></div>
        <div id="hintStrip" class="row" style="display:none;background:rgba(52,211,153,0.14);border-radius:10px;padding:8px 12px;margin-top:8px;border-bottom:none"></div>

        <div class="table-box">
          <div id="seatsRow" class="seats"></div>

          <!-- CARD ARENA -->
          <div id="cardArenaSection">
            <div class="center-row">
              <div class="pile-col">
                <span class="pile-label">Draw Deck</span>
                <button id="deckPileBtn" type="button" class="deck-pile">
                  <span style="font-size:20px">🃏</span>
                  <span>BM DECK</span>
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
          </div>

          <!-- LUDO & SNAKES SVG BOARD ARENA -->
          <div id="boardArenaSection" class="board-arena" style="display:none">
            <div id="boardSvgBox" class="board-svg-wrap"></div>
            <div class="dice-panel">
              <div id="diceDisplay" class="dice-readout">🎲 -</div>
              <button id="rollDiceBtn" type="button" class="play-btn" style="width:100%;padding:12px 16px;font-size:15px">🎲 Roll Dice!</button>
              <div id="tokenQuickBtns" style="display:flex;flex-direction:column;gap:6px;width:100%"></div>
            </div>
          </div>

          <div id="winBanner" style="display:none;margin-top:14px;padding:11px 15px;border-radius:14px;background:rgba(52,211,153,0.2);border:1px solid var(--mint);font-weight:900;justify-content:center"></div>
        </div>

        <div id="handSection">
          <h3 style="margin:6px 0 0 0">Your Hand <span style="font-size:12px;font-weight:500;color:var(--muted)">(green glow = playable • tap ↻ to flip 3D)</span></h3>
          <div id="handRow" class="hand-fan"></div>
        </div>
      </div>

      <div class="panel" style="margin-top:14px">
        <h3 style="margin:0 0 8px 0">Action Log</h3>
        <div id="logList"></div>
      </div>
    </div>
  </div>

  <footer>
    <span>Sedhai Games • BM 36-Game Suite <strong>${APP_VERSION}</strong></span>
    <span>12 Cards • 12 Ludo • 12 Snakes &amp; Ladders</span>
  </footer>

  <div class="pip-helper">
    <button id="pipBtn" type="button" class="pip-btn" title="Tap Pip for a game tip!">
      <img src="/assets/icon.svg" alt="Pip" />
    </button>
    <div id="pipText" class="pip-msg"><strong>Pip:</strong> Pick Cards, Ludo, or Snakes &amp; Ladders — 36 variants ready!</div>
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
      <p style="font-size:12px;color:var(--muted)">Sign in to record wins across all 36 Card, Ludo, and Snakes &amp; Ladders variants.</p>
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
 * 6. HTTP SERVER, LAN-SAFE HTTPS REDIRECT, SSE & ROUTES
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
      try { resolve(JSON.parse(raw || "{}")); } catch { resolve({}); }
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
        res.writeHead(200, { "Content-Type": type, "Cache-Control": "public, max-age=300" });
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
    return sendJson(res, 200, { ok: true, version: APP_VERSION, games: MODES.length });
  }

  if (!isHttpsRequest(req) && !isLocalOrLanHost(hostHeader)) {
    res.writeHead(301, {
      Location: `https://${hostHeader}${req.url || "/"}`,
      "Cache-Control": "no-store"
    });
    return res.end();
  }

  const url = new URL(req.url || "/", `http://${hostHeader}`);

  if (req.method === "GET" && url.pathname === "/assets/icon.svg") return serveAssetOrDefaultSvg(res, ["icon.svg"]);
  if (req.method === "GET" && url.pathname === "/assets/icon.png") return serveAssetOrDefaultSvg(res, ["icon.png", "logo.png", "icon.svg"]);
  if (req.method === "GET" && url.pathname === "/assets/logo.png") return serveAssetOrDefaultSvg(res, ["logo.png", "icon.png", "icon.svg"]);
  if (req.method === "GET" && url.pathname === "/favicon.ico") return serveAssetOrDefaultSvg(res, ["icon.png", "logo.png", "icon.svg"]);

  if (req.method === "GET" && url.pathname === "/api/bootstrap") {
    return sendJson(res, 200, {
      ok: true,
      appVersion: APP_VERSION,
      modes: MODES,
      facts: ARCADE_FACTS,
      leaderboard: getLeaderboard(),
      openRooms: getOpenRooms()
    });
  }

  if (req.method === "POST" && url.pathname === "/api/accounts") {
    let body;
    try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Request too large." }); }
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

    const a = stats.accounts[key];
    return sendJson(res, 200, {
      ok: true,
      account: { username: a.username, wins: a.wins, losses: a.losses, gamesPlayed: a.gamesPlayed, history: (a.history || []).slice(0, 15) }
    });
  }

  if (req.method === "POST" && url.pathname === "/api/rooms/create") {
    let body;
    try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Request too large." }); }
    const room = createRoom(body.name, body.modeId);
    const hostPlayer = room.players[0];
    return sendJson(res, 200, { ok: true, playerId: hostPlayer.id, room: sanitizeRoomForPlayer(room, hostPlayer.id) });
  }

  if (req.method === "POST" && url.pathname === "/api/rooms/join") {
    let body;
    try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Request too large." }); }
    const room = rooms.get(String(body.code || "").trim().toUpperCase());
    if (!room) return sendJson(res, 404, { ok: false, error: "Room not found." });
    const player = addPlayer(room, body.name, false);
    return sendJson(res, 200, { ok: true, playerId: player.id, room: sanitizeRoomForPlayer(room, player.id) });
  }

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
      try { res.write(": ping\n\n"); } catch { clearInterval(heartbeat); }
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

  const roomMatch = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]+)(?:\/(bot|start|play|draw|uno|liar|roll|move))?$/);
  if (roomMatch) {
    const code = roomMatch[1];
    const action = roomMatch[2];
    const room = rooms.get(code);
    if (!room) return sendJson(res, 404, { ok: false, error: "Room not found." });

    if (req.method === "GET" && !action) {
      return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, url.searchParams.get("playerId")) });
    }

    if (req.method === "POST") {
      let body;
      try { body = await parseBody(req); } catch { return sendJson(res, 413, { ok: false, error: "Request too large." }); }
      const playerId = body.playerId;
      const pIdx = room.players.findIndex((p) => p.id === playerId);

      if (action === "bot") {
        const cap = room.category === "ludo" ? 4 : 6;
        if (room.players.length >= cap) return sendJson(res, 400, { ok: false, error: `Table full (max ${cap} seats).` });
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
          pushEvent(room, `${room.players[pIdx].name} shouted UNO!`, "glow", "star", "Protected from 1-card penalty.");
        }
        return sendJson(res, 200, { ok: true, room: sanitizeRoomForPlayer(room, playerId) });
      }
      if (action === "liar") {
        const r = callLiar(room, pIdx);
        return sendJson(res, r.ok ? 200 : 400, r.ok ? { ok: true, room: sanitizeRoomForPlayer(room, playerId) } : r);
      }
      if (action === "roll") {
        const r = rollBoardDice(room, pIdx);
        return sendJson(res, r.ok ? 200 : 400, r.ok ? { ok: true, room: sanitizeRoomForPlayer(room, playerId) } : r);
      }
      if (action === "move") {
        const r = moveLudoToken(room, pIdx, body.tokenIdx);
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
  console.log(`Sedhai Games BM 36-Game Suite (${APP_VERSION}) listening on http://0.0.0.0:${PORT}`);
});
