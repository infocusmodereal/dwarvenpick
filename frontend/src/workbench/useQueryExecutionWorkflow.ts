import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
    applyQueryExecutionStatus,
    prepareTabForQueryExecution,
    updateExecutionForId
} from './queryExecutionState';
import {
    createQuerySubmission,
    QuerySubmissionUnconfirmedError,
    submitWorkbenchQuery,
    type QuerySubmission
} from './submitQuery';
import { trackQueryExecution } from './trackQueryExecution';
import { withQueryRequestTimeout } from './queryRequest';
import type {
    CsrfTokenResponse,
    QueryRunMode,
    QueryStatusEventResponse,
    WorkspaceTab
} from './types';
import { isTerminalExecutionStatus } from './utils';

type PendingSubmission = {
    submission: QuerySubmission;
    isPlan: boolean;
    controller: AbortController;
    retryable: boolean;
};

type AcceptedExecution = {
    executionId: string;
    tracker: ReturnType<typeof trackQueryExecution>;
    canceling: boolean;
};

type Run = PendingSubmission | AcceptedExecution;

type WorkflowOptions = {
    enabled: boolean;
    actorId: string | null;
    fetchCsrfToken: (signal?: AbortSignal) => Promise<CsrfTokenResponse>;
    loadFirstResultsPage: (tabId: string, executionId: string) => void;
    loadQueryHistory: () => Promise<void>;
    onCancelError: (message: string) => void;
    readFriendlyError: (response: Response) => Promise<string>;
    updateWorkspaceTab: (tabId: string, updater: (tab: WorkspaceTab) => WorkspaceTab) => void;
};

