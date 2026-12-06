// sit/model.mjs — 模型层：加载 + 元不变量（模型自身必须成立的约束）
// 这里是"规则控制规则"的地方：validateModel 就是 SIT 对自己的应用。

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

/** 模型必须声明"为谁、为什么"——Naur: 没有目的的理论会退化为百科式罗列。 */
export const REQUIRED_META = ['name', 'purpose', 'observer'];

/** 分解位置。加新层必须先想清楚它与相邻层的耦合方向。 */
export const LAYERS = ['domain', 'app', 'infra', 'tool'];

export const CHECK_KINDS = ['fn', 'static'];

/**
 * 元不变量：一个模型要成为"可用的控制模型"，必须满足这些。
 * 返回错误字符串数组（空数组 = 合法）。纯函数，便于自举测试。
 */
export function validateModel(model) {
  const errors = [];
  if (!model || typeof model !== 'object' || Array.isArray(model)) {
    return ['model 必须是对象'];
  }

  const meta = model.meta;
  if (!meta || typeof meta !== 'object') {
    errors.push('缺少 meta（模型必须声明 name / purpose / observer）');
  } else {
    for (const k of REQUIRED_META) {
      if (!meta[k] || typeof meta[k] !== 'string' || !meta[k].trim()) {
        errors.push(`meta.${k} 缺失或为空`);
      }
    }
  }

  if (!Array.isArray(model.entities) || model.entities.length === 0) {
    errors.push('entities 为空：没有任何状态对象，模型无意义');
    return errors;
  }

  const entityIds = new Set();
  const invariantOwner = new Map();

  model.entities.forEach((e, i) => {
    const at = `entities[${i}]`;
    if (!e || typeof e !== 'object') {
      errors.push(`${at} 不是对象`);
      return;
    }
    if (!e.id) {
      errors.push(`${at} 缺 id`);
      return;
    }
    if (entityIds.has(e.id)) errors.push(`实体 id 重复: ${e.id}`);
    entityIds.add(e.id);

    if (!e.layer) {
      errors.push(`${e.id}: 缺 layer（不定位分解位置，就无法判断耦合方向）`);
    } else if (!LAYERS.includes(e.layer)) {
      errors.push(`${e.id}: 未知 layer=${e.layer}（可用: ${LAYERS.join('|')}）`);
    }

    if (!Array.isArray(e.files) || e.files.length === 0) {
      errors.push(`${e.id}: 缺 files（状态对象必须绑定真实代码，否则模型必然与代码漂移）`);
    }

    if (!Array.isArray(e.state) || e.state.length === 0) {
      errors.push(`${e.id}: state 为空（没有状态就没有对象）`);
    }
    const fieldNames = new Set();
    for (const s of e.state || []) {
      if (!s || !s.name) {
        errors.push(`${e.id}: state 中有字段缺 name`);
        continue;
      }
      if (fieldNames.has(s.name)) errors.push(`${e.id}: state 字段重复 ${s.name}`);
      fieldNames.add(s.name);
      if (!s.type) errors.push(`${e.id}.state.${s.name}: 缺 type`);
    }

    for (const inv of e.invariants || []) {
      if (!inv || !inv.id) {
        errors.push(`${e.id}: 有不变量缺 id`);
        continue;
      }
      if (invariantOwner.has(inv.id)) {
        errors.push(`不变量 id 重复: ${inv.id}（同时出现在 ${invariantOwner.get(inv.id)} 与 ${e.id}）`);
      }
      invariantOwner.set(inv.id, e.id);

      if (!inv.kind) {
        errors.push(`${inv.id}: 缺 kind (fn|static)`);
      } else if (!CHECK_KINDS.includes(inv.kind)) {
        errors.push(`${inv.id}: 未知 kind=${inv.kind}（可用: ${CHECK_KINDS.join('|')}）`);
      }
      if (!inv.statement) {
        errors.push(`${inv.id}: 缺 statement（不可读的不变量无法被人类审查）`);
      }
      if (!Array.isArray(inv.ops) || inv.ops.length === 0) {
        errors.push(`${inv.id}: ops 为空 → 不可执行的不变量等于注释`);
      }
      (inv.ops || []).forEach((op, j) => {
        if (inv.kind === 'fn' && (!op?.given || !op?.expect)) {
          errors.push(`${inv.id}.ops[${j}]: fn 检查需要 given + expect`);
        }
        if (inv.kind === 'static' && !op?.file) {
          errors.push(`${inv.id}.ops[${j}]: static 检查需要 file`);
        }
        if (inv.kind === 'static' && !op?.mustMatch && !op?.mustNotMatch) {
          errors.push(`${inv.id}.ops[${j}]: static 检查至少需要 mustMatch 或 mustNotMatch`);
        }
      });
      for (const f of inv.constrains || []) {
        if (!fieldNames.has(f)) errors.push(`${inv.id}: constrains 引用未声明字段 ${f}`);
      }
    }

    for (const t of e.transitions || []) {
      if (!t || !t.id) {
        errors.push(`${e.id}: 有 transition 缺 id`);
        continue;
      }
      if (!t.fn) errors.push(`${t.id}: 缺 fn`);
      if (!Array.isArray(t.pre)) {
        errors.push(`${t.id}: 缺 pre（前置条件缺失 → 该转移可被非法调用，是控制赤字）`);
      }
      if (!Array.isArray(t.effects) || t.effects.length === 0) {
        errors.push(`${t.id}: effects 为空（对状态的影响未声明 → 不可控）`);
      }
      for (const f of t.covers || []) {
        if (!fieldNames.has(f)) errors.push(`${t.id}: covers 引用未声明字段 ${f}`);
      }
      for (const g of t.guards || []) {
        const owner = invariantOwner.get(g);
        if (!owner) {
          errors.push(`${t.id}: guards 引用不存在的不变量 ${g}`);
        }
      }
    }
  });

  return errors;
}

