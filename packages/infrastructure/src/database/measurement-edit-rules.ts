export type MeasurementEditRule = Readonly<{
  metric: 'weight' | 'temperature' | 'height' | 'heart_rate';
  unit: string;
  unitLabel: string;
  minimum: number;
  maximum: number;
  step: number;
}>;

const rules: readonly MeasurementEditRule[] = [
  { metric: 'weight', unit: 'kg', unitLabel: '公斤', minimum: 0.1, maximum: 1000, step: 0.1 },
  { metric: 'weight', unit: 'g', unitLabel: '克', minimum: 100, maximum: 1_000_000, step: 1 },
  { metric: 'temperature', unit: 'C', unitLabel: '摄氏度', minimum: 20, maximum: 50, step: 0.1 },
  { metric: 'temperature', unit: '℃', unitLabel: '摄氏度', minimum: 20, maximum: 50, step: 0.1 },
  { metric: 'temperature', unit: '°C', unitLabel: '摄氏度', minimum: 20, maximum: 50, step: 0.1 },
  { metric: 'height', unit: 'cm', unitLabel: '厘米', minimum: 10, maximum: 300, step: 0.1 },
  { metric: 'height', unit: 'm', unitLabel: '米', minimum: 0.1, maximum: 3, step: 0.01 },
  { metric: 'height', unit: 'mm', unitLabel: '毫米', minimum: 100, maximum: 3000, step: 1 },
  { metric: 'heart_rate', unit: 'bpm', unitLabel: '次/分钟', minimum: 1, maximum: 400, step: 1 },
];

const metricAliases: Readonly<Record<string, MeasurementEditRule['metric']>> = {
  weight: 'weight', body_weight: 'weight', '体重': 'weight',
  temperature: 'temperature', body_temperature: 'temperature', '体温': 'temperature',
  height: 'height', body_height: 'height', '身高': 'height',
  heart_rate: 'heart_rate', heartrate: 'heart_rate', pulse: 'heart_rate', '心率': 'heart_rate', '脉搏': 'heart_rate',
};

function normalizedMetric(details: Readonly<Record<string, unknown>>): MeasurementEditRule['metric'] | undefined {
  for (const key of ['metric', 'name', 'fieldType'] as const) {
    const value = details[key];
    if (typeof value === 'string') {
      const metric = metricAliases[value.trim().toLowerCase()];
      if (metric) return metric;
    }
  }
  const unit = details.unit;
  if (typeof unit !== 'string') return undefined;
  const candidates = [...new Set(rules.filter(rule => rule.unit === unit).map(rule => rule.metric))];
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function resolveMeasurementEditRule(details: Readonly<Record<string, unknown>>): MeasurementEditRule | undefined {
  const metric = normalizedMetric(details);
  const unit = details.unit;
  if (!metric || typeof unit !== 'string') return undefined;
  return rules.find(rule => rule.metric === metric && rule.unit === unit);
}

export function isValidMeasurementValue(rule: MeasurementEditRule, value: number): boolean {
  return Number.isFinite(value) && value >= rule.minimum && value <= rule.maximum;
}
