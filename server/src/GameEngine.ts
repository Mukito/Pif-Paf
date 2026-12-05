import { createHash, randomInt } from "node:crypto";
import { RANKS, SUITS, type Card, type Rank, type Suit } from "./types.js";

const rankValue: Record<Rank, number> = {
  A: 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7,
  "8": 8, "9": 9, "10": 10, J: 11, Q: 12, K: 13,
};

export function newDeck(deckCount: number): Card[] {
  const cards: Card[] = [];
  for (let deck = 0; deck < deckCount; deck += 1) {
    for (const suit of SUITS) {
      for (const rank of RANKS) cards.push({ id: `${deck}-${rank}-${suit}`, suit, rank });
    }
  }
  return cards;
}

export function secureShuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    const current = result[i]!;
    result[i] = result[j]!;
    result[j] = current;
  }
  return result;
}

export function commitmentForDeck(deck: Card[]): string {
  return createHash("sha256").update(deck.map((card) => card.id).join("|"), "utf8").digest("hex");
}

export function isValidMeld(cards: readonly Card[]): boolean {
  if (cards.length !== 3 || new Set(cards.map((card) => card.id)).size !== 3) return false;
  const sameRank = cards.every((card) => card.rank === cards[0]!.rank);
  if (sameRank && new Set(cards.map((card) => card.suit)).size === 3) return true;

  if (!cards.every((card) => card.suit === cards[0]!.suit)) return false;
  const values = cards.map((card) => rankValue[card.rank]).sort((a, b) => a - b);
  return (values[0] === 1 && values[1] === 2 && values[2] === 3)
    || (values[0]! >= 2 && values[1] === values[0]! + 1 && values[2] === values[1]! + 1)
    || (values[0] === 1 && values[1] === 12 && values[2] === 13 && cards.some((card) => card.rank === "A"));
}

export function findMeldPartition(cards: readonly Card[]): boolean {
  return partitionMelds(cards) !== null;
}

export function partitionMelds(cards: readonly Card[]): Card[][] | null {
  if (cards.length !== 9) return null;
  const remaining = new Set(cards.map((card) => card.id));
  const visit = (): Card[][] | null => {
    if (remaining.size === 0) return [];
    const first = cards.find((card) => remaining.has(card.id));
    if (!first) return null;
    const rest = cards.filter((card) => remaining.has(card.id) && card.id !== first.id);
    for (let i = 0; i < rest.length; i += 1) {
      for (let j = i + 1; j < rest.length; j += 1) {
        const meld = [first, rest[i]!, rest[j]!];
        if (!isValidMeld(meld)) continue;
        meld.forEach((card) => remaining.delete(card.id));
        const restMelds = visit();
        if (restMelds) return [meld, ...restMelds];
        meld.forEach((card) => remaining.add(card.id));
      }
    }
    return null;
  };
  return visit();
}

export function hasTwoMeldsAndOneCardToGo(cards: readonly Card[]): boolean {
  if (cards.length !== 9) return false;
  const melds: number[][] = [];
  for (let a = 0; a < cards.length; a += 1) {
    for (let b = a + 1; b < cards.length; b += 1) {
      for (let c = b + 1; c < cards.length; c += 1) {
        if (isValidMeld([cards[a]!, cards[b]!, cards[c]!])) melds.push([a, b, c]);
      }
    }
  }
  for (let first = 0; first < melds.length; first += 1) {
    for (let second = first + 1; second < melds.length; second += 1) {
      const picked = new Set([...melds[first]!, ...melds[second]!]);
      if (picked.size !== 6) continue;
      const left = cards.filter((_, index) => !picked.has(index));
      for (let x = 0; x < left.length; x += 1) {
        for (let y = x + 1; y < left.length; y += 1) {
          if (canCompleteMeldWithOne(left[x]!, left[y]!)) return true;
        }
      }
    }
  }
  return false;
}

function canCompleteMeldWithOne(first: Card, second: Card): boolean {
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      const candidate: Card = { id: `hint-${rank}-${suit}`, rank, suit };
      if (isValidMeld([first, second, candidate])) return true;
    }
  }
  return false;
}

export function cardPoints(card: Card): number {
  return card.rank === "A" ? 1 : ["J", "Q", "K"].includes(card.rank) ? 10 : Number(card.rank);
}

export function scoreHand(cards: readonly Card[]): number {
  return cards.reduce((total, card) => total + cardPoints(card), 0);
}
