import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
