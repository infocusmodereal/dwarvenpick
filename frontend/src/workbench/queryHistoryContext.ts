import type { QueryHistoryEntryResponse, WorkspaceTab } from './types';
import { buildWorkspaceTab } from './useWorkspaceTabs';

export type HistoryWorkspaceTab = {
    tab: WorkspaceTab;
    datasourceUnavailable: boolean;
};

export const buildHistoryWorkspaceTab = (
    entry: QueryHistoryEntryResponse,
    resolvedDatasourceId: string,
    availableCredentialProfiles: string[],
    title: string,
    sqlText: string
): HistoryWorkspaceTab => {
    const tab = buildWorkspaceTab(resolvedDatasourceId, title, sqlText);
    const datasourceUnavailable = resolvedDatasourceId !== entry.datasourceId;

    if (!datasourceUnavailable) {
        tab.schema = entry.defaultSchema?.trim() ?? '';
        const historicalProfile = entry.credentialProfile.trim();
        if (availableCredentialProfiles.includes(historicalProfile)) {
            tab.requestedCredentialProfile = historicalProfile;
            tab.queryJustification = entry.justification?.trim() ?? '';
        }
    }

    return { tab, datasourceUnavailable };
};
