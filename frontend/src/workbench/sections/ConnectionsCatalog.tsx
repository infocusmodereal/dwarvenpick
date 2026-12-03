import { useState } from 'react';
import type { ManagedDatasourceResponse } from '../types';
import HistoryDisclosure from '../components/HistoryDisclosure';
import InlineNotice from '../components/InlineNotice';
import SearchablePicker from '../components/SearchablePicker';
import { IconButton, IconGlyph, LabeledActionButton } from '../components/WorkbenchIcons';
import { engineNames } from '../constants';
import { resolveDatasourceIcon } from '../icons';

type Props = {
    connections: ManagedDatasourceResponse[];
    deleting: boolean;
    reencrypting: boolean;
    errorMessage?: string;
    successMessage?: string;
    onCreate: () => void;
    onEdit: (id: string) => void;
    onDelete: (connection: ManagedDatasourceResponse) => void;
    onReencrypt: () => void;
};

export default function ConnectionsCatalog({
    connections,
    deleting,
    reencrypting,
    errorMessage,
    successMessage,
    onCreate,
    onEdit,
    onDelete,
    onReencrypt
}: Props) {
    const [search, setSearch] = useState('');
    const [engine, setEngine] = useState('');
    const engines = Array.from(new Set(connections.map((connection) => connection.engine))).sort();
    const normalizedSearch = search.trim().toLowerCase();
    const hasFilters = Boolean(normalizedSearch || engine);
    const filtered = connections.filter(
        (connection) =>
            (!engine || connection.engine === engine) &&
            [
                connection.name,
                connection.id,
                connection.host,
                connection.database,
                connection.engine
            ]
                .join(' ')
                .toLowerCase()
                .includes(normalizedSearch)
    );

    return (
        <section className="panel history-panel" aria-label="Connections catalog">
            <header className="inspection-heading">
                <h2>Connections</h2>
            </header>
            <div className="history-toolbar">
                <label className="inspection-search">
                    <IconGlyph icon="search" />
                    <input
                        type="search"
                        aria-label="Search connections"
                        placeholder="Search connections"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                </label>
                <SearchablePicker
                    noun="engine"
                    triggerLabel="Filter connections by engine"
                    value={engine}
                    searchable={false}
                    items={[
                        { value: '', label: 'All engines' },
                        ...engines.map((value) => ({ value, label: engineNames[value] ?? value }))
                    ]}
                    onChange={setEngine}
                />
                {hasFilters && (
                    <button
                        type="button"
                        className="history-clear"
                        onClick={() => {
                            setSearch('');
                            setEngine('');
                        }}
                    >
                        Clear filters
                    </button>
                )}
                <div className="history-toolbar-actions">
                    <HistoryDisclosure
                        label="Maintenance"
                        trigger={
                            <>
                                <IconGlyph icon="settings" /> Maintenance
                            </>
                        }
                        end
                    >
                        <button
                            type="button"
                            disabled={reencrypting}
                            title="Re-encrypt stored credentials with the current server key"
                            onClick={onReencrypt}
                        >
                            {reencrypting ? 'Re-encrypting…' : 'Re-encrypt credentials'}
                        </button>
                    </HistoryDisclosure>
                    <LabeledActionButton
                        icon="new"
                        label="New connection"
                        title="Create connection"
                        onClick={onCreate}
                        variant="primary"
                    />
                </div>
            </div>
            {errorMessage && <InlineNotice tone="error">{errorMessage}</InlineNotice>}
            {successMessage && <InlineNotice tone="success">{successMessage}</InlineNotice>}
            {filtered.length ? (
                <>
                    <div className="history-split">
                        <div className="history-table-wrap">
                            <table className="result-table history-table history-inspection-table connections-table">
                                <thead>
                                    <tr>
                                        <th scope="col">Connection</th>
                                        <th scope="col" className="connection-endpoint-column">
                                            Endpoint
                                        </th>
                                        <th scope="col" className="connection-database-column">
                                            Database
                                        </th>
                                        <th scope="col" className="connection-profiles-column">
                                            Profiles
                                        </th>
                                        <th scope="col" className="connection-actions-column">
                                            Actions
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {filtered.map((connection) => {
                                        const engineName =
                                            engineNames[connection.engine] ?? connection.engine;
                                        const endpoint = `${connection.host}:${connection.port}`;
                                        const subtitle =
                                            connection.id === connection.name
                                                ? engineName
                                                : `${engineName} · ${connection.id}`;
                                        return (
                                            <tr key={connection.id}>
                                                <td>
                                                    <div className="connection-name-cell">
                                                        <span className="editor-connection-icon">
                                                            <img
                                                                src={resolveDatasourceIcon(
                                                                    connection.engine
                                                                )}
                                                                alt=""
                                                            />
                                                        </span>
                                                        <div>
                                                            <strong
                                                                className="history-cell-text"
                                                                title={connection.name}
                                                            >
                                                                {connection.name}
                                                            </strong>
                                                            <small
                                                                className="history-cell-text"
                                                                title={subtitle}
                                                            >
                                                                {subtitle}
                                                            </small>
                                                        </div>
                                                    </div>
                                                </td>
                                                <td>
                                                    <span
                                                        className="history-cell-text connection-endpoint"
                                                        title={endpoint}
                                                    >
                                                        {endpoint}
                                                    </span>
                                                </td>
                                                <td>
                                                    <span
                                                        className="history-cell-text"
                                                        title={connection.database}
                                                    >
                                                        {connection.database || '—'}
                                                    </span>
                                                </td>
                                                <td>{connection.credentialProfiles.length}</td>
                                                <td>
                                                    <div className="connection-row-actions">
                                                        <IconButton
                                                            icon="rename"
                                                            title={`Edit ${connection.name}`}
                                                            onClick={() => onEdit(connection.id)}
                                                        />
                                                        <IconButton
                                                            icon="delete"
                                                            title={`Delete ${connection.name}`}
                                                            variant="danger"
                                                            disabled={deleting}
                                                            onClick={() => onDelete(connection)}
                                                        />
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>
                    <footer className="inspection-footer history-footer">
                        <span>
                            {hasFilters
                                ? `${filtered.length} of ${connections.length} connections`
                                : `${connections.length} ${connections.length === 1 ? 'connection' : 'connections'}`}
                        </span>
                    </footer>
                </>
            ) : (
                <p className="inspection-empty" role="status">
                    {hasFilters
                        ? 'No connections match these filters.'
                        : 'No connections configured yet.'}
                </p>
            )}
        </section>
    );
}
