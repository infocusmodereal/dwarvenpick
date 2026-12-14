import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { defaultWorkspaceQuery } from './constants';
import {
    clearWorkspaceDrafts,
    readWorkspaceDrafts,
    workspaceDraftEpoch,
    workspaceDraftLogoutKey,
    writeWorkspaceDrafts
} from './workspaceDraftStorage';
import type { PersistedTabsPayload } from './workspaceDraftStorage';
import type {
    CatalogDatasourceResponse,
    PersistentWorkspaceTab,
    ResourceScriptResponse,
    WorkspaceTab
} from './types';

const createTabId = (): string => {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }

    return `tab-${Date.now()}-${Math.random().toString(16).slice(2)}`;
};

export const buildWorkspaceTab = (
    datasourceId: string,
    title: string,
    queryText = defaultWorkspaceQuery,
    resource?: ResourceScriptResponse | null
): WorkspaceTab => ({
    id: createTabId(),
    title,
    datasourceId,
    schema: '',
    resourceId: resource?.resourceId,
    resourceTitle: resource?.title,
    resourceScope: resource?.scope,
    resourceGroupId: resource?.groupId ?? undefined,
    resourceFolderPath: resource?.folderPath,
    resourceTags: resource?.tags ?? [],
    resourceAllowGroupEdit: resource?.allowGroupEdit,
    resourceOwner: resource?.owner,
    resourceRevision: resource?.currentRevision,
    requestedCredentialProfile: '',
    queryJustification: '',
    queryText,
    isExecuting: false,
    statusMessage: '',
    errorMessage: '',
    lastRunKind: 'query',
    executionId: '',
    executionStatus: '',
    queryHash: '',
    resultColumns: [],
    resultRows: [],
    nextPageToken: '',
    currentPageToken: '',
    previousPageTokens: [],
    rowLimitReached: false,
    submittedAt: '',
    startedAt: '',
    completedAt: '',
    rowCount: 0,
    columnCount: 0,
    maxRowsPerQuery: 0,
    maxExportRows: undefined,
    maxRuntimeSeconds: 0,
    credentialProfile: '',
    scriptSummary: null
});

export const toPersistentTab = (tab: WorkspaceTab): PersistentWorkspaceTab => ({
    id: tab.id,
    title: tab.title,
    datasourceId: tab.datasourceId,
    schema: tab.schema,
    queryText: tab.queryText,
    resourceId: tab.resourceId,
    resourceTitle: tab.resourceTitle,
    resourceScope: tab.resourceScope,
    resourceGroupId: tab.resourceGroupId,
    resourceFolderPath: tab.resourceFolderPath,
    resourceTags: tab.resourceTags,
    resourceAllowGroupEdit: tab.resourceAllowGroupEdit,
    resourceRevision: tab.resourceRevision,
    resourceOwner: tab.resourceOwner
});

export const hydrateStoredWorkspaceTabs = (
    datasources: CatalogDatasourceResponse[],
    stored: PersistedTabsPayload | null = null
): { activeTabId: string; tabs: WorkspaceTab[] } => {
    const allowedDatasourceIds = new Set(datasources.map((datasource) => datasource.id));
    const fallbackDatasourceId = datasources[0]?.id ?? '';

    const hydratedTabs =
        stored?.tabs
            .filter((tab) => tab && typeof tab.id === 'string' && typeof tab.title === 'string')
            .map<WorkspaceTab>((tab) => ({
                id: tab.id,
                title: tab.title.trim() || 'Query',
                datasourceId: typeof tab.datasourceId === 'string' ? tab.datasourceId : '',
                schema: typeof tab.schema === 'string' ? tab.schema : '',
                resourceId:
                    typeof tab.resourceId === 'string' && tab.resourceId.trim()
                        ? tab.resourceId
                        : undefined,
                resourceTitle:
                    typeof tab.resourceTitle === 'string' && tab.resourceTitle.trim()
                        ? tab.resourceTitle
                        : undefined,
                resourceScope:
                    tab.resourceScope === 'PRIVATE' || tab.resourceScope === 'SHARED'
                        ? tab.resourceScope
                        : undefined,
                resourceGroupId:
                    typeof tab.resourceGroupId === 'string' && tab.resourceGroupId.trim()
                        ? tab.resourceGroupId
                        : undefined,
                resourceFolderPath:
                    typeof tab.resourceFolderPath === 'string' ? tab.resourceFolderPath : undefined,
                resourceTags: Array.isArray(tab.resourceTags) ? tab.resourceTags : [],
                resourceAllowGroupEdit:
                    typeof tab.resourceAllowGroupEdit === 'boolean'
                        ? tab.resourceAllowGroupEdit
                        : undefined,
                resourceRevision:
                    typeof tab.resourceRevision === 'number' ? tab.resourceRevision : undefined,
                resourceOwner:
                    typeof tab.resourceOwner === 'string' && tab.resourceOwner.trim()
                        ? tab.resourceOwner
                        : undefined,
                requestedCredentialProfile: '',
                queryJustification: '',
                queryText:
                    typeof tab.queryText === 'string' ? tab.queryText : defaultWorkspaceQuery,
                isExecuting: false,
                statusMessage: '',
                errorMessage: '',
                lastRunKind: 'query',
                executionId: '',
                executionStatus: '',
                queryHash: '',
                resultColumns: [],
                resultRows: [],
                nextPageToken: '',
                currentPageToken: '',
                previousPageTokens: [],
                rowLimitReached: false,
                submittedAt: '',
                startedAt: '',
                completedAt: '',
                rowCount: 0,
                columnCount: 0,
                maxRowsPerQuery: 0,
                maxRuntimeSeconds: 0,
                credentialProfile: '',
                scriptSummary: null
            }))
            .map((tab) => disconnectUnavailableTab(tab, allowedDatasourceIds)) ?? [];

    const tabs =
        hydratedTabs.length > 0
            ? hydratedTabs
            : [buildWorkspaceTab(fallbackDatasourceId, 'Query 1')];
    const activeCandidate = stored?.activeTabId ?? '';
    const activeTabId = tabs.some((tab) => tab.id === activeCandidate)
        ? activeCandidate
        : tabs[0].id;

    return { activeTabId, tabs };
};

