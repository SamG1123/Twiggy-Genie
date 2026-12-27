import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { db } from "./db.js";
import { AppError } from "./errors.js";
import { CITY_CENTRES, canonicalCity, normalizeAllergens, type Diet } from "./rules.js";

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type User = {
  id: number;
  email: string;
  name: string | null;
  address: string | null;
  city: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number;
};

type UserRow = Omit<User, "allergens"> & { allergens: string; password_hash: string | null };

function toUser(row: UserRow): User {
  const { password_hash: _ph, ...rest } = row;
  return { ...rest, allergens: JSON.parse(row.allergens) };
}

export function getUser(id: number): User | null {
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
  return row ? toUser(row) : null;
}

// scrypt with a random salt, stored as salt:hash
function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(pw, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(pw: string, stored: string) {
  const [salt, hash] = stored.split(":");
  const test = crypto.scryptSync(pw, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return expected.length === test.length && crypto.timingSafeEqual(expected, test);
}

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export function createSession(userId: number): string {
  const token = "tw_" + crypto.randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
    sha256(token), userId, Date.now() + SESSION_TTL_MS,
  );
  return token;
}

export function userFromToken(token: string): User | null {
  const row = db.prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?").get(sha256(token)) as
    | { user_id: number; expires_at: number }
    | undefined;
  if (!row || row.expires_at < Date.now()) return null;
  return getUser(row.user_id);
}

export function revokeToken(token: string) {
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
}

export type ProfileInput = {
  name?: string;
  address?: string;
  city?: string;
  lat?: number;
  lng?: number;
  diet?: Diet;
  allergens?: string[];
  budget?: number;
};

function resolveLocation(input: ProfileInput, fallbackCity?: string) {
  const city = canonicalCity(input.city ?? fallbackCity ?? "");
  if (!city) throw new AppError("bad_city", `We deliver in ${Object.keys(CITY_CENTRES).join(", ")}`);
  const centre = CITY_CENTRES[city.toLowerCase()];
  return { city, lat: input.lat ?? centre.lat, lng: input.lng ?? centre.lng };
}

export function createUser(email: string, password: string | null, input: ProfileInput, isEval = false): User {
  const loc = resolveLocation(input);
  try {
    const res = db
      .prepare(`INSERT INTO users (email, password_hash, name, address, city, lat, lng, diet, allergens, budget, is_eval)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        email.toLowerCase(),
        password ? hashPassword(password) : null,
        input.name ?? null,
        input.address?.trim() || null,
        loc.city, loc.lat, loc.lng,
        input.diet ?? "nonveg",
        JSON.stringify(normalizeAllergens(input.allergens)),
        input.budget ?? 500,
        isEval ? 1 : 0,
      );
    return getUser(Number(res.lastInsertRowid))!;
  } catch (e: any) {
    if (String(e?.message).includes("UNIQUE")) throw new AppError("email_taken", "Email already registered", 409);
    throw e;
  }
}

export function login(email: string, password: string): User {
  const row = db.prepare("SELECT * FROM users WHERE email = ?").get(email.toLowerCase()) as UserRow | undefined;
  if (!row?.password_hash || !verifyPassword(password, row.password_hash)) {
    throw new AppError("bad_credentials", "Wrong email or password", 401);
  }
  return toUser(row);
}

export function updateProfile(user: User, input: ProfileInput): User {
  const loc = input.city || input.lat != null ? resolveLocation(input, user.city) : user;
  db.prepare(`UPDATE users SET name = ?, address = ?, city = ?, lat = ?, lng = ?, diet = ?, allergens = ?, budget = ? WHERE id = ?`).run(
    input.name ?? user.name,
    input.address === undefined ? user.address : input.address.trim() || null,
    loc.city, loc.lat, loc.lng,
    input.diet ?? user.diet,
    JSON.stringify(input.allergens ? normalizeAllergens(input.allergens) : user.allergens),
    input.budget ?? user.budget,
    user.id,
  );
  return getUser(user.id)!;
}

export function bearer(req: Request): string | null {
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer ")) return null;
  return h.slice(7).trim() || null;
}

declare global {
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

export function requireUser(req: Request, res: Response, next: NextFunction) {
  const token = bearer(req);
  const user = token ? userFromToken(token) : null;
  if (!user) {
    res.status(401).set("WWW-Authenticate", "Bearer").json({ error: "unauthorized", message: "Missing or invalid bearer token" });
    return;
  }
  req.user = user;
  next();
}
