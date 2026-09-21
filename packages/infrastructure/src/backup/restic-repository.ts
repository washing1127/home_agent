import { spawn } from 'node:child_process';
import type { BackupRepository, BackupSnapshotInput, BackupSnapshotRef, BackupVerificationResult, BackupRetentionPolicy } from '@home-health/application';

export type CommandInvocation = Readonly<{ executable: string; args: readonly string[]; env: Readonly<Record<string, string>>; cwd?: string }>;
export type CommandResult = Readonly<{ stdout: string; stderr: string; exitCode: number }>;
export type CommandRunner = (invocation: CommandInvocation) => Promise<CommandResult>;

const defaultRunner: CommandRunner = invocation => new Promise((resolve, reject) => {
  const child = spawn(invocation.executable, [...invocation.args], { ...(invocation.cwd ? { cwd: invocation.cwd } : {}), env: { PATH: process.env.PATH ?? '', ...invocation.env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += String(chunk); }); child.stderr.on('data', chunk => { stderr += String(chunk); });
  child.once('error', reject); child.once('close', code => resolve({ stdout, stderr, exitCode: code ?? 1 }));
});

type ResticOptions = Readonly<{ executable: string; repositoryFile: string; passwordFile: string; run?: CommandRunner; now?: () => Date; wait?: (ms: number) => Promise<void>; audit?: (event: Readonly<Record<string, unknown>>) => Promise<void> }>;
type ResticLock = Readonly<{ id: string; time: string; hostname: string; pid: number }>;

export class ResticBackupRepository implements BackupRepository {
  readonly #run: CommandRunner; readonly #now: () => Date; readonly #wait: (ms: number) => Promise<void>;
  constructor(private readonly options: ResticOptions) { this.#run = options.run ?? defaultRunner; this.#now = options.now ?? (() => new Date()); this.#wait = options.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms))); }
  private invoke(args: readonly string[], cwd?: string) { return this.#run({ executable: this.options.executable, args, env: { RESTIC_REPOSITORY_FILE: this.options.repositoryFile, RESTIC_PASSWORD_FILE: this.options.passwordFile }, ...(cwd ? { cwd } : {}) }); }
  private async checked(args: readonly string[], cwd?: string) { const result = await this.invoke(args, cwd); if (result.exitCode !== 0) throw new Error('BACKUP_REPOSITORY_COMMAND_FAILED'); return result; }
  async createSnapshot(input: BackupSnapshotInput): Promise<BackupSnapshotRef> { const result = await this.checked(['backup', '--json', '--tag', `recovery-point:${input.recoveryPointId}`, '--', '.'], input.stagingDirectory); const lines=result.stdout.trim().split('\n');const summary=JSON.parse(lines.at(-1)??'{}') as {snapshot_id?:string};if(!summary.snapshot_id)throw new Error('BACKUP_SNAPSHOT_RESULT_INVALID');return{id:summary.snapshot_id,recoveryPointId:input.recoveryPointId,createdAt:new Date().toISOString()}; }
  async listSnapshots(): Promise<BackupSnapshotRef[]> { const result=await this.checked(['snapshots','--json']);return (JSON.parse(result.stdout) as Array<{id:string;short_id?:string;time:string;tags?:string[]}>).map(item=>({id:item.id,createdAt:item.time,recoveryPointId:item.tags?.find(tag=>tag.startsWith('recovery-point:'))?.slice(15)??''})); }
  async verifySnapshot(snapshotId:string):Promise<BackupVerificationResult>{await this.checked(['check','--read-data-subset=5%']);const found=(await this.listSnapshots()).some(item=>item.id===snapshotId);return{snapshotId,readable:found,verifiedAt:this.#now().toISOString()};}
  async restoreSnapshot(snapshotId:string,targetDirectory:string):Promise<void>{await this.checked(['restore',snapshotId,'--target',targetDirectory]);}
  async applyRetention(policy:BackupRetentionPolicy):Promise<void>{await this.checked(['forget','--prune','--keep-daily',String(policy.daily),'--keep-weekly',String(policy.weekly),'--keep-monthly',String(policy.monthly)]);}
  private async locks():Promise<ResticLock[]>{const result=await this.checked(['list','locks','--json']);return JSON.parse(result.stdout) as ResticLock[];}
  async recoverStaleLocks(input:Readonly<{staleAfterMs:number;confirmationDelayMs:number;hasActiveTask:()=>Promise<boolean>;isOwnerDefinitelyInactive:(lock:ResticLock)=>Promise<boolean>}>):Promise<boolean>{
    if(await input.hasActiveTask())return false;const first=await this.locks(),now=this.#now().getTime();
    if(!first.length||first.some(lock=>now-new Date(lock.time).getTime()<=input.staleAfterMs))return false;
    if(!(await Promise.all(first.map(lock=>input.isOwnerDefinitelyInactive(lock)))).every(Boolean))return false;
    await this.#wait(input.confirmationDelayMs);if(await input.hasActiveTask())return false;const second=await this.locks();
    if(JSON.stringify(second.map(lock=>[lock.id,lock.time]).sort())!==JSON.stringify(first.map(lock=>[lock.id,lock.time]).sort()))return false;
    if(!(await Promise.all(second.map(lock=>input.isOwnerDefinitelyInactive(lock)))).every(Boolean))return false;
    await this.checked(['unlock']);for(const lock of second)await this.options.audit?.({operation:'backup.restic.unlock',lockId:lock.id,hostname:lock.hostname,pid:lock.pid,at:this.#now().toISOString()});await this.checked(['check']);return true;
  }
}
