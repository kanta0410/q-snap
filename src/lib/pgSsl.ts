export function postgresSsl(env: NodeJS.ProcessEnv = process.env): { rejectUnauthorized: boolean } | undefined {
    const url = env.POSTGRES_URL || '';
    const production = env.NODE_ENV === 'production';
    if (production) {
        return { rejectUnauthorized: true };
    }
    if (env.POSTGRES_SSL_NO_VERIFY === '1') {
        return { rejectUnauthorized: false };
    }
    if (/localhost|127\.0\.0\.1/.test(url)) {
        return undefined;
    }
    return { rejectUnauthorized: true };
}
