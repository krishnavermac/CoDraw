const express = require("express");
const path = require("node:path");
const { createServer } = require("node:http");
const { Server } = require("socket.io");
const { openStore } = require("./store");
const { configureAccess } = require("./access");
const valid = require("./validate");

async function useRedis(io, url) {
  const { createClient } = require("redis");
  const { createAdapter } = require("@socket.io/redis-adapter");
  const pub = createClient({ url });
  const sub = pub.duplicate();
  for (const client of [pub, sub]) {
    client.on("error", err => console.error("Redis connection:", err.code || err.name));
  }
  await Promise.all([pub.connect(), sub.connect()]);
  io.adapter(createAdapter(pub, sub));
  return () => Promise.all([pub.quit(), sub.quit()]);
}

async function createApp(env = process.env) {
  if (env.REDIS_URL && !env.MONGODB_URI) {
    throw new Error("REDIS_URL requires a shared MONGODB_URI.");
  }
  const app = express();
  const http = createServer(app);
  const io = new Server(http, { maxHttpBufferSize: 750000 });
  configureAccess(app, io, env);
  app.use(express.static(path.join(__dirname, "../public")));
  const db = await openStore(env);
  const closeRedis = env.REDIS_URL && await useRedis(io, env.REDIS_URL);
  const queues = new Map();

  // Serialize local edits per board. No board state stays cached on the server.
  function queue(id, task) {
    const prev = queues.get(id) || Promise.resolve();
    const next = prev.then(task).catch(err => console.error("Board operation:", err.name));
    queues.set(id, next);
    next.then(() => {
      if (queues.get(id) === next) queues.delete(id);
    });
  }

  io.on("connection", socket => {
    let id, channel, ready = false, pending = 0, syncing = false;
    let lastCursor = 0;
    const fail = message => socket.emit("problem", message);
    const expiry = socket.data.expires && setTimeout(() => {
      socket.emit("expired");
      socket.disconnect(true);
    }, socket.data.expires - Date.now());

    async function sync(rev) {
      if (!channel || syncing) return;
      syncing = true;
      try {
        if (ready && Number.isSafeInteger(rev) && rev === await db.version(id)) return;
        const state = await db.read(id);
        if (!socket.connected) return;
        socket.emit("init", {
          rev: state.rev, actions: state.actions, canRedo: !!state.redo.length
        });
        ready = true;
      } catch {
        fail("Could not load board. Reconnecting…");
        socket.conn.close();
      } finally {
        syncing = false;
      }
    }

    socket.on("join", async room => {
      if (id) return;
      if (!valid.room(room)) return fail("Invalid room ID. Open / to create a room.");
      id = room;
      channel = "board:" + room;
      await socket.join(channel);
      await sync();
    });
    socket.on("sync", rev => { if (ready) sync(rev); });

    socket.on("edit", (op, action) => {
      if (!ready) return fail("Wait for the board to load.");
      if (!["add", "undo", "redo", "clear"].includes(op) ||
          (op === "add" && !valid.validAction(action))) return fail("Invalid edit.");
      if (pending >= 30) return fail("Too many edits. Please slow down.");
      pending++;
      const owner = socket.id;
      queue(id, async () => {
        try {
          const change = await db.edit(id, op, op === "add" ? action : undefined);
          if (change?.error) return fail(change.error);
          if (change) io.to(channel).emit("change", { ...change, owner });
        } catch {
          fail("Edit could not be confirmed. Check your board.");
        } finally {
          pending--;
        }
      });
    });

    socket.on("cursor", p => {
      const now = Date.now();
      if (!ready || !valid.point(p) || now - lastCursor < 25) return;
      lastCursor = now;
      socket.to(channel).volatile.emit("cursor", { id: socket.id, x: p.x, y: p.y });
    });
    socket.on("draw", seg => {
      if (ready && valid.segment(seg)) {
        const { x1, y1, x2, y2, color, size, tool } = seg;
        socket.to(channel).volatile.emit("draw", {
          id: socket.id, x1, y1, x2, y2, color, size, tool
        });
      }
    });
    socket.on("cancel", () => {
      if (ready) socket.to(channel).emit("cancel", socket.id);
    });
    socket.on("disconnect", () => {
      clearTimeout(expiry);
      if (channel) socket.to(channel).emit("cursor-left", socket.id);
    });
  });

  async function close() {
    await io.close();
    await Promise.all(queues.values());
    if (closeRedis) await closeRedis();
    await db.close();
  }
  return { http, io, close };
}

if (require.main === module) {
  createApp().then(({ http, close }) => {
    const host = process.env.HOST || "127.0.0.1";
    const port = Number(process.env.PORT || 3000);
    http.listen(port, host, () => console.log(`CoDraw http://${host}:${port}`));
    process.once("SIGTERM", close);
    process.once("SIGINT", close);
  }).catch(err => {
    console.error("Startup failed:", err.name, err.message);
    process.exit(1);
  });
}
module.exports = { createApp };
