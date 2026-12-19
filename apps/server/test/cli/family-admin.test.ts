import { expect, test, vi } from 'vitest';
import { createAdminCli, InMemoryOperationLedger } from '../../src/modules/admin-cli/core';

function controller(role: 'member' | 'admin' = 'admin') {
  const services = {
    read: vi.fn(async () => ({ members: [], relationships: [], aliases: [] })),
    preview: vi.fn(async () => ({targetId: 'one', current: 'existing', next:'change', reversible:true})),
    execute: vi.fn(async () => ({targetId: 'one',status:'succeeded'})),
  };
  const cli = createAdminCli({actor:{householdId:'home',memberId:'admin',role,osAccount:'test'},services,ledger:new InMemoryOperationLedger()});
  return { cli, services };
}

test('family management is admin-only and all modifications require a reason and an operation key',async()=>{
  const ordinary = controller('member'), admin = controller();
  expect(await ordinary.cli.run(['members:family'])).toMatchObject({exitCode:4});
  expect(ordinary.services.read).not.toHaveBeenCalled();
  expect(await admin.cli.run(['members:family'])).toMatchObject({exitCode:0});
  for (const command of ['profile','add-relation','remove-relation','add-alias','remove-alias']) {
    expect(await admin.cli.run(['members:'+command,'--member','one'])).toMatchObject({errorCode:'REASON_REQUIRED'});
  }
  expect(await admin.cli.run(['members:add-relation','--member','one','--relative','two','--kind','parent','--reason','setup'])).toMatchObject({errorCode:'MISSING_OPERATION_KEY'});
  expect(admin.services.execute).not.toHaveBeenCalled();
});

test('retry of a relationship command does not execute it twice or accept a different relative',async()=>{
  const {cli,services}=controller();
  const args = ['members:add-relation','--member','one','--kind','parent','--operation-key','key','--reason','setup','--relative'];
  expect(await cli.run([...args,'two'])).toMatchObject({exitCode:0});
  expect(await cli.run([...args,'two'])).toMatchObject({exitCode:0,replayed:true});
  expect(await cli.run([...args,'three'])).toMatchObject({errorCode:'OPERATION_KEY_CONFLICT'});
  expect(services.execute).toHaveBeenCalledTimes(1);
});
