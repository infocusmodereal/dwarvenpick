import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SortOrder } from './useHistoryAuditFilters';
import type { CsrfTokenResponse, QueryHistoryEntryResponse } from './types';
import { toIsoTimestamp } from './utils';

type UseQueryHistoryOptions = {
    enabled: boolean;
    fetchImpl?: typeof fetch;
    fetchCsrfToken: () => Promise<CsrfTokenResponse>;
    readFriendlyError: (response: Response) => Promise<string>;
    onError?: (message: string) => void;
};

type HistoryCursor = { submittedAt: string; executionId: string };
type HistoryPage = { entries: QueryHistoryEntryResponse[]; nextCursor: HistoryCursor | null };

const firstPage: Array<HistoryCursor | null> = [null];
const emptyPage: HistoryPage = { entries: [], nextCursor: null };
const emptyFilters = { datasource: '', status: '', from: '', to: '', search: '', actor: '' };

export const useQueryHistory = ({
    enabled,
    fetchImpl = fetch,
    fetchCsrfToken,
    readFriendlyError,
    onError
}: UseQueryHistoryOptions) => {
    const [page, setPage] = useState<HistoryPage>(emptyPage);
    const [loadingQueryHistory, setLoadingQueryHistory] = useState(false);
    const [queryHistoryError, setQueryHistoryError] = useState('');
    const [filters, setFilters] = useState(emptyFilters);
    const [historySortOrder, setHistorySortOrder] = useState<SortOrder>('newest');
    const [cursors, setCursors] = useState(firstPage);
    const [historyPageSize, setHistoryPageSize] = useState(100);
    const activeRequest = useRef<AbortController | null>(null);

    const fetchHistoryPage = useCallback(async () => {
        if (!enabled) return;

        activeRequest.current?.abort();
        const controller = new AbortController();
        activeRequest.current = controller;
        setLoadingQueryHistory(true);
        setQueryHistoryError('');
        try {
            const csrf = await fetchCsrfToken();
            if (controller.signal.aborted) return;

            const response = await fetchImpl('/api/queries/history/search', {
                method: 'POST',
                credentials: 'include',
                signal: controller.signal,
                headers: { 'Content-Type': 'application/json', [csrf.headerName]: csrf.token },
                body: JSON.stringify({
                    datasourceId: filters.datasource.trim(),
                    status: filters.status.trim(),
                    from: toIsoTimestamp(filters.from) || null,
                    to: toIsoTimestamp(filters.to) || null,
                    search: filters.search.trim(),
                    actor: filters.actor.trim(),
                    cursor: cursors.at(-1),
                    pageSize: historyPageSize,
                    sort: historySortOrder
                })
            });
            if (!response.ok) throw new Error(await readFriendlyError(response));

            const payload = (await response.json()) as HistoryPage;
            if (!controller.signal.aborted) setPage(payload);
        } catch (error) {
            if (controller.signal.aborted) return;
            const message =
                error instanceof Error ? error.message : 'Failed to load query history.';
            setQueryHistoryError(message);
            onError?.(message);
        } finally {
            if (activeRequest.current === controller) {
                activeRequest.current = null;
                setLoadingQueryHistory(false);
            }
        }
    }, [
        cursors,
        enabled,
        fetchCsrfToken,
        fetchImpl,
        filters,
        historyPageSize,
        historySortOrder,
        onError,
        readFriendlyError
    ]);

    const latestFetch = useRef(fetchHistoryPage);
    useLayoutEffect(() => {
        latestFetch.current = fetchHistoryPage;
    }, [fetchHistoryPage]);
    const loadQueryHistory = useCallback(() => latestFetch.current(), []);

    useEffect(() => {
        if (!enabled) {
            setLoadingQueryHistory(false);
            return;
        }
        setLoadingQueryHistory(true);
        setQueryHistoryError('');
        // Search fields are updated as the user types.
        const timer = window.setTimeout(() => void fetchHistoryPage(), 250);
        return () => {
            window.clearTimeout(timer);
            activeRequest.current?.abort();
            activeRequest.current = null;
        };
    }, [enabled, fetchHistoryPage]);

    const resetPage = () => {
        setCursors(firstPage);
        setPage(emptyPage);
    };

    const changeHistoryFilter = (key: keyof typeof emptyFilters, value: string) => {
        if (filters[key] === value) return;
        resetPage();
        setFilters((previous) => ({ ...previous, [key]: value }));
    };

    const setHistoryPageIndex = (index: number) => {
        if (loadingQueryHistory || index < 0) return;
        if (index < cursors.length - 1) {
            setPage(emptyPage);
            setCursors(cursors.slice(0, index + 1));
        } else if (index === cursors.length && page.nextCursor) {
            setPage(emptyPage);
            setCursors([...cursors, page.nextCursor]);
        }
    };

    return {
        changeHistoryDatasourceFilter: (value: string) => changeHistoryFilter('datasource', value),
        changeHistoryFromFilter: (value: string) => changeHistoryFilter('from', value),
        changeHistoryStatusFilter: (value: string) => changeHistoryFilter('status', value),
        changeHistoryToFilter: (value: string) => changeHistoryFilter('to', value),
        changeHistorySearch: (value: string) => changeHistoryFilter('search', value),
        changeHistoryActor: (value: string) => changeHistoryFilter('actor', value),
        changeHistoryPageSize: (value: number) => {
            if (historyPageSize === value) return;
            resetPage();
            setHistoryPageSize(value);
        },
        clearHistoryFilters: () => {
            if (filters === emptyFilters && cursors === firstPage) return;
            resetPage();
            setFilters(emptyFilters);
        },
        historyDatasourceFilter: filters.datasource,
        historyFromFilter: filters.from,
        historyStatusFilter: filters.status,
        historyToFilter: filters.to,
        historySearch: filters.search,
        historyActor: filters.actor,
        historyHasNextPage: page.nextCursor != null,
        historyPageIndex: cursors.length - 1,
        historyPageSize,
        historySortOrder,
        loadQueryHistory,
        loadingQueryHistory,
        queryHistoryError,
        setHistoryPageIndex,
        sortedQueryHistoryEntries: page.entries,
        toggleHistorySortOrder: () => {
            resetPage();
            setHistorySortOrder((previous) => (previous === 'newest' ? 'oldest' : 'newest'));
        }
    };
};
