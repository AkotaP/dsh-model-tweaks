# dsh-model-tweaks 接口与数据契约

> 适用范围：该 DSH 设置页插件与 DSH 运行版（`@deepseek-ai/dsh-*` 0.1.7-rc.2 及以上，实测到 0.3.x）之间的接口与语义约定。下文所有标识、枚举、数值与状态码均为当前实现（包版本 0.3.0）的事实，不含版本演进过程。

## 1. 标识与文件

| 项 | 值 |
|---|---|
| 包名 / loader entry id / client 模块 id | `dsh-model-tweaks` |
| host 入口 | `lib/index.js`（Node ESM，手写，零外部依赖）：settings 读写 + `/model-tweaks/api/*` |
| client 入口 | `lib/client.js`（浏览器 bundle，手写，非构建产物）：设置页 UI |
| 设置页 slot | `settings.section`，注册 id `model-tweaks`，order `250` |
| HTTP API 前缀 | `/model-tweaks/api` |
| 预设文件 | `{DSH_HOME}/dsh-model-tweaks/presets.json` |
| 插件图标 | `icon.svg`（`package.json` 的 `icon` 声明，随 `files` 发布）：36×36、透明画布，蓝色渐变圆角卡片基底（`x=7 y=7 w=22 h=22 rx=4`，`#69B9FF → #324DE2`，与内置 DSH 插件图标一致）+ 三条白色调校滑杆 |

三处 id 必须一致：`cordis.patch.yml` 的 insert `id`、`lib/client.js` 的 `__ModuleLoader__.load({ id })`、`lib/index.js` 导出的 `name`。

## 2. 数据来源与字段语义

模型能力的生效值由 settings namespace `llm-pi-ai` 承载：

```jsonc
llm-pi-ai.providers.<providerId>.models[i] = {
  "id": "...", "name": "...",
  "contextWindow": 128000,        // 上下文窗口
  "maxTokens": 64000,             // 最大输出
  "input": ["text", "image"],     // 输入模态
  "reasoningEfforts": { "off": null, "low": "low" }   // 思考挡位（对象）
  // 其它字段原样保留，插件不得触碰
}
```

- **输入模态只有 `text` / `image`**（`ModelModalityMap`，`@deepseek-ai/dsh-llm/lib/types/types.d.ts`），没有 audio/video。pi-ai 的 `declaredInput()` 把 `input: []` 与字段缺失同样视为未声明，因此空数组表达不了「显式不支持任何模态」。
- **思考挡位键只能是 `off, minimal, low, medium, high, xhigh, max`**（`THINKING_LEVELS`），没有 `none`。`reasoningEfforts` 是 `z.dict`：键 ⊆ 这七个，值 = 非空字符串，`off` 的值必须是 `null`（唯一允许 `null` 的键）；至少要有一个非 `off` 键，否则 DSH 报 `offers no level beyond "off"`；越界键被 schema 拒绝，未知键被静默忽略。
- 取值 `false` 表示非推理模型：不向用户暴露该状态，但读取时必须原样保留。
- **Default = 不声明**：把该字段从配置中删除，不写 `"default"`、`0`、空对象或空数组。字段消失后由 DSH 引擎自行回落（本机观测：`contextWindow 262144`、`maxTokens 32768`、`input ["text"]`；换 provider 或版本可能不同）。
- **模型目录来自 `ctx.llm`，不是 settings**：`listConfigurableProviders()` → `{ provider, displayName }[]`；`listModels(provider)` → `{ provider, id, name }[]`；`resolveModelInfo(provider, model, signal?)` 读取上游默认值。

## 3. 设置读写通道

`ctx.settings` 是 `@deepseek-ai/dsh-settings` 的 `SettingsProvider`：

| 方法 | 用途 |
|---|---|
| `describe()` | 返回 `SettingsDescriptor[]`，每项含 `ns` / `base` / `user` / `revision`，并自带生效值 `value` |
| `mutate(ns, ops, expectedRevision?)` | 按 path 写 user 层（`{ op: "set", path, value }`），用 revision 做并发控制 |
| `replace(ns, section, rev)` | 整体替换 user 段 |

