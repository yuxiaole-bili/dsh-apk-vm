# APK 虚拟机（中文完整说明）

> 一个 DeepSeek Harness 插件：在侧边栏里运行**本地、rooted、开源的 Android 14 虚拟机**，安装 APK、以最高 **60 fps 的 H.264 视频**预览画面，并让 Agent 通过 `apk_vm` 工具直接操作 Android。

- 英文 README：[README.md](README.md)
- 英文/中文更新日志：[CHANGELOG.md](CHANGELOG.md) / [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md)
- Agent 操作手册：[docs/AGENTS.md](docs/AGENTS.md)
- 隐私说明：[docs/PRIVACY.md](docs/PRIVACY.md)

> 提示：本文档是额外提供的中文说明，内容与英文 README 对齐；具体细节以代码与英文 README 为准。

---

## 一、能力概览

| 能力 | 说明 |
| --- | --- |
| 本地 Android 虚拟机 | 官方 Android 14 x86_64（`default`）镜像，`userdebug`/`adb root`，真实设备行为 |
| 最高 60 fps 预览 | 内置 scrcpy-server + H.264/WebCodecs 流，面板随开随用 |
| APK 安装与启动 | 面板上传/拖拽/路径安装，安装后自动启动；记住已装应用，重装后自动恢复 |
| Agent 自动化 | 全局 `apk_vm` 工具（60+ 动作）+ HTTP API：UI 树、点击、输入、WebView/CDP、等待与断言 |
| 多实例 | 每对话/项目可独占一台；默认上限 3 台（内存守卫，8 GB 机器自动降到 1 台） |
| 共享常驻 VM | 默认共享 VM 永不释放/删除，空闲自动挂起，按需恢复 |
| 绑定与操作锁 | 会话绑定持久化、默认 VM 共享直到被绑定、孤儿 2 小时回收；可选硬锁阻止其他 Agent/用户操作 |
| ARM 转译 | 可选 Google APIs 镜像自带 `libndk_translation`，可直接安装 ARM-only APK |
| 远端虚拟机 | 通过 SSH 端口转发把远端 Linux/Windows 上的 emulator 当成一台实例用 |
| 可观测 | Agent 活动日志（含截图）、即时 / 真实日志、UI 检查、性能概览、崩溃转储定位 |
| 存储管理 | 一键统计/清理临时文件、快照、孤儿 AVD、损坏快照与崩溃转储 |
| 零依赖 | 运行时无第三方 npm 依赖；随包附 scrcpy-server |

---

## 二、安装

### 在 DeepSeek Harness 中安装（推荐）

在 DSH 插件面板（插件 → 安装）中搜索 `dsh-apk-vm` 并安装，或在插件市场页面按提示安装。

命令行等价方式：

```bash
dsh plugin --profile web add dsh-apk-vm
```

DSH Desktop 的 `desktop` profile 也可以通过插件页的 **添加 / 安装本地 bundle** 安装同一个包。安装后在左侧出现 **APK 虚拟机** 入口。

### 运行环境

| 平台 | 状态 | 说明 |
| --- | --- | --- |
| Windows 10/11 x64 | 已验证 | 需要 AEHD（推荐）或 WHPX 硬件加速；WHPX 与 Hyper-V 冲突时用 AEHD |
| Linux x86_64（KVM） | 已验证（headless） | 需要 `/dev/kvm`；可配合 SwiftShader 无头运行 |
| macOS | 未做真机验证 | 仅 SDK 探测/CI 覆盖；Apple Silicon 可尝试 arm64 镜像，但建议用「远端虚拟机」能力 |

首次运行插件会自动完成环境准备（`autoSetup`）：

1. 下载 JDK 17（Temurin，Google 不可达时切换国内 TUNA 镜像）
2. 下载 Android SDK `cmdline-tools`、`platform-tools`、`emulator`
3. 下载 Android 14 系统镜像并创建 AVD `dsh_apk`
4. 启动 VM 并自助检查 root/调试工具

网络较慢时可以在设置里改用镜像或预置 `jdkRoot` / `sdkRoot` / `systemImage`。

---

## 三、快速开始

