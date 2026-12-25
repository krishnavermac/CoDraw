const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { io } = require("socket.io-client");
const { createApp } = require("../server");

const text = value => ({
  type: "text", payload: { x: 4, y: 9, size: 4, color: "#ff00ff", text: value }
});

async function start(t, env = { SQLITE_FILE: ":memory:" }) {
  const app = await createApp(env);
  await new Promise(resolve => app.http.listen(0, "127.0.0.1", resolve));
  app.url = "http://127.0.0.1:" + app.http.address().port;
  const close = app.close;
  let closed = false;
  app.close = async () => {
    if (closed) return;
    closed = true;
    await close();
  };
  t.after(app.close);
  return app;
}

function event(socket, name, matches = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Missing " + name)), 5000);
    socket.on(name, function receive(data) {
      if (!matches(data)) return;
      socket.off(name, receive);
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function client(t, app, auth = {}) {
  const s = io(app.url, { forceNew: true, transports: ["websocket"], auth, reconnection: false });
  t.after(() => { s.close(); });
  return s;
}

async function join(t, app, room, auth) {
  const s = client(t, app, auth);
  s.on("connect", () => s.emit("join", room));
  s.initial = await event(s, "init");
  return s;
}

function edit(s, op, action) {
  const result = event(s, "change", e => e.owner === s.id && e.op === op);
  s.emit("edit", op, action);
  return result;
}

test("new users see history, edits are isolated, and undo/redo are incremental", async t => {
  const app = await start(t);
  const a = await join(t, app, "a");
  const b = await join(t, app, "a");
  const c = await join(t, app, "b");
  let leaked = false;
  c.on("change", () => { leaked = true; });
  const update = event(b, "change");
  assert.deepEqual(await edit(a, "add", text("hello")), await update);
  const late = await join(t, app, "a");
  assert.deepEqual(late.initial.actions, [text("hello")]);
  const u = await edit(b, "undo");
  assert.equal(u.op, "undo");
  assert.equal(u.canRedo, true);
  assert.equal("actions" in u, false);
  assert.deepEqual((await edit(a, "redo")).action, text("hello"));
  await edit(b, "undo");
  assert.equal((await edit(a, "add", text("new"))).canRedo, false);
  await edit(a, "clear");
  const check = await join(t, app, "a");
  assert.deepEqual(check.initial, { rev: 6, actions: [], canRedo: false });
  assert.equal(leaked, false);
});

test("missed edits can be recovered on sync and reconnect", async t => {
  const app = await start(t);
  const a = await join(t, app, "board");
  const b = await join(t, app, "board");
  await edit(a, "add", text("one"));
  const refresh = event(b, "init");
  b.emit("sync", 0);
  assert.equal((await refresh).rev, 1);
  b.disconnect();
  await edit(a, "add", text("two"));
  const rejoin = event(b, "init");
  b.connect();
  assert.deepEqual((await rejoin).actions, [text("one"), text("two")]);
});

test("an empty live room is removed and SQLite survives server restart with redo", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codraw-"));
  const env = { SQLITE_FILE: path.join(dir, "test.sqlite") };
  const first = await start(t, env);
  const a = await join(t, first, "board");
  await edit(a, "add", text("saved"));
  await edit(a, "undo");
  const gone = event(first.io.sockets.sockets.get(a.id), "disconnect");
  a.disconnect();
  await gone;
  assert.equal(first.io.sockets.adapter.rooms.has("board:board"), false);
  await first.close();
  const second = await start(t, env);
  const b = await join(t, second, "board");
  assert.equal(b.initial.canRedo, true);
  assert.deepEqual((await edit(b, "redo")).action, text("saved"));
  await second.close();
  fs.rmSync(dir, { recursive: true });
});

test("malformed rooms and edits are rejected", async t => {
  const app = await start(t);
  const s = client(t, app);
  const no = event(s, "problem");
  s.emit("join", "../bad");
  assert.match(await no, /Invalid room/);
  const a = await join(t, app, "board");
  const error = event(a, "problem");
  a.emit("edit", "add", text("x".repeat(501)));
  assert.equal(await error, "Invalid edit.");
  assert.equal((await edit(a, "add", text("ok"))).rev, 1);
});

test("optional password gate checks the password and socket token", async t => {
  const app = await start(t, {
    SQLITE_FILE: ":memory:", BOARD_PASSWORD: "test-pass", JWT_SECRET: randomUUID()
  });
  const s = client(t, app);
  assert.equal((await event(s, "connect_error")).message, "Sign in required");
  const login = password => fetch(app.url + "/login", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password })
  });
  assert.equal((await login("bad")).status, 401);
  const auth = await (await login("test-pass")).json();
  assert.equal((await join(t, app, "protected", auth)).initial.rev, 0);
});

const { TEST_MONGODB_URI: MONGODB_URI, TEST_REDIS_URL: REDIS_URL } = process.env;
test("two servers share events via Redis and concurrent edits survive in MongoDB",
  { skip: !(MONGODB_URI && REDIS_URL) }, async t => {
    const env = { MONGODB_URI, REDIS_URL };
    const one = await start(t, env);
    const two = await start(t, env);
    const id = randomUUID();
    const a = await join(t, one, id);
    const b = await join(t, two, id);
    const remote = event(b, "change");
    await edit(a, "add", text("first"));
    assert.equal((await remote).rev, 1);
    const done = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Missing shared edits")), 5000);
      const seen = new Set();
      a.on("change", e => {
        seen.add(e.rev);
        if (seen.size === 2) { clearTimeout(timer); resolve(); }
      });
    });
    a.emit("edit", "add", text("a"));
    b.emit("edit", "add", text("b"));
    await done;
    const c = await join(t, two, id);
    assert.deepEqual(c.initial.actions.map(x => x.payload.text).sort(), ["a", "b", "first"]);
    await edit(c, "clear");
  });
