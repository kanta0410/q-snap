"use server";

import { pool } from '@/lib/db';
import { adminPassphraseOk, assertRole, type Role } from '@/lib/authorize';
import { hashPassword, verifyPassword } from '@/lib/password';
import { clearSession, readSession, writeSession } from '@/lib/session';
import { sessionSecretOk } from '@/lib/sessionToken';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';

const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;
const MAX_IMAGE = 1_500_000;
const REQUEST_TYPES = new Set(['画像添削', '音声通話', 'ビデオ通話']);
const TUTOR_STATUSES = new Set(['in_progress', 'resolved']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

type UserRow = QueryResultRow & {
    id: string;
    password: string;
    role: string;
    grade: string | null;
    remaining_minutes: number;
    answer_count: number;
};

let dummyHash: string | null = null;

function placeholderHash(): string {
    dummyHash ??= hashPassword('not-a-user-password');
    return dummyHash;
}

function dbCode(err: unknown): string {
    if (typeof err === 'object' && err && 'code' in err) return String((err as { code: unknown }).code);
    return '';
}

async function query<T extends QueryResultRow>(text: string, values: unknown[] = []): Promise<QueryResult<T>> {
    try {
        return await pool.query<T>(text, values);
    } catch (err) {
        console.error('database error', dbCode(err));
        throw new Error('処理に失敗しました');
    }
}

async function authenticate(id: string, pwd: string, role: Role): Promise<UserRow | null> {
    if (typeof id !== 'string' || typeof pwd !== 'string') return null;
    const userId = id.trim();
    if (!userId || userId.length > 255 || !pwd || pwd.length > MAX_PASSWORD) return null;
    if (!sessionSecretOk(process.env.SESSION_SECRET)) {
        console.error('login unavailable: session secret is not configured');
        return null;
    }

    const found = await query<UserRow>(
        `SELECT id, password, role, grade, remaining_minutes, answer_count
         FROM qsnap_users WHERE id = $1 AND role = $2`,
        [userId, role],
    );
    const row = found.rows[0];
    const verdict = verifyPassword(pwd, row?.password ?? placeholderHash());
    if (!row || !verdict.ok) return null;

    if (verdict.legacy) {
        await query(`UPDATE qsnap_users SET password = $1 WHERE id = $2 AND role = $3`, [hashPassword(pwd), row.id, role]);
    }
    return row;
}

function studentView(row: UserRow) {
    return {
        ok: true as const,
        id: row.id,
        grade: row.grade ?? '',
        remaining_minutes: row.remaining_minutes ?? 0,
    };
}

export async function loginStudent(id: string, pwd: string) {
    try {
        const row = await authenticate(id, pwd, 'student');
        if (!row) return { ok: false as const };
        await writeSession({ id: row.id, role: 'student' });
        return studentView(row);
    } catch (err) {
        console.error('login failed', dbCode(err));
        return { ok: false as const };
    }
}

export async function loginTutor(id: string, pwd: string) {
    try {
        const row = await authenticate(id, pwd, 'tutor');
        if (!row) return { ok: false as const };
        await writeSession({ id: row.id, role: 'tutor' });
        return { ok: true as const, id: row.id, answer_count: row.answer_count ?? 0 };
    } catch (err) {
        console.error('login failed', dbCode(err));
        return { ok: false as const };
    }
}

export async function loginAdmin(passphrase: string) {
    const passphraseOk = adminPassphraseOk(passphrase, process.env.ADMIN_PASSPHRASE);
    const secretOk = sessionSecretOk(process.env.SESSION_SECRET);
    if (!secretOk) console.error('admin login unavailable: session secret is not configured');
    if (!passphraseOk || !secretOk) return { ok: false as const };
    try {
        await writeSession({ id: 'admin', role: 'admin' });
        return { ok: true as const };
    } catch (err) {
        console.error('admin login failed', dbCode(err));
        return { ok: false as const };
    }
}

export async function logout() {
    await clearSession();
}

export async function getCurrentSession(): Promise<{ id: string; role: Role } | null> {
    const session = await readSession();
    if (!session) return null;
    return { id: session.id, role: session.role };
}

export async function getStudentProfile() {
    const session = assertRole(await readSession(), 'student');
    const { rows } = await query<{ id: string; grade: string | null; remaining_minutes: number }>(
        `SELECT id, grade, remaining_minutes FROM qsnap_users WHERE id = $1 AND role = 'student'`,
        [session.id],
    );
    const row = rows[0];
    if (!row) throw new Error('ログインが必要です');
    return { id: row.id, grade: row.grade ?? '', remaining_minutes: row.remaining_minutes ?? 0 };
}

export async function getStudentUsageData() {
    const session = assertRole(await readSession(), 'student');
    const { rows } = await query<{ remaining_minutes: number }>(
        `SELECT remaining_minutes FROM qsnap_users WHERE id = $1 AND role = 'student'`,
        [session.id],
    );
    return rows[0]?.remaining_minutes ?? 0;
}

export async function submitQuestion(requestType: string, imageB64: string) {
    const session = assertRole(await readSession(), 'student');
    if (!REQUEST_TYPES.has(requestType)) throw new Error('希望形式が不正です');
    if (typeof imageB64 !== 'string' || imageB64.length < 10 || imageB64.length > MAX_IMAGE || !imageB64.startsWith('data:image/')) {
        throw new Error('画像を確認してください');
    }

    let client: PoolClient | null = null;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const profile = await client.query<{ grade: string | null }>(
            `SELECT grade FROM qsnap_users WHERE id = $1 AND role = 'student'`,
            [session.id],
        );
        const spent = await client.query(
            `UPDATE qsnap_users SET remaining_minutes = remaining_minutes - 15
             WHERE id = $1 AND role = 'student' AND remaining_minutes >= 15`,
            [session.id],
        );
        if ((spent.rowCount ?? 0) === 0) {
            await client.query('ROLLBACK');
            throw new Error('残り時間がありません');
        }
        const inserted = await client.query<{ id: string }>(
            `INSERT INTO qsnap_questions (student_id, student_grade, request_type, image_b64)
             VALUES ($1, $2, $3, $4) RETURNING id`,
            [session.id, profile.rows[0]?.grade ?? '', requestType, imageB64],
        );
        await client.query('COMMIT');
        return { id: inserted.rows[0]?.id ?? null };
    } catch (err) {
        try { await client?.query('ROLLBACK'); } catch { /* already closed */ }
        if (err instanceof Error && err.message === '残り時間がありません') throw err;
        console.error('database error', dbCode(err));
        throw new Error('処理に失敗しました');
    } finally {
        client?.release();
    }
}

