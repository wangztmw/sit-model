# SIT — 用状态·不变量·转移控制编码

> 一个代码库的**植物模型**（plant model）：给每段代码声明它的状态、必须恒真的约束、以及允许的状态转移，
> 并让这三者都是**可执行**的。目的不是画图，而是让 Agent（和人）在不破坏契约的前提下改动代码。

## 0. 一句话

| 层 | 内容 | 回答的问题 | 载体 |
|---|---|---|---|
| **State 状态** | 数据对象、字段、结构 | 它包含什么 | YAML |
| **Invariant 不变量** | 契约、约束、协议 | 它何时合法 | YAML → 可执行断言 |
| **Transition 转移** | 算法、操作、能力 | 它被允许怎么变 | YAML（pre / effects）|

**为什么是三角而不是"数据+算法"**：算法是*转移*，不变量是*允许集合*。没有不变量，算法无法判定对错。
真实事故几乎都不是"算法写错了"，而是"某个没被写下来的不变量被破坏了"。

## 1. 快速开始

```bash
npm install
npm run model        # 打印模型大纲
npm run check        # 执行所有不变量（红/绿）
npm run status       # 度量三个赤字
node sit/cli.mjs diff fixtures/cart.js   # 影响分析
npm test             # 22 项元测试
```

当前仓库的 `fixtures/cart.js` 里**故意留了两个真实缺陷**，`npm run check` 会红 —— 这就是这套东西存在的理由：

```
✗ INV-CART-TOTAL    remove 之后 totalCents 未重算
✗ INV-CART-QTY-POS  setQty 接受 qty <= 0
✓ INV-CART-PURE     domain 层无 IO
```

## 2. 模型格式

```yaml
meta:
  name: cart
  purpose: 说明这个模型为谁回答什么问题     # 必填：无目的的模型会退化成百科
  observer: 开发者 / 编码 Agent            # 必填：模型总是"对某个观察者"的模型

entities:
  - id: cart
    layer: domain                          # domain | app | infra | tool
    files: [fixtures/cart.js]              # 必填：模型必须绑定真实代码，否则必然漂移

    state:                                 # 状态：它包含什么
      - { name: items, type: "Line[]" }
      - { name: totalCents, type: number }

    invariants:                            # 不变量：它何时合法
      - id: INV-CART-TOTAL
        kind: fn                           # fn = 行为断言 | static = 文本结构约束
        statement: "total 恒等于 Σ(price × qty)"   # 人类可审查
        constrains: [items, totalCents]    # 约束哪些字段（用于计算观测赤字）
        ops:
          - given: 'const c = createCart(); add(c, {sku:"a",priceCents:500,qty:2});'
            expect: 'total(c) === 1000'

    transitions:                           # 转移：它被允许怎么变
      - id: cart.add
        fn: add
        pre: ["item.qty > 0"]              # 前置条件（缺失 = 控制赤字）
        effects: ["totalCents += price*qty"]  # 状态影响（缺失 = 不可控）
        covers: [items, totalCents]        # 覆盖哪些字段（用于计算控制赤字）
        guards: [INV-CART-TOTAL]           # 该转移必须保持哪些不变量
```

**`given` / `expect` 的写法**：`given` 是语句块，`expect` 是单个表达式；实体 `files[0]` 的所有导出
作为形参注入，所以模型是纯声明式的 YAML，不需要写 test 文件。逐条断言在独立调用中执行，
**抛异常被降级为失败，不会污染同组其他断言**。

## 3. 四个算法（规则控制规则的地方）

| 命令 | 输入 | 输出 | 在控制论里的角色 |
|---|---|---|---|
| `check` | 模型 | 红/绿 + 证据 | 传感器：把不变量变成可观测信号 |
| `diff` | 变更文件 | 受威胁的不变量 + 暗区 | 反馈通道：改动的可行性判定 |
| `status` | 模型 + 源码树 | 三个赤字 | 诊断：哪里不可控/不可知 |
| `audit` | 模型 | 结构空白 | 元层：模型自身的完整性 |

### 三个赤字（这是相对架构文档唯一的硬优势：它们可计算）

- **观测赤字** = 状态字段中，没有任何不变量约束的部分 → 不可验证，只能靠读代码猜；
- **控制赤字** = 状态字段中，没有任何转移覆盖的部分 → 不可改变，成为"没人敢碰"的部分；
- **契约赤字** = 转移缺 `pre` 或 `effects` → 该转移可被非法调用。

`status --strict`：任一赤字非零即退出码 1。
`diff --strict`：改动落在暗区（模型视野之外）即退出码 1。

## 4. 自举（`model/sit.self.yaml`）

SIT 用它自己描述自己：`model.mjs` 的 `validateModel` 被建模成实体 `model-validator`，
它自己的元不变量（meta 必填、不变量必须可执行、实体必须绑代码、id 全局唯一）也被写成 `fn` 断言。

这不是装饰。写这份模型时它**立刻抓到我自己写错的断言**（`entities: []` 的用例其实违反"实体集不能为空"）。
一个无法描述自身的框架，还没有成为它声称的东西。

## 5. 四级分解粒度（后续细化方向）

| 级别 | 单位 | 适合回答 |
|---|---|---|
| L0 | 仓库 | 这个系统能做什么 |
| L1 | 组件 / bounded context | 谁的模型和谁的不变量 |
| L2 | 实体（本版实现） | 哪些字段、哪些约束、哪些操作 |
| L3 | 函数 / 断言 | 这条转移具体怎么走 |

停止判据不是"讲清楚了"，而是 **"该层的不变量已可执行"**。

## 6. 已知边界（诚实清单）

- **无反例检测**：`fn` 断言只验证你举的例子，不做随机搜索。下一步接 fast-check 做 property-based。
- **无自动提取**：模型目前手写。目标态是"自动提取 + 人工标注不可约语义 + CI 双向校验"。
- **无运行时监控**：`check` 是静态的在构建时，没有对生产运行时的不变量做遥测。
- **无反事实推理**：`diff` 是文件粒度的包含映射，不追踪字段级数据流。
- **无 Agent 工具接口**：`--json` 已就绪，但还没包成 MCP server。
- **覆盖率低**：3/6 文件（`cli.mjs` / `diff.mjs` / `status.mjs` 仍是暗区，`status` 会诚实报出来）。

## 7. 设计上必须守住的四条（从 MDA / UML 的失败里学）

1. **单一事实来源**：模型绑定真实代码文件 + 双向 CI 校验，绝不"先建模再写码"。
2. **约束必须可执行**：不可执行的不变量等于注释，`validateModel` 会直接拒绝。
3. **分解必须有目的**：`meta.purpose` / `meta.observer` 必填。
4. **承认暗区**：模型看不见的代码要显式列出，而不是假装覆盖了。

## 8. 目录

```
sit/
  model.mjs    模型加载 + 元不变量（validateModel）
  check.mjs    不变量执行引擎（fn / static）
  diff.mjs     变更影响分析
  status.mjs   三赤字度量
  cli.mjs      控制器入口
model/
  cart.yaml       被控对象
  sit.self.yaml   自举
fixtures/cart.js  带缺陷的被建模代码
test/sit.test.mjs 22 项元测试
```
