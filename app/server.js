const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3840;
const DATA_DIR = process.env.DATA_DIR || "/app/data";
const STATE_FILE = path.join(DATA_DIR, "state.json");

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(STATE_FILE)) {
  fs.writeFileSync(STATE_FILE, JSON.stringify({ rooms: [] }, null, 2));
}

const MODES = [
  "Original UNO", "UNO Flip!", "Liar's UNO", "Super Mario UNO", "UNO No Mercy",
  "UNO Attack", "7-0 Swap & Rotate", "Draw Stacking", "Jump-In", "UNO All Wild!",
  "UNO Teams (2v2)", "UNO Speed / Blitz", "Progressive Draw", "Swap Hands Wild",
  "UNO Roulette", "Mystery Hand", "Reverse Chaos", "First-Out Elimination",
  "Custom House Rules", "UNO Junior"
];

http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html>