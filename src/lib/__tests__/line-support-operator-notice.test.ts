/** @jest-environment @stryker-mutator/jest-runner/jest-env/node */
jest.mock('../supabase-server',()=>({createServiceRoleClient:jest.fn(()=>({synthetic:true}))}));
jest.mock('../operator-notice-outbox',()=>({deliverOperatorNotices:jest.fn()}));
import { createServiceRoleClient } from '../supabase-server';
import { deliverOperatorNotices } from '../operator-notice-outbox';
import { deliverLineSupportOperatorNotice } from '../line-support-operator-notice';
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
