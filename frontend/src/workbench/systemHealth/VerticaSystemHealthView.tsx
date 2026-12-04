import type { SystemHealthResponse } from '../types';
import { healthText } from './healthDetails';
import SystemHealthMetrics from './SystemHealthMetrics';
import SystemHealthNodeTable from './SystemHealthNodeTable';

type VerticaSystemHealthViewProps = {
    response: SystemHealthResponse;
};

export default function VerticaSystemHealthView({ response }: VerticaSystemHealthViewProps) {
    const databaseName = healthText(response.details?.databaseName);
    const serverVersion = healthText(response.details?.serverVersion);
    const loadBalancePolicy = healthText(response.details?.loadBalancePolicy);
    const databaseStartTime = healthText(response.details?.databaseStartTime);

    return (
        <div className="health-section">
            <h3>Vertica Cluster</h3>

            <SystemHealthMetrics
                metrics={[
                    ['Database', databaseName],
                    ['Version', serverVersion],
                    ['Load Balance', loadBalancePolicy],
                    ['Database Started', databaseStartTime]
                ]}
            />

            <SystemHealthNodeTable nodes={response.nodes} />
        </div>
    );
}
