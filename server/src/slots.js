import { randomInt } from 'node:crypto';

// Weighted reel strip — same strip for all 3 reels.
// Symbol frequency controls hit rate; paytable controls payout size.
const STRIP = [
  '🍒', '🍒', '🍒', '🍒', '🍒', '🍒',
  '🍋', '🍋', '🍋', '🍋', '🍋',
  '🔔', '🔔', '🔔', '🔔',
  '⭐', '⭐', '⭐',
  '💎', '💎',
  '7️⃣',
];

// Multipliers applied to the bet.
const THREE_OF_A_KIND = {
  '🍒': 5,
  '🍋': 8,
  '🔔': 12,
  '⭐': 20,
  '💎': 50,
  '7️⃣': 150,
};
const TWO_CHERRIES = 2; // exactly two cherries pays 2x

export function spin(bet) {
  const reels = [
    STRIP[randomInt(STRIP.length)],
    STRIP[randomInt(STRIP.length)],
    STRIP[randomInt(STRIP.length)],
  ];

  let multiplier = 0;
  if (reels[0] === reels[1] && reels[1] === reels[2]) {
    multiplier = THREE_OF_A_KIND[reels[0]] ?? 0;
  } else if (reels.filter((s) => s === '🍒').length === 2) {
    multiplier = TWO_CHERRIES;
  }

  return { reels, multiplier, payout: bet * multiplier };
}
