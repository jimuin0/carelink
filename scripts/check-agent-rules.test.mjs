// node --test scripts/check-agent-rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkAgentRules } from './check-agent-rules.mjs';

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'agent-rules-'));
  writeFileSync(join(dir, 'CLAUDE.md'), 'rules');
  return dir;
}

test('リンクが正しく管理ブロックが一致すれば通す', () => {
  const dir = repo();
  symlinkSync('CLAUDE.md', join(dir, 'AGENTS.md'));
  assert.equal(checkAgentRules(dir, () => true), null);
});

test('管理ブロックが食い違えば止める', () => {
  const dir = repo();
  symlinkSync('CLAUDE.md', join(dir, 'AGENTS.md'));
  assert.match(checkAgentRules(dir, () => false), /一致しません/);
});

test('AGENTS.md が無い・通常ファイル・別の先へのリンクなら止める', () => {
  const missing = repo();
  assert.match(checkAgentRules(missing, () => true), /ありません/);
  const regular = repo();
  writeFileSync(join(regular, 'AGENTS.md'), 'copy');
  assert.match(checkAgentRules(regular, () => true), /相対リンクではありません/);
  const other = repo();
  symlinkSync('/etc/hosts', join(other, 'AGENTS.md'));
  assert.match(checkAgentRules(other, () => true), /相対リンクではありません/);
});
