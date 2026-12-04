import { useEffect, useRef, useState } from 'react';
import CompactPagination from '../components/CompactPagination';
import HistoryActorPicker from '../components/HistoryActorPicker';
import {
    HistoryDateFilter,
    HistoryPageSize,
    HistorySortHeader,
    HistoryStatus,
    HistoryTimestamp
} from '../components/HistoryTableControls';
import InlineNotice from '../components/InlineNotice';
import QueryHistoryDetails from '../components/QueryHistoryDetails';
import SearchablePicker from '../components/SearchablePicker';
import { IconButton, IconGlyph, LabeledActionButton } from '../components/WorkbenchIcons';
import { downloadCsv, toCsv } from '../csvDownload';
import { historyQueryText } from '../historyQueryText';
import type { CatalogDatasourceResponse, QueryHistoryEntryResponse } from '../types';

type QueryHistorySectionProps = {
    hidden: boolean;
    visibleDatasources: CatalogDatasourceResponse[];
    datasourceFilter: string;
    onDatasourceFilterChange: (value: string) => void;
    statusFilter: string;
    onStatusFilterChange: (value: string) => void;
    fromFilter: string;
    onFromFilterChange: (value: string) => void;
    toFilter: string;
    onToFilterChange: (value: string) => void;
    loadingQueryHistory: boolean;
    errorMessage: string;
    onRefresh: () => void;
    sortOrder: 'newest' | 'oldest';
    onToggleSortOrder: () => void;
    onClearFilters: () => void;
    entries: QueryHistoryEntryResponse[];
    pageIndex: number;
    pageSize: number;
    hasNextPage: boolean;
    search: string;
    onSearchChange: (value: string) => void;
    actorFilter?: string;
    onActorFilterChange?: (value: string) => void;
    onPageIndexChange: (value: number) => void;
    onPageSizeChange: (value: number) => void;
    onOpenEntry: (entry: QueryHistoryEntryResponse, rerun: boolean) => void;
};

const statusOptions = [
    { value: '', label: 'All statuses' },
    { value: 'QUEUED', label: 'Queued' },
    { value: 'RUNNING', label: 'Running' },
    { value: 'SUCCEEDED', label: 'Succeeded' },
    { value: 'FAILED', label: 'Failed' },
    { value: 'CANCELED', label: 'Canceled' }
];
const statementKeyword =
    /^(SELECT|WITH|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|SHOW|EXPLAIN|DESCRIBE|SET|USE|CALL)\b/i;

function exportHistory(entries: QueryHistoryEntryResponse[], pageIndex: number) {
    const rows = entries.map((entry) => [
        entry.submittedAt,
        entry.status,
        entry.datasourceId,
        entry.actor,
        entry.justification ?? '',
        typeof entry.durationMs === 'number' ? entry.durationMs.toString() : '',
        entry.rowCount.toString(),
        historyQueryText(entry)
    ]);
    downloadCsv(
        `query-history-page-${pageIndex + 1}.csv`,
        toCsv(
            [
                'Submitted',
                'Status',
                'Connection',
                'User',
                'Justification',
                'DurationMs',
                'Rows',
                'Query'
            ],
            rows,
            true
        )
    );
}

