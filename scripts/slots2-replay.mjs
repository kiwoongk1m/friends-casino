#!/usr/bin/env node
// Deterministic replay of an audited Slots 2.0 spin.
//
//   node scripts/slots2-replay.mjs <seedHex> [stake] [configVersion]
//
// Takes the seed (and stake / config_version) from a row in the `spins`
// table and re-runs the engine: same seed + same config + same stake
// reproduces the exact SpinResult that was paid, including every resolved
// bonus. Prints the result as JSON.

import { createRng } from '../server/src/slots2/rng.js';
import { playSpin } from '../server/src/slots2/engine.js';
import medium from '../server/src/slots2/config.medium.js';

const CONFIGS = { [medium.configVersion]: medium };

const [seedHex, stakeArg, versionArg] = process.argv.slice(2);

if (!seedHex || !/^[0-9a-fA-F]+$/.test(seedHex) || seedHex.length < 32 || seedHex.length % 2) {
  console.error('usage: node scripts/slots2-replay.mjs <seedHex (>= 16 bytes)> [stake=20] [configVersion=medium-1]');
  process.exit(2);
}

const stake = stakeArg === undefined ? 20 : Math.trunc(Number(stakeArg));
if (!Number.isInteger(stake) || stake <= 0) {
  console.error(`stake must be a positive integer (got ${stakeArg})`);
  process.exit(2);
}

const version = versionArg ?? medium.configVersion;
const config = CONFIGS[version];
if (!config) {
  console.error(`unknown configVersion ${JSON.stringify(version)} — known: ${Object.keys(CONFIGS).join(', ')}`);
  process.exit(2);
}

const seed = Buffer.from(seedHex, 'hex');
const result = playSpin(config, createRng(seed), stake);
console.log(JSON.stringify(result, null, 2));