- **生效配置的读取面是 `describe()[].value`**。运行版 `SettingsProvider` 没有 `get(ns)`（仅 0.1.5 存在），以 `settings.get(...)` 读模型列表会得到空结果。
- `SettingsDescriptor` 上没有 `writable` 字段；可写性取自 `SettingsProvider.writable`（`settings` 缺失或 `writable === false` 即不可写）。
- namespace 必须是小写连字符标识符（`llm-pi-ai` 合法）；写冲突抛 `SettingsConflictError`，需回 409 并把宿主原文交给 UI。
- 合并配置层时数组整体替换（`mergeLayers`）：用户层一旦存在同名数组，base 层同路径的值被完全覆盖。

## 4. 写入方式：整数组 `set`

保存某个模型时，对 `["providers", <providerId>, "models"]` 做**一次整数组 `set`**，而不是逐字段 path：

- 逐字段 path（`[..., "models", 0, "contextWindow"]`）只在**用户层已存在**该 `models` 数组时才安全。初始状态下该数组只存在于 base 层，path 会穿过一个不存在的数组，中间节点被兜底成普通对象（`models = {"0":{…}}`），被模型 schema 的 `z.array` 拒绝；越界数组索引在 0.1.7 还会抛 `TypeError: Config array index "0" is out of range`。整数组 `set` 在任何状态下都成立，DSH 官方 Models 设置页走的是同一条路。
- 实现：克隆生效值里的 `models` 数组，按 `id` 现查下标（不信任 client 传来的下标），对该条目逐字段 `delete entry[field]`（Default）或写入校验后的新值，然后一次 `mutate` 提交；host 不发送 `op: "unset"`。
- **副作用**：首次保存会把该 provider 的完整 `models` 数组物化进用户层 `settings.yaml`，从此覆盖 base 层（`cordis.patch.yml`）中同 provider 的模型列表，之后在 base 层新增或修改模型不会生效。恢复方式：删除 `settings.yaml` 中 `llm-pi-ai.providers.<provider>.models` 整个键。

## 5. HTTP API

- 仅 `POST /model-tweaks/api/<method>`，其它方法 → 405。
- 围栏：只接受 loopback + same-origin 请求，否则 → 403。
- 未知 method 或 method 含 `/` → 404；body 非 JSON → 415；body 超过 1 MiB → 413。
- 响应信封：成功 `{ ok: true, value }`，失败 `{ ok: false, error: { code, message } }`；client 只读 `body.value`。

| method | 入参 | 返回 `value` |
|---|---|---|
| `get` | `{}` | `{ providers, models, presets, writable, revision, modalities, warnings }` |
| `save` | `{ provider, model, changes }` | `{ model }` |
| `presets` | `{ action, payload }` | `{ presets }` |

**`get`**

- `providers[]` = `{ provider, displayName, declared, error, models[] }`；模型项 = `{ provider, providerName, id, name, effective, userDeclared }`。
- `models` 是 `providers[].models` 的扁平平铺，两者始终一致；旧 host 只给 `models` 时 client 退化为单个无标题分组。
- `effective` 只包含配置里真实存在的字段（缺键即省略）；`userDeclared` 表示 user 层显式声明过该字段（`input: []` 视为 Default）。
- `modalities` 恒为 `["text","image"]`；`warnings` 是诊断文案数组。
- 分组规则：只返回「用户配置过、且 `listModels` 至少返回一个模型」的 provider；未配置的 provider 不查询也不报警；配置了但失败或为空 → 该组不显示并记一条 warning；一个都没配置时退回 catalog 中非空的分组并记 warning。
- `llm-pi-ai` 未注册或不可读时返回 `models: []`、`writable: false`，不返回 5xx。

**`save`**

- `changes` 只处理出现的键：数字 / 字符串数组 / 对象 = 赋值，`null` = 删除该字段。
- 校验：`contextWindow`、`maxTokens` 必须为正整数；`input` 必须是 `["text","image"]` 的子集；`reasoningEfforts` 的键必须 ⊆ 七个挡位且值合法。越界 → 400，message 列出允许值。
- 目标模型不存在 → 400 `model-not-found`；`changes` 含受管四字段之外的键 → 400。
- 写冲突 → 409 `settings-conflict`（message 带宿主原文）；成功后回传保存后的该模型条目。

