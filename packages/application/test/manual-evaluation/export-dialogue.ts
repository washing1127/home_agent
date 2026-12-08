/** Export fictional requests for a separately authorized manual Provider evaluation. No network or Secrets. */
import { writeFileSync } from 'node:fs';
import { assembleHarnessTurn } from '../../src/agent/prompt-assembler';
import { defaultHarnessProfile } from '../../src/agent/harness-profile';
import { dialogueCases } from './dialogue-cases';

const destination = process.argv[2];
if (!destination) throw new Error('Usage: tsx export-dialogue.ts /absolute/path/requests.json');
writeFileSync(destination, JSON.stringify(dialogueCases.map(item => ({
  id: item.id, expectation: item.expectation, phase: item.phase,
  messages: assembleHarnessTurn(defaultHarnessProfile(), item.phase, item.request).messages,
})), null, 2), { mode: 0o600 });
