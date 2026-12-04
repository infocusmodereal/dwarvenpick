import type { SystemHealthResponse } from '../types';
import { healthNumber, healthText } from './healthDetails';
import SystemHealthMetrics from './SystemHealthMetrics';
import SystemHealthNodeTable from './SystemHealthNodeTable';

type MariaDbSystemHealthViewProps = {
    response: SystemHealthResponse;
};

export default function MariaDbSystemHealthView({ response }: MariaDbSystemHealthViewProps) {
    const title = response.engine === 'MYSQL' ? 'MySQL' : 'MariaDB';
    const serverVersion = healthText(response.details?.serverVersion);
    const uptimeSeconds = healthNumber(response.details?.uptimeSeconds);
    const wsrepClusterSize = healthNumber(response.details?.wsrepClusterSize);
    const wsrepClusterStatus = healthText(response.details?.wsrepClusterStatus);
    const wsrepReady = healthText(response.details?.wsrepReady);
    const wsrepConnected = healthText(response.details?.wsrepConnected);
    const wsrepLocalStateComment = healthText(response.details?.wsrepLocalStateComment);
    const readOnly = response.details?.readOnly as boolean | undefined;

    return (
        <div className="health-section">
            <h3>{title} Cluster</h3>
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
                        'Cluster Size',
                        typeof wsrepClusterSize === 'number'
                            ? wsrepClusterSize.toLocaleString()
                            : null
                    ],
                    ['Cluster Status', wsrepClusterStatus],
                    ['Galera Ready', wsrepReady],
                    ['Galera Connected', wsrepConnected],
                    ['Galera State', wsrepLocalStateComment],
                    ['Read Only', typeof readOnly === 'boolean' ? (readOnly ? 'Yes' : 'No') : null]
                ]}
            />
            <SystemHealthNodeTable nodes={response.nodes} />
        </div>
    );
}
