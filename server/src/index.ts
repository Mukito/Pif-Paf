import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { config as loadEnv } from "dotenv";
import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";
import { Pool } from "pg";
import { Redis } from "ioredis";
import { createAdapter } from "@socket.io/redis-adapter";
import { Server } from "socket.io";
import { RoomService } from "./RoomHandler.js";
import { authMiddleware, createAuthRouter, type AuthUser, type AuthedRequest } from "./web.js";
import type { ClientToServerEvents, ServerToClientEvents } from "./types.js";

const moduleDir = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: process.env.ENV_FILE ?? resolve(moduleDir, "../../.env") });

const port = Number(process.env.PORT ?? 3001);
const origin = process.env.CLIENT_ORIGIN ?? process.env.RENDER_EXTERNAL_URL ?? "http://localhost:5173";
const secret = process.env.JWT_SECRET ?? "";
if (secret.length < 32) throw new Error("JWT_SECRET precisa ter pelo menos 32 caracteres. Configure o arquivo .env.");
if (!process.env.DATABASE_URL && !process.env.PGHOST) throw new Error("Configure DATABASE_URL ou PGHOST para conectar ao PostgreSQL.");

const pool = new Pool(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL, max: 20, idleTimeoutMillis: 30_000 } : {
  host: process.env.PGHOST ?? "localhost", port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? "pifpaf", password: process.env.PGPASSWORD ?? "pifpaf_dev",
  database: process.env.PGDATABASE ?? "pifpaf", max: 20, idleTimeoutMillis: 30_000,
});
const schemaPath = resolve(moduleDir, "../db/init.sql");
await pool.query(await readFile(schemaPath, "utf8"));

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: { directives: {
  styleSrc: ["'self'", "https://fonts.googleapis.com"],
  fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
} } }));
app.use(cors({ origin: origin.split(",").map((item) => item.trim()), credentials: true }));
app.use(express.json({ limit: "32kb" }));
app.use(cookieParser());
app.use("/api", rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-7", legacyHeaders: false }));
app.get("/api/health", async (_req, res) => {
  try { await pool.query("SELECT 1"); res.json({ status: "ok" }); }
  catch { res.status(503).json({ status: "unavailable" }); }
});
app.use("/api/auth", createAuthRouter(pool, secret));
app.post("/api/rooms/:roomId/invite", authMiddleware(secret), (req, res) => {
  const user = (req as AuthedRequest).authUser!;
  const token = roomService.inviteToken(req.params.roomId!, user.id);
  if (!token) return res.status(404).json({ error: "Sala não encontrada ou convite indisponível." });
  return res.json({ inviteToken: token, expiresInSeconds: 600 });
});
const clientDist = resolve(moduleDir, "../../client/dist");
try {
  await readFile(resolve(clientDist, "index.html"));
  app.use(express.static(clientDist, { index: false, maxAge: "1h", immutable: false }));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/") || req.path.startsWith("/socket.io/")) return next();
    return res.sendFile(resolve(clientDist, "index.html"));
  });
} catch { /* Em desenvolvimento o Vite serve o cliente. */ }
const httpServer = createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
  cors: { origin: origin.split(",").map((item) => item.trim()), credentials: true },
  maxHttpBufferSize: 32 * 1024,
  pingInterval: 25_000,
  pingTimeout: 20_000,
});

let redisPublisher: Redis | null = null;
let redisSubscriber: Redis | null = null;
if (process.env.REDIS_URL) {
  redisPublisher = new Redis(process.env.REDIS_URL, { lazyConnect: true, connectTimeout: 1200, maxRetriesPerRequest: 1, retryStrategy: () => null });
  redisSubscriber = redisPublisher.duplicate({ lazyConnect: true, connectTimeout: 1200, maxRetriesPerRequest: 1, retryStrategy: () => null });
  try {
    await Promise.all([redisPublisher.connect(), redisSubscriber.connect()]);
    io.adapter(createAdapter(redisPublisher, redisSubscriber));
    console.info("Redis pub/sub adapter conectado.");
  } catch (error) {
    console.warn("Redis indisponível; o servidor seguirá em modo de processo único.", error instanceof Error ? error.message : "");
    redisPublisher.disconnect();
    redisSubscriber.disconnect();
    redisPublisher = null;
    redisSubscriber = null;
  }
}

const roomService = new RoomService(io, secret, (room, actorId, eventType, eventData) => {
  void pool.query(
    "INSERT INTO match_events (room_id, sequence, actor_user_id, event_type, event_data) VALUES ($1, $2, $3, $4, $5::jsonb)",
    [room.id, room.auditSequence, actorId, eventType, JSON.stringify(eventData)],
  ).catch((error: unknown) => console.error("Falha ao gravar evento de auditoria:", error));
});

const connectionAttempts = new Map<string, number[]>();
io.use((socket, next) => {
  const address = socket.handshake.address;
  const now = Date.now();
  const attempts = (connectionAttempts.get(address) ?? []).filter((time) => now - time < 60_000);
  if (attempts.length >= 30) return next(new Error("Muitas conexões. Tente novamente em um minuto."));
  attempts.push(now);
  connectionAttempts.set(address, attempts);
  const accessToken = socket.handshake.auth.accessToken;
  if (typeof accessToken !== "string" || accessToken.length > 4096) return next(new Error("Autenticação necessária."));
  try {
    const claims = jwt.verify(accessToken, secret, { issuer: "pif-paf-online", audience: "pif-paf-client" }) as jwt.JwtPayload;
    if (typeof claims.sub !== "string" || typeof claims.nickname !== "string" || typeof claims.email !== "string") return next(new Error("Sessão inválida."));
    (socket.data as { user: AuthUser }).user = { id: claims.sub, nickname: claims.nickname, email: claims.email };
    next();
  } catch { next(new Error("Sessão expirada. Entre novamente.")); }
});

io.on("connection", (socket) => {
  const authSocket = socket as unknown as Parameters<RoomService["register"]>[0];
  roomService.register(authSocket);
  let windowStarted = Date.now();
  let eventCount = 0;
  socket.onAny((event) => {
    if (!["room:create", "room:join", "room:leave", "game:start", "game:reset", "game:draw", "game:discard", "game:forfeit", "chat:send"].includes(event)) return;
    const now = Date.now();
    if (now - windowStarted >= 10_000) { windowStarted = now; eventCount = 0; }
    eventCount += 1;
    if (eventCount > 50) socket.disconnect(true);
  });
  socket.on("disconnect", () => roomService.handleDisconnect(authSocket));
});

httpServer.listen(port, () => console.info(`Pif Paf server pronto na porta ${port}.`));

const close = async () => {
  io.close();
  await pool.end();
  redisPublisher?.disconnect();
  redisSubscriber?.disconnect();
  process.exit(0);
};
process.on("SIGINT", () => void close());
process.on("SIGTERM", () => void close());
