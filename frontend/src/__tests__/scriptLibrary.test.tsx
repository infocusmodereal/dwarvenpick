import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ScriptLibrary, { type ScriptLibraryProps } from '../workbench/sections/ScriptLibrary';
import type { ResourceScriptSummaryResponse } from '../workbench/types';

function script(title: string, folderPath: string): ResourceScriptSummaryResponse {
    return {
        resourceId: title,
        title,
        sqlPreview: 'SELECT 1',
        sqlLength: 8,
        owner: 'analyst',
        scope: 'PRIVATE',
        folderPath,
        tags: [],
        allowGroupEdit: false,
        createdAt: '2026-12-01T12:00:00Z',
        updatedAt: '2026-12-01T12:00:00Z',
        currentRevision: 1,
        versionCount: 1,
        permissions: {
            canView: true,
            canEdit: true,
            canExecute: true,
            canDelete: true,
            canShare: true
        }
    };
}

describe('Script folders', () => {
    it('opens one level at a time and searches descendants only within the open folder', () => {
        const rootScript = script('healthcheck', '');
        const parentScript = script('weekly', 'reports');
        const childScript = script('monthly', 'reports/billing');
        const siblingScript = script('monthly-draft', 'reports-draft');
        const props: ScriptLibraryProps = {
            hidden: false,
            resourceScopeFilter: 'all',
            onResourceScopeFilterChange: vi.fn(),
            resourceSearchInput: '',
            onResourceSearchInputChange: vi.fn(),
            resourceTagFilter: '',
            onResourceTagFilterChange: vi.fn(),
            resourceGroupFilter: '',
            onResourceGroupFilterChange: vi.fn(),
            resourceGroupOptions: [],
            resourceDatasourceFilter: '',
            onResourceDatasourceFilterChange: vi.fn(),
            resourceDatasourceOptions: [],
            loadingResources: false,
            onRefresh: vi.fn(),
            resources: [rootScript, parentScript, childScript, siblingScript],
            resourceError: '',
            onStartCreate: vi.fn(),
            onSeedFromActiveTab: vi.fn(),
            canSeedFromActiveTab: true,
            activeTabLabel: 'Query 1',
            onOpenResource: vi.fn(),
            openingResource: false,
            resourcePreview: null,
            resourceEditorConflict: null,
            resolveResourceDatasourceId: () => '',
            onUseResourceEditorVersion: vi.fn(),
            onCancelResourceOpen: vi.fn(),
            onEditResource: vi.fn(),
            onDuplicateResource: vi.fn(),
            onDeleteResource: vi.fn()
        };
        const { rerender } = render(<ScriptLibrary {...props} />);
        const button = (name: string) => screen.getByRole('button', { name });
        const absent = (name: string) =>
            expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();

        expect(button('Open folder reports-draft')).toBeVisible();
        expect(button('Inspect script healthcheck')).toBeVisible();
        absent('Open folder billing');
        absent('Inspect script weekly');

        fireEvent.click(button('Open folder reports'));
        expect(button('Open folder billing')).toBeVisible();
        expect(button('Inspect script weekly')).toBeVisible();
        absent('Inspect script monthly');
        absent('Open folder reports-draft');

        fireEvent.click(button('Open folder billing'));
        const breadcrumb = within(screen.getByRole('navigation', { name: 'Script folders' }));
        expect(breadcrumb.getByText('billing')).toHaveFocus();
        expect(button('Inspect script monthly')).toBeVisible();
        absent('Inspect script weekly');
        fireEvent.click(button('New script'));
        expect(props.onStartCreate).toHaveBeenCalledWith('reports/billing');

        fireEvent.click(breadcrumb.getByRole('button', { name: 'reports' }));
        rerender(
            <ScriptLibrary
                {...props}
                resourceSearchInput="monthly"
                resources={[childScript, siblingScript]}
            />
        );
        expect(button('Inspect script monthly')).toBeVisible();
        expect(screen.getByText('reports/billing')).toBeVisible();
        absent('Inspect script monthly-draft');
        absent('Open folder billing');

        fireEvent.click(breadcrumb.getByRole('button', { name: 'All scripts' }));
        expect(button('Inspect script monthly-draft')).toBeVisible();
    });
});