/** 读 YAML → 校验 → 返回模型；不合法直接抛错（带全部错误列表）。 */
export function loadModel(file) {
  const abs = resolve(file);
  if (!existsSync(abs)) throw new Error(`模型文件不存在: ${abs}`);
  let model;
  try {
    model = parse(readFileSync(abs, 'utf8'));
  } catch (err) {
    throw new Error(`${file}: YAML 解析失败 — ${err.message}`);
  }
  const errors = validateModel(model);
  if (errors.length) {
    const e = new Error(`${file}: 模型不合法\n` + errors.map((m) => '  · ' + m).join('\n'));
    e.errors = errors;
    e.file = abs;
    throw e;
  }
  model.__file = abs;
  return model;
}

/** 扫描目录下所有 .yaml/.yml 模型文件。 */
export function discoverModels(dir = 'model') {
  const abs = resolve(dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs)
    .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
    .sort()
    .map((f) => join(abs, f));
}

/** 把模型摊平成便于查询的索引。算法层全靠它。 */
export function indexModel(model) {
  const entities = new Map();
  const invariants = new Map();
  const fileToEntities = new Map();

  for (const e of model.entities) {
    const fields = (e.state || []).map((s) => s.name);
    const info = {
      ...e,
      model: model.meta?.name,
      fields,
      invariants: e.invariants || [],
      transitions: e.transitions || [],
    };
    entities.set(e.id, info);

    for (const inv of info.invariants) {
      invariants.set(inv.id, { ...inv, entity: e.id, model: model.meta?.name });
    }
    for (const f of e.files || []) {
      const key = normalizePath(f);
      if (!fileToEntities.has(key)) fileToEntities.set(key, []);
      fileToEntities.get(key).push(e.id);
    }
  }

  return { model, entities, invariants, fileToEntities };
}

export function normalizePath(p) {
  return String(p).replace(/^\.\//, '').replace(/\\/g, '/');
}
