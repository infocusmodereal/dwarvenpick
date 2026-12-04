import HistoryDisclosure from '../components/HistoryDisclosure';
import { HistoryStatus, HistoryTimestamp } from '../components/HistoryTableControls';
import InlineNotice from '../components/InlineNotice';
import SearchablePicker from '../components/SearchablePicker';
import { IconGlyph, LabeledActionButton } from '../components/WorkbenchIcons';
import type {
    ControlPlaneActiveQuery,
    ControlPlaneDatasourceStatusResponse,
    ControlPlaneLatencySummary,
    ControlPlanePoolStatus
} from '../types';
import SystemHealthMetrics from './SystemHealthMetrics';

export type ControlPlanePanelProps = {
    loading: boolean;
    error: string;
    response: ControlPlaneDatasourceStatusResponse | null;
    windowSeconds: number;
    onWindowSecondsChange: (value: number) => void;
    actorFilter: string;
    onActorFilterChange: (value: string) => void;
    autoRefresh: boolean;
    onAutoRefreshChange: (value: boolean) => void;
    onRefresh: () => void;
    onPause: () => void;
    onResume: () => void;
    onCancelAll: () => void;
    onKillAll: () => void;
    onCancelExecution: (executionId: string) => void;
    onKillExecution: (executionId: string) => void;
    onExportCsv: () => void;
};

const windows = [
    { value: '300', label: 'Last 5 minutes' },
    { value: '900', label: 'Last 15 minutes' },
    { value: '3600', label: 'Last hour' },
    { value: '21600', label: 'Last 6 hours' }
];

const formatDuration = (durationMs: number | null | undefined): string => {
    if (durationMs == null) return '—';
    if (durationMs < 1000) return `${durationMs.toLocaleString()} ms`;
    return `${Math.floor(durationMs / 1000).toLocaleString()} s`;
};

