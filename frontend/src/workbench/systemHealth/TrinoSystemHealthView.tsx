import type { SystemHealthResponse } from '../types';
import { healthNumber, healthText } from './healthDetails';
import SystemHealthMetrics from './SystemHealthMetrics';
import SystemHealthNodeTable from './SystemHealthNodeTable';

type TrinoSystemHealthViewProps = {
    response: SystemHealthResponse;
};

export default function TrinoSystemHealthView({ response }: TrinoSystemHealthViewProps) {
    const serverVersion = healthText(response.details?.serverVersion);
    const coordinators = healthNumber(response.details?.coordinators);
    const nodes = healthNumber(response.details?.nodes);

    return (
        <div className="health-section">
            <h3>Trino Cluster</h3>

            <SystemHealthMetrics
                metrics={[
                    ['Version', serverVersion],
                    ['Nodes', typeof nodes === 'number' ? nodes.toLocaleString() : null],
                    [
                        'Coordinators',
                        typeof coordinators === 'number' ? coordinators.toLocaleString() : null
                    ]
                ]}
            />

            <SystemHealthNodeTable nodes={response.nodes} />
        </div>
    );
}
