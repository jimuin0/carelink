import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stackId,fixtureInput} from './ci-isolation.mjs';
test('exactly one disposable database',()=>{
  const id='a'.repeat(64), name='supabase_db_carelink', row=id+' '+name;
  assert.equal(stackId(name,[row]),id);
  for (const rows of [[],[row,row],[row+'2'],['bad '+name]]) assert.throws(()=>stackId(name,rows));
});
test('reject empty, binary, oversized and client commands',()=>{
  for (const value of ['',String.fromCharCode(0),'\\q','x'.repeat(4194305)]) assert.throws(()=>fixtureInput(Buffer.from(value)));
  assert.equal(fixtureInput(Buffer.from('SELECT 1;')).toString(),'SELECT 1;');
});
