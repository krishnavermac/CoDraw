const $ = id => document.getElementById(id);
const socket = io({ autoConnect: false });
const board = $("board");
const wrap = $("canvasWrap");
const ctx = board.getContext("2d");
const saved = document.createElement("canvas");
const ink = saved.getContext("2d");
const cursors = new Map();
const previews = new Map();
let room = new URLSearchParams(location.search).get("room");
if (!room) {
  room = Array.from(crypto.getRandomValues(new Uint8Array(12)),
    n => n.toString(16).padStart(2, "0")).join("");
  history.replaceState({}, "", "?room=" + room);
}
$("roomIdLabel").textContent = room;
$("roomIdLabel").title = room;

let actions = [], rev = 0, canRedo = false, ready = false;
let scale = 1, tx = 0, ty = 0, tool = "pen";
let drag = null, editor = null, lastCursor = -Infinity, frame = 0;
let highest = 0, messageTimer;
const style = () => ({ color: $("colorPicker").value, size: +$("brushSize").value });
const screen = p => ({ x: p.x * scale + tx, y: p.y * scale + ty });

function world(x, y) {
  const r = wrap.getBoundingClientRect();
  return { x: (x - r.left - tx) / scale, y: (y - r.top - ty) / scale };
}

function status(text, warn = false) {
  clearTimeout(messageTimer);
  $("status").textContent = text;
  $("status").classList.toggle("warn", warn);
}

function controls() {
  $("undoBtn").disabled = !ready || !actions.length;
  $("redoBtn").disabled = !ready || !canRedo;
  $("clearBtnTop").disabled = !ready || !(actions.length || canRedo);
}

function paint(c, { type, payload: p }) {
  c.save();
  c.setTransform(scale, 0, 0, scale, tx, ty);
  c.globalCompositeOperation = p.tool === "eraser" ? "destination-out" : "source-over";
  c.fillStyle = c.strokeStyle = p.color;
  c.lineWidth = p.size;
  c.lineCap = c.lineJoin = "round";
  c.beginPath();
  if (type === "text") {
    c.font = Math.max(12, p.size * 6) + "px sans-serif";
    c.textBaseline = "top";
    c.fillText(p.text, p.x, p.y);
  } else if (type === "stroke") {
    const [a] = p.points;
    if (p.points.length === 1) {
      c.arc(a.x, a.y, p.size / 2, 0, Math.PI * 2);
      c.fill();
    } else {
      c.moveTo(a.x, a.y);
      for (const q of p.points) c.lineTo(q.x, q.y);
      c.stroke();
    }
  } else if (p.tool === "rect") {
    c.strokeRect(p.x, p.y, p.w, p.h);
  } else if (p.tool === "circle") {
    c.arc(p.cx, p.cy, p.r, 0, Math.PI * 2);
    c.stroke();
  } else {
    c.moveTo(p.x1, p.y1);
    c.lineTo(p.x2, p.y2);
    c.stroke();
  }
  c.restore();
}

function shape(a, b, brush) {
  const w = Math.abs(a.x - b.x), h = Math.abs(a.y - b.y);
  const p = { ...brush };
  if (p.tool === "rect") Object.assign(p, { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w, h });
  if (p.tool === "circle") Object.assign(p, { cx: (a.x+b.x)/2, cy: (a.y+b.y)/2, r: Math.max(w,h)/2 });
  if (p.tool === "line") Object.assign(p, { x1: a.x, y1: a.y, x2: b.x, y2: b.y });
  return { type: "shape", payload: p };
}

// Keep transient strokes separate from the image confirmed by the server.
function render() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    ctx.clearRect(0, 0, board.width, board.height);
    ctx.drawImage(saved, 0, 0);
    for (const item of previews.values()) paint(ctx, item.action);
    if (drag?.action) paint(ctx, drag.action);
  });
}

function positionCursor(item) {
  const p = screen(item);
  item.el.style.left = p.x + "px";
  item.el.style.top = p.y + "px";
}

function rebuild() {
  ink.clearRect(0, 0, saved.width, saved.height);
  for (const a of actions) paint(ink, a);
  cursors.forEach(positionCursor);
  render();
}

function resize() {
  board.width = saved.width = wrap.clientWidth;
  board.height = saved.height = wrap.clientHeight;
  rebuild();
}

