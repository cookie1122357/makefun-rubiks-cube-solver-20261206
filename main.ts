// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
//
// Kociemba two-phase, implemented from scratch in this file: a cubie model,
// coordinates (twist / flip / slice for phase 1; corner permutation, UD-edge
// permutation and slice-edge permutation for phase 2), pruning tables built at
// startup by BFS, and an IDA* search whose only budget is a node count, so two
// runs on the same set answer byte for byte the same. No clock, no randomness,
// no network, no files outside /input and /bot. Node 22, built-in modules only.
//
// Scoring reminder (from the kit): a solution earns 200 + 800 * min(1, par /
// moves)^2, par is 14..16 here, so every move under 22 is worth real points
// and 20 moves is worth roughly 650/1000 on average. The house baseline stops
// at the first solution of at most 22 moves; this solver first secures a
// solution of at most 21 moves and keeps looking for shorter ones inside a
// fixed node budget, falling back to 22 moves when 21 is out of reach.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces U R F D L B. Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7), edges UR
// UF UL UB DR DF DL DB FR FL BL BR (0..11). A state is cp/co/ep/eo; a basic
// move is the permutation + orientation deltas of one clockwise face turn.

const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const FACES = 'URFDLB';
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// A move number is face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
function applyBasic(st, face) {
  const b = BASIC[face];
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = st.cp[b.cp[i]]; co[i] = (st.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = st.ep[b.ep[i]]; eo[i] = (st.eo[b.ep[i]] + b.eo[i]) % 2; }
  st.cp = cp; st.co = co; st.ep = ep; st.eo = eo;
}
function applyMove(st, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(st, face);
}
const solvedState = () => ({ cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
const cloneState = (st) => ({ cp: st.cp.slice(), co: st.co.slice(), ep: st.ep.slice(), eo: st.eo.slice() });

// Facelet indices (0-based) of each cubie in Kociemba's 54-letter string.
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const st = solvedState();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === c);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    st.cp[i] = j;
    st.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    st.ep[i] = j;
    st.eo[i] = o;
  }
  return st;
}

// ---------------------------------------------------------------- combinatorics
const CNK = (() => {
  const t = Array.from({ length: 13 }, () => new Array(13).fill(0));
  for (let n = 0; n <= 12; n++) { t[n][0] = 1; t[n][n] = 1; for (let k = 1; k < n; k++) t[n][k] = t[n - 1][k - 1] + t[n - 1][k]; }
  return (n, k) => (k < 0 || k > n ? 0 : t[n][k]);
})();
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// Lehmer rank of a permutation of 0..n-1 (array p of length n).
function permRank(p) {
  const n = p.length;
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}
// Inverse of permRank: write the permutation of 0..n-1 with rank r into p.
function permUnrank(r, n, p) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (r / f) | 0;
    r -= k * f;
    p[i] = avail.splice(k, 1)[0];
  }
}

// Rank of the positions of the 4 slice edges (ep values 8..11) among the 12
// slots: combinations in colex order, rank = sum C(p_k, k+1). Note the solved
// state ranks 494 (slice edges in slots 8..11), not 0; the phase-1 pruning
// BFS starts from there.
function sliceRank(ep) {
  let r = 0;
  let k = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { r += CNK(i, k + 1); k++; }
  return r;
}
function sliceUnrank(r, ep) {
  for (let i = 0; i < 12; i++) ep[i] = -1;
  let placed = 0;
  // Greedy from the largest position down: the 4th, 3rd, ... slice edge.
  for (let k = 3; k >= 0; k--) {
    let p = 11;
    while (CNK(p, k + 1) > r) p--;
    r -= CNK(p, k + 1);
    ep[p] = 8 + placed;
    placed++;
  }
  // Fill the remaining slots with the UD edges in order.
  let u = 0;
  for (let i = 0; i < 12; i++) if (ep[i] === -1) ep[i] = u++;
}

// ---------------------------------------------------------------- coordinates
// twist: co[0..6] base 3 (2187). flip: eo[0..10] base 2 (2048).
// slice: sliceRank (495). cornerPerm: permRank(cp) (40320).
// udEdgePerm: permRank(ep[0..7]) (40320, only meaningful inside G1).
// slicePerm: permRank(ep[8..11] - 8) (24, only meaningful inside G1).
const twistOf = (st) => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + st.co[i]; return v; };
const flipOf = (st) => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + st.eo[i]; return v; };
const cornerPermOf = (st) => permRank(st.cp);
const udEdgePermOf = (st) => permRank(st.ep.slice(0, 8));
const slicePermOf = (st) => permRank(st.ep.slice(8, 12).map((x) => x - 8));

// ---------------------------------------------------------------- move tables
// Every table is built once at startup from the cubie model, by decoding an
// index into a representative state, applying a move, and re-encoding.
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CPERM = 40320;
const N_EPERM = 40320;
const N_SPERM = 24;

const T = {};

