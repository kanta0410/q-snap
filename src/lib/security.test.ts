import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import Stripe from 'stripe';
import { appBaseUrl } from './appUrl.ts';
import { adminPassphraseOk, assertRole } from './authorize.ts';
import { hashPassword, isHashedPassword, verifyPassword } from './password.ts';
import { postgresSsl } from './pgSsl.ts';
import { SESSION_MAX_AGE_SEC, signSession, verifySessionToken } from './sessionToken.ts';
import { StripeSignatureError, verifyStripeEvent } from './stripeVerify.ts';
import { factsFromCheckoutSession, minutesToGrant, TICKET_MINUTES, TICKET_PRICE_JPY } from './ticket.ts';

const SECRET = 'test-only-session-secret-32chars-min';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function read(rel: string) {
    return readFileSync(path.join(root, rel), 'utf8');
}

test('password hashes do not store the original text', () => {
    const password = 'correct-horse';
    const stored = hashPassword(password);
    assert.equal(isHashedPassword(stored), true);
    assert.equal(stored.includes(password), false);
    assert.equal(verifyPassword(password, stored).ok, true);
    assert.equal(verifyPassword(password, stored).legacy, false);
    assert.equal(verifyPassword('wrong-password', stored).ok, false);
    assert.notEqual(hashPassword(password), stored);
});

test('legacy plaintext passwords still verify and are marked for upgrade', () => {
    const verdict = verifyPassword('old-password', 'old-password');
    assert.equal(verdict.ok, true);
    assert.equal(verdict.legacy, true);
    assert.equal(verifyPassword('old-password', 'other-password').ok, false);
});

test('session tokens reject tampering, expiry, and the wrong secret', () => {
    const now = 1_700_000_000;
    const token = signSession({ id: 'STU-1', role: 'student', exp: now + 60 }, SECRET);
    assert.deepEqual(verifySessionToken(token, SECRET, now), { id: 'STU-1', role: 'student', exp: now + 60 });

    const [body, sig] = token.split('.');
    const flipped = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    flipped.role = 'admin';
    const tampered = `${Buffer.from(JSON.stringify(flipped)).toString('base64url')}.${sig}`;
    assert.equal(verifySessionToken(tampered, SECRET, now), null);
    assert.equal(verifySessionToken(`${body}.${sig.slice(0, -1)}a`, SECRET, now), null);
    assert.equal(verifySessionToken(token, `${SECRET}-other`, now), null);
    assert.equal(verifySessionToken(token, SECRET, now + SESSION_MAX_AGE_SEC), null);
    assert.equal(verifySessionToken(token, 'short', now), null);
    assert.equal(verifySessionToken(token, 'replace-with-a-long-placeholder-secret-value', now), null);
});

test('role checks allow only the matching session', () => {
    const student = { id: 'STU-1', role: 'student' as const };
    assert.equal(assertRole(student, 'student'), student);
    assert.throws(() => assertRole(student, 'admin'), /権限がありません/);
    assert.throws(() => assertRole(null, 'tutor'), /権限がありません/);
});

test('admin passphrase is checked as a server secret', () => {
    assert.equal(adminPassphraseOk('a-long-passphrase', 'a-long-passphrase'), true);
    assert.equal(adminPassphraseOk('a-long-passphrase', 'a-long-otherphrase'), false);
    assert.equal(adminPassphraseOk('short', 'short'), false);
    assert.equal(adminPassphraseOk('replace-with-a-long-admin-passphrase', 'replace-with-a-long-admin-passphrase'), false);
    assert.equal(adminPassphraseOk('whatever', undefined), false);
});

test('usage time is granted only for a paid ticket', () => {
    const paid = {
        paymentStatus: 'paid',
        amountTotal: TICKET_PRICE_JPY,
        currency: 'jpy',
        mode: 'payment',
        studentId: 'STU-1',
        minutes: TICKET_MINUTES,
    };
    assert.equal(minutesToGrant(paid), 60);
    assert.equal(minutesToGrant({ ...paid, paymentStatus: 'unpaid' }), null);
    assert.equal(minutesToGrant({ ...paid, amountTotal: 0 }), null);
    assert.equal(minutesToGrant({ ...paid, currency: 'usd' }), null);
    assert.equal(minutesToGrant({ ...paid, minutes: 6000 }), null);
    assert.equal(minutesToGrant({ ...paid, studentId: null }), null);
    assert.equal(factsFromCheckoutSession({
        payment_status: 'paid',
        amount_total: 4000,
        currency: 'jpy',
        mode: 'payment',
        metadata: { student_id: 'STU-1', minutes: '60' },
    }).minutes, 60);
    assert.equal(factsFromCheckoutSession({ metadata: { minutes: 'nope' } }).minutes, null);
});

