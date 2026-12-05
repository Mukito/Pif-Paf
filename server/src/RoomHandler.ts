import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import type { Server, Socket } from "socket.io";
import { z } from "zod";
import { commitmentForDeck, findMeldPartition, hasTwoMeldsAndOneCardToGo, newDeck, partitionMelds, scoreHand, secureShuffle } from "./GameEngine.js";
import type { Ack, ChatMessage, ClientToServerEvents, CreateRoomPayload, JoinRoomPayload, Player, PublicRoom, Room, RoomView, ServerToClientEvents } from "./types.js";
import type { AuthUser } from "./web.js";

type Io = Server<ClientToServerEvents, ServerToClientEvents>;
type AuthSocket = Socket<ClientToServerEvents, ServerToClientEvents> & { data: { user: AuthUser } };
type AuditWriter = (room: Room, actorId: string | null, eventType: string, eventData: Record<string, unknown>) => void;

const createSchema = z.object({
  name: z.string().trim().min(2).max(32),
  maxPlayers: z.number().int().min(2).max(8),
  deckCount: z.number().int().min(2).max(4),
  turnSeconds: z.union([z.literal(15), z.literal(30), z.literal(60)]),
  mode: z.enum(["single", "points"]),
  password: z.string().max(72).optional(),
});
const joinSchema = z.object({ roomId: z.string().regex(/^[A-F0-9]{8}$/), password: z.string().max(72).optional(), inviteToken: z.string().max(2048).optional() });
const chats = new Map<string, number[]>();
const locks = new Map<string, Promise<void>>();
const reconnectTimers = new Map<string, NodeJS.Timeout>();

export class RoomService {
  private readonly rooms = new Map<string, Room>();
  private readonly userRooms = new Map<string, string>();
  private readonly turnTimeout: number;
  private readonly reconnectGrace: number;

  constructor(private readonly io: Io, private readonly jwtSecret: string, private readonly audit: AuditWriter) {
    this.turnTimeout = Math.max(15, Number(process.env.TURN_TIMEOUT_SECONDS ?? 30));
    this.reconnectGrace = Math.max(15, Number(process.env.RECONNECT_GRACE_SECONDS ?? 45));
  }

  register(socket: AuthSocket): void {
    const user = socket.data.user;
    socket.join(`user:${user.id}`);
    socket.on("lobby:watch", () => this.sendLobby(socket));
    socket.on("room:create", (payload, ack) => void this.create(socket, payload, ack));
    socket.on("room:join", (payload, ack) => void this.join(socket, payload, ack));
    socket.on("room:leave", (ack) => void this.leave(socket, ack));
    socket.on("game:start", (ack) => void this.start(socket, ack));
    socket.on("game:reset", (ack) => void this.reset(socket, ack));
    socket.on("game:draw", (payload, ack) => void this.draw(socket, payload, ack));
    socket.on("game:discard", (payload, ack) => void this.discard(socket, payload, ack));
    socket.on("game:forfeit", (ack) => void this.forfeit(socket, ack));
    socket.on("chat:send", (payload, ack) => this.sendChat(socket, payload, ack));
    this.resume(socket);
  }

  publicRooms(): PublicRoom[] {
    return [...this.rooms.values()]
      .filter((room) => room.status === "waiting")
      .map((room) => this.publicRoom(room))
      .sort((a, b) => Number(a.isPrivate) - Number(b.isPrivate) || a.name.localeCompare(b.name));
  }

  canInvite(roomId: string, userId: string): boolean {
    const room = this.rooms.get(roomId);
    return Boolean(room && room.ownerId === userId && room.status === "waiting");
  }

  inviteToken(roomId: string, userId: string): string | null {
    if (!this.canInvite(roomId, userId)) return null;
    return jwt.sign({ purpose: "room-invite", roomId }, this.jwtSecret, { subject: userId, expiresIn: "10m" });
  }

