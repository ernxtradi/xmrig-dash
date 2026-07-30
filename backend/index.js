const fs = require("fs");
const path = require("path");
const express = require("express");
const cors = require("cors");
const axios = require("axios");

const PORT = process.env.PORT || 5001;
const MINER_TIMEOUT_MS = Number(process.env.MINER_TIMEOUT_MS) || 4000;
const MINERS_FILE = process.env.MINERS_FILE || path.join(__dirname, "miners.json");
const LIVE_REFRESH_INTERVAL_MS = Number(process.env.LIVE_REFRESH_INTERVAL_MS) || 30000;
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN; // unset = allow any origin (dev default)

const app = express();
app.use(cors(ALLOWED_ORIGIN ? { origin: ALLOWED_ORIGIN } : {}));
app.use(express.json());

function loadMiners() {
  const raw = fs.readFileSync(MINERS_FILE, "utf8");
  return JSON.parse(raw);
}

const miners = loadMiners();

console.log("Loaded miners:", miners.map(m => `${m.id} (${m.host}:${m.port})`).join(", "));

// Fetch and normalize stats for a single miner; used by every endpoint below.
async function fetchMinerStats(miner) {
  const url = `http://${miner.host}:${miner.port}/api.json`;
  try {
    const { data } = await axios.get(url, { timeout: MINER_TIMEOUT_MS });
    return {
      id: miner.id,
      host: miner.host,
      status: "online",
      algo: data.algo || "unknown",
      hashrate: data.hashrate?.total?.[0] || 0,
      threads: data.threads?.length || 0,
      uptime: data.connection?.uptime || 0,
      version: data.version || "unknown"
    };
  } catch (err) {
    console.error(`Miner ${miner.id} (${miner.host}:${miner.port}) unreachable: ${err.message}`);
    return {
      id: miner.id,
      host: miner.host,
      status: "offline",
      hashrate: 0,
      threads: 0,
      uptime: 0,
      version: null
    };
  }
}

// Get live stats for all miners
app.get("/miners", async (req, res) => {
  try {
    const results = await Promise.all(miners.map(fetchMinerStats));
    res.json({ miners: results });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch miner stats", details: err.message });
  }
});

// Get summarized network performance
app.get("/summary", async (req, res) => {
  try {
    const results = await Promise.all(miners.map(fetchMinerStats));
    const activeMiners = results.filter((m) => m.status === "online").length;
    const totalHashrate = results.reduce((sum, m) => sum + m.hashrate, 0);
    const totalMinersCount = miners.length;
    const offlineMiners = totalMinersCount - activeMiners;

    res.json({
      totalHashrate: totalHashrate.toFixed(2),
      activeMiners,
      totalMiners: totalMinersCount,
      offlineMiners,
      lastUpdated: new Date().toISOString()
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to generate summary", details: err.message });
  }
});

// Snapshot refreshed on a timer so /miners/live can respond instantly
// instead of re-polling every miner on every dashboard tick.
let liveCache = { miners: [], lastUpdated: null };

async function refreshLiveCache() {
  try {
    const results = await Promise.all(miners.map(fetchMinerStats));
    liveCache = { miners: results, lastUpdated: new Date().toISOString() };
  } catch (err) {
    console.error("Failed to refresh live cache:", err.message);
  }
}

refreshLiveCache();
setInterval(refreshLiveCache, LIVE_REFRESH_INTERVAL_MS);

app.get("/miners/live", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(liveCache);
});

app.listen(PORT, () => console.log(`Miner API running on port ${PORT}`));