function buildMoveTables() {
  // twistMove / flipMove / sliceMove: [coord * 18 + move]
  T.twistMove = new Uint16Array(N_TWIST * 18);
  T.flipMove = new Uint16Array(N_FLIP * 18);
  T.sliceMove = new Uint16Array(N_SLICE * 18);
  const st = solvedState();
  for (let i = 0; i < N_TWIST; i++) {
    let v = i;
    for (let k = 6; k >= 0; k--) { st.co[k] = v % 3; v = (v / 3) | 0; }
    st.co[7] = (3 - (st.co.slice(0, 7).reduce((a, b) => a + b, 0) % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const c = cloneState(st);
      applyMove(c, m);
      T.twistMove[i * 18 + m] = twistOf(c);
    }
  }
  for (let i = 0; i < N_FLIP; i++) {
    let v = i;
    for (let k = 10; k >= 0; k--) { st.eo[k] = v % 2; v = (v / 2) | 0; }
    st.eo[11] = (2 - (st.eo.slice(0, 11).reduce((a, b) => a + b, 0) % 2)) % 2;
    for (let m = 0; m < 18; m++) {
      const c = cloneState(st);
      applyMove(c, m);
      T.flipMove[i * 18 + m] = flipOf(c);
    }
  }
  for (let i = 0; i < N_SLICE; i++) {
    sliceUnrank(i, st.ep);
    for (let m = 0; m < 18; m++) {
      const c = cloneState(st);
      applyMove(c, m);
      T.sliceMove[i * 18 + m] = sliceRank(c.ep);
    }
  }
  // Phase-2 move tables use only the 10 subgroup moves
  // U U2 U' R2 F2 D D2 D' L2 B2 (move numbers 0,1,2,4,7,9,10,11,13,16).
  T.moves2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
  NEXT2 = Array.from({ length: 7 }, (_, last) => {
    const out = [];
    for (let j = 0; j < 10; j++) {
      const face = (T.moves2[j] / 3) | 0;
      if (last === 6 || (face !== last && face !== last - 3)) out.push(j);
    }
    return out;
  });
  T.cpMove = new Uint16Array(N_CPERM * 10);
  T.epMove = new Uint16Array(N_EPERM * 10);
  T.spMove = new Uint8Array(N_SPERM * 10);
  const cp = new Array(8);
  const ep = new Array(12);
  for (let i = 0; i < N_CPERM; i++) {
    permUnrank(i, 8, cp);
    st.cp = cp.slice(); st.co = [0, 0, 0, 0, 0, 0, 0, 0];
    for (let j = 0; j < 10; j++) {
      const c = cloneState(st);
      applyMove(c, T.moves2[j]);
      T.cpMove[i * 10 + j] = cornerPermOf(c);
    }
  }
  for (let i = 0; i < N_EPERM; i++) {
    permUnrank(i, 8, ep);
    ep[8] = 8; ep[9] = 9; ep[10] = 10; ep[11] = 11;
    st.ep = ep.slice(); st.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let j = 0; j < 10; j++) {
      const c = cloneState(st);
      applyMove(c, T.moves2[j]);
      T.epMove[i * 10 + j] = udEdgePermOf(c);
    }
  }
  for (let i = 0; i < N_SPERM; i++) {
    permUnrank(i, 4, cp);
    st.ep = [0, 1, 2, 3, 4, 5, 6, 7, cp[0] + 8, cp[1] + 8, cp[2] + 8, cp[3] + 8];
    st.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let j = 0; j < 10; j++) {
      const c = cloneState(st);
      applyMove(c, T.moves2[j]);
      T.spMove[i * 10 + j] = slicePermOf(c);
    }
  }
}

// ---------------------------------------------------------------- pruning tables
// BFS from solved over the projection's moves. Each table holds the exact
// distance inside its projected space, so the max of two tables is an
// admissible heuristic for the real search.
function bfsPrune(size, moveCount, next, start = 0) {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  dist[start] = 0;
  queue[0] = start;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const i = queue[head++];
    const d = dist[i] + 1;
    for (let m = 0; m < moveCount; m++) {
      const j = next(i, m);
      if (dist[j] === 255) { dist[j] = d; queue[tail++] = j; }
    }
  }
  return dist;
}

function buildPruneTables() {
  // Phase 1: flip x slice and twist x slice, 18 moves. Index = a * 495 + slice.
  // The solved slice coordinate is 494 (slice edges in slots 8..11), not 0,
  // so the BFS starts there.
  T.pruneFlipSlice = bfsPrune(N_FLIP * N_SLICE, 18, (i, m) => {
    const s = i % N_SLICE;
    const f = (i / N_SLICE) | 0;
    return T.flipMove[f * 18 + m] * N_SLICE + T.sliceMove[s * 18 + m];
  }, N_SLICE - 1);
  T.pruneTwistSlice = bfsPrune(N_TWIST * N_SLICE, 18, (i, m) => {
    const s = i % N_SLICE;
    const t = (i / N_SLICE) | 0;
    return T.twistMove[t * 18 + m] * N_SLICE + T.sliceMove[s * 18 + m];
  }, N_SLICE - 1);
  // Phase 2: cornerPerm x slicePerm and udEdgePerm x slicePerm, 10 moves.
  T.pruneCpSp = bfsPrune(N_CPERM * N_SPERM, 10, (i, m) => {
    const s = i % N_SPERM;
    const c = (i / N_SPERM) | 0;
    return T.cpMove[c * 10 + m] * N_SPERM + T.spMove[s * 10 + m];
  });
  T.pruneEpSp = bfsPrune(N_EPERM * N_SPERM, 10, (i, m) => {
    const s = i % N_SPERM;
    const e = (i / N_SPERM) | 0;
    return T.epMove[e * 10 + m] * N_SPERM + T.spMove[s * 10 + m];
  });
}

