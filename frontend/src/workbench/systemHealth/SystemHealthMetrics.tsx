type HealthMetric = readonly [label: string, value: string | null | undefined];

export default function SystemHealthMetrics({ metrics }: { metrics: readonly HealthMetric[] }) {
    const available = metrics.filter(([, value]) => value != null);
    if (!available.length) return null;

    return (
        <dl className="health-metrics">
            {available.map(([label, value]) => (
                <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                </div>
            ))}
        </dl>
    );
}