1. 打开左侧 **APK 虚拟机** 页面。
2. 首次启动等待自动配置完成（状态卡显示进度；约 1–5 分钟，取决于网络）。
3. 点 **启动虚拟机**，约 6 秒（快照启动）或 20–30 秒（冷启动）后变为 **已就绪**。
4. 在 **APK 文件** 卡里选择/上传 APK → **安装并启动**。
5. 在右侧设备画面或控制栏中操作；Agent 也可以直接调用 `apk_vm` 工具。

命令行的最小验证（在 DSH 主机上）：

```bash
# 查看状态（端口为 DSH 面板端口）
curl http://127.0.0.1:53982/apk-vm/state
# 安装并启动 APK
curl -X POST http://127.0.0.1:53982/apk-vm/vm \
  -H 'content-type: application/json' \
  -d '{"action":"install","path":"D:/work/app.apk"}'
```

---

## 四、面板说明

左侧主卡：

- **环境**：SDK / JDK / 硬件加速 / 系统镜像 / AVD 检查结果，可切换 AVD、选择主机的 adb 设备。
- **APK 文件**：扫描到的 APK 列表；支持上传、按路径安装、重新扫描。
- **虚拟机实例**：实例列表、状态、所有者、实例上限；支持新建、改名、停止、销毁（销毁需二次确认）。
- **虚拟机使用**：显示当前租约所有者与范围；认领/释放/接管/锁定/解锁。
- **操作录制 / 应用操作 SKILL**：录制一次 UI 操作并回放。
- **网络**：HTTP 代理、DNS、hosts、端口转发诊断。
- **存储**：AVD/快照/临时文件占用与一键清理。
- **详情 / 远程 VM（SSH）**：主机信息、远端配置。
- **摄像头与麦克风**：虚拟摄像头海报与虚拟麦克风配置。
- **已安装应用**：列出 guest 内已安装的包。
- **ROOT 调试**：shell、日志、剪贴板、属性、授权、UI 树、性能、录屏、帧率/分辨率。

中间设备区：H.264 画面 + 控制栏（返回 / 主页 / 多任务 / 电源 / 截图 / 旋转 / 检查 UI / 文本输入）。

右侧面板：**活动记录**（Agent 与用户操作时间线，可按来源/实例/动作过滤）与 **ROOT 调试**（宽屏三栏模式默认展开）。

---

## 五、配置

配置有两种修改方式：

1. **插件设置页（推荐）**：DSH 插件页 → APK 虚拟机 → 设置区。
2. **配置文件**：`<profile>/cordis.patch.yml` 中该插件的 `config` 段，改完重载插件。