**`presets`**

- `action: "save"`：以完整 payload 整体替换预设文档；校验失败 → 400，写盘失败 → 500。
- `action: "resetDefaults"`：恢复内置默认并落盘后返回新文档；属显式确认动作，不受「草稿 + Apply」约束。

## 6. 预设存储与内置默认值

文件 `{DSH_HOME}/dsh-model-tweaks/presets.json`：

```jsonc
{ "version": 1, "contextWindows": [...], "maxOutputs": [...], "reasoningLevels": [...],
  "reasoningPresets": [{ "id": "...", "name": "...", "levels": [...] }],
  "reasoningChain": ["high", "medium", "low"],
  "rememberEffort": true, "useReasoningChain": true,
  "subagentReasoningChain": ["high", "medium", "low"], "useSubagentReasoningChain": true }
```

内置默认（host 与 client 各有一份逐字相同的镜像，跨半边测试逐项比对）：

| 字段 | 默认值 |
|---|---|
| `contextWindows` | `[8000, 16000, 32000, 64000, 128000, 256000, 512000, 1000000]` |
| `maxOutputs` | `[4000, 8000, 16000, 32000, 64000, 128000, 256000]` |
| `reasoningLevels` | `["off","minimal","low","medium","high","xhigh","max"]` |
| `reasoningPresets` | `DeepSeek = [off, low, high, max]`、`OpenAI Standard = [off, low, medium, high]`、`Simple = [off, low, high]`（都以 `off` 开头） |
| `reasoningChain` | `["high", "medium", "low"]`（元素 ⊆ `reasoningLevels`，可为空） |
| `rememberEffort` | `true`（每模型记忆开关） |
| `useReasoningChain` | `true`（主 agent 自动链条开关） |
| `subagentReasoningChain` | `["high", "medium", "low"]`（子代理独立链条，与 `reasoningChain` 分开存储；元素 ⊆ `reasoningLevels`，可为空） |
| `useSubagentReasoningChain` | `true`（子代理默认链条开关） |

主链条的两个开关与子代理链条开关都是普通预设字段（草稿 + Apply，随整份文档提交）。每模型挡位记忆的**数据**不在文档里：它存在浏览器 `localStorage`（第 10 节），因此不随预设保存/恢复。

- 文件不存在或损坏 → 回落内置默认并记 warning，不写盘、不报 5xx；第一次改动才落盘。
- 校验：数值列表为正整数、去重、升序；挡位列表为非空字符串并保持顺序；`reasoningPresets[].levels`、`reasoningChain` 与 `subagentReasoningChain` 必须 ⊆ `reasoningLevels`，否则整体拒绝（400）；`useSubagentReasoningChain` 必须是布尔值。加载时某组合/链条引用了文件里不存在的挡位，整份回落内置默认并记 warning。
- 向后兼容：`reasoningChain` 缺失时按内置默认读取（链条只保留该文档 `reasoningLevels` 中仍然存在的挡位）；两个开关缺失时补 `true`；显式空数组表示「不遍历链条」，与缺失不同。已退役的 `keepLastReasoning` 字段在读入时被忽略、不再回写。v1.20 起 `subagentReasoningChain` 缺失时按它自己的内置默认 `["high","medium","low"]` 回填（同样只保留该文档 `reasoningLevels` 中仍存在的挡位，**不会**取 `reasoningChain` 的值）；`useSubagentReasoningChain` 缺失时补 `true`；显式空数组同样是「不遍历链条」。旧文档里的 `reasoningChain` 改名或删除挡位时，`subagentReasoningChain` 同步重命名/删除同一挡位。
- `Default` 行由 UI 渲染，不存储、不可删除（思考挡位链条末尾同样有一行不可删除的 `Default`）。
- 显示名与存储值分离：**实际值永远存真实数字**，显示名只做十进制缩写——`formatCount`：能被 `1000000` 整除 → `<n>M`；能被 `1000` 整除 → `<n>K`；否则原样输出。即 `1000000→1M`、`128000→128K`、`200000→200K`、`1000→1K`；`1048576`、`131072`、`262144`、`32768`、`8192`、`1024` 等二进制值不做缩写。

