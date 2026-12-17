import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { AccountError } from './errors';

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

export const PASSWORD_MIN_LENGTH = 12;
// Bounds KDF input so an oversized body cannot be used as a CPU/memory lever.
export const PASSWORD_MAX_LENGTH = 256;

const LN = 17;
const R = 8;
const P = 1;
const KEY_LEN = 32;
const SALT_LEN = 16;
const MAXMEM = 256 * 1024 * 1024;

export type PasswordPolicyCode = 'PASSWORD_TOO_SHORT' | 'PASSWORD_TOO_LONG' | 'PASSWORD_COMMON' | 'PASSWORD_CONTAINS_EMAIL';

export const PASSWORD_POLICY_MESSAGES: Record<PasswordPolicyCode, string> = {
  PASSWORD_TOO_SHORT: 'Use at least 12 characters.',
  PASSWORD_TOO_LONG: 'Use at most 256 characters.',
  PASSWORD_COMMON: 'That password is too common. Pick something less guessable.',
  PASSWORD_CONTAINS_EMAIL: "Don't include your email name in your password.",
};

let commonList: Set<string> | null = null;
function loadCommon(): Set<string> {
  if (!commonList) {
    const text = fs.readFileSync(new URL('./common-passwords.txt', import.meta.url), 'utf8');
    commonList = new Set(
      text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#')).map((line) => line.toLowerCase()),
    );
  }
  return commonList;
}

export function isCommonPassword(password: string): boolean {
  return loadCommon().has(password.normalize('NFKC').toLowerCase());
}

export function checkPasswordPolicy(password: string, email: string): PasswordPolicyCode | null {
  const length = [...password.normalize('NFKC')].length;
  if (length < PASSWORD_MIN_LENGTH) return 'PASSWORD_TOO_SHORT';
  if (length > PASSWORD_MAX_LENGTH) return 'PASSWORD_TOO_LONG';
  if (isCommonPassword(password)) return 'PASSWORD_COMMON';
  const local = email.split('@')[0]?.toLowerCase() ?? '';
  if (local.length >= 3 && password.normalize('NFKC').toLowerCase().includes(local)) return 'PASSWORD_CONTAINS_EMAIL';
  return null;
}

// Each derivation takes ~128 MiB on the 4-thread libuv pool that file and DNS I/O share. At most KDF_CONCURRENCY run at
// once and a bounded queue waits behind them; beyond that the request is refused, so a flood of unauthenticated
// sign-ins cannot stall the rest of the studio (IN-A04).
export const KDF_CONCURRENCY = 2;
export const KDF_QUEUE_LIMIT = 64;
let kdfActive = 0;
const kdfQueue: (() => void)[] = [];

export class KdfBusyError extends AccountError {
  constructor() {
    super(429, 'RATE_LIMITED', 'The studio is busy. Wait a moment and try again.');
    this.name = 'KdfBusyError';
  }
}

async function withKdfSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (kdfActive >= KDF_CONCURRENCY) {
    if (kdfQueue.length >= KDF_QUEUE_LIMIT) throw new KdfBusyError();
    await new Promise<void>((resolve) => kdfQueue.push(resolve));
  } else {
    kdfActive += 1;
  }
  try {
    return await fn();
  } finally {
    const next = kdfQueue.shift();
    if (next) next(); // hand the slot straight to the next waiter
    else kdfActive -= 1;
  }
}

const derive = (password: string, salt: Buffer, ln: number, r: number, p: number) =>
  withKdfSlot(() => scrypt(password.normalize('NFKC'), salt, KEY_LEN, { N: 2 ** ln, r, p, maxmem: MAXMEM }));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LEN);
  const key = await derive(password, salt, LN, R, P);
  return `scrypt$ln=${LN},r=${R},p=${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

interface ParsedHash { ln: number; r: number; p: number; salt: Buffer; key: Buffer }

function parse(stored: string): ParsedHash | null {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'scrypt') return null;
  const params = /^ln=(\d+),r=(\d+),p=(\d+)$/.exec(parts[1]);
  if (!params) return null;
  const [ln, r, p] = [Number(params[1]), Number(params[2]), Number(params[3])];
  // Bounds stop a tampered row from demanding unbounded memory or CPU.
  if (ln < 14 || ln > 20 || r < 1 || r > 16 || p < 1 || p > 4) return null;
  const salt = Buffer.from(parts[2], 'base64');
  const key = Buffer.from(parts[3], 'base64');
  if (salt.length < SALT_LEN || key.length !== KEY_LEN) return null;
  return { ln, r, p, salt, key };
}

let dummy: Promise<string> | null = null;

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const parsed = stored ? parse(stored) : null;
  if (!parsed) {
    // A dummy derivation keeps unknown-account and SSO-only timing equal to a real verify.
    dummy ??= hashPassword('dummy-password-for-timing');
    const fake = parse(await dummy);
    if (fake) await derive(password, fake.salt, fake.ln, fake.r, fake.p);
    return false;
  }
  try {
    const key = await derive(password, parsed.salt, parsed.ln, parsed.r, parsed.p);
    return timingSafeEqual(key, parsed.key);
  } catch (err) {
    if (err instanceof KdfBusyError) throw err; // busy is not a wrong password: never count it as a failure
    return false;
  }
}

export function needsRehash(stored: string): boolean {
  const parsed = parse(stored);
  return !parsed || parsed.ln !== LN || parsed.r !== R || parsed.p !== P;
}
