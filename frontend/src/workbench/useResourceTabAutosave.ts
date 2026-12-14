import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { withQueryRequestTimeout } from './queryRequest';
import type { ResourceScriptResponse, WorkspaceTab } from './types';

type AutosaveState = { saving: true } | { error: string };

type ObservedDraft = {
    snapshot: string;
    initialDatasourceId: string;
    timer?: number;
};

type ResourceRevision = Pick<WorkspaceTab, 'resourceId' | 'resourceRevision'>;

type UnconfirmedSave = {
    resourceId: string;
    resourceRevision: number;
    snapshots: string[];
};

export class ScriptSaveRejected extends Error {
    constructor(
        message: string,
        readonly status?: number
    ) {
        super(message);
    }
}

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

const sameResourceRevision = (current: ResourceRevision | undefined, previous: ResourceRevision) =>
    current?.resourceId === previous.resourceId &&
    current?.resourceRevision === previous.resourceRevision;

const revisionConflict =
    'The saved script has changed. Copy your draft before closing this tab to reopen the saved version.';
const maxUnconfirmedSnapshots = 2;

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
    const unconfirmed = useRef(new Map<string, UnconfirmedSave>());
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

    const unconfirmedFor = useCallback((tab: WorkspaceTab) => {
        const attempts = unconfirmed.current.get(tab.id);
        return sameResourceRevision(attempts, tab) ? attempts : undefined;
    }, []);

    const hasUnsavedChanges = useCallback(
        (tab: WorkspaceTab) =>
            snapshotFor(tab) !== snapshots.current[tab.id] || Boolean(unconfirmedFor(tab)),
        [snapshotFor, snapshots, unconfirmedFor]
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
            unconfirmed.current.delete(tab.id);
            onSaved(resource);
            return true;
        },
        [getTab, onSaved, snapshots, updateTab]
    );

    const readSavedRevision = useCallback(
        async (
            tab: WorkspaceTab & { resourceId: string },
            savedSnapshot: string | undefined,
            attempts: UnconfirmedSave | undefined,
            signal: AbortSignal
        ) => {
            const resource = await loadResource(tab.resourceId, signal);
            signal.throwIfAborted();
            const current = getTab(tab.id);
            if (
                !current ||
                !sameResourceRevision(current, tab) ||
                snapshots.current[tab.id] !== savedSnapshot
            ) {
                return 'check-again';
            }
            if (resource.resourceId !== tab.resourceId) {
                throw new Error('Unable to verify the saved script. Retry the save.');
            }
            // Restored drafts use their original editor connection as the fallback.
            // Write confirmation compares the script's actual connection.
            const fallbackDatasourceId = attempts
                ? ''
                : (observed.current.get(tab.id)?.initialDatasourceId ?? tab.datasourceId);
            const serverSnapshot = snapshotFor({
                ...tab,
                resourceTitle: resource.title,
                queryText: resource.sql,
                datasourceId: resource.datasourceId ?? fallbackDatasourceId
            });
            if (attempts) {
                if (resource.currentRevision === attempts.resourceRevision) return 'write';
                if (
                    resource.currentRevision !== attempts.resourceRevision + 1 ||
                    !attempts.snapshots.includes(serverSnapshot)
                ) {
                    throw new Error(revisionConflict);
                }
            } else if (
                serverSnapshot !== snapshotFor(current) &&
                resource.currentRevision !== tab.resourceRevision
            ) {
                throw new Error(revisionConflict);
            }
            return acknowledge(tab, resource, serverSnapshot) ? 'check-again' : 'stop';
        },
        [acknowledge, getTab, loadResource, snapshotFor, snapshots]
    );

    const writeDraft = useCallback(
        async (tab: WorkspaceTab, snapshot: string, signal: AbortSignal) => {
            try {
                const resource = await saveResource(tab, signal);
                signal.throwIfAborted();
                return resource;
            } catch (error) {
                if (
                    !(error instanceof ScriptSaveRejected) &&
                    tab.resourceId &&
                    tab.resourceRevision !== undefined &&
                    sameResourceRevision(getTab(tab.id), tab)
                ) {
                    const previous = unconfirmedFor(tab)?.snapshots ?? [];
                    unconfirmed.current.set(tab.id, {
                        resourceId: tab.resourceId,
                        resourceRevision: tab.resourceRevision,
                        snapshots: [
                            snapshot,
                            ...previous.filter((entry) => entry !== snapshot)
                        ].slice(0, maxUnconfirmedSnapshots)
                    });
                }
                throw error;
            }
        },
        [getTab, saveResource, unconfirmedFor]
    );

    const saveDraft = useCallback(
        async (tabId: string, signal: AbortSignal) => {
            while (true) {
                const tab = getTab(tabId);
                if (!tab?.resourceId) return false;
                if (!hasUnsavedChanges(tab)) return true;
                const linkedTab = { ...tab, resourceId: tab.resourceId };
                const savedSnapshot = snapshots.current[tabId];
                const attempts = unconfirmedFor(tab);
                if (savedSnapshot === undefined || attempts) {
                    // A remembered or interrupted save needs the server's revision before writing.
                    const next = await readSavedRevision(
                        linkedTab,
                        savedSnapshot,
                        attempts,
                        signal
                    );
                    if (next === 'check-again') continue;
                    if (next === 'stop') return false;
                }

                const current = getTab(tabId);
                if (
                    !current ||
                    !sameResourceRevision(current, tab) ||
                    snapshots.current[tabId] !== savedSnapshot
                ) {
                    continue;
                }
                const snapshot = snapshotFor(current);
                let resource: ResourceScriptResponse;
                try {
                    resource = await writeDraft(current, snapshot, signal);
                } catch (error) {
                    if (attempts && error instanceof ScriptSaveRejected && error.status === 409) {
                        // The first request may have finished after the revision check.
                        const next = await readSavedRevision(
                            linkedTab,
                            savedSnapshot,
                            attempts,
                            signal
                        );
                        if (next === 'check-again') continue;
                    }
                    throw error;
                }
                if (
                    snapshots.current[tabId] !== savedSnapshot ||
                    !acknowledge(current, resource, snapshot)
                ) {
                    return false;
                }
            }
        },
        [
            acknowledge,
            getTab,
            hasUnsavedChanges,
            readSavedRevision,
            snapshotFor,
            snapshots,
            unconfirmedFor,
            writeDraft
        ]
    );

    const flushResourceTab = useCallback(
        (tabId: string): Promise<boolean> => {
            const existing = pending.current.get(tabId);
            if (existing) return existing;
            window.clearTimeout(observed.current.get(tabId)?.timer);
            const tab = getTab(tabId);
            if (!tab?.resourceId || !hasUnsavedChanges(tab)) {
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
        [getTab, hasUnsavedChanges, saveDraft, updateState]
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
            const draft: ObservedDraft = {
                snapshot,
                initialDatasourceId: previous?.initialDatasourceId ?? tab.datasourceId
            };
            observed.current.set(tab.id, draft);
            if (pending.current.has(tab.id)) continue;
            updateState(tab.id);

            // Only a subsequent edit schedules autosave. A draft restored from browser
            // storage is verified when the user edits, saves or closes it.
            if (previous && hasUnsavedChanges(tab)) {
                draft.timer = window.setTimeout(() => void flushResourceTab(tab.id), 1200);
            }
        }

        for (const [tabId, draft] of observed.current) {
            if (linkedIds.has(tabId)) continue;
            window.clearTimeout(draft.timer);
            observed.current.delete(tabId);
            unconfirmed.current.delete(tabId);
            delete snapshots.current[tabId];
            updateState(tabId);
        }
    }, [flushResourceTab, hasUnsavedChanges, snapshotFor, snapshots, tabs, updateState]);

    useEffect(() => {
        const drafts = observed.current;
        const saves = pending.current;
        const uncertain = unconfirmed.current;
        return () => {
            for (const draft of drafts.values()) window.clearTimeout(draft.timer);
            drafts.clear();
            saves.clear();
            uncertain.clear();
        };
    }, []);

    const getResourceTabSaveStatus = (tab: WorkspaceTab) => {
        const state = states[tab.id];
        if (state && 'saving' in state) return { label: 'Saving' };
        if (!hasUnsavedChanges(tab)) return { label: 'Saved' };
        return {
            label: 'Unsaved changes',
            error: state && 'error' in state ? state.error : undefined
        };
    };

    return { flushResourceTab, getResourceTabSaveStatus };
}