## 7. 客户端契约

- 外壳：`window.__ModuleLoader__.load({ id: "dsh-model-tweaks", factory })`；`require` 只使用 `react` / `react/jsx-runtime`；导出 `apply` 与 `inject = ["slots", "locale"]`。
- slot 注册：`ctx.slots.register({ name: "settings.section", id: "model-tweaks", order: 250, label: () => t("nav"), locale: NS }, ModelCapabilitiesSection)`；label 走 locale（英文 `Model Capabilities`，中文 `模型能力`）。
- 设置导航图标（v1.20）：`ctx.slots.inject("settings.section.icon", …)` 注册 `{ name: "settings.section.icon", id: "model-tweaks", order: 250 }`，组件 `ModelTweaksNavIcon({ size = 16 })`。它使用 24×24 viewBox、`stroke`/`fill` 只用 `currentColor`（不写死颜色、不画底板），画三条圆头水平滑轨与三个错落圆钮（右、左、中右，与 `icon.svg` 的旋钮顺序一致）；宽度/高度跟随壳传入的 `size`（导航行 16px），装饰性 `aria-hidden`。槽位 id 必须等于 `settings.section` 的 id，壳才会替换默认齿轮；未注册或槽位不存在时壳回落自带齿轮，页面其余功能照常。
- 页面：两个页签 `Model Capabilities` / `Presets`，只管理第 2 节的四个字段与第 6 节的预设列表及默认思考挡位配置（主 agent 与子代理两条独立链条的编辑见第 10 节）。预设页新增「子代理默认思考挡位」卡片：启用开关 + 链条增删/排序 + 固定 `Default` 兜底，草稿 + 本卡片 Apply。
- **草稿 + Apply**：所有编辑器改动（下拉、勾选、列表增删改与排序、`Reset to Default`）只写本地草稿；唯一写盘点是 `Apply`，有改动才可用。切换模型或页签必须丢弃未保存草稿。`Restore default presets` 与 `Save as preset…` 是显式确认动作，不受草稿约束。
- 结构（可断言约束）：
  - 卡片壳 `.mtw_group`（`border-l2` + 圆角 + `overflow:hidden`）与标题 `.mtw_groupHeader`（内含 `.mtw_caret` 与标题 span）在供应商卡片、模型卡片、Presets 折叠段三处共用；模型项为 `mtw_modelItem mtw_group`，选中态 `.mtw_modelRowActive`（仅加粗）。
  - 加载后**零默认展开、零默认选中**：没有卡片 `aria-expanded=true`，没有 `aria-pressed=true` 的行，也没有编辑区 / Apply / Reset。点击语义：点未选中行 → 选中并展开；再点同一行 → 收起但保留选中；点另一行 → 收起旧编辑区、丢弃草稿、展开新编辑区；点供应商标题只折叠、不改选中。
  - 模型编辑区是该模型卡片的直接子节点（`[行头, 编辑器]`）；Presets 展开体为 `.mtw_groupBody`（左缩进 16px）。
  - 层级与分隔：编辑区透明、无竖条与底色；Presets 条目之间用细线（`border-top`，必须用 `--dsw-alias-border-l1`，比卡片外壳的 `l2` 更弱），首行不画线；每张预设卡片底部 `.mtw_cardFooter` 内是自己的 `Apply`，与「添加 / 新建」之间用同一条 `l1` 细线分隔；动作型按钮为内容宽度（`.mtw_action`）。
  - 品牌色只用于页签激活下划线、复选框 `accent-color` 与主按钮。
