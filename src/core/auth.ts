import { and, desc, eq, lte, ne } from "drizzle-orm";
import { apiKeys, sessions, users, type SlateDb } from "../db/schema.js";
import { timingSafeEqual } from "./logic.js";
import { SlateError } from "./service.js";

export const SESSION_COOKIE_NAME = "wlp_session";
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const ADMIN_USER_ID = "admin";
export const DEFAULT_PBKDF2_ITERATIONS = 50_000;
export const MIN_PBKDF2_ITERATIONS = 10_000;
export const MAX_PBKDF2_ITERATIONS = 100_000;
export const API_KEY_LAST_USED_THROTTLE_MS = 5 * 60 * 1000;
export const SESSION_PRUNE_THROTTLE_MS = 60 * 60 * 1000;
let lastSessionPruneAt = 0;

export function resetSessionPruneThrottle(): void {
  lastSessionPruneAt = 0;
}
const PBKDF2_KEY_BITS = 256;
const SALT_BYTES = 16;
const DUMMY_SALT_HEX = "000102030405060708090a0b0c0d0e0f";
const DUMMY_HASH_HEX = "0".repeat(64);

export interface PasswordCryptoOptions {
  iterations?: number;
  pepper?: string;
}

export function resolvePbkdf2Iterations(raw?: string | number): number {
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_PBKDF2_ITERATIONS;
  }
  const parsed = typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_PBKDF2_ITERATIONS;
  }
  return Math.min(
    MAX_PBKDF2_ITERATIONS,
    Math.max(MIN_PBKDF2_ITERATIONS, Math.trunc(parsed)),
  );
}

export type AuthMethod = "session" | "api_key" | "env_token";

export interface AuthResult {
  authenticated: boolean;
  authDisabled: boolean;
  username?: string;
  userId?: string;
  authMethod?: AuthMethod;
  sessionTokenHash?: string;
}

export interface ApiKeyItem {
  id: string;
  name: string;
  keyPrefix: string;
  lastUsedAt: string | null;
  createdAt: string;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function generateRandomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

async function applyPasswordPepper(
  password: string,
  pepper?: string,
): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const passwordBytes = encoder.encode(password);
  if (!pepper) {
    return passwordBytes;
  }
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(pepper),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", hmacKey, passwordBytes);
  return new Uint8Array(mac);
}

async function derivePbkdf2Hex(
  password: string,
  salt: Uint8Array,
  iterations: number,
  pepper?: string,
): Promise<string> {
  const inputBytes = await applyPasswordPepper(password, pepper);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    inputBytes.buffer as ArrayBuffer,
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: salt.buffer as ArrayBuffer,
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    PBKDF2_KEY_BITS,
  );
  return bytesToHex(new Uint8Array(derived));
}