export async function fetchMyQuestions() {
    const session = assertRole(await readSession(), 'student');
    const { rows } = await query(
        `SELECT id, student_grade, request_type, status, meeting_url, tutor_reply_text, tutor_reply_image_b64, created_at
         FROM qsnap_questions
         WHERE student_id = $1 AND hide_for_student = false AND created_at >= NOW() - INTERVAL '30 days'
         ORDER BY created_at DESC`,
        [session.id],
    );
    return rows.map((row) => ({
        id: String(row.id),
        status: String(row.status ?? ''),
        request_type: String(row.request_type ?? ''),
        tutor_reply_text: row.tutor_reply_text == null ? null : String(row.tutor_reply_text),
        meeting_url: row.meeting_url == null ? null : String(row.meeting_url),
        tutor_reply_image_b64: row.tutor_reply_image_b64 == null ? null : String(row.tutor_reply_image_b64),
    }));
}

export async function getTutorQuestions() {
    assertRole(await readSession(), 'tutor');
    const { rows } = await query(
        `SELECT id, student_grade, request_type, status, image_b64, meeting_url, tutor_reply_text, tutor_reply_image_b64, created_at
         FROM qsnap_questions
         WHERE hide_for_tutor = false AND created_at >= NOW() - INTERVAL '30 days'
         ORDER BY created_at ASC`,
    );
    return rows.map((row) => ({
        id: String(row.id),
        student_grade: row.student_grade == null ? null : String(row.student_grade),
        request_type: String(row.request_type ?? ''),
        status: String(row.status ?? ''),
        image_b64: row.image_b64 == null ? null : String(row.image_b64),
        meeting_url: row.meeting_url == null ? null : String(row.meeting_url),
    }));
}