export function useQueryExecutionWorkflow({
    actorId,
    enabled,
    fetchCsrfToken,
    loadFirstResultsPage,
    loadQueryHistory,
    onCancelError,
    readFriendlyError,
    updateWorkspaceTab
}: WorkflowOptions) {
    const runs = useRef(new Map<string, Run>());
    const resultsLoader = useRef(loadFirstResultsPage);
    useLayoutEffect(() => {
        resultsLoader.current = loadFirstResultsPage;
    }, [loadFirstResultsPage]);

    const trackAcceptedRun = useCallback(
        (tabId: string, executionId: string, initialStatus: string) => {
            const updateExecution = (updater: (current: WorkspaceTab) => WorkspaceTab) =>
                updateWorkspaceTab(tabId, (parent) =>
                    updateExecutionForId(parent, executionId, updater)
                );
            const tracker = trackQueryExecution({
                executionId,
                initialStatus,
                readFriendlyError,
                onStatus: (status, issue) => {
                    updateExecution((tab) => ({
                        ...applyQueryExecutionStatus(tab, status),
                        trackingIssue: issue ? { kind: 'status', message: issue } : undefined
                    }));
                    if (!isTerminalExecutionStatus(status.status)) return;

                    runs.current.delete(tabId);
                    void loadQueryHistory();
                    if (status.status === 'SUCCEEDED') {
                        resultsLoader.current(tabId, executionId);
                    }
                },
                onIssue: (message) => {
                    updateExecution((tab) => ({
                        ...tab,
                        trackingIssue: { kind: 'status', message }
                    }));
                }
            });
            runs.current.set(tabId, { executionId, tracker, canceling: false });
        },
        [loadQueryHistory, readFriendlyError, updateWorkspaceTab]
    );

    const submit = useCallback(
        async (tabId: string, pending: PendingSubmission) => {
            const retrying = pending.retryable;
            pending.retryable = false;
            const updateRun = (updater: (current: WorkspaceTab) => WorkspaceTab) =>
                updateWorkspaceTab(tabId, (tab) => {
                    if (!pending.isPlan) return updater(tab);
                    return tab.planExecution
                        ? { ...tab, planExecution: updater(tab.planExecution) }
                        : tab;
                });
            if (retrying) updateRun((tab) => ({ ...tab, trackingIssue: undefined }));

            try {
                const csrf = await withQueryRequestTimeout(
                    fetchCsrfToken,
                    pending.controller.signal
                );
                if (pending.controller.signal.aborted) return;
                const submitted = await submitWorkbenchQuery(
                    pending.submission,
                    csrf,
                    readFriendlyError,
                    { signal: pending.controller.signal, retrying }
                );
                if (runs.current.get(tabId) !== pending) return;

                updateRun((tab) => ({
                    ...tab,
                    executionId: submitted.executionId,
                    executionDatasourceId: submitted.datasourceId,
                    executionStatus: submitted.status ?? '',
                    queryHash: submitted.queryHash ?? '',
                    statusMessage: submitted.writeOutcomeUncertain ? '' : (submitted.message ?? ''),
                    errorMessage: submitted.writeOutcomeUncertain ? (submitted.message ?? '') : '',
                    trackingIssue: undefined
                }));
                trackAcceptedRun(tabId, submitted.executionId, submitted.status ?? '');
            } catch (error) {
                if (runs.current.get(tabId) !== pending) return;

                const message = error instanceof Error ? error.message : 'Failed to submit query.';
                const unconfirmed = error instanceof QuerySubmissionUnconfirmedError;
                if (retrying || unconfirmed) {
                    const retryable = !unconfirmed || error.retryable;
                    pending.retryable = retryable;
                    updateRun((tab) => ({
                        ...tab,
                        trackingIssue: { kind: retryable ? 'submission' : 'history', message }
                    }));
                    return;
                }

                runs.current.delete(tabId);
                updateRun((tab) => ({
                    ...tab,
                    isExecuting: false,
                    errorMessage: message,
                    statusMessage: ''
                }));
            }
        },
        [fetchCsrfToken, readFriendlyError, trackAcceptedRun, updateWorkspaceTab]
    );

    const runQuery = useCallback(
        async (
            tabId: string,
            payload: object,
            mode: QueryRunMode,
            runKind: WorkspaceTab['lastRunKind']
        ) => {
            if (runs.current.has(tabId)) return;
            const isPlan = runKind === 'explain' || runKind === 'analyze';
            const pending = {
                submission: createQuerySubmission(payload, actorId),
                isPlan,
                controller: new AbortController(),
                retryable: false
            };
            runs.current.set(tabId, pending);
            updateWorkspaceTab(tabId, (tab) => {
                const prepared = prepareTabForQueryExecution(tab, mode, runKind);
                return isPlan ? { ...tab, planExecution: prepared } : prepared;
            });
            await submit(tabId, pending);
        },
        [actorId, submit, updateWorkspaceTab]
    );

    const recoverRun = useCallback(
        (tabId: string) => {
            const run = runs.current.get(tabId);
            if (!run) return;
            if ('executionId' in run) run.tracker.resume();
            else if (run.retryable) void submit(tabId, run);
        },
        [submit]
    );

    const requestCancel = useCallback(
        (executionId: string) =>
            withQueryRequestTimeout(async (signal) => {
                const csrf = await fetchCsrfToken(signal);
                const response = await fetch(
                    `/api/queries/${encodeURIComponent(executionId)}/cancel`,
                    {
                        method: 'POST',
                        credentials: 'include',
                        signal,
                        headers: { [csrf.headerName]: csrf.token }
                    }
                );
                if (!response.ok) throw new Error(await readFriendlyError(response));
            }),
        [fetchCsrfToken, readFriendlyError]
    );

    const cancelRun = useCallback(
        async (tabId: string) => {
            const run = runs.current.get(tabId);
            if (!run || !('executionId' in run) || run.canceling) return;
            run.canceling = true;
            try {
                await requestCancel(run.executionId);
            } catch (error) {
                if (runs.current.get(tabId) === run) {
                    onCancelError(
                        error instanceof Error ? error.message : 'Failed to request cancellation.'
                    );
                }
            } finally {
                run.canceling = false;
                // A lost cancel response can still mean the server accepted the request.
                if (runs.current.get(tabId) === run) run.tracker.resume();
            }
        },
        [onCancelError, requestCancel]
    );

    const closeRun = useCallback(
        (tabId: string) => {
            const run = runs.current.get(tabId);
            runs.current.delete(tabId);
            if (!run) return;
            if ('executionId' in run) {
                run.tracker.stop();
                if (!run.canceling) void requestCancel(run.executionId).catch(() => {});
            } else {
                run.controller.abort();
            }
        },
        [requestCancel]
    );

    useEffect(() => {
        if (!enabled) return;
        const activeRuns = runs.current;
        const reconnect = () => {
            for (const run of activeRuns.values()) {
                if ('executionId' in run) run.tracker.wake();
            }
        };
        const onStatusEvent = (event: MessageEvent<string>) => {
            let payload: QueryStatusEventResponse;
            try {
                payload = JSON.parse(event.data) as QueryStatusEventResponse;
            } catch {
                return;
            }
            if (!payload || !isTerminalExecutionStatus(payload.status)) return;
            for (const run of activeRuns.values()) {
                if ('executionId' in run && run.executionId === payload.executionId) {
                    run.tracker.terminalEvent();
                    break;
                }
            }
        };
        // Reconnect snapshots only include in-flight executions. Recheck every locally tracked ID.
        const events =
            typeof EventSource === 'undefined'
                ? undefined
                : new EventSource('/api/queries/events', { withCredentials: true });
        events?.addEventListener('open', reconnect);
        events?.addEventListener('query-status', onStatusEvent as EventListener);
        window.addEventListener('online', reconnect);

        return () => {
            window.removeEventListener('online', reconnect);
            events?.close();
            for (const run of activeRuns.values()) {
                if ('executionId' in run) run.tracker.stop();
                else run.controller.abort();
            }
            activeRuns.clear();
        };
    }, [actorId, enabled]);

    return { runQuery, recoverRun, cancelRun, closeRun };
}
