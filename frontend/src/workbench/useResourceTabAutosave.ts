import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { withQueryRequestTimeout } from './queryRequest';
import type { ResourceScriptResponse, WorkspaceTab } from './types';

type AutosaveState = { saving: true } | { error: string };

type ObservedDraft = {
    snapshot: string;
    timer?: number;
};

type ResourceTabAutosaveOptions = {
    tabs: WorkspaceTab[];
    tabsRef: RefObject<WorkspaceTab[]>;
    snapshots: RefObject<Record<string, string>>;
    snapshotFor: (tab: WorkspaceTab) => string;
    loadResource: (resourceId: string, signal: AbortSignal) => Promise<ResourceScriptResponse>;
    saveResource: (tab: WorkspaceTab, signal: AbortSignal) => Promise<ResourceScriptResponse>;
    updateTab: (id: string, update: (tab: WorkspaceTab) => WorkspaceTab) => void;
    onSaved: (resource: ResourceScriptResponse) => void;
};

const sameResourceRevision = (current: WorkspaceTab | undefined, previous: WorkspaceTab) =>
    current?.resourceId === previous.resourceId &&
    current?.resourceRevision === previous.resourceRevision;

export function useResourceTabAutosave({
    tabs,
    tabsRef,
    snapshots,
    snapshotFor,
    loadResource,
    saveResource,
    updateTab,
    onSaved
}: ResourceTabAutosaveOptions) {
    const observed = useRef(new Map<string, ObservedDraft>());
    const pending = useRef(new Map<string, Promise<boolean>>());
    const [states, setStates] = useState<Record<string, AutosaveState>>({});

    const updateState = useCallback((tabId: string, next?: AutosaveState) => {
        setStates((current) => {
            if (next) return { ...current, [tabId]: next };
            if (!current[tabId]) return current;
            const updated = { ...current };
            delete updated[tabId];
            return updated;
        });
    }, []);

    const getTab = useCallback(
        (tabId: string) => tabsRef.current.find((tab) => tab.id === tabId),
        [tabsRef]
    );

    const acknowledge = useCallback(
        (tab: WorkspaceTab, resource: ResourceScriptResponse, savedSnapshot: string) => {
            if (
                resource.resourceId !== tab.resourceId ||
                resource.currentRevision < (tab.resourceRevision ?? 0) ||
                !sameResourceRevision(getTab(tab.id), tab)
            ) {
                return false;
            }
            const base = snapshots.current[tab.id];

            // The next write in this save can start immediately with the new revision.
            if (resource.currentRevision !== tab.resourceRevision) {
                flushSync(() => {
                    updateTab(tab.id, (current) =>
                        sameResourceRevision(current, tab)
                            ? { ...current, resourceRevision: resource.currentRevision }
                            : current
                    );
                });
            }
            const current = getTab(tab.id);
            if (
                current?.resourceId !== resource.resourceId ||
                current.resourceRevision !== resource.currentRevision ||
                snapshots.current[tab.id] !== base
            ) {
                return false;
            }
            snapshots.current[tab.id] = savedSnapshot;
            onSaved(resource);
            return true;
        },
        [getTab, onSaved, snapshots, updateTab]
    );

    const saveDraft = useCallback(
        async (tabId: string, signal: AbortSignal) => {
            while (true) {
                const tab = getTab(tabId);
                if (!tab?.resourceId) return false;
                const snapshot = snapshotFor(tab);
                const savedSnapshot = snapshots.current[tabId];
                if (savedSnapshot === snapshot) return true;

                if (savedSnapshot === undefined) {
                    // A remembered tab may contain edits from before its last successful save.
                    const resource = await loadResource(tab.resourceId, signal);
                    signal.throwIfAborted();
                    const current = getTab(tabId);
                    if (
                        !current ||
                        !sameResourceRevision(current, tab) ||
                        snapshots.current[tabId] !== undefined
                    ) {
                        continue;
                    }
                    const serverSnapshot = snapshotFor({
                        ...tab,
                        resourceTitle: resource.title,
                        queryText: resource.sql,
                        datasourceId: resource.datasourceId ?? ''
                    });
                    if (
                        serverSnapshot !== snapshotFor(current) &&
                        resource.currentRevision !== tab.resourceRevision
                    ) {
                        throw new Error(
                            'The saved script has changed. Copy your draft before closing this tab to reopen the saved version.'
                        );
                    }
                    if (!acknowledge(tab, resource, serverSnapshot)) return false;
                    continue;
                }

                const resource = await saveResource(tab, signal);
                signal.throwIfAborted();
                if (
                    snapshots.current[tabId] !== savedSnapshot ||
                    !acknowledge(tab, resource, snapshot)
                ) {
                    return false;
                }
            }
        },
        [acknowledge, getTab, loadResource, saveResource, snapshotFor, snapshots]
    );

    const flushResourceTab = useCallback(
        (tabId: string): Promise<boolean> => {
            const existing = pending.current.get(tabId);
            if (existing) return existing;
            window.clearTimeout(observed.current.get(tabId)?.timer);
            const tab = getTab(tabId);
            if (!tab?.resourceId || snapshotFor(tab) === snapshots.current[tabId]) {
                return Promise.resolve(true);
            }

            updateState(tabId, { saving: true });
            const saves = pending.current;
            const operation = withQueryRequestTimeout((signal) => saveDraft(tabId, signal))
                .then((saved) => {
                    updateState(
                        tabId,
                        saved || !getTab(tabId)?.resourceId
                            ? undefined
                            : {
                                  error: 'The script changed while saving. Retry to check your draft.'
                              }
                    );
                    return saved;
                })
                .catch((error: unknown) => {
                    if (getTab(tabId)?.resourceId) {
                        updateState(tabId, {
                            error: error instanceof Error ? error.message : 'Failed to save script.'
                        });
                    }
                    return false;
                })
                .finally(() => saves.delete(tabId));
            saves.set(tabId, operation);
            return operation;
        },
        [getTab, saveDraft, snapshotFor, snapshots, updateState]
    );

    useEffect(() => {
        const linkedIds = new Set<string>();
        for (const tab of tabs) {
            if (!tab.resourceId) continue;
            linkedIds.add(tab.id);
            const snapshot = snapshotFor(tab);
            const previous = observed.current.get(tab.id);
            if (previous?.snapshot === snapshot) continue;

            window.clearTimeout(previous?.timer);
            const draft: ObservedDraft = { snapshot };
            observed.current.set(tab.id, draft);
            if (pending.current.has(tab.id)) continue;
            updateState(tab.id);

            // Only a subsequent edit schedules autosave. A draft restored from browser
            // storage is verified when the user edits, saves or closes it.
            if (previous && snapshot !== snapshots.current[tab.id]) {
                draft.timer = window.setTimeout(() => void flushResourceTab(tab.id), 1200);
            }
        }

        for (const [tabId, draft] of observed.current) {
            if (linkedIds.has(tabId)) continue;
            window.clearTimeout(draft.timer);
            observed.current.delete(tabId);
            delete snapshots.current[tabId];
            updateState(tabId);
        }
    }, [flushResourceTab, snapshotFor, snapshots, tabs, updateState]);

    useEffect(() => {
        const drafts = observed.current;
        const saves = pending.current;
        return () => {
            for (const draft of drafts.values()) window.clearTimeout(draft.timer);
            drafts.clear();
            saves.clear();
        };
    }, []);

    const getResourceTabSaveStatus = (tab: WorkspaceTab) => {
        const state = states[tab.id];
        if (state && 'saving' in state) return { label: 'Saving' };
        if (snapshotFor(tab) === snapshots.current[tab.id]) return { label: 'Saved' };
        return {
            label: 'Unsaved changes',
            error: state && 'error' in state ? state.error : undefined
        };
    };

    return { flushResourceTab, getResourceTabSaveStatus };
}
