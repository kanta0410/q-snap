import type Stripe from 'stripe';

export class StripeSignatureError extends Error {
    constructor() {
        super('署名が無効です');
        this.name = 'StripeSignatureError';
    }
}

export function verifyStripeEvent(
    stripe: Stripe,
    payload: string,
    signature: string | null,
    secret: string | undefined,
): Stripe.Event {
    if (!secret || !signature) throw new StripeSignatureError();
    try {
        return stripe.webhooks.constructEvent(payload, signature, secret);
    } catch {
        throw new StripeSignatureError();
    }
}
