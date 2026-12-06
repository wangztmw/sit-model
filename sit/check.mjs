// sit/check.mjs — 把不变量变成可执行断言并运行。
// 核心主张：不可执行的不变量等于注释；不可运行的模型等于文档。

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

let importSeq = 0;

/** 加载被建模模块（带 cache-bust，保证每次读到磁盘现状）。 */
async function importFresh(absPath) {
  const href = pathToFileURL(absPath).href + `?sit=${Date.now()}_${importSeq++}`;
  return import(href);
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * fn 检查：把 `given` 语句块 + `expect` 表达式编译成函数，
 * 模块导出作为形参注入，因此模型可以写成纯声明式 YAML。
 */
async function runFnOp(entity, op, root) {
  if (!entity.files?.length) throw new Error(`实体 ${entity.id} 没有绑定文件`);
  const target = resolve(root, entity.files[0]);
  const mod = await importFresh(target);

  const names = Object.keys(mod).filter((n) => IDENT.test(n) && n !== 'default');
  const body = `"use strict";\nreturn (async () => {\n${op.given}\nreturn (${op.expect});\n})();`;
  // eslint-disable-next-line no-new-func
  const fn = new Function(...names, body);
  const value = await fn(...names.map((n) => mod[n]));
  return { ok: value === true, value, target };
}

/** static 检查：对代码文本施加结构约束（禁止项 / 必须项）。 */
function runStaticOp(op, root) {
  const abs = resolve(root, op.file);
  const text = readFileSync(abs, 'utf8');
  const problems = [];
  if (op.mustMatch && !new RegExp(op.mustMatch).test(text)) {
    problems.push(`缺少必须出现的内容 /${op.mustMatch}/`);
  }
  if (op.mustNotMatch && new RegExp(op.mustNotMatch).test(text)) {
    problems.push(`出现被禁止的内容 /${op.mustNotMatch}/`);
  }
  return { ok: problems.length === 0, problems, target: abs };
}

/**
 * 运行模型中的不变量。
 * @returns {Promise<Array>} 每个不变量的结果
 */
export async function runChecks(models, { root = process.cwd() } = {}) {
  const results = [];

  for (const model of models) {
    const modelName = model.meta?.name ?? '(unnamed)';
    for (const entity of model.entities) {
      for (const inv of entity.invariants || []) {
        const record = {
          model: modelName,
          entity: entity.id,
          layer: entity.layer,
          invariant: inv.id,
          statement: inv.statement,
          kind: inv.kind,
          ops: [],
        };

        for (const op of inv.ops || []) {
          const started = Date.now();
          try {
            const r =
              inv.kind === 'static' ? runStaticOp(op, root) : await runFnOp(entity, op, root);
            record.ops.push({
              ok: r.ok,
              ms: Date.now() - started,
              given: op.given,
              expect: op.expect,
              file: op.file,
              mustMatch: op.mustMatch,
              mustNotMatch: op.mustNotMatch,
              problems: r.problems,
              value: r.ok ? undefined : r.value,
            });
          } catch (err) {
            record.ops.push({
              ok: false,
              ms: Date.now() - started,
              given: op.given,
              expect: op.expect,
              error: err.message,
            });
          }
        }

        record.pass = record.ops.length > 0 && record.ops.every((o) => o.ok);
        record.skipped = record.ops.length === 0;
        results.push(record);
      }
    }
  }

  return results;
}

export function summarize(results) {
  const total = results.length;
  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass && !r.skipped);
  const skipped = results.filter((r) => r.skipped);
  return { total, passed, failed: failed.length, skipped: skipped.length, failures: failed, skippedList: skipped };
}
