import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useQueryHistory } from '../workbench/useQueryHistory';
import type { QueryHistoryEntryResponse } from '../workbench/types';

const historyEntry = (executionId: string, submittedAt: string): QueryHistoryEntryResponse => ({
    executionId,
    actor: 'analyst',
    datasourceId: 'starrocks-prod-adhoc',
    status: 'SUCCEEDED',
    message: 'ok',
    queryHash: executionId,
    queryTextRedacted: false,
    rowCount: 1,
    columnCount: 1,
    rowLimitReached: false,
    maxRowsPerQuery: 500,
    maxRuntimeSeconds: 60,
    credentialProfile: 'read-only',
    submittedAt
});

const fetchCsrfToken = async () => ({ headerName: 'X-CSRF-TOKEN', token: 'test' });

const jsonResponse = (body: unknown, status = 200) =>
    ({
        ok: status >= 200 && status < 300,
        status,
        json: vi.fn().mockResolvedValue(body)
    }) as unknown as Response;

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('useQueryHistory', () => {
    it('does not request history until it is enabled', () => {
        const fetchMock = vi.fn();

        renderHook(() =>
            useQueryHistory({
                enabled: false,
                fetchImpl: fetchMock,
                fetchCsrfToken,
                readFriendlyError: vi.fn(),
                onError: vi.fn()
            })
        );

        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('posts filters and navigates with returned cursors without a total count', async () => {
        const entry = historyEntry('exec-1', '2026-07-03T10:00:00Z');
        const cursor = { submittedAt: entry.submittedAt, executionId: entry.executionId };
        const fetchMock = vi
            .fn()
            .mockResolvedValue(jsonResponse({ entries: [entry], nextCursor: cursor }));
        const readFriendlyError = vi.fn();
        const { result, rerender } = renderHook(
            ({ enabled }) =>
                useQueryHistory({
                    enabled,
                    fetchImpl: fetchMock,
                    fetchCsrfToken,
                    readFriendlyError
                }),
            { initialProps: { enabled: false } }
        );
        const refreshFromWorkbench = result.current.loadQueryHistory;
        act(() => {
            result.current.changeHistorySearch('event_type');
            result.current.changeHistoryActor(' analyst ');
            result.current.changeHistoryDatasourceFilter(' starrocks-prod-adhoc ');
            result.current.changeHistoryPageSize(10);
        });
        rerender({ enabled: true });
        expect(result.current.loadingQueryHistory).toBe(true);

        await waitFor(() => expect(result.current.historyHasNextPage).toBe(true));
        const [url, options] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/queries/history/search');
        expect(options.method).toBe('POST');
        expect(JSON.parse(String(options.body))).toMatchObject({
            search: 'event_type',
            actor: 'analyst',
            datasourceId: 'starrocks-prod-adhoc',
            cursor: null,
            pageSize: 10
        });

        act(() => result.current.setHistoryPageIndex(1));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
        expect(JSON.parse(String(fetchMock.mock.calls[1][1].body)).cursor).toEqual(cursor);
        await waitFor(() => expect(result.current.loadingQueryHistory).toBe(false));
        act(() => result.current.changeHistoryStatusFilter('FAILED'));
        expect(result.current.historyPageIndex).toBe(0);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
        expect(JSON.parse(String(fetchMock.mock.calls[2][1].body)).cursor).toBeNull();

        await act(async () => refreshFromWorkbench());
        expect(fetchMock).toHaveBeenCalledTimes(4);
        expect(JSON.parse(String(fetchMock.mock.calls[3][1].body))).toMatchObject({
            status: 'FAILED',
            search: 'event_type'
        });
    });

    it('forwards friendly errors and always clears loading state', async () => {
        const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ error: 'nope' }, 503));
        const readFriendlyError = vi.fn().mockResolvedValue('History is temporarily unavailable.');
        const onError = vi.fn();
        const { result } = renderHook(() =>
            useQueryHistory({
                enabled: true,
                fetchImpl: fetchMock,
                fetchCsrfToken,
                readFriendlyError,
                onError
            })
        );

        await waitFor(() => {
            expect(result.current.queryHistoryError).toBe('History is temporarily unavailable.');
            expect(result.current.loadingQueryHistory).toBe(false);
        });
        expect(onError).toHaveBeenCalledWith('History is temporarily unavailable.');
        expect(readFriendlyError).toHaveBeenCalledTimes(1);
    });

    it('ignores an aborted stale response when filters change', async () => {
        let rejectFirstRequest: ((reason?: unknown) => void) | undefined;
        const firstRequest = new Promise<Response>((_resolve, reject) => {
            rejectFirstRequest = reject;
        });
        const latestRows = [historyEntry('exec-latest', '2026-07-04T10:00:00Z')];
        const fetchMock = vi
            .fn()
            .mockImplementationOnce((_url: string, options: RequestInit) => {
                options.signal?.addEventListener('abort', () => {
                    rejectFirstRequest?.(new DOMException('Aborted', 'AbortError'));
                });
                return firstRequest;
            })
            .mockResolvedValueOnce(jsonResponse({ entries: latestRows, nextCursor: null }));
        const onError = vi.fn();
        const readFriendlyError = vi.fn();
        const { result } = renderHook(() =>
            useQueryHistory({
                enabled: true,
                fetchImpl: fetchMock,
                fetchCsrfToken,
                readFriendlyError,
                onError
            })
        );

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        act(() => result.current.changeHistoryDatasourceFilter('starrocks-prod-adhoc'));

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(result.current.loadingQueryHistory).toBe(false));
        expect(result.current.sortedQueryHistoryEntries[0]?.executionId).toBe('exec-latest');
        expect(onError).not.toHaveBeenCalled();
    });
});
