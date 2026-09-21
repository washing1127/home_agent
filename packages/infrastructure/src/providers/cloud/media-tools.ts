import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { SafeError, type AttachmentMediaTools, type ProviderFileInput } from '@home-health/application';
import { v7 as uuidV7 } from 'uuid';

export type MediaCommandRunner = (executable: string, args: readonly string[]) => Promise<{ stdout: string; stderr: string }>;
const runFile = promisify(execFile);
const defaultRunner: MediaCommandRunner = async (executable, args) => { const result = await runFile(executable, [...args], { maxBuffer: 2 * 1024 * 1024, timeout: 120_000 }); return { stdout: result.stdout, stderr: result.stderr }; };

export class CliAttachmentMediaTools implements AttachmentMediaTools {
  constructor(private readonly run: MediaCommandRunner = defaultRunner, private readonly maxPreparedBytes = 32 * 1024 * 1024) {}
  async inspect(input: ProviderFileInput): Promise<unknown> {
    return this.withInput(input, async path => {
      if (input.mediaType === 'application/pdf') { const { stdout } = await this.run('pdfinfo', [path]); const pages = /^Pages:\s+(\d+)$/mi.exec(stdout)?.[1]; if (!pages) throw mediaFailure(); return { pageCount: Number(pages) }; }
      const { stdout } = await this.run('ffprobe', ['-v', 'error', '-show_entries', input.mediaType.startsWith('audio/') ? 'format=duration:stream=codec_name' : 'stream=width,height', '-of', 'json', path]);
      const parsed = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_name?: string; width?: number; height?: number }[] }, stream = parsed.streams?.[0];
      if (input.mediaType.startsWith('audio/')) { const duration = Number(parsed.format?.duration); if (!Number.isFinite(duration) || duration <= 0) throw mediaFailure(); return { durationMs: Math.round(duration * 1000), codecSupported: stream?.codec_name === 'pcm_s16le' }; }
      if (!stream?.width || !stream.height) throw mediaFailure(); return { width: stream.width, height: stream.height };
    });
  }
  async prepareAudioSegment(input: ProviderFileInput, range: { startMs: number; endMs: number }): Promise<ProviderFileInput> {
    return this.transform(input, 'audio.wav', 'audio/wav', async (source, target) => this.run('ffmpeg', ['-v', 'error', '-ss', seconds(range.startMs), '-to', seconds(range.endMs), '-i', source, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-y', target]));
  }
  async prepareImage(input: ProviderFileInput): Promise<ProviderFileInput> { return this.transform(input, 'image.png', 'image/png', async (source, target) => this.run('ffmpeg', ['-v', 'error', '-i', source, '-frames:v', '1', '-y', target])); }
  async preparePdfPage(input: ProviderFileInput, pageNo: number): Promise<ProviderFileInput> {
    if (!Number.isInteger(pageNo) || pageNo < 1) throw mediaFailure();
    return this.withInput(input, async (source, dir) => { const prefix = join(dir, 'page'); await this.run('pdftoppm', ['-f', String(pageNo), '-l', String(pageNo), '-singlefile', '-png', '-r', '144', source, prefix]); return prepared(await readFile(`${prefix}.png`), 'image/png', this.maxPreparedBytes); });
  }
  private async transform(input: ProviderFileInput, filename: string, mediaType: string, command: (source: string, target: string) => Promise<unknown>) { return this.withInput(input, async (source, dir) => { const target = join(dir, filename); await command(source, target); return prepared(await readFile(target), mediaType, this.maxPreparedBytes); }); }
  private async withInput<T>(input: ProviderFileInput, use: (path: string, directory: string) => Promise<T>): Promise<T> {
    const directory = await mkdtemp(join(tmpdir(), 'home-health-media-')), path = join(directory, 'input');
    try { const data = await collect(input, this.maxPreparedBytes * 8); await writeFile(path, data); return await use(path, directory); }
    catch (cause) { if (cause instanceof SafeError) throw cause; throw mediaFailure(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  }
}
function seconds(value: number) { return (value / 1000).toFixed(3); }
async function collect(input: ProviderFileInput, limit: number) { const chunks: Uint8Array[] = []; let total = 0; for await (const chunk of await input.openStream()) { total += chunk.byteLength; if (total > limit) throw mediaFailure(); chunks.push(chunk); } return Buffer.concat(chunks.map(chunk => Buffer.from(chunk))); }
function prepared(data: Uint8Array, mediaType: string, limit: number): ProviderFileInput { if (!data.byteLength || data.byteLength > limit) throw mediaFailure(); const copy = new Uint8Array(data); return { objectId: uuidV7(), mediaType, sizeBytes: copy.byteLength, sha256: createHash('sha256').update(copy).digest('hex'), async openStream() { return (async function* () { yield copy; })(); } }; }
function mediaFailure() { return new SafeError({ code: 'MEDIA_PREPARATION_FAILED', category: 'provider', retryable: false, userMessage: '附件暂时无法处理。' }); }
