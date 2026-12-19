import { readFileSync } from 'node:fs';
import { defaultHarnessProfile, parseHarnessProfile } from '../../src/agent/harness-profile';
import { evaluateOffline } from './evaluate';

const path = process.argv[2];
const profile = path ? parseHarnessProfile(JSON.parse(readFileSync(path,'utf8')), ['health_context.search']) : defaultHarnessProfile(['health_context.search']);
const report = await evaluateOffline(profile);
console.log(JSON.stringify(report,null,2));
if (!report.passed) process.exitCode = 1;
