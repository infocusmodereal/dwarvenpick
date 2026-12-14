import { readGovernedQueryError } from './queryPolicyError';
import { withQueryRequestTimeout } from './queryRequest';
import type { CsrfTokenResponse, CurrentUserResponse, QueryExecutionResponse } from './types';

export type QuerySubmission = Readonly<{ key: string; body: string; actorId: string | null }>;

export const createQuerySubmission = (
    payload: object,
    actorId: string | null
): QuerySubmission => ({
    key: Array.from(crypto.getRandomValues(new Uint8Array(16)))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join(''),
    body: JSON.stringify(payload),
    actorId
});

export class QuerySubmissionUnconfirmedError extends Error {
    readonly retryable: boolean;

    constructor(message: string, retryable = true) {
        super(message);
        this.retryable = retryable;
    }
}

const unconfirmedMessage =
    'Check Query History and verify any writes before starting a new execution.';

export async function submitWorkbenchQuery(
    submission: QuerySubmission,
    csrf: CsrfTokenResponse,
    readFriendlyError: (response: Response) => Promise<string>,
    { signal, retrying = false }: { signal?: AbortSignal; retrying?: boolean } = {}
): Promise<QueryExecutionResponse> {
    const options: RequestInit = {
        method: 'POST',
        credentials: 'include',
        headers: {
            'Content-Type': 'application/json',
            [csrf.headerName]: csrf.token,
            'Idempotency-Key': submission.key
        },
        body: submission.body
    };
    const attempt = () =>
        withQueryRequestTimeout(async (requestSignal) => {
            const response = await fetch('/api/queries', { ...options, signal: requestSignal });
            if (!response.ok) {
                const message =
                    response.status === 403
                        ? await readGovernedQueryError(response)
                        : await readFriendlyError(response);
                return { status: response.status, message };
            }
            const execution = (await response.json()) as QueryExecutionResponse;
            if (typeof execution?.executionId !== 'string' || !execution.executionId) {
                throw new Error('Incomplete query submission response.');
            }
            return { execution };
        }, signal);
    const confirmActor = async () => {
        try {
            const current = await withQueryRequestTimeout(async (requestSignal) => {
                const response = await fetch('/api/auth/me', {
                    credentials: 'include',
                    cache: 'no-store',
                    signal: requestSignal
                });
                if (!response.ok) throw new Error('Unable to verify the signed-in account.');
                return (await response.json()) as CurrentUserResponse;
            }, signal);
            if (submission.actorId && current?.userId === submission.actorId) return;
        } catch {
            throw new QuerySubmissionUnconfirmedError(
                `Could not verify the signed-in account. ${unconfirmedMessage}`
            );
        }
        throw new QuerySubmissionUnconfirmedError(
            'The signed-in account changed. Check Query History from the original account.',
            false
        );
    };

    if (retrying) await confirmActor();
    let unconfirmed = retrying;
    const result = await attempt().catch(async () => {
        signal?.throwIfAborted();
        unconfirmed = true;
        await confirmActor();
        return attempt().catch(() => {
            throw new QuerySubmissionUnconfirmedError(
                `Could not confirm submission. ${unconfirmedMessage}`
            );
        });
    });
    if (result.execution) return result.execution;
    const { status, message } = result;
    if (unconfirmed || status >= 500 || [408, 409].includes(status)) {
        throw new QuerySubmissionUnconfirmedError(
            message.includes('Check Query History') ? message : `${message} ${unconfirmedMessage}`,
            status !== 409
        );
    }
    throw new Error(message);
}
