// Seeded PRNG for the Slots 2.0 engine — xoshiro128** (Blackman/Vigna).
//
// All engine randomness flows through this seam. In production the seed comes
// from crypto.randomBytes(16) per spin and is stored alongside the result so
// any outcome can be replayed deterministically; tests and the Monte Carlo
// harness pass explicit seeds. Same seed -> same sequence, always.

const U32 = 4294967296; // 2^32

const rotl = (x, k) => (x << k) | (x >>> (32 - k));

/** splitmix32 — expands a 32-bit seed into well-mixed state words. */
function splitmix32(state) {
  return () => {
    state = (state + 0x9e3779b9) | 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x21f0aaad);
    z = Math.imul(z ^ (z >>> 15), 0x735a2d97);
    return (z ^ (z >>> 15)) >>> 0;
  };
}

/** FNV-1a hash for string seeds. */
function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Pre-compute a weighted table for rng.pick(). Entries are [value, weight]
 * pairs with positive integer weights. Compile once (it's O(n)) and reuse —
 * pick() accepts both compiled tables and raw pair arrays.
 */
export function compileTable(pairs) {
  if (!Array.isArray(pairs) || pairs.length === 0) {
    throw new Error('compileTable: expected a non-empty array of [value, weight] pairs');
  }
  const values = new Array(pairs.length);
  const cum = new Array(pairs.length);
  let total = 0;
  for (let i = 0; i < pairs.length; i++) {
    const [value, weight] = pairs[i];
    if (!Number.isInteger(weight) || weight <= 0) {
      throw new Error(`compileTable: weight must be a positive integer (got ${weight})`);
    }
    total += weight;
    values[i] = value;
    cum[i] = total;
  }
  return { __weighted: true, values, cum, total };
}

/**
 * Create a deterministic RNG from a seed.
 * Seed forms: Uint8Array/Buffer (>=16 bytes, used directly as state),
 * number, bigint, or string (mixed through splitmix32).
 */
export function createRng(seed) {
  let s0, s1, s2, s3;
  if (seed instanceof Uint8Array) {
    if (seed.length < 16) throw new Error('createRng: byte seed must be >= 16 bytes');
    const dv = new DataView(seed.buffer, seed.byteOffset, seed.byteLength);
    s0 = dv.getUint32(0) | 0;
    s1 = dv.getUint32(4) | 0;
    s2 = dv.getUint32(8) | 0;
    s3 = dv.getUint32(12) | 0;
  } else {
    let h;
    if (typeof seed === 'number') {
      h = (seed % U32) ^ Math.floor(seed / U32);
    } else if (typeof seed === 'bigint') {
      h = Number(seed & 0xffffffffn) ^ Number((seed >> 32n) & 0xffffffffn);
    } else if (typeof seed === 'string') {
      h = hashString(seed);
    } else {
      throw new Error('createRng: seed must be bytes, number, bigint, or string');
    }
    const mix = splitmix32(h | 0);
    s0 = mix() | 0;
    s1 = mix() | 0;
    s2 = mix() | 0;
    s3 = mix() | 0;
  }
  if ((s0 | s1 | s2 | s3) === 0) s3 = 1; // all-zero state is the one forbidden seed

  /** Next raw 32-bit value (xoshiro128** core). */
  function u32() {
    const result = Math.imul(rotl(Math.imul(s1, 5), 7), 9) >>> 0;
    const t = s1 << 9;
    s2 ^= s0;
    s3 ^= s1;
    s1 ^= s2;
    s0 ^= s3;
    s2 ^= t;
    s3 = rotl(s3, 11);
    return result;
  }

  /** Uniform integer in [0, maxExclusive). Rejection sampling — no modulo bias. */
  function int(maxExclusive) {
    if (!Number.isInteger(maxExclusive) || maxExclusive <= 0 || maxExclusive > U32) {
      throw new Error(`rng.int: maxExclusive must be an integer in [1, 2^32] (got ${maxExclusive})`);
    }
    const limit = U32 - (U32 % maxExclusive);
    let r;
    do {
      r = u32();
    } while (r >= limit);
    return r % maxExclusive;
  }

  /** Draw a value from a weighted table ([value, weight] pairs or compiled). */
  function pick(table) {
    const t = table.__weighted ? table : compileTable(table);
    const r = int(t.total);
    const cum = t.cum;
    for (let i = 0; ; i++) {
      if (r < cum[i]) return t.values[i]; // tables are small — linear scan wins
    }
  }

  /** In-place Fisher–Yates shuffle. Returns the array. */
  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = int(i + 1);
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  return { u32, int, pick, shuffle };
}

/**
 * Known-answer self-check: a fixed seed must always produce this exact
 * sequence. Throws on mismatch (regression guard for the generator core).
 */
export function selfTest() {
  const rng = createRng(0xdecafbad);
  const got = [rng.u32(), rng.u32(), rng.u32(), rng.u32(), rng.u32(), rng.u32()];
  const expected = SELF_TEST_VECTOR;
  for (let i = 0; i < expected.length; i++) {
    if (got[i] !== expected[i]) {
      throw new Error(`rng selfTest failed at index ${i}: got ${got[i]}, expected ${expected[i]}`);
    }
  }
  return true;
}

// First six u32() outputs for seed 0xdecafbad (generated once, pinned forever).
const SELF_TEST_VECTOR = [
  4069101947, 2618321277, 1877720107, 2330994465, 1597775090, 2728894307,
];