  private async create(socket: AuthSocket, raw: CreateRoomPayload, ack: Ack<{ roomId: string }>): Promise<void> {
    try {
      const payload = createSchema.parse(raw);
      const user = socket.data.user;
      if (this.userRooms.has(user.id)) return this.reply(ack, { error: "Você já está em uma sala." });
      if (payload.maxPlayers <= 4 && payload.deckCount !== 2) return this.reply(ack, { error: "Salas de até 4 jogadores usam 2 baralhos." });
      if (payload.maxPlayers >= 5 && ![3, 4].includes(payload.deckCount)) return this.reply(ack, { error: "Salas de 5 a 8 jogadores usam 3 ou 4 baralhos." });
      const password = payload.password?.trim() || "";
      if (password && password.length < 4) return this.reply(ack, { error: "A senha da sala precisa ter pelo menos 4 caracteres." });
      const id = this.newRoomId();
      const player = this.newPlayer(user, socket.id);
      const room: Room = {
        id, name: payload.name, ownerId: user.id, isPrivate: Boolean(password),
        passwordHash: password ? await bcrypt.hash(password, 12) : null,
        maxPlayers: payload.maxPlayers, deckCount: payload.deckCount, turnSeconds: payload.turnSeconds,
        mode: payload.mode, status: "waiting", players: [player], stock: [], discard: [], turnIndex: 0,
        phase: "draw", lockedCardId: null, winnerId: null, chat: [], turnDeadline: null, turnTimer: null,
        cleanupTimer: null, auditSequence: 0, shuffleCommitment: null, shuffledDeckOrder: null, roundNumber: 0,
      };
      this.rooms.set(id, room);
      this.userRooms.set(user.id, id);
      await socket.join(id);
      this.writeAudit(room, user.id, "room-created", { name: room.name, maxPlayers: room.maxPlayers, deckCount: room.deckCount, private: room.isPrivate });
      this.emitRoom(room);
      this.broadcastLobby();
      this.reply(ack, { roomId: id });
    } catch (error) { this.fail(ack, error); }
  }

  private async join(socket: AuthSocket, raw: JoinRoomPayload, ack: Ack<{ roomId: string }>): Promise<void> {
    try {
      const payload = joinSchema.parse(raw);
      const user = socket.data.user;
      if (this.userRooms.has(user.id)) return this.reply(ack, { error: "Você já está em uma sala." });
      const room = this.rooms.get(payload.roomId);
      if (!room || room.status !== "waiting") return this.reply(ack, { error: "Essa sala não está disponível." });
      if (room.players.some((player) => player.id === user.id)) return this.reply(ack, { error: "Você já está nessa sala." });
      if (room.players.length >= room.maxPlayers) return this.reply(ack, { error: "Essa sala está cheia." });
      if (room.isPrivate) {
        const validInvite = payload.inviteToken ? this.validInvite(payload.inviteToken, room.id, user.id) : false;
        const validPassword = payload.password && room.passwordHash ? await bcrypt.compare(payload.password, room.passwordHash) : false;
        if (!validInvite && !validPassword) return this.reply(ack, { error: "Senha ou convite inválido." });
      }
      room.players.push(this.newPlayer(user, socket.id));
      this.userRooms.set(user.id, room.id);
      await socket.join(room.id);
      this.writeAudit(room, user.id, "player-joined", {});
      this.emitRoom(room);
      this.broadcastLobby();
      this.reply(ack, { roomId: room.id });
    } catch (error) { this.fail(ack, error); }
  }

  private async leave(socket: AuthSocket, ack: Ack): Promise<void> {
    const roomId = this.userRooms.get(socket.data.user.id);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (!room) return this.reply(ack, { error: "Você não está em uma sala." });
    await this.withLock(room.id, async () => {
      if (room.status === "playing") return this.reply(ack, { error: "A partida está em andamento. Use Sair da partida para desistir." });
      this.removePlayer(room, socket.data.user.id);
      await socket.leave(room.id);
      if (room.players.length === 0) this.closeRoom(room, "Sala encerrada.");
      else {
        if (room.ownerId === socket.data.user.id) room.ownerId = room.players[0]!.id;
        this.writeAudit(room, socket.data.user.id, "player-left", {});
        this.emitRoom(room);
        this.broadcastLobby();
      }
      this.reply(ack, {});
    });
  }