test('postgres TLS verification stays on in production', () => {
    assert.deepEqual(postgresSsl({ NODE_ENV: 'production', POSTGRES_SSL_NO_VERIFY: '1', POSTGRES_URL: 'postgres://db.example' }), {
        rejectUnauthorized: true,
    });
    assert.deepEqual(postgresSsl({ NODE_ENV: 'development', POSTGRES_SSL_NO_VERIFY: '1' }), {
        rejectUnauthorized: false,
    });
    assert.equal(postgresSsl({ NODE_ENV: 'development', POSTGRES_URL: 'postgres://localhost/qsnap' }), undefined);
    assert.deepEqual(postgresSsl({ NODE_ENV: 'development', POSTGRES_URL: 'postgres://db.example/qsnap' }), {
        rejectUnauthorized: true,
    });
});

test('app url prefers the configured origin', () => {
    const headers = { get: (name: string) => (name === 'host' ? 'evil.example' : null) };
    assert.equal(appBaseUrl(headers, { NEXT_PUBLIC_APP_URL: 'https://app.example/post' }), 'https://app.example');
    assert.throws(() => appBaseUrl(headers, { NEXT_PUBLIC_APP_URL: 'javascript:alert(1)' }));
    assert.equal(appBaseUrl({ get: (name: string) => (name === 'host' ? 'localhost:3000' : name === 'x-forwarded-proto' ? 'http' : null) }, {}), 'http://localhost:3000');
    assert.throws(() => appBaseUrl(headers, { NODE_ENV: 'production' }));
});

test('stripe webhook helper rejects a bad signature', () => {
    const stripe = new Stripe('sk_test_placeholder');
    const payload = JSON.stringify({ id: 'evt_test', object: 'event', type: 'checkout.session.completed', data: { object: { id: 'cs_test' } } });
    const secret = `whsec_${'a'.repeat(32)}`;
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
    const event = verifyStripeEvent(stripe, payload, header, secret);
    assert.equal(event.id, 'evt_test');
    assert.throws(() => verifyStripeEvent(stripe, payload, header, `whsec_${'b'.repeat(32)}`), StripeSignatureError);
    assert.throws(() => verifyStripeEvent(stripe, payload, null, secret), StripeSignatureError);
    assert.throws(() => verifyStripeEvent(stripe, payload, header, undefined), StripeSignatureError);
});

test('server actions and pages no longer expose the old auth holes', () => {
    const actions = read('src/app/actions.ts');
    const admin = read('src/app/admin/page.tsx');
    const post = read('src/app/post/page.tsx');
    const tutor = read('src/app/tutor/page.tsx');
    const db = read('src/lib/db.ts');
    const init = read('src/lib/initDB.js');
    const webhook = read('src/app/api/stripe/webhook/route.ts');
    const pkg = JSON.parse(read('package.json'));

    assert.equal(actions.includes('NODE_TLS_REJECT_UNAUTHORIZED'), false);
    assert.equal(actions.includes('recordStripePurchase'), false);
    assert.equal(actions.includes('grantTicketMinutes'), false);
    assert.equal(/password FROM qsnap_users/i.test(actions), false);
    assert.match(actions, /SELECT id, grade, remaining_minutes FROM qsnap_users WHERE role = 'student'/);
    assert.equal(admin.includes('PWD:'), false);
    assert.equal(/passwordInput\s*===\s*['"]/.test(admin), false);
    assert.equal(post.includes('recordStripePurchase'), false);
    assert.equal(tutor.includes('prompt('), false);
    assert.equal(db.includes('NODE_TLS_REJECT_UNAUTHORIZED'), false);
    assert.equal(db.includes('rejectUnauthorized'), false);
    assert.equal(init.includes('NODE_TLS_REJECT_UNAUTHORIZED'), false);
    assert.match(init, /if \(production\) return \{ rejectUnauthorized: true \}/);
    const handler = webhook.slice(webhook.indexOf('export async function POST'));
    const verifyAt = handler.indexOf('verifyStripeEvent(');
    const grantAt = handler.indexOf('grantTicketMinutes(');
    assert.ok(verifyAt > 0 && grantAt > verifyAt);
    assert.equal(atLeast(pkg.dependencies.next, '16.4.6'), true);
    assert.equal(atLeast(pkg.devDependencies['eslint-config-next'], '16.4.6'), true);
});

function atLeast(spec: string, min: string) {
    const parse = (value: string) => value.replace(/^[\^~>=\s]+/, '').split('.').map(Number);
    const left = parse(spec);
    const right = parse(min);
    for (let i = 0; i < 3; i += 1) {
        const a = left[i] ?? 0;
        const b = right[i] ?? 0;
        if (a > b) return true;
        if (a < b) return false;
    }
    return true;
}
