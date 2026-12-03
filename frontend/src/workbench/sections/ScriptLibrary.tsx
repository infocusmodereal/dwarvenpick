import { useMemo, useRef, useState } from 'react';
import HistoryDetailsPanel from '../components/HistoryDetailsPanel';
import HistoryDisclosure from '../components/HistoryDisclosure';
import { HistoryTimestamp } from '../components/HistoryTableControls';
import InlineNotice from '../components/InlineNotice';
import SearchablePicker from '../components/SearchablePicker';
import {
    EditorTabMenuIcon,
    IconButton,
    IconGlyph,
    LabeledActionButton
} from '../components/WorkbenchIcons';
import type { ResourceScriptSummaryResponse } from '../types';

type Script = ResourceScriptSummaryResponse;

export type ScriptLibraryProps = {
    hidden: boolean;
    resourceScopeFilter: 'all' | 'private' | 'shared';
    onResourceScopeFilterChange: (scope: 'all' | 'private' | 'shared') => void;
    resourceSearchInput: string;
    onResourceSearchInputChange: (value: string) => void;
    resourceTagFilter: string;
    onResourceTagFilterChange: (value: string) => void;
    resourceGroupFilter: string;
    onResourceGroupFilterChange: (value: string) => void;
    resourceGroupOptions: string[];
    resourceDatasourceFilter: string;
    onResourceDatasourceFilterChange: (value: string) => void;
    resourceDatasourceOptions: { id: string; name: string }[];
    loadingResources: boolean;
    onRefresh: () => void;
    resources: Script[];
    resourceError: string;
    onStartCreate: () => void;
    onSeedFromActiveTab: () => void;
    canSeedFromActiveTab: boolean;
    activeTabLabel: string;
    onOpenResource: (resource: Script, runImmediately: boolean) => void;
    onEditResource: (resource: Script) => void;
    onDuplicateResource: (resource: Script) => void;
    onDeleteResource: (resourceId: string) => void;
};

const unfiled = '__unfiled__';
const listLimit = 1000;
const spaceOptions = [
    { value: 'all', label: 'All spaces' },
    { value: 'private', label: 'Private' },
    { value: 'shared', label: 'Shared' }
];

function folderOptions(resources: Script[]) {
    const paths = new Set<string>();
    let hasUnfiled = false;
    for (const { folderPath } of resources) {
        let path = '';
        for (const part of folderPath.split('/').filter(Boolean)) {
            path = path ? `${path}/${part}` : part;
            paths.add(path);
        }
        if (!path) hasUnfiled = true;
    }
    return [
        { value: '', label: 'All folders' },
        ...[...paths]
            .sort((a, b) => a.localeCompare(b))
            .map((path) => ({ value: path, label: path })),
        ...(hasUnfiled ? [{ value: unfiled, label: 'No folder' }] : [])
    ];
}

