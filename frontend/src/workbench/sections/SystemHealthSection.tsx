import { useState, type KeyboardEvent } from 'react';
import { HistoryTimestamp } from '../components/HistoryTableControls';
import InlineNotice from '../components/InlineNotice';
import SearchablePicker from '../components/SearchablePicker';
import { IconButton, IconGlyph } from '../components/WorkbenchIcons';
import { engineNames } from '../constants';
import { resolveDatasourceIcon } from '../icons';
import SystemHealthActivity, {
    type ControlPlanePanelProps
} from '../systemHealth/SystemHealthActivity';
import SystemHealthEngineView from '../systemHealth/SystemHealthEngineView';
import type { CatalogDatasourceResponse, SystemHealthResponse, SystemHealthStatus } from '../types';

type SystemHealthSectionProps = {
    hidden: boolean;
    visibleDatasources: CatalogDatasourceResponse[];
    datasourceId: string;
    onDatasourceChange: (value: string) => void;
    credentialProfile: string;
    onCredentialProfileChange: (value: string) => void;
    loading: boolean;
    error: string;
    response: SystemHealthResponse | null;
    onRefresh: () => void;
    controlPlane: ControlPlanePanelProps;
};

const views = [
    { id: 'engine', label: 'Engine health', icon: 'activity' },
    { id: 'activity', label: 'Query activity', icon: 'script' },
    { id: 'pools', label: 'Connection pools', icon: 'table' }
] as const;

const engineStatus = {
    OK: { label: 'Check passed', tone: 'success' },
    INSUFFICIENT_PRIVILEGES: { label: 'Insufficient privileges', tone: 'limited' },
    UNSUPPORTED: { label: 'Unsupported', tone: 'neutral' },
    ERROR: { label: 'Check failed', tone: 'failed' }
} satisfies Record<SystemHealthStatus, { label: string; tone: string }>;

function EngineHealth({
    response,
    loading,
    error
}: {
    response: SystemHealthResponse | null;
    loading: boolean;
    error: string;
}) {
    if (!response) {
        return error ? (
            <InlineNotice tone="error">{error}</InlineNotice>
        ) : (
            <p className="inspection-empty" role="status">
                {loading
                    ? 'Loading system health…'
                    : 'No health check yet. Refresh to check again.'}
            </p>
        );
    }

    const status =
        response.status === 'OK' && response.nodeCount > 0
            ? response.healthyNodeCount === response.nodeCount
                ? { label: 'Healthy', tone: 'success' }
                : { label: 'Degraded', tone: 'limited' }
            : engineStatus[response.status];
    return (
        <>
            <div className="health-summary" aria-label="Engine status">
                <span className={`status-pill tone-${status.tone} history-status`}>
                    {status.label}
                </span>
                {(response.status === 'OK' || response.nodeCount > 0) && (
                    <span>
                        <strong>
                            {response.healthyNodeCount.toLocaleString()} /{' '}
                            {response.nodeCount.toLocaleString()}
                        </strong>{' '}
                        nodes healthy
                    </span>
                )}
                <span className="health-summary-time">
                    Checked <HistoryTimestamp value={response.checkedAt} />
                </span>
            </div>
            {error && <InlineNotice tone="error">{error}</InlineNotice>}
            {response.status === 'INSUFFICIENT_PRIVILEGES' && (
                <InlineNotice tone="warning">
                    {response.message ?? 'Insufficient privileges for health checks.'}
                </InlineNotice>
            )}
            {response.status === 'ERROR' && (
                <InlineNotice tone="error">
                    {response.message ?? 'System health check failed.'}
                </InlineNotice>
            )}
            {response.status === 'UNSUPPORTED' && (
                <p className="health-note">
                    {response.message ?? 'Health checks are unsupported.'}
                </p>
            )}
            {(response.status === 'OK' ||
                response.nodes.length > 0 ||
                Object.keys(response.details ?? {}).length > 0) && (
                <SystemHealthEngineView response={response} />
            )}
        </>
    );
}

