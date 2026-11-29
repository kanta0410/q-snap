export const TICKET_MINUTES = 60;
export const TICKET_PRICE_JPY = 4000;

export type CheckoutFacts = {
    paymentStatus: string | null;
    amountTotal: number | null;
    currency: string | null;
    mode: string | null;
    studentId: string | null;
    minutes: number | null;
};

export function minutesToGrant(facts: CheckoutFacts): number | null {
    if (facts.paymentStatus !== 'paid') return null;
    if (facts.mode !== 'payment') return null;
    if (facts.currency !== 'jpy') return null;
    if (facts.amountTotal !== TICKET_PRICE_JPY) return null;
    if (facts.minutes !== TICKET_MINUTES) return null;
    if (!facts.studentId) return null;
    if (facts.studentId.length < 1 || facts.studentId.length > 255) return null;
    if (/[\u0000-\u001f]/.test(facts.studentId)) return null;
    return TICKET_MINUTES;
}

export function factsFromCheckoutSession(session: {
    payment_status?: string | null;
    amount_total?: number | null;
    currency?: string | null;
    mode?: string | null;
    metadata?: { student_id?: string; minutes?: string } | null;
}): CheckoutFacts {
    const raw = session.metadata?.minutes;
    const minutes = raw == null || raw === '' ? null : Number(raw);
    return {
        paymentStatus: session.payment_status ?? null,
        amountTotal: session.amount_total ?? null,
        currency: session.currency ?? null,
        mode: session.mode ?? null,
        studentId: session.metadata?.student_id ?? null,
        minutes: Number.isInteger(minutes) ? minutes : null,
    };
}
