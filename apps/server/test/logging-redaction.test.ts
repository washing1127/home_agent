import { expect, test, vi } from 'vitest';
import { createOperationalLogger, redactLogRecord } from '../src/bootstrap/logging';

test('recursively whitelists operational fields and redacts secrets, bodies and paths', () => {
  const value = redactLogRecord({ service: 'web', route: '/api/v1/messages', status: 'failed', requestId: 'r1', cookie: 'session=secret', apiKey: 'sk-secret', body: { text: 'private health text' }, attachmentPath: '/private/family/report.pdf', error: { category: 'provider', message: 'Bearer hidden-value' } });
  const serialized = JSON.stringify(value);
  expect(value).toMatchObject({ service: 'web', route: '/api/v1/messages', status: 'failed', requestId: 'r1' });
  expect(serialized).not.toContain('session=secret');
  expect(serialized).not.toContain('sk-secret');
  expect(serialized).not.toContain('private health text');
  expect(serialized).not.toContain('/private/family');
  expect(serialized).not.toContain('hidden-value');
});
test('real Pino message arguments cannot bypass redaction',()=>{const writes:string[]=[],spy=vi.spyOn(process.stdout,'write').mockImplementation(((value:unknown)=>{writes.push(String(value));return true;}) as typeof process.stdout.write);try{createOperationalLogger({service:'web',version:'test'}).info('private diagnosis');}finally{spy.mockRestore();}expect(writes.join('')).not.toContain('private diagnosis');});

test('Harness logs retain typed section and budget metadata but not arbitrary text in those fields',()=>{
  expect(redactLogRecord({contextSection:'retrievedContext',estimatedInputTokens:64000,body:'private diagnosis'})).toEqual({contextSection:'retrievedContext',estimatedInputTokens:64000});
  expect(JSON.stringify(redactLogRecord({contextSection:'private diagnosis',estimatedInputTokens:'private diagnosis'}))).not.toContain('private diagnosis');
});
