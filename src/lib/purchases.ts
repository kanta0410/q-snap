import { pool } from './db';

let ensured: Promise<void> | null = null;

function ensureStripeEventTable(): Promise<void> {
    ensured ??= pool.query(`
        CREATE TABLE IF NOT EXISTS qsnap_stripe_events (
            event_id VARCHAR(255) PRIMARY KEY,
            student_id VARCHAR(255) NOT NULL,
            minutes INT NOT NULL,
            created_at TIMESTAMP DEFAULT NOW()
        )
    `).then(() => undefined).catch((err: unknown) => {
        ensured = null;
        throw err;
    });
    return ensured;
}

export async function grantTicketMinutes(input: {
    eventId: string;
    studentId: string;
    minutes: number;
}): Promise<'granted' | 'duplicate' | 'no_student'> {
    if (!input.eventId || input.eventId.length > 255) {
        throw new Error('不正なイベントです');
    }
    await ensureStripeEventTable();
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const inserted = await client.query(
            `INSERT INTO qsnap_stripe_events (event_id, student_id, minutes)
             VALUES ($1, $2, $3)
             ON CONFLICT (event_id) DO NOTHING
             RETURNING event_id`,
            [input.eventId, input.studentId, input.minutes],
        );
        if ((inserted.rowCount ?? 0) === 0) {
            await client.query('COMMIT');
            return 'duplicate';
        }
        const updated = await client.query(
            `UPDATE qsnap_users
             SET remaining_minutes = remaining_minutes + $1
             WHERE id = $2 AND role = 'student'`,
            [input.minutes, input.studentId],
        );
        if ((updated.rowCount ?? 0) === 0) {
            await client.query('ROLLBACK');
            return 'no_student';
        }
        await client.query('COMMIT');
        return 'granted';
    } catch (err) {
        try {
            await client.query('ROLLBACK');
        } catch {
            // The connection may already be closed.
        }
        throw err;
    } finally {
        client.release();
    }
}
