export type Suit = "Copas" | "Ouros" | "Paus" | "Espadas";
export type Rank = "A" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "10" | "J" | "Q" | "K";
export type Card = { id: string; suit: Suit; rank: Rank };
export type RoomMode = "single" | "points";
export type RoomStatus = "waiting" | "playing" | "finished";
export type PublicRoom = {
  id: string;
  name: string;
  ownerId: string;
  isPrivate: boolean;
  maxPlayers: number;
  deckCount: number;
  turnSeconds: number;
  mode: RoomMode;
  players: number;
  status: RoomStatus;
};
export type ChatMessage = { id: string; userId: string; nickname: string; text: string; sentAt: number };
export type PlayerView = {
  id: string;
  name: string;
  handCount: number;
  score: number;
  connected: boolean;
  disconnectedUntil: number | null;
  isSelf: boolean;
};
export type RoomView = {
  room: PublicRoom;
  you: { id: string; hand: Card[] };
  players: PlayerView[];
  topDiscard: Card | null;
  discardCount: number;
  stockCount: number;
  turnPlayerId: string | null;
  phase: "draw" | "discard";
  turnDeadline: number | null;
  winnerId: string | null;
  roundNumber: number;
  winningMelds: Card[][];
  lockedCardId: string | null;
  pifado: boolean;
  chat: ChatMessage[];
};
export type Ack<T extends object = Record<string, unknown>> = (result: ({ ok: true } & T) | { ok: false; error: string }) => void;
export type CreateRoomPayload = {
  name: string;
  maxPlayers: number;
  deckCount: number;
  turnSeconds: number;
  mode: RoomMode;
  password?: string;
};
export type JoinRoomPayload = { roomId: string; password?: string; inviteToken?: string };

export interface ClientToServerEvents {
  "lobby:watch": () => void;
  "room:create": (payload: CreateRoomPayload, ack: Ack<{ roomId: string }>) => void;
  "room:join": (payload: JoinRoomPayload, ack: Ack<{ roomId: string }>) => void;
  "room:leave": (ack: Ack) => void;
  "game:start": (ack: Ack) => void;
  "game:reset": (ack: Ack) => void;
  "game:draw": (payload: { from: "stock" | "discard" }, ack: Ack) => void;
  "game:discard": (payload: { cardId: string; declareWin?: boolean }, ack: Ack) => void;
  "game:forfeit": (ack: Ack) => void;
  "chat:send": (payload: { text: string }, ack: Ack) => void;
}
export interface ServerToClientEvents {
  "lobby:list": (rooms: PublicRoom[]) => void;
  "room:view": (view: RoomView) => void;
  "room:closed": (reason: string) => void;
  "chat:error": (message: string) => void;
}