export async function hashPassword(
  password: string,
  opts: PasswordCryptoOptions = {},
): Promise<string> {
  const iterations = resolvePbkdf2Iterations(opts.iterations);
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  const saltHex = bytesToHex(salt);
  const hashHex = await derivePbkdf2Hex(password, salt, iterations, opts.pepper);
  return `pbkdf2$${iterations}$${saltHex}$${hashHex}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string,
  opts: PasswordCryptoOptions = {},
): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") {
    return false;
  }
  const iterations = Number.parseInt(parts[1], 10);
  if (!Number.isFinite(iterations) || iterations <= 0 || iterations > 1_000_000) {
    return false;
  }
  const salt = hexToBytes(parts[2]);
  const expectedHex = parts[3];
  if (!salt || !expectedHex) {
    return false;
  }
  const derivedHex = await derivePbkdf2Hex(password, salt, iterations, opts.pepper);
  return timingSafeEqual(derivedHex, expectedHex);
}

export function generateApiKey(): { rawKey: string; keyPrefix: string } {
  const rawKey = `wlp_${generateRandomHex(24)}`;
  const keyPrefix = rawKey.slice(0, 12);
  return { rawKey, keyPrefix };
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function parseCookie(
  cookieHeader: string | undefined,
  name: string,
): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const idx = pair.indexOf("=");
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      const value = pair.slice(idx + 1).trim();
      if (!value) return null;
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return null;
}

export function isHttpsRequest(request: Request, trustProxy = false): boolean {
  if (trustProxy) {
    const forwarded = request.headers.get("x-forwarded-proto");
    if (forwarded) {
      const first = forwarded.split(",")[0]?.trim().toLowerCase();
      if (first === "https") return true;
      if (first === "http") return false;
    }
  }
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function buildSessionCookie(token: string, isHttps: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (isHttps) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearSessionCookie(isHttps: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    "Max-Age=0",
  ];
  if (isHttps) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export class LoginRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxAttempts = 5,
    private readonly windowMs = 15 * 60 * 1000,
    private readonly maxTrackedKeys = 2000,
  ) {}

  private prune(key: string, nowMs: number): number[] {
    const list = this.buckets.get(key);
    if (!list) return [];
    const cutoff = nowMs - this.windowMs;
    const recent = list.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      this.buckets.delete(key);
    } else if (recent.length !== list.length) {
      this.buckets.set(key, recent);
    }
    return recent;
  }

  isBlocked(keys: readonly string[], nowMs = Date.now()): boolean {
    for (const key of keys) {
      const recent = this.prune(key, nowMs);
      if (recent.length >= this.maxAttempts) {
        return true;
      }
    }
    return false;
  }

  recordFailure(keys: readonly string[], nowMs = Date.now()): void {
    if (this.buckets.size >= this.maxTrackedKeys) {
      const cutoff = nowMs - this.windowMs;
      // 1. Evict all expired entries first.
      for (const [k, timestamps] of this.buckets) {
        if (timestamps.every((ts) => ts <= cutoff)) {
          this.buckets.delete(k);
        }
      }
      // 2. If still over capacity, evict oldest non-blocked entries before touching blocked ones.
      if (this.buckets.size >= this.maxTrackedKeys) {
        for (const [k, timestamps] of this.buckets) {
          if (this.buckets.size < this.maxTrackedKeys) break;
          const activeCount = timestamps.reduce(
            (acc, ts) => (ts > cutoff ? acc + 1 : acc),
            0,
          );
          if (activeCount < this.maxAttempts) {
            this.buckets.delete(k);
          }
        }
      }
      // 3. Final fallback if every tracked entry is actively blocked.
      while (this.buckets.size >= this.maxTrackedKeys) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
      }
    }
    for (const key of keys) {
      const recent = this.prune(key, nowMs);
      recent.push(nowMs);
      this.buckets.set(key, recent);
    }
  }

  clear(key: string): void {
    this.buckets.delete(key);
  }
}

export class AuthService {
  private readonly cryptoOpts: PasswordCryptoOptions;

  constructor(
    private readonly db: SlateDb,
    cryptoOpts: PasswordCryptoOptions = {},
  ) {
    this.cryptoOpts = {
      iterations: resolvePbkdf2Iterations(cryptoOpts.iterations),
      pepper: cryptoOpts.pepper,
    };
  }

  async hasUsers(): Promise<boolean> {
    const rows = await this.db.select({ id: users.id }).from(users).limit(1);
    return rows.length > 0;
  }

  private async pruneExpiredSessions(nowMs: number): Promise<void> {
    if (nowMs - lastSessionPruneAt < SESSION_PRUNE_THROTTLE_MS) {
      return;
    }
    const nowIso = new Date(nowMs).toISOString();
    await this.db.delete(sessions).where(lte(sessions.expiresAt, nowIso));
    lastSessionPruneAt = nowMs;
  }

  private async createSession(userId: string): Promise<string> {
    const rawToken = generateRandomHex(32);
    const tokenHash = await sha256Hex(rawToken);
    const now = new Date();
    const expiresAt = new Date(
      now.getTime() + SESSION_TTL_SECONDS * 1000,
    ).toISOString();

    await this.pruneExpiredSessions(now.getTime());

    await this.db.insert(sessions).values({
      id: crypto.randomUUID(),
      userId,
      tokenHash,
      expiresAt,
      createdAt: now.toISOString(),
    });

    return rawToken;
  }

  async setupInitialUser(
    username: string,
    password: string,
  ): Promise<{ username: string; sessionToken: string }> {
    const exists = await this.hasUsers();
    if (exists) {
      throw new SlateError("Initial setup has already been completed", 403);
    }

    const cleanUsername = username.trim();
    const passwordHash = await hashPassword(password, this.cryptoOpts);
    const now = new Date().toISOString();

    try {
      await this.db.insert(users).values({
        id: ADMIN_USER_ID,
        username: cleanUsername,
        passwordHash,
        createdAt: now,
      });
    } catch (err) {
      if (await this.hasUsers()) {
        throw new SlateError("Initial setup has already been completed", 403);
      }
      throw err;
    }

    const sessionToken = await this.createSession(ADMIN_USER_ID);
    return { username: cleanUsername, sessionToken };
  }

  async login(
    username: string,
    password: string,
  ): Promise<{ username: string; sessionToken: string }> {
    const cleanUsername = username.trim();
    const rows = await this.db
      .select()
      .from(users)
      .where(eq(users.username, cleanUsername))
      .limit(1);
    const user = rows[0];
    if (!user) {
      const dummyIterations = resolvePbkdf2Iterations(this.cryptoOpts.iterations);
      const dummyHash = `pbkdf2$${dummyIterations}$${DUMMY_SALT_HEX}$${DUMMY_HASH_HEX}`;
      await verifyPassword(password, dummyHash, this.cryptoOpts);
      throw new SlateError("Invalid username or password", 401);
    }

    const ok = await verifyPassword(password, user.passwordHash, this.cryptoOpts);
    if (!ok) {
      throw new SlateError("Invalid username or password", 401);
    }

    const sessionToken = await this.createSession(user.id);
    return { username: user.username, sessionToken };
  }

  async logoutByCookie(cookieHeader: string | undefined): Promise<void> {
    const rawToken = parseCookie(cookieHeader, SESSION_COOKIE_NAME);
    if (!rawToken) return;
    const tokenHash = await sha256Hex(rawToken);
    await this.db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    keepSessionTokenHash?: string,
  ): Promise<void> {
    const rows = await this.db
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    const user = rows[0];
    if (!user) {
      throw new SlateError("User not found", 404);
    }

    const ok = await verifyPassword(currentPassword, user.passwordHash, this.cryptoOpts);
    if (!ok) {
      throw new SlateError("Current password is incorrect", 400);
    }

    const nextHash = await hashPassword(newPassword, this.cryptoOpts);
    await this.db
      .update(users)
      .set({ passwordHash: nextHash })
      .where(eq(users.id, user.id));

    if (keepSessionTokenHash) {
      await this.db
        .delete(sessions)
        .where(
          and(
            eq(sessions.userId, user.id),
            ne(sessions.tokenHash, keepSessionTokenHash),
          ),
        );
    } else {
      await this.db.delete(sessions).where(eq(sessions.userId, user.id));
    }
  }

  async authenticate(
    authHeader: string | undefined,
    cookieHeader: string | undefined,
    opts: { envToken?: string; authDisabled?: boolean },
  ): Promise<AuthResult> {
    if (opts.authDisabled) {
      return {
        authenticated: true,
        authDisabled: true,
      };
    }

    const trimmedAuth = authHeader?.trim();
    const bearer = extractBearerToken(trimmedAuth);
    if (bearer) {
      const expectedEnvToken = opts.envToken?.trim();
      if (expectedEnvToken && timingSafeEqual(bearer, expectedEnvToken)) {
        return {
          authenticated: true,
          authDisabled: false,
          authMethod: "env_token",
        };
      }

      const keyHash = await sha256Hex(bearer);
      const keyRows = await this.db
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.keyHash, keyHash))
        .limit(1);
      const matchedKey = keyRows[0];
      if (matchedKey) {
        const nowMs = Date.now();
        const prevMs = matchedKey.lastUsedAt
          ? Date.parse(matchedKey.lastUsedAt)
          : Number.NaN;
        if (!Number.isFinite(prevMs) || nowMs - prevMs >= API_KEY_LAST_USED_THROTTLE_MS) {
          const nowIso = new Date(nowMs).toISOString();
          await this.db
            .update(apiKeys)
            .set({ lastUsedAt: nowIso })
            .where(eq(apiKeys.id, matchedKey.id));
        }
        return {
          authenticated: true,
          authDisabled: false,
          authMethod: "api_key",
        };
      }

      // Fail closed when an explicit Bearer credential is invalid rather than
      // silently falling back to a browser session cookie.
      return {
        authenticated: false,
        authDisabled: false,
      };
    }

    if (trimmedAuth) {
      return {
        authenticated: false,
        authDisabled: false,
      };
    }

    const cookieToken = parseCookie(cookieHeader, SESSION_COOKIE_NAME);
    if (cookieToken) {
      const tokenHash = await sha256Hex(cookieToken);
      const sessionRows = await this.db
        .select()
        .from(sessions)
        .where(eq(sessions.tokenHash, tokenHash))
        .limit(1);
      const session = sessionRows[0];
      if (session) {
        const nowIso = new Date().toISOString();
        if (session.expiresAt <= nowIso) {
          await this.db.delete(sessions).where(eq(sessions.id, session.id));
        } else {
          const userRows = await this.db
            .select({ id: users.id, username: users.username })
            .from(users)
            .where(eq(users.id, session.userId))
            .limit(1);
          const user = userRows[0];
          if (user) {
            return {
              authenticated: true,
              authDisabled: false,
              username: user.username,
              userId: user.id,
              authMethod: "session",
              sessionTokenHash: tokenHash,
            };
          }
        }
      }
    }

    return {
      authenticated: false,
      authDisabled: false,
    };
  }

  async listApiKeys(): Promise<ApiKeyItem[]> {
    const rows = await this.db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        lastUsedAt: apiKeys.lastUsedAt,
        createdAt: apiKeys.createdAt,
      })
      .from(apiKeys)
      .orderBy(desc(apiKeys.createdAt));

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      keyPrefix: row.keyPrefix,
      lastUsedAt: row.lastUsedAt ?? null,
      createdAt: row.createdAt,
    }));
  }

  async createApiKey(name: string): Promise<{ key: string; item: ApiKeyItem }> {
    const { rawKey, keyPrefix } = generateApiKey();
    const keyHash = await sha256Hex(rawKey);
    const now = new Date().toISOString();
    const row = {
      id: crypto.randomUUID(),
      name: name.trim(),
      keyPrefix,
      keyHash,
      lastUsedAt: null,
      createdAt: now,
    };

    await this.db.insert(apiKeys).values(row);

    return {
      key: rawKey,
      item: {
        id: row.id,
        name: row.name,
        keyPrefix: row.keyPrefix,
        lastUsedAt: row.lastUsedAt,
        createdAt: row.createdAt,
      },
    };
  }

  async deleteApiKey(id: string): Promise<void> {
    const existing = await this.db
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(eq(apiKeys.id, id))
      .limit(1);
    if (existing.length === 0) {
      throw new SlateError(`API key '${id}' not found`, 404);
    }
    await this.db.delete(apiKeys).where(eq(apiKeys.id, id));
  }
}
