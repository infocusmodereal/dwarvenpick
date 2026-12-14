import { queryStatusPollingIntervalMs, queryStatusPollingMaxAttempts } from './constants';
import { withQueryRequestTimeout } from './queryRequest';
import type { QueryExecutionStatusResponse } from './types';
import { isExecutionStatus, isTerminalExecutionStatus } from './utils';

const consecutiveFailureLimit = 7;
const trackingPausedMessage = 'Automatic tracking paused. Check status to continue tracking.';

type TrackingOptions = {
    executionId: string;
    initialStatus: string;
    readFriendlyError: (response: Response) => Promise<string>;
    onStatus: (status: QueryExecutionStatusResponse, issue?: string) => void;
    onIssue: (message: string) => void;
};

export function trackQueryExecution({
    executionId,
    initialStatus,
    readFriendlyError,
    onStatus,
    onIssue
}: TrackingOptions) {
    let lastStatus = initialStatus;
    let sawTerminalEvent = false;
    let stopped = false;
    let paused = false;
    let checks = 0;
    let consecutiveFailures = 0;
    let lastCheckAt = -Infinity;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;

    function stop() {
        stopped = true;
        clearTimeout(timer);
        request?.abort();
    }

    function schedule(delay: number) {
        clearTimeout(timer);
        timer = setTimeout(() => void check(), delay);
    }

    async function fetchStatus(signal: AbortSignal) {
        const response = await fetch(`/api/queries/${encodeURIComponent(executionId)}`, {
            method: 'GET',
            credentials: 'include',
            signal
        });
        if (!response.ok) throw new Error(await readFriendlyError(response));

        const status = (await response.json()) as QueryExecutionStatusResponse;
        if (status?.executionId !== executionId || !isExecutionStatus(status.status)) {
            throw new Error('The server did not return the requested execution status.');
        }
        if (
            (sawTerminalEvent || isTerminalExecutionStatus(lastStatus)) &&
            !isTerminalExecutionStatus(status.status)
        ) {
            throw new Error('Waiting for the server to confirm the final status.');
        }
        return status;
    }

    async function check() {
        if (stopped || request) return;
        clearTimeout(timer);
        lastCheckAt = Date.now();
        checks += 1;
        const controller = new AbortController();
        request = controller;
        let status;
        let problem = '';
        try {
            status = await withQueryRequestTimeout(fetchStatus, controller.signal);
        } catch (error) {
            problem = error instanceof Error ? error.message : 'Unable to check execution status.';
        } finally {
            request = undefined;
        }
        if (stopped) return;

        if (status && isTerminalExecutionStatus(status.status)) {
            stop();
            onStatus(status);
            return;
        }

        consecutiveFailures = status ? 0 : consecutiveFailures + 1;
        paused ||=
            checks >= queryStatusPollingMaxAttempts ||
            consecutiveFailures >= consecutiveFailureLimit;

        if (status) {
            // A read from a different replica can be behind the last RUNNING response.
            if (!(lastStatus === 'RUNNING' && status.status === 'QUEUED')) {
                lastStatus = status.status;
                onStatus(status, paused ? trackingPausedMessage : undefined);
            } else if (paused) {
                onIssue(trackingPausedMessage);
            }
        } else if (consecutiveFailures >= 3 || paused) {
            onIssue(paused ? `${problem} ${trackingPausedMessage}`.trim() : problem);
        }

        if (!paused) {
            const interval =
                consecutiveFailures < 3
                    ? queryStatusPollingIntervalMs
                    : Math.min(
                          15_000,
                          queryStatusPollingIntervalMs * 2 ** (consecutiveFailures - 1)
                      );
            schedule(interval);
        }
    }

    function wake() {
        if (stopped || request) return;
        // Reconnect notifications are hints. Coalesce them with an in-progress or recent check.
        const delay = lastCheckAt + queryStatusPollingIntervalMs - Date.now();
        if (delay > 0) schedule(delay);
        else void check();
    }

    function resume() {
        checks = 0;
        consecutiveFailures = 0;
        paused = false;
        wake();
    }

    function terminalEvent() {
        if (sawTerminalEvent) return;
        sawTerminalEvent = true;
        // An event can arrive after automatic polling has paused or during a stale GET.
        if (paused) resume();
        else wake();
    }

    wake();
    return { stop, wake, resume, terminalEvent };
}
