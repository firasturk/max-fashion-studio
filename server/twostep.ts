/**
 * Two-step verification: time-based one-time codes from an authenticator app (RFC 6238, the
 * scheme Google Authenticator, Microsoft Authenticator and 1Password use), plus one-time backup
 * codes for a lost phone. The pieces here are pure; the routes in auth.ts hold the state.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Base32 (RFC 4648) without padding: the form authenticator apps take a secret in. */
export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Uint8Array {
  const clean = text.toUpperCase().replace(/[^A-Z2-7]/g, "");
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    value = (value << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** A new secret for an authenticator app: 20 random bytes, as the RFC recommends. */
export function newSecret(): string {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)));
}

export const STEP_SECONDS = 30;

export function timeStep(ms: number): number {
  return Math.floor(ms / 1000 / STEP_SECONDS);
}

/** The six-digit code of one 30-second step. */
export async function codeAt(secret: string, step: number): Promise<string> {
  const message = new ArrayBuffer(8);
  const view = new DataView(message);
  view.setUint32(0, Math.floor(step / 2 ** 32));
  view.setUint32(4, step >>> 0);
  const key = await crypto.subtle.importKey(
    "raw",
    base32Decode(secret) as BufferSource,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  const offset = mac[mac.length - 1] & 15;
  const number =
    ((mac[offset] & 127) << 24) |
    (mac[offset + 1] << 16) |
    (mac[offset + 2] << 8) |
    mac[offset + 3];
  return String(number % 1_000_000).padStart(6, "0");
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Checks a typed code against the current step and its two neighbours (a phone's clock may be
 * half a minute off). Returns the step it matched, or null. A step at or before `lastUsed` is
 * refused, so a code that was already accepted cannot be replayed.
 */
export async function matchCode(
  secret: string,
  typed: string,
  nowMs: number,
  lastUsed: number | null = null,
): Promise<number | null> {
  const code = typed.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(code)) return null;
  const current = timeStep(nowMs);
  let matched: number | null = null;
  for (const step of [current - 1, current, current + 1]) {
    // Every candidate is computed and compared, so timing does not show which one matched.
    const ok = sameText(await codeAt(secret, step), code);
    if (ok && (lastUsed === null || step > lastUsed) && matched === null) matched = step;
  }
  return matched;
}

/** The link an authenticator app reads from the QR code. */
export function otpauthUri(secret: string, email: string, issuer = "Max Fashion Studio"): string {
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
}

const CODE_LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";

/** One-time backup codes, written xxxxx-xxxxx, without letters that read alike. */
export function newBackupCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let n = 0; n < count; n++) {
    const bytes = crypto.getRandomValues(new Uint8Array(10));
    const text = [...bytes].map((b) => CODE_LETTERS[b % CODE_LETTERS.length]).join("");
    codes.push(`${text.slice(0, 5)}-${text.slice(5)}`);
  }
  return codes;
}

export function normalizeBackupCode(typed: string): string {
  return typed.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashBackupCodes(codes: string[]): Promise<string[]> {
  return Promise.all(codes.map((c) => sha256Hex(`backup:${normalizeBackupCode(c)}`)));
}

/**
 * Uses up a backup code: returns the hashes that remain when the typed code is one of them, or
 * null when it is not.
 */
export async function spendBackupCode(hashes: string[], typed: string): Promise<string[] | null> {
  const clean = normalizeBackupCode(typed);
  if (clean.length !== 10) return null;
  const hash = await sha256Hex(`backup:${clean}`);
  let found = -1;
  hashes.forEach((h, i) => {
    if (sameText(h, hash) && found < 0) found = i;
  });
  return found < 0 ? null : hashes.filter((_, i) => i !== found);
}

/* Lockouts: how many wrong tries each kind of subject gets inside the window. */
export const LOCK_WINDOW_MS = 15 * 60 * 1000;
export const LOCK_LIMITS = {
  /** One person mistyping on one connection. */
  pair: 5,
  /** One connection trying many accounts. */
  ip: 20,
  /** Many connections trying one account. */
  email: 30,
  /** Wrong verification codes for one account. */
  code: 5,
} as const;
export type LockKind = keyof typeof LOCK_LIMITS;

export function lockKind(subject: string): LockKind {
  const kind = subject.split(":")[0];
  return kind in LOCK_LIMITS ? (kind as LockKind) : "pair";
}

/** Whether a subject with these failure times is locked now, and for how many more minutes. */
export function lockState(
  subject: string,
  failures: number[],
  nowMs: number,
): { locked: boolean; minutes: number } {
  const recent = failures.filter((at) => at > nowMs - LOCK_WINDOW_MS).sort((a, b) => a - b);
  const limit = LOCK_LIMITS[lockKind(subject)];
  if (recent.length < limit) return { locked: false, minutes: 0 };
  // The door opens again once the oldest of the last `limit` failures leaves the window.
  const opens = recent[recent.length - limit] + LOCK_WINDOW_MS;
  return { locked: true, minutes: Math.max(1, Math.ceil((opens - nowMs) / 60_000)) };
}
