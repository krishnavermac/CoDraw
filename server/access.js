const jwt = require("jsonwebtoken");
const { rateLimit } = require("express-rate-limit");
const { timingSafeEqual, createHash } = require("node:crypto");
const express = require("express");

function configureAccess(app, io, env) {
  const { BOARD_PASSWORD: password, JWT_SECRET: key } = env;
  if (!password && !key) return;
  if (!password || !key || key.length < 32) {
    throw new Error("Set BOARD_PASSWORD and a JWT_SECRET of at least 32 characters together.");
  }
  const digest = value => createHash("sha256").update(value).digest();
  const limit = rateLimit({ windowMs: 60000, limit: 10, skipSuccessfulRequests: true });
  app.post("/login", limit, express.json({ limit: "2kb" }), (req, res) => {
    const input = req.body?.password;
    if (typeof input !== "string" || !timingSafeEqual(digest(input), digest(password))) {
      return res.sendStatus(401);
    }
    const token = jwt.sign({ sub: "editor" }, key, { expiresIn: "8h", audience: "codraw" });
    res.set("Cache-Control", "no-store").json({ token });
  });
  io.use((socket, next) => {
    try {
      const data = jwt.verify(socket.handshake.auth.token, key,
        { algorithms: ["HS256"], audience: "codraw", subject: "editor" });
      socket.data.expires = data.exp * 1000;
    } catch {
      return next(new Error("Sign in required"));
    }
    next();
  });
}

module.exports = { configureAccess };
