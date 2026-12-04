import type { PersistentWorkspaceTab } from './types';

const draftKey = 'dwarvenpick.workspace.drafts.v2';
export const workspaceDraftLogoutKey = 'dwarvenpick.workspace.drafts.logout';

export type PersistedTabsPayload = {
    activeTabId: string;
    tabs: PersistentWorkspaceTab[];
};

export function discardLegacyWorkspaceDrafts() {
    try {
        localStorage.removeItem('dwarvenpick.workspace.tabs.v1');
    } catch {
        // The editor remains usable when storage is disabled.
    }
}

export function clearWorkspaceDrafts() {
    try {
        sessionStorage.removeItem(draftKey);
    } catch {
        // The editor remains usable when storage is disabled.
    }
}

export function workspaceDraftEpoch(): string {
    try {
        return localStorage.getItem(workspaceDraftLogoutKey) ?? '';
    } catch {
        return '';
    }
}

export function invalidateWorkspaceDraftsOnLogout() {
    clearWorkspaceDrafts();
    try {
        localStorage.setItem(workspaceDraftLogoutKey, `${Date.now()}-${Math.random()}`);
    } catch {
        // The current tab still clears its own draft if cross-tab storage is unavailable.
    }
}

export function readWorkspaceDrafts(owner?: string | null): PersistedTabsPayload | null {
    try {
        const raw = sessionStorage.getItem(draftKey);
        if (!raw) return null;

        const stored = JSON.parse(raw) as Partial<PersistedTabsPayload> & {
            owner?: string;
            epoch?: string;
        };
        if (
            owner &&
            stored?.owner === owner &&
            (stored.epoch ?? '') === workspaceDraftEpoch() &&
            Array.isArray(stored.tabs)
        ) {
            return {
                activeTabId: typeof stored.activeTabId === 'string' ? stored.activeTabId : '',
                tabs: stored.tabs
            };
        }
    } catch {
        // A corrupt or unavailable draft should fall back to a fresh tab.
    }
    clearWorkspaceDrafts();
    return null;
}

export function writeWorkspaceDrafts(
    owner: string,
    payload: PersistedTabsPayload,
    epoch = workspaceDraftEpoch()
): boolean {
    if (epoch === workspaceDraftEpoch()) {
        try {
            sessionStorage.setItem(draftKey, JSON.stringify({ ...payload, owner, epoch }));
            return true;
        } catch {
            // Keep the current draft in memory if session storage is full or unavailable.
        }
    }
    clearWorkspaceDrafts();
    return false;
}
