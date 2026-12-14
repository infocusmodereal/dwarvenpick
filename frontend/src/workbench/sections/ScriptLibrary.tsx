import { useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import type {
    ResourceEditorConflict,
    ResourceOpenRequest,
    ResourceScriptResponse,
    ResourceScriptSummaryResponse
} from '../types';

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
    onStartCreate: (folderPath: string) => void;
    onSeedFromActiveTab: (folderPath?: string) => void;
    canSeedFromActiveTab: boolean;
    activeTabLabel: string;
    onOpenResource: (request: ResourceOpenRequest) => void;
    openingResource: boolean;
    resourcePreview: ResourceScriptResponse | null;
    resourceEditorConflict: ResourceEditorConflict | null;
    resolveResourceDatasourceId: (resource: Script) => string;
    onUseResourceEditorVersion: (conflict: ResourceEditorConflict) => void;
    onCancelResourceOpen: () => void;
    onEditResource: (resource: Script) => void;
    onDuplicateResource: (resource: Script) => void;
    onDeleteResource: (resourceId: string) => void;
};

const listLimit = 1000;
const spaceOptions = [
    { value: 'all', label: 'All spaces' },
    { value: 'private', label: 'Private' },
    { value: 'shared', label: 'Shared' }
];

function listFolder(resources: Script[], folder: string, searching: boolean) {
    const prefix = folder ? `${folder}/` : '';
    const folders = new Set<string>();
    const scripts: Script[] = [];
    for (const script of resources) {
        if (script.folderPath === folder || (searching && script.folderPath.startsWith(prefix))) {
            scripts.push(script);
        } else if (script.folderPath.startsWith(prefix)) {
            folders.add(script.folderPath.slice(prefix.length).split('/')[0]);
        }
    }
    return { folders: [...folders].sort((a, b) => a.localeCompare(b)), scripts };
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
    openingResource,
    resourcePreview,
    resourceEditorConflict,
    resolveResourceDatasourceId,
    onUseResourceEditorVersion,
    onCancelResourceOpen,
    onEditResource,
    onDuplicateResource,
    onDeleteResource
}: ScriptLibraryProps) {
    const [folder, setFolder] = useState('');
    const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
    const [selectedId, setSelectedId] = useState('');
    const selectedTrigger = useRef<HTMLButtonElement | null>(null);

    const folderLocation = useRef<HTMLSpanElement>(null);
    const pageTitle = useRef<HTMLHeadingElement>(null);
    const tableWrap = useRef<HTMLDivElement>(null);
    const cancelPendingRequest = useRef<HTMLButtonElement>(null);
    const conflictActions = useRef<HTMLDivElement>(null);
    const focusLocation = useRef(false);
    const searching = Boolean(resourceSearchInput.trim());
    const { folders, scripts: visibleScripts } = useMemo(
        () => listFolder(resources, folder, searching),
        [resources, folder, searching]
    );
    const path = folder ? folder.split('/') : [];
    const itemCount = [
        folders.length > 0
            ? `${folders.length.toLocaleString()} ${folders.length === 1 ? 'folder' : 'folders'}`
            : '',
        visibleScripts.length > 0
            ? `${visibleScripts.length.toLocaleString()} ${visibleScripts.length === 1 ? 'script' : 'scripts'}`
            : ''
    ]
        .filter(Boolean)
        .join(' · ');

    useLayoutEffect(() => {
        if (!focusLocation.current) return;
        focusLocation.current = false;
        if (tableWrap.current) {
            tableWrap.current.scrollTop = 0;
            tableWrap.current.scrollLeft = 0;
        }
        (folder ? folderLocation.current : pageTitle.current)?.focus({ preventScroll: true });
    }, [folder]);

    const openFolder = (next: string) => {
        focusLocation.current = true;
        setSelectedId('');
        setFolder(next);
    };
    const selected = visibleScripts.find((script) => script.resourceId === selectedId);
    const visibleSelectionId = hidden ? undefined : selected?.resourceId;
    useLayoutEffect(() => {
        if (visibleSelectionId) return onCancelResourceOpen;
    }, [visibleSelectionId, onCancelResourceOpen]);
    const extraFilterCount = [
        resourceTagFilter.trim(),
        resourceGroupFilter,
        resourceDatasourceFilter
    ].filter(Boolean).length;
    const hasFilters = Boolean(searching || resourceScopeFilter !== 'all' || extraFilterCount);
    const connections = resourceDatasourceOptions.map(({ id, name }) => ({
        value: id,
        label: name
    }));
    const fullPreview =
        resourcePreview &&
        selected?.resourceId === resourcePreview.resourceId &&
        selected.currentRevision === resourcePreview.currentRevision
            ? resourcePreview
            : null;
    const previewSql = fullPreview?.sql ?? selected?.sqlPreview ?? '';
    const datasourceId = selected ? resolveResourceDatasourceId(selected) : '';
    const displayConnection = (id: string) =>
        resourceDatasourceOptions.find((connection) => connection.id === id)?.name ??
        (id || 'No connection selected');
    const conflict =
        resourceEditorConflict &&
        selected?.resourceId === resourceEditorConflict.resourceId &&
        selected.currentRevision === resourceEditorConflict.revision
            ? resourceEditorConflict
            : null;
    const conflictVerb = conflict?.runImmediately ? 'Run' : 'Open';
    const savedVersionAction = `${conflictVerb} saved revision`;
    const editorVersionAction = `${conflictVerb} editor version`;
    useLayoutEffect(() => {
        if (openingResource) cancelPendingRequest.current?.focus();
        else if (conflict) conflictActions.current?.focus();
    }, [conflict, openingResource]);
    const requestOpen = (runImmediately: boolean, useSavedVersion = false) => {
        if (selected) {
            onOpenResource({
                summary: selected,
                sql: previewSql,
                datasourceId,
                runImmediately,
                useSavedVersion
            });
        }
    };
    const closeDetails = () => {
        setSelectedId('');
        selectedTrigger.current?.focus();
    };
    const clearFilters = () => {
        setSelectedId('');
        onResourceScopeFilterChange('all');
        onResourceSearchInputChange('');
        onResourceTagFilterChange('');
        onResourceGroupFilterChange('');
        onResourceDatasourceFilterChange('');
    };

    return (
        <section className="panel history-panel scripts-panel" hidden={hidden} aria-label="Scripts">
            <header className="inspection-heading">
                <h2 ref={pageTitle} tabIndex={-1}>
                    Scripts
                </h2>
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
                        onClick={() => onSeedFromActiveTab(folder || undefined)}
                        disabled={!canSeedFromActiveTab}
                    />
                    <LabeledActionButton
                        icon="new"
                        label="New script"
                        title="Create a script"
                        onClick={() => onStartCreate(folder)}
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
            {folder && (
                <nav className="script-folder-path" aria-label="Script folders">
                    <ol>
                        <li>
                            <button
                                type="button"
                                className="history-clear"
                                onClick={() => openFolder('')}
                            >
                                All scripts
                            </button>
                        </li>
                        {path.map((segment, index) => {
                            const segmentPath = path.slice(0, index + 1).join('/');
                            return (
                                <li key={segmentPath}>
                                    <span className="script-folder-separator" aria-hidden>
                                        /
                                    </span>
                                    {segmentPath === folder ? (
                                        <span
                                            ref={folderLocation}
                                            tabIndex={-1}
                                            aria-current="page"
                                        >
                                            {segment}
                                        </span>
                                    ) : (
                                        <button
                                            type="button"
                                            className="history-clear"
                                            onClick={() => openFolder(segmentPath)}
                                        >
                                            {segment}
                                        </button>
                                    )}
                                </li>
                            );
                        })}
                    </ol>
                </nav>
            )}
            {resourceError && <InlineNotice tone="error">{resourceError}</InlineNotice>}
            {!itemCount ? (
                <p className="inspection-empty" role="status">
                    {loadingResources
                        ? 'Loading scripts…'
                        : resourceError
                          ? ''
                          : hasFilters
                            ? 'No scripts match these filters.'
                            : folder
                              ? 'No scripts in this folder.'
                              : 'No scripts yet.'}
                </p>
            ) : (
                <div className={`history-split${selected ? ' has-selection' : ''}`}>
                    <div
                        className="history-table-wrap"
                        aria-busy={loadingResources}
                        ref={tableWrap}
                    >
                        <table className="result-table history-table history-inspection-table script-list-table">
                            <thead>
                                <tr>
                                    <th scope="col">Name</th>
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
                                {folders.map((name) => (
                                    <tr key={`folder:${name}`}>
                                        <td colSpan={4}>
                                            <button
                                                type="button"
                                                className="history-row-trigger script-title-trigger script-folder-trigger"
                                                aria-label={`Open folder ${name}`}
                                                onClick={() =>
                                                    openFolder(folder ? `${folder}/${name}` : name)
                                                }
                                            >
                                                <IconGlyph icon="folder" />
                                                <strong className="history-cell-text" title={name}>
                                                    {name}
                                                </strong>
                                            </button>
                                        </td>
                                    </tr>
                                ))}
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
                                                    <IconGlyph icon="file-text" />
                                                    <span className="script-title-text">
                                                        <strong
                                                            className="history-cell-text"
                                                            title={script.title}
                                                        >
                                                            {script.title}
                                                        </strong>
                                                        {searching &&
                                                            script.folderPath !== folder && (
                                                                <small
                                                                    className="history-cell-text"
                                                                    title={script.folderPath}
                                                                >
                                                                    {script.folderPath}
                                                                </small>
                                                            )}
                                                    </span>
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
                                {!conflict && (
                                    <>
                                        <LabeledActionButton
                                            icon="file-text"
                                            label="Open in editor"
                                            title="Open in editor"
                                            onClick={() => requestOpen(false)}
                                            disabled={openingResource}
                                        />
                                        <LabeledActionButton
                                            icon="play"
                                            label="Run"
                                            title="Run script"
                                            onClick={() => requestOpen(true)}
                                            disabled={
                                                openingResource || !selected.permissions.canExecute
                                            }
                                        />
                                    </>
                                )}
                                {!openingResource && (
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
                                                onClick={() =>
                                                    onDeleteResource(selected.resourceId)
                                                }
                                            >
                                                Delete
                                            </button>
                                        )}
                                    </HistoryDisclosure>
                                )}
                            </div>
                            {openingResource && (
                                <div className="history-detail-actions script-detail-actions">
                                    <InlineNotice tone="info">
                                        Checking saved script...
                                    </InlineNotice>
                                    <button
                                        ref={cancelPendingRequest}
                                        type="button"
                                        className="history-clear"
                                        onClick={onCancelResourceOpen}
                                    >
                                        Cancel
                                    </button>
                                </div>
                            )}
                            <h4 className="script-preview-label">
                                {conflict ? 'Saved SQL' : 'SQL preview'}
                            </h4>
                            <pre className="history-detail-sql">
                                {previewSql || 'Empty script'}
                                {!fullPreview &&
                                previewSql &&
                                selected.sqlLength > previewSql.length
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
                                    <dt>
                                        {selected.datasourceId ? 'Connection' : 'Run connection'}
                                    </dt>
                                    <dd>{displayConnection(datasourceId)}</dd>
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
                            {conflict && (
                                <>
                                    <InlineNotice tone="info">
                                        The open editor tab differs from the saved script. The saved
                                        version opens in a separate local tab.
                                    </InlineNotice>
                                    <h4 className="script-preview-label">Editor SQL</h4>
                                    <pre className="history-detail-sql">
                                        {conflict.editor.queryText || 'Empty script'}
                                    </pre>
                                    <dl className="history-detail-fields">
                                        <div>
                                            <dt>Editor connection</dt>
                                            <dd>
                                                {displayConnection(conflict.editor.datasourceId)}
                                            </dd>
                                        </div>
                                    </dl>
                                    <div
                                        ref={conflictActions}
                                        tabIndex={-1}
                                        className="history-detail-actions script-detail-actions"
                                    >
                                        <LabeledActionButton
                                            icon={conflict.runImmediately ? 'play' : 'file-text'}
                                            label={savedVersionAction}
                                            title={savedVersionAction}
                                            onClick={() =>
                                                requestOpen(conflict.runImmediately, true)
                                            }
                                            disabled={openingResource}
                                        />
                                        <LabeledActionButton
                                            icon={conflict.runImmediately ? 'play' : 'file-text'}
                                            label={editorVersionAction}
                                            title={editorVersionAction}
                                            onClick={() => onUseResourceEditorVersion(conflict)}
                                            disabled={openingResource}
                                        />
                                        <button
                                            type="button"
                                            className="history-clear"
                                            onClick={onCancelResourceOpen}
                                        >
                                            Cancel
                                        </button>
                                    </div>
                                </>
                            )}
                        </HistoryDetailsPanel>
                    )}
                </div>
            )}
            {(itemCount || resources.length >= listLimit) && (
                <footer className="inspection-footer history-footer">
                    <span>{itemCount}</span>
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
