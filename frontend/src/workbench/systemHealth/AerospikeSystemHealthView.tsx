import type { SystemHealthResponse } from '../types';
import { healthText } from './healthDetails';
import SystemHealthMetrics from './SystemHealthMetrics';
import SystemHealthNodeTable from './SystemHealthNodeTable';

type AerospikeSystemHealthViewProps = {
    response: SystemHealthResponse;
};

export default function AerospikeSystemHealthView({ response }: AerospikeSystemHealthViewProps) {
    const serverVersion = healthText(response.details?.serverVersion);
    const clusterName = healthText(response.details?.clusterName);
    const namespace = healthText(response.details?.namespace);

    return (
        <div className="health-section">
            <h3>Aerospike Cluster</h3>

            <SystemHealthMetrics
                metrics={[
                    ['Cluster', clusterName],
                    ['Namespace', namespace],
                    ['Version', serverVersion]
                ]}
            />

            <SystemHealthNodeTable nodes={response.nodes} />
        </div>
    );
}