export default function ScriptLibrary({
    hidden,
    resourceScopeFilter,
    onResourceScopeFilterChange,
    resourceSearchInput,
    onResourceSearchInputChange,
    resourceTagFilter,
    onResourceTagFilterChange,
    resourceGroupFilter,
    onResourceGroupFilterChange,
    resourceGroupOptions,
    resourceDatasourceFilter,
    onResourceDatasourceFilterChange,
    resourceDatasourceOptions,
    loadingResources,
    onRefresh,
    resources,
    resourceError,
    onStartCreate,
    onSeedFromActiveTab,
    canSeedFromActiveTab,
    activeTabLabel,
    onOpenResource,
    onEditResource,
    onDuplicateResource,
    onDeleteResource
}: ScriptLibraryProps) {
    const [folder, setFolder] = useState('');
    const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
    const [selectedId, setSelectedId] = useState('');
    const selectedTrigger = useRef<HTMLButtonElement | null>(null);

    const folders = useMemo(() => folderOptions(resources), [resources]);
    const visibleScripts = useMemo(
        () =>
            !folder
                ? resources
                : resources.filter(({ folderPath }) =>
                      folder === unfiled
                          ? !folderPath.trim()
                          : folderPath === folder || folderPath.startsWith(`${folder}/`)
                  ),
        [folder, resources]
    );
    const selected = visibleScripts.find((script) => script.resourceId === selectedId);
    const extraFilterCount = [
        resourceTagFilter.trim(),
        resourceGroupFilter,
        resourceDatasourceFilter
    ].filter(Boolean).length;
    const hasFilters = Boolean(
        resourceSearchInput.trim() || resourceScopeFilter !== 'all' || folder || extraFilterCount
    );
    const connections = resourceDatasourceOptions.map(({ id, name }) => ({
        value: id,
        label: name
    }));
    const closeDetails = () => {
        setSelectedId('');
        selectedTrigger.current?.focus();
    };
    const clearFilters = () => {
        setSelectedId('');
        setFolder('');
        onResourceScopeFilterChange('all');
        onResourceSearchInputChange('');
        onResourceTagFilterChange('');
        onResourceGroupFilterChange('');
        onResourceDatasourceFilterChange('');
    };

    return (
        <section className="panel history-panel scripts-panel" hidden={hidden} aria-label="Scripts">
            <header className="inspection-heading">
                <h2>Scripts</h2>
            </header>
            <div className="history-toolbar">
                <label className="inspection-search">
                    <IconGlyph icon="search" />
                    <input
                        type="search"
                        aria-label="Search scripts"
                        placeholder="Search scripts"
                        value={resourceSearchInput}
                        onChange={(event) => onResourceSearchInputChange(event.target.value)}
                    />
                </label>
                <SearchablePicker
                    noun="space"
                    triggerLabel="Space"
                    value={resourceScopeFilter}
                    onChange={(value) =>
                        onResourceScopeFilterChange(
                            value as ScriptLibraryProps['resourceScopeFilter']
                        )
                    }
                    searchable={false}
                    items={spaceOptions}
                />
                {(folder || folders.some(({ value }) => value && value !== unfiled)) && (
                    <SearchablePicker
                        noun="folder"
                        triggerLabel="Folder"
                        value={folder}
                        onChange={setFolder}
                        items={
                            folder && !folders.some(({ value }) => value === folder)
                                ? [
                                      ...folders,
                                      {
                                          value: folder,
                                          label: folder === unfiled ? 'No folder' : folder
                                      }
                                  ]
                                : folders
                        }
                        searchable={folders.length > 8}
                    />
                )}
                <button
                    type="button"
                    className="script-filters-toggle"
                    aria-expanded={moreFiltersOpen}
                    aria-controls="script-extra-filters"
                    onClick={() => setMoreFiltersOpen((open) => !open)}
                >
                    {extraFilterCount ? `Filters (${extraFilterCount})` : 'Filters'}
                    <IconGlyph icon="chevron-down" />
                </button>
                {hasFilters && (
                    <button type="button" className="history-clear" onClick={clearFilters}>
                        Clear filters
                    </button>
                )}
                <div className="history-toolbar-actions">
                    <IconButton
                        icon="refresh"
                        title="Refresh scripts"
                        onClick={onRefresh}
                        disabled={loadingResources}
                    />
                    <LabeledActionButton
                        icon="file-text"
                        label="From active tab"
                        title={
                            canSeedFromActiveTab
                                ? `Load SQL from ${activeTabLabel}`
                                : 'Open a query tab first'
                        }
                        onClick={onSeedFromActiveTab}
                        disabled={!canSeedFromActiveTab}
                    />
                    <LabeledActionButton
                        icon="new"
                        label="New script"
                        title="Create a script"
                        onClick={onStartCreate}
                        variant="primary"
                    />
                </div>
            </div>
            <div
                id="script-extra-filters"
                className="history-toolbar script-extra-filters"
                hidden={!moreFiltersOpen}
            >
                <label className="inspection-search">
                    <IconGlyph icon="search" />
                    <input
                        type="search"
                        aria-label="Filter scripts by tag"
                        placeholder="Filter by tag"
                        value={resourceTagFilter}
                        onChange={(event) => onResourceTagFilterChange(event.target.value)}
                    />
                </label>
                <SearchablePicker
                    noun="group"
                    triggerLabel="Group"
                    value={resourceGroupFilter}
                    onChange={onResourceGroupFilterChange}
                    items={[
                        { value: '', label: 'All groups' },
                        ...resourceGroupOptions.map((group) => ({ value: group, label: group }))
                    ]}
                    searchable={resourceGroupOptions.length > 8}
                />
                <SearchablePicker
                    noun="connection"
                    triggerLabel="Connection"
                    value={resourceDatasourceFilter}
                    onChange={onResourceDatasourceFilterChange}
                    items={[{ value: '', label: 'All connections' }, ...connections]}
                    searchable={connections.length > 8}
                />
            </div>
            {resourceError && <InlineNotice tone="error">{resourceError}</InlineNotice>}
            {visibleScripts.length === 0 ? (
                <p className="inspection-empty" role="status">
                    {loadingResources
                        ? 'Loading scripts…'
                        : resourceError
                          ? ''
                          : hasFilters
                            ? 'No scripts match these filters.'
                            : 'No scripts yet.'}
                </p>
            ) : (
                <div className={`history-split${selected ? ' has-selection' : ''}`}>
                    <div className="history-table-wrap" aria-busy={loadingResources}>
                        <table className="result-table history-table history-inspection-table script-list-table">
                            <thead>
                                <tr>
                                    <th scope="col">Script</th>
                                    <th scope="col" className="script-owner-column">
                                        Owner
                                    </th>
                                    <th scope="col" className="script-space-column">
                                        Space
                                    </th>
                                    <th
                                        scope="col"
                                        className="history-submitted-column"
                                        aria-sort="descending"
                                    >
                                        Updated
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {visibleScripts.map((script) => {
                                    const current = script.resourceId === selectedId;
                                    const select = (trigger: HTMLButtonElement | null) => {
                                        if (!trigger) return;
                                        selectedTrigger.current = trigger;
                                        setSelectedId(script.resourceId);
                                    };
                                    return (
                                        <tr
                                            key={script.resourceId}
                                            className={`history-inspectable-row${current ? ' is-selected' : ''}`}
                                            onClick={(event) =>
                                                select(event.currentTarget.querySelector('button'))
                                            }
                                        >
                                            <td>
                                                <button
                                                    type="button"
                                                    className="history-row-trigger script-title-trigger"
                                                    aria-label={`Inspect script ${script.title}`}
                                                    aria-expanded={current}
                                                    aria-controls={
                                                        current ? 'script-details' : undefined
                                                    }
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        select(event.currentTarget);
                                                    }}
                                                >
                                                    <strong
                                                        className="history-cell-text"
                                                        title={script.title}
                                                    >
                                                        {script.title}
                                                    </strong>
                                                    {script.folderPath && (
                                                        <small
                                                            className="history-cell-text"
                                                            title={script.folderPath}
                                                        >
                                                            {script.folderPath}
                                                        </small>
                                                    )}
                                                </button>
                                            </td>
                                            <td>
                                                <span
                                                    className="history-cell-text"
                                                    title={script.owner}
                                                >
                                                    {script.owner}
                                                </span>
                                            </td>
                                            <td>
                                                {script.scope === 'PRIVATE' ? 'Private' : 'Shared'}
                                            </td>
                                            <td>
                                                <HistoryTimestamp value={script.updatedAt} />
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    {selected && (
                        <HistoryDetailsPanel
                            key={selected.resourceId}
                            id="script-details"
                            title={selected.title}
                            onClose={closeDetails}
                        >
                            <div className="history-detail-actions script-detail-actions">
                                <LabeledActionButton
                                    icon="file-text"
                                    label="Open in editor"
                                    title="Open in editor"
                                    onClick={() => onOpenResource(selected, false)}
                                />
                                <LabeledActionButton
                                    icon="play"
                                    label="Run"
                                    title="Run script"
                                    onClick={() => onOpenResource(selected, true)}
                                    disabled={!selected.permissions.canExecute}
                                />
                                <HistoryDisclosure
                                    label="More actions"
                                    end
                                    trigger={<EditorTabMenuIcon />}
                                >
                                    {selected.permissions.canShare && (
                                        <button
                                            type="button"
                                            onClick={() => onEditResource(selected)}
                                        >
                                            Edit
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => onDuplicateResource(selected)}
                                    >
                                        Duplicate
                                    </button>
                                    {selected.permissions.canDelete && (
                                        <button
                                            type="button"
                                            className="script-delete"
                                            onClick={() => onDeleteResource(selected.resourceId)}
                                        >
                                            Delete
                                        </button>
                                    )}
                                </HistoryDisclosure>
                            </div>
                            <h4 className="script-preview-label">SQL preview</h4>
                            <pre className="history-detail-sql">
                                {selected.sqlPreview || 'Empty script'}
                                {selected.sqlPreview &&
                                selected.sqlLength > selected.sqlPreview.length
                                    ? '…'
                                    : ''}
                            </pre>
                            <dl className="history-detail-fields">
                                {selected.groupId && (
                                    <div>
                                        <dt>Group</dt>
                                        <dd>{selected.groupId}</dd>
                                    </div>
                                )}
                                <div>
                                    <dt>Connection</dt>
                                    <dd>
                                        {connections.find(
                                            ({ value }) => value === selected.datasourceId
                                        )?.label ??
                                            selected.datasourceId ??
                                            'No fixed connection'}
                                    </dd>
                                </div>
                                <div>
                                    <dt>Revision</dt>
                                    <dd>
                                        r{selected.currentRevision} · {selected.versionCount} saved
                                    </dd>
                                </div>
                                {selected.tags.length > 0 && (
                                    <div>
                                        <dt>Tags</dt>
                                        <dd>{selected.tags.join(', ')}</dd>
                                    </div>
                                )}
                            </dl>
                        </HistoryDetailsPanel>
                    )}
                </div>
            )}
            {(visibleScripts.length > 0 || resources.length >= listLimit) && (
                <footer className="inspection-footer history-footer">
                    <span>
                        {visibleScripts.length.toLocaleString()}{' '}
                        {visibleScripts.length === 1 ? 'script' : 'scripts'}
                    </span>
                    {resources.length >= listLimit && (
                        <span>
                            Showing up to {listLimit.toLocaleString()} scripts. Narrow filters to
                            find older matches.
                        </span>
                    )}
                </footer>
            )}
        </section>
    );
}