  private async start(socket: AuthSocket, ack: Ack): Promise<void> {
    const room = this.roomFor(socket);
    if (!room) return this.reply(ack, { error: "Você não está em uma sala." });
    await this.withLock(room.id, async () => {
      const nextPointsRound = room.status === "finished" && room.mode === "points";
      if (room.status !== "waiting" && !nextPointsRound) return this.reply(ack, { error: "A partida já começou ou foi encerrada." });
      if (room.ownerId !== socket.data.user.id) return this.reply(ack, { error: "Somente quem criou a sala pode iniciar." });
      if (room.players.length < 2) return this.reply(ack, { error: "São necessários pelo menos 2 jogadores." });
      if (room.players.some((player) => !player.connected)) return this.reply(ack, { error: "Aguarde todos os jogadores se reconectarem antes de iniciar." });
      let deck = secureShuffle(newDeck(room.deckCount));
      room.shuffleCommitment = commitmentForDeck(deck);
      room.shuffledDeckOrder = deck.map((card) => card.id);
      room.roundNumber += 1;
      if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
      room.cleanupTimer = null;
      room.stock = deck;
      room.discard = [];
      room.players.forEach((player) => { player.hand = []; });
      for (let card = 0; card < 9; card += 1) {
        for (const player of room.players) player.hand.push(room.stock.pop()!);
      }
      deck = [];
      room.status = "playing";
      room.turnIndex = 0;
      room.phase = "draw";
      room.winnerId = null;
      room.lockedCardId = null;
      this.writeAudit(room, socket.data.user.id, "game-started", { commitment: room.shuffleCommitment, players: room.players.map((p) => p.id), stockCount: room.stock.length });
      this.armTurn(room);
      this.emitRoom(room);
      this.broadcastLobby();
      this.reply(ack, {});
    });
  }

  private async draw(socket: AuthSocket, payload: { from: "stock" | "discard" }, ack: Ack): Promise<void> {
    const room = this.roomFor(socket);
    if (!room) return this.reply(ack, { error: "Você não está em uma sala." });
    await this.withLock(room.id, async () => {
      const player = this.currentPlayer(room, socket);
      if (!player) return this.reply(ack, { error: "Agora não é a sua vez." });
      if (room.status !== "playing" || room.phase !== "draw") return this.reply(ack, { error: "Você já comprou nesta vez." });
      if (payload?.from === "discard") {
        const card = room.discard.pop();
        if (!card) return this.reply(ack, { error: "A lixeira está vazia." });
        player.hand.push(card);
        room.lockedCardId = card.id;
        this.writeAudit(room, player.id, "draw-discard", { cardId: card.id });
      } else if (payload?.from === "stock") {
        if (room.stock.length === 0) this.recycleDiscard(room);
        const card = room.stock.pop();
        if (!card) {
          if (room.discard.length === 0) {
            this.finishGame(room, null);
            this.emitRoom(room);
            return this.reply(ack, { error: "A rodada terminou sem cartas para compra." });
          }
          return this.reply(ack, { error: "O monte acabou. Pegue a carta visível da lixeira." });
        }
        player.hand.push(card);
        room.lockedCardId = null;
        this.writeAudit(room, player.id, "draw-stock", { cardId: card.id });
      } else return this.reply(ack, { error: "Origem da compra inválida." });
      room.phase = "discard";
      this.emitRoom(room);
      this.reply(ack, {});
    });
  }

  private async reset(socket: AuthSocket, ack: Ack): Promise<void> {
    const room = this.roomFor(socket);
    if (!room) return this.reply(ack, { error: "Você não está em uma sala." });
    await this.withLock(room.id, async () => {
      if (room.ownerId !== socket.data.user.id) return this.reply(ack, { error: "Somente quem criou a sala pode resetar a mesa." });
      const host = room.players.find((player) => player.id === socket.data.user.id);
      if (!host || host.socketId !== socket.id || !host.connected) return this.reply(ack, { error: "Reconecte como host antes de resetar a mesa." });
      if (room.status === "waiting") return this.reply(ack, { error: "A mesa já está aguardando uma partida." });
      const previousStatus = room.status;
      const previousRound = room.roundNumber;
      if (room.turnTimer) clearTimeout(room.turnTimer);
      if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
      room.turnTimer = null;
      room.cleanupTimer = null;
      room.turnDeadline = null;
      room.status = "waiting";
      room.stock = [];
      room.discard = [];
      room.players.forEach((player) => { player.hand = []; player.score = 0; });
      room.turnIndex = 0;
      room.phase = "draw";
      room.lockedCardId = null;
      room.winnerId = null;
      room.roundNumber = 0;
      room.shuffleCommitment = null;
      room.shuffledDeckOrder = null;
      this.writeAudit(room, socket.data.user.id, "room-reset", { previousStatus, previousRound });
      this.emitRoom(room);
      this.broadcastLobby();
      this.reply(ack, {});
    });
  }

