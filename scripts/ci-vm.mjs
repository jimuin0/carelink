// CareLink 専用の試験VM（Colima）を、同じ隔離条件で起動・確認・停止する入口。
//   node scripts/ci-vm.mjs check   設定と、起動中なら実際の隔離状態を照合する（変更しない）
//   node scripts/ci-vm.mjs start   Mac のフォルダ・SSH エージェント・ポートを渡さずに起動して照合する
//   node scripts/ci-vm.mjs stop    試験が残っていないときだけ停止する
//   node scripts/ci-vm.mjs create  VM が無いときだけ新設し、固定した digest のイメージを入れる（途中で止まったときは続きから）
// 条件を確かめられないときは終了コード 75（保留）。VM・台帳・他の VM は削除しない。
// 試験そのものは共通の `~/.agents/bin/db-test --carelink-vm` だけが起動する。手順は docs/ci-vm.md。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const HELD = 75;
const FULL_CHECK_BYTES = 25 * 1024 ** 3;
const lock = JSON.parse(readFileSync(new URL('./ci-vm.lock.json', import.meta.url), 'utf8'));
const instance = `colima-${lock.profile}`;

export const startArgs = spec => ['start', '--profile', spec.profile, '--runtime', 'docker', '--vm-type', 'vz',
  '--cpus', String(spec.cpus), '--memory', String(spec.memoryGiB), '--disk', String(spec.dataDiskGiB),
  '--root-disk', String(spec.rootDiskGiB), '--mount', 'none', '--port-forwarder', 'none',
  '--ssh-agent=false', '--ssh-config=false', '--network-address=false', '--activate=false'];

// limactl が解釈した設定（list --json の1件）を見る。分からない形は問題として返す。
export function configProblems(vm, spec, home) {
  const problems = [];
  const config = vm?.config;
  if (!config || vm.name !== `colima-${spec.profile}`) return ['専用VMの設定を読めません'];
  if ((config.mounts ?? []).length) problems.push('Mac のフォルダが共有されています');
  if (!config.ssh || config.ssh.forwardAgent !== false || config.ssh.loadDotSSHPubKeys !== false) problems.push('SSH エージェント又は鍵が渡されます');
  if (config.vmType !== 'vz' || config.cpus !== spec.cpus || config.memory !== `${spec.memoryGiB * 1024}MiB`) problems.push('VM の種類・CPU・メモリが固定値と違います');
  const disks = config.additionalDisks ?? [];
  if (disks.length !== 1 || disks[0].name !== `colima-${spec.profile}`) problems.push('専用ディスクが一致しません');
  if ((config.networks ?? []).some(network => network.lima !== 'user-v2')) problems.push('VM が別のネットワークにつながっています');
  const own = `${home}/.colima/${spec.profile}/`;
  const forwards = config.portForwards ?? [];
  const safe = forwards.every(rule => (rule.hostSocket
    ? rule.hostSocket.startsWith(own) && ['/var/run/docker.sock', '/var/run/containerd/containerd.sock'].includes(rule.guestSocket)
    : rule.ignore === true));
  if (!forwards.length || !safe) problems.push('ポート又はソケットの転送が想定と違います');
  return problems;
}

// 起動中の VM から集めた事実を見る。
export function runtimeProblems(facts, spec) {
  const problems = [];
  if (facts.identity !== spec.identity) problems.push('VM の識別情報が固定値と違います');
  const types = facts.mounts.split('\n').filter(Boolean).map(line => line.split(' ')[2]);
  if (!types.length || types.some(type => !type || /^(virtiofs|9p|nfs4?|cifs|fuse\.sshfs)$/.test(type))) problems.push('VM 内にホスト共有のマウントがあります');
  if (facts.hostHomeVisible !== false) problems.push('VM から Mac のホームが見えます');
  if (facts.agent !== '') problems.push('VM に SSH エージェントが渡されています');
  for (const [tag, source] of Object.entries(spec.images)) {
    if (facts.images[tag] !== source.split('@')[1]) problems.push(`イメージが固定値と違います: ${tag}`);
  }
  return problems;
}