- `Default` 与 Text / Image 是同一个选择：模态复选框不禁用，勾任一模态自动取消 `Default`，取消到最后一个模态自动回到 `Default`；写入语义不变（Default → 字段删除，有勾选 → 数组）。
- 反馈：成功绿字约 2.5 秒后自动收起；失败红字并附宿主原文；`warnings` 非空时页面底部以次要色渲染一行「诊断：…」（即使模型已列出也显示）。
- 主题 token 只使用运行版确实存在的名字（`--dsw-alias-brand-primary`、`--dsw-alias-bg-base/-layer-1/-layer-2/-overlay`、`--dsw-alias-border-l1/-l2`、`--dsw-alias-label-primary/-secondary`、`--dsw-alias-state-{error,success,warn,idle}-primary`、`--dsw-specific-sidebar-fill`），其余旧名必须写成 `var(--公开名, var(--旧名))` 的 fallback 形式；不写死颜色。
- 注入的 `<style data-plugin-css>` 每次加载先删同名旧标签再插。

## 8. 依赖与生效机制

- host 半零外部依赖：不 import 任何 `@deepseek-ai/*`，全部能力经 `ctx.get("…")` 宽容读取；若将来真的 import，必须同时声明依赖并装进该插件自己的 `node_modules`（manifest 测试有守卫）。host 用 Node 原生 ESM 解析，裸包名只从插件目录向上查找。
- client 半需要的包只写进 `package.json` 的 `dsh.client.inject`（即 DSH 客户端模块图与激活顺序），不需要安装：`@deepseek-ai/dsh-client-runtime`、`-locale`、`-ui-slots`、`-ui-settings`、`-ui-model-selection`（后者提供第 10 节拦截的 `ctx.modelDirectories` 服务）；`react` / `react/jsx-runtime` 是基线模块，不声明。
- client 改动由 `dsh-client-hmr` 重载 bundle，页面无需手动刷新；host 改动必须重启 DSH。
- 兼容性声明写在 `peerDependencies`：DSH 只校验名字为 `@deepseek-ai/dsh` 或以 `@deepseek-ai/dsh-` 开头的条目，把声明范围与自己的运行时版本（prerelease 参与比较）做 semver 判定；不满足时安装被拒绝、启动给出告警，可用 `dsh plugin allow-version <包@版本> --dsh-version <确切版本>` 做确切版本豁免（记录在该 profile 的 `compatibility.json`）。`engines.dsh` 只是文档，运行时不会读取；`@deepseek-ai/cordis` 不在校验范围内。

## 9. 测试与验收

- `node --test`（等价 `pnpm test`）必须全绿且 `skipped 0`；全程离线，不需要 DSH 或浏览器。
- `test/manifest.test.mjs`：三处 id 一致、`dsh.client.inject`、host 未 import 未声明依赖、host 与 client 的 `DEFAULT_PRESETS` 与 `formatCount` 逐字一致、每个内置思考组合以 `off` 开头且只用已知挡位。
- `test/host-api.test.mjs`：围栏状态码、`get` 的枚举与 `effective`/`userDeclared`、整数组写入形状与 Default → 删除字段、正整数与挡位越界 400、`model-not-found`、`settings-conflict`、预设读写与损坏回落、`formatCount`，以及「仅 `describe().value` 可读」时的读取面回归。
- `test/client-page.test.mjs`：模块 id / inject / slot 注册、两个页签与四个控件、模态不含 Audio/Video、草稿语义（改动零请求、Apply 恰好一次 save、Default → `null`）、卡片折叠与选中、每卡片 Apply、诊断行、CSS 先删后插与扁平化与分隔 token 约束。
- `test/reasoning-chain.test.mjs`：链条预设的校验与向后兼容（含退役字段忽略）、`localStorage` 记忆的读写/损坏回落/不可用降级、切换解析（记忆 → 链条 → Default）与记录时机（手动/自动/失败不记录）、无推理元数据不干预，以及 client 对 `ctx.modelDirectories.directoryFor().select` 的拦截安装与 HMR 替换。
- `test/nav-icon.test.mjs`（v1.20）：注册的 `settings.section.icon` 与 `settings.section` 同 id、组件是导出的 `ModelTweaksNavIcon`、24 网格三轨三钮、只用 `currentColor`、跟随 `size` 并默认 16。
- `test/subagent-reasoning.test.mjs`（v1.20）：子代理链条与开关的默认值/校验/回填/整份保存；`resolveSubagentReasoning` 的补缺、跨路由按子模型可用挡位适配、显式指定不接管、继承保持、开关关闭与能力/异常回退；`installSubagentReasoningChain` 的安装、重载不叠加、卸载恢复；以及设置页卡片的草稿、独立编辑与重命名/删除联动。
- 结构类断言具备突变敏感性：破坏卡片壳类名、默认折叠态或默认选中状态会被现有用例命中。

