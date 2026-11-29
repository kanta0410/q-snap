import { NextResponse } from 'next/server';
import Stripe from 'stripe';
import { appBaseUrl } from '@/lib/appUrl';
import { readSession } from '@/lib/session';
import { TICKET_MINUTES, TICKET_PRICE_JPY } from '@/lib/ticket';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
    const session = await readSession();
    if (!session || session.role !== 'student') {
        return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    }
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key || key.includes('replace')) {
        return NextResponse.json({ error: 'not_configured' }, { status: 503 });
    }

    let base: string;
    try {
        base = appBaseUrl(req.headers);
    } catch {
        return NextResponse.json({ error: 'not_configured' }, { status: 500 });
    }

    try {
        const stripe = new Stripe(key);
        const checkout = await stripe.checkout.sessions.create({
            payment_method_types: ['card'],
            line_items: [
                {
                    price_data: {
                        currency: 'jpy',
                        product_data: {
                            name: 'Q-Snap 追加学習チケット (1時間分)',
                            description: '無料利用枠を超過した方向けの追加チケットです。',
                        },
                        unit_amount: TICKET_PRICE_JPY,
                    },
                    quantity: 1,
                },
            ],
            mode: 'payment',
            success_url: `${base}/post?checkout=success`,
            cancel_url: `${base}/post?checkout=canceled`,
            client_reference_id: session.id,
            metadata: {
                student_id: session.id,
                minutes: String(TICKET_MINUTES),
            },
        });
        if (!checkout.url || !checkout.url.startsWith('https://checkout.stripe.com/')) {
            return NextResponse.json({ error: 'checkout_failed' }, { status: 500 });
        }
        return NextResponse.json({ url: checkout.url });
    } catch {
        return NextResponse.json({ error: 'checkout_failed' }, { status: 500 });
    }
}