export default function SystemHealthSection({
    hidden,
    visibleDatasources,
    datasourceId,
    onDatasourceChange,
    credentialProfile,
    onCredentialProfileChange,
    loading,
    error,
    response: fetchedResponse,
    onRefresh,
    controlPlane: fetchedControlPlane
}: SystemHealthSectionProps) {
    const [view, setView] = useState<(typeof views)[number]['id']>('engine');
    const connections = visibleDatasources.filter(
        (datasource) => datasource.sysadminCredentialProfiles?.length
    );
    const selected = connections.find((datasource) => datasource.id === datasourceId);
    const profiles = selected?.sysadminCredentialProfiles ?? [];
    const response =
        fetchedResponse?.datasourceId === datasourceId &&
        fetchedResponse.credentialProfile === credentialProfile
            ? fetchedResponse
            : null;
    const controlPlane = {
        ...fetchedControlPlane,
        response:
            fetchedControlPlane.response?.datasourceId === datasourceId
                ? fetchedControlPlane.response
                : null
    };

    const handleTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
        const index = views.findIndex(({ id }) => id === view);
        const targets: Partial<Record<string, number>> = {
            ArrowLeft: (index + views.length - 1) % views.length,
            ArrowRight: (index + 1) % views.length,
            Home: 0,
            End: views.length - 1
        };
        const target = targets[event.key];
        if (target === undefined) return;
        event.preventDefault();
        setView(views[target].id);
        event.currentTarget.querySelectorAll('button')[target]?.focus();
    };

    return (
        <section
            className="panel history-panel system-health-panel"
            hidden={hidden}
            aria-label="System health"
        >
            <header className="inspection-heading">
                <h2>System Health</h2>
            </header>
            <div className="history-toolbar">
                <SearchablePicker
                    noun="connection"
                    triggerLabel="Connection"
                    value={datasourceId}
                    onChange={onDatasourceChange}
                    disabled={connections.length === 0}
                    searchable={connections.length > 8}
                    items={[
                        { value: '', label: 'Select connection' },
                        ...connections.map((datasource) => ({
                            value: datasource.id,
                            label: datasource.name,
                            iconLabel: engineNames[datasource.engine] ?? datasource.engine,
                            icon: resolveDatasourceIcon(datasource.engine)
                        }))
                    ]}
                />
                <div className="health-profile-picker">
                    <span aria-hidden>Profile</span>
                    <SearchablePicker
                        noun="profile"
                        triggerLabel="Credential profile"
                        value={credentialProfile}
                        onChange={onCredentialProfileChange}
                        disabled={profiles.length === 0}
                        searchable={profiles.length > 8}
                        items={
                            profiles.length
                                ? profiles.map((profile) => ({ value: profile, label: profile }))
                                : [{ value: '', label: 'Select profile' }]
                        }
                    />
                </div>
                <div className="history-toolbar-actions">
                    <IconButton
                        icon="refresh"
                        title="Refresh"
                        disabled={
                            loading || controlPlane.loading || !profiles.includes(credentialProfile)
                        }
                        onClick={() => {
                            onRefresh();
                            controlPlane.onRefresh();
                        }}
                    />
                </div>
            </div>
            {!connections.length && (
                <InlineNotice tone="warning">
                    Health checks require a sysadmin credential profile. You can mark a profile as
                    sysadmin in Connections.
                </InlineNotice>
            )}
            <div
                className="result-tabs health-tabs"
                role="tablist"
                aria-label="Health views"
                onKeyDown={handleTabKey}
            >
                {views.map(({ id, label, icon }) => (
                    <button
                        key={id}
                        id={`health-${id}-tab`}
                        type="button"
                        role="tab"
                        aria-selected={view === id}
                        aria-controls={`health-${id}-panel`}
                        tabIndex={view === id ? 0 : -1}
                        onClick={() => setView(id)}
                    >
                        <IconGlyph icon={icon} />
                        {label}
                    </button>
                ))}
            </div>

            {views.map(({ id }) => (
                <div
                    key={id}
                    id={`health-${id}-panel`}
                    className="health-view"
                    role="tabpanel"
                    aria-labelledby={`health-${id}-tab`}
                    tabIndex={0}
                    hidden={view !== id}
                >
                    {view === id &&
                        (!datasourceId ? (
                            connections.length > 0 && (
                                <p className="inspection-empty" role="status">
                                    Select a connection to view system health.
                                </p>
                            )
                        ) : id === 'engine' ? (
                            <EngineHealth response={response} loading={loading} error={error} />
                        ) : (
                            <SystemHealthActivity view={id} controlPlane={controlPlane} />
                        ))}
                </div>
            ))}
        </section>
    );
}
