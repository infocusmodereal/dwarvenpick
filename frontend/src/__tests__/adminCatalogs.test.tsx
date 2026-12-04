import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AccessCatalog, GroupsCatalog, UsersCatalog } from '../workbench/sections/AdminCatalogs';
import type { AdminUserResponse, DatasourceAccessResponse } from '../workbench/types';

describe('Admin catalogs', () => {
    it('keeps display-name and password actions scoped to local accounts', () => {
        const defaults = { enabled: true, roles: [], groups: [], temporaryPassword: false };
        const users: AdminUserResponse[] = [
            { ...defaults, username: 'demo-user', displayName: 'Demo User', provider: 'local' },
            {
                ...defaults,
                username: 'directory-user',
                displayName: 'Directory User',
                provider: 'ldap'
            }
        ];
        const onEditName = vi.fn();
        const onResetPassword = vi.fn();
        render(
            <UsersCatalog
                users={users}
                onEditName={onEditName}
                onResetPassword={onResetPassword}
                resettingUser=""
                editor={{
                    username: '',
                    draft: '',
                    saving: false,
                    onChange: vi.fn(),
                    onSave: vi.fn(),
                    onCancel: vi.fn()
                }}
            />
        );
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search users' }), {
            target: { value: 'LDAP' }
        });
        expect(screen.getByText('Directory User')).toBeVisible();
        expect(
            screen.queryByRole('button', { name: /edit display name|reset password/i })
        ).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
        fireEvent.click(screen.getByRole('button', { name: 'Edit display name for demo-user' }));
        expect(onEditName).toHaveBeenCalledWith(users[0]);
        expect(onResetPassword).not.toHaveBeenCalled();
    });

    it('keeps protected system groups from being deleted', () => {
        const onDelete = vi.fn();
        render(
            <GroupsCatalog
                groups={[{ id: 'analytics-users', name: 'Analytics', members: ['analyst'] }]}
                onCreate={vi.fn()}
                onEdit={vi.fn()}
                onDelete={onDelete}
            />
        );
        const remove = screen.getByRole('button', { name: 'System groups cannot be deleted' });
        expect(remove).toBeDisabled();
        fireEvent.click(remove);
        expect(onDelete).not.toHaveBeenCalled();
    });

    it('preserves the access rule identity and distinguishes default, unlimited and explicit limits', () => {
        const rules: DatasourceAccessResponse[] = [
            {
                groupId: 'analytics-users',
                datasourceId: 'postgresql-core',
                credentialProfile: 'analyst-ro',
                canQuery: true,
                canExport: false,
                readOnly: true,
                maxRowsPerQuery: 0,
                maxRuntimeSeconds: 90
            },
            {
                groupId: 'analytics-users',
                datasourceId: 'mysql-orders',
                credentialProfile: 'ops-ro',
                canQuery: true,
                canExport: false,
                readOnly: true
            }
        ];
        const onEdit = vi.fn();
        render(
            <AccessCatalog rules={rules} onCreate={vi.fn()} onEdit={onEdit} onDelete={vi.fn()} />
        );
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search access rules' }), {
            target: { value: 'analyst-ro' }
        });
        expect(screen.queryByText('mysql-orders')).not.toBeInTheDocument();
        const row = within(screen.getByRole('row', { name: /postgresql-core/ }));
        expect(row.getByText('Unlimited')).toBeVisible();
        expect(row.getByText('90s')).toBeVisible();
        expect(row.getByText('Default')).toBeVisible();
        fireEvent.click(
            row.getByRole('button', { name: 'Edit access for analytics-users on postgresql-core' })
        );
        expect(onEdit).toHaveBeenCalledWith(rules[0]);
    });
});
