import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
    buildAuditActionOptions,
    buildAuditOutcomeOptions,
    sortAuditEvents,
    sortQueryHistoryEntries
} from '../workbench/useHistoryAuditFilters';
import { useControlPlaneState } from '../workbench/useControlPlaneState';
import { hydrateStoredWorkspaceTabs, toPersistentTab } from '../workbench/useWorkspaceTabs';
import {
    invalidateWorkspaceDraftsOnLogout,
    readWorkspaceDrafts,
    workspaceDraftEpoch,
    writeWorkspaceDrafts
} from '../workbench/workspaceDraftStorage';
import type {
    AuditEventResponse,
    CatalogDatasourceResponse,
    QueryHistoryEntryResponse,
    WorkspaceTab
} from '../workbench/types';

const datasource = (id: string): CatalogDatasourceResponse => ({
    id,
    name: id,
    engine: 'STARROCKS',
    credentialProfiles: []
});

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

const auditEvent = (type: string, outcome: string, timestamp: string): AuditEventResponse => ({
    type,
    outcome,
    details: {},
    timestamp
});

describe('workspace hooks helpers', () => {
    it('restores draft SQL only for the authenticated account in the same tab session', () => {
        const original = {
            activeTabId: 'draft',
            tabs: [
                {
                    id: 'draft',
                    title: 'Draft',
                    datasourceId: 'connection-a',
                    schema: 'public',
                    queryText: 'select 1'
                }
            ]
        };
        writeWorkspaceDrafts('account-a', original);
        expect(readWorkspaceDrafts('account-a')).toEqual(original);
        expect(readWorkspaceDrafts('account-b')).toBeNull();
        expect(readWorkspaceDrafts('account-a')).toBeNull();
    });

    it('clears a stale saved snapshot if updating it runs out of storage', () => {
        const snapshot = { activeTabId: '', tabs: [] };
        expect(writeWorkspaceDrafts('account-a', snapshot)).toBe(true);
        const store = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('Storage full', 'QuotaExceededError');
        });
        try {
            expect(writeWorkspaceDrafts('account-a', snapshot)).toBe(false);
            expect(readWorkspaceDrafts('account-a')).toBeNull();
        } finally {
            store.mockRestore();
        }
    });

    it('rejects drafts written before logout in a different tab', () => {
        const snapshot = { activeTabId: '', tabs: [] };
        const epoch = workspaceDraftEpoch();
        expect(writeWorkspaceDrafts('account-a', snapshot)).toBe(true);
        const otherTab = { ...sessionStorage };
        invalidateWorkspaceDraftsOnLogout();
        Object.entries(otherTab).forEach(([key, value]) => sessionStorage.setItem(key, value));

        expect(readWorkspaceDrafts('account-a')).toBeNull();
        expect(writeWorkspaceDrafts('account-a', snapshot, epoch)).toBe(false);
    });

    it('disconnects a restored script after permission loss and preserves unbound linked scripts', () => {
        const storedTab = {
            id: 'tab-1',
            title: 'Saved',
            datasourceId: 'removed-datasource',
            resourceId: 'shared-script',
            schema: 'Viper2',
            queryText: 'select * from adUnits',
            resourceScope: 'SHARED' as const,
            resourceTags: ['ops'],
            resourceRevision: 7
        };

        const hydrated = hydrateStoredWorkspaceTabs([datasource('starrocks-prod-adhoc')], {
            activeTabId: 'tab-1',
            tabs: [
                storedTab,
                { ...storedTab, id: 'unbound-tab', resourceId: 'unbound-script', datasourceId: '' }
            ]
        });

        expect(hydrated.activeTabId).toBe('tab-1');
        expect(hydrated.tabs[0]).toMatchObject({
            datasourceId: '',
            schema: '',
            queryText: 'select * from adUnits',
            isExecuting: false,
            executionId: '',
            requestedCredentialProfile: '',
            resourceId: undefined,
            resourceRevision: undefined
        });
        expect(toPersistentTab(hydrated.tabs[1])).toMatchObject({
            datasourceId: '',
            resourceId: 'unbound-script',
            resourceRevision: 7
        });
    });

    it('serializes only persistent tab fields', () => {
        const tab = {
            id: 'tab-1',
            title: 'Query',
            datasourceId: 'starrocks-prod-adhoc',
            schema: 'Viper2',
            queryText: 'select 1',
            requestedCredentialProfile: 'admin',
            queryJustification: 'ops',
            isExecuting: true,
            statusMessage: 'running',
            errorMessage: '',
            lastRunKind: 'query',
            executionId: 'exec-1',
            executionStatus: 'RUNNING',
            queryHash: 'hash',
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
        } satisfies WorkspaceTab;

        expect(toPersistentTab(tab)).toEqual({
            id: 'tab-1',
            title: 'Query',
            datasourceId: 'starrocks-prod-adhoc',
            schema: 'Viper2',
            queryText: 'select 1',
            resourceId: undefined,
            resourceTitle: undefined,
            resourceScope: undefined,
            resourceGroupId: undefined,
            resourceFolderPath: undefined,
            resourceTags: undefined,
            resourceAllowGroupEdit: undefined,
            resourceOwner: undefined
        });
    });

    it('sorts history and audit rows by selected timestamp order', () => {
        const olderHistory = historyEntry('exec-1', '2026-07-01T10:00:00Z');
        const newerHistory = historyEntry('exec-2', '2026-07-02T10:00:00Z');
        const olderAudit = auditEvent('query.execute', 'succeeded', '2026-07-01T10:00:00Z');
        const newerAudit = auditEvent('query.cancel', 'succeeded', '2026-07-02T10:00:00Z');

        expect(sortQueryHistoryEntries([olderHistory, newerHistory], 'newest')[0].executionId).toBe(
            'exec-2'
        );
        expect(sortQueryHistoryEntries([olderHistory, newerHistory], 'oldest')[0].executionId).toBe(
            'exec-1'
        );
        expect(sortAuditEvents([olderAudit, newerAudit], 'newest')[0].type).toBe('query.cancel');
    });

    it('builds audit filter options from built-ins and loaded rows', () => {
        const events = [
            auditEvent('query.execute', 'succeeded', '2026-07-01T10:00:00Z'),
            auditEvent('custom.audit', 'custom-outcome', '2026-07-01T10:00:01Z')
        ];

        expect(buildAuditActionOptions(events)).toContain('custom.audit');
        expect(buildAuditOutcomeOptions(events)).toContain('custom-outcome');
    });

    it('keeps control-plane state behind one hook boundary', () => {
        const { result } = renderHook(() => useControlPlaneState());

        expect(result.current.controlPlaneWindowSeconds).toBe(900);
        expect(result.current.controlPlaneAutoRefresh).toBe(true);
        expect(result.current.controlPlaneResponse).toBeNull();

        act(() => {
            result.current.setControlPlaneActorFilter('ivan');
            result.current.setControlPlaneAutoRefresh(false);
        });

        expect(result.current.controlPlaneActorFilter).toBe('ivan');
        expect(result.current.controlPlaneAutoRefresh).toBe(false);
    });
});
