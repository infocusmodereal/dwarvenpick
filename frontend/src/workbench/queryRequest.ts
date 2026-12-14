const requestTimeoutMs = 10_000;

export async function withQueryRequestTimeout<T>(
    request: (signal: AbortSignal) => Promise<T>,
    parent?: AbortSignal
): Promise<T> {
    parent?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort(parent?.reason);
    parent?.addEventListener('abort', abort, { once: true });
    const deadline = setTimeout(
        () => controller.abort(new Error('The request timed out.')),
        requestTimeoutMs
    );
    try {
        const result = await request(controller.signal);
        controller.signal.throwIfAborted();
        return result;
    } finally {
        clearTimeout(deadline);
        parent?.removeEventListener('abort', abort);
    }
}
