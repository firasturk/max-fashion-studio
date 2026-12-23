import { describe, expect, it } from "vitest";
import {
  LOCK_LIMITS,
  LOCK_WINDOW_MS,
  base32Decode,
  base32Encode,
  codeAt,
  hashBackupCodes,
  lockState,
  matchCode,
  newBackupCodes,
  newSecret,
  otpauthUri,
  spendBackupCode,
  timeStep,
} from "../server/twostep";
import { deviceName } from "../server/auth";

/** The secret of the RFC 6238 test vectors: the ASCII text "12345678901234567890". */
const RFC_SECRET = base32Encode(new TextEncoder().encode("12345678901234567890"));

describe("base32", () => {
  it("matches the RFC 4648 examples and reads its own output back", () => {
    expect(base32Encode(new TextEncoder().encode("foobar"))).toBe("MZXW6YTBOI");
    expect(new TextDecoder().decode(base32Decode("MZXW6YTBOI"))).toBe("foobar");
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    expect([...base32Decode(base32Encode(bytes))]).toEqual([...bytes]);
  });
  it("ignores spaces and letter case, as people type keys", () => {
    expect(new TextDecoder().decode(base32Decode("mzxw 6ytb oi"))).toBe("foobar");
  });
});

describe("verification codes", () => {
  it("gives the codes of the RFC 6238 test vectors", async () => {
    // The RFC lists eight digits; an authenticator app shows the last six.
    expect(await codeAt(RFC_SECRET, timeStep(59_000))).toBe("287082");
    expect(await codeAt(RFC_SECRET, timeStep(1111111109_000))).toBe("081804");
    expect(await codeAt(RFC_SECRET, timeStep(1234567890_000))).toBe("005924");
    expect(await codeAt(RFC_SECRET, timeStep(20000000000_000))).toBe("353130");
  });
  it("accepts the current code and its neighbours, and nothing further away", async () => {
    const at = 1_800_000_000_000;
    const step = timeStep(at);
    expect(await matchCode(RFC_SECRET, await codeAt(RFC_SECRET, step), at)).toBe(step);
    expect(await matchCode(RFC_SECRET, await codeAt(RFC_SECRET, step - 1), at)).toBe(step - 1);
    expect(await matchCode(RFC_SECRET, await codeAt(RFC_SECRET, step + 1), at)).toBe(step + 1);
    expect(await matchCode(RFC_SECRET, await codeAt(RFC_SECRET, step - 3), at)).toBeNull();
  });
  it("reads a code typed with a space and refuses anything that is not six digits", async () => {
    const at = 1_800_000_000_000;
    const code = await codeAt(RFC_SECRET, timeStep(at));
    expect(await matchCode(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, at)).not.toBeNull();
    expect(await matchCode(RFC_SECRET, "12345", at)).toBeNull();
    expect(await matchCode(RFC_SECRET, "abcdef", at)).toBeNull();
  });
  it("never accepts the same code twice", async () => {
    const at = 1_800_000_000_000;
    const step = timeStep(at);
    const code = await codeAt(RFC_SECRET, step);
    expect(await matchCode(RFC_SECRET, code, at, step)).toBeNull();
    expect(await matchCode(RFC_SECRET, code, at, step - 1)).toBe(step);
  });
  it("makes a secret an app can take, and a link that names the studio and the account", () => {
    const secret = newSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const uri = otpauthUri(secret, "a.person@example.com");
    expect(uri).toContain("otpauth://totp/Max%20Fashion%20Studio%3Aa.person%40example.com");
    expect(uri).toContain(`secret=${secret}`);
    expect(uri).toContain("digits=6");
  });
});

describe("backup codes", () => {
  it("come as eight different codes of the form xxxxx-xxxxx", () => {
    const codes = newBackupCodes();
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
  });
  it("work once each, however they are typed", async () => {
    const codes = newBackupCodes();
    const hashes = await hashBackupCodes(codes);
    const left = await spendBackupCode(hashes, codes[2].toUpperCase().replace("-", " "));
    expect(left).toHaveLength(7);
    expect(await spendBackupCode(left!, codes[2])).toBeNull();
    expect(await spendBackupCode(left!, codes[0])).toHaveLength(6);
  });
  it("refuse a code that was never issued", async () => {
    const hashes = await hashBackupCodes(newBackupCodes());
    expect(await spendBackupCode(hashes, "aaaaa-bbbbb")).toBeNull();
    expect(await spendBackupCode(hashes, "123456")).toBeNull();
  });
});

describe("lockouts", () => {
  const now = 2_000_000_000_000;
  const tries = (n: number, ago = 60_000) => Array.from({ length: n }, (_, i) => now - ago - i);
  it("lets a person mistype four times and stops them at the fifth", () => {
    expect(lockState("pair:a@b.c|1.2.3.4", tries(LOCK_LIMITS.pair - 1), now).locked).toBe(false);
    const state = lockState("pair:a@b.c|1.2.3.4", tries(LOCK_LIMITS.pair), now);
    expect(state.locked).toBe(true);
    expect(state.minutes).toBeGreaterThan(0);
    expect(state.minutes).toBeLessThanOrEqual(15);
  });
  it("opens again once the tries are older than the window", () => {
    expect(lockState("pair:a@b.c|1.2.3.4", tries(9, LOCK_WINDOW_MS + 1000), now).locked).toBe(
      false,
    );
  });
  it("gives a whole connection and a whole account more room than one pair", () => {
    expect(lockState("ip:1.2.3.4", tries(LOCK_LIMITS.pair), now).locked).toBe(false);
    expect(lockState("ip:1.2.3.4", tries(LOCK_LIMITS.ip), now).locked).toBe(true);
    expect(lockState("email:a@b.c", tries(LOCK_LIMITS.ip), now).locked).toBe(false);
    expect(lockState("email:a@b.c", tries(LOCK_LIMITS.email), now).locked).toBe(true);
    expect(lockState("code:user-1", tries(LOCK_LIMITS.code), now).locked).toBe(true);
  });
});

describe("naming a browser for the sign-in list", () => {
  it("recognises the common ones", () => {
    expect(
      deviceName(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
      ),
    ).toBe("Chrome on Mac");
    expect(
      deviceName(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      ),
    ).toBe("Safari on iPhone or iPad");
    expect(deviceName("")).toBe("Browser");
  });
});
