const coord = n => Number.isFinite(n) && Math.abs(n) <= 1e6;
const point = p => !!p && coord(p.x) && coord(p.y);
const length = n => coord(n) && n >= 0;
const style = p => p && typeof p.color === "string" &&
  /^#[0-9a-f]{6}$/i.test(p.color) && [2, 4, 8, 14].includes(p.size);
const line = p => [p.x1, p.y1, p.x2, p.y2].every(coord);
const brush = p => p.tool === "pen" || p.tool === "eraser";

function validAction(a) {
  const p = a?.payload;
  if (!style(p)) return false;
  if (a.type === "stroke") {
    return brush(p) && Array.isArray(p.points) && p.points.length > 0 &&
      p.points.length <= 10000 && p.points.every(point);
  }
  if (a.type === "text") {
    return point(p) && typeof p.text === "string" && p.text.length > 0 && p.text.length <= 500;
  }
  if (a.type !== "shape") return false;
  if (p.tool === "line") return line(p);
  if (p.tool === "rect") return point(p) && length(p.w) && length(p.h);
  if (p.tool === "circle") return coord(p.cx) && coord(p.cy) && length(p.r);
  return false;
}

module.exports = {
  point, validAction,
  segment: p => style(p) && brush(p) && line(p),
  room: id => typeof id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(id)
};
