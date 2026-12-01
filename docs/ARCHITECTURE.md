# 架构说明 · 2D 窗口桌宠

> 一句话：把一张插画变成桌面上的透明角色窗口，并把它的一切控制（启动、大小、层级、形象）收进 DSH 侧边栏的一个面板里。

---

## 一、它是怎么串起来的

```
    用户的一张 PNG
          │
          ▼
┌──────────────────────┐      ┌────────────────────────┐
│ DSH 插件面板 (client) │─────▶│ 宿主 (index.js)         │
│ 上传 / 设置 / 启动    │ HTTP │ 校验 → 测量 → 建图层    │
└──────────────────────┘      │ → 打包 .mavatar         │
          ▲                   └───────────┬────────────┘
          │ 状态/设置                     │ spawn(electron.exe)
          │                               ▼
┌─────────┴────────────┐      ┌────────────────────────┐
│ settings.json        │◀────▶│ 桌宠外壳 (pet/main.js)  │
│ 唯一的设置真源        │ 监听  │ 透明窗口 + 页面服务      │
└──────────────────────┘      └───────────┬────────────┘
                                          │ http://127.0.0.1:<随机端口>
                                          ▼
                              ┌────────────────────────┐
                              │ pet.html + pet.js       │
                              │ mesh-avatar 运行时       │
                              │ 渲染 .mavatar           │
                              └────────────────────────┘
```

四个边界很清晰：

| 层 | 进程 | 职责 | 挂了会怎样 |
|---|---|---|---|
| 面板 | 浏览器（DSH 页面） | 只发命令、只展示 | 桌宠继续跑 |
| 宿主 | DSH Host（Node） | 建形象、起停进程、读写设置 | 桌宠继续跑，面板报错 |
| 外壳 | Electron | 窗口、吸附、跟随、托盘、静态服务 | 形象消失，进程需重启 |
| 渲染 | 外壳内的页面 | 画角色、做口型 | 窗口变空，外壳仍在 |

---

## 二、为什么"形象项目和形象来源"被折叠了

它们来自更早的设计：那时桌宠运行时要从 `mesh-avatar-studio` 仓库的 `built/` 读一堆 PNG，所以面板必须知道**仓库路径**和**项目名**。

现在运行时不再依赖仓库（见第三节），于是：

- **形象项目** = 真正的用户界面：列出可用形象，点「启动」切换到它
- **形象来源（仓库/Electron/Node 路径）** = 只在"从新图做形象"时才有意义，因此收进「高级」折叠区，自动发现失败时才需要展开

面板现在的卡片顺序：`启动/停止` → `默认大小` → `行为(两个开关)` → `用自己的图做桌宠` → `形象项目` → `高级` → `图片要求` → `日志路径`

---

## 三、运行时不依赖仓库

这是 2.2.0 起的关键变化。形象打包成**单个** `.mavatar`：

```
projects/<名>.mavatar    ← tools/pack-avatar.mjs 产出（含 rig、图层、来源图）
pet/page/pet.js         ← tools/build-page.mjs 打包的渲染器（含 mesh-avatar 运行时）
pet/page/pet.html       ← 页面外壳
```

`pet/main.js` 内置一个 40 行静态服务器（`127.0.0.1` 随机端口）把这三样发给渲染进程；渲染页通过
`?avatar=/avatar.mavatar` 走 `loadMeshAvatar(url)`，**不需要 vite、不需要 Python、不需要仓库**。

> 结果：形象建好后仓库可以整个删掉，桌宠照常启动。

---

## 四、自动绑定（上传一张图 → 可用形象）

`pet/auto_rig.py` 只用 PIL + numpy，不依赖任何外部 AI：

| 步骤 | 方法 |
|---|---|
| 定脸 | 皮肤色像素按行/列投影，取最密的一段（不是外接框） |
| 定眼 | 脸框内（向上扩 22%）找深色连通域，按面积比 + 中心对称 + 尺寸配对打分 |
| 定嘴 | 脸框下部、靠近中线的偏红连通域 |
| 定头肩 | alpha 剪影顶部算头椭圆，82% 高度处行宽算肩 |

产出 `rig.draft.json`，交给仓库的 `tools/build-layers.py` 生成图层，再打包 `.mavatar`。
精度参照：在 `sakura` 上与手工描点对比，嘴中心误差 < 2 px，眼中心 20–40 px（开口按 1.3/1.15 放大补偿）。

---

## 五、吸附与跟随

### 候选点
只有两处：**目标窗口上沿** 与 **目标窗口下沿**，外加工作区底边（任务栏）。
被吸附的边永远是形象的**底边**；水平方向自由。

### 磁吸
- 24 px 内吸住，拉开 80 px 才释放（迟滞，防抖）
- 吸附后松手 → 进入跟随

### 跟随
外部 PowerShell 助手（`pet/windows.ps1`）每 55 ms 上报目标窗口矩形；主进程按**位移增量**移动桌宠：

| 目标变化 | 桌宠行为 |
|---|---|
| 平移 | 同步平移，保持吸附边对齐 |
| 变尺寸（最大化/全屏/改边框） | **X 不变，Y 贴新的吸附边** |
| 最小化 | 桌宠一起进任务栏；恢复时一起回来 |

