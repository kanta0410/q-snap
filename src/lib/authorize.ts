import { safeEqual } from './password';

export type Role = 'student' | 'tutor' | 'admin';

export const MIN_ADMIN_PASSPHRASE_LENGTH = 12;

export function assertRole<T extends { role: Role }>(session: T | null, role: Role): T {
    if (!session || session.role !== role) {
        throw new Error('権限がありません');
    }
    return session;
}

export function adminPassphraseOk(input: string, expected: string | undefined): boolean {
    if (typeof input !== 'string' || input.length < 1 || input.length > 200) return false;
    if (!expected || expected.length < MIN_ADMIN_PASSPHRASE_LENGTH) return false;
    if (expected.startsWith('replace-with')) return false;
    return safeEqual(input, expected);
}
