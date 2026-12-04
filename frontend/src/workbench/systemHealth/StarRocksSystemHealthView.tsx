import type { SystemHealthNode, SystemHealthResponse } from '../types';
import { healthNumber } from './healthDetails';
import SystemHealthMetrics from './SystemHealthMetrics';
import SystemHealthNodeTable from './SystemHealthNodeTable';

type StarRocksSystemHealthViewProps = {
    response: SystemHealthResponse;
};

const filterNodesByRole = (nodes: SystemHealthNode[], role: string): SystemHealthNode[] =>
    nodes.filter((node) => (node.role ?? '').toLowerCase() === role.toLowerCase());

export default function StarRocksSystemHealthView({ response }: StarRocksSystemHealthViewProps) {
    const frontends = filterNodesByRole(response.nodes, 'frontend');
    const backends = filterNodesByRole(response.nodes, 'backend');
    const frontendCount = healthNumber(response.details?.frontends);
    const backendCount = healthNumber(response.details?.backends);
    const frontendsAlive = healthNumber(response.details?.frontendsAlive);
    const backendsAlive = healthNumber(response.details?.backendsAlive);

    return (
        <div className="health-section">
            <h3>StarRocks Cluster</h3>
            <SystemHealthMetrics
                metrics={[
                    [
                        'Frontends',
                        typeof frontendCount === 'number' ? frontendCount.toLocaleString() : null
                    ],
                    [
                        'Frontends Alive',
                        typeof frontendsAlive === 'number' ? frontendsAlive.toLocaleString() : null
                    ],
                    [
                        'Backends',
                        typeof backendCount === 'number' ? backendCount.toLocaleString() : null
                    ],
                    [
                        'Backends Alive',
                        typeof backendsAlive === 'number' ? backendsAlive.toLocaleString() : null
                    ]
                ]}
            />
            <h4>Frontends</h4>
            <SystemHealthNodeTable nodes={frontends} emptyMessage="No frontends returned." />
            <h4>Backends</h4>
            <SystemHealthNodeTable nodes={backends} emptyMessage="No backends returned." />
        </div>
    );
}