const h1 = (flip, twist, slice) => {
  const a = T.pruneFlipSlice[flip * N_SLICE + slice];
  const b = T.pruneTwistSlice[twist * N_SLICE + slice];
  return a > b ? a : b;
};
const h2 = (cp, ep, sp) => {
  const a = T.pruneCpSp[cp * N_SPERM + sp];
  const b = T.pruneEpSp[ep * N_SPERM + sp];
  return a > b ? a : b;
};

// Moves allowed after a move of face `last` (6 = start): never the same face
// twice running, and opposite faces only in the order U D, R L, F B.
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  }
  return out;
});
// Phase-2 moves, listed per last face as indices into T.moves2.
// Built inside buildMoveTables, once T.moves2 exists.
let NEXT2 = null;
const IN_MOVES2 = new Uint8Array(18);
for (const m of [0, 1, 2, 4, 7, 9, 10, 11, 13, 16]) IN_MOVES2[m] = 1;

// ---------------------------------------------------------------- the search
// solveState(state, maxLen, nodeCap): the shortest solution found within
// maxLen moves and nodeCap search nodes, or null. Phase 1 by iterative
// deepening over d1; every phase-1 solution hands its (replayed) cube to a
// phase-2 IDA* over the moves left. A better solution tightens bestLen, so
// the search keeps improving until the node budget is spent.
function solveState(start, maxLen, nodeCap) {
  const flip0 = flipOf(start);
  const twist0 = twistOf(start);
  const slice0 = sliceRank(start.ep);
  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLen + 1;
  let nodes = 0;
  let stop = false;

  function phase2(depth, togo, cp, ep, sp, lastFace) {
    if (++nodes > nodeCap) { stop = true; return false; }
    if (togo === 0) return cp === 0 && ep === 0 && sp === 0;
    if (h2(cp, ep, sp) > togo) return false;
    const next = NEXT2[lastFace];
    for (let k = 0; k < next.length; k++) {
      const j = next[k];
      path[depth] = T.moves2[j];
      if (phase2(depth + 1, togo - 1, T.cpMove[cp * 10 + j], T.epMove[ep * 10 + j], T.spMove[sp * 10 + j], (T.moves2[j] / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function tryPhase2(d1) {
    // Replay the phase-1 path on the start cube: it is in G1 now, so the
    // phase-2 coordinates read straight off it.
    const c = cloneState(start);
    for (let i = 0; i < d1; i++) applyMove(c, path[i]);
    const cp = cornerPermOf(c);
    const ep = udEdgePermOf(c);
    const sp = slicePermOf(c);
    const lastFace = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = h2(cp, ep, sp);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, cp, ep, sp, lastFace)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, lastFace) {
    if (++nodes > nodeCap) { stop = true; return; }
    if (togo === 0) {
      // In G1, and the last phase-1 move must not itself be a phase-2 move
      // (that sequence is found with the move counted in phase 2 instead).
      if (h1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) tryPhase2(depth);
      return;
    }
    if (h1(flip, twist, slice) > togo) return;
    const next = NEXT1[lastFace];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flipMove[flip * 18 + m], T.twistMove[twist * 18 + m], T.sliceMove[slice * 18 + m], (m / 3) | 0);
      if (stop) return;
    }
  }

  const d1min = Math.max(h1(flip0, twist0, slice0), maxLen - 18);
  for (let d1 = d1min; d1 < bestLen && d1 <= 12 && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return best;
}

// ---------------------------------------------------------------- driver
// Per instance: first look for a solution of at most 21 moves inside the
// improvement budget (the search keeps the best it finds, so 20s and 19s show
// up when they are reachable); only when that finds nothing, fall back to 22
// moves, the baseline's level. An empty answer is still valid format, so the
// last resort writes one rather than leaving the instance unanswered.
const NODES_IMPROVE = 12000000;
const NODES_FALLBACK = 3000000;

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruneTables();

for (const id of readdirSync(I).sort()) {
  const st = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  mkdirSync(join(O, id), { recursive: true });
  // An input that names no cube still gets a valid (empty) answer: a throw
  // here would zero the whole set, while an empty answer only costs one
  // instance and keeps the entry passing.
  if (st === null) { writeFileSync(join(O, id, 'solution.txt'), '\n'); continue; }
  let moves = solveState(st, 21, NODES_IMPROVE);
  if (moves === null) moves = solveState(st, 22, NODES_FALLBACK);
  writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}
