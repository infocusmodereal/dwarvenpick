import { useEffect, useMemo, useRef, useState } from 'react';
import CompactPagination from '../components/CompactPagination';
import HistoryDetailsPanel from '../components/HistoryDetailsPanel';
import {
    HistoryDateFilter,
    HistoryPageSize,
    HistorySortHeader,
    HistoryStatus,
    HistoryTimestamp
} from '../components/HistoryTableControls';
import InlineNotice from '../components/InlineNotice';
import SearchablePicker from '../components/SearchablePicker';
import { IconButton, IconGlyph, LabeledActionButton } from '../components/WorkbenchIcons';
import { downloadCsv, toCsv } from '../csvDownload';
import type { AuditEventResponse } from '../types';
import { formatExecutionTimestamp } from '../utils';

type AuditEventsSectionProps = {
    hidden: boolean;
    auditActionOptions: string[];
    auditTypeFilter: string;
    onAuditTypeFilterChange: (value: string) => void;
    auditActorFilter: string;
    onAuditActorFilterChange: (value: string) => void;
    auditOutcomeOptions: string[];
    auditOutcomeFilter: string;
    onAuditOutcomeFilterChange: (value: string) => void;
    auditFromFilter: string;
    onAuditFromFilterChange: (value: string) => void;
    auditToFilter: string;
    onAuditToFilterChange: (value: string) => void;
    loadingAuditEvents: boolean;
    errorMessage: string;
    onRefresh: () => void;
    auditSortOrder: 'newest' | 'oldest';
    onToggleSortOrder: () => void;
    onClearFilters: () => void;
    events: AuditEventResponse[];
};

