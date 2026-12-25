import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configProblems, runtimeProblems, startArgs } from './ci-vm.mjs';

const lock = JSON.parse(readFileSync(new URL('./ci-vm.lock.json', import.meta.url), 'utf8'));
const home = '/home/fixture';
const own = `${home}/.colima/${lock.profile}`;
const vm = () => ({ name: `colima-${lock.profile}`, config: {
  vmType: 'vz', cpus: lock.cpus, memory: `${lock.memoryGiB * 1024}MiB`,
  ssh: { loadDotSSHPubKeys: false, forwardAgent: false },
  additionalDisks: [{ name: `colima-${lock.profile}` }], networks: [{ lima: 'user-v2' }],
  portForwards: [{ guestSocket: '/var/run/docker.sock', hostSocket: `${own}/docker.sock` }, { proto: 'any', ignore: true }],
} });
const facts = () => ({ identity: lock.identity, agent: '', hostHomeVisible: false,
  mounts: '/dev/root / ext4 rw 0 0\nproc /proc proc rw 0 0\n',
  images: Object.fromEntries(Object.entries(lock.images).map(([tag, source]) => [tag, source.split('@')[1]])) });

test('固定した設定だけを通す', () => {
  assert.deepEqual(configProblems(vm(), lock, home), []);
  const broken = [
    c => { c.mounts = [{ location: '~', writable: true }]; },
    c => { c.ssh.forwardAgent = true; }, c => { c.ssh.loadDotSSHPubKeys = true; }, c => { delete c.ssh; },
    c => { c.cpus = 2; }, c => { c.memory = '2048MiB'; }, c => { c.vmType = 'qemu'; },
    c => { c.additionalDisks = []; }, c => { c.additionalDisks[0].name = 'colima'; },
    c => { c.networks.push({ lima: 'bridged' }); },
    c => { c.portForwards = []; }, c => { c.portForwards[1].ignore = false; },
    c => { c.portForwards[0].hostSocket = `${home}/.colima/default/docker.sock`; },
    c => { c.portForwards[0].guestSocket = '/run/other.sock'; },
  ];
  for (const change of broken) {
    const value = vm(); change(value.config);
    assert.equal(configProblems(value, lock, home).length, 1, String(change));
  }
  for (const value of [undefined, {}, { ...vm(), name: 'colima' }]) assert.equal(configProblems(value, lock, home).length, 1);
});

test('起動中の実態が固定値と違えば止める', () => {
  assert.deepEqual(runtimeProblems(facts(), lock), []);
  const broken = [
    f => { f.identity = 'colima-other 0'; }, f => { f.mounts += 'mount0 /Users/x virtiofs rw 0 0\n'; },
    f => { f.mounts += 'host /mnt fuse.sshfs rw 0 0\n'; }, f => { f.mounts = ''; },
    f => { f.hostHomeVisible = true; }, f => { f.hostHomeVisible = undefined; }, f => { f.agent = '/tmp/agent'; },
    f => { f.images[Object.keys(lock.images)[0]] = null; },
  ];
  for (const change of broken) {
    const value = facts(); change(value);
    assert.equal(runtimeProblems(value, lock).length, 1, String(change));
  }
});

test('起動引数は Mac の資源を渡さず、イメージは digest で固定する', () => {
  const args = startArgs(lock).join(' ');
  for (const value of ['--mount none', '--port-forwarder none', '--ssh-agent=false', '--ssh-config=false', '--activate=false']) assert.ok(args.includes(value));
  for (const source of Object.values(lock.images)) assert.match(source, /^[a-z.]+\/[a-z/-]+@sha256:[0-9a-f]{64}$/);
});

