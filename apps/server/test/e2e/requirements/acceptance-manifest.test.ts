import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

import { V1_ACCEPTANCE_SCENARIOS } from './acceptance-manifest';

const automated = new Set(['automated_pass', 'partial']);

describe('v1 acceptance manifest', () => {
  test('maps every product requirement exactly once and keeps evidence honest', async () => {
    expect(V1_ACCEPTANCE_SCENARIOS.map(item => item.id)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
    expect(new Set(V1_ACCEPTANCE_SCENARIOS.map(item => item.id)).size).toBe(40);

    for (const scenario of V1_ACCEPTANCE_SCENARIOS) {
      expect(['automated_pass', 'partial', 'manual_pending', 'uncovered']).toContain(scenario.status);
      expect(scenario.title.length).toBeGreaterThan(3);
      if (automated.has(scenario.status)) {
        expect(scenario.automatedEvidence.length).toBeGreaterThan(0);
        for (const evidence of scenario.automatedEvidence) {
          expect(evidence.testName.length).toBeGreaterThan(5);
          await expect(access(resolve(evidence.file))).resolves.toBeUndefined();
        }
      }
      if (scenario.status === 'manual_pending') {
        expect(scenario.manualProcedure?.length).toBeGreaterThan(20);
        expect(scenario.requiredEvidence?.length).toBeGreaterThan(0);
      }
      if (scenario.status === 'uncovered') expect(scenario.gap?.length).toBeGreaterThan(10);
    }
  });

  test('does not claim full release acceptance while any scenario lacks executed evidence', () => {
    const blockers = V1_ACCEPTANCE_SCENARIOS.filter(item => item.status !== 'automated_pass');
    expect(blockers.length).toBeGreaterThan(0);
    expect(blockers.some(item => item.status === 'manual_pending')).toBe(true);
    expect(blockers.some(item => item.status === 'partial')).toBe(true);
  });
});