  private async discard(socket: AuthSocket, payload: { cardId: string; declareWin?: boolean }, ack: Ack): Promise<void> {
    const room = this.roomFor(socket);
    if (!room) return this.reply(ack, { error: "Você não está em uma sala." });
    await this.withLock(room.id, async () => {
      const player = this.currentPlayer(room, socket);
      if (!player) return this.reply(ack, { error: "Agora não é a sua vez." });
      if (room.status !== "playing" || room.phase !== "discard") return this.reply(ack, { error: "Compre uma carta antes de descartar." });
      if (typeof payload?.cardId !== "string") return this.reply(ack, { error: "Carta inválida." });
      if (payload.cardId === room.lockedCardId) return this.reply(ack, { error: "Você não pode devolver à lixeira a carta que acabou de pegar dela." });
      const index = player.hand.findIndex((card) => card.id === payload.cardId);
      if (index < 0) return this.reply(ack, { error: "Essa carta não está na sua mão." });
      if (player.hand.length !== 10) return this.reply(ack, { error: "Sua mão está em um estado inválido." });
      const winningHand = player.hand.filter((_, cardIndex) => cardIndex !== index);
      if (payload.declareWin && !findMeldPartition(winningHand)) return this.reply(ack, { error: "Essas 9 cartas não formam três jogos válidos." });
      const [discarded] = player.hand.splice(index, 1);
      room.discard.push(discarded!);
      this.writeAudit(room, player.id, payload.declareWin ? "player-won" : "discard", { cardId: discarded!.id });
      room.lockedCardId = null;
      if (payload.declareWin) this.finishGame(room, player.id);
      else this.advanceTurn(room);
      this.emitRoom(room);
      this.reply(ack, {});
    });
  }

