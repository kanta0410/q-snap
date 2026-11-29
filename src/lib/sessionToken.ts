import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Role } from './authorize';

export const SESSION_MAX_AGE_SEC = 60 * 60 * 12;
export const MIN_SESSION_SECRET_LENGTH = 32;

const ROLES: readonly Role[] = ['student', 'tutor', 'admin'];

export type SessionPayload = {
    id: string;
    role: Role;
    exp: number;
};

export function sessionSecretOk(secret: string | undefined): secret is string {
    if (!secret || secret.length < MIN_SESSION_SECRET_LENGTH) return false;
    if (secret.startsWith('replace-with')) return false;
    return true;
}

export function signSession(payload: SessionPayload, secret: string): string {
    const body = Buffer.from(JSON.stringify({
        id: payload.id,
        role: payload.role,
        exp: payload.exp,
    })).toString('base64url');
    const sig = createHmac('sha256', secret).update(body).digest('base64url');
    return `${body}.${sig}`;
}

export function verifySessionToken(token: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): SessionPayload | null {
    if (!sessionSecretOk(secret)) return null;
    if (typeof token !== 'string') return null;
    const dot = token.indexOf('.');
    if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
    const body = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = createHmac('sha256', secret).update(body).digest('base64url');
    const actual = Buffer.from(sig);
    const expectedBuf = Buffer.from(expected);
    if (actual.length !== expectedBuf.length || !timingSafeEqual(actual, expectedBuf)) return null;

    try {
        const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<SessionPayload>;
        if (!data || typeof data.id !== 'string' || typeof data.role !== 'string' || typeof data.exp !== 'number') return null;
        if (!ROLES.includes(data.role as Role)) return null;
        if (data.id.length < 1 || data.id.length > 255) return null;
        if (!Number.isFinite(data.exp)) return null;
        if (data.exp < nowSec) return null;
        if (data.exp > nowSec + SESSION_MAX_AGE_SEC + 60) return null;
        return { id: data.id, role: data.role as Role, exp: data.exp };
    } catch {
        return null;
    }
}
