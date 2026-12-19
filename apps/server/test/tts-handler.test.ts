import { createHash, randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { spokenText } from '../src/modules/tts/spoken-text';
import { createTtsTaskHandler } from '../src/modules/tasks/tts-handler';

test('朗读去掉 Markdown 格式，原始回复及其缓存标识保持不变', async () => {
  const original = [
    '## 早餐', '', '- **鸡蛋**', '- 牛奶', '', '---', '', '> 血糖 < 6.1 mmol/L', '',
    '| 食物 | 重量 |', '| --- | ---: |', '| **鸡蛋** | 50 g |', '',
    '[参考资料](https://example.invalid) ![牛奶](https://example.invalid/milk.png)',
  ].join('\n');
  const payload = {
    messageId: randomUUID(), finalTextSha256: createHash('sha256').update(original).digest('hex'),
    voiceConfigVersion: 'voice-v1', providerServiceVersion: 'tts-v1',
  };
  const householdId = randomUUID(), taskRecordId = randomUUID(), signal = new AbortController().signal;
  const canonical = { text: original, voice: 'fictional', format: 'mp3', cacheId: randomUUID() };
  const result = { audio: new Uint8Array([1]), mimeType: 'audio/mpeg' };
  const store = {
    request: vi.fn(), audio: vi.fn(), fail: vi.fn(),
    loadCanonical: vi.fn(async () => canonical), complete: vi.fn(async () => canonical.cacheId),
  };
  const synthesize = vi.fn(async () => result);
  const handler = createTtsTaskHandler(store, { synthesize });
  expect(await handler.execute(payload, { householdId, taskRecordId, signal })).toMatchObject({ status: 'succeeded' });
  expect(store.loadCanonical).toHaveBeenCalledWith(householdId, payload);
  expect(synthesize).toHaveBeenCalledWith({
    text: '早餐\n鸡蛋\n牛奶\n血糖 < 6.1 mmol/L\n食物，重量\n鸡蛋，50 g\n参考资料 牛奶',
    voice: canonical.voice, format: canonical.format,
  }, { signal, taskRecordId });
  expect(canonical.text).toBe(original);
  expect(store.complete).toHaveBeenCalledWith(householdId, payload, result);
});

test('朗读保留有序步骤的起始序号、数字范围和检测单位', () => {
  expect(spokenText('2. **复测** 120/80 mmHg\n3. 步行 5~10 分钟，休息 3~5 分钟')).toBe(
    '2. 复测 120/80 mmHg\n3. 步行 5~10 分钟，休息 3~5 分钟',
  );
});
