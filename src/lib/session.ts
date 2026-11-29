import { cookies } from 'next/headers';
import type { Role } from './authorize';
import { SESSION_MAX_AGE_SEC, sessionSecretOk, signSession, verifySessionToken, type SessionPayload } from './sessionToken';

export const SESSION_COOKIE = 'qsnap_session';

function cookieOptions(maxAge: number) {
    return {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax' as const,
        path: '/',
        maxAge,
    };
}

export async function writeSession(input: { id: string; role: Role }): Promise<void> {
    const secret = process.env.SESSION_SECRET;
    if (!sessionSecretOk(secret)) {
        throw new Error('サーバー設定が不足しています');
    }
    const exp = Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SEC;
    const token = signSession({ id: input.id, role: input.role, exp }, secret);
    const jar = await cookies();
    jar.set(SESSION_COOKIE, token, cookieOptions(SESSION_MAX_AGE_SEC));
}

export async function readSession(): Promise<SessionPayload | null> {
    const secret = process.env.SESSION_SECRET;
    if (!sessionSecretOk(secret)) return null;
    const jar = await cookies();
    const token = jar.get(SESSION_COOKIE)?.value;
    if (!token) return null;
    return verifySessionToken(token, secret);
}

export async function clearSession(): Promise<void> {
    const jar = await cookies();
    jar.set(SESSION_COOKIE, '', cookieOptions(0));
}
