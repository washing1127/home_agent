import { mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test, vi } from 'vitest';
import example from '../../../config/examples/harness-profile.json';

async function cli() {
  const path = '../src/entrypoints/harness-cli';
  const module = await import(path).catch(() => undefined) as typeof import('../src/entrypoints/harness-cli') | undefined;
  expect(module, 'offline Harness CLI must exist').toBeDefined(); return module!.runHarnessCli;
}
test('validate and preview use fictional data without credentials, database or Provider calls', async () => {
  const run = await cli(), output: string[] = [];
  expect(await run(['validate', 'config/examples/harness-profile.json'], value => output.push(value))).toBe(0);
  const metadata = JSON.parse(output.pop()!) as { sha256: string }; expect(metadata.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(await run(['preview', 'config/examples/harness-profile.json', '--fixture', 'meal', '--phase', 'finalResponse'], value => output.push(value))).toBe(0);
  const result = JSON.parse(output.pop()!) as { messages: { role: string; content: string }[]; sha256: string };
  expect(result.sha256).toBe(metadata.sha256);
  expect(result.messages.map(message => message.role)).toEqual(['system', 'user', 'user']);
  expect(result.messages[2]!.content).toBe('请记录虚构午餐：一碗粥。');
  expect(result.messages[1]!.content).toContain('虚构午餐');
  expect(result.messages[1]!.content).toContain('一碗粥');
});
test('invalid config and arbitrary fixture paths return safe error codes without echoing content', async () => {
  const run = await cli(), directory = await mkdtemp(join(tmpdir(), 'harness-cli-')), path = join(directory, 'bad.json'), output: string[] = [];
  await writeFile(path, JSON.stringify({ ...example, sensitive: 'SECRET_CANARY' }));
  expect(await run(['validate', path], value => output.push(value))).toBe(2);
  expect(output.join('')).not.toContain('SECRET_CANARY');
  expect(await run(['preview', 'config/examples/harness-profile.json', '--fixture', '/etc/passwd'], value => output.push(value))).toBe(2);
});

test('admin routes harness before reading database credentials', async () => {
  const { runAdminCli } = await import('../src/entrypoints/admin');
  const output: string[] = [];
  const writer = vi.spyOn(process.stdout, 'write').mockImplementation(value => { output.push(String(value)); return true; });
  try {
    expect(await runAdminCli(['harness', 'validate', 'config/examples/harness-profile.json'], { DATABASE_URL_FILE: '/nonexistent/fictional-database-secret' })).toBe(0);
    expect(output.join('')).toContain('"status":"valid"');
  } finally { writer.mockRestore(); }
});

test('offline preview knows the production health query schema without executing it', async () => {
  const run=await cli(),directory=await mkdtemp(join(tmpdir(),'harness-query-preview-')),path=join(directory,'harness.json'),output:string[]=[];
  await writeFile(path,JSON.stringify({...example,tools:{...example.tools,decision:['health_context.search']}}));
  expect(await run(['validate',path],value=>output.push(value))).toBe(0);
  expect(await run(['preview',path,'--fixture','meal'],value=>output.push(value))).toBe(0);
  const result=JSON.parse(output.pop()!) as {messages:{content:string}[]};
  expect(result.messages[1]!.content).toContain('health_context.search');
  expect(result.messages[1]!.content).toContain('relatedMemberRefs');
});
test('preview respects an explicitly empty tool allowlist',async()=>{
 const run=await cli(),output:string[]=[];
 expect(await run(['preview','config/examples/harness-profile.json','--fixture','meal'],value=>output.push(value))).toBe(0);
 const preview=JSON.parse(output[0]!) as {messages:{content:string}[]};
 expect(JSON.parse(preview.messages[1]!.content).availableTools).toEqual([]);
});
