# RFC: 用单一「虚拟机绑定（Binding）」模型重构实例申领与所有权

- 状态：**Accepted（评审通过，2026-11-29）**
- 目标版本：**0.15.0（breaking change）**
- 关联问题：面板「虚拟机操作失败：VM default is in use by 共享 session…」、工具 120s 超时、`vlib4-r` 幽灵 owner、面板长时间停在「启动中」
- 基线：dsh-apk-vm 0.14.2（commit `fe6656c`）

## 1. 背景与问题

当前代码把「谁在用哪个 VM」拆成了五层互相独立的规则，每个调用点都要同时满足它们：

1. **三种 scope**：`shared` / `conversation` / `project`（`lib/vm-ownership.js`，491 行）；
2. **三类实例**：`default`、`extra`（按会话创建）、`remote`（SSH 代理），各自有不同生命周期；
3. **租约（lease）**：30 分钟 TTL + 心跳 + `reservedUntil` 24 小时保留（两个过期概念并存）；
4. **锁（lock）**：与租约分离的硬保护，`lockEnforcement` / `lockControl` 再叠加两档策略；
5. **接管（takeover）**：`ownerForce` / `force` / `x-apk-vm-takeover` / admin 旁路 / 面板 admin 静默放行。

结果是 483 处 `owner|lease|takeover|lock` 引用（index.js 226 处、client.js 257 处），交集处的 bug 难以穷举。0.14.x 已记录到的真实故障：

| 现象 | 根因 |
| --- | --- |
| 面板显示「VM default is in use by 共享 session… (shared:session-…); send x-apk-vm-takeover: 1…」，启动/输入全部失败 | 另一个会话（workspace `D:\code\yuagent`）的 shared 租约占着 default，而 shared 租约不会自动随会话结束释放 |
| `apk_vm install` 连续报 `did not become ready within 120s` | 租约校验通过后 VM 却在 attach 一个半死的既有 emulator；错误信息把「等待」和「所有权」混在一起 |
| 实例 `vlib4-r` 列表里 owner 是 `shared:session-a141…`，但该会话早已结束 | 租约持久化后没有随实例销毁/过期而清理；`reservedUntil` 24h 让它长期可见 |
| 面板点「接管」后行为与工具 `ownerForce` 不一致 | 两条路径（HTTP header 旁路 vs 工具 force）分别实现，条件不同 |

结论：继续在现有模型上打补丁的边际成本已经高于重写。RFC 提出把「谁在用哪个 VM」压缩成**一个状态机、一个持久化文件、三种冲突码**。

## 2. 目标与非目标

### 目标

- 任何操作只有一个问题要回答：「这个会话对这台 VM 有没有有效绑定？」
- 一个实例同一时刻最多一个绑定；一个会话同一时刻最多一个绑定。
- 删除 `project` scope、`reservedUntil`、admin 静默旁路、独立 lock、`x-apk-vm-scope/role/label` 头。
- 面板 owner 卡从「scope 三选 + claim/release/takeover 四个按钮」简化为「当前实例 / 绑定方 / 到期时间 / 接管 / 锁定」。
- 用截图场景（另一会话占 default、面板接管、锁定、extra 回收）做验收。

### 非目标

- 不改 VM 启动/快照/崩溃恢复（`lib/android.js` 的 wedged / crash-after-save 逻辑保持）。
- 不改远程 VM 的 SSH 代理实现（`lib/remote.js`），只把它的实例接入统一绑定。
- 不改 APK 安装、WebView、Activity 日志的存储格式（Activity 重新加 owner 字段即可）。
- 不做跨进程/多 DSH 实例的分布式租约；仍以「本 profile 单进程」为假设。

## 3. 核心模型

### 3.1 Binding

```js
Binding = {
  instanceId: 'default' | 'extra:<id>' | 'remote:<id>',
  kind: 'shared' | 'session',
  ownerId: string,        // shared: 'shared'；session: '<session-id>'
  since: number,          // epoch ms
  expiresAt: number,      // epoch ms，心跳续期
  locked: boolean,
  lockedAt: number | null,
}
```

