import { registry } from '../metrics';

export async function readMetric(name: string, labels: Record<string, string> = {}) {
    const metric = registry.getSingleMetric('sir_goose_' + name);
    if (!metric) throw new Error('Unknown metric ' + name);
    const { values } = await metric.get();
    return values.find((sample) => Object.entries(labels).every(([key, value]) => sample.labels[key] === value))?.value ?? 0;
}