const env = { PATH: `${homedir()}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`, HOME: homedir() };
const run = (command, args, extra = {}) => execFileSync(command, args, {
  env: { ...env, ...extra }, encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const socket = join(homedir(), '.colima', lock.profile, 'docker.sock');
const docker = (...args) => run('docker', ['--host', `unix://${socket}`, ...args]);
const listed = () => run('limactl', ['list', '--json'], { LIMA_HOME: join(homedir(), '.colima/_lima') })
  .split('\n').filter(Boolean).map(line => JSON.parse(line)).find(vm => vm.name === instance);
const context = () => run('docker', ['context', 'show']);

class Held extends Error {}
const hold = problems => { if (problems.length) throw new Held(problems.join('、')); };

function facts() {
  const images = {};
  for (const tag of Object.keys(lock.images)) {
    try { images[tag] = docker('image', 'inspect', '--format', '{{.Id}}', tag); } catch { images[tag] = null; }
  }
  const inside = script => run('colima', ['ssh', '--profile', lock.profile, '--', 'sh', '-c', script]);
  return {
    identity: docker('info', '--format', '{{.Name}} {{.ID}}'), images,
    mounts: inside('cat /proc/mounts'),
    hostHomeVisible: inside(`test -e '${homedir()}' && echo yes || echo no`) !== 'no',
    agent: inside('printf %s "$SSH_AUTH_SOCK"'),
  };
}

function check() {
  const vm = listed();
  hold(configProblems(vm, lock, homedir()));
  if (vm.status !== 'Running') return 'stopped';
  hold(runtimeProblems(facts(), lock));
  return 'running';
}

function otherFullCheckRunning() {
  // 25GiB を使う全体検査とは同時に動かさない。共有 Docker は読むだけ。確かめられなければ保留。
  const shared = (...args) => run('docker', ['--host', `unix://${join(homedir(), '.colima/default/docker.sock')}`, ...args]);
  const ids = shared('ps', '-q').split('\n').filter(Boolean);
  return ids.length > 0 && shared('inspect', '--format', '{{.HostConfig.Memory}}', ...ids).split('\n').some(bytes => Number(bytes) >= FULL_CHECK_BYTES);
}

function boot() {
  const before = context();
  execFileSync('colima', startArgs(lock), { env, stdio: 'inherit', timeout: 900000 });
  if (context() !== before) throw new Held('Mac の Docker の選択が変わりました');
  // 起動には十数秒かかる。その間に始まった全体検査があれば、こちらが譲る。
  if (otherFullCheckRunning()) throw new Held('起動中に他案件の全体検査が始まりました。終わってから始めてください');
}

// 起動した直後の取り消し。試験はまだ始まっておらず、前回の残りと台帳は停止しても次回の回収まで保たれる。
const halt = () => execFileSync('colima', ['stop', '--profile', lock.profile], { env, stdio: 'inherit', timeout: 180000 });

function shutdown() {
  if (listed()?.status !== 'Running') return;
  if (docker('ps', '-aq')) throw new Held('VM に試験用コンテナが残っています。db-test --carelink-vm recover で照合してください');
  const ledger = join(homedir(), 'Projects/carelink/work/db-test-v1');
  if (existsSync(ledger) && readdirSync(ledger).some(name => /\.(stack|lease|pending)$/.test(name))) throw new Held('回収を確認できていない記録があります');
  halt();
}

function start() {
  const vm = listed();
  if (!vm) throw new Held('専用VMがありません。create で新設してください');
  hold(configProblems(vm, lock, homedir()));
  if (vm.status === 'Running') { check(); return; }
  if (otherFullCheckRunning()) throw new Held('他案件の全体検査が動いています。終わってから始めてください');
  try { boot(); check(); } catch (error) { if (listed()?.status === 'Running') halt(); throw error; }
}

function create() {
  const vm = listed();
  if (!vm && existsSync(join(homedir(), '.colima', lock.profile))) throw new Held('設定を読めないVMの置き場が残っています。確認してから作ってください');
  if (vm) {
    // 前回の新設が途中で止まったときだけ続きを行う。動いているVMには触らない。
    if (vm.status !== 'Stopped') throw new Held('同じ名前のVMが動いています。重複して作りません');
    hold(configProblems(vm, lock, homedir()));
  }
  if (otherFullCheckRunning()) throw new Held('他案件の全体検査が動いています。終わってから始めてください');
  // 途中で外れたら、作りかけのVMを動かしたままにしない。止めておけば、もう一度 create で続きから進む。
  try {
    boot();
    hold(configProblems(listed(), lock, homedir()));
    const present = facts().images;
    const missing = Object.entries(lock.images).filter(([tag, source]) => present[tag] !== source.split('@')[1]);
    if (vm && !missing.length && docker('info', '--format', '{{.Name}} {{.ID}}') === lock.identity) throw new Held('新設の済んだVMが既にあります。start を使ってください');
    for (const [tag, source] of missing) {
      if (otherFullCheckRunning()) throw new Held('他案件の全体検査が始まりました。終わってから create で続きを行ってください');
      execFileSync('docker', ['--host', `unix://${socket}`, 'pull', '--platform', 'linux/arm64', source], { env, stdio: 'inherit', timeout: 1800000 });
      docker('tag', source, tag);
    }
    // 新しいVMの識別情報は必ず変わる。共通 db-test と lock の固定値を更新するまで試験は始まらない。
    console.log(`新しい識別情報: ${docker('info', '--format', '{{.Name}} {{.ID}}')}`);
    hold(runtimeProblems({ ...facts(), identity: lock.identity }, lock));
  } catch (error) { if (listed()?.status === 'Running') halt(); throw error; }
}

function main() {
  const actions = { check: () => console.log(`専用VMの照合: 一致（${check()}）`), start, stop: shutdown, create };
  const action = actions[process.argv[2]];
  if (process.argv.length !== 3 || !action) {
    console.error('usage: node scripts/ci-vm.mjs check|start|stop|create（Mac のみ）');
    process.exit(64);
  }
  try { action(); } catch (error) {
    console.error(`専用VMを保留します: ${error instanceof Held ? error.message : '状態を確認できません'}`);
    process.exit(HELD);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
