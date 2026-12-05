import type { Card, Rank } from "./types";

const value: Record<Rank, number> = { A: 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9, "10": 10, J: 11, Q: 12, K: 13 };

export function validMeld(cards: readonly Card[]): boolean {
  if (cards.length !== 3) return false;
  if (cards.every((card) => card.rank === cards[0]!.rank) && new Set(cards.map((card) => card.suit)).size === 3) return true;
  if (!cards.every((card) => card.suit === cards[0]!.suit)) return false;
  const ranks = cards.map((card) => value[card.rank]).sort((a, b) => a - b);
  return (ranks[0] === 1 && ranks[1] === 2 && ranks[2] === 3)
    || (ranks[0]! >= 2 && ranks[1] === ranks[0]! + 1 && ranks[2] === ranks[1]! + 1)
    || (ranks[0] === 1 && ranks[1] === 12 && ranks[2] === 13 && cards.some((card) => card.rank === "A"));
}

export function winningDiscardIds(hand: readonly Card[]): Set<string> {
  const winners = new Set<string>();
  if (hand.length !== 10) return winners;
  for (let discard = 0; discard < hand.length; discard += 1) {
    const cards = hand.filter((_, index) => index !== discard);
    if (canPartition(cards)) winners.add(hand[discard]!.id);
  }
  return winners;
}

function canPartition(cards: readonly Card[]): boolean {
  if (cards.length !== 9) return false;
  const used = new Set<string>();
  const visit = (): boolean => {
    if (used.size === 9) return true;
    const first = cards.find((card) => !used.has(card.id));
    if (!first) return true;
    const rest = cards.filter((card) => !used.has(card.id) && card.id !== first.id);
    for (let i = 0; i < rest.length; i += 1) {
      for (let j = i + 1; j < rest.length; j += 1) {
        const meld = [first, rest[i]!, rest[j]!];
        if (!validMeld(meld)) continue;
        meld.forEach((card) => used.add(card.id));
        if (visit()) return true;
        meld.forEach((card) => used.delete(card.id));
      }
    }
    return false;
  };
  return visit();
}
