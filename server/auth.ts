import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import type { Env } from "./env";
import { StudioError } from "./errors";
import { all, first, run, now, uuid } from "./db";
import type { User } from "@shared/types";
import {
  getSetting,
  INVITE_CODE_SETTING,
  openValue,
  REQUIRE_TWO_STEP_SETTING,
  sealValue,
} from "./settings";
import { logEvent } from "./events";
import { notify } from "./notify";
import {
  LOCK_LIMITS,
  LOCK_WINDOW_MS,
  hashBackupCodes,
  lockKind,
  lockState,
  matchCode,
  newBackupCodes,
  newSecret,
  otpauthUri,
  sha256Hex,
  spendBackupCode,
} from "./twostep";

const SESSION_COOKIE = "studio_session";
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000; // 30 days
/** Set after a correct password while the verification code is still owed. */
const STEP_COOKIE = "studio_step";
const STEP_TTL = 10 * 60 * 1000;
/** A browser the person chose to trust: the code is not asked there again for a month. */
const DEVICE_COOKIE = "studio_device";
const DEVICE_TTL = 30 * 24 * 60 * 60 * 1000;
/** The two cookies above are only ever read by the sign-in routes. */
const AUTH_PATH = "/api/auth";
const PBKDF2_ITERATIONS = 100_000; // Cloudflare Workers cap PBKDF2 at 100k iterations

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer | Uint8Array): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    key,
    256,
  );
  return toHex(bits);
}

/** Format: pbkdf2$iterations$saltHex$hashHex */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toHex(salt)}$${hash}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iter, saltHex, hash] = stored.split("$");
  if (scheme !== "pbkdf2" || !iter || !saltHex || !hash) return false;
  const candidate = await pbkdf2(password, fromHex(saltHex), Number(iter));
  return timingSafeEqual(candidate, hash);
}

async function hmac(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(value)));
}

function sessionSecret(env: Env): string {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 16) {
    throw new StudioError("Server is missing SESSION_SECRET. Set it as a secret.", 503);
  }
  return env.SESSION_SECRET;
}

/** Cookie value is `sessionId.signature` so a forged id without the secret is rejected before any query. */
async function signSession(env: Env, id: string): Promise<string> {
  return `${id}.${await hmac(sessionSecret(env), id)}`;
}

async function readSessionId(env: Env, cookie: string | undefined): Promise<string | null> {
  if (!cookie) return null;
  const [id, sig] = cookie.split(".");
  if (!id || !sig) return null;
  const expected = await hmac(sessionSecret(env), id);
  return timingSafeEqual(sig, expected) ? id : null;
}