export async function updateQuestionStatus(
    id: string,
    status: string,
    options: {
        tutor_reply_text?: string;
        tutor_reply_image_b64?: string | null;
        meeting_url?: string;
    } = {},
) {
    const session = assertRole(await readSession(), 'tutor');
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw new Error('質問が見つかりません');
    if (!TUTOR_STATUSES.has(status)) throw new Error('操作できません');

    const sets = ['status = $2', 'tutor_id = $3'];
    const values: unknown[] = [id, status, session.id];

    if (options.tutor_reply_text != null && options.tutor_reply_text !== '') {
        if (typeof options.tutor_reply_text !== 'string' || options.tutor_reply_text.length > 5000) {
            throw new Error('返信が長すぎます');
        }
        values.push(options.tutor_reply_text);
        sets.push(`tutor_reply_text = $${values.length}`);
    }
    if (options.tutor_reply_image_b64) {
        if (
            typeof options.tutor_reply_image_b64 !== 'string'
            || options.tutor_reply_image_b64.length > MAX_IMAGE
            || !options.tutor_reply_image_b64.startsWith('data:image/')
        ) {
            throw new Error('画像を確認してください');
        }
        values.push(options.tutor_reply_image_b64);
        sets.push(`tutor_reply_image_b64 = $${values.length}`);
    }
    if (options.meeting_url) {
        let parsed: URL;
        try {
            parsed = new URL(options.meeting_url);
        } catch {
            throw new Error('ミーティングURLを確認してください');
        }
        if (parsed.protocol !== 'https:' || options.meeting_url.length > 1000) {
            throw new Error('ミーティングURLを確認してください');
        }
        values.push(options.meeting_url);
        sets.push(`meeting_url = $${values.length}`);
    }

    if (status === 'resolved') {
        sets.push('resolved_at = NOW()');
        const updated = await query<{ id: string; status: string }>(
            `UPDATE qsnap_questions SET ${sets.join(', ')} WHERE id = $1 AND status <> 'resolved' RETURNING id, status`,
            values,
        );
        if ((updated.rowCount ?? 0) > 0) {
            await query(
                `UPDATE qsnap_users SET answer_count = answer_count + 1 WHERE id = $1 AND role = 'tutor'`,
                [session.id],
            );
        }
        return updated.rows[0] ?? null;
    }

    const updated = await query<{ id: string; status: string }>(
        `UPDATE qsnap_questions SET ${sets.join(', ')} WHERE id = $1 RETURNING id, status`,
        values,
    );
    return updated.rows[0] ?? null;
}

export async function registerUser(id: string, pwd: string, role: string, grade: string = '') {
    try {
        assertRole(await readSession(), 'admin');
    } catch {
        return { ok: false as const, message: '権限がありません' };
    }
    if (role !== 'student' && role !== 'tutor') {
        return { ok: false as const, message: '役割が不正です' };
    }
    const userId = typeof id === 'string' ? id.trim() : '';
    if (userId.toLowerCase() === 'admin' || !ID_RE.test(userId)) {
        return { ok: false as const, message: 'IDは半角英数で64文字以内にしてください' };
    }
    if (typeof pwd !== 'string' || pwd.length < MIN_PASSWORD || pwd.length > MAX_PASSWORD) {
        return { ok: false as const, message: 'パスワードは8文字以上にしてください' };
    }
    const safeGrade = role === 'student' && typeof grade === 'string' ? grade.slice(0, 50) : '';
    try {
        await query(
            `INSERT INTO qsnap_users (id, password, role, grade)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (id) DO UPDATE SET password = EXCLUDED.password, role = EXCLUDED.role, grade = EXCLUDED.grade`,
            [userId, hashPassword(pwd), role, safeGrade],
        );
    } catch (err) {
        console.error('register failed', dbCode(err));
        return { ok: false as const, message: '登録に失敗しました' };
    }
    return { ok: true as const };
}

export async function deleteUser(id: string) {
    assertRole(await readSession(), 'admin');
    if (typeof id !== 'string') throw new Error('削除できません');
    const userId = id.trim();
    if (userId.length < 1 || userId.length > 255 || /[\u0000-\u001f]/.test(userId)) {
        throw new Error('削除できません');
    }
    await query(`DELETE FROM qsnap_users WHERE id = $1 AND role IN ('student', 'tutor')`, [userId]);
}

export async function getAdminData() {
    assertRole(await readSession(), 'admin');
    const students = await query<{ id: string; grade: string | null; remaining_minutes: number }>(
        `SELECT id, grade, remaining_minutes FROM qsnap_users WHERE role = 'student' ORDER BY id`,
    );
    const tutors = await query<{ id: string; answer_count: number }>(
        `SELECT id, answer_count FROM qsnap_users WHERE role = 'tutor' ORDER BY id`,
    );
    return {
        students: students.rows.map((s) => ({ id: s.id, remaining_minutes: s.remaining_minutes ?? 0 })),
        tutors: tutors.rows.map((t) => ({ id: t.id, answer_count: t.answer_count ?? 0 })),
        registeredStudents: students.rows.map((s) => ({ id: s.id, grade: s.grade ?? '' })),
    };
}