常用配置项：

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `autoSetup` | `true` | 首次运行自动下载/配置 JDK、SDK、镜像、AVD |
| `autoStart` | `true` | 首次使用/面板打开时自动启动 VM |
| `prewarm` | `false` | 后台预热实例（更快，但多占内存） |
| `frameFps` | `2` | 设备帧率上限（H.264 编码帧率，最高 60） |
| `maxInstances` | `3` | 本机最多同时运行的 VM 数 |
| `memoryGuard` | `true` | 按主机内存限制可运行的 VM 数 |
| `hostReserveMb` | `4096` | 为宿主系统保留的内存 |
| `estimatedVmMb` | `3072` | 每台 VM 的估算占用 |
| `vmPreset` | `standard` | `lite` 用 1 GB / 2 vCPU / SwiftShader / 720p |
| `memoryPressureReap` | `true` | 内存紧张时回收最久未用的空闲实例 |
| `sharedResident` | `true` | 默认共享 VM 常驻（不释放/不删除） |
| `sharedSuspendAfterMs` | `300000` | 共享 VM 空闲多久后挂起为快照 |
| `sharedStopAfterMs` | `3600000` | 挂起后再空闲多久标记为 stopped |
| `lockEnforcement` | `all` | 操作锁强度：`all` / `agents` / `off` |
| `lockControl` | `all` | `user` 时只有面板/用户能加解锁 |
| `operatorEnabled` | `true` | 注册 `vm_operator` 工具与 `apk-vm-operator` 预设；设 `false` 则隐藏委派、只用 `apk_vm`（需重启） |
| `operatorInheritBinding` | `true` | 操作子代理沿用**父会话**的 VM 绑定（子会话不自己申领）；热更新 |
| `operatorMaxConcurrent` | `1` | 每个会话同时进行中的 `vm_operator` 委派数上限（1–8），超出返回 `EOPERATOR_BUSY`；热更新 |
| `operatorPreset` | `apk-vm-operator` | 高级：`vm_operator` 启动的 agent preset id（除非你提供了自己的 preset 行，否则别改） |
| `operatorToolName` | `vm_operator` | 高级：注册的委派工具名 |
| `armTranslation` | `false` | 使用 Google APIs 镜像，启用 ARM64 转译 |
| `avdRoot` | `%USERPROFILE%\.android\avd` | AVD 物理存放根目录；指向其他盘可避免多 GB 的 AVD 占用系统盘（已有 AVD 可移动后改 `.ini` 的 `path=`）。 |
| `dataPartitionMb` | `6144` | 新建 AVD 的 data 分区大小（MB，1024–16384）。模拟器会按该值创建完整大小的 `userdata-qemu.img`，调小可显著缩小新虚拟机体积；已有 AVD 需重置数据才生效。 |
| `sharedUserdataBase` | `false` | 仅 Windows：新建 AVD 使用写时复制的 `userdata-qemu.img.qcow2` 覆盖层，backing 为 `<avdRoot>\_shared\base.qcow2`（先用 `build-shared-base` 生成）。 |
| `quickBoot` | `true` | 是否保存 quick-boot 快照。设为 `false` 后不再保存快照：启动变慢（冷启动约 20–30 秒），但不再占用多 GB 的 `ram.img`/`ram.bin`。 |
| `systemImage` | 自动 | 指定系统镜像（覆盖 `armTranslation` 的选择） |
| `autoReinstall` | `true` | 记住已装 APK，重建实例后自动重装 |
| `setupRetries` | `3` | 自动配置失败重试次数 |
| `allowRemote` | `false` | 允许非 loopback 访问 `/apk-vm/*`（谨慎） |

修改配置时注意：

- 保存设置会**重启插件**（VM 会冷启动约 20–30 秒），面板会自动重连。
- 内存相关配置修改后对**新建**实例生效。
- `armTranslation` / `systemImage` 只影响**新建**的实例。

---

## 六、绑定与操作锁

每台运行中的 VM 至多有一个**绑定**：当前驱动它的 DSH 会话，或常驻默认 VM 的 `shared` 所有者。绑定持久化在 `<profile>/.apk-vm/bindings.json`，插件重启后恢复；旧的 `leases.json` 会自动迁移一次并改名为 `leases.json.migrated-v1`。

- **默认 VM 在未被绑定前是共享的**：任何会话都能用；第一个需要长期设备的会话绑定它 30 分钟（`bindTtlMs`，每次路由到该 VM 的 `apk_vm` 调用都会续期）。其他会话会收到 `409 vm-bound`，可另用实例或显式接管。
- **extra 实例创建即绑定**：绑定过期后成为 **orphan**（停止、保留 AVD 与快照），2 小时后（`orphanTtlMs`）回收；之前可被原所有者重新绑定，或被 takeover 收养。
- **只有三种冲突码**：`vm-bound`（被其他会话绑定，可显式接管）、`vm-locked`（硬锁）、`vm-expired`（绑定过期，重新绑定）。
- **工具**：`list_instances` / `create_instance` / `destroy_instance`，`owner_status`（绑定状态）/ `claim_vm`（绑定）/ `release_vm`（释放），`lock_vm` / `unlock_vm`。仅在明确接管时传 `ownerForce: true`（别名 `force: true`）；省略 `instance` 使用当前会话绑定的 VM。
- **HTTP**：`GET|POST /apk-vm/bindings`（动作 `bind`、`release`、`takeover`、`lock`、`unlock`），`/apk-vm/ownership` 是别名。客户端用 `x-apk-vm-session: <id>` 标识自己；loopback 客户端可带 `x-apk-vm-role: admin` 以本地用户身份操作。`/apk-vm/state` 与 `/apk-vm/instances` 返回绑定信息。
- **面板**：VM 卡显示当前绑定（共享 / 本会话 / 其他会话），提供「认领」「释放」「接管」；被他人锁定的 VM 控件只读。绑定、释放、接管、锁定都会记录到活动日志。