## 10. 默认思考挡位与按模型记忆

DSH 在 Web GUI 里切换模型/供应商时会提交一个完整选择。客户端选择器（`@deepseek-ai/dsh-client-ui-model-selection` 的 `ModelDirectory.select`）在切换路由时只带上目标模型的 `reasoning.defaultEffort`；运行版多数 provider 没有配置 `reasoning` 默认挡位，于是切换后思考挡位显示为 `Default`。本插件在客户端补两层：**每个模型的记忆**（浏览器本地）与**默认链条**（预设文档）。

- **记忆**：`{provider}/{model} → 挡位 | "default"`，存于 `localStorage["dsh-model-tweaks/efforts"]`（`{ version: 1, efforts: {…} }`）。它不是配置：不进预设文档、不跨浏览器或设备；读失败、值损坏、隐私模式一律按「无记忆」处理，写失败静默。
- **两个开关**（预设文档字段，默认均为 `true`，在预设页链条卡片顶部，草稿 + Apply）：
  - `rememberEffort`：关闭后不读也不写记忆、手动选择也不记录（已有条目保留，重新打开即恢复）；无记忆的模型仍按链条选择。
  - `useReasoningChain`：关闭后，没有可用记忆的模型保持 DSH 自己的值（选择原样提交，不记录）；有记忆的模型仍应用记忆。两个都关 = 完全回到 DSH 原生行为。
- **切换解析**（`directory.select` 被调用，且 `selection.provider/model` 与目录当前选择不同）：
  1. 该模型有记忆且为具体挡位、目标模型支持 → 应用，不再记录；
  2. 记忆为 `default` → 不声明字段（不套链条）；
  3. 有记忆但目标模型已不支持 → 视为失效，按链条重选并覆盖记忆；
  4. 无记忆 → 按 `reasoningChain` 自上而下取第一个目标模型支持的挡位，成功后记录；
  5. 链条也无可用 → `Default`（从 selection 中删除 `reasoningEffort`），成功后记录 `default`。
- **记录时机**：① 用户在同一模型内手动选择挡位（含 `Default`）→ 选择成功后记录；② 自动链条选择 → 成功后记录。失败的选择一律不记录。
- **能力过滤**：候选挡位必须出现在目标模型的 `reasoning.efforts[].id` 中；目标模型没有 `reasoning` 元数据（非推理模型）时不干预也不记录，尊重 DSH 原行为。
- **拦截方式**：client 半在 `ctx.inject(["modelDirectories"], …)` 里包装 `directoryFor()` 返回实例的 `select`。包装永远基于原始 `select` 重建（HMR 重载替换旧包装而不是叠加，避免旧配置闭包残留）。这是 DSH 内部服务的实例方法，不是官方扩展点：服务缺失、目录尚未加载或结构变化时一律退回原 selection，设置页与其余功能不受影响。
- **链条生效**：`reasoningChain` 存于第 6 节的预设文档；client 半在 `apply` 时读一次 `get` 接口填充运行时配置，设置页保存成功后同步。宿主半未更新（旧版 `normalizePresets` 不认识 `reasoningChain`）时，保存回包缺少该字段即视为失败并提示重启 DSH，绝不静默丢配置。
- **UI**：预设页「默认思考挡位」卡片只编辑链条；末尾固定 `Default` 行渲染、不存储、不可删除。记忆不提供编辑 UI——用户直接在 Effort 菜单改挡位即写入记忆。
- **性能**：包装按 bundle token 幂等——同一页面内重复 `directoryFor`/`inject` 不会重建 `select` 函数（重建会把新函数当成新 props，诱发额外重渲染）；记忆解码结果缓存，靠原始字符串比较失效（跨页面写入仍可见）；`reasoning.efforts` 的 id 列表按目录元数据对象缓存（WeakMap）；记忆写盘用 `requestIdleCallback`（没有则 `setTimeout`）延后，切换路径只更新内存，绝不让同步 `localStorage.setItem` 落在选择请求之后。以上都不改变行为，只减少切换路径上的主线程工作。