  private sendChat(socket: AuthSocket, payload: { text: string }, ack: Ack): void {
    const room = this.roomFor(socket);
    if (!room) return this.reply(ack, { error: "Entre em uma sala para usar o chat." });
    if (room.status === "finished") return this.reply(ack, { error: "O chat desta partida foi encerrado." });
    const now = Date.now();
    const recent = (chats.get(socket.data.user.id) ?? []).filter((time) => now - time < 5000);
    if (recent.length >= 3) return this.reply(ack, { error: "Aguarde antes de enviar outra mensagem." });
    const text = typeof payload?.text === "string"
      ? payload.text.normalize("NFKC").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/[<>]/g, " ").trim().slice(0, 300)
      : "";
    if (!text) return this.reply(ack, { error: "Escreva uma mensagem." });
    if (/\b(?:foda-se|merda|puta|caralho)\b/i.test(text)) return this.reply(ack, { error: "Essa mensagem não pode ser enviada." });
    recent.push(now);
    chats.set(socket.data.user.id, recent);
    const message: ChatMessage = { id: randomBytes(8).toString("hex"), userId: socket.data.user.id, nickname: socket.data.user.nickname, text, sentAt: now };
    room.chat.push(message);
    room.chat = room.chat.slice(-50);
    this.writeAudit(room, socket.data.user.id, "chat", { text });
    this.emitRoom(room);
    this.reply(ack, {});
  }

  private async forfeit(socket: AuthSocket, ack: Ack): Promise<void> {
    const room = this.roomFor(socket);
    if (!room || room.status !== "playing") return this.reply(ack, { error: "Você não está em uma partida." });
    await this.withLock(room.id, async () => {
      const oldTurnIndex = room.turnIndex;
      const removedIndex = room.players.findIndex((player) => player.id === socket.data.user.id);
      if (removedIndex < 0) return this.reply(ack, { error: "Jogador não encontrado." });
      this.removePlayer(room, socket.data.user.id);
      await socket.leave(room.id);
      this.writeAudit(room, socket.data.user.id, "player-forfeited", {});
      if (room.players.length <= 1) {
        const winner = room.players[0];
        if (winner) this.finishGame(room, winner.id);
        else this.closeRoom(room, "Todos os jogadores desistiram.");
      } else {
        if (removedIndex === oldTurnIndex) room.phase = "draw";
        this.armTurn(room);
      }
      this.emitRoom(room);
      this.broadcastLobby();
      this.reply(ack, {});
    });
  }

  private resume(socket: AuthSocket): void {
    const roomId = this.userRooms.get(socket.data.user.id);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    const player = room?.players.find((candidate) => candidate.id === socket.data.user.id);
    if (!room || !player) return;
    const timerKey = `${room.id}:${player.id}`;
    const timer = reconnectTimers.get(timerKey);
    if (timer) clearTimeout(timer);
    reconnectTimers.delete(timerKey);
    player.socketId = socket.id;
    player.connected = true;
    player.disconnectedUntil = null;
    void socket.join(room.id);
    this.writeAudit(room, player.id, "player-reconnected", {});
    this.emitRoom(room);
  }

  private sendLobby(socket: AuthSocket): void {
    socket.emit("lobby:list", this.publicRooms());
  }

  private broadcastLobby(): void {
    this.io.emit("lobby:list", this.publicRooms());
  }

  handleDisconnect(socket: AuthSocket): void {
    const room = this.roomFor(socket);
    const player = room?.players.find((candidate) => candidate.id === socket.data.user.id);
    if (!room || !player || player.socketId !== socket.id) return;
    player.connected = false;
    player.disconnectedUntil = Date.now() + this.reconnectGrace * 1000;
    const timerKey = `${room.id}:${player.id}`;
    const oldTimer = reconnectTimers.get(timerKey);
    if (oldTimer) clearTimeout(oldTimer);
    const timer = setTimeout(() => void this.expireDisconnected(room.id, player.id), this.reconnectGrace * 1000);
    timer.unref?.();
    reconnectTimers.set(timerKey, timer);
    this.writeAudit(room, player.id, "player-disconnected", { graceSeconds: this.reconnectGrace });
    this.emitRoom(room);
  }

  private async expireDisconnected(roomId: string, playerId: string): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room) return;
    await this.withLock(roomId, async () => {
      const player = room.players.find((candidate) => candidate.id === playerId);
      if (!player || player.connected) return;
      reconnectTimers.delete(`${roomId}:${playerId}`);
      if (room.status === "waiting" || room.status === "finished") {
        this.removePlayer(room, playerId);
        this.writeAudit(room, playerId, "player-left-after-disconnect", {});
        if (room.players.length === 0) this.closeRoom(room, "A sala ficou vazia.");
        else { this.emitRoom(room); this.broadcastLobby(); }
        return;
      }
      const oldTurnIndex = room.turnIndex;
      const removedIndex = room.players.indexOf(player);
      this.removePlayer(room, playerId);
      this.writeAudit(room, playerId, "player-forfeited", {});
      if (room.players.length <= 1) {
        const lastPlayer = room.players[0];
        if (lastPlayer) this.finishGame(room, lastPlayer.id);
        else this.closeRoom(room, "Todos os jogadores saíram.");
      } else {
        if (removedIndex < oldTurnIndex) room.turnIndex -= 1;
        if (removedIndex === oldTurnIndex) {
          room.turnIndex %= room.players.length;
          room.phase = "draw";
          room.lockedCardId = null;
        }
        this.armTurn(room);
      }
      this.emitRoom(room);
      this.broadcastLobby();
    });
  }

  private async withLock<T>(roomId: string, operation: () => Promise<T>): Promise<T> {
    const previous = locks.get(roomId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    locks.set(roomId, current);
    await previous;
    try { return await operation(); }
    finally {
      release();
      if (locks.get(roomId) === current) locks.delete(roomId);
    }
  }

  private currentPlayer(room: Room, socket: AuthSocket): Player | undefined {
    const player = room.players[room.turnIndex];
    return player && player.id === socket.data.user.id && player.socketId === socket.id ? player : undefined;
  }

  private roomFor(socket: AuthSocket): Room | undefined {
    const roomId = this.userRooms.get(socket.data.user.id);
    return roomId ? this.rooms.get(roomId) : undefined;
  }

  private newPlayer(user: AuthUser, socketId: string): Player {
    return { id: user.id, name: user.nickname, socketId, hand: [], score: 0, connected: true, disconnectedUntil: null };
  }

  private publicRoom(room: Room): PublicRoom {
    return { id: room.id, name: room.name, ownerId: room.ownerId, isPrivate: room.isPrivate, maxPlayers: room.maxPlayers, deckCount: room.deckCount, turnSeconds: room.turnSeconds, mode: room.mode, players: room.players.length, status: room.status };
  }

  private roomView(room: Room, userId: string): RoomView {
    const you = room.players.find((player) => player.id === userId);
    return {
      room: this.publicRoom(room),
      you: { id: userId, hand: you?.hand.map((card) => ({ ...card })) ?? [] },
      players: room.players.map((player) => ({
        id: player.id, name: player.name, handCount: player.hand.length, score: player.score,
        connected: player.connected, disconnectedUntil: player.disconnectedUntil, isSelf: player.id === userId,
      })),
      topDiscard: room.discard.length ? { ...room.discard[room.discard.length - 1]! } : null,
      discardCount: room.discard.length,
      stockCount: room.stock.length,
      turnPlayerId: room.status === "playing" ? room.players[room.turnIndex]?.id ?? null : null,
      phase: room.phase, turnDeadline: room.turnDeadline, winnerId: room.winnerId,
      roundNumber: room.roundNumber,
      winningMelds: room.status === "finished" && room.winnerId
        ? partitionMelds(room.players.find((player) => player.id === room.winnerId)?.hand ?? [])?.map((meld) => meld.map((card) => ({ ...card }))) ?? []
        : [],
      lockedCardId: you?.id === userId ? room.lockedCardId : null,
      pifado: Boolean(you && room.phase === "draw" && hasTwoMeldsAndOneCardToGo(you.hand)),
      chat: room.chat.map((message) => ({ ...message })),
    };
  }

  private emitRoom(room: Room): void {
    for (const player of room.players) this.io.to(`user:${player.id}`).emit("room:view", this.roomView(room, player.id));
  }

  private armTurn(room: Room): void {
    if (room.turnTimer) clearTimeout(room.turnTimer);
    room.turnTimer = null;
    room.turnDeadline = null;
    if (room.status !== "playing") return;
    const player = room.players[room.turnIndex];
    const seconds = room.turnSeconds || this.turnTimeout;
    room.turnDeadline = Date.now() + seconds * 1000;
    room.turnTimer = setTimeout(() => void this.autoTurn(room.id), seconds * 1000);
    room.turnTimer.unref?.();
  }

  private async autoTurn(roomId: string): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room) return;
    await this.withLock(roomId, async () => {
      if (room.status !== "playing") return;
      const player = room.players[room.turnIndex];
      if (!player) return;
      if (room.phase === "draw") {
        if (room.stock.length === 0) this.recycleDiscard(room);
        const fromDiscard = room.stock.length === 0;
        const drawn = fromDiscard ? room.discard.pop() : room.stock.pop();
        if (!drawn) return this.finishGame(room, null);
        player.hand.push(drawn);
        room.lockedCardId = fromDiscard ? drawn.id : null;
        this.writeAudit(room, player.id, "timeout-draw", { cardId: drawn.id });
      }
      const discardIndex = player.hand.findIndex((card) => card.id !== room.lockedCardId);
      if (discardIndex < 0) return this.finishGame(room, null);
      const [discarded] = player.hand.splice(discardIndex, 1);
      room.discard.push(discarded!);
      if (player.hand.length === 9 && findMeldPartition(player.hand)) {
        this.writeAudit(room, player.id, "timeout-win", { cardId: discarded!.id });
        this.finishGame(room, player.id);
      } else {
        this.writeAudit(room, player.id, "timeout-discard", { cardId: discarded!.id });
        this.advanceTurn(room);
      }
      this.emitRoom(room);
    });
  }

  private advanceTurn(room: Room): void {
    room.turnIndex = (room.turnIndex + 1) % room.players.length;
    room.phase = "draw";
    room.lockedCardId = null;
    this.armTurn(room);
  }

  private recycleDiscard(room: Room): boolean {
    if (room.stock.length > 0 || room.discard.length <= 1) return room.stock.length > 0;
    const top = room.discard.pop()!;
    room.stock = secureShuffle(room.discard);
    room.discard = [top];
    this.writeAudit(room, null, "discard-recycled", { stockCount: room.stock.length, visibleTop: top.id });
    return true;
  }

  private finishGame(room: Room, winnerId: string | null): void {
    room.status = "finished";
    room.winnerId = winnerId;
    room.turnDeadline = null;
    room.lockedCardId = null;
    if (room.turnTimer) clearTimeout(room.turnTimer);
    room.turnTimer = null;
    if (winnerId && room.mode === "points") {
      for (const player of room.players) {
        if (player.id !== winnerId) player.score += scoreHand(player.hand);
      }
    }
    this.writeAudit(room, winnerId, "game-finished", {
      winnerId,
      scores: room.players.map((player) => ({ userId: player.id, score: player.score, handPoints: scoreHand(player.hand) })),
      revealedDeckCommitment: room.shuffleCommitment,
      deckReveal: room.shuffledDeckOrder,
      roundNumber: room.roundNumber,
    });
    room.cleanupTimer = setTimeout(() => this.closeRoom(room, "A sala expirou."), 30 * 60 * 1000);
    room.cleanupTimer.unref?.();
  }

  private removePlayer(room: Room, userId: string): void {
    const index = room.players.findIndex((player) => player.id === userId);
    if (index < 0) return;
    const player = room.players[index]!;
    const timerKey = `${room.id}:${userId}`;
    const timer = reconnectTimers.get(timerKey);
    if (timer) clearTimeout(timer);
    reconnectTimers.delete(timerKey);
    this.userRooms.delete(userId);
    room.players.splice(index, 1);
    if (room.ownerId === userId && room.players[0]) room.ownerId = room.players[0].id;
    if (index < room.turnIndex) room.turnIndex -= 1;
    if (room.turnIndex >= room.players.length) room.turnIndex = 0;
  }

  private closeRoom(room: Room, reason: string): void {
    if (room.turnTimer) clearTimeout(room.turnTimer);
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    for (const player of room.players) {
      this.io.to(`user:${player.id}`).emit("room:closed", reason);
      this.userRooms.delete(player.id);
    }
    this.rooms.delete(room.id);
    this.broadcastLobby();
  }

  private validInvite(token: string, roomId: string, userId: string): boolean {
    try {
      const claim = jwt.verify(token, this.jwtSecret) as jwt.JwtPayload;
      return claim.sub === userId && claim.roomId === roomId && claim.purpose === "room-invite";
    } catch { return false; }
  }

  private writeAudit(room: Room, actorId: string | null, eventType: string, eventData: Record<string, unknown>): void {
    room.auditSequence += 1;
    this.audit(room, actorId, eventType, eventData);
  }

  private newRoomId(): string {
    let id = randomBytes(4).toString("hex").toUpperCase();
    while (this.rooms.has(id)) id = randomBytes(4).toString("hex").toUpperCase();
    return id;
  }

  private reply<T extends object>(ack: Ack<T>, result: T | { error: string }): void {
    if (!ack) return;
    if ("error" in result) ack({ ok: false, error: result.error });
    else ack({ ok: true, ...result } as { ok: true } & T);
  }

  private fail<T extends object>(ack: Ack<T>, error: unknown): void {
    const message = error instanceof z.ZodError ? error.issues[0]?.message ?? "Dados inválidos." : "Não foi possível concluir a ação.";
    this.reply(ack, { error: message });
  }
}