- **shared 绑定**：只允许存在于 `default`；`ownerId='shared'`；TTL 30 分钟；任何会话都可读写；没有「保留权」。
- **session 绑定**：extra/remote 以及被会话占用的 default；`ownerId=<session-id>`；TTL 30 分钟；只有 owner 会话可操作。
- **default 允许 session 独占 30 分钟**（评审决定）：会话显式或自动绑定 default 后即为独占，其他会话得到 `vm-bound`，可面板接管。
- **一个会话最多一个绑定**（`resolveBinding` 只返回一台 VM）。需要多台时显式 `instance`，但每台仍是独立绑定；「本会话默认 VM」永远唯一。
- **锁定**并入 Binding：`locked=true` 时，除 `ownerId` 外的 mutating 请求一律 `vm-locked`；**只读放行**（截图/状态/列表不受影响，评审决定）。

### 3.2 生命周期

- default：无绑定时处于 `idle`（可被任意会话绑定）；`session` 绑定到期自动回到 `idle`（VM 继续常驻，受 `sharedSuspendAfterMs` 管理）。
- extra：创建成功即建立创建者的 session 绑定；绑定到期后实例进入 `orphan`（停止但保留 AVD，面板显示「可回收 / 恢复 / 立即回收」）；超过 `orphanTtlMs`（**默认 2 小时**，评审决定，可配置）由清理器删除/回收。**绝不再出现「实例没了租约还在」**。
- remote：断开 SSH / 会话结束时销毁远端会话并移除绑定。
- 插件重启：从 `bindings.json` 恢复；`expiresAt < now` 的绑定直接丢弃（不再有 24h 保留的特例）。

### 3.3 冲突码（唯一三种）

| code | HTTP | 含义 | 解决 |
| --- | --- | --- | --- |
| `vm-bound` | 409 | 实例被另一个会话绑定 | 面板「接管」或 `ownerForce:true`（显式接管，记日志，通知原会话） |
| `vm-locked` | 409 | 已锁定，`ownerForce` 也无效 | 只有锁 owner（会话）或面板用户可解锁 |
| `vm-expired` | 409 | 绑定刚过期/实例已 orphan | 重新绑定；orphan 需先 `resume` 或删除 |

错误消息统一包含：实例 id、实例显示名（若有）、绑定方 label（会话标题/项目名）、到期时间、可执行的下一步。

## 4. 选择算法（工具与 HTTP 共用）

```text
resolveTarget(requested?, caller):
  1. requested 明确给出：
       b = bindings.get(requested)
       if b == null: 若实例 idle 且可绑 → bind(caller, requested) 并返回
                     否则 → 409 vm-bound / vm-expired
       if b.ownerId == caller: return
       if b.locked: 409 vm-locked
       else: 409 vm-bound（提示接管）
  2. 未给 requested：
       own = bindings.findByOwner(caller)   // 最多一个
       if own: return own.instanceId
       if default idle: bind(caller, 'default'); return 'default'
       if extra 有空闲/orphan: resume 并绑定；否则 409 vm-expired
       else: 若 autoCreate 且 maxInstances 允许 → create extra 并绑定；否则 409 vm-bound
```

- `install` / `start` 等耗时动作先拿到目标再检查 VM 状态；不再出现「先等 120 秒才发现是租约问题」。
- 显式 `instance` 与「本会话绑定」冲突时以显式为准，但需要接管（不静默）。
- 一个会话绑定多个实例时，`bindings` 查询返回数组；工具默认实例解析仍以「本会话首选绑定」为准。
- 无会话身份的脚本/CI：允许 `x-apk-vm-session: ci-<pid>`（评审决定），进程退出后绑定按 TTL 过期。

## 5. API（0.15.0 直接替换，无兼容层）

评审决定：**0.15.0 直接删除旧接口，不保留兼容映射**；发布说明标注 breaking change，并提供迁移指南。

