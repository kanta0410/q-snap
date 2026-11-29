type HeaderList = { get(name: string): string | null };

export function appBaseUrl(headerList: HeaderList, env: NodeJS.ProcessEnv = process.env): string {
    const configured = env.NEXT_PUBLIC_APP_URL?.trim();
    if (configured) {
        let url: URL;
        try {
            url = new URL(configured);
        } catch {
            throw new Error('サーバー設定が不足しています');
        }
        if (url.protocol !== 'https:' && url.protocol !== 'http:') {
            throw new Error('サーバー設定が不足しています');
        }
        return url.origin;
    }
    if (env.NODE_ENV === 'production') {
        throw new Error('サーバー設定が不足しています');
    }

    const rawHost = headerList.get('x-forwarded-host') || headerList.get('host') || '';
    const host = rawHost.split(',')[0]?.trim() ?? '';
    if (!host || /[\s/\\@]/.test(host)) {
        throw new Error('サーバー設定が不足しています');
    }
    const protoHeader = (headerList.get('x-forwarded-proto') || 'https').split(',')[0]?.trim();
    const proto = protoHeader === 'http' ? 'http' : 'https';
    return `${proto}://${host}`;
}