锁是绑定的一部分：`lock_vm` / `unlock_vm` 把当前绑定变为硬锁，其他 Agent 或面板的写操作返回 `409 vm-locked`，显式接管也无法突破；只有锁所有者（或本地管理员在面板中 force-unlock）可解锁，只读调用不受影响。`lockEnforcement` 可为 `all`（默认）、`agents`（只拦其他 Agent）或 `off`（仅标记）；`lockControl` 可为 `all` 或 `user`（只有面板能加/解锁）。

## 七、共享常驻 VM

默认实例是**常驻共享设备**：

- 永远不会被释放或删除（AVD 与快照保留）。
- 空闲 `sharedSuspendAfterMs`（默认 5 分钟）后，VM 挂起为快照（状态 `suspended`）。
- 再空闲 `sharedStopAfterMs`（默认 1 小时）后，状态变为 `stopped`（快照仍保留）。
- 下一次 `apk_vm` 调用 / 面板操作 / 视频客户端连接会重置空闲计时；启动时优先从快照恢复（约 6 秒）。
- 其他对话进入共享 VM 时会重置回桌面，避免继承他人的前台应用。

需要长期稳定环境（登录态、安装的应用）时，用 `claim_vm` 绑定默认 VM，或 `create_instance` 新建隔离实例。

---

## 八、ARM 转译

默认 AOSP 镜像只有 `x86_64` ABI。开启 `armTranslation: true` 后，新建的 VM 使用 **Android 14 Google APIs x86_64 镜像**：

- 该镜像自带 Google `libndk_translation.so` 原生转译层；
- guest 会报告 `abilist = x86_64,arm64-v8a`；
- 只有 `arm64-v8a` 原生库的 APK 可以安装与运行。

相关字段：

- `apk_vm info` 返回：`abi`、`abilist`、`nativeBridge`、`armTranslation`
- `GET /apk-vm/state` 返回：`armTranslation.{enabled,systemImage,guestArmTranslation,abilist,nativeBridge}`

首次启用需要下载约 1.3 GB 镜像。安装不匹配 ABI 的 APK 会失败并提示 `INSTALL_FAILED_NO_MATCHING_ABIS`，同时给出启用 `armTranslation` 的建议。

> 注意：`armTranslation` 只对**新建的实例**生效；已有实例仍使用旧镜像。

---

## 九、更新检查与插件设置页

- **更新检查**：APK 虚拟机页面顶部会检查 npm 最新版本；有新版本时显示「新版本 vX 已发布」，并提供 **前往更新** / **插件设置** 按钮（跳转 DSH 插件页）。
- 接口：`GET /apk-vm/version`（1 小时缓存，npmjs 优先、npmmirror 回退）。
- **插件设置页**：DSH 插件页 → APK 虚拟机 → 设置区，可编辑运行设置（见「配置」）；保存写入 `<dataDir>/.apk-vm/plugin-settings.json`，其中热设置（autoStart、frameFps、memoryGuard 等）即时生效，其余在插件重载后生效。
- 接口：`GET /apk-vm/settings`（当前值与可编辑性）、`POST /apk-vm/settings`（校验后写回）。

---

## 十、Agent 使用（apk_vm）

所有 DSH Agent 都可以调用 `apk_vm` 工具。推荐流程：

1. `{ "action": "info" }` —— 只有 `ready` 才操作；首次调用会返回一次操作手册（`docs/AGENTS.md`）。
2. `{ "action": "ui_dump" }` / `find_ui` / `assert_text` —— 先定位控件。
3. `tap_text` / `tap_selector`（WebView DOM）—— 优先语义定位，避免盲点坐标。
4. `wait_for` 等待条件，`assert_text` 校验，`screenshot`/`record` 留证。
5. 需要指定实例时传 `instance`；不要静默抢占其他会话的租约。

坐标规则：

- 截图是**设备像素**（如 720×1280），WebView 视口是 **CSS 像素**（如 360×640，dpr=2）。
- `tap`/`swipe` 用设备像素；CSS 坐标用 `tap_css`（自动套用 `dpr` 与偏移）。
- 优先级：`tap_selector` > `tap_text`/`find_ui` > `tap_css` > 原始 `tap`。

安全边界：guest 是 rooted `userdebug` 镜像，把它当作「用户拥有的 rooted 设备」；不要在里面输入真实凭据或隐私数据。

### 委派给 VM 操作子代理（`vm_operator`）