### 5.1 HTTP

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/apk-vm/bindings` | 全部绑定 + 实例状态（主接口） |
| POST | `/apk-vm/bindings` | `{action:'bind'\|'release'\|'takeover'\|'lock'\|'unlock', instanceId, sessionId, force?}` |
| GET | `/apk-vm/instances` | 实例列表，含 `binding: {ownerLabel, expiresAt, locked, kind}` |

- 删除：`/apk-vm/ownership`、`/apk-vm/vm` 的旧 owner 头语义（`x-apk-vm-owner/scope/label/role/takeover` 不再解析）、`claim_vm/release_vm/owner_status` 工具 action。
- 身份头统一为 `x-apk-vm-session: <session-id>`；loopback + `x-apk-vm-role: admin` 保留为「本地用户」身份（面板），仅用于 force-unlock/接管确认，不再有 owner 静默放行。
- 迁移指南：外部调用方把 `/apk-vm/ownership` 改为 `/apk-vm/bindings`；`claim`→`bind`、`release`→`release`、`takeover`→`takeover`；脚本改用 `x-apk-vm-session`。

### 5.2 工具 action（0.15.0 直接替换）

| 旧 action | 新 action |
| --- | --- |
| `owner_status` | `bindings`（status） |
| `claim_vm` | `bind_instances`（或 `bind_vm`；参数 `instance` 可选，ownerScope 删除） |
| `release_vm` | `unbind_vm` |
| `lock_vm` / `unlock_vm` | 不变，但作用于 Binding |
| `list_instances` | 增加 binding 摘要 |
| `create_instance` / `destroy_instance` | 创建即绑定；销毁自动释放绑定并记日志 |

- 删除 `ownerForce`/`force` 的旧 scope 语义，保留 `ownerForce` 作为「显式接管」布尔（`force` 别名删除，统一为 `takeover`）。
- 工具描述与 schema 同步更新；`apk_vm guide` 重写「实例与绑定」一节。

## 6. 持久化

`<profile>/.apk-vm/bindings.json`：

```json
{ "version": 2, "savedAt": "...", "bindings": [ { "instanceId": "default", "kind": "shared", "ownerId": "shared", "since": 0, "expiresAt": 0, "locked": false } ] }
```

- 原子写（tmp + rename），损坏回退为空。
- **迁移**：启动时若存在 `leases.json`（v1），把未过期项转为 Binding（shared→shared，conversation/project→session），写 `bindings.json` 后把 `leases.json` 重命名为 `leases.json.migrated-v1`；实例映射（`instance-names.json`、`installed-apps.json`）不动；`reservedUntil` 24h 的项按过期处理并写迁移日志。
- 回滚：0.14.x 不读 v2 文件；`leases.json.migrated-v1` 仅作人工恢复用途。发布说明明确「降级需重新认领」。

## 7. 面板改动

- owner 卡：一行「当前实例：默认虚拟机 · 绑定方：本会话 · 到期 14:32」；按钮：`接管`（他人绑定时）/ `锁定` / `解锁` / `释放`；删除 scope 三选。
- 顶部状态条：`vm-bound` / `vm-locked` / `vm-expired` 各自不同的文案与操作按钮（不再显示笼统「操作失败」）。
- 实例列表：orphan 行显示「已回收停止，可恢复/删除」，带剩余保留时间；`list_instances` 的 binding 摘要同源。
- i18n：直接使用 `binding.*` 新键（删除 `owner.*` 旧键，无兼容层）。

## 8. 不变量与竞态

- 不变量 I1：同一实例至多一个 Binding；I2：同一会话至多一个 `session` Binding；I3：`locked` ⇒ 存在 Binding；I4：Binding 的 `ownerId` 非空且合法。
- 心跳：每个 async 工具调用/面板操作触发 `touch(binding)`（本地更新，不跑网络）。
- reaper（已有 interval）：清理过期 Binding；`orphan` 实例停止；remote 会话断开。
- 插件 reload：恢复后先跑一次 `expire()`，再对外服务。
- 并发：所有 Binding 变更走同一个 `mutate(fn)` 串行队列（Promise 链），避免 claim/release 交错。
- 与 VM 状态机解耦：Binding 只决定「谁能操作」，ready/starting/error 仍由 `AndroidVm` 负责；`vm-bound` 错误不消耗 120s 等待。

## 9. 测试与验收

- 单元：新增 `spike/bindings-test.mjs`（≥40 checks）：单实例单绑定、会话唯一绑定、TTL 过期、锁（只拦写）、接管、persist/restore、迁移、并发 claim、orphan 2h 回收、`x-apk-vm-session` 身份。
- 集成：改写 `spike/instances-smoke.mjs` owner 用例；`spike/ownership-test.mjs` 删除（旧 API 已移除）。
- 实机场景（与截图对应）：
  1. 会话 A 绑定 default；会话 B 调用 `apk_vm info` → 得到 `vm-bound`（不是 120s 超时），面板显示 B 的「接管」按钮；
  2. 面板点「接管」→ 200，A 的下一次调用得到 `vm-bound`，Activity 记录 takeover（含双方 label）；
  3. 锁定 → 面板/工具 mutating 均 `vm-locked`，只读可；管理员也无法 force；
  4. extra 实例绑定到期 → orphan（2h）→ 清理，`list_instances` 不再出现幽灵 owner；
  5. 插件重载 → 绑定恢复，VM 保持 ready 或按需冷启动。
- 全量：`npm run check`、`npm test`、`privacy-scan --untracked` 全绿；`/apk-vm/settings` 与 hot settings 不回退。

## 10. 分阶段实施

1. ~~RFC 评审~~（已通过，本文档即决定记录）。
2. `lib/bindings.js` + 迁移 + 单元测试（不改调用方）。
3. 重写 `lib/instances.js` 调度层；`index.js` 路由/工具切到 v2（旧接口删除）。
4. client owner 卡与错误条重写；i18n `binding.*`。
5. 实机场景验收 → 0.15.0 发布（commit/tag/npm/release，发布说明标注 breaking change + 迁移指南）。
6. 删除 dead code（`vm-ownership.js`、`http-owner.js`、旧 scope 分支、旧工具 action）。

## 11. 风险

| 风险 | 缓解 |
| --- | --- |
| 直接删除旧 API 破坏外部调用方 | 0.15.0 发布说明写清 breaking change 与迁移对照表；面板/插件内部先全部切换；README.zh-CN 同步更新 |
| 迁移丢租约导致旧会话失权 | 迁移只转未过期项；`reservedUntil` 项按过期处理并写迁移日志；保留 `.migrated-v1` 供人工恢复 |
| 面板改动大引发 UI 回归 | 用 `binding.*` 全新键，ui-smoke 断言新键完整；面板验收走 5 个实机场景 |
| 重构期间打断正在用的 VM | 分支开发 + 本机 profile 只在验收阶段安装 v2；可回退到 0.14.2（需重新认领） |
| 绑定状态与 VM 状态不一致 | 单写者队列 + expire-on-read + 恢复时先 expire；`instances-smoke` 覆盖 |

## 12. 评审决定（2026-11-29）

| # | 问题 | 决定 |
| --- | --- | --- |
| 1 | extra orphan 保留期 | **默认 2 小时**（`orphanTtlMs` 可配置；面板可恢复/立即回收） |
| 2 | 无会话脚本/CI 身份 | **允许** `x-apk-vm-session: ci-<pid>` |
| 3 | 旧 API 兼容层 | **0.15.0 直接删除**（无兼容映射；发布说明写迁移指南） |
| 4 | default 是否允许 session 独占 | **允许**（默认 VM 可被一个会话独占 30 分钟，其他会话 `vm-bound` 可接管） |
| 5 | 锁是否阻止只读 | **只拦 mutating**（截图/状态/列表放行） |
| 6 | RFC 提交 | **提交**（`docs: RFC 0.15 binding model`） |
