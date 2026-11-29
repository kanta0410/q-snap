import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const PREFIX = 'scrypt';
const DEFAULT_N = 16384;
const DEFAULT_R = 8;
const DEFAULT_P = 1;
const KEYLEN = 32;
const MAX_N = 131072;
const MAXMEM = 64 * 1024 * 1024;

export function hashPassword(password: string): string {
    const salt = randomBytes(16).toString('base64url');
    const hash = scryptSync(password.normalize('NFKC'), salt, KEYLEN, {
        N: DEFAULT_N,
        r: DEFAULT_R,
        p: DEFAULT_P,
        maxmem: MAXMEM,
    }).toString('base64url');
    return `${PREFIX}$${DEFAULT_N}$${DEFAULT_R}$${DEFAULT_P}$${salt}$${hash}`;
}

export function isHashedPassword(stored: string): boolean {
    return stored.startsWith(`${PREFIX}$`);
}

export function safeEqual(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    if (left.length !== right.length) {
        timingSafeEqual(left, left);
        return false;
    }
    return timingSafeEqual(left, right);
}

export function verifyPassword(password: string, stored: string): { ok: boolean; legacy: boolean } {
    if (typeof password !== 'string' || typeof stored !== 'string') return { ok: false, legacy: false };
    if (password.length < 1 || password.length > 200) return { ok: false, legacy: false };

    if (isHashedPassword(stored)) {
        const parts = stored.split('$');
        if (parts.length !== 6) return { ok: false, legacy: false };
        const [, nRaw, rRaw, pRaw, salt, hash] = parts;
        const N = Number(nRaw);
        const r = Number(rRaw);
        const p = Number(pRaw);
        if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return { ok: false, legacy: false };
        if (N < 2 || N > MAX_N || (N & (N - 1)) !== 0) return { ok: false, legacy: false };
        if (r < 1 || r > 16 || p < 1 || p > 4) return { ok: false, legacy: false };
        if (!salt || !hash) return { ok: false, legacy: false };
        let actual: Buffer;
        try {
            actual = scryptSync(password.normalize('NFKC'), salt, KEYLEN, { N, r, p, maxmem: MAXMEM });
        } catch {
            return { ok: false, legacy: false };
        }
        const expected = Buffer.from(hash, 'base64url');
        if (expected.length !== actual.length) return { ok: false, legacy: false };
        return { ok: timingSafeEqual(actual, expected), legacy: false };
    }

    if (stored.length < 1 || stored.length > 200) return { ok: false, legacy: true };
    return { ok: safeEqual(password, stored), legacy: true };
}