除了主会话直接调 `apk_vm`，也可以把 Android 操作**委派**给专用的操作子代理：主会话只写清需求，操作子代理在自己的上下文里规划、执行 `apk_vm` 步骤，并回传一份简短的结构化报告。主上下文只保留任务、委派记录与最终报告，不保留几十张截图、UI dump 和试错过程。

```jsonc
{ "task": "在默认 VM 上安装 D:/work/app-debug.apk，用 qa_team 登录，确认首页 tab 显示 首页，并报告你核对过的确切文本。" }
```

- **工具**：`vm_operator` 与 `apk_vm` 一起注册（`operatorToolName` 可改）。参数：`task`（必填，自包含的需求）、可选 `instance`（目标 VM 提示）、可选 `model` / `provider` / `reasoning_effort`（单次模型覆盖，路由会按子代理 allow-list 校验）与 `name`（操作员标签）。它**立即返回** `{ kind: "activation", name, childId, preset, provider, label }`；操作员的报告会以普通子代理完成通知送达。
- **预设**：`apk-vm-operator` 是 `cordis.patch.yml` 中插入的 `@deepseek-ai/dsh-agent-preset`（行 id `preset-apk-vm-operator`，order 20）：带专门的操作员系统提示词（目标 → 观察 → 操作 → 验证 → 报告，回执格式 `STATUS / DID / EVIDENCE / NOT_DONE / NEXT`）、受限工具集（`tool-registry-native` `allow: [apk_vm]`，只允许 `apk_vm`）以及标准压缩插件。提示词只在 `lib/vm-operator.js` 定义一次；`scripts/sync-operator-preset.mjs` 负责生成 `cordis.patch.yml` 里的预设块（`--check` 在漂移时报错）。
- **绑定继承**：`operatorInheritBinding` 默认开启时，带 `apk-vm-operator` 预设的子代理会沿 `parentSession` 链回溯到主会话，因此操作员里的 `apk_vm` 操作的是**父会话的 VM**（租约、锁、活动记录归属都一致，并带 `operatorFor: <子会话 id>`）。普通子代理**不会**继承，仍会收到 `vm-bound`。设 `operatorInheritBinding: false` 可让操作员使用自己的隔离绑定。
- **并发**：每个所有者同时最多 `operatorMaxConcurrent`（默认 1）个委派；再发返回 `EOPERATOR_BUSY`。操作员不能递归调用 `vm_operator`。`operatorEnabled: false` 会隐藏工具（需重启）。
- **要求**：`vm_operator` 依赖 DSH 子代理运行时（`ctx.subagents` 的 `spawn` provider）与 agent preset，需要 DSH **0.4.0-rc.1+**；旧版会返回清晰错误，`apk_vm` 直连照常可用。
- **回退**：直连 `apk_vm` 仍然可用；操作员是可选的省上下文优化，不是唯一入口。设计与开放问题见 [docs/DESIGN-vm-operator-subagent.md](docs/DESIGN-vm-operator-subagent.md)。

### 0.18.1 委派交付协议（长任务）

按 2027-01-01 的 VM 操作员使用反馈，给 `vm_operator` 增加了可选参数（已有调用不变）：

- **产物直达工作区**：`artifactDir`（工作区相对路径；会话有工作区时默认 `.apk-vm/operator/<stamp>-<label>`）会在委派前创建并写进操作员 brief。截图用 `screenshot {saveTo}`，文本报告用宿主专用 `save_artifact {saveTo, content}`，结束前 `artifact_manifest {dir}` 生成 `manifest.json`（每文件 `path / bytes / sha256`）。返回结果带 `artifactDir`，报告里的文件名必须与落盘文件完全一致。
- **阶段进度与纠偏**：`apk_vm {action: "operator_progress", summary, phase?, done?, total?}`（宿主专用，仅操作员会话）通过 `ctx.subagents.sendMessage` 给父会话发 `[vm_operator progress] 3/5 (60%) · audit — …`；主代理可用内置 `send_message` 给正在运行的操作员纠偏。
- **参考附件与必测清单**：`attachments`（工作区/允许根目录/temp 路径，≤20）：文本文档内联进 brief（单文件 12k、总 30k 字符上限），图片复制到 `<artifactDir>/attachments/` 并给出 temp 路径供 `push`；`checklist`（≤30 项）要求操作员在 `CHECKLIST:` 段逐项回答（covered / partially / blocked + 证据），blocked 项置顶 `BLOCKED:`。
- **宿主专用动作**：`save_artifact`、`artifact_manifest`、`operator_progress` 不解析 VM handle、不占绑定，VM 未就绪也可用。

