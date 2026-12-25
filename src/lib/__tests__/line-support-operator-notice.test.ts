/** @jest-environment @stryker-mutator/jest-runner/jest-env/node */
jest.mock('../supabase-server',()=>({createServiceRoleClient:jest.fn(()=>({synthetic:true}))}));
jest.mock('../operator-notice-outbox',()=>({deliverOperatorNotices:jest.fn()}));
import { createServiceRoleClient } from '../supabase-server';
import { deliverOperatorNotices } from '../operator-notice-outbox';
import type { SupabaseClient } from '@supabase/supabase-js';
import { deliverLineSupportOperatorNotice,enqueueStalledLineSupportNotices,settleLineSupportFallbackNotice } from '../line-support-operator-notice';
import { supportJobSchema } from '../line-support-store';
const deliver=deliverOperatorNotices as jest.Mock;
let warn:jest.SpyInstance;
beforeEach(()=>{jest.clearAllMocks();warn=jest.spyOn(console,'warn').mockImplementation(()=>{});});
afterEach(()=>{warn.mockRestore();});
test('only the affected event is sent through the existing operator outbox',async()=>{
 deliver.mockResolvedValueOnce({sent:1,failed:0});await deliverLineSupportOperatorNotice('event-1');
 expect(deliver).toHaveBeenCalledWith({synthetic:true},expect.any(Date),['line-support-operator:event-1'],20000);expect(warn).not.toHaveBeenCalled();
});
test('a failed send is left to the scheduled retry without exposing the event',async()=>{
 deliver.mockResolvedValueOnce({sent:0,failed:1});await expect(deliverLineSupportOperatorNotice('event-1')).resolves.toBeUndefined();
 expect(warn).toHaveBeenCalledTimes(1);expect(JSON.stringify(warn.mock.calls)).not.toContain('event-1');
});
test.each(['client','outbox'])('an unavailable %s never changes the consultation result',async source=>{
 if(source==='client')(createServiceRoleClient as jest.Mock).mockImplementationOnce(()=>{throw new Error('private');});else deliver.mockRejectedValueOnce(new Error('private'));
 await expect(deliverLineSupportOperatorNotice('event-1')).resolves.toBeUndefined();expect(warn).toHaveBeenCalledTimes(1);expect(JSON.stringify(warn.mock.calls)).not.toContain('private');
});
test('job receipts from a database without the new field remain valid',()=>{
 expect(supportJobSchema.parse({state:'done',rollout:'live',delivery_id:null})).toMatchObject({operator_notice:false});
 expect(supportJobSchema.parse({state:'done',rollout:'live',delivery_id:null,operator_notice:true})).toMatchObject({operator_notice:true});
});

function outbox(result:()=>unknown){
 const abortSignal=jest.fn(result),is=jest.fn(()=>({abortSignal})),eq=jest.fn(()=>({is})),update=jest.fn(()=>({eq})),from=jest.fn(()=>({update}));
 (createServiceRoleClient as jest.Mock).mockReturnValueOnce({from});return {from,update,eq,is};
}
test.each([[true,{slack_sent_at:expect.any(String),sent_at:expect.any(String)}],[false,{claimed_at:null}]])('the queued fallback notice follows the immediate post (arrived: %s)',async(posted,mark)=>{
 const db=outbox(async()=>({error:null}));await settleLineSupportFallbackNotice('event-1',posted);
 expect(db.from).toHaveBeenCalledWith('operator_notices');expect(db.update).toHaveBeenCalledWith(mark);
 expect(db.eq).toHaveBeenCalledWith('key','line-support-operator:event-1');expect(db.is).toHaveBeenCalledWith('sent_at',null);expect(warn).not.toHaveBeenCalled();
});
test.each([['rejected',async()=>({error:{message:'private'}})],['interrupted',async()=>{throw new Error('private');}]])('a %s receipt leaves the notice to the scheduled retry',async(_label,result)=>{
 outbox(result);await expect(settleLineSupportFallbackNotice('event-1',true)).resolves.toBeUndefined();
 expect(warn).toHaveBeenCalledTimes(1);expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private|event-1/);
});
const stalled=(result:unknown)=>{const rpc=jest.fn(()=>({abortSignal:async()=>result}));return {rpc,db:{rpc} as unknown as SupabaseClient};};
test('stalled consultations are counted by the database at the run time',async()=>{
 const {rpc,db}=stalled({data:2,error:null});expect(await enqueueStalledLineSupportNotices(db,new Date('2026-12-24T00:07:00Z'),1000)).toBe(2);
 expect(rpc).toHaveBeenCalledWith('enqueue_stalled_line_support_notices',{p_now:'2026-12-24T00:07:00.000Z'});
});
test.each([{data:null,error:{message:'down'}},{data:null,error:null},{data:-1,error:null},{data:'2',error:null}])('an unreadable stalled count is never treated as zero: %j',async result=>{
 await expect(enqueueStalledLineSupportNotices(stalled(result).db,new Date(),1000)).rejects.toThrow();
});
