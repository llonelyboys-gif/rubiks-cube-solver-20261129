// Rubik's Cube solver — Kociemba two-phase, written from scratch.
// Bounty: rubiks-cube-solver-01-run-20261129 (make.fun).
//
// The puzzle model (the 6 basic face turns, the facelet order, the 18 moves) is the
// competition's own published cube definition from the kit (generator/subject/cube.mjs):
// the checker replays moves with that file, so every entry must use those exact turns.
// Everything else here — the coordinates, the pruning tables built by BFS at startup,
// the IDA* search and the driver that hunts the shortest total — is written fresh.
//
// Contract (competition.yaml / RULES.txt):
//   node /bot/main.ts, Node 22, 1 CPU, 512 MB, 60 s wall for 10 cubes in one run.
//   /input/<id>/cube.txt (54-letter facelet, Kociemba order) -> /output/<id>/solution.txt
//   (moves whitespace-separated, half-turn metric). Deterministic: two runs must write
//   identical bytes, so every search budget is a NODE COUNT, never the wall clock.
//   Score per cube: 200 + 800 * min(1, par/moves)^2, par = scramble length - 2 (14..16).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------------------
// Puzzle definition (kit spec): faces, basic turns, facelet map, move names.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
// Corners URF UFL ULB UBR DFR DLF DBL DRB = 0..7; edges UR UF UL UB DR DF DL DB FR FL BL BR = 0..11.
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], // U
  [2, 0, 0, 1, 1, 0, 0, 2], // R
  [1, 2, 0, 0, 2, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 1, 2, 0, 0, 2, 1, 0], // L
  [0, 0, 1, 2, 0, 0, 2, 1], // B
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // U
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // R
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // L
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1], // B
];
// Facelet indices (0-based) of each corner's and edge's stickers, in Kociemba order.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The 18 moves, composed from the basic turns: move m = face (m/3) applied (m%3 + 1) times.
// Composition "apply A, then B": C.ep[to] = A.ep[B.ep[to]], C.eo[to] = A.eo[B.ep[to]] + B.eo[to].
const CP18: number[][] = [];
const CO18: number[][] = [];
const EP18: number[][] = [];
const EO18: number[][] = [];
function composeMoves(aCp: number[], aCo: number[], aEp: number[], aEo: number[],
                      bCp: number[], bCo: number[], bEp: number[], bEo: number[]) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = aCp[bCp[to]]; co[to] = (aCo[bCp[to]] + bCo[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = aEp[bEp[to]]; eo[to] = (aEo[bEp[to]] + bEo[to]) % 2; }
  return { cp, co, ep, eo };
}
for (let f = 0; f < 6; f++) {
  let cur = { cp: BASIC_CP[f].slice(), co: BASIC_CO[f].slice(), ep: BASIC_EP[f].slice(), eo: BASIC_EO[f].slice() };
  for (let p = 0; p < 3; p++) {
    CP18.push(cur.cp); CO18.push(cur.co); EP18.push(cur.ep); EO18.push(cur.eo);
    cur = composeMoves(cur.cp, cur.co, cur.ep, cur.eo, BASIC_CP[f], BASIC_CO[f], BASIC_EP[f], BASIC_EO[f]);
  }
}
// Phase-2 moves (the subgroup H is closed under these): U U2 U' D D2 D' R2 L2 F2 B2.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------------------
// Cube state: cp[8], co[8], ep[12], eo[12]. Parse a facelet string; apply moves.
// ---------------------------------------------------------------------------
function fromFacelets(s: string): { cp: number[]; co: number[]; ep: number[]; eo: number[] } | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  const seenC = new Set<number>(); const seenE = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]]; const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}
function applyMove(c: { cp: number[]; co: number[]; ep: number[]; eo: number[] }, m: number): void {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  const mCp = CP18[m]; const mCo = CO18[m]; const mEp = EP18[m]; const mEo = EO18[m];
  for (let to = 0; to < 8; to++) { cp[to] = c.cp[mCp[to]]; co[to] = (c.co[mCp[to]] + mCo[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = c.ep[mEp[to]]; eo[to] = (c.eo[mEp[to]] + mEo[to]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}
function isSolved(c: { cp: number[]; co: number[]; ep: number[]; eo: number[] }): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function cloneCube(c: { cp: number[]; co: number[]; ep: number[]; eo: number[] }) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// ---------------------------------------------------------------------------
// Coordinates: factorial number system, combinations, encode/decode.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const C12: number[][] = [];
for (let n = 0; n <= 12; n++) {
  C12.push([]);
  for (let k = 0; k <= 4; k++) {
    let r = 1;
    if (k > n) r = 0;
    else for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
    C12[n][k] = r;
  }
}
function permIndex(p: number[]): number {
  let idx = 0; const n = p.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx: number, n: number): number[] {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    out[i] = avail.splice(d, 1)[0];
  }
  return out;
}
// Slice coordinate: combination index of the 4 slots holding the UD-slice edges (8..11).
// Solved = slots 8,9,10,11 -> C(8,1)+C(9,2)+C(10,3)+C(11,4) = 494.
const SLICE_SOLVED = 494;
function sliceEncode(slots: number[]): number {
  const s = slots.slice().sort((a, b) => a - b);
  return C12[s[0]][1] + C12[s[1]][2] + C12[s[2]][3] + C12[s[3]][4];
}
function sliceDecode(idx: number): number[] {
  const slots = new Array(4);
  let rest = idx;
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (C12[n + 1][k] <= rest) n++;
    slots[k - 1] = n;
    rest -= C12[n][k];
  }
  return slots;
}
function flipEncode(eo: number[]): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v |= eo[i] << i;
  return v;
}
function flipDecode(v: number): number[] {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = (v >> i) & 1; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
function twistEncode(co: number[]): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v += co[i] * (3 ** i);
  return v;
}
function twistDecode(v: number): number[] {
  const co = new Array(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = v % 3; v = (v / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

// ---------------------------------------------------------------------------
// Coordinate move tables, built once at startup from the basic turns.
// ---------------------------------------------------------------------------
const FLIP_MV = new Int16Array(2048 * 18);
const TWIST_MV = new Int16Array(2187 * 18);
const SLICE_MV = new Int16Array(495 * 18);
const CP_MV = new Int32Array(40320 * 10);
const EP_MV = new Int32Array(40320 * 10);
const SP_MV = new Int16Array(24 * 10);
function buildMoveTables(): void {
  for (let v = 0; v < 2048; v++) {
    const eo = flipDecode(v);
    for (let m = 0; m < 18; m++) {
      const ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = (eo[EP18[m][to]] + EO18[m][to]) % 2;
      FLIP_MV[v * 18 + m] = flipEncode(ne);
    }
  }
  for (let v = 0; v < 2187; v++) {
    const co = twistDecode(v);
    for (let m = 0; m < 18; m++) {
      const nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = (co[CP18[m][to]] + CO18[m][to]) % 3;
      TWIST_MV[v * 18 + m] = twistEncode(nc);
    }
  }
  for (let v = 0; v < 495; v++) {
    const slots = sliceDecode(v);
    const inSlice = new Array(12).fill(false);
    for (const s of slots) inSlice[s] = true;
    for (let m = 0; m < 18; m++) {
      const ns: number[] = [];
      for (let to = 0; to < 12; to++) if (inSlice[EP18[m][to]]) ns.push(to);
      SLICE_MV[v * 18 + m] = sliceEncode(ns);
    }
  }
  for (let v = 0; v < 40320; v++) {
    const cp = permFromIndex(v, 8);
    for (let j = 0; j < 10; j++) {
      const m = P2MOVES[j];
      const nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = cp[CP18[m][to]];
      CP_MV[v * 10 + j] = permIndex(nc);
    }
  }
  for (let v = 0; v < 40320; v++) {
    const ep = permFromIndex(v, 8);
    for (let j = 0; j < 10; j++) {
      const m = P2MOVES[j];
      const ne = new Array(8);
      for (let to = 0; to < 8; to++) ne[to] = ep[EP18[m][to]];
      EP_MV[v * 10 + j] = permIndex(ne);
    }
  }
  for (let v = 0; v < 24; v++) {
    const sp = permFromIndex(v, 4);
    for (let j = 0; j < 10; j++) {
      const m = P2MOVES[j];
      const ns = new Array(4);
      for (let to = 0; to < 4; to++) ns[to] = sp[EP18[m][8 + to] - 8];
      SP_MV[v * 10 + j] = permIndex(ns);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: BFS depth from the goal over each coordinate's move table.
// ---------------------------------------------------------------------------
function bfsPrune(size: number, start: number, table: Int16Array | Int32Array, nMoves: number): Int8Array {
  const d = new Int8Array(size).fill(-1);
  d[start] = 0;
  const q: number[] = [start];
  let head = 0;
  while (head < q.length) {
    const s = q[head++];
    const ds = d[s] + 1;
    const base = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = table[base + m];
      if (d[ns] < 0) { d[ns] = ds; q.push(ns); }
    }
  }
  return d;
}
let FLIP_D: Int8Array; let TWIST_D: Int8Array; let SLICE_D: Int8Array;
let CP_D: Int8Array; let EP_D: Int8Array; let SP_D: Int8Array;
let CPSP_D: Int8Array; let EPSP_D: Int8Array;
let FLIPTWIST_D: Int8Array;
let SLICEFLIP_D: Int8Array;
function buildPruningTables(): void {
  FLIP_D = bfsPrune(2048, 0, FLIP_MV, 18);
  TWIST_D = bfsPrune(2187, 0, TWIST_MV, 18);
  SLICE_D = bfsPrune(495, SLICE_SOLVED, SLICE_MV, 18);
  CP_D = bfsPrune(40320, 0, CP_MV, 10);
  EP_D = bfsPrune(40320, 0, EP_MV, 10);
  SP_D = bfsPrune(24, 0, SP_MV, 10);
  CPSP_D = bfsPrune2(40320, 24, CP_MV, SP_MV, 10);
  EPSP_D = bfsPrune2(40320, 24, EP_MV, SP_MV, 10);
  FLIPTWIST_D = bfsPruneFT();
  SLICEFLIP_D = bfsPrune2(495, 2048, SLICE_MV, FLIP_MV, 18, SLICE_SOLVED * 2048);
}
// BFS over the combined (flip, twist) coordinate: index = flip * 2187 + twist.
// This is the strong phase-1 heuristic (the two orientations interact, so the joint
// distance is much closer to the true phase-1 depth than either alone).
function bfsPruneFT(): Int8Array {
  const size = 2048 * 2187;
  const d = new Int8Array(size).fill(-1);
  d[0] = 0;
  const q = new Uint32Array(size);
  q[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = q[head++];
    const flip = (s / 2187) | 0;
    const twist = s % 2187;
    const ds = d[s] + 1;
    const fb = flip * 18;
    const tb = twist * 18;
    for (let m = 0; m < 18; m++) {
      const ns = FLIP_MV[fb + m] * 2187 + TWIST_MV[tb + m];
      if (d[ns] < 0) { d[ns] = ds; q[tail++] = ns; }
    }
  }
  return d;
}
// BFS over a pair of coordinates: state index = a * sizeB + b, start (0, 0).
function bfsPrune2(sizeA: number, sizeB: number, tableA: Int16Array | Int32Array, tableB: Int16Array | Int32Array, nMoves: number, start: number = 0): Int8Array {
  const size = sizeA * sizeB;
  const d = new Int8Array(size).fill(-1);
  d[start] = 0;
  const q: number[] = [start];
  let head = 0;
  while (head < q.length) {
    const s = q[head++];
    const a = (s / sizeB) | 0;
    const b = s % sizeB;
    const ds = d[s] + 1;
    for (let j = 0; j < nMoves; j++) {
      const ns = tableA[a * nMoves + j] * sizeB + tableB[b * nMoves + j];
      if (d[ns] < 0) { d[ns] = ds; q.push(ns); }
    }
  }
  return d;
}
const h1 = (f: number, t: number, s: number): number => Math.max(FLIPTWIST_D[f * 2187 + t], SLICEFLIP_D[s * 2048 + f]);
const h2 = (c: number, e: number, s: number): number => Math.max(CPSP_D[c * 24 + s], EPSP_D[e * 24 + s]);

// ---------------------------------------------------------------------------
// Search: node-count budgets only (deterministic). One counter per cube.
// ---------------------------------------------------------------------------
let nodes = 0;
let nodeLimit = 70000000;
const ABORT = Symbol('abort');

// Phase 1: enumerate solutions of exactly `bound` moves that reach H (flip 0, twist 0,
// slice solved). Collects up to maxOut solutions into `out`. Returns true when the
// node budget ran out (aborted), false otherwise.
function phase1Enum(f: number, t: number, s: number, depth: number, bound: number,
                    path: number[], prevFace: number, out: number[][]): boolean {
  nodes++;
  if (nodes > nodeLimit) return true;
  if (depth + h1(f, t, s) > bound) return false;
  if (depth === bound) {
    if (f === 0 && t === 0 && s === SLICE_SOLVED) out.push(path.slice());
    return false;
  }
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === OPP[prevFace] && face < prevFace) continue;
    path.push(m);
    if (phase1Enum(FLIP_MV[f * 18 + m], TWIST_MV[t * 18 + m], SLICE_MV[s * 18 + m],
                   depth + 1, bound, path, face, out)) return true;
    path.pop();
    if (out.length >= P1_ENUM_CAP) return false;
  }
  return false;
}

// Phase 2: IDA* for the shortest solution inside H, up to maxDepth. Returns the move
// list (18-move numbers), null when none exists within maxDepth, ABORT on the global
// budget, CAP when this call's own node cap is hit (caller: try the next candidate).
const CAP = Symbol('cap');
let callLimit = Infinity;
function phase2Solve(cp: number, ep: number, sp: number, maxDepth: number, callCap: number): number[] | null | typeof ABORT | typeof CAP {
  const startH = h2(cp, ep, sp);
  callLimit = nodes + callCap;
  try {
    for (let bound = startH; bound <= maxDepth; bound++) {
      const path: number[] = [];
      const r = phase2Dfs(cp, ep, sp, 0, bound, path, -1);
      if (r === 'found') return path.slice();
      if (r === 'abort') return ABORT;
      if (r === 'cap') return CAP;
    }
  } finally { callLimit = Infinity; }
  return null;
}
function phase2Dfs(cp: number, ep: number, sp: number, depth: number, bound: number,
                   path: number[], prevFace: number): 'found' | 'fail' | 'abort' | 'cap' {
  nodes++;
  if (nodes > nodeLimit) return 'abort';
  if (nodes > callLimit) return 'cap';
  if (depth + h2(cp, ep, sp) > bound) return 'fail';
  if (cp === 0 && ep === 0 && sp === 0) return 'found';
  if (depth === bound) return 'fail';
  for (let j = 0; j < 10; j++) {
    const m = P2MOVES[j];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === OPP[prevFace] && face < prevFace) continue;
    path.push(m);
    const r = phase2Dfs(CP_MV[cp * 10 + j], EP_MV[ep * 10 + j], SP_MV[sp * 10 + j],
                        depth + 1, bound, path, face);
    if (r === 'found') return 'found';
    if (r === 'abort') return 'abort';
    if (r === 'cap') return 'cap';
    path.pop();
  }
  return 'fail';
}

// Phase-2 coordinates of a cube that is already in H (orientations 0, slice edges in slice).
function phase2Coords(c: { cp: number[]; ep: number[] }): { cp: number; ep: number; sp: number } {
  const spArr = new Array(4);
  for (let to = 0; to < 4; to++) spArr[to] = c.ep[8 + to] - 8;
  return { cp: permIndex(c.cp), ep: permIndex(c.ep.slice(0, 8)), sp: permIndex(spArr) };
}

// ---------------------------------------------------------------------------
// Driver: solve one cube. First a guaranteed solution (minimal phase 1 + minimal
// phase 2), then improve it by enumerating phase-1 solutions at deeper depths and
// keeping the shortest verified total, while the node budget lasts.
// ---------------------------------------------------------------------------
const P1_ENUM_CAP = 20000;
const P2_CALL_CAP = 50000;
function solveCube(cube: { cp: number[]; co: number[]; ep: number[]; eo: number[] }): number[] {
  nodes = 0;
  const f0 = flipEncode(cube.eo);
  const t0 = twistEncode(cube.co);
  const s0 = sliceEncode(cube.ep.map((e, i) => (e >= 8 ? i : -1)).filter((i) => i >= 0));
  let best: number[] | null = null;
  let bestLen = Infinity;

  const tryCandidate = (p1: number[]): 'ok' | 'skip' | 'abort' => {
    const c = cloneCube(cube);
    for (const m of p1) applyMove(c, m);
    const pc = phase2Coords(c);
    const hh = h2(pc.cp, pc.ep, pc.sp);
    if (p1.length + hh >= bestLen) return 'skip';
    const p2 = phase2Solve(pc.cp, pc.ep, pc.sp, bestLen === Infinity ? 20 : bestLen - p1.length - 1, P2_CALL_CAP);
    if (p2 === ABORT) return 'abort';
    if (p2 === CAP) return 'skip';
    if (p2 === null) return 'skip';
    const total = p1.concat(p2);
    if (total.length < bestLen) {
      const check = cloneCube(cube);
      for (const m of total) applyMove(check, m);
      if (isSolved(check)) { best = total; bestLen = total.length; }
    }
    return 'ok';
  };

  // Minimal phase-1 depth; try its solutions best-phase-2-first until one lands.
  let d1min = h1(f0, t0, s0);
  let first: number[][] = [];
  for (;;) {
    first = [];
    if (phase1Enum(f0, t0, s0, 0, d1min, [], -1, first)) break; // budget out: keep going below
    if (first.length > 0) break;
    d1min++;
    if (d1min > 14) break;
  }
  if (first.length > 0) {
    const scored: { p1: number[]; h: number }[] = [];
    for (const p1 of first) {
      const c = cloneCube(cube);
      for (const m of p1) applyMove(c, m);
      const pc = phase2Coords(c);
      scored.push({ p1, h: h2(pc.cp, pc.ep, pc.sp) });
    }
    scored.sort((a, b) => a.h - b.h);
    for (const { p1 } of scored) {
      if (nodes > nodeLimit) break;
      if (tryCandidate(p1) === 'abort') break;
      if (best !== null) break;
    }
  }
  // Improve: deeper phase-1 depths, candidates sorted by phase-2 heuristic.
  for (let d1 = d1min; d1 <= d1min + 6 && nodes <= nodeLimit; d1++) {
    if (d1 >= bestLen) break;
    const sols: number[][] = [];
    const aborted = phase1Enum(f0, t0, s0, 0, d1, [], -1, sols);
    if (sols.length === 0 && aborted) break;
    const scored: { p1: number[]; h: number }[] = [];
    for (const p1 of sols) {
      const c = cloneCube(cube);
      for (const m of p1) applyMove(c, m);
      const pc = phase2Coords(c);
      scored.push({ p1, h: h2(pc.cp, pc.ep, pc.sp) });
    }
    scored.sort((a, b) => a.h - b.h);
    for (const { p1, h } of scored) {
      if (nodes > nodeLimit) break;
      if (p1.length + h >= bestLen) continue;
      if (tryCandidate(p1) === 'abort') break;
    }
    if (aborted) break;
  }
  if (best === null) throw new Error('no solution found (unreachable)');
  return best;
}

// ---------------------------------------------------------------------------
// Main: read /input/<id>/cube.txt, solve each, verify, write /output/<id>/solution.txt.
// ---------------------------------------------------------------------------
function main(): void {
  buildMoveTables();
  buildPruningTables();
  const ids = readdirSync(INPUT_DIR).sort();
  for (const id of ids) {
    const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    if (cube === null) throw new Error(`cube.txt of ${id} names no cube`);
    const sol = solveCube(cube);
    const check = cloneCube(cube);
    for (const m of sol) applyMove(check, m);
    if (!isSolved(check)) throw new Error(`solution for ${id} does not solve the cube`);
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), sol.map(moveName).join(' ') + '\n');
  }
}

main();
