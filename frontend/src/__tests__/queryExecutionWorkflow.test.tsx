import { useCallback, useState } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryExecutionStatusResponse, WorkspaceTab } from '../workbench/types';
import { useQueryExecutionWorkflow } from '../workbench/useQueryExecutionWorkflow';
import { useQueryResultsWorkflow } from '../workbench/useQueryResultsWorkflow';
import { buildWorkspaceTab } from '../workbench/useWorkspaceTabs';

const actorId = 'workbench-user';
const executionId = 'original-execution';
const fetchCsrfToken = async () => ({ token: 'test-token', headerName: 'X-CSRF' });
const readFriendlyError = async (response: Response) => response.text();
const loadQueryHistory = vi.fn(async () => {});
const onCancelError = vi.fn();
const write = { datasourceId: 'connection', sql: 'UPDATE customers SET active = FALSE' };

class Stream extends EventTarget {
    static current: Stream;
    close = vi.fn();

    constructor() {
        super();
        Stream.current = this;
    }

    status(status: string) {
        this.dispatchEvent(
            new MessageEvent('query-status', { data: JSON.stringify({ executionId, status }) })
        );
    }
}

function useFixture(initialTab: WorkspaceTab) {
    const [tab, setTab] = useState(initialTab);
    const updateWorkspaceTab = useCallback(
        (tabId: string, update: (current: WorkspaceTab) => WorkspaceTab) =>
            setTab((current) => (current.id === tabId ? update(current) : current)),
        []
    );
    const results = useQueryResultsWorkflow({
        activeTab: null,
        activeTabId: '',
        onFeedback: onCancelError,
        readFriendlyError,
        updateWorkspaceTab
    });

    const workflow = useQueryExecutionWorkflow({
        actorId,
        enabled: true,
        fetchCsrfToken,
        loadFirstResultsPage: results.loadFirstResultsPage,
        loadQueryHistory,
        onCancelError,
        readFriendlyError,
        updateWorkspaceTab
    });
    return { tab, ...workflow, loadFirstResultsPage: results.loadFirstResultsPage };
}

function serverStatus(status: string, extra: Partial<QueryExecutionStatusResponse> = {}) {
    return Response.json({
        executionId,
        datasourceId: 'connection',
        status,
        message: status,
        queryHash: 'hash',
        rowCount: 0,
        columnCount: 0,
        maxRowsPerQuery: 100,
        maxRuntimeSeconds: 30,
        ...extra
    });
}

const updateCount = {
    executionId,
    columns: [{ name: 'update_count', jdbcType: 'INTEGER', updateCount: true }],
    rows: [['3']]
};