export const unlinkWorkspaceTabResource = (tab: WorkspaceTab): WorkspaceTab => ({
    ...tab,
    resourceId: undefined,
    resourceTitle: undefined,
    resourceScope: undefined,
    resourceGroupId: undefined,
    resourceFolderPath: undefined,
    resourceTags: [],
    resourceAllowGroupEdit: undefined,
    resourceRevision: undefined,
    resourceOwner: undefined
});

function disconnectUnavailableTab(tab: WorkspaceTab, allowedIds: Set<string>): WorkspaceTab {
    if (!tab.datasourceId || allowedIds.has(tab.datasourceId)) return tab;
    return {
        ...(tab.resourceId ? unlinkWorkspaceTabResource(tab) : tab),
        datasourceId: '',
        schema: '',
        requestedCredentialProfile: '',
        queryJustification: '',
        errorMessage: 'Connection access changed. Select a permitted connection before running.',
        statusMessage: ''
    };
}

export const useWorkspaceTabs = (visibleDatasources: CatalogDatasourceResponse[]) => {
    const [workspaceTabs, setWorkspaceTabs] = useState<WorkspaceTab[]>([]);
    const [activeTabId, setActiveTabId] = useState('');
    const [tabsHydrated, setTabsHydrated] = useState(false);
    const [draftOwner, setDraftOwner] = useState<string | null>(null);
    const [rememberDrafts, setRememberDrafts] = useState(false);
    const [draftStorageError, setDraftStorageError] = useState(false);
    const draftEpoch = useRef('');
    const workspaceTabsRef = useRef<WorkspaceTab[]>([]);

    const activeTab = useMemo(
        () => workspaceTabs.find((tab) => tab.id === activeTabId) ?? null,
        [activeTabId, workspaceTabs]
    );

    useLayoutEffect(() => {
        workspaceTabsRef.current = workspaceTabs;
        return () => {
            workspaceTabsRef.current = [];
        };
    }, [workspaceTabs]);

    const hydrateWorkspaceTabs = useCallback(
        (datasources: CatalogDatasourceResponse[], userId?: string | null) => {
            draftEpoch.current = workspaceDraftEpoch();
            const stored = readWorkspaceDrafts(userId);
            const hydrated = hydrateStoredWorkspaceTabs(datasources, stored);
            setDraftOwner(userId ?? null);
            setRememberDrafts(stored !== null);
            setWorkspaceTabs(hydrated.tabs);
            setActiveTabId(hydrated.activeTabId);
            setTabsHydrated(true);
        },
        []
    );

    const updateWorkspaceTab = useCallback(
        (tabId: string, updater: (tab: WorkspaceTab) => WorkspaceTab) => {
            setWorkspaceTabs((currentTabs) =>
                currentTabs.map((tab) => (tab.id === tabId ? updater(tab) : tab))
            );
        },
        []
    );

    useEffect(() => {
        if (!tabsHydrated) return;
        if (!rememberDrafts || !draftOwner) {
            clearWorkspaceDrafts();
            return;
        }

        const saved = writeWorkspaceDrafts(
            draftOwner,
            { activeTabId, tabs: workspaceTabs.map(toPersistentTab) },
            draftEpoch.current
        );
        setDraftStorageError(!saved);
        if (!saved) setRememberDrafts(false);
    }, [activeTabId, draftOwner, rememberDrafts, tabsHydrated, workspaceTabs]);

    useEffect(() => {
        const handleLogoutFromAnotherTab = (event: StorageEvent) => {
            if (event.key !== workspaceDraftLogoutKey) return;
            clearWorkspaceDrafts();
            setRememberDrafts(false);
        };
        window.addEventListener('storage', handleLogoutFromAnotherTab);
        return () => window.removeEventListener('storage', handleLogoutFromAnotherTab);
    }, []);

    useEffect(() => {
        if (workspaceTabs.length === 0) {
            return;
        }

        if (!workspaceTabs.some((tab) => tab.id === activeTabId)) {
            setActiveTabId(workspaceTabs[0].id);
        }
    }, [activeTabId, workspaceTabs]);

    useEffect(() => {
        if (!tabsHydrated) {
            return;
        }

        const permittedDatasourceIds = new Set(
            visibleDatasources.map((datasource) => datasource.id)
        );
        setWorkspaceTabs((currentTabs) =>
            currentTabs.map((tab) => disconnectUnavailableTab(tab, permittedDatasourceIds))
        );
    }, [tabsHydrated, visibleDatasources]);

    return {
        activeTab,
        activeTabId,
        draftStorageError,
        hydrateWorkspaceTabs,
        rememberDrafts,
        setRememberDrafts,
        setActiveTabId,
        setWorkspaceTabs,
        tabsHydrated,
        updateWorkspaceTab,
        workspaceTabs,
        workspaceTabsRef
    };
};