export default function QueryHistorySection({
    hidden,
    visibleDatasources,
    datasourceFilter,
    onDatasourceFilterChange,
    statusFilter,
    onStatusFilterChange,
    fromFilter,
    onFromFilterChange,
    toFilter,
    onToFilterChange,
    loadingQueryHistory,
    errorMessage,
    onRefresh,
    sortOrder,
    onToggleSortOrder,
    onClearFilters,
    entries,
    pageIndex,
    pageSize,
    hasNextPage,
    search,
    onSearchChange,
    actorFilter,
    onActorFilterChange,
    onPageIndexChange,
    onPageSizeChange,
    onOpenEntry
}: QueryHistorySectionProps) {
    const [selectedId, setSelectedId] = useState('');
    const selectedTrigger = useRef<HTMLButtonElement | null>(null);
    const selected = entries.find((entry) => entry.executionId === selectedId);
    const dateFiltered = Boolean(fromFilter || toFilter);
    const hasFilters = Boolean(
        search || actorFilter || datasourceFilter || statusFilter || dateFiltered
    );

    useEffect(() => {
        setSelectedId('');
    }, [
        pageIndex,
        pageSize,
        datasourceFilter,
        statusFilter,
        fromFilter,
        toFilter,
        search,
        actorFilter
    ]);

    const closeDetails = () => {
        setSelectedId('');
        selectedTrigger.current?.focus();
    };

    return (
        <section className="panel history-panel" hidden={hidden} aria-label="Query history">
            <header className="inspection-heading">
                <h2>Query History</h2>
            </header>
            <div className="history-toolbar">
                <label className="inspection-search">
                    <IconGlyph icon="search" />
                    <input
                        aria-label="Search query history"
                        placeholder="Search history"
                        maxLength={160}
                        value={search}
                        onChange={(event) => onSearchChange(event.target.value)}
                    />
                </label>
                <HistoryDateFilter
                    from={fromFilter}
                    to={toFilter}
                    onFromChange={onFromFilterChange}
                    onToChange={onToFilterChange}
                />
                <SearchablePicker
                    noun="connection"
                    triggerLabel="Connection"
                    value={datasourceFilter}
                    onChange={onDatasourceFilterChange}
                    searchable={visibleDatasources.length > 8}
                    items={[
                        { value: '', label: 'All connections' },
                        ...visibleDatasources.map(({ id, name }) => ({ value: id, label: name }))
                    ]}
                />
                <SearchablePicker
                    noun="status"
                    triggerLabel="Status"
                    value={statusFilter}
                    onChange={onStatusFilterChange}
                    searchable={false}
                    items={statusOptions}
                />
                {!hidden && onActorFilterChange && (
                    <HistoryActorPicker value={actorFilter ?? ''} onChange={onActorFilterChange} />
                )}
                {hasFilters && (
                    <button
                        type="button"
                        className="history-clear"
                        onClick={() => {
                            setSelectedId('');
                            onClearFilters();
                        }}
                    >
                        Clear filters
                    </button>
                )}
                <div className="history-toolbar-actions">
                    <IconButton
                        icon="refresh"
                        title={loadingQueryHistory ? 'Refreshing history...' : 'Refresh history'}
                        onClick={onRefresh}
                        disabled={loadingQueryHistory}
                    />
                    <LabeledActionButton
                        icon="download"
                        label="Export CSV"
                        title="Export visible history as CSV"
                        onClick={() => exportHistory(entries, pageIndex)}
                        disabled={entries.length === 0}
                    />
                </div>
            </div>
            {errorMessage && <InlineNotice tone="error">{errorMessage}</InlineNotice>}
            <div className={`history-split${selected ? ' has-selection' : ''}`}>
                <div className="history-table-wrap">
                    <table className="result-table history-table history-inspection-table query-history-table">
                        <thead>
                            <tr>
                                <th scope="col" className="history-query-column">
                                    Query
                                </th>
                                <th scope="col" className="history-connection-column">
                                    Connection
                                </th>
                                <th scope="col" className="history-user-column">
                                    User
                                </th>
                                <th scope="col" className="history-status-column">
                                    Status
                                </th>
                                <HistorySortHeader
                                    label="Submitted"
                                    sortOrder={sortOrder}
                                    onToggleSortOrder={onToggleSortOrder}
                                />
                            </tr>
                        </thead>
                        <tbody>
                            {entries.map((entry) => {
                                const current = selectedId === entry.executionId;
                                const text = historyQueryText(entry).trimStart();
                                const preview = text.slice(0, 320).replace(/\s+/g, ' ').trimEnd();
                                const sql = text.length > 320 ? `${preview}…` : preview;
                                const keyword = sql.match(statementKeyword)?.[0] ?? '';
                                const select = (trigger: HTMLButtonElement | null) => {
                                    if (!trigger) return;
                                    selectedTrigger.current = trigger;
                                    setSelectedId(entry.executionId);
                                };
                                return (
                                    <tr
                                        key={entry.executionId}
                                        className={
                                            current
                                                ? 'history-inspectable-row is-selected'
                                                : 'history-inspectable-row'
                                        }
                                        onClick={(event) =>
                                            select(event.currentTarget.querySelector('button'))
                                        }
                                    >
                                        <td>
                                            <button
                                                type="button"
                                                className="history-row-trigger"
                                                aria-label={`Inspect query: ${sql}`}
                                                aria-expanded={current}
                                                aria-controls={
                                                    current ? 'query-history-details' : undefined
                                                }
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    select(event.currentTarget);
                                                }}
                                            >
                                                {keyword && <span>{keyword}</span>}
                                                {sql.slice(keyword.length)}
                                            </button>
                                        </td>
                                        <td>
                                            <span
                                                className="history-cell-text"
                                                title={entry.datasourceId}
                                            >
                                                {entry.datasourceId}
                                            </span>
                                        </td>
                                        <td>
                                            <span className="history-cell-text" title={entry.actor}>
                                                {entry.actor}
                                            </span>
                                        </td>
                                        <td>
                                            <HistoryStatus status={entry.status} />
                                        </td>
                                        <td>
                                            <HistoryTimestamp value={entry.submittedAt} />
                                        </td>
                                    </tr>
                                );
                            })}
                            {entries.length === 0 && (
                                <tr>
                                    <td colSpan={5}>
                                        {loadingQueryHistory && entries.length === 0
                                            ? 'Loading query history...'
                                            : 'No history entries found for current filters.'}
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
                {selected && (
                    <QueryHistoryDetails
                        key={selected.executionId}
                        entry={selected}
                        onClose={closeDetails}
                        onOpenEntry={onOpenEntry}
                    />
                )}
            </div>
            <footer className="inspection-footer history-footer">
                <span>
                    {entries.length
                        ? `Showing ${pageIndex * pageSize + 1}–${pageIndex * pageSize + entries.length}${hasNextPage ? ' · More available' : ''}`
                        : loadingQueryHistory
                          ? ''
                          : '0 queries'}
                </span>
                {(pageIndex > 0 || hasNextPage) && (
                    <CompactPagination
                        label="Query history pages"
                        pageIndex={pageIndex}
                        totalPages={hasNextPage ? null : pageIndex + 1}
                        hasNextPage={hasNextPage}
                        disabled={loadingQueryHistory}
                        onPageChange={onPageIndexChange}
                    />
                )}
                {(pageIndex > 0 || hasNextPage || entries.length > 10) && (
                    <HistoryPageSize value={pageSize} onChange={onPageSizeChange} />
                )}
            </footer>
        </section>
    );
}
