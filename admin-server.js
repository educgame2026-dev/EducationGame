require("dotenv").config();

const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { MongoClient } = require("mongodb");

const app = express();

const mongoURI = process.env.MONGO_URI;

// Mongo is optional for this lightweight admin server.
// Connect only when a URI is present so we don't crash on missing envs.
if (mongoURI) {
  const client = new MongoClient(mongoURI);
  client
    .connect()
    .then(() => console.log("MongoDB connected"))
    .catch((err) => console.error("MongoDB connection error:", err));
} else {
  console.warn("MONGO_URI not set; MongoDB connection skipped.");
}

const DATA_PATH = path.join(__dirname, "admin-store.json");

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const defaultStore = {
  admin: {
    username: process.env.ADMIN_EMAIL || "eduAdmin",
    password: process.env.ADMIN_PASSWORD || "admin123"
  },
  currentUser: null,
  settings: { sound: true, notifications: true },
  profile: { name: "Player", streak: 0, lastPlayed: null, coins: 10, level: 1, xp: 0 },
  users: [],
  bestScores: { math: 0, science: 0, english: 0 },
  accuracy: {
    totals: { correct: 0, total: 0 },
    subjects: {
      math: { correct: 0, total: 0 },
      science: { correct: 0, total: 0 },
      english: { correct: 0, total: 0 }
    }
  },
  leaderboard: []
};

function ensureStoreShape(store) {
  const merged = {
    ...defaultStore,
    ...store,
    settings: { ...defaultStore.settings, ...(store?.settings || {}) },
    profile: { ...defaultStore.profile, ...(store?.profile || {}) },
    bestScores: { ...defaultStore.bestScores, ...(store?.bestScores || {}) },
    accuracy: {
      totals: {
        ...defaultStore.accuracy.totals,
        ...(store?.accuracy?.totals || {})
      },
      subjects: {
        ...defaultStore.accuracy.subjects,
        ...(store?.accuracy?.subjects || {})
      }
    },
    leaderboard: Array.isArray(store?.leaderboard) ? store.leaderboard : []
  };
  merged.users = Array.isArray(store?.users) ? store.users : [];
  return merged;
}

function readStore() {
  try {
    if (!fs.existsSync(DATA_PATH)) {
      writeStore(defaultStore);
      return { ...defaultStore };
    }
    const raw = JSON.parse(fs.readFileSync(DATA_PATH, "utf-8"));
    return ensureStoreShape(raw);
  } catch (err) {
    console.error("Unable to read store:", err);
    return { ...defaultStore };
  }
}

function writeStore(data) {
  try {
    fs.writeFileSync(DATA_PATH, JSON.stringify(ensureStoreShape(data), null, 2));
  } catch (err) {
    console.error("Unable to write store:", err);
  }
}

function ensureCurrentUser(store) {
  if (!store.currentUser && store.users && store.users.length > 0) {
    store.currentUser = store.users[0].email || store.users[0].username;
  }
  return store.currentUser;
}

function getUser(store, identifier) {
  return store.users?.find(
    (user) => user.email === identifier || user.username === identifier
  );
}

function getCurrentUser(store) {
  const current = ensureCurrentUser(store);
  return getUser(store, current) || store.users?.[0];
}

function upsertUser(store, updatedUser) {
  const idx = store.users.findIndex(
    (u) => u.email === updatedUser.email || u.username === updatedUser.username
  );
  if (idx >= 0) {
    store.users[idx] = { ...store.users[idx], ...updatedUser };
  } else {
    store.users.push(updatedUser);
  }
  return store.users[idx >= 0 ? idx : store.users.length - 1];
}

function respondSession(res, store) {
  const profileUser = getCurrentUser(store) || {
    email: "",
    username: "",
    coins: 0,
    streak: 0,
    lastPlayed: null,
    bestScores: { math: 0, science: 0, english: 0 }
  };
  return res.json({
    settings: store.settings || { sound: true, notifications: true },
    profile: profileUser,
    bestScores: store.bestScores || { math: 0, science: 0, english: 0 },
    leaderboard: store.leaderboard || [],
    accuracy: store.accuracy || {
      totals: { correct: 0, total: 0 },
      subjects: { math: { correct: 0, total: 0 }, science: { correct: 0, total: 0 }, english: { correct: 0, total: 0 } }
    }
  });
}

app.get("/api/session", (req, res) => {
  const store = readStore();
  respondSession(res, store);
});

app.post("/api/admin-login", (req, res) => {
  const { username, password } = req.body;
  const store = readStore();
  if (!store || !store.admin) {
    return res.status(500).json({ error: "Store not configured" });
  }
  if (username === store.admin.username && password === store.admin.password) {
    return res.json({ success: true });
  }
  res.status(401).json({ error: "Invalid admin credentials" });
});

