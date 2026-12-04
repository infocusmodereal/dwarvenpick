import type { SystemHealthResponse } from '../types';
import { healthNumber, healthText } from './healthDetails';
import SystemHealthMetrics from './SystemHealthMetrics';
import SystemHealthNodeTable from './SystemHealthNodeTable';

type PostgresSystemHealthViewProps = {
    response: SystemHealthResponse;
};

export default function PostgresSystemHealthView({ response }: PostgresSystemHealthViewProps) {
    const serverVersion = healthText(response.details?.serverVersion);
    const uptimeSeconds = healthNumber(response.details?.uptimeSeconds);
    const standbyCount = healthNumber(response.details?.standbyCount);

    return (
        <div className="health-section">
            <h3>PostgreSQL Cluster</h3>
            <SystemHealthMetrics
                metrics={[
                    ['Version', serverVersion],
                    [
                        'Uptime (s)',
                        typeof uptimeSeconds === 'number'
                            ? Math.max(0, Math.floor(uptimeSeconds)).toLocaleString()
                            : null
                    ],
                    [
                        'Standbys',
                        typeof standbyCount === 'number' ? standbyCount.toLocaleString() : null
                    ]
                ]}
            />
            <SystemHealthNodeTable nodes={response.nodes} />
        </div>
    );
}
