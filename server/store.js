const path = require("node:path");
const fs = require("node:fs");

function localStore(file) {
  const { DatabaseSync } = require("node:sqlite");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS boards (
    id TEXT PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL
  )`);
  const get = db.prepare("SELECT body FROM boards WHERE id = ?");
  const version = db.prepare("SELECT rev FROM boards WHERE id = ?");
  const put = db.prepare(`INSERT INTO boards VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET rev = excluded.rev, body = excluded.body
    WHERE boards.rev = excluded.rev - 1`);
  return {
    read: id => get.get(id)?.body,
    version: id => version.get(id)?.rev || 0,
    save: (id, rev, body) => put.run(id, rev, body).changes === 1,
    close: () => db.close()
  };
}

async function mongoStore(uri) {
  const { MongoClient } = require("mongodb");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  const boards = client.db().collection("boards");
  return {
    async read(id) {
      return (await boards.findOne({ _id: id }))?.body;
    },
    async version(id) {
      const row = await boards.findOne({ _id: id }, { projection: { rev: 1 } });
      return row?.rev || 0;
    },
    async save(id, rev, body) {
      try {
        const res = await boards.updateOne(
          { _id: id, rev: rev - 1 },
          { $set: { rev, body, updatedAt: new Date() } },
          { upsert: rev === 1 }
        );
        return res.modifiedCount + res.upsertedCount === 1;
      } catch (err) {
        if (err.code === 11000) return false;
        throw err;
      }
    },
    close: () => client.close()
  };
}

async function openStore(env) {
  const db = env.MONGODB_URI
    ? await mongoStore(env.MONGODB_URI)
    : localStore(env.SQLITE_FILE || path.join(__dirname, "../data/codraw.sqlite"));

  async function read(id) {
    const body = await db.read(id);
    return body ? JSON.parse(body) : { rev: 0, actions: [], redo: [] };
  }

  async function edit(id, op, action) {
    // A concurrent writer can win on another server. Retry against its new revision.
    for (let i = 0; i < 12; i++) {
      const state = await read(id);
      const { actions, redo } = state;
      if (op === "add") {
        actions.push(action);
        redo.length = 0;
      } else if (op === "undo" && actions.length) {
        redo.push(actions.pop());
      } else if (op === "redo" && redo.length) {
        action = redo.pop();
        actions.push(action);
      } else if (op === "clear" && (actions.length || redo.length)) {
        actions.length = redo.length = 0;
      } else return null;

      const rev = ++state.rev;
      const body = JSON.stringify(state);
      if (actions.length + redo.length > 10000 || Buffer.byteLength(body) > 4 * 1024 * 1024) {
        return { error: "Board full. Export it or open a new room." };
      }
      if (await db.save(id, rev, body)) {
        return { rev, op, action, canRedo: !!redo.length };
      }
    }
    return { error: "Board busy. Try your edit again." };
  }
  return { read, edit, version: db.version, close: db.close };
}

module.exports = { openStore };
