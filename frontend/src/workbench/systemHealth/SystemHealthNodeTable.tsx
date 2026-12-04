import { HistoryStatus } from '../components/HistoryTableControls';
import type { SystemHealthNode } from '../types';

type SystemHealthNodeTableProps = {
    nodes: SystemHealthNode[];
    emptyMessage?: string;
};

export default function SystemHealthNodeTable({
    nodes,
    emptyMessage = 'No nodes returned for this health check.'
}: SystemHealthNodeTableProps) {
    if (!nodes.length)
        return (
            <p className="inspection-empty" role="status">
                {emptyMessage}
            </p>
        );

    return (
        <div className="history-table-wrap">
            <table className="result-table history-table history-inspection-table health-node-table">
                <thead>
                    <tr>
                        <th scope="col">Node</th>
                        <th scope="col">Role</th>
                        <th scope="col">Status</th>
                        <th scope="col">Details</th>
                    </tr>
                </thead>
                <tbody>
                    {nodes.map((node, index) => {
                        const details = Object.entries(node.details ?? {});
                        return (
                            <tr key={`${node.name}-${node.role ?? 'unknown'}-${index}`}>
                                <td>
                                    <strong className="history-cell-text" title={node.name}>
                                        {node.name}
                                    </strong>
                                </td>
                                <td>{node.role ?? '—'}</td>
                                <td>
                                    <HistoryStatus status={node.status} />
                                </td>
                                <td>
                                    {details.length > 0 ? (
                                        <details className="health-node-details">
                                            <summary>View details ({details.length})</summary>
                                            <dl className="history-detail-fields">
                                                {details.map(([key, value]) => (
                                                    <div key={key}>
                                                        <dt>{key}</dt>
                                                        <dd>
                                                            {typeof value === 'object'
                                                                ? JSON.stringify(value, null, 2)
                                                                : String(value)}
                                                        </dd>
                                                    </div>
                                                ))}
                                            </dl>
                                        </details>
                                    ) : (
                                        '—'
                                    )}
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
