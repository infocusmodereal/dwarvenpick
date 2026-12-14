import { afterEach, expect, it, vi } from 'vitest';
import {
    createQuerySubmission,
    QuerySubmissionUnconfirmedError,
    submitWorkbenchQuery
} from '../workbench/submitQuery';

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const csrf = { headerName: 'X-CSRF', token: 'local-token' };
const submission = () =>
    createQuerySubmission({ sql: 'UPDATE customers SET active = FALSE' }, 'original-actor');

it('uses the same execution key when the original submission response is lost', async () => {
    const requests = vi
        .fn()
        .mockRejectedValueOnce(new TypeError('connection reset'))
        .mockResolvedValueOnce(Response.json({ userId: 'original-actor' }))
        .mockResolvedValueOnce(Response.json({ executionId: 'original', status: 'RUNNING' }));
    vi.stubGlobal('fetch', requests);

    const result = await submitWorkbenchQuery(submission(), csrf, async () => 'Failed');
    expect(result.executionId).toBe('original');

    const posts = requests.mock.calls.filter(([url]) => url === '/api/queries');
    expect(posts).toHaveLength(2);
    expect(posts[0][1].headers['Idempotency-Key']).toMatch(/^[a-f0-9]{32}$/);
    expect(posts[1][1].headers).toEqual(posts[0][1].headers);
    expect(posts[1][1].body).toEqual(posts[0][1].body);
});

it('does not retry a pending submission under a different authenticated user', async () => {
    const requests = vi.fn().mockResolvedValueOnce(Response.json({ userId: 'another-actor' }));
    vi.stubGlobal('fetch', requests);

    await expect(
        submitWorkbenchQuery(submission(), csrf, async () => 'Failed', { retrying: true })
    ).rejects.toMatchObject({ retryable: false });
    expect(requests.mock.calls.map(([url]) => url)).toEqual(['/api/auth/me']);
});

it('keeps the original outcome unknown when a retry after a lost response is rejected', async () => {
    vi.stubGlobal(
        'fetch',
        vi
            .fn()
            .mockRejectedValueOnce(new TypeError('connection reset'))
            .mockResolvedValueOnce(Response.json({ userId: 'original-actor' }))
            .mockResolvedValueOnce(Response.json({ error: 'Access denied' }, { status: 403 }))
    );

    await expect(
        submitWorkbenchQuery(submission(), csrf, async () => 'Failed')
    ).rejects.toBeInstanceOf(QuerySubmissionUnconfirmedError);
});

it('reaches an unconfirmed outcome when submission and account verification hang', async () => {
    vi.useFakeTimers();
    const requests = vi.fn(
        (_url: string, { signal }: RequestInit) =>
            new Promise<Response>((_, reject) =>
                signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
            )
    );
    vi.stubGlobal('fetch', requests);

    const outcome = expect(
        submitWorkbenchQuery(submission(), csrf, async () => 'Failed')
    ).rejects.toBeInstanceOf(QuerySubmissionUnconfirmedError);
    await vi.advanceTimersByTimeAsync(60_000);
    await outcome;
    expect(requests.mock.calls.map(([url]) => url)).toEqual(['/api/queries', '/api/auth/me']);
});
