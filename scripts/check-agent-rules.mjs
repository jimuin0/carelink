#!/usr/bin/env node
// `npm run dev` の前（predev）に実行する、読み取りだけの確認（2026年12月3日）。
//
// AGENTS.md は CLAUDE.md へのシンボリックリンク（Codex と Claude Code が同じ指示書を読む）。
// `next dev` は AI エージェントを検出すると AGENTS.md の管理ブロック（nextjs-agent-rules）を
// Next.js の版の文面に合わせて書き換える。書き込みはリンクをたどるため、文面が食い違うと
// 正本の CLAUDE.md が rules.py draft/apply を通らずに変わってしまう。
// そこで起動前に、リンクの形と管理ブロックの一致を確かめ、食い違えば起動を止める。
// ファイルへは一切書き込まない。
import { lstatSync, readlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** 問題があれば理由の文字列を、無ければ null を返す。 */
export function checkAgentRules(dir, hasCurrentAgentRules) {
  const agents = join(dir, 'AGENTS.md');
  let stat;
  try {
    stat = lstatSync(agents);
  } catch {
    return 'AGENTS.md がありません（CLAUDE.md へのリンクのはず）。next dev が新しい AGENTS.md を作ってしまいます。';
  }
  if (!stat.isSymbolicLink() || readlinkSync(agents) !== 'CLAUDE.md') {
    return 'AGENTS.md が CLAUDE.md への相対リンクではありません。';
  }
  if (!hasCurrentAgentRules(dir)) {
    return 'CLAUDE.md の管理ブロック（nextjs-agent-rules）が、導入済みの Next.js の文面と一致しません。'
      + 'このまま next dev を起動すると、リンク経由で CLAUDE.md が書き換わります。'
      + 'node_modules/next/dist/server/lib/generate-agent-files.js の buildAgentRulesBlock() の文面に、'
      + '~/Projects/agent-md-check/rules.py draft / apply で合わせてから起動してください。';
  }
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const dir = process.cwd();
  const require = createRequire(join(dir, 'package.json'));
  const { hasCurrentAgentRules } = require('next/dist/server/lib/generate-agent-files.js');
  const problem = checkAgentRules(dir, hasCurrentAgentRules);
  if (problem) {
    console.error(`[check-agent-rules] ${problem}`);
    process.exit(1);
  }
}