export default function AuditEventsSection({
    hidden,
    auditActionOptions,
    auditTypeFilter,
    onAuditTypeFilterChange,
    auditActorFilter,
    onAuditActorFilterChange,
    auditOutcomeOptions,
    auditOutcomeFilter,
    onAuditOutcomeFilterChange,
    auditFromFilter,
    onAuditFromFilterChange,
    auditToFilter,
    onAuditToFilterChange,
    loadingAuditEvents,
    errorMessage,
    onRefresh,
    auditSortOrder,
    onToggleSortOrder,
    onClearFilters,
    events
}: AuditEventsSectionProps) {
    const [pageSize, setPageSize] = useState(100);
    const [search, setSearch] = useState('');
    const [selectedEvent, setSelectedEvent] = useState<AuditEventResponse | null>(null);
    const selectedTrigger = useRef<HTMLButtonElement>(null);
    const matchingEvents = useMemo(() => {
        const term = search.trim().toLowerCase();
        return term
            ? events.filter((event) =>
                  [event.type, event.actor, event.outcome, JSON.stringify(event.details)]
                      .join(' ')
                      .toLowerCase()
                      .includes(term)
              )
            : events;
    }, [events, search]);
    const [pageIndex, setPageIndex] = useState(0);

    useEffect(() => {
        setPageIndex(0);
        setSelectedEvent(null);
    }, [
        auditActorFilter,
        auditFromFilter,
        auditOutcomeFilter,
        auditToFilter,
        auditTypeFilter,
        auditSortOrder,
        pageSize,
        search
    ]);

    const totalPages = Math.max(1, Math.ceil(matchingEvents.length / pageSize));
    const resolvedPageIndex = Math.min(pageIndex, totalPages - 1);
    const pagedEvents = useMemo(() => {
        const start = resolvedPageIndex * pageSize;
        return matchingEvents.slice(start, start + pageSize);
    }, [matchingEvents, pageSize, resolvedPageIndex]);

    const selected = selectedEvent && pagedEvents.includes(selectedEvent) ? selectedEvent : null;
    const hasFilters = Boolean(
        search.trim() ||
        auditTypeFilter ||
        auditActorFilter ||
        auditOutcomeFilter ||
        auditFromFilter ||
        auditToFilter
    );

    const closeDetails = () => {
        setSelectedEvent(null);
        selectedTrigger.current?.focus();
    };
    const inspectEvent = (event: AuditEventResponse, trigger: HTMLButtonElement | null) => {
        if (!trigger) return;
        selectedTrigger.current = trigger;
        setSelectedEvent(event);
    };
    const exportPage = () => {
        if (!pagedEvents.length) return;

        const rows = pagedEvents.map((event) => [
            event.timestamp,
            event.type,
            event.actor ?? 'anonymous',
            event.outcome,
            JSON.stringify(event.details)
        ]);

        downloadCsv(
            `audit-events-page-${resolvedPageIndex + 1}.csv`,
            toCsv(['Timestamp', 'Action', 'Actor', 'Outcome', 'Details'], rows, true)
        );
    };

    const loadedCount = search.trim()
        ? `${matchingEvents.length} of ${events.length} loaded events`
        : matchingEvents.length
          ? `Showing ${resolvedPageIndex * pageSize + 1}–${Math.min((resolvedPageIndex + 1) * pageSize, matchingEvents.length)} of ${matchingEvents.length}`
          : '0 events';

    return (
        <section className="panel history-panel" hidden={hidden} aria-label="Audit events">
            <header className="inspection-heading">
                <h2>Audit Events</h2>
            </header>
            <div className="history-toolbar">
                <label className="inspection-search">
                    <IconGlyph icon="search" />
                    <input
                        aria-label="Search loaded events"
                        placeholder="Search loaded events"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                </label>
                <HistoryDateFilter
                    from={auditFromFilter}
                    to={auditToFilter}
                    onFromChange={onAuditFromFilterChange}
                    onToChange={onAuditToFilterChange}
                />
                <SearchablePicker
                    noun="action"
                    triggerLabel="Action"
                    value={auditTypeFilter}
                    onChange={onAuditTypeFilterChange}
                    items={[
                        { value: '', label: 'All actions' },
                        ...auditActionOptions.map((action) => ({ value: action, label: action }))
                    ]}
                />
                <label className="inspection-search audit-actor-filter">
                    <input
                        aria-label="Actor"
                        value={auditActorFilter}
                        onChange={(event) => onAuditActorFilterChange(event.target.value)}
                        placeholder="Filter by actor"
                        title="Actor name or regular expression, for example /^adm/i"
                    />
                </label>
                <SearchablePicker
                    noun="outcome"
                    triggerLabel="Outcome"
                    value={auditOutcomeFilter}
                    onChange={onAuditOutcomeFilterChange}
                    searchable={false}
                    items={[
                        { value: '', label: 'All outcomes' },
                        ...auditOutcomeOptions.map((outcome) => ({
                            value: outcome,
                            label: outcome
                        }))
                    ]}
                />
                {hasFilters && (
                    <button
                        type="button"
                        className="history-clear"
                        onClick={() => {
                            setSelectedEvent(null);
                            setSearch('');
                            onClearFilters();
                        }}
                    >
                        Clear filters
                    </button>
                )}
                <div className="history-toolbar-actions">
                    <IconButton
                        icon="refresh"
                        title={
                            loadingAuditEvents
                                ? 'Refreshing audit events...'
                                : 'Refresh audit events'
                        }
                        onClick={onRefresh}
                        disabled={loadingAuditEvents}
                    />
                    <LabeledActionButton
                        label="Export CSV"
                        icon="download"
                        title="Export current page as CSV"
                        onClick={exportPage}
                        disabled={pagedEvents.length === 0}
                    />
                </div>
            </div>

            {errorMessage && <InlineNotice tone="error">{errorMessage}</InlineNotice>}

            <div className={`history-split${selected ? ' has-selection' : ''}`}>
                <div className="history-table-wrap">
                    <table className="result-table history-table history-inspection-table audit-events-table">
                        <thead>
                            <tr>
                                <th scope="col">Action</th>
                                <th scope="col" className="audit-actor-column">
                                    Actor
                                </th>
                                <th scope="col" className="history-status-column">
                                    Outcome
                                </th>
                                <HistorySortHeader
                                    label="Timestamp"
                                    sortOrder={auditSortOrder}
                                    onToggleSortOrder={onToggleSortOrder}
                                />
                            </tr>
                        </thead>
                        <tbody>
                            {pagedEvents.map((event, index) => {
                                const current = selected === event;
                                const actor = event.actor ?? 'anonymous';
                                return (
                                    <tr
                                        key={`audit-${event.timestamp}-${event.type}-${index}`}
                                        className={`history-inspectable-row${current ? ' is-selected' : ''}`}
                                        onClick={(click) =>
                                            inspectEvent(
                                                event,
                                                click.currentTarget.querySelector('button')
                                            )
                                        }
                                    >
                                        <td>
                                            <button
                                                type="button"
                                                className="history-row-trigger"
                                                aria-label={`Inspect event: ${event.type}`}
                                                aria-expanded={current}
                                                aria-controls={
                                                    current ? 'audit-event-details' : undefined
                                                }
                                                title={event.type}
                                                onClick={(click) => {
                                                    click.stopPropagation();
                                                    inspectEvent(event, click.currentTarget);
                                                }}
                                            >
                                                <span>{event.type}</span>
                                            </button>
                                        </td>
                                        <td>
                                            <span className="history-cell-text" title={actor}>
                                                {actor}
                                            </span>
                                        </td>
                                        <td>
                                            <HistoryStatus status={event.outcome} />
                                        </td>
                                        <td>
                                            <HistoryTimestamp value={event.timestamp} />
                                        </td>
                                    </tr>
                                );
                            })}
                            {pagedEvents.length === 0 && (
                                <tr>
                                    <td colSpan={4}>
                                        {loadingAuditEvents && events.length === 0
                                            ? 'Loading audit events...'
                                            : 'No audit events found for current filters.'}
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
                {selected && (
                    <HistoryDetailsPanel
                        key={pagedEvents.indexOf(selected)}
                        id="audit-event-details"
                        title="Event details"
                        onClose={closeDetails}
                    >
                        <div className="history-detail-summary">
                            <HistoryStatus status={selected.outcome} />
                        </div>
                        <dl className="history-detail-fields">
                            <div>
                                <dt>Action</dt>
                                <dd className="history-execution-id">{selected.type}</dd>
                            </div>
                            <div>
                                <dt>Actor</dt>
                                <dd>{selected.actor ?? 'anonymous'}</dd>
                            </div>
                            <div>
                                <dt>Timestamp</dt>
                                <dd>{formatExecutionTimestamp(selected.timestamp)}</dd>
                            </div>
                        </dl>
                        {Object.keys(selected.details).length > 0 && (
                            <dl className="history-detail-fields audit-event-fields">
                                {Object.entries(selected.details).map(([key, value]) => (
                                    <div key={key}>
                                        <dt>{key}</dt>
                                        <dd>
                                            {typeof value === 'object'
                                                ? JSON.stringify(value, null, 2)
                                                : String(value)}
                                        </dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                    </HistoryDetailsPanel>
                )}
            </div>

            <footer className="inspection-footer history-footer">
                <span role="status">
                    {!loadingAuditEvents || events.length ? loadedCount : null}
                    {events.length >= 200 && ' · Latest 200'}
                </span>
                {totalPages > 1 && (
                    <CompactPagination
                        label="Audit event pages"
                        pageIndex={resolvedPageIndex}
                        totalPages={totalPages}
                        hasNextPage={resolvedPageIndex < totalPages - 1}
                        disabled={loadingAuditEvents}
                        onPageChange={(index) => {
                            setSelectedEvent(null);
                            setPageIndex(index);
                        }}
                    />
                )}
                {matchingEvents.length > 10 && (
                    <HistoryPageSize value={pageSize} onChange={setPageSize} />
                )}
            </footer>
        </section>
    );
}