app.post("/api/user-login", (req, res) => {
  const { email, password } = req.body;
  const store = readStore();
  const matching = getUser(store, email);
  if (!matching || matching.password !== password) {
    return res.status(401).json({ error: "Invalid user credentials" });
  }
  store.currentUser = matching.email;
  store.profile = { ...store.profile, ...matching };
  upsertUser(store, store.profile);
  writeStore(store);
  return respondSession(res, store);
});

app.post("/api/user-register", (req, res) => {
  const { email, password } = req.body;
  const store = readStore();
  if (!email || !password || password.length < 6) {
    return res.status(400).json({ error: "Email and strong password required" });
  }
  if (getUser(store, email)) {
    return res.status(409).json({ error: "Account already exists" });
  }
  const username = (email.split("@")[0] || "Player").replace(/[^a-z0-9]/gi, "");
  const newUser = {
    email,
    username,
    password,
    coins: 10,
    streak: 0,
    lastPlayed: null,
    bestScores: { math: 0, science: 0, english: 0 }
  };
  upsertUser(store, newUser);
  store.currentUser = email;
  store.profile = { ...store.profile, ...newUser };
  writeStore(store);
  return respondSession(res, store);
});

app.post("/api/user-coins", (req, res) => {
  const { coins } = req.body;
  const store = readStore();
  const player = getCurrentUser(store);
  if (!player) {
    return res.status(404).json({ error: "Player not found" });
  }
  player.coins = coins;
  store.profile = { ...store.profile, ...player };
  upsertUser(store, player);
  writeStore(store);
  respondSession(res, store);
});

app.post("/api/settings", (req, res) => {
  const store = readStore();
  store.settings = { ...store.settings, ...req.body };
  writeStore(store);
  res.json(store.settings);
});

app.post("/api/best-score", (req, res) => {
  const { subject, score } = req.body;
  const store = readStore();
  if (!subject || typeof score !== "number") {
    return res.status(400).json({ error: "Invalid payload" });
  }
  store.bestScores[subject] = Math.max(store.bestScores[subject] || 0, score);
  const player = getCurrentUser(store);
  if (player) {
    player.bestScores = player.bestScores || {};
    player.bestScores[subject] = Math.max(player.bestScores[subject] || 0, score);
    player.lastPlayed = new Date().toISOString();
    if (typeof req.body.streak === "number") {
      player.streak = req.body.streak;
    }
    store.profile = { ...store.profile, ...player };
    upsertUser(store, player);
  }
  writeStore(store);
  res.json(store.bestScores);
});

app.post("/api/leaderboard", (req, res) => {
  const { name, score, subject } = req.body;
  if (!name || typeof score !== "number") {
    return res.status(400).json({ error: "Name and numeric score required" });
  }
  const store = readStore();
  store.leaderboard.unshift({ name, score, subject: subject || "General" });
  store.leaderboard = store.leaderboard.slice(0, 10);
  writeStore(store);
  res.json(store.leaderboard);
});

app.get("/api/leaderboard", (req, res) => {
  const store = readStore();
  res.json({ leaderboard: store.leaderboard, accuracy: store.accuracy });
});

app.post("/api/quiz-run", (req, res) => {
  const { name, subject, correct, total } = req.body;
  if (!name || !subject || typeof correct !== "number" || typeof total !== "number") {
    return res.status(400).json({ error: "Invalid run payload" });
  }

  const store = readStore();

  const subj = subject.toLowerCase();
  store.accuracy = store.accuracy || {
    totals: { correct: 0, total: 0 },
    subjects: { math: { correct: 0, total: 0 }, science: { correct: 0, total: 0 }, english: { correct: 0, total: 0 } }
  };

  if (!store.accuracy.subjects[subj]) {
    store.accuracy.subjects[subj] = { correct: 0, total: 0 };
  }

  store.accuracy.totals.correct += correct;
  store.accuracy.totals.total += total;
  store.accuracy.subjects[subj].correct += correct;
  store.accuracy.subjects[subj].total += total;

  // leaderboard write-through
  store.leaderboard.unshift({ name, score: correct, subject: subject || "General" });
  store.leaderboard = store.leaderboard.slice(0, 10);

  writeStore(store);
  res.json({ leaderboard: store.leaderboard, accuracy: store.accuracy });
});

app.post("/api/profile", (req, res) => {
  const store = readStore();
  store.profile = { ...store.profile, ...req.body };
  const player = getUser(store, store.currentUser);
  if (player) {
    upsertUser(store, { ...player, ...store.profile });
  }
  writeStore(store);
  res.json(store.profile);
});

function startServer(port, attempt = 0) {
  const server = app.listen(port, "0.0.0.0", () => {
    console.log(`EduGame admin server listening on http://0.0.0.0:${port}`);
  });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE" && attempt < 5) {
      const nextPort = Number(port) + 1;
      console.warn(`Port ${port} in use, retrying on ${nextPort}...`);
      startServer(nextPort, attempt + 1);
    } else {
      console.error("Failed to start server:", err);
      process.exit(1);
    }
  });
}

startServer(process.env.PORT || 3001);

// Serve SPA fallback so Render root works
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});
