#!/usr/bin/env node
// sit/cli.mjs — 控制器入口。三个传感器: check / diff / status。

import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { discoverModels, loadModel } from './model.mjs';
import { runChecks, summarize } from './check.mjs';
import { analyzeDiff, formatDiff } from './diff.mjs';
import { computeStatus, formatStatus } from './status.mjs';

const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m',
  red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m', gray: '\x1b[90m',
};

function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') args.flags.json = true;
    else if (a === '--strict') args.flags.strict = true;
    else if (a === '--git') args.flags.git = true;
    else if (a === '--staged') args.flags.staged = true;
    else if (a === '--model') args.flags.model = argv[++i];
    else if (a === '--dir') args.flags.dir = argv[++i];
    else if (a.startsWith('--model=')) args.flags.model = a.slice(8);
    else args._.push(a);
  }
  return args;
}

function loadAll(flags, root) {
  if (flags.model) return [loadModel(resolve(root, flags.model))];
  const files = discoverModels(resolve(root, flags.dir || 'model'));
  if (!files.length) {
    console.error(`${C.red}没有找到任何模型文件${C.reset} (${resolve(root, flags.dir || 'model')}/*.yaml)`);
    process.exit(2);
  }
  return files.map((f) => loadModel(f));
}

function changedFromGit(root, staged) {
  try {
    const cmd = staged
      ? 'git diff --name-only --cached'
      : 'git diff --name-only HEAD 2>/dev/null || git diff --name-only';
    const out = execSync(cmd, { cwd: root, encoding: 'utf8' });
    return out.split('\n').map((s) => s.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

// ── check ────────────────────────────────────────────────────────────────
async function cmdCheck(args, root) {
  const models = loadAll(args.flags, root);
  const results = await runChecks(models, { root });
  const sum = summarize(results);

  if (args.flags.json) {
    console.log(JSON.stringify({ summary: sum, results }, null, 2));
    return sum.failed === 0 ? 0 : 1;
  }

  for (const r of results) {
    const ok = r.pass;
    const head = ok
      ? `${C.green}✓${C.reset} ${C.bold}${r.invariant}${C.reset} ${C.gray}[${r.kind}]${C.reset}`
      : `${C.red}✗${C.reset} ${C.bold}${r.invariant}${C.reset} ${C.gray}[${r.kind}]${C.reset}`;
    console.log(head);
    console.log(`  ${C.gray}${r.entity} · ${r.statement}${C.reset}`);
    if (!ok) {
      for (const op of r.ops) {
        if (op.ok) continue;
        if (op.given) console.log(`  ${C.dim}given:${C.reset}  ${op.given.replace(/\n/g, '\n          ')}`);
        if (op.expect) console.log(`  ${C.dim}expect:${C.reset} ${op.expect}`);
        if (op.mustMatch) console.log(`  ${C.dim}mustMatch:${C.reset} /${op.mustMatch}/`);
        if (op.mustNotMatch) console.log(`  ${C.dim}mustNotMatch:${C.reset} /${op.mustNotMatch}/`);
        if (op.problems) for (const p of op.problems) console.log(`  ${C.red}→ ${p}${C.reset}`);
        if (op.error) console.log(`  ${C.red}→ ${op.error}${C.reset}`);
        if (op.value !== undefined) console.log(`  ${C.red}→ 实际得到: ${JSON.stringify(op.value)}${C.reset}`);
      }
    }
    console.log('');
  }

  const parts = [
    `${sum.total} 条不变量`,
    sum.passed ? `${C.green}${sum.passed} 通过${C.reset}` : null,
    sum.failed ? `${C.red}${sum.failed} 失败${C.reset}` : null,
    sum.skipped ? `${C.yellow}${sum.skipped} 未执行${C.reset}` : null,
  ].filter(Boolean);
  console.log(`— ${parts.join(' · ')}`);
  return sum.failed === 0 ? 0 : 1;
}

// ── diff ─────────────────────────────────────────────────────────────────
function cmdDiff(args, root) {
  const models = loadAll(args.flags, root);
  let files = args._;
  if (args.flags.git || args.flags.staged) files = changedFromGit(root, args.flags.staged);
  if (!files.length) {
    console.error(`${C.yellow}没有变更文件${C.reset}：传入路径，或用 --git / --staged`);
    return 2;
  }
  const report = analyzeDiff(models, files, { root });
  if (args.flags.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatDiff(report));
  }
  if (args.flags.strict && (report.blind || report.contractGaps.length)) return 1;
  return 0;
}

// ── status ───────────────────────────────────────────────────────────────
function cmdStatus(args, root) {
  const models = loadAll(args.flags, root);
  const status = computeStatus(models, { root });
  if (args.flags.json) {
    console.log(JSON.stringify(status, null, 2));
    return 0;
  }
  console.log(formatStatus(status));
  if (args.flags.strict) {
    const t = status.totals;
    if (t.obsGapFields || t.ctrlGapFields || t.contractGaps || t.blindFiles) return 1;
  }
  return 0;
}

// ── model ────────────────────────────────────────────────────────────────
function cmdModel(args, root) {
  const models = loadAll(args.flags, root);
  if (args.flags.json) {
    console.log(JSON.stringify(models, null, 2));
    return 0;
  }
  for (const m of models) {
    console.log(`${C.bold}${C.cyan}${m.meta.name}${C.reset}  ${C.gray}v${m.meta.version ?? '0'}${C.reset}`);
    console.log(`  ${C.gray}目的:${C.reset} ${m.meta.purpose}`);
    console.log(`  ${C.gray}观察者:${C.reset} ${m.meta.observer}`);
    console.log('');
    for (const e of m.entities) {
      console.log(`  ${C.bold}${e.id}${C.reset} ${C.gray}[${e.layer}]${C.reset}  ${C.dim}${(e.files || []).join(', ')}${C.reset}`);
      for (const s of e.state || []) console.log(`    ${C.gray}状态${C.reset}  ${s.name}: ${s.type}${s.note ? C.gray + '  — ' + s.note + C.reset : ''}`);
      for (const i of e.invariants || []) {
        console.log(`    ${C.green}不变${C.reset}  ${i.id} ${C.dim}(${(i.ops || []).length} 断言)${C.reset} ${i.statement}`);
      }
      for (const t of e.transitions || []) {
        const pre = (t.pre || []).length ? t.pre.join('; ') : C.red + '无前置条件' + C.reset;
        console.log(`    ${C.yellow}转移${C.reset}  ${t.id} ${C.dim}pre:${C.reset} ${pre}`);
      }
      console.log('');
    }
  }
  return 0;
}

// ── 自举检查：模型本身是否可被 model.mjs 的元不变量接受 ──────────────────
function cmdAudit(args, root) {
  const models = loadAll(args.flags, root);
  let bad = 0;
  for (const m of models) {
    const missing = [];
    for (const e of m.entities) {
      if (!(e.invariants || []).length) missing.push(`${e.id}: 无不变量`);
      for (const t of e.transitions || []) {
        if (!(t.pre || []).length) missing.push(`${t.id}: 无 pre`);
      }
    }
    if (missing.length) {
      bad++;
      console.log(`${C.yellow}⚠${C.reset} ${m.meta.name}`);
      for (const s of missing) console.log(`    ${s}`);
    } else {
      console.log(`${C.green}✓${C.reset} ${m.meta.name}: 模型结构自洽`);
    }
  }
  return bad ? 1 : 0;
}

// ── main ─────────────────────────────────────────────────────────────────
const USAGE = `sit — State · Invariants · Transitions

用法:
  sit check           校验所有可执行不变量（CI 用，失败退出码 1）
  sit diff <file...>  变更影响分析：这次改动威胁了哪些不变量
  sit diff --git      从 git 取变更文件
  sit status          度量三个赤字：观测 / 控制 / 契约
  sit model           打印模型大纲
  sit audit           检查模型自身是否有空白（元不变量）

选项:
  --json              机器可读输出（给 Agent 用）
  --strict            存在赤字/暗区时退出码为 1
  --model <file>      只加载指定模型
  --dir <dir>         模型目录（默认 model/）
`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = process.cwd();
  const cmd = args._.shift() || 'help';
  switch (cmd) {
    case 'check': return cmdCheck(args, root);
    case 'diff': return cmdDiff(args, root);
    case 'status': return cmdStatus(args, root);
    case 'model': return cmdModel(args, root);
    case 'audit': return cmdAudit(args, root);
    case 'help': case '--help': case '-h': console.log(USAGE); return 0;
    default:
      console.error(`未知命令: ${cmd}\n`);
      console.log(USAGE);
      return 2;
  }
}

main().then((code) => process.exit(code ?? 0)).catch((err) => {
  console.error(`${C.red}${err.message}${C.reset}`);
  if (process.env.SIT_DEBUG) console.error(err.stack);
  process.exit(2);
});
