import { managedVM } from './managed-vm.cjs';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
const req = request({socketPath:managedVM()?'/run/carelink/fixture/sql':'/run/carelink/sql', path:'/fixture', method:'POST'}, res => {
  if (res.statusCode !== 200) { process.exitCode=1; res.resume(); return; }
  res.on('error',()=>{process.exitCode=1;});
  res.pipe(process.stdout);
});
req.on('error',()=>{process.exitCode=1;});
req.setTimeout(30000,()=>req.destroy(new Error('Fixture timeout')));
req.end(readFileSync(0));
