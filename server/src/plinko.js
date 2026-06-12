import { randomInt } from 'node:crypto';

// 12-row Galton board: the ball makes 12 fair left/right bounces, so it lands
// in slot k (0..12) with binomial probability C(12,k) / 2^12.
export const ROWS = 12;

/**
 * Symmetric multiplier table over the 13 slots — big at the edges, below 1x
 * in the fat middle of the bell curve.
 *
 * EV math (per 1 token bet), using C(12,k) over 4096 total paths:
 *   slot  0,12:  C=1    × 26   ×2 =   52
 *   slot  1,11:  C=12   × 10   ×2 =  240
 *   slot  2,10:  C=66   × 4    ×2 =  528
 *   slot  3,9:   C=220  × 1.7  ×2 =  748
 *   slot  4,8:   C=495  × 0.9  ×2 =  891
 *   slot  5,7:   C=792  × 0.7  ×2 = 1108.8
 *   slot  6:     C=924  × 0.4     =  369.6
 *   total = 3937.4 → EV = 3937.4 / 4096 ≈ 0.9613, i.e. ~96.1% expected
 *   return (~3.9% house edge), in line with the other games.
 */
export const MULTIPLIERS = [26, 10, 4, 1.7, 0.9, 0.7, 0.4, 0.7, 0.9, 1.7, 4, 10, 26];

/**
 * Roll one ball. Returns the full path (12 steps, 0 = left, 1 = right) so the
 * client can animate the exact route; the landing slot is just the number of
 * rights. Payout is floored to whole tokens.
 */
export function dropBall(bet) {
  const path = [];
  let slot = 0;
  for (let i = 0; i < ROWS; i++) {
    const right = randomInt(2); // crypto-grade fair coin
    path.push(right);
    slot += right;
  }
  const multiplier = MULTIPLIERS[slot];
  return { path, slot, multiplier, payout: Math.floor(bet * multiplier) };
}