function zoom(factor, x, y) {
  const r = wrap.getBoundingClientRect();
  x ??= r.left + r.width / 2;
  y ??= r.top + r.height / 2;
  const anchor = world(x, y);
  scale = Math.max(0.25, Math.min(4, scale * factor));
  tx = x - r.left - anchor.x * scale;
  ty = y - r.top - anchor.y * scale;
  $("zoomLabel").textContent = Math.round(scale * 100) + "%";
  rebuild();
}

function edit(op, action) {
  if (!ready || !socket.connected) return;
  socket.emit("edit", op, action);
}

function openEditor(e, p) {
  const input = document.createElement("input");
  editor = input;
  input.className = "editor";
  input.maxLength = 500;
  input.placeholder = "Type and press Enter";
  input.style.left = Math.min(e.clientX, innerWidth - 200) + "px";
  input.style.top = Math.min(e.clientY, innerHeight - 35) + "px";
  input.onkeydown = ev => {
    if (ev.key === "Escape") input.value = "";
    if (ev.key === "Enter" || ev.key === "Escape") input.blur();
  };
  input.onblur = () => {
    const text = input.value.trim();
    input.remove();
    editor = null;
    if (text) edit("add", { type: "text", payload: { ...p, ...style(), text } });
  };
  document.body.append(input);
  input.focus();
}

wrap.onpointerdown = e => {
  if (drag || e.button !== 0 || !e.isPrimary) return;
  editor?.blur();
  const p = world(e.clientX, e.clientY);
  if (!ready && tool !== "pan") return;
  if (tool === "text") {
    e.preventDefault();
    return openEditor(e, p);
  }
  wrap.setPointerCapture(e.pointerId);
  const brush = { tool, ...style() };
  drag = { id: e.pointerId, start: p, x: e.clientX, y: e.clientY, brush };
  if (tool === "pen" || tool === "eraser") {
    drag.action = { type: "stroke", payload: { ...brush, points: [p] } };
    render();
  }
};

function move(e, final = false) {
  const p = world(e.clientX, e.clientY);
  const now = performance.now();
  if (ready && now - lastCursor >= 33) {
    socket.volatile.emit("cursor", p);
    lastCursor = now;
  }
  if (!drag || drag.id !== e.pointerId) return;
  if (drag.brush.tool === "pan") {
    tx += e.clientX - drag.x;
    ty += e.clientY - drag.y;
    drag.x = e.clientX;
    drag.y = e.clientY;
    return rebuild();
  }
  if (drag.action?.type === "stroke") {
    const points = drag.action.payload.points;
    const a = points.at(-1);
    if (a.x === p.x && a.y === p.y) return;
    if (points.length >= 10000) {
      finish();
      return;
    }
    points.push(p);
    if (!final) socket.volatile.emit("draw", {
      ...drag.brush, x1: a.x, y1: a.y, x2: p.x, y2: p.y
    });
  } else drag.action = shape(drag.start, p, drag.brush);
  render();
}

function finish() {
  if (drag?.action) {
    previews.set(socket.id, { action: drag.action, time: Date.now() });
    edit("add", drag.action);
  }
  drag = null;
  render();
}

function cancel() {
  if (drag?.action && ready) socket.emit("cancel");
  drag = null;
  render();
}

wrap.onpointermove = e => move(e);
wrap.onpointerup = e => {
  if (e.pointerId !== drag?.id) return;
  move(e, true);
  finish();
};
wrap.onpointercancel = wrap.onlostpointercapture = e => {
  if (drag?.id === e.pointerId) cancel();
};
wrap.addEventListener("wheel", e => {
  e.preventDefault();
  if (!drag) zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX, e.clientY);
}, { passive: false });
window.addEventListener("resize", resize);
$("zoomIn").onclick = () => zoom(1.2);
$("zoomOut").onclick = () => zoom(1 / 1.2);
$("undoBtn").onclick = () => edit("undo");
$("redoBtn").onclick = () => edit("redo");
$("clearBtnTop").onclick = () => {
  if (confirm("Clear the board and undo history for everyone?")) edit("clear");
};
const tools = document.querySelectorAll(".tool-btn");
tools.forEach(btn => {
  btn.onclick = () => {
    tool = btn.dataset.tool;
    tools.forEach(b => b.classList.toggle("active", b === btn));
    board.style.cursor = tool === "pan" ? "grab" : tool === "text" ? "text" : "crosshair";
  };
});
document.querySelector('[data-tool="pen"]').click();

$("shareBtn").onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    $("shareBtn").textContent = "Copied!";
    setTimeout(() => $("shareBtn").textContent = "Share board", 1400);
  } catch {
    prompt("Copy this board link", location.href);
  }
};