export async function currentUser(env: Env, cookie: string | undefined): Promise<User | null> {
  const id = await readSessionId(env, cookie);
  if (!id) return null;
  const row = await first<{
    id: string;
    email: string;
    name: string;
    role: string;
    disabled: number;
    expires: number;
    two_step: number;
    required: number | null;
  }>(
    env.DB,
    `SELECT u.id, u.email, u.name, u.role, u.disabled, s.expires,
       u.totp_secret IS NOT NULL AS two_step,
       (SELECT 1 FROM settings WHERE key = '${REQUIRE_TWO_STEP_SETTING}') AS required
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
    id,
  );
  if (!row) return null;
  if (row.expires < now() || row.disabled) {
    await run(env.DB, "DELETE FROM sessions WHERE id = ?", id);
    return null;
  }
  // Cheap activity marker for the admin page (at most once a minute per session).
  void run(
    env.DB,
    "UPDATE users SET last_seen = ? WHERE id = ? AND (last_seen IS NULL OR last_seen < ?)",
    now(),
    row.id,
    now() - 60_000,
  );
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role === "admin" ? "admin" : "member",
    twoStep: !!row.two_step,
    mustSetup: !!row.required && !row.two_step,
  };
}

/** Whether the workspace asks every account for two-step verification. */
export async function twoStepRequired(env: Env): Promise<boolean> {
  return !!(await first(env.DB, "SELECT 1 FROM settings WHERE key = ?", REQUIRE_TWO_STEP_SETTING));
}

/** Invite code: the one saved from the admin page wins over the INVITE_CODE secret. */
export async function currentInviteCode(env: Env): Promise<string | null> {
  const stored = await getSetting(env, INVITE_CODE_SETTING);
  return stored || env.INVITE_CODE || null;
}

/** A valid-looking hash that never matches; keeps login timing uniform for unknown emails. */
const DUMMY_HASH = `pbkdf2$${PBKDF2_ITERATIONS}$${"00".repeat(16)}$${"00".repeat(32)}`;

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(10).max(200),
});

const registration = credentials.extend({
  name: z.string().trim().min(1).max(80),
  invite: z.string().max(200),
});

type Variables = { user: User | null };

export const authRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

authRoutes.get("/me", async (c) => {
  const user = await currentUser(c.env, getCookie(c, SESSION_COOKIE));
  return c.json({ user, registrationOpen: !!(await currentInviteCode(c.env)) });
});

authRoutes.post("/register", async (c) => {
  const inviteCode = await currentInviteCode(c.env);
  if (!inviteCode) throw new StudioError("Registration is disabled on this server.", 403);
  const parsed = registration.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) {
    throw new StudioError(
      "Enter a name, a valid email, a 10+ character password and the invite code.",
    );
  }
  const { email, password, name, invite } = parsed.data;
  const ipSubject = `ip:${clientIp(c)}`;
  await assertOpen(c.env, [ipSubject]);
  if (!timingSafeEqual(invite, inviteCode)) {
    await recordFailure(c, [ipSubject], `a wrong invite code for ${email}`);
    throw new StudioError("Invite code is incorrect.", 403);
  }
  const existing = await first(c.env.DB, "SELECT id FROM users WHERE email = ?", email);
  if (existing) throw new StudioError("An account with this email already exists.", 409);
  const id = uuid();
  const count = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM users");
  const role = (count?.n ?? 0) === 0 ? "admin" : "member";
  await run(
    c.env.DB,
    "INSERT INTO users (id, email, name, password_hash, role, created) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    email,
    name,
    await hashPassword(password),
    role,
    now(),
  );
  await startSession(c, id);
  const mustSetup = await twoStepRequired(c.env);
  return c.json({ user: { id, email, name, role, twoStep: false, mustSetup } });
});

authRoutes.post("/login", async (c) => {
  const parsed = credentials.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throw new StudioError("Enter your email and password.");
  const email = parsed.data.email;
  const ip = clientIp(c);
  const subjects = [`pair:${email}|${ip}`, `ip:${ip}`, `email:${email}`];
  await assertOpen(c.env, subjects);
  const row = await first<{
    id: string;
    email: string;
    name: string;
    role: string;
    disabled: number;
    password_hash: string;
    totp_secret: string | null;
  }>(
    c.env.DB,
    "SELECT id, email, name, role, disabled, password_hash, totp_secret FROM users WHERE email = ?",
    email,
  );
  // Always run one hash so a missing account takes as long as a wrong password.
  const ok = await verifyPassword(parsed.data.password, row?.password_hash ?? DUMMY_HASH);
  if (!row || !ok) {
    await recordFailure(c, subjects, `wrong passwords for ${email}`);
    throw new StudioError("Email or password is incorrect.", 401);
  }
  if (row.disabled) throw new StudioError("This account is disabled. Ask your admin.", 403);
  await clearFailures(c.env, [subjects[0]]);
  // Second wall: the code from the authenticator app, unless this browser was trusted before.
  if (row.totp_secret && !(await deviceTrusted(c, row.id))) {
    const exp = now() + STEP_TTL;
    setCookie(
      c,
      STEP_COOKIE,
      `${row.id}.${exp}.${await hmac(sessionSecret(c.env), `step:${row.id}:${exp}`)}`,
      cookieOptions(c, STEP_TTL, AUTH_PATH),
    );
    return c.json({ step: "code" });
  }
  await startSession(c, row.id);
  return c.json({ user: await signedInUser(c.env, row) });
});

/** The second step of signing in: a code from the authenticator app, or a backup code. */
authRoutes.post("/verify", async (c) => {
  const userId = await readStep(c);
  if (!userId) throw new StudioError("That took too long. Sign in again.", 401);
  const body = z
    .object({ code: z.string().trim().min(6).max(20), trust: z.boolean().optional() })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) throw new StudioError("Enter the 6-digit code from your authenticator app.");
  const subject = `code:${userId}`;
  await assertOpen(c.env, [subject]);
  const row = await first<TwoStepRow>(
    c.env.DB,
    "SELECT id, email, name, role, disabled, totp_secret, totp_last, backup_codes FROM users WHERE id = ?",
    userId,
  );
  if (!row || row.disabled || !row.totp_secret) throw new StudioError("Sign in again.", 401);
  if (!(await acceptCode(c.env, row, body.data.code))) {
    await recordFailure(c, [subject], `wrong verification codes for ${row.email}`);
    throw new StudioError("That code is not right. Check the app and try again.", 401);
  }
  await clearFailures(c.env, [subject]);
  deleteCookie(c, STEP_COOKIE, { path: AUTH_PATH });
  if (body.data.trust) await trustDevice(c, row.id);
  await startSession(c, row.id);
  return c.json({ user: await signedInUser(c.env, row) });
});

authRoutes.post("/logout", async (c) => {
  const id = await readSessionId(c.env, getCookie(c, SESSION_COOKIE));
  if (id) await run(c.env.DB, "DELETE FROM sessions WHERE id = ?", id);
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  deleteCookie(c, STEP_COOKIE, { path: AUTH_PATH });
  return c.json({ ok: true });
});

/* Account security, for the person who is signed in. */

async function requireUser(c: Ctx): Promise<User> {
  const user = await currentUser(c.env, getCookie(c, SESSION_COOKIE));
  if (!user) throw new StudioError("Sign in to use the studio.", 401);
  return user;
}

authRoutes.get("/security", async (c) => {
  const user = await requireUser(c);
  const row = await first<{ backup_codes: string | null }>(
    c.env.DB,
    "SELECT backup_codes FROM users WHERE id = ?",
    user.id,
  );
  const current = await readSessionId(c.env, getCookie(c, SESSION_COOKIE));
  const sessions = await all<{
    id: string;
    created: number;
    ip: string | null;
    agent: string | null;
  }>(
    c.env.DB,
    "SELECT id, created, ip, agent FROM sessions WHERE user_id = ? AND expires > ? ORDER BY created DESC LIMIT 20",
    user.id,
    now(),
  );
  const devices = await first<{ n: number }>(
    c.env.DB,
    "SELECT COUNT(*) AS n FROM trusted_devices WHERE user_id = ? AND expires > ?",
    user.id,
    now(),
  );
  return c.json({
    twoStep: !!user.twoStep,
    required: await twoStepRequired(c.env),
    backupCodesLeft: parseCodes(row?.backup_codes ?? null).length,
    trustedDevices: devices?.n ?? 0,
    sessions: sessions.map((s) => ({
      created: s.created,
      ip: s.ip ?? "",
      device: deviceName(s.agent ?? ""),
      current: s.id === current,
    })),
  });
});

/** Starts turning two-step verification on: a new secret to add to the authenticator app. */
authRoutes.post("/two-step/begin", async (c) => {
  const user = await requireUser(c);
  if (user.twoStep) throw new StudioError("Two-step verification is already on.");
  const secret = newSecret();
  await run(
    c.env.DB,
    "UPDATE users SET totp_pending = ? WHERE id = ?",
    await sealValue(c.env, secret),
    user.id,
  );
  return c.json({ secret, uri: otpauthUri(secret, user.email) });
});

/** Finishes it: the first code from the app proves the secret was added. */
authRoutes.post("/two-step/enable", async (c) => {
  const user = await requireUser(c);
  const body = z
    .object({ code: z.string().trim().min(6).max(12) })
    .safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) throw new StudioError("Enter the 6-digit code from your authenticator app.");
  const subject = `code:${user.id}`;
  await assertOpen(c.env, [subject]);
  const row = await first<{ totp_pending: string | null; totp_secret: string | null }>(
    c.env.DB,
    "SELECT totp_pending, totp_secret FROM users WHERE id = ?",
    user.id,
  );
  if (row?.totp_secret) throw new StudioError("Two-step verification is already on.");
  const secret = row?.totp_pending ? await openValue(c.env, row.totp_pending) : null;
  if (!secret) throw new StudioError("Start again: the setup code has expired.");
  const step = await matchCode(secret, body.data.code, now());
  if (step === null) {
    await recordFailure(c, [subject], `wrong setup codes for ${user.email}`);
    throw new StudioError("That code is not right. Check the app and try again.");
  }
  await clearFailures(c.env, [subject]);
  const codes = newBackupCodes();
  await run(
    c.env.DB,
    "UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_last = ?, backup_codes = ? WHERE id = ?",
    step,
    JSON.stringify(await hashBackupCodes(codes)),
    user.id,
  );
  // Every other open sign-in of this account ends; this browser stays in and is trusted.
  const current = await readSessionId(c.env, getCookie(c, SESSION_COOKIE));
  await run(c.env.DB, "DELETE FROM sessions WHERE user_id = ? AND id != ?", user.id, current);
  await trustDevice(c, user.id);
  await logEvent(c.env, {
    kind: "auth.two-step",
    actor: "user",
    user: user.id,
    data: { on: true },
  });
  return c.json({ backupCodes: codes });
});

const passwordOnly = z.object({ password: z.string().min(1).max(200) });

async function confirmPassword(c: Ctx, user: User): Promise<void> {
  const body = passwordOnly.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) throw new StudioError("Enter your password to confirm.");
  const subject = `pair:${user.email}|${clientIp(c)}`;
  await assertOpen(c.env, [subject]);
  const row = await first<{ password_hash: string }>(
    c.env.DB,
    "SELECT password_hash FROM users WHERE id = ?",
    user.id,
  );
  if (!row || !(await verifyPassword(body.data.password, row.password_hash))) {
    await recordFailure(c, [subject], `wrong passwords for ${user.email}`);
    throw new StudioError("That password is not right.", 401);
  }
}

authRoutes.post("/two-step/disable", async (c) => {
  const user = await requireUser(c);
  if (await twoStepRequired(c.env))
    throw new StudioError("This workspace requires two-step verification, so it stays on.", 403);
  await confirmPassword(c, user);
  await clearTwoStep(c.env, user.id);
  await logEvent(c.env, {
    kind: "auth.two-step",
    actor: "user",
    user: user.id,
    data: { on: false },
  });
  return c.json({ ok: true });
});

/** A fresh set of backup codes; the old ones stop working. */
authRoutes.post("/two-step/backup-codes", async (c) => {
  const user = await requireUser(c);
  if (!user.twoStep) throw new StudioError("Turn two-step verification on first.");
  await confirmPassword(c, user);
  const codes = newBackupCodes();
  await run(
    c.env.DB,
    "UPDATE users SET backup_codes = ? WHERE id = ?",
    JSON.stringify(await hashBackupCodes(codes)),
    user.id,
  );
  return c.json({ backupCodes: codes });
});

/** Signs this account out everywhere else and forgets its trusted browsers. */
authRoutes.post("/sign-out-others", async (c) => {
  const user = await requireUser(c);
  const current = await readSessionId(c.env, getCookie(c, SESSION_COOKIE));
  const ended = await run(
    c.env.DB,
    "DELETE FROM sessions WHERE user_id = ? AND id != ?",
    user.id,
    current,
  );
  await run(c.env.DB, "DELETE FROM trusted_devices WHERE user_id = ?", user.id);
  if (user.twoStep) await trustDevice(c, user.id);
  return c.json({ ok: true, ended });
});

/** Turns two-step verification off for an account and forgets its trusted browsers. */
export async function clearTwoStep(env: Env, userId: string): Promise<void> {
  await run(
    env.DB,
    "UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last = NULL, backup_codes = NULL WHERE id = ?",
    userId,
  );
  await run(env.DB, "DELETE FROM trusted_devices WHERE user_id = ?", userId);
}

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

function cookieOptions(c: Ctx, ttlMs: number, path = "/") {
  return {
    path,
    httpOnly: true,
    sameSite: "Lax" as const,
    secure: new URL(c.req.url).protocol === "https:",
    maxAge: Math.floor(ttlMs / 1000),
  };
}

async function startSession(c: Ctx, userId: string) {
  const id = uuid();
  await run(
    c.env.DB,
    "INSERT INTO sessions (id, user_id, created, expires, ip, agent) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    userId,
    now(),
    now() + SESSION_TTL,
    clientIp(c),
    (c.req.header("user-agent") ?? "").slice(0, 200),
  );
  setCookie(c, SESSION_COOKIE, await signSession(c.env, id), cookieOptions(c, SESSION_TTL));
}

function clientIp(c: Ctx): string {
  return (c.req.header("cf-connecting-ip") ?? "local").slice(0, 60);
}

/** "Chrome on Mac" from a browser's user-agent line; good enough for a person to recognise. */
export function deviceName(agent: string): string {
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /OPR\//.test(agent)
      ? "Opera"
      : /Chrome\//.test(agent)
        ? "Chrome"
        : /Firefox\//.test(agent)
          ? "Firefox"
          : /Safari\//.test(agent)
            ? "Safari"
            : "Browser";
  const system = /iPhone|iPad/.test(agent)
    ? "iPhone or iPad"
    : /Android/.test(agent)
      ? "Android"
      : /Mac OS X/.test(agent)
        ? "Mac"
        : /Windows/.test(agent)
          ? "Windows"
          : /Linux/.test(agent)
            ? "Linux"
            : "";
  return system ? `${browser} on ${system}` : browser;
}

/* Wall one: counting wrong tries. */

async function failureTimes(env: Env, subject: string): Promise<number[]> {
  const rows = await all<{ at: number }>(
    env.DB,
    "SELECT at FROM login_attempts WHERE subject = ? AND at > ?",
    subject,
    now() - LOCK_WINDOW_MS,
  );
  return rows.map((r) => r.at);
}

/** Refuses the request while any of the subjects is locked. */
async function assertOpen(env: Env, subjects: string[]): Promise<void> {
  for (const subject of subjects) {
    const state = lockState(subject, await failureTimes(env, subject), now());
    if (state.locked)
      throw new StudioError(
        `Too many wrong tries. Try again in ${state.minutes} minute${state.minutes === 1 ? "" : "s"}.`,
        429,
      );
  }
}

/** Counts one wrong try against each subject; the try that locks a door is reported once. */
async function recordFailure(c: Ctx, subjects: string[], what: string): Promise<void> {
  const env = c.env;
  for (const subject of subjects) {
    await run(env.DB, "INSERT INTO login_attempts (subject, at) VALUES (?, ?)", subject, now());
    const count = (await failureTimes(env, subject)).length;
    if (count === LOCK_LIMITS[lockKind(subject)]) {
      const ip = clientIp(c);
      await logEvent(env, {
        kind: "auth.locked",
        actor: "engine",
        data: { subject: lockKind(subject), what, ip },
      });
      c.executionCtx.waitUntil(
        notify(
          env,
          "Sign-in locked for 15 minutes",
          `Too many ${what} from ${ip}. The studio stopped accepting tries for 15 minutes. If this was not someone on the team, change that account's password.`,
        ).catch(() => undefined),
      );
    }
  }
  // Old rows are of no use; clearing them here keeps the table small without a scheduled job.
  await run(env.DB, "DELETE FROM login_attempts WHERE at < ?", now() - 24 * 60 * 60 * 1000);
}

