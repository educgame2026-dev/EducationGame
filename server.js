require("dotenv").config();

const express = require("express");
const cors = require("cors");
const { MongoClient } = require("mongodb");

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static("public")); // serve website assets

const uri = process.env.MONGO_URI;
const client = uri ? new MongoClient(uri) : null;

let db;

async function connectDB() {
  if (!client) {
    console.warn("MONGO_URI not set; running without database. API will return 503 for data routes.");
    return;
  }

  try {
    await client.connect();
    db = client.db("edugame");
    console.log("MongoDB connected");
  } catch (err) {
    console.error("MongoDB error:", err);
  }
}

function ensureDb(res) {
  if (!db) {
    res.status(503).json({ error: "Database not connected" });
    return false;
  }
  return true;
}

function users() {
  return db.collection("users");
}

function stats() {
  return db.collection("stats");
}

let currentUser = null;

function buildDefaultStats() {
  return {
    name: "global",
    leaderboard: [],
    accuracy: {
      totals: { correct: 0, total: 0 },
      subjects: {}
    }
  };
}

////////////////////////
// REGISTER
////////////////////////

app.post("/api/user-register", async (req, res) => {
  if (!ensureDb(res)) return;
  const { email, password } = req.body;

  if (!email || !password || password.length < 6) {
    return res
      .status(400)
      .json({ error: "Email and password (min 6 chars) are required" });
  }

  const exists = await users().findOne({ email });

  if (exists) {
    return res.status(409).json({ error: "User exists" });
  }

  const name = email.split("@")[0];

  const newUser = {
    email,
    password,
    name,
    coins: 10,
    streak: 0,
    bestScores: { math: 0, science: 0, english: 0 }
  };

  await users().insertOne(newUser);

  currentUser = email;

  res.json({ success: true });
});

////////////////////////
// LOGIN
////////////////////////

app.post("/api/user-login", async (req, res) => {
  if (!ensureDb(res)) return;
  const { email, password } = req.body;

  const user = await users().findOne({ email, password });

  if (!user) {
    return res.status(401).json({ error: "Invalid login" });
  }

  currentUser = email;

  const stat = await stats().findOne({ name: "global" });

  res.json({
    profile: user,
    leaderboard: stat?.leaderboard || [],
    accuracy: stat?.accuracy || buildDefaultStats().accuracy
  });
});

////////////////////////
// QUIZ RUN
////////////////////////

app.post("/api/quiz-run", async (req, res) => {
  if (!ensureDb(res)) return;
  const { name, subject, correct, total } = req.body;

  if (!name || !subject || typeof correct !== "number" || typeof total !== "number") {
    return res.status(400).json({ error: "Invalid run payload" });
  }

  let stat = await stats().findOne({ name: "global" });

  if (!stat) {
    stat = buildDefaultStats();
  }

  if (!stat.accuracy) stat.accuracy = buildDefaultStats().accuracy;
  if (!stat.accuracy.totals) stat.accuracy.totals = { correct: 0, total: 0 };
  if (!stat.accuracy.subjects) stat.accuracy.subjects = {};

  // accuracy
  stat.accuracy.totals.correct += correct;
  stat.accuracy.totals.total += total;

  if (!stat.accuracy.subjects[subject]) {
    stat.accuracy.subjects[subject] = { correct: 0, total: 0 };
  }

  stat.accuracy.subjects[subject].correct += correct;
  stat.accuracy.subjects[subject].total += total;

  // leaderboard
  stat.leaderboard.unshift({
    name,
    score: correct,
    subject
  });

  stat.leaderboard = stat.leaderboard.slice(0, 10);

  await stats().updateOne({ name: "global" }, { $set: stat }, { upsert: true });

  res.json(stat);
});

////////////////////////
// GET LEADERBOARD
////////////////////////

app.get("/api/leaderboard", async (req, res) => {
  if (!ensureDb(res)) return;
  const stat = await stats().findOne({ name: "global" });

  res.json({
    leaderboard: stat?.leaderboard || [],
    accuracy: stat?.accuracy || buildDefaultStats().accuracy
  });
});

// SPA fallback to support direct navigation on Render
app.get("*", (req, res) => {
  res.sendFile(require("path").join(__dirname, "public", "index.html"));
});

////////////////////////
// START SERVER
////////////////////////

function startServer(port, attempt = 0) {
  const server = app.listen(port, "0.0.0.0", () => {
    console.log("Server running on", port);
  });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE" && attempt < 5) {
      const next = Number(port) + 1;
      console.warn(`Port ${port} in use, retrying on ${next}...`);
      startServer(next, attempt + 1);
    } else {
      console.error("Failed to start server:", err);
      process.exit(1);
    }
  });
}

connectDB().finally(() => {
  startServer(process.env.PORT || 3001);
});