$("exportBtn").onclick = () => {
  const out = document.createElement("canvas");
  out.width = saved.width;
  out.height = saved.height;
  const c = out.getContext("2d");
  c.fillStyle = "#fff";
  c.fillRect(0, 0, out.width, out.height);
  c.drawImage(saved, 0, 0);
  out.toBlob(blob => {
    if (!blob) return;
    const link = document.createElement("a");
    link.download = "CoDraw-" + room + ".png";
    link.href = URL.createObjectURL(blob);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  });
};
$("printBtn").onclick = () => window.print();

function removePreview(id) {
  if (previews.delete(id)) render();
}
function removeCursor(id) {
  cursors.get(id)?.el.remove();
  cursors.delete(id);
  removePreview(id);
}
socket.on("cursor", p => {
  let el = cursors.get(p.id)?.el;
  if (!el) {
    el = document.createElement("div");
    el.className = "remote-cursor";
    el.innerHTML = '<div class="dot"></div><div class="label">Friend</div>';
    $("cursors").append(el);
  }
  const item = { ...p, el, time: Date.now() };
  cursors.set(p.id, item);
  positionCursor(item);
});
socket.on("draw", s => {
  let item = previews.get(s.id);
  if (!item) {
    const payload = { tool: s.tool, color: s.color, size: s.size, points: [{ x: s.x1, y: s.y1 }] };
    item = { action: { type: "stroke", payload } };
    previews.set(s.id, item);
  }
  const points = item.action.payload.points;
  if (points.length < 10000) points.push({ x: s.x2, y: s.y2 });
  item.time = Date.now();
  render();
});
socket.on("cancel", removePreview);
socket.on("cursor-left", removeCursor);
setInterval(() => {
  const now = Date.now();
  for (const [id, item] of previews) if (now - item.time > 5000) removePreview(id);
  for (const [id, item] of cursors) if (now - item.time > 30000) removeCursor(id);
}, 1000);

socket.on("connect", () => {
  highest = 0;
  status("Loading…");
  socket.emit("join", room);
});
socket.on("disconnect", () => {
  ready = false;
  if (editor) { editor.value = ""; editor.blur(); }
  cancel();
  previews.clear();
  cursors.forEach((item, id) => removeCursor(id));
  controls();
  status("Offline · edits paused", true);
});

socket.on("init", state => {
  if (ready && state.rev < rev) return;
  actions = state.actions;
  rev = state.rev;
  canRedo = state.canRedo;
  previews.clear();
  rebuild();
  if (!ready) status("Live");
  ready = true;
  controls();
  if (highest > rev) socket.emit("sync", rev);
});
socket.on("change", change => {
  highest = Math.max(highest, change.rev);
  if (!ready || change.rev <= rev) return;
  if (change.rev !== rev + 1) {
    socket.emit("sync", rev);
    return;
  }
  rev = change.rev;
  canRedo = change.canRedo;
  if (change.op === "add" || change.op === "redo") {
    if (change.op === "add") removePreview(change.owner);
    actions.push(change.action);
    paint(ink, change.action);
    render();
  } else {
    if (change.op === "undo") actions.pop();
    if (change.op === "clear") {
      actions = [];
      previews.clear();
      cancel();
    }
    rebuild();
  }
  controls();
});

socket.on("problem", message => {
  status(message, true);
  if (!ready) return;
  removePreview(socket.id);
  socket.emit("cancel");
  socket.emit("sync");
  messageTimer = setTimeout(() => status("Live"), 5000);
});
setInterval(() => {
  if (ready && socket.connected) socket.emit("sync", rev);
}, 15000);

function login() {
  status("Sign in required", true);
  $("login").showModal();
  $("password").focus();
}
socket.on("expired", login);
socket.on("connect_error", err => {
  if (err.message === "Sign in required") login();
  else status("Connection failed · retrying", true);
});
$("login").oncancel = e => e.preventDefault();
$("loginForm").onsubmit = async e => {
  e.preventDefault();
  try {
    const response = await fetch("/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: $("password").value })
    });
    if (!response.ok) {
      $("loginError").textContent = response.status === 429 ? "Wait a minute and retry." : "Incorrect password.";
      return;
    }
    socket.auth = await response.json();
    $("login").close();
    $("loginError").textContent = $("password").value = "";
    socket.connect();
  } catch {
    $("loginError").textContent = "Connection failed. Try again.";
  }
};

controls();
resize();
socket.connect();
