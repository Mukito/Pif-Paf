import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import type { Request, Response, NextFunction } from "express";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";
import type { Pool } from "pg";
import { z } from "zod";

export type AuthUser = { id: string; nickname: string; email: string };
export type AuthedRequest = Request & { authUser?: AuthUser };
const credentials = z.object({ email: z.string().trim().email().max(254), password: z.string().min(10).max(72) });
const registerInput = credentials.extend({ nickname: z.string().trim().min(2).max(24) });
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export function createAuthRouter(pool: Pool, secret: string): Router {
  const router = Router();
  const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false });

  router.post("/register", authLimiter, async (req: Request, res: Response) => {
    const parsed = registerInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Informe nome, e-mail e senha com pelo menos 10 caracteres." });
    const { email, password, nickname } = parsed.data;
    if (Buffer.byteLength(password, "utf8") > 72) return res.status(400).json({ error: "A senha excede o limite permitido." });
    try {
      const id = randomUUID();
      const passwordHash = await bcrypt.hash(password, 12);
      const normalizedEmail = email.toLowerCase();
      const { rows } = await pool.query<{ id: string; nickname: string; email: string }>(
        "INSERT INTO users (id, nickname, email, password_hash) VALUES ($1, $2, $3, $4) RETURNING id, nickname, email",
        [id, nickname, normalizedEmail, passwordHash],
      );
      return await sendSession(pool, secret, rows[0]!, res);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") return res.status(409).json({ error: "Esse e-mail já está cadastrado." });
      console.error("Registration error:", error);
      return res.status(500).json({ error: "Não foi possível criar sua conta." });
    }
  });

  router.post("/login", authLimiter, async (req: Request, res: Response) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "E-mail ou senha inválidos." });
    try {
      const { rows } = await pool.query<{ id: string; nickname: string; email: string; password_hash: string }>(
        "SELECT id, nickname, email, password_hash FROM users WHERE email = $1",
        [parsed.data.email.toLowerCase()],
      );
      const user = rows[0];
      if (!user || !(await bcrypt.compare(parsed.data.password, user.password_hash))) return res.status(401).json({ error: "E-mail ou senha incorretos." });
      return await sendSession(pool, secret, { id: user.id, nickname: user.nickname, email: user.email }, res);
    } catch (error) {
      console.error("Login error:", error);
      return res.status(500).json({ error: "Não foi possível entrar." });
    }
  });

  router.post("/refresh", async (req: Request, res: Response) => {
    const token = req.cookies?.pif_refresh;
    if (typeof token !== "string" || token.length > 256) return res.status(401).json({ error: "Sessão expirada." });
    try {
      const { rows } = await pool.query<{ id: string; user_id: string; nickname: string; email: string }>(
        `UPDATE refresh_tokens AS rt SET revoked_at = now()
         FROM users AS u
         WHERE rt.token_hash = $1 AND rt.user_id = u.id AND rt.revoked_at IS NULL AND rt.expires_at > now()
         RETURNING rt.id, rt.user_id, u.nickname, u.email`,
        [tokenHash(token)],
      );
      if (!rows[0]) return res.status(401).json({ error: "Sessão expirada." });
      return await sendSession(pool, secret, { id: rows[0].user_id, nickname: rows[0].nickname, email: rows[0].email }, res);
    } catch (error) {
      console.error("Refresh error:", error);
      return res.status(500).json({ error: "Não foi possível renovar a sessão." });
    }
  });

  router.post("/logout", async (req: Request, res: Response) => {
    const token = req.cookies?.pif_refresh;
    if (typeof token === "string") {
      await pool.query("UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [tokenHash(token)]).catch(() => undefined);
    }
    clearRefreshCookie(res);
    return res.status(204).end();
  });

  return router;
}

export function authMiddleware(secret: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const value = req.header("authorization") ?? "";
    if (!value.startsWith("Bearer ")) { res.status(401).json({ error: "Autenticação necessária." }); return; }
    try {
      const claims = jwt.verify(value.slice(7), secret) as jwt.JwtPayload;
      if (typeof claims.sub !== "string" || typeof claims.nickname !== "string" || typeof claims.email !== "string") throw new Error("Invalid claims");
      (req as AuthedRequest).authUser = { id: claims.sub, nickname: claims.nickname, email: claims.email };
      next();
    } catch {
      res.status(401).json({ error: "Sessão inválida ou expirada." });
    }
  };
}

async function sendSession(pool: Pool, secret: string, user: AuthUser, res: Response): Promise<Response> {
  const accessToken = jwt.sign({ nickname: user.nickname, email: user.email }, secret, {
    subject: user.id,
    expiresIn: (process.env.JWT_TTL ?? "12h") as NonNullable<jwt.SignOptions["expiresIn"]>,
    issuer: "pif-paf-online",
    audience: "pif-paf-client",
  });
  const refresh = randomBytes(48).toString("base64url");
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  await pool.query("INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)", [randomUUID(), user.id, tokenHash(refresh), expiresAt]);
  res.cookie("pif_refresh", refresh, {
    httpOnly: true,
    secure: process.env.SECURE_COOKIES === "true" || (process.env.SECURE_COOKIES !== "false" && process.env.NODE_ENV === "production"),
    sameSite: "lax",
    path: "/api/auth",
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });
  return res.json({ accessToken, user: { id: user.id, nickname: user.nickname, email: user.email } });
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie("pif_refresh", { httpOnly: true, secure: process.env.SECURE_COOKIES === "true" || (process.env.SECURE_COOKIES !== "false" && process.env.NODE_ENV === "production"), sameSite: "lax", path: "/api/auth" });
}
