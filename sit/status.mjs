// sit/status.mjs — 度量"模型的控制能力"，而不是"代码有多少行"。
// 三个赤字是可计算的，这是这套框架相对架构文档的唯一硬优势。

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { normalizePath } from './model.mjs';

const SOURCE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.go', '.rs', '.java']);

function walkSources(dir, root, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name.startsWith('.')) continue;
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) walkSources(abs, root, out);
    else if (SOURCE_EXT.has(name.slice(name.lastIndexOf('.')))) {
      out.push(normalizePath(relative(root, abs)));
    }
  }
  return out;
}

/**
 * 对每个实体算：
 *  观测赤字 = 状态字段中没有被任何不变量约束的部分（不可验证 → 不可知）
 *  控制赤字 = 状态字段中没有被任何转移覆盖的部分（不可改变 → 不可控）
 *  契约赤字 = 转移缺少 pre / effects
 */
export function computeStatus(models, { root = process.cwd(), scanDirs = ['fixtures', 'sit'] } = {}) {
  const rows = [];
  const coveredFiles = new Set();

  for (const model of models) {
    for (const e of model.entities) {
      const fields = (e.state || []).map((s) => s.name);
      const constrained = new Set();
      const covered = new Set();

      for (const inv of e.invariants || []) for (const f of inv.constrains || []) constrained.add(f);
      for (const t of e.transitions || []) for (const f of t.covers || []) covered.add(f);
      for (const f of e.files || []) coveredFiles.add(normalizePath(f));

      const obsGap = fields.filter((f) => !constrained.has(f));
      const ctrlGap = fields.filter((f) => !covered.has(f));
      const transitions = e.transitions || [];
      const contractGaps = transitions.filter((t) => !(t.pre || []).length || !(t.effects || []).length);
      const assertions = (e.invariants || []).reduce((s, i) => s + (i.ops || []).length, 0);

      rows.push({
        model: model.meta?.name,
        entity: e.id,
        layer: e.layer,
        files: e.files || [],
        fields: fields.length,
        invariants: (e.invariants || []).length,
        assertions,
        transitions: transitions.length,
        obsGap,
        ctrlGap,
        contractGaps: contractGaps.map((t) => t.id),
        healthy: obsGap.length === 0 && ctrlGap.length === 0 && contractGaps.length === 0 && assertions > 0,
      });
    }
  }

  const sources = [...new Set(scanDirs.flatMap((d) => walkSources(resolve(root, d), root)))];
  const modeled = sources.filter((s) => coveredFiles.has(s));
  const blind = sources.filter((s) => !coveredFiles.has(s));

  const totals = {
    entities: rows.length,
    fields: rows.reduce((s, r) => s + r.fields, 0),
    invariants: rows.reduce((s, r) => s + r.invariants, 0),
    assertions: rows.reduce((s, r) => s + r.assertions, 0),
    transitions: rows.reduce((s, r) => s + r.transitions, 0),
    obsGapFields: rows.reduce((s, r) => s + r.obsGap.length, 0),
    ctrlGapFields: rows.reduce((s, r) => s + r.ctrlGap.length, 0),
    contractGaps: rows.reduce((s, r) => s + r.contractGaps.length, 0),
    sourceFiles: sources.length,
    modeledFiles: modeled.length,
    blindFiles: blind.length,
    coverage: sources.length ? modeled.length / sources.length : 0,
  };

  return { rows, totals, modeled, blind };
}

const pct = (n, d) => (d === 0 ? '—' : `${Math.round((n / d) * 100)}%`);

export function formatStatus(status) {
  const L = [];
  const t = status.totals;
  L.push('实体              层      字段  不变量/断言  转移   观测赤字  控制赤字  契约缺口');
  L.push('─'.repeat(84));
  for (const r of status.rows) {
    const pad = (s, n) => String(s).padEnd(n);
    L.push(
      [
        pad(r.entity, 17),
        pad(r.layer, 7),
        pad(r.fields, 5),
        pad(`${r.invariants}/${r.assertions}`, 12),
        pad(r.transitions, 5),
        pad(r.obsGap.length ? `${r.obsGap.length} ${JSON.stringify(r.obsGap)}` : '0', 10),
        pad(r.ctrlGap.length ? `${r.ctrlGap.length} ${JSON.stringify(r.ctrlGap)}` : '0', 10),
        pad(r.contractGaps.length ? r.contractGaps.join(',') : '0', 10),
      ].join(' ')
    );
  }
  L.push('─'.repeat(84));
  L.push('');
  L.push(`合计: ${t.entities} 个实体 · ${t.fields} 个状态字段 · ${t.invariants} 条不变量 / ${t.assertions} 条断言 · ${t.transitions} 个转移`);
  L.push('');
  L.push(`观测赤字: ${t.obsGapFields}/${t.fields} 个字段无任何不变量约束`);
  L.push(`控制赤字: ${t.ctrlGapFields}/${t.fields} 个字段无任何转移覆盖`);
  L.push(`契约缺口: ${t.contractGaps} 个转移缺 pre 或 effects`);
  L.push('');
  L.push(`文件覆盖率: ${t.modeledFiles}/${t.sourceFiles} (${pct(t.modeledFiles, t.sourceFiles)})`);
  if (status.blind.length) {
    L.push(`☠ 暗区文件: ${status.blind.join(', ')}`);
  }
  L.push('');
  const unhealthy = status.rows.filter((r) => !r.healthy);
  if (unhealthy.length) {
    L.push(`⚠ ${unhealthy.length} 个实体未达到"可控制"标准（观测/控制/契约赤字非零）`);
  } else {
    L.push('✓ 所有实体均无赤字');
  }
  return L.join('\n');
}
