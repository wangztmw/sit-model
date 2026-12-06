// test/sit.test.mjs — SIT 对自身的测试（元不变量不应只靠 YAML 自举）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateModel } from '../sit/model.mjs';
import { analyzeDiff } from '../sit/diff.mjs';
import { computeStatus } from '../sit/status.mjs';
import { runChecks } from '../sit/check.mjs';

const META = { name: 'm', purpose: 'p', observer: 'o' };
const inv = (id) => ({ id, kind: 'fn', statement: 's', ops: [{ given: '1', expect: 'true' }] });
const entity = (over = {}) => ({
  id: 'e', layer: 'tool', files: ['fixtures/cart.js'],
  state: [{ name: 's', type: 'any' }],
  invariants: [inv('I')],
  transitions: [{ id: 'T', fn: 'f', pre: ['p'], effects: ['e'] }],
  ...over,
});
const model = (over = {}) => ({ meta: META, entities: [entity()], ...over });
const has = (errs, sub) => errs.some((e) => e.includes(sub));

test('合法模型无错误', () => {
  assert.deepEqual(validateModel(model()), []);
});

test('非对象输入被拒绝', () => {
  assert.equal(validateModel(null).length, 1);
  assert.equal(validateModel([]).length, 1);
});

test('缺 meta 被拒绝', () => {
  assert.ok(has(validateModel({ entities: [entity()] }), 'meta'));
});

test('meta 字段为空被拒绝', () => {
  assert.ok(has(validateModel(model({ meta: { name: '  ', purpose: 'p', observer: 'o' } })), 'meta.name'));
});

test('空实体集被拒绝', () => {
  assert.ok(has(validateModel(model({ entities: [] })), 'entities'));
});

test('实体缺 layer 被拒绝', () => {
  assert.ok(has(validateModel(model({ entities: [entity({ layer: undefined })] })), '缺 layer'));
});

test('未知 layer 被拒绝', () => {
  assert.ok(has(validateModel(model({ entities: [entity({ layer: 'nope' })] })), '未知 layer'));
});

test('实体缺 files 被拒绝（模型必须绑代码）', () => {
  assert.ok(has(validateModel(model({ entities: [entity({ files: [] })] })), '必须绑定真实代码'));
});

test('不变量无 ops 被拒绝（不可执行等于注释）', () => {
  assert.ok(has(validateModel(model({ entities: [entity({ invariants: [{ id: 'I', kind: 'fn', statement: 's', ops: [] }] })] })), '不可执行的不变量等于注释'));
});

test('不变量无 statement 被拒绝（不可读则不可审查）', () => {
  assert.ok(has(validateModel(model({ entities: [entity({ invariants: [{ id: 'I', kind: 'fn', ops: [{ given: '1', expect: 'true' }] }] })] })), '不可读的不变量'));
});

test('不变量 id 跨实体重复被拒绝', () => {
  const m = model({ entities: [entity({ id: 'a' }), entity({ id: 'b' })] });
  assert.ok(has(validateModel(m), '不变量 id 重复'));
});

test('constrains 引用未声明字段被拒绝', () => {
  const m = model({ entities: [entity({ invariants: [{ ...inv('I'), constrains: ['ghost'] }] })] });
  assert.ok(has(validateModel(m), '未声明字段 ghost'));
});

test('转移无 pre 被拒绝（控制赤字）', () => {
  const m = model({ entities: [entity({ transitions: [{ id: 'T', fn: 'f', effects: ['e'] }] })] });
  assert.ok(has(validateModel(m), '缺 pre'));
});

test('转移无 effects 被拒绝（不可控）', () => {
  const m = model({ entities: [entity({ transitions: [{ id: 'T', fn: 'f', pre: ['p'], effects: [] }] })] });
  assert.ok(has(validateModel(m), 'effects 为空'));
});

test('guards 引用不存在的不变量被拒绝', () => {
  const m = model({ entities: [entity({ transitions: [{ id: 'T', fn: 'f', pre: ['p'], effects: ['e'], guards: ['GHOST'] }] })] });
  assert.ok(has(validateModel(m), '不存在的不变量 GHOST'));
});

// ── 引擎行为 ────────────────────────────────────────────────────────────
test('断言抛异常被隔离为失败，不污染同组其他断言', async () => {
  const m = {
    meta: META,
    entities: [entity({
      invariants: [{ id: 'X', kind: 'fn', statement: 's', ops: [
        { given: 'throw new Error("boom")', expect: 'true' },
        { given: 'const c = createCart();', expect: 'total(c) === 0' },
      ] }],
    })],
  };
  const r = await runChecks([m]);
  assert.equal(r[0].ops.length, 2);
  assert.equal(r[0].ops[0].ok, false);
  assert.equal(r[0].ops[1].ok, true);
  assert.equal(r[0].pass, false);
});

test('无断言不产生伪造的绿色', async () => {
  const m = { meta: META, entities: [entity({ invariants: [] })] };
  const r = await runChecks([m]);
  assert.equal(r.length, 0);
});

test('static 规则能禁止副作用', async () => {
  const m = {
    meta: META,
    entities: [entity({ invariants: [{ id: 'S', kind: 'static', statement: 's', ops: [{ file: 'fixtures/cart.js', mustNotMatch: 'console\\.log' }] }] })],
  };
  const r = await runChecks([m]);
  assert.equal(r[0].pass, true);
});

// ── diff / status ───────────────────────────────────────────────────────
test('diff 把变更文件映射到受影响的不变量', () => {
  const rep = analyzeDiff([model()], ['fixtures/cart.js']);
  assert.equal(rep.affected.length, 1);
  assert.deepEqual(rep.mustRunInvariants, ['I']);
  assert.equal(rep.blind, false);
});

test('diff 识别模型视野外的暗区', () => {
  const rep = analyzeDiff([model()], ['unknown/file.js']);
  assert.equal(rep.affected.length, 0);
  assert.equal(rep.blind, true);
  assert.deepEqual(rep.orphanFiles, ['unknown/file.js']);
});

test('diff 报告契约缺口', () => {
  const m = model({ entities: [entity({ transitions: [] })] });
  const rep = analyzeDiff([m], ['fixtures/cart.js']);
  assert.equal(rep.contractGaps.length, 0); // 没有转移到缺口，但也不覆盖任何状态
  assert.equal(rep.affected[0].transitions.length, 0);
});

test('status 计算观测赤字与控制赤字', () => {
  const m = model({
    entities: [entity({
      state: [{ name: 'a', type: 'any' }, { name: 'b', type: 'any' }],
      invariants: [{ ...inv('I'), constrains: ['a'] }],
      transitions: [{ id: 'T', fn: 'f', pre: ['p'], effects: ['e'], covers: ['a'] }],
    })],
  });
  const s = computeStatus([m], { scanDirs: [] });
  assert.deepEqual(s.rows[0].obsGap, ['b']);
  assert.deepEqual(s.rows[0].ctrlGap, ['b']);
  assert.equal(s.totals.obsGapFields, 1);
});