### 0.18.0 反馈优化：结果对象、证据文件与 DOM 等待

按 2027-01-01 YuAgent 使用反馈修正了界面细节，并补齐了验证时的常用接口：

- `tap_selector`、`webview` 的 `click` / `wait_for` / `insert_text` 现在返回**对象**（不再是布尔值）：`{ ok, selector, tag, text, x, y, rect, viewport, method }`，不会再触发 DSH 的 `"value.result" must be an object` 校验错误；找不到选择器/超时是正常工具错误（`CDP_SELECTOR_NOT_FOUND` / `CDP_SELECTOR_TIMEOUT`）。
- `webview list` 返回 `targets: [{ index, targetId, title, url, type }]`；`webviewTarget` 字符串既可匹配 `targetId`，也可匹配标题/网址的唯一子串（如 `"YuAgent"`）。
- `webview eval` 摘要默认最多 4000 字符（`maxChars`，0 表示不限）；超长或传了 `saveTo` 时，完整 JSON 保存为文件并在 `resultPath` 返回，同时给出 `truncated` 与 `totalChars`。函数无法跨 CDP 传输，需用 IIFE 求值。
- `wait_for` 新增 WebView DOM 条件：`testid`、`selector`（穿透 open shadow root）与 `predicate`（返回 truthy 的 JS 表达式）；点击/手势动作支持 `settleMs`（0–5000）。
- `screenshot` 支持 `saveTo` 与 `hideKeyboard: true`，返回 `path` + `savedTo` + `sha256`；`pull` 支持 `dest`/`saveTo` 写入工作区（自动建目录）；`logcat` 支持 `tag` / `keyword` / `regex` / `saveTo`；新增 `hide_keyboard` 动作；`info` 增补 `viewport: { cssW, cssH, dpr, deviceW, deviceH }` 与 `keyboard: { visible }`。

---

## 十一、HTTP API 摘要

默认只监听 loopback，与 DSH 面板同源。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/apk-vm/state` | VM 状态、安装信息、共享/内存/锁策略、活动设置 |
| GET | `/apk-vm/instances` | 实例列表（含绑定、状态、序列号） |
| GET | `/apk-vm/instances/:id/state` | 单实例状态与日志尾部 |
| GET | `/apk-vm/instances/:id/frame` | 单帧截图（PNG） |
| WS | `/apk-vm/instances/:id/ws` | H.264/PNG 视频流 |
| POST | `/apk-vm/vm` | 默认实例动作：`start` / `stop` / `install` / `screenshot` 等 |
| POST | `/apk-vm/instances` | 新建实例（可 `start:true`） |
| POST | `/apk-vm/instances/:id/vm` | 实例动作（start/stop/restart/destroy 需 `?confirm=1`） |
| GET/POST | `/apk-vm/bindings` | 绑定查询 / bind / release / takeover / lock / unlock（`/apk-vm/ownership` 为别名） |
| POST | `/apk-vm/storage` | 存储报告与清理（破坏性动作需 `confirm:true`） |
| GET | `/apk-vm/version` | 检查 npm 最新版本 |
| GET/POST | `/apk-vm/settings` | 插件设置读取/保存 |
| GET | `/apk-vm/guide` | Agent 操作手册 Markdown |
| GET | `/apk-vm/activity` | Agent/用户活动日志 |

---

## 十二、存储管理

占用主要来自 AVD：

- 每个 AVD 的 `userdata-qemu.img` 约 6 GB；
- 快照 `ram.img` 约 2.5 GB；
- 退出保存的快照 `ram.bin` 约 2.5 GB；
- 旧实例的 AVD、损坏快照备份 `*.corrupt-*`、崩溃转储会累积。

面板「存储」卡会显示可回收空间；命令行示例：

```bash
# 查看占用
curl -X POST http://127.0.0.1:53982/apk-vm/storage -d '{"action":"report"}'
# 清理孤儿 AVD（确认后执行）
curl -X POST http://127.0.0.1:53982/apk-vm/storage \
  -d '{"action":"clean","target":"orphan-avds","confirm":true}'
