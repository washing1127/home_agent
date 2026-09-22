import { describe, expect, test } from 'vitest';

import { createExternalDataTools } from '../src/tools/external-data';
import { AgentToolRegistry } from '../src/tools/registry';
import { ToolExecutor } from '../src/tools/executor';
import { runContext } from './support/agent';

const install = (dependencies: Parameters<typeof createExternalDataTools>[0]) => {
  const registry = new AgentToolRegistry();
  for (const tool of createExternalDataTools(dependencies)) registry.register(tool);
  const run = runContext();
  for (const tool of registry.entries()) run.allowedTools.add(`${tool.name}/v${tool.version}`);
  return { registry, run };
};

describe('external read-only tools', () => {
  test('地点候选先规范化，再按受控引用查询天气并保留来源与有效期', async () => {
    const calls: unknown[] = [];
    const { registry, run } = install({
      places: { async search(input) { calls.push(input); return { places: [{ placeRef: 'place-provider-1', name: '虚构公园', address: '测试路', latitude: 31.2, longitude: 121.4 }], source: 'fake-place', retrievedAt: '2026-09-21T00:00:00.000Z' }; } },
      weather: { async get(input) { calls.push(input); return { kind: 'current', placeRef: input.placeRef, timezone: 'Asia/Shanghai', observedAt: '2026-09-21T01:00:00.000Z', values: { temperatureC: 23 }, source: 'fake-weather', retrievedAt: '2026-09-21T01:01:00.000Z', validUntil: '2026-09-21T01:31:00.000Z' }; } },
    });
    const executor = new ToolExecutor(registry);
    const place = await executor.executeBatch(run, [{ requestKey: 'place', tool: 'place.search', toolVersion: 1, arguments: { query: '附近公园', limit: 3 }, reasonCode: 'trip' }]);
    const weather = await executor.executeBatch(run, [{ requestKey: 'weather', tool: 'weather.get', toolVersion: 1, arguments: { placeRef: 'place-provider-1', kind: 'current' }, reasonCode: 'trip' }]);
    expect(place[0]).toMatchObject({ status: 'succeeded', data: { places: [{ placeRef: 'place-provider-1' }], source: 'fake-place' } });
    expect(weather[0]).toMatchObject({ status: 'succeeded', validUntil: '2026-09-21T01:31:00.000Z', data: { values: { temperatureC: 23 }, source: 'fake-weather' } });
    expect(calls).toEqual([{ query: '附近公园', limit: 3 }, { placeRef: 'place-provider-1', kind: 'current' }]);
  });

  test('营养换算由确定性代码按实际摄入克数完成并分开返回标准值与假设', async () => {
    const { registry, run } = install({ nutrition: { async search() { return { foods: [], source: 'fake', retrievedAt: '2026-09-21T00:00:00.000Z' }; }, async get() { return { foodRef: 'rice-1', name: '米饭', basisGrams: 100, nutrients: { energyKcal: 116, proteinGrams: 2.6 }, source: 'fake-nutrition', retrievedAt: '2026-09-21T00:00:00.000Z' }; } } });
    const [result] = await new ToolExecutor(registry).executeBatch(run, [{ requestKey: 'nutrition', tool: 'nutrition.get', toolVersion: 1, arguments: { foodRef: 'rice-1', consumedGrams: 75 }, reasonCode: 'actual_intake' }]);
    expect(result).toMatchObject({ status: 'succeeded', data: { standard: { basisGrams: 100, nutrients: { energyKcal: 116, proteinGrams: 2.6 } }, assumption: { consumedGrams: 75 }, calculated: { formulaVersion: 1, nutrients: { energyKcal: 87, proteinGrams: 1.95 } }, source: 'fake-nutrition' } });
  });

  test('网页工具只接受运行时建立的临时URL引用，失败返回稳定行动提示', async () => {
    const seen: string[] = [];
    const { registry, run } = install({ webPages: { async fetch(url) { seen.push(url); throw new Error('login required'); } } });
    run.urlRefs!.set('url-1', 'https://example.test/article');
    const [result] = await new ToolExecutor(registry).executeBatch(run, [{ requestKey: 'page', tool: 'web_page.fetch', toolVersion: 1, arguments: { urlRef: 'url-1' }, reasonCode: 'user_link' }]);
    expect(seen).toEqual(['https://example.test/article']);
    expect(result).toMatchObject({ status: 'succeeded', data: { available: false, code: 'WEB_PAGE_UNAVAILABLE', actionHint: expect.stringContaining('复制页面文字') } });
    await expect(new ToolExecutor(registry).executeBatch(run, [{ requestKey: 'bad', tool: 'web_page.fetch', toolVersion: 1, arguments: { url: 'http://127.0.0.1/' }, reasonCode: 'user_link' } as never])).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
