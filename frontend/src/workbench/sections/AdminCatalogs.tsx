import { useState, type ReactNode } from 'react';
import { IconButton, IconGlyph, LabeledActionButton } from '../components/WorkbenchIcons';
import { protectedGroupIds } from '../constants';
import type { AdminUserResponse, DatasourceAccessResponse, GroupResponse } from '../types';

type CatalogProps<T> = {
    title: string;
    singular: string;
    plural: string;
    createLabel?: string;
    onCreate?: () => void;
    tableClass: string;
    columns: string[];
    records: T[];
    searchText: (record: T) => string[];
    emptyMessage: string;
    renderRow: (record: T) => ReactNode;
};

function AdminCatalog<T>({
    title,
    singular,
    plural,
    createLabel,
    onCreate,
    tableClass,
    columns,
    records,
    searchText,
    emptyMessage,
    renderRow
}: CatalogProps<T>) {
    const [search, setSearch] = useState('');
    const query = search.trim().toLowerCase();
    const visible = query
        ? records.filter((record) => searchText(record).join(' ').toLowerCase().includes(query))
        : records;
    const count = visible.length.toLocaleString();

    return (
        <>
            <header className="inspection-heading">
                <h2>{title}</h2>
            </header>
            <div className="history-toolbar">
                <label className="inspection-search">
                    <IconGlyph icon="search" />
                    <input
                        type="search"
                        aria-label={`Search ${plural}`}
                        placeholder={`Search ${plural}`}
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                </label>
                {query && (
                    <button type="button" className="history-clear" onClick={() => setSearch('')}>
                        Clear filters
                    </button>
                )}
                {onCreate && createLabel && (
                    <div className="history-toolbar-actions">
                        <LabeledActionButton
                            icon="new"
                            title={createLabel}
                            label={createLabel}
                            variant="primary"
                            onClick={onCreate}
                        />
                    </div>
                )}
            </div>
            {visible.length ? (
                <>
                    <div className="history-split">
                        <div className="history-table-wrap">
                            <table
                                className={`result-table history-table history-inspection-table admin-table ${tableClass}`}
                            >
                                <thead>
                                    <tr>
                                        {columns.map((column) => (
                                            <th key={column} scope="col">
                                                {column}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>{visible.map(renderRow)}</tbody>
                            </table>
                        </div>
                    </div>
                    <footer className="inspection-footer history-footer">
                        {query
                            ? `${count} of ${records.length.toLocaleString()} ${plural}`
                            : `${count} ${visible.length === 1 ? singular : plural}`}
                    </footer>
                </>
            ) : (
                <p className="inspection-empty" role="status">
                    {query ? `No ${plural} match this search.` : emptyMessage}
                </p>
            )}
        </>
    );
}

export function AdminFormHeading({
    title,
    subtitle,
    backLabel,
    onBack
}: {
    title: string;
    subtitle?: string;
    backLabel: string;
    onBack: () => void;
}) {
    return (
        <header className="inspection-heading">
            <div>
                <h2>{title}</h2>
                {subtitle && <p>{subtitle}</p>}
            </div>
            <button className="history-clear" type="button" onClick={onBack}>
                {backLabel}
            </button>
        </header>
    );
}

export function GroupsCatalog({
    groups,
    onCreate,
    onEdit,
    onDelete
}: {
    groups: GroupResponse[];
    onCreate: () => void;
    onEdit: (id: string) => void;
    onDelete: (id: string) => void;
}) {
    return (
        <AdminCatalog
            title="Groups"
            singular="group"
            plural="groups"
            createLabel="New group"
            tableClass="admin-groups-table"
            columns={['Group', 'Description', 'Members', 'Actions']}
            records={groups}
            searchText={(group) => [
                group.name,
                group.id,
                group.description ?? '',
                ...group.members
            ]}
            emptyMessage="No groups found."
            onCreate={onCreate}
            renderRow={(group) => {
                const protectedGroup = protectedGroupIds.has(group.id);
                return (
                    <tr key={group.id}>
                        <td>
                            <strong className="history-cell-text" title={group.name}>
                                {group.name}
                            </strong>
                            {group.id !== group.name && (
                                <small
                                    className="history-cell-text catalog-secondary"
                                    title={group.id}
                                >
                                    {group.id}
                                </small>
                            )}
                        </td>
                        <td>
                            <span className="history-cell-text" title={group.description}>
                                {group.description || '—'}
                            </span>
                        </td>
                        <td>{group.members.length.toLocaleString()}</td>
                        <td>
                            <div className="catalog-row-actions">
                                <IconButton
                                    icon="rename"
                                    title={`Edit group ${group.name}`}
                                    onClick={() => onEdit(group.id)}
                                />
                                <IconButton
                                    icon="delete"
                                    title={
                                        protectedGroup
                                            ? 'System groups cannot be deleted'
                                            : `Delete group ${group.name}`
                                    }
                                    variant="danger"
                                    disabled={protectedGroup}
                                    onClick={() => onDelete(group.id)}
                                />
                            </div>
                        </td>
                    </tr>
                );
            }}
        />
    );
}

type DisplayNameEditor = {
    username: string | null;
    draft: string;
    saving: boolean;
    onChange: (value: string) => void;
    onSave: (username: string) => void;
    onCancel: () => void;
};

function userProvider(provider: string) {
    if (provider === 'local') return 'Local';
    if (provider === 'ldap') return 'LDAP';
    return provider;
}

export function UsersCatalog({
    users,
    onCreate,
    onEditName,
    onResetPassword,
    resettingUser,
    editor
}: {
    users: AdminUserResponse[];
    onCreate?: () => void;
    onEditName: (user: AdminUserResponse) => void;
    onResetPassword: (username: string) => void;
    resettingUser: string | null;
    editor: DisplayNameEditor;
}) {
    return (
        <AdminCatalog
            title="Users"
            singular="user"
            plural="users"
            createLabel="New user"
            tableClass="admin-users-table"
            columns={['User', 'Provider', 'Groups', 'Password', 'Actions']}
            records={users}
            searchText={(user) => [
                user.username,
                user.displayName,
                userProvider(user.provider),
                ...user.groups
            ]}
            emptyMessage="No users available."
            onCreate={onCreate}
            renderRow={(user) => {
                const editing = editor.username === user.username;
                const local = user.provider === 'local';
                const groups = user.groups.join(', ');
                return (
                    <tr key={user.username}>
                        <td>
                            {editing ? (
                                <input
                                    className="catalog-inline-input"
                                    autoFocus
                                    aria-label={`Display name for ${user.username}`}
                                    value={editor.draft}
                                    placeholder={user.username}
                                    onChange={(event) => editor.onChange(event.target.value)}
                                />
                            ) : (
                                <strong
                                    className="history-cell-text"
                                    title={user.displayName || user.username}
                                >
                                    {user.displayName || user.username}
                                </strong>
                            )}
                            {(editing ||
                                (user.displayName && user.displayName !== user.username)) && (
                                <small
                                    className="history-cell-text catalog-secondary"
                                    title={user.username}
                                >
                                    {user.username}
                                </small>
                            )}
                        </td>
                        <td>{userProvider(user.provider)}</td>
                        <td>
                            <span className="history-cell-text" title={groups}>
                                {groups || '—'}
                            </span>
                        </td>
                        <td>
                            {local ? (user.temporaryPassword ? 'Temporary' : 'Permanent') : '—'}
                        </td>
                        <td>
                            <div className="catalog-row-actions">
                                {editing ? (
                                    <>
                                        <IconButton
                                            key="save-name"
                                            icon="save"
                                            title="Save display name"
                                            disabled={editor.saving}
                                            onClick={() => editor.onSave(user.username)}
                                        />
                                        <IconButton
                                            key="cancel-name"
                                            icon="close"
                                            title="Cancel editing display name"
                                            disabled={editor.saving}
                                            onClick={editor.onCancel}
                                        />
                                    </>
                                ) : local ? (
                                    <>
                                        <IconButton
                                            key="edit-name"
                                            icon="rename"
                                            title={`Edit display name for ${user.username}`}
                                            onClick={() => onEditName(user)}
                                        />
                                        <IconButton
                                            key="reset-password"
                                            icon="key-round"
                                            title={
                                                resettingUser === user.username
                                                    ? `Resetting password for ${user.username}…`
                                                    : `Reset password for ${user.username}`
                                            }
                                            disabled={resettingUser === user.username}
                                            onClick={() => onResetPassword(user.username)}
                                        />
                                    </>
                                ) : (
                                    <small className="catalog-secondary">
                                        {user.provider === 'ldap' ? 'LDAP managed' : '—'}
                                    </small>
                                )}
                            </div>
                        </td>
                    </tr>
                );
            }}
        />
    );
}

function configuredLimit(value: number | null | undefined, suffix = '') {
    if (value == null) return 'Default';
    return value === 0 ? 'Unlimited' : `${value.toLocaleString()}${suffix}`;
}

export function AccessCatalog({
    rules,
    onCreate,
    onEdit,
    onDelete
}: {
    rules: DatasourceAccessResponse[];
    onCreate: () => void;
    onEdit: (rule: DatasourceAccessResponse) => void;
    onDelete: (groupId: string, datasourceId: string) => void;
}) {
    return (
        <AdminCatalog
            title="Access"
            singular="access rule"
            plural="access rules"
            createLabel="New access rule"
            tableClass="admin-access-table"
            columns={['Group', 'Connection', 'Permissions', 'Profile', 'Limits', 'Actions']}
            records={rules}
            searchText={(rule) => [rule.groupId, rule.datasourceId, rule.credentialProfile]}
            emptyMessage="No access rules configured."
            onCreate={onCreate}
            renderRow={(rule) => (
                <tr key={JSON.stringify([rule.groupId, rule.datasourceId])}>
                    <td>
                        <strong className="history-cell-text" title={rule.groupId}>
                            {rule.groupId}
                        </strong>
                    </td>
                    <td>
                        <span className="history-cell-text" title={rule.datasourceId}>
                            {rule.datasourceId}
                        </span>
                    </td>
                    <td>
                        {rule.canQuery
                            ? rule.readOnly
                                ? 'Read-only'
                                : 'Read/write'
                            : 'Queries disabled'}
                        <small className="catalog-secondary">
                            {rule.canExport ? 'Export allowed' : 'Export disabled'}
                        </small>
                    </td>
                    <td>
                        <span className="history-cell-text" title={rule.credentialProfile}>
                            {rule.credentialProfile || '—'}
                        </span>
                    </td>
                    <td>
                        <dl className="catalog-limits">
                            <div>
                                <dt>Rows</dt>
                                <dd>{configuredLimit(rule.maxRowsPerQuery)}</dd>
                            </div>
                            <div>
                                <dt>Runtime</dt>
                                <dd>{configuredLimit(rule.maxRuntimeSeconds, 's')}</dd>
                            </div>
                            <div>
                                <dt>Concurrent</dt>
                                <dd>{configuredLimit(rule.concurrencyLimit)}</dd>
                            </div>
                        </dl>
                    </td>
                    <td>
                        <div className="catalog-row-actions">
                            <IconButton
                                icon="rename"
                                title={`Edit access for ${rule.groupId} on ${rule.datasourceId}`}
                                onClick={() => onEdit(rule)}
                            />
                            <IconButton
                                icon="delete"
                                title={`Delete access for ${rule.groupId} on ${rule.datasourceId}`}
                                variant="danger"
                                onClick={() => onDelete(rule.groupId, rule.datasourceId)}
                            />
                        </div>
                    </td>
                </tr>
            )}
        />
    );
}