describe('Workbench query execution recovery', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('EventSource', Stream);
    });

    afterEach(() => {
        cleanup();
        vi.useRealTimers();
        vi.clearAllMocks();
        vi.unstubAllGlobals();
    });

    it('keeps a write locked during a status outage and recovers after a late completion event', async () => {
        let finishStaleResponse!: (response: Response) => void;
        const readStatus = vi
            .fn()
            .mockImplementation(() => Promise.resolve(serverStatus('SUCCEEDED')))
            .mockImplementationOnce(() => Promise.reject(new Error('connection reset')))
            .mockImplementationOnce(() => Promise.reject(new Error('connection reset')))
            .mockImplementationOnce(() => Promise.reject(new Error('connection reset')))
            .mockImplementationOnce(
                () => new Promise<Response>((resolve) => (finishStaleResponse = resolve))
            );
        const readResults = vi
            .fn()
            .mockResolvedValueOnce(new Response('Result store unavailable', { status: 503 }))
            .mockResolvedValueOnce(Response.json(updateCount));
        const requests = vi.fn(async (url: string) => {
            if (url === '/api/queries') return serverStatus('QUEUED');
            if (url === `/api/queries/${executionId}`) return readStatus();
            if (url.startsWith(`/api/queries/${executionId}/results`)) return readResults();
            throw new Error(`Unexpected request ${url}`);
        });
        vi.stubGlobal('fetch', requests);
        const initialTab = buildWorkspaceTab('connection', 'Query 1');
        const { result } = renderHook(() => useFixture(initialTab));

        await act(() => result.current.runQuery(initialTab.id, write, 'all', 'query'));
        await act(() => vi.advanceTimersByTimeAsync(1_000));
        expect(result.current.tab).toMatchObject({
            executionId,
            isExecuting: true,
            executionStatus: 'QUEUED',
            trackingIssue: { kind: 'status' }
        });

        await act(() => result.current.runQuery(initialTab.id, write, 'all', 'query'));
        expect(requests.mock.calls.filter(([url]) => url === '/api/queries')).toHaveLength(1);

        await act(() => vi.advanceTimersByTimeAsync(2_000));
        await act(async () => {
            Stream.current.status('SUCCEEDED');
            Stream.current.status('QUEUED');
            finishStaleResponse(serverStatus('RUNNING'));
        });
        expect(result.current.tab.trackingIssue?.kind).toBe('status');

        await act(() => vi.advanceTimersByTimeAsync(4_000));
        expect(result.current.tab).toMatchObject({
            executionId,
            isExecuting: false,
            executionStatus: 'SUCCEEDED',
            resultsError: 'Result store unavailable'
        });
        expect(result.current.tab.trackingIssue).toBeUndefined();
        expect(loadQueryHistory).toHaveBeenCalledOnce();

        await act(async () => result.current.loadFirstResultsPage(initialTab.id, executionId));
        expect(result.current.tab.resultRows).toEqual([['3']]);
        expect(result.current.tab.resultsError).toBeUndefined();

        const reads = readStatus.mock.calls.length;
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(readStatus).toHaveBeenCalledTimes(reads);
    });

    it('bounds polling during a prolonged outage and reconciles a plan after reconnect', async () => {
        let reachable = false;
        const readStatus = vi.fn(async () => {
            if (!reachable) return new Response('Runtime record unavailable', { status: 404 });
            return serverStatus('SUCCEEDED');
        });
        const requests = vi.fn(async (url: string) => {
            if (url === '/api/queries') return serverStatus('QUEUED');
            if (url === `/api/queries/${executionId}`) return readStatus();
            if (url.startsWith(`/api/queries/${executionId}/results`)) {
                return Response.json({ ...updateCount, rows: [['plan node']] });
            }
            throw new Error(`Unexpected request ${url}`);
        });
        vi.stubGlobal('fetch', requests);
        const initialTab = {
            ...buildWorkspaceTab('connection', 'Query 1'),
            executionId: 'previous-query',
            executionStatus: 'SUCCEEDED',
            resultRows: [['previous results']]
        };
        const { result } = renderHook(() => useFixture(initialTab));

        await act(() =>
            result.current.runQuery(
                initialTab.id,
                { sql: 'EXPLAIN SELECT 1' },
                'explain',
                'explain'
            )
        );
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        const reads = readStatus.mock.calls.length;
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(readStatus).toHaveBeenCalledTimes(reads);
        expect(result.current.tab.planExecution).toMatchObject({
            executionId,
            isExecuting: true,
            trackingIssue: { kind: 'status' }
        });

        reachable = true;
        // Reconnect can lack a terminal event when the query finished on another replica.
        await act(async () => Stream.current.dispatchEvent(new Event('open')));
        expect(result.current.tab.planExecution).toMatchObject({
            executionId,
            isExecuting: false,
            executionStatus: 'SUCCEEDED',
            resultRows: [['plan node']]
        });
        expect(result.current.tab).toMatchObject({
            executionId: 'previous-query',
            resultRows: [['previous results']]
        });
    });

    it('checks the original execution after losing a cancellation response', async () => {
        let cancelRequested = false;
        const requests = vi.fn(async (url: string) => {
            if (url === '/api/queries') return serverStatus('QUEUED');
            if (url === `/api/queries/${executionId}/cancel`) {
                cancelRequested = true;
                throw new Error('connection reset');
            }
            if (url === `/api/queries/${executionId}`) {
                return cancelRequested
                    ? serverStatus('CANCELED')
                    : new Response('', { status: 503 });
            }
            throw new Error(`Unexpected request ${url}`);
        });
        vi.stubGlobal('fetch', requests);
        const initialTab = buildWorkspaceTab('connection', 'Query 1');
        const { result } = renderHook(() => useFixture(initialTab));

        await act(() => result.current.runQuery(initialTab.id, write, 'all', 'query'));
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        await act(() => result.current.cancelRun(initialTab.id));

        expect(result.current.tab).toMatchObject({
            executionId,
            isExecuting: false,
            executionStatus: 'CANCELED'
        });
        expect(result.current.tab.trackingIssue).toBeUndefined();
    });

    it('recovers an unconfirmed submission with its original body and key, then stops retrying on conflict', async () => {
        const submissions = vi
            .fn()
            .mockRejectedValueOnce(new TypeError('connection reset'))
            .mockRejectedValueOnce(new TypeError('connection reset'))
            .mockResolvedValueOnce(
                new Response(`Execution '${executionId}' has expired.`, { status: 409 })
            );
        const requests = vi.fn(async (url: string, options?: RequestInit) => {
            if (url === '/api/auth/me') return Response.json({ userId: actorId });
            if (url === '/api/queries') return submissions(options);
            throw new Error(`Unexpected request ${url}`);
        });
        vi.stubGlobal('fetch', requests);
        const initialTab = buildWorkspaceTab('connection', 'Query 1');
        const { result } = renderHook(() => useFixture(initialTab));

        await act(() => result.current.runQuery(initialTab.id, write, 'all', 'query'));
        expect(result.current.tab).toMatchObject({
            isExecuting: true,
            trackingIssue: { kind: 'submission' }
        });
        await act(() =>
            result.current.runQuery(initialTab.id, { sql: 'SELECT 2' }, 'all', 'query')
        );
        expect(submissions).toHaveBeenCalledTimes(2);

        await act(async () => result.current.recoverRun(initialTab.id));
        expect(submissions).toHaveBeenCalledTimes(3);
        expect(submissions.mock.calls[2][0].headers['Idempotency-Key']).toBe(
            submissions.mock.calls[0][0].headers['Idempotency-Key']
        );
        expect(submissions.mock.calls[2][0].body).toBe(submissions.mock.calls[0][0].body);
        expect(result.current.tab.trackingIssue).toMatchObject({ kind: 'history' });
        expect(result.current.tab.trackingIssue?.message).toContain(executionId);
        await act(async () => result.current.recoverRun(initialTab.id));
        expect(submissions).toHaveBeenCalledTimes(3);
    });
});