// 偽の colima・limactl・docker だけを置いた HOME で、起動と停止の流れを通しで確かめる（本物の VM には触れない）。
function scenario(action, { running = false, fullCheckFrom = 99, leftover = '', identity = lock.identity, change = () => {},
  exists = true, images = facts().images } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ci-vm-'));
  try {
    const bin = join(root, '.local/bin');
    mkdirSync(bin, { recursive: true });
    const value = JSON.parse(JSON.stringify(vm()).replaceAll(home, root));
    change(value.config);
    const data = { vm: value, identity, leftover, fullCheckFrom };
    writeFileSync(join(root, 'data.json'), JSON.stringify(data));
    writeFileSync(join(root, 'images.json'), JSON.stringify(images));
    if (exists) writeFileSync(join(root, 'exists'), '');
    if (running) writeFileSync(join(root, 'running'), '');
    const fake = `#!${process.execPath}
const fs = require('fs'), path = require('path');
const root = ${JSON.stringify(root)}, data = JSON.parse(fs.readFileSync(root + '/data.json', 'utf8'));
const name = path.basename(process.argv[1]), args = process.argv.slice(2), line = args.join(' ');
fs.appendFileSync(root + '/calls', name + ' ' + line + '\\n');
const on = fs.existsSync(root + '/running');
if (name === 'limactl') { if (fs.existsSync(root + '/exists')) console.log(JSON.stringify({ ...data.vm, status: on ? 'Running' : 'Stopped' })); }
else if (name === 'colima' && args[0] === 'start') { fs.writeFileSync(root + '/exists', ''); fs.writeFileSync(root + '/running', ''); }
else if (name === 'colima' && args[0] === 'stop') fs.rmSync(root + '/running');
else if (name === 'colima') console.log(line.includes('/proc/mounts') ? '/dev/root / ext4 rw 0 0' : line.includes('test -e') ? 'no' : '');
else if (line === 'context show') console.log('default');
else if (line.includes('/default/docker.sock')) {
  if (line.includes('ps -q')) {
    const file = root + '/asked', count = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) + 1 : 1;
    fs.writeFileSync(file, String(count));
    if (count >= data.fullCheckFrom) console.log('abc');
  } else console.log(String(25 * 1024 ** 3));
} else if (line.includes(' info ')) console.log(data.identity);
else if (line.includes('ps -aq')) console.log(data.leftover);
else if (line.includes('image inspect')) console.log(JSON.parse(fs.readFileSync(root + '/images.json', 'utf8'))[args.at(-1)]);
else if (args[2] === 'tag') { const images = JSON.parse(fs.readFileSync(root + '/images.json', 'utf8')); images[args[4]] = args[3].split('@')[1]; fs.writeFileSync(root + '/images.json', JSON.stringify(images)); }
`;
    for (const name of ['colima', 'limactl', 'docker']) { writeFileSync(join(bin, name), fake); chmodSync(join(bin, name), 0o755); }
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./ci-vm.mjs', import.meta.url)), action], { env: { HOME: root, PATH: '/nonexistent' }, encoding: 'utf8' });
    const calls = existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8') : '';
    return { status: result.status, text: result.stdout + result.stderr, started: calls.includes('colima start'), running: existsSync(join(root, 'running')),
      pulls: calls.split('\n').filter(line => line.includes(' pull ')).length };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('起動は、条件を満たすときだけ行い、外れたら自分の VM を止める', () => {
  const ok = scenario('start');
  assert.deepEqual([ok.status, ok.started, ok.running], [0, true, true], ok.text);
  for (const [name, options, started] of [
    ['先に全体検査が動いている', { fullCheckFrom: 1 }, false],
    ['起動中に全体検査が始まった', { fullCheckFrom: 2 }, true],
    ['共有の設定がある', { change: config => { config.mounts = [{ location: '~' }]; } }, false],
    ['識別情報が違う', { identity: 'colima-other 0' }, true],
  ]) {
    const result = scenario('start', options);
    assert.deepEqual([result.status, result.started, result.running], [75, started, false], `${name}: ${result.text}`);
  }
});

test('停止は、残りが無いときだけ行う', () => {
  const ok = scenario('stop', { running: true });
  assert.deepEqual([ok.status, ok.running], [0, false], ok.text);
  const held = scenario('stop', { running: true, leftover: 'abc' });
  assert.deepEqual([held.status, held.running], [75, true], held.text);
  assert.equal(scenario('unknown').status, 64);
});

test('新設は、途中で外れたら止めておき、もう一度で続きから進む', () => {
  const fresh = 'colima-new 1', total = Object.keys(lock.images).length;
  const partial = { ...facts().images, [Object.keys(lock.images)[0]]: null };
  for (const [name, options, expected] of [
    ['VMが無い', { exists: false, identity: fresh, images: {} }, [0, true, true, total]],
    ['作りかけの続き', { identity: fresh, images: partial }, [0, true, true, 1]],
    ['先に全体検査が動いている', { exists: false, identity: fresh, images: {}, fullCheckFrom: 1 }, [75, false, false, 0]],
    ['起動中に全体検査が始まった', { exists: false, identity: fresh, images: {}, fullCheckFrom: 2 }, [75, true, false, 0]],
    ['イメージの途中で全体検査が始まった', { exists: false, identity: fresh, images: {}, fullCheckFrom: 4 }, [75, true, false, 1]],
    ['識別情報の登録後に続きを行う', { images: partial }, [0, true, true, 1]],
    ['新設の済んだVMがある', {}, [75, true, false, 0]],
    ['動いているVMがある', { running: true, identity: fresh, images: partial }, [75, false, true, 0]],
    ['設定が違うVMがある', { identity: fresh, change: config => { config.mounts = [{ location: '~' }]; } }, [75, false, false, 0]],
  ]) {
    const result = scenario('create', options);
    assert.deepEqual([result.status, result.started, result.running, result.pulls], expected, `${name}: ${result.text}`);
  }
});