```

可清理类型：`temp`、`snapshots`、`orphan-avds`、`corrupt-snapshots`、`crash-dumps`；后四类需要 `confirm:true`；另有可逆的 `compress-avd`/`decompress-avd`（Windows/NTFS）。

---

### AVD 文件夹压缩（Windows/NTFS）

Windows 上可用 `compact.exe` 就地压缩 AVD 目录，操作透明且可逆：模拟器继续使用同样的文件，
启动速度与 guest 数据不受影响，磁盘占用通常可降至原来的 1/2 到 1/4。可在面板存储卡片或通过 API 触发：

```bash
curl -X POST http://127.0.0.1:59480/apk-vm/storage -H "content-type: application/json" -d '{"action":"compress-avd"}'
curl -X POST http://127.0.0.1:59480/apk-vm/storage -H "content-type: application/json" -d '{"action":"decompress-avd"}'
```

响应包含 `storedBefore`、`storedAfter`、`savedBytes` 与 `ratio`。Linux/macOS 上返回 `supported: false`，
请改用文件系统级压缩（btrfs/zfs/APFS）。`apk_vm` 工具中对应 `clean_storage` 的 `compress-avd`/`decompress-avd`。

### 压缩 userdata 覆盖层

可写的 `userdata-qemu.img.qcow2` 覆盖层会随 guest 写入而膨胀，guest 内删文件不会自动回收。`POST /apk-vm/storage` 传 `{"action":"compact-userdata","confirm":true}` 会用 `qemu-img convert` 重写覆盖层（保留 raw backing 镜像），通常回收 10–20%。需先停止 VM；旧覆盖层会保留为 `userdata-qemu.img.qcow2.bak-<时间戳>`（只保留最新一份）。工具中对应 `clean_storage` 的 `storageAction: "compact-userdata"` + `confirm: true`。
另可加 `"compress": true` 让 `qemu-img convert -c` 写入 zlib 压缩簇；Android 镜像大部分是稀疏零簇，额外收益通常不到 1%。

### 共享 userdata 基座（仅 Windows）

新建每台额外虚拟机都会复制整块 6GB data 镜像。Windows 主机可以保留一份写时复制基座，给每个新 AVD 一个很小的覆盖层：

1. 停止要作为基座的虚拟机（默认 `default`）。
2. `POST /apk-vm/storage`：`{"action":"build-shared-base","confirm":true,"instance":"default"}`，从停止 AVD 的 `userdata-qemu.img` 生成 `<avdRoot>\_shared\base.qcow2`。
3. 在插件配置/设置页打开 `sharedUserdataBase: true` 并重载插件。之后新建的 AVD 使用空 `userdata-qemu.img.qcow2` 覆盖层，backing 指向 `..\_shared\base.qcow2`，每实例只存增量。
4. 需要让所有实例继承新装应用时，重新生成基座。

工具等价：`clean_storage` + `storageAction: "build-shared-base"` + `confirm: true`（需 Windows 与 emulator 目录的 qemu-img）。



## 十三、常见问题

| 现象 | 处理 |
| --- | --- |
| 环境卡显示缺少 SDK/JDK/镜像 | 等待自动配置或用「详情」中的路径手动配置 |
| 启动很慢或提示缺少硬件加速 | Windows 启用 AEHD（或 WHPX）；Linux 确认 `/dev/kvm` 权限 |
| 面板提示「正在连接虚拟机服务」 | 点「刷新」；VM 可能在冷启动，等 20–30 秒 |
| `vm-bound` / 被他人绑定 | `owner_status` 查看；`release_vm` 释放，或显式 `ownerForce`/面板「接管」 |
| `vm-expired` / 绑定已过期 | 重新调用 `claim_vm` 绑定；孤儿实例会被自动回收 |
| `vm-locked` | 被所有者锁定；请所有者解锁，或本地面板管理员强制解锁 |
| 快照损坏/VM 反复崩溃 | 插件会自动隔离快照并冷启动重试；仍失败时销毁实例后重建 |
| 截图超时 | guest 可能无响应，`stop` + `start`；插件已内置有界等待与错误码 |
| 存储占用过大 | 用「存储」卡清理孤儿 AVD / 损坏快照 / 崩溃转储 |
| 更新提示不出现 | 当前已是最新版本时不会提示 |
| 安装 APK 报 ABI 不匹配 | 开启 `armTranslation: true` 后新建实例 |
| 保存设置后 VM 重启 | 预期行为：插件重启后 VM 冷启动约 20–30 秒 |

---

## 十四、兼容性与限制

- DSH 版本：`>= 0.2.1-rc.3 || >= 0.2.2-rc.1 || >= 0.3.0-rc.4 || >= 0.4.0-rc.1 || >= 0.4.0-rc.2`（已在本机 DSH Desktop 0.4.0-rc.2 验证；旧版 0.2.1-rc.3 / 0.2.2-rc.3 / 0.3.0-rc.4 / 0.4.0-rc.1 亦曾验证）。
- **DSH 0.4.0-rc.1 / 0.4.0-rc.2**：0.4 的升级指南影响的是其他插件接口；本插件使用的静态客户端 bundle、槽位以及 `tools` / `webServer` / `sessions` / `workingDirectory` 接口仍兼容。0.17.0 新增可选的 `vm_operator` 子代理（0.4 线的 agent preset + 子代理运行时），并在 0.4.0-rc.2 上复核。
- **DSH 0.3.0 路由鉴权**：0.3.0 起 WebServer 路由默认要求已登录 peer，本插件的 `/apk-vm/*` HTTP 路由与 WebSocket 升级显式声明 `auth: 'anonymous'`，本地脚本、CI 与同源面板可继续调用；插件自身的 loopback 与 Host/Origin 校验保持不变。
- Windows 需要 AEHD/WHPX；Linux 需要 KVM；macOS 未做真机验证。
- 每台本地 VM 约 2–3 GB 内存；默认最多 3 台（内存不足时自动降级）。
- 显示链路依赖 scrcpy（H.264/PNG），必须在宿主能运行 emulator 的情况下使用。
- 远端 VM 依赖 SSH、adb 与远程主机可访问性；远端需要自行安装 Android SDK/emulator。
- 无遥测：仅在你显式配置 SDK 下载镜像、远端 SSH 或网络代理时才产生相应网络请求。
- 不要将真实凭据输入 guest；guest 是 root/debuggable 镜像。

---

## 十五、许可证

Apache-2.0。见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。

---

## 十六、反馈与问题报告

遇到 bug 或有建议？请到 <https://github.com/yuxiaole-bili/dsh-apk-vm/issues/new/choose> 提交 issue —— 面板标题栏的 **反馈** 按钮和页脚链接都会打开这个页面。为便于排查，请附上：

- `dsh-apk-vm` 版本（`GET /apk-vm/version`，或面板标题旁的版本徽标）与 DSH 版本；
- `GET /apk-vm/setup`（环境卡片：SDK / AVD / 硬件加速状态）与 `GET /apk-vm/state`（路径等个人信息请打码）；
- 面板「活动记录」或 `apk_vm` 工具报错的相关行。

模板：[bug 报告](.github/ISSUE_TEMPLATE/bug_report.yml)、[功能请求](.github/ISSUE_TEMPLATE/feature_request.yml)；安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 十七、持续适配新版 DSH（定期巡检）

DSH 插件 API 迭代较快。本版本已针对 DSH Desktop `0.4.0-rc.2` 验证；兼容范围写在 `package.json` 的 `engines.dsh` 与 `dsh.compatibility.dshReleases` 中。插件按**每周**节奏重新核对新版 DSH：更新 DSH → 阅读应用自带的升级指南（`<DSH 安装目录>/docs/upgrade-guides/`）→ 核对本插件用到的静态 bundle、`plugins.bundle.config` 槽位、`main` / `sidebar.panellist` 槽位、host `webServer` / `tools` 服务，以及 `vm_operator` 用到的子代理运行时 / agent preset / `tool-registry-native` → 运行 `npm run check && npm test` → 修复并发布补丁版本。

你也可以在 DSH 里配置同样的定期任务：新建每周（例如周一 10:00）的计划任务，提示 agent 对比已安装 DSH 版本与本插件 `engines.dsh`、阅读 DSH 升级指南并运行测试，再决定修复或上报。
