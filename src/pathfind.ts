// A* over the tile grid. Eight directions, no cutting corners around
// blocked tiles. The grid is small (a few thousand tiles), so this is cheap.

export type Tile = { x: number; y: number };

export function findPath(
  blocked: Uint8Array,
  cols: number,
  rows: number,
  from: Tile,
  to: Tile,
): Tile[] | null {
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < cols && y < rows;
  if (!inside(from.x, from.y) || !inside(to.x, to.y)) return null;
  const start = from.y * cols + from.x;
  const goal = to.y * cols + to.x;
  if (blocked[goal]) return null;
  if (start === goal) return [];

  const g = new Float32Array(cols * rows).fill(Infinity);
  const came = new Int32Array(cols * rows).fill(-1);
  const closed = new Uint8Array(cols * rows);
  const heap: number[] = []; // tile indexes ordered by f
  const f = new Float32Array(cols * rows);

  const push = (i: number) => {
    heap.push(i);
    let c = heap.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (f[heap[p]] <= f[heap[c]]) break;
      [heap[p], heap[c]] = [heap[c], heap[p]];
      c = p;
    }
  };
  const pop = (): number => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let p = 0;
      for (;;) {
        const l = p * 2 + 1;
        const r = l + 1;
        let m = p;
        if (l < heap.length && f[heap[l]] < f[heap[m]]) m = l;
        if (r < heap.length && f[heap[r]] < f[heap[m]]) m = r;
        if (m === p) break;
        [heap[p], heap[m]] = [heap[m], heap[p]];
        p = m;
      }
    }
    return top;
  };
  const estimate = (x: number, y: number) => {
    const dx = Math.abs(x - to.x);
    const dy = Math.abs(y - to.y);
    return Math.max(dx, dy) + 0.4142 * Math.min(dx, dy);
  };

  g[start] = 0;
  f[start] = estimate(from.x, from.y);
  push(start);

  while (heap.length) {
    const cur = pop();
    if (cur === goal) break;
    if (closed[cur]) continue;
    closed[cur] = 1;
    const cx = cur % cols;
    const cy = (cur - cx) / cols;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (!inside(nx, ny)) continue;
        const n = ny * cols + nx;
        if (blocked[n] || closed[n]) continue;
        if (dx && dy && (blocked[cy * cols + nx] || blocked[ny * cols + cx])) continue;
        const cost = g[cur] + (dx && dy ? 1.4142 : 1);
        if (cost < g[n]) {
          g[n] = cost;
          came[n] = cur;
          f[n] = cost + estimate(nx, ny);
          push(n);
        }
      }
    }
  }

  if (came[goal] < 0) return null;
  const path: Tile[] = [];
  for (let i = goal; i !== start; i = came[i]) path.push({ x: i % cols, y: Math.floor(i / cols) });
  return path.reverse();
}