function ActiveQueries({
    queries,
    actor,
    loading,
    onCancelExecution,
    onKillExecution
}: Pick<ControlPlanePanelProps, 'loading' | 'onCancelExecution' | 'onKillExecution'> & {
    queries: ControlPlaneActiveQuery[];
    actor: string;
}) {
    const displayed = actor ? queries.filter((query) => query.actor === actor) : queries;

    return (
        <section className="health-section" aria-labelledby="health-active-queries">
            <h3 id="health-active-queries">Active queries</h3>
            {!displayed.length ? (
                <p className="inspection-empty" role="status">
                    {actor
                        ? 'No queued or running queries for this actor.'
                        : 'No queued or running queries.'}
                </p>
            ) : (
                <div className="history-table-wrap">
                    <table className="result-table history-table history-inspection-table health-query-table">
                        <thead>
                            <tr>
                                <th scope="col">Query</th>
                                <th scope="col">Actor</th>
                                <th scope="col">Status</th>
                                <th scope="col">Duration</th>
                                <th scope="col">Submitted</th>
                                <th scope="col">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {displayed.map((query) => (
                                <tr key={query.executionId}>
                                    <td>
                                        <code
                                            className="health-query-preview"
                                            title={query.sqlPreview}
                                        >
                                            {query.sqlPreview}
                                        </code>
                                    </td>
                                    <td>
                                        <span className="history-cell-text" title={query.actor}>
                                            {query.actor}
                                        </span>
                                    </td>
                                    <td>
                                        <HistoryStatus status={query.status} />
                                    </td>
                                    <td>{formatDuration(query.durationMs)}</td>
                                    <td>
                                        <HistoryTimestamp value={query.submittedAt} />
                                    </td>
                                    <td>
                                        <div className="health-query-actions">
                                            <button
                                                type="button"
                                                disabled={loading}
                                                onClick={() => onCancelExecution(query.executionId)}
                                            >
                                                Cancel
                                            </button>
                                            <button
                                                type="button"
                                                className="health-danger-action"
                                                disabled={loading}
                                                onClick={() => onKillExecution(query.executionId)}
                                            >
                                                Kill
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}

function QueryLatency({ latency }: { latency: ControlPlaneLatencySummary }) {
    const windowLabel = windows.find(({ value }) => Number(value) === latency.windowSeconds)?.label;
    return (
        <section className="health-section health-latency" aria-labelledby="health-query-latency">
            <div className="health-section-heading">
                <h3 id="health-query-latency">Query latency</h3>
                {windowLabel && <span>{windowLabel}</span>}
            </div>
            {latency.sampleSize > 0 ? (
                <SystemHealthMetrics
                    metrics={[
                        ['Samples', latency.sampleSize.toLocaleString()],
                        [
                            'Average',
                            latency.averageMs == null ? null : formatDuration(latency.averageMs)
                        ],
                        ['P50', latency.p50Ms == null ? null : formatDuration(latency.p50Ms)],
                        ['P90', latency.p90Ms == null ? null : formatDuration(latency.p90Ms)],
                        ['Maximum', latency.maxMs == null ? null : formatDuration(latency.maxMs)]
                    ]}
                />
            ) : (
                <p className="health-note">No completed queries in this time window.</p>
            )}
            {latency.latestErrors.length > 0 && (
                <details className="health-errors">
                    <summary>Recent errors ({latency.latestErrors.length})</summary>
                    <ul>
                        {latency.latestErrors.map((message, index) => (
                            <li key={index}>{message}</li>
                        ))}
                    </ul>
                </details>
            )}
        </section>
    );
}

function ConnectionPools({ pools }: { pools: ControlPlanePoolStatus[] }) {
    if (!pools.length)
        return (
            <p className="inspection-empty" role="status">
                No pools reported.
            </p>
        );

    return (
        <div className="history-table-wrap">
            <table
                className="result-table history-table history-inspection-table health-pool-table"
                aria-label="Connection pools"
            >
                <thead>
                    <tr>
                        <th scope="col">Credential profile</th>
                        <th scope="col">Active</th>
                        <th scope="col">Idle</th>
                        <th scope="col">Total</th>
                        <th scope="col">Max</th>
                        <th scope="col">Awaiting</th>
                    </tr>
                </thead>
                <tbody>
                    {pools.map((pool) => (
                        <tr key={pool.credentialProfile}>
                            <td>
                                <strong
                                    className="history-cell-text"
                                    title={pool.credentialProfile}
                                >
                                    {pool.credentialProfile}
                                </strong>
                            </td>
                            <td>{pool.activeConnections.toLocaleString()}</td>
                            <td>{pool.idleConnections.toLocaleString()}</td>
                            <td>{pool.totalConnections.toLocaleString()}</td>
                            <td>{pool.maximumPoolSize.toLocaleString()}</td>
                            <td>{pool.threadsAwaitingConnection.toLocaleString()}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

export default function SystemHealthActivity({
    view,
    controlPlane
}: {
    view: 'activity' | 'pools';
    controlPlane: ControlPlanePanelProps;
}) {
    const { response, loading } = controlPlane;
    const actor = controlPlane.actorFilter.trim();
    const actors = new Set(response?.activeQueries.map((query) => query.actor).filter(Boolean));
    if (actor) actors.add(actor);
    const availability =
        view === 'activity'
            ? {
                  loading: 'Loading query activity…',
                  error: 'Query activity is unavailable. Refresh to retry.',
                  empty: 'No query activity data available.'
              }
            : {
                  loading: 'Loading connection pools…',
                  error: 'Connection pools are unavailable. Refresh to retry.',
                  empty: 'No pool data available.'
              };
    const managingDisabled = !response || loading;
    const pauseAction = response?.paused
        ? { label: 'Resume connection', onClick: controlPlane.onResume }
        : { label: 'Pause connection', onClick: controlPlane.onPause };

    return (
        <>
            <div className="history-toolbar">
                {view === 'activity' && (
                    <>
                        <SearchablePicker
                            noun="time window"
                            triggerLabel="Time window"
                            value={String(controlPlane.windowSeconds)}
                            items={windows}
                            searchable={false}
                            onChange={(value) => controlPlane.onWindowSecondsChange(Number(value))}
                        />
                        <SearchablePicker
                            noun="actor"
                            triggerLabel="Query actor"
                            value={actor}
                            items={[
                                { value: '', label: 'All actors' },
                                ...[...actors].sort().map((name) => ({ value: name, label: name }))
                            ]}
                            searchable={actors.size > 8}
                            onChange={controlPlane.onActorFilterChange}
                        />
                    </>
                )}
                <label className="checkbox-row health-auto-refresh">
                    <input
                        type="checkbox"
                        checked={controlPlane.autoRefresh}
                        onChange={(event) => controlPlane.onAutoRefreshChange(event.target.checked)}
                    />
                    <span>Auto-refresh (5s)</span>
                </label>
                {view === 'activity' && (
                    <div className="history-toolbar-actions">
                        <LabeledActionButton
                            label="Export CSV"
                            icon="download"
                            title="Export queued and running queries"
                            onClick={controlPlane.onExportCsv}
                            disabled={managingDisabled}
                        />
                        <HistoryDisclosure
                            label="Manage connection"
                            trigger={
                                <>
                                    Manage connection <IconGlyph icon="chevron-down" />
                                </>
                            }
                            end
                        >
                            <button
                                type="button"
                                onClick={pauseAction.onClick}
                                disabled={managingDisabled}
                            >
                                {pauseAction.label}
                            </button>
                            <p className="health-management-scope">
                                {actor
                                    ? `Bulk actions for ${actor}`
                                    : 'Bulk actions for all actors'}
                            </p>
                            <button
                                type="button"
                                onClick={controlPlane.onCancelAll}
                                disabled={managingDisabled}
                            >
                                Cancel queued/running
                            </button>
                            <button
                                type="button"
                                className="health-danger-action"
                                onClick={controlPlane.onKillAll}
                                disabled={managingDisabled}
                            >
                                Kill queued/running
                            </button>
                        </HistoryDisclosure>
                    </div>
                )}
            </div>

            {controlPlane.error && <InlineNotice tone="error">{controlPlane.error}</InlineNotice>}
            {response ? (
                <>
                    <div className="health-summary" aria-label="Connection activity">
                        {view === 'activity' ? (
                            <>
                                <span
                                    className={`status-pill history-status ${response.paused ? 'tone-limited' : 'tone-success'}`}
                                >
                                    {response.paused ? 'Paused' : 'Queue open'}
                                </span>
                                <span>
                                    <strong>{response.queuedCount.toLocaleString()}</strong> queued
                                </span>
                                <span>
                                    <strong>{response.runningCount.toLocaleString()}</strong>{' '}
                                    running
                                </span>
                            </>
                        ) : (
                            <span>
                                <strong>{response.pools.length.toLocaleString()}</strong>{' '}
                                {response.pools.length === 1 ? 'pool' : 'pools'}
                            </span>
                        )}
                        <span className="health-summary-time">
                            Updated <HistoryTimestamp value={response.fetchedAt} />
                        </span>
                    </div>
                    {view === 'activity' ? (
                        <>
                            <ActiveQueries
                                queries={response.activeQueries}
                                actor={actor}
                                loading={loading}
                                onCancelExecution={controlPlane.onCancelExecution}
                                onKillExecution={controlPlane.onKillExecution}
                            />
                            <QueryLatency latency={response.latency} />
                        </>
                    ) : (
                        <ConnectionPools pools={response.pools} />
                    )}
                </>
            ) : (
                <p className="inspection-empty" role="status">
                    {loading
                        ? availability.loading
                        : controlPlane.error
                          ? availability.error
                          : availability.empty}
                </p>
            )}
        </>
    );
}