---

## 六、层级（这块最容易搞错）

### 需求
- 未吸附：桌宠是"桌面最上方的桌宠"（置顶）
- 吸附后：与窗口**同一层级**，底部吸附时压在该窗口之上
- 之后新开的窗口比它们高一级 → 同时盖住两者

### 实现
```
applyLayerOrder()          ← 唯一决策点
├─ followTarget && sameLayer → setAlwaysOnTop(false)   // 进入普通层
└─ 其他                      → setAlwaysOnTop(true,'floating')  // 置顶
```

普通层里由助手每 55 ms 插序（`PlaceWith` / `PlaceBelow`）：

```powershell
# 底部吸附：插到目标窗口正上方
above = GetWindow(target, GW_HWNDPREV)
SetWindowPos(pet, above, ...)
# 顶部吸附：插到目标窗口正下方
SetWindowPos(pet, target, ...)
```

**为什么不用 topmost 实现"同层"**：topmost 会跳出窗口所在层级，压到之后打开的浏览器之上 —— 那是"置顶"，不是"同层"。实测 `SetWindowPos` 的相对插入有效且能保持（1.6 s 后仍在位）。

### 设置入口只允许一个状态
「同层」与「置顶」是**同一个设置的两个值**，所以菜单用 radio（互斥），面板用单个开关，
统一经 `setSameLayer(value, source)` 修改，避免出现两个勾同时成立。

---

## 七、口型（麦克风）

渲染页里 `getUserMedia → AnalyserNode → RMS`：

```
rms > 0.010 → smoothing，并保持 260 ms
avatar.setSpeaking(now < speakingUntil)
avatar.setVoiceLevel(smoothing)
```

注意：`motion.js` 把口型门控在 `setSpeaking(true)` 之后，只调 `setVoiceLevel()` 不会动。
音频不出本机，Electron 侧只放行 `media` 权限。

---

## 八、设置与状态

| 文件 | 位置 | 内容 |
|---|---|---|
| `settings.json` | 插件 `pet/` | repo / project / electron / node / height / sameLayer / mic |
| `pet-bounds.json` | `%APPDATA%\dsh-2d-desktop-pet\` | 窗口位置、尺寸、启动时恢复用 |
| `pet.log` | 同上 | 启动、层级决策、卡片位移、z 序失败等 |

**热更新**：桌宠每 1.5 s 读一次 `settings.json`，发现变化就就地应用（`sameLayer` / `mic` / `height`），
所以面板改设置不需要重启。反向也成立：桌宠自己的菜单/托盘改动会写回该文件。

---

## 九、依赖边界

| 在插件里（约 300 KB） | 复用机器上的 |
|---|---|
| 面板 UI、宿主服务、上传校验 | Electron 运行时（`~/.dsh/electron`） |
| `auto_rig.py`（测量） | `mesh-avatar-studio` 仓库（**仅建形象时需要**） |
| 桌宠外壳、页面服务、托盘 | Python + PIL/numpy/cv2（**仅建形象时需要**） |
| `pet/page/pet.js`（已含运行时） | 用户的 `.mavatar` |

---

## 十、已知限制

1. **自动测量**对正面、头肩出镜的图最准；侧脸、被遮挡、暗肤色会退化到按比例猜。
2. **新项目没有差分图**（闭眼/半睁），眨眼是引擎压扁眼球，观感不如带 sprites 的项目。
3. **跟随是轮询**（55 ms），快速拖动约有 0.1 s 滞后；停止后对齐。
4. **内眼角残留**：构建器在眼球贴图上留了一条 alpha≈210 的浅色楔形，放大 1000 px 以上可见。
5. **跨进程窗口所有权**：Windows 不允许改别的进程窗口的 owner，所以"同层"是 z 序重排实现的，不是真正的 owned window。

---

## 十一、版本策略

`package.json` 的 `version` 是唯一来源：宿主读它、面板显示它、启动时通过 `PET_VERSION` 传给外壳，
所以面板徽标、右键菜单第一行、日志首行永远是同一个数字。

---

## 十二、目录

```
dsh-2d-desktop-pet/
├── package.json            bundle 声明（dsh.bundle.patch + dsh.client，icon 指向 icon.png）
├── cordis.patch.yml        插入 Host 行
├── index.js                Host：HTTP 路由、自动发现、上传、自动绑定、打包、起停进程
├── client.js               面板：侧边栏入口 + 功能页
├── icon.png / locale/     插件图标与文案
├── docs/DETAIL.md          使用与排障
├── docs/ARCHITECTURE.md    本文
├── pet/
│   ├── main.js             透明窗口、吸附/跟随/层级、托盘、内置页面服务、设置热更新
│   ├── preload.js          拖动与右键菜单桥
│   ├── control.html        大小滑块面板
│   ├── windows.ps1         窗口枚举、z 序插入、最小化检测
│   ├── auto_rig.py         自动测量
│   ├── page/               自包含渲染页（pet.html + pet.js）
│   ├── src/pet.ts          渲染页源码（改完跑 tools/build-page.mjs）
│   └── settings.json       运行时配置
└── tools/build-page.mjs    把渲染页打包成单文件（依赖仓库的 esbuild）
```