### 11.0 子代理默认思考链条（v1.20，宿主半）

与上面的主 agent 链条**完全独立**：字段 `subagentReasoningChain` / `useSubagentReasoningChain` 各自存储、各自校验、各自在预设页「子代理默认思考挡位」卡片编辑（默认 `high → medium → low`，开关默认开启），不复用 `reasoningChain`、`useReasoningChain`，也不读取浏览器 `localStorage` 里的每模型记忆（宿主半读不到它）。

- **拦截点**：宿主半在 `ctx.inject(["subagents"], …)` 后包装 `SubagentRuntime.startActivation(spec)`。在 DSH 的 `resolveChildAgentOptions(parent, spec.agentOptions, depth)` 之前，把需要补齐的 `reasoningEffort` 写入传给原方法的 `spec.agentOptions`（新对象，不改入参）。工具入参层（`tools/pre-execute`）不能改写参数，因此不选它。
- **何时补**：按 DSH 的合并规则复算子代理最终强度——请求显式带具体 `reasoningEffort` → 保留，不接管；同路由下请求未带强度字段 → 继承父会话 `model.current()` 的强度，非缺失，不接管；路由变化（provider 或 model 变了）而请求未带强度，或请求自带 `reasoningEffort: undefined`（`tool-subagent` 走 `defaultModel`/显式选路省略强度时会写入）→ 缺失，由本插件补。父强度不会跨 provider/模型硬塞给子模型；补的是子模型自己的 `reasoning.efforts[].id` 与 `subagentReasoningChain` 的第一个交集。
- **兜底**：开关关闭、链条为空、模型不支持链条中任何挡位、模型无 `reasoning` 元数据、无法确定 provider/model、后端 `capabilities.agentOptions !== true`、LLM 服务缺失或 `resolveModelInfo` 失败 → 原样放行，交给 DSH 自己的校验/默认行为（等同链条末尾的固定 `Default`）。钩子内的异常绝不阻断派发。
- **生效/卸载**：`startActivation` 属于 `ctx.subagents` 的实例方法（非官方扩展点）；原方法保存在服务实例的 `__mtwOriginalStartActivation`，重载/重复安装永远基于原方法重建而不叠加，`ctx.effect` 的清理在卸载时恢复原方法。服务缺失时插件其余功能照常工作。
- **范围**：所有经由 `startActivation` 且声明 `agentOptions` 能力的派发（`subagent`、`subagent_fork` 以及共用该服务的本地子代理）都会经过；`subagent_fork` 显式继承的父强度同样遵循上面的合并规则。`tool-subagent` 在 spawn 实例上显式传入的强度、或工具配置 `agentOptions.reasoningEffort` 在到达 `startActivation` 时已是一个具体值，一律不接管。

## 11. 已知缺陷与根因

| 现象 | 根因 |
|---|---|
| 页面上一个模型都列不出来 | 用 `settings.get("llm-pi-ai")` 读模型列表；运行版没有 `get(ns)`，应读 `describe()[].value` 并用 `ctx.llm` 枚举目录 |
| 保存后字段没变化，或 `models` 被写成对象 | 使用逐字段 path 写入；应改为整数组 `set`（第 4 节） |
| base 层新增的模型不生效 | 首次保存已把 `models` 数组物化进用户层并覆盖 base 层；删除 `settings.yaml` 中该键恢复 |
| 主按钮看起来像禁用 | 使用了不在公开 token 列表里的变量且没有 fallback，背景解析为空 |
| 空勾选集无法表达「不支持任何模态」 | `input: []` 与字段缺失在 pi-ai 中同义 |
| 自定义思考挡位写入失败 | `reasoningEfforts` 的键被 schema 限制为七个挡位；`none` 在 DSH 中对应 `off` |
| 热更新后样式不生效 | `<style>` 注入没有先删除同名旧标签 |
| 写盘成功但 Presets 页空白 | 宿主回包缺少 `presets` 时把 `undefined` 写入草稿；应按失败处理并回滚 |
