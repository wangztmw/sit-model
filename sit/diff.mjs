// sit/diff.mjs — 变更影响分析：给一次改动算"它威胁了哪些不变量"。
// 这是 SIT 里"传感器 → 控制器"的反馈通道。

import { normalizePath } from './model.mjs';

/**
 * @param {Array} models 已加载的模型
 * @param {string[]} changedFiles 相对仓库根的路径
 */
export function analyzeDiff(models, changedFiles, { root = process.cwd() } = {}) {
  const changed = [...new Set(changedFiles.map(normalizePath))].filter(Boolean);

  // file -> [{model, entity}]
  const fileIndex = new Map();
  for (const model of models) {
    for (const e of model.entities) {
      for (const f of e.files || []) {
        const key = normalizePath(f);
        if (!fileIndex.has(key)) fileIndex.set(key, []);
        fileIndex.get(key).push({ model: model.meta?.name, entity: e });
      }
    }
  }

  const orphanFiles = [];
  const affected = new Map(); // entityId -> record
  const sharedFiles = [];

  for (const file of changed) {
    const owners = fileIndex.get(file) || [];
    if (owners.length === 0) {
      orphanFiles.push(file);
      continue;
    }
    if (owners.length > 1) {
      sharedFiles.push({ file, entities: owners.map((o) => o.entity.id) });
    }
    for (const { model, entity } of owners) {
      const key = entity.id;
      if (!affected.has(key)) {
        affected.set(key, {
          entity: entity.id,
          layer: entity.layer,
          model,
          files: [],
          invariants: (entity.invariants || []).map((i) => ({
            id: i.id,
            statement: i.statement,
            kind: i.kind,
            ops: (i.ops || []).length,
          })),
          transitions: (entity.transitions || []).map((t) => ({
            id: t.id,
            fn: t.fn,
            pre: t.pre || [],
            effects: t.effects || [],
            guards: t.guards || [],
          })),
        });
      }
      const rec = affected.get(key);
      if (!rec.files.includes(file)) rec.files.push(file);
    }
  }

  const affectedList = [...affected.values()];
  const mustRunInvariants = affectedList.flatMap((a) => a.invariants.map((i) => i.id));
  const unguarded = [];
  for (const a of affectedList) {
    for (const t of a.transitions) {
      if (!t.pre.length) unguarded.push({ entity: a.entity, transition: t.id, reason: '无前置条件' });
      if (!t.effects.length) unguarded.push({ entity: a.entity, transition: t.id, reason: '未声明状态影响' });
    }
  }

  return {
    root,
    changed,
    affected: affectedList,
    orphanFiles,
    sharedFiles,
    mustRunInvariants,
    checkCount: affectedList.reduce((s, a) => s + a.invariants.reduce((x, i) => x + i.ops, 0), 0),
    contractGaps: unguarded,
    // 判定：改动是否落在模型视野之外
    blind: orphanFiles.length > 0,
    touchesModel: affectedList.length > 0,
  };
}

export function formatDiff(report) {
  const L = [];
  L.push(`变更文件 (${report.changed.length}) → 受影响实体 (${report.affected.length})`);
  L.push('');

  if (report.affected.length) {
    for (const a of report.affected) {
      L.push(`■ ${a.entity}  [${a.layer}]  (model: ${a.model})`);
      L.push(`  触及文件: ${a.files.join(', ')}`);
      if (a.invariants.length) {
        L.push(`  必须重验的不变量 (${a.invariants.length} 个 / ${a.invariants.reduce((s, i) => s + i.ops, 0)} 条断言):`);
        for (const i of a.invariants) L.push(`    ◦ ${i.id} — ${i.statement}`);
      } else {
        L.push('  ⚠ 该实体没有任何不变量 → 改动无法被验证（不变量赤字）');
      }
      if (a.transitions.length) {
        L.push(`  涉及转移: ${a.transitions.map((t) => t.id).join(', ')}`);
      }
      L.push('');
    }
  }

  if (report.contractGaps.length) {
    L.push('⚠ 契约缺口:');
    for (const g of report.contractGaps) L.push(`    ${g.transition}: ${g.reason}`);
    L.push('');
  }

  if (report.sharedFiles.length) {
    L.push('⚡ 耦合点（同一文件被多个实体共有，改动会同时冲击它们）:');
    for (const s of report.sharedFiles) L.push(`    ${s.file} → ${s.entities.join(' + ')}`);
    L.push('');
  }

  if (report.orphanFiles.length) {
    L.push('☠ 暗区（改动不在模型视野内，任何不变量都保护不到它）:');
    for (const f of report.orphanFiles) L.push(`    ${f}`);
    L.push('');
  }

  L.push(`→ 建议执行: sit check  （将覆盖 ${report.checkCount} 条断言）`);
  return L.join('\n');
}