async function clearFailures(env: Env, subjects: string[]): Promise<void> {
  for (const subject of subjects)
    await run(env.DB, "DELETE FROM login_attempts WHERE subject = ?", subject);
}

/* Wall two: the verification code and trusted browsers. */

interface TwoStepRow {
  id: string;
  email: string;
  name: string;
  role: string;
  disabled: number;
  totp_secret: string | null;
  totp_last: number | null;
  backup_codes: string | null;
}

function parseCodes(stored: string | null): string[] {
  try {
    const list = JSON.parse(stored ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Accepts a code from the app, or uses up a backup code. */
async function acceptCode(env: Env, row: TwoStepRow, typed: string): Promise<boolean> {
  const secret = row.totp_secret ? await openValue(env, row.totp_secret) : null;
  if (!secret) return false;
  const step = await matchCode(secret, typed, now(), row.totp_last);
  if (step !== null) {
    // Only the first request to claim this step wins, so one code never signs in twice.
    const claimed = await run(
      env.DB,
      "UPDATE users SET totp_last = ? WHERE id = ? AND (totp_last IS NULL OR totp_last < ?)",
      step,
      row.id,
      step,
    );
    return claimed > 0;
  }
  const left = await spendBackupCode(parseCodes(row.backup_codes), typed);
  if (!left) return false;
  const spent = await run(
    env.DB,
    "UPDATE users SET backup_codes = ? WHERE id = ? AND backup_codes = ?",
    JSON.stringify(left),
    row.id,
    row.backup_codes,
  );
  return spent > 0;
}

/** The account a correct password was given for, while its code is still owed. */
async function readStep(c: Ctx): Promise<string | null> {
  const [userId, exp, sig] = (getCookie(c, STEP_COOKIE) ?? "").split(".");
  if (!userId || !exp || !sig || !/^\d+$/.test(exp) || Number(exp) < now()) return null;
  const expected = await hmac(sessionSecret(c.env), `step:${userId}:${exp}`);
  return timingSafeEqual(sig, expected) ? userId : null;
}

async function deviceTrusted(c: Ctx, userId: string): Promise<boolean> {
  const token = getCookie(c, DEVICE_COOKIE);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return false;
  const row = await first<{ id: string }>(
    c.env.DB,
    "SELECT id FROM trusted_devices WHERE id = ? AND user_id = ? AND expires > ?",
    await sha256Hex(`device:${token}`),
    userId,
    now(),
  );
  return !!row;
}

async function trustDevice(c: Ctx, userId: string): Promise<void> {
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  await run(
    c.env.DB,
    "INSERT INTO trusted_devices (id, user_id, label, created, expires) VALUES (?, ?, ?, ?, ?)",
    await sha256Hex(`device:${token}`),
    userId,
    deviceName(c.req.header("user-agent") ?? ""),
    now(),
    now() + DEVICE_TTL,
  );
  await run(c.env.DB, "DELETE FROM trusted_devices WHERE expires < ?", now());
  setCookie(c, DEVICE_COOKIE, token, cookieOptions(c, DEVICE_TTL, AUTH_PATH));
}

async function signedInUser(
  env: Env,
  row: { id: string; email: string; name: string; role: string; totp_secret: string | null },
): Promise<User> {
  const twoStep = !!row.totp_secret;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role === "admin" ? "admin" : "member",
    twoStep,
    mustSetup: !twoStep && (await twoStepRequired(env)),
  };
}

export { SESSION_COOKIE };
