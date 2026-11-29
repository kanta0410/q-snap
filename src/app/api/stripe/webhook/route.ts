import { NextResponse } from 'next/server';
import Stripe from 'stripe';
import { grantTicketMinutes } from '@/lib/purchases';
import { factsFromCheckoutSession, minutesToGrant } from '@/lib/ticket';
import { StripeSignatureError, verifyStripeEvent } from '@/lib/stripeVerify';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    const key = process.env.STRIPE_SECRET_KEY;
    if (!secret || !key || secret.includes('replace') || key.includes('replace')) {
        return NextResponse.json({ error: 'not_configured' }, { status: 500 });
    }

    const payload = await req.text();
    const signature = req.headers.get('stripe-signature');
    let event: Stripe.Event;
    try {
        event = verifyStripeEvent(new Stripe(key), payload, signature, secret);
    } catch (err) {
        if (err instanceof StripeSignatureError) {
            return NextResponse.json({ error: 'invalid_signature' }, { status: 400 });
        }
        return NextResponse.json({ error: 'invalid_signature' }, { status: 400 });
    }

    if (event.type === 'checkout.session.completed') {
        const checkout = event.data.object;
        const minutes = minutesToGrant(factsFromCheckoutSession(checkout));
        const studentId = checkout.metadata?.student_id;
        if (minutes && studentId) {
            try {
                await grantTicketMinutes({
                    eventId: event.id,
                    studentId,
                    minutes,
                });
            } catch {
                console.error('stripe grant failed', event.id);
                return NextResponse.json({ error: 'grant_failed' }, { status: 500 });
            }
        }
    }

    return NextResponse.json({ received: true });
}
