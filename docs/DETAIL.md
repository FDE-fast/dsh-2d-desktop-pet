# 2D 窗口桌宠

把一张插画变成一个**真正活在桌面上的窗口**：透明背景、无边框、始终置顶、可拖动、能贴着任务栏或其他窗口吸附并跟随，还能跟着你的声音动嘴。

它由两部分组成：

| 部分 | 位置 | 作用 |
|---|---|---|
| DSH 插件 | 本包（`index.js` / `client.js`） | 与「人声朗诵」一样的位置：侧边栏图标行多一个「2D窗口桌宠」，点开是功能页 |
| 桌宠外壳 | `pet/` | 一个 Electron 程序：透明窗口 + 渲染形象 + 拖动/吸附/跟随/麦克风 |
| 形象素材 | 你的 `mesh-avatar-studio` 仓库 | 由 `projects/<name>/` 里的 `rig.json` 与 `built/` 图层提供 |

### 面板能做什么

侧边栏点「2D窗口桌宠」进入功能页，只有四块：

- **状态灯**：运行中 / 未运行，pid 与版本
- **启动 / 停止 / 刷新状态**
- **默认大小**：96 ～ 900 px，改完约 1.5 秒自动应用
- **行为**：跟随麦克风、吸附后与窗口同层
- **形象**：并排的卡片，缩略图 + 名称；当前形象有「使用中」标记，点任意卡片即切换（会自动启动）
  - 卡片右下角：`✎` 重命名（写进 `pet/names.json`，不动形象数据）、`✕` 删除（默认形象没有这个按钮）
  - 末尾的「+」卡片：上传 **PNG 插画**（自动生成形象）或 **.mavatar 形象包**（立即可用）
  - 卡片下方逐条写明图片要求，且校验是**拒绝式**：没有透明通道、或高度 < 800 px、或宽度 < 400 px 都会直接拒绝并说明原因

宿主侧通过 HTTP 路由 `/dsh-2d-desktop-pet/*` 提供 `status`、`settings`、`projects`、`upload`、`start`、`stop`、`electron`、`log`，所以关掉页面、切换会话都不影响桌宠运行。

### 版本号只有一个

`package.json` 的 `version` 是唯一来源：宿主读它，面板显示它，启动时通过 `PET_VERSION` 传给 Electron 外壳，所以右键菜单和日志首行是同一个数字。改版本只改 `package.json` 一处。

---

## 一、形象图片要求（最重要）

| 要求 | 原因 |
|---|---|
| **PNG，透明背景** | 白底会在发丝之间留下白边，抠图也无法完全干净 |
| **正面、头肩出镜**，头顶和肩部都可见 | 引擎按「头部椭圆 + 脖子 + 肩」建绑定，缺肩或缺头顶会露馅 |
| **建议 ≥ 800 px 高** | 388×322 这类小图，眼部细节在放大后会糊 |
| 不要大角度侧脸、不要手或道具遮住脸 | 变形网格无法补出被遮挡的部分 |
| **最好是「闭嘴微笑」** | 运行时靠把闭合的嘴撑开来做口型；原图就是张嘴的话，说话时会拉扯变形 |

可选但强烈建议：再让图像生成工具（如即梦）按 `mesh-avatar-studio` 的 `variant-requests` 蒙版补三张差分图：**闭眼**、**半睁**、**笑眼**。有了它们，眨眼是真实绘制的眼睑，而不是把眼球压扁。

---

## 二、准备形象（一次性）

```powershell
# 1) 取仓库
git clone https://github.com/shinshin86/mesh-avatar-studio
cd mesh-avatar-studio
npm install

# 2) 让编码助手按仓库里的指南生成形象
#    把插画放进 projects/ 后，对助手说：
#    「按 docs/agent-guide.zh.md 用这张图创建虚拟形象」
```

产物是 `projects/<name>/`：`source.png`、`rig.json`、`built/`（图层与蒙版）、`variants/`（可选差分图）。

**本插件已在 `projects/sakura` 上跑通全流程**，可以直接拿它当参考：
`work/stage/` 里保留了每一步的脚本（抠图、放大、描点、图层后处理、差分贴回），`docs/` 记录了踩过的坑。

---

## 三、启动桌宠

**零配置**：Electron、Node、形象仓库、项目都会自动发现，正常情况只需在面板点一次「启动桌宠」。

| 找什么 | 顺序 |
|---|---|
| Electron | 面板指定 → `%USERPROFILE%\.dsh\electron\electron.exe`（DSH 自带，实测 43.3.0）→ 插件目录 `electron\runtime` → `%LOCALAPPDATA%\Programs\electron` → 宿主自身 |
| Node | 面板指定 → `%USERPROFILE%\.dsh\dsh-runtimes\*\dependencies\node\bin\node.exe` → `Program Files\nodejs\node.exe` → `%LOCALAPPDATA%\Programs\nodejs` |
| 形象仓库 | 已保存的路径 → 当前工作区 → 插件上级目录 → 桌面 / 文档 / 下载 / 用户目录（两层深，认 `package.json` + `projects/`，名字含 `mesh-avatar-studio` 优先） |
| 项目 | 该仓库 `projects/` 下同时有 `rig.json` 与 `built/` 的目录，取最近修改的一个 |

四者都找不到时，面板的「高级」里才需要手填，也才会出现「下载 Electron」按钮。

```powershell
# 面板点「启动桌宠」等价于：
powershell -ExecutionPolicy Bypass -File scripts\start-pet.ps1
```

`settings.json` 字段：

| 字段 | 说明 |
|---|---|
| `repo` | `mesh-avatar-studio` 仓库的绝对路径（必填） |
| `project` | 形象项目名，对应 `projects/<name>` |
| `electron` | `electron.exe` 路径；留空则用 `electron\runtime\electron.exe` |
| `node` | Node 可执行文件；留空则用 PATH 里的 node |
| `height` | 默认高度（启动时、右键「还原大小」用它），默认 200 |
| `sameLayer` | 是否「吸附后与窗口同层」，默认 `true` |
| `mic` | 启动时是否直接开启麦克风口型，默认 `false` |

---

## 四、约定的设置（面板与实现一致）

| 设置 | 行为 |
|---|---|
| **大小** | 96×80 ～ 1440×1200，默认 240×200；右键「调整大小…」打开滑块面板，含「还原默认」与「一半」 |
| **拖动** | 左键拖动移动，位置与尺寸写入 `%APPDATA%\dsh-2d-desktop-pet\pet-bounds.json` |
| **吸附** | 只吸**底部**：贴任务栏上沿、其他窗口的**上沿**或**下沿**；水平方向自由拖 |
| **磁吸迟滞** | 26 px 内吸住，拉开 80 px 才释放，避免抖一下就脱开 |
| **跟随** | 吸附到某个窗口后松手即跟随；目标移动时同步平移；目标最小化时桌宠一起进任务栏，恢复时自动还原 |
| **变尺寸的处理** | 最大化/全屏时 **X 不变、Y 贴新的下沿**（不会横向乱跳） |
| **层级（同层）** | 桌宠与吸附的窗口处于同一层级，不置顶：底部吸附时插到窗口**正上方**（压住窗口），顶部吸附时插到**正下方**（窗口可盖住它）；之后新开的窗口在两者之上，会同时遮住两者 |
| **托盘** | 只有「退出桌宠」；左键单击可把窗口叫回前台 |
| **跟随麦克风** | 右键勾选；用 `setSpeaking()` + `setVoiceLevel()` 驱动口型，音频不出本机 |
| **置顶开关** | 右键「取消置顶」可让桌宠退到普通窗口层 |
| **版本号** | 右键菜单第一行显示当前版本；日志首行记录同一版本 |

---

## 五、目录结构```
dsh-2d-desktop-pet/
├── package.json           # dsh.bundle.patch + dsh.client
├── cordis.patch.yml       # 插入 Host 行
├── index.js               # Host 半边（只做加载日志）
├── client.js              # 侧边栏入口 + 设置面板
├── icon.svg               # 插件图标
├── locale/{zh,en}.json    # 插件标题与描述
├── docs/DETAIL.md         # 本文
├── pet/                   # 桌宠外壳（Electron）
│   ├── main.js            # 窗口、拖动、吸附、跟随、层级、麦克风
│   ├── preload.js         # 拖动与右键菜单桥
│   ├── control.html       # 大小滑块面板
│   ├── control-preload.js
│   ├── windows.ps1        # 枚举窗口 / 贴 z-order（Add-Type + user32）
│   ├── settings.json      # 你的配置
│   └── page/              # 形象的渲染页（启动时复制进仓库 work/pet）
└── scripts/
    ├── get-electron.ps1   # 下载 Electron
    ├── start-pet.ps1      # 启动
    └── 启动桌宠.bat
```

---

## 六、已知限制

1. **内眼角残留**：构建器在生成眼球贴图时，内眼角那块像素的 alpha 约为 210，叠在偏暗的底图上会形成一条淡色楔形。放大到 1000 px 以上可见，正常尺寸看不出。根治办法是用图像工具重画那块（见 `docs/DETAIL` 提到的即梦流程），插件不代为修改你的美术。
2. **跟随是轮询**：每 55 ms 读取一次目标窗口矩形，快速拖动时约有 0.1 秒滞后，停下就对齐。没有做 DLL 注入。
3. **跨进程窗口所有权不可设**：Windows 只允许窗口自己的线程修改 owner，所以「同层」是用 z-order 重排 + topmost 实现的，不是真正的 owned window。
4. **DPI**：窗口矩形以物理像素返回、以 DIP 定位，代码里已用 `screen.screenToDipRect()` 换算；多显示器不同缩放时以光标所在屏为准。
5. **透明窗口**：个别显卡驱动下透明背景可能变黑，可在 `start-pet.ps1` 里加 `--disable-gpu` 重试。
6. **DPR 与水印**：形象页以 `fit: contain` 渲染，图像底边与窗口底边重合，所以「贴底」视觉上就是贴住那条线。

---

## 七、故障排查

| 现象 | 处理 |
|---|---|
| 面板里的命令跑不起来 | 检查 `pet\settings.json` 的 `repo` 是否存在；`electron` 是否已下载 |
| 桌宠窗口一片黑 | 用 `--disable-gpu` 启动，或更新显卡驱动 |
| 角色空白/加载失败 | 仓库的开发服务器没起来：先在仓库里跑 `start-studio.ps1`（或 `npm run dev`） |
| 吸附不到窗口 | 右键菜单会显示「可吸附窗口：N」；为 0 说明 PowerShell 枚举失败，看日志里的 `helper stderr` |
| 麦克风没反应 | Windows 设置 → 隐私 → 麦克风 → 允许桌面应用访问 |
| 说话时嘴型奇怪 | 形象原图是张嘴的；换成闭嘴微笑（见第一节） |

日志：`%APPDATA%\dsh-2d-desktop-pet\pet.log`
状态：`%APPDATA%\dsh-2d-desktop-pet\pet-bounds.json`

---

## 八、版本

整个包只有一个版本号：`package.json` 的 `version`。宿主在启动时读它、面板显示它、并通过 `PET_VERSION` 传给 Electron 外壳，所以右键菜单第一行、日志首行、面板徽标永远是同一个数字。

| 版本 | 变更 |
|---|---|
| 2.17.4 | 修「退出桌宠」弹 `TypeError: Object has been destroyed`：窗口 `closed` 后才做清理，`applyLayerOrder` 还在对已销毁的窗口调 `setAlwaysOnTop`。现在 `closed` 先摘掉句柄，所有窗口操作都带 `isDestroyed()` 守卫，退出前在 `close` 事件里保存最终位置 |
| 2.17.3 | 修「顶部吸附后重合区域一直闪烁」：跟踪助手的记账会因旧助手的 `exit` 事件丢掉新助手，于是多个 PowerShell 助手同时抢同一个桌宠的层级（一个把它插到窗口下、一个插到窗口上，55 ms 来回切）。现在按进程身份记账、新建前杀掉所有旧助手、退出时清理；助手在桌宠窗口消失或宠物进程退出时自行结束，且层级已正确时不再重复 `SetWindowPos` |
| 2.17.2 | 卡片右键菜单只剩「另存为」（使用=单击卡片，重命名/移除=卡片右下角按钮）；重命名改成面板内小输入框（`window.prompt` 在 Electron 里是坏的），默认形象不可改名 |
| 2.17.1 | 取消/失败都**不再**弹第二个框：原生选择器报错时直接报错并给出已打好的包路径（原来是回退到 PowerShell 保存框）；`GET status` 增加 `exportFlow` 标记，用来确认运行中的宿主到底是哪份代码 |
| 2.17.0 | 「另存为」是真的另存为：先在面板里填文件名（默认形象名，回车确认），再选文件夹；同名文件自动加序号，不覆盖已有导出 |
| 2.16.4 | 「另存为」只弹**一个**对话框：在 DSH 的目录选择器里点取消就是取消，不再接着弹 PowerShell 的保存框（那个框在 150% 缩放下是模糊的，也是"关掉一个又跳出一个"的来源）；PowerShell 备用框自己声明 DPI 感知，并改成异步，不再卡住宿主 |
| 2.5.0 | 去掉「置顶」概念：主窗口不再进入置顶带，层级完全由「吸附后与窗口同层显示」决定；托盘只剩「退出桌宠」，左键单击把窗口叫回前台 |
| 2.4.0 | 同层插序修正：`PlaceWith` 不再在重叠时 `HWND_TOP`，只把桌宠插到目标窗口正上方 |
| 2.3.0 | 插件图标换成形象头像（`icon.png`）；新增**托盘图标**（左键叫回桌宠，右键菜单含置顶/退出/隐藏）；版本号合并为唯一来源 |
| 2.2.0 | **运行时不依赖仓库**：`tools/build-page.mjs` 把渲染页打包成 `pet/page/pet.js`，形象打包成 `.mavatar`；桌宠内置静态服务器，仓库建好形象后即可删除。顺带修掉任务栏残留按钮（`skipTaskbar`） |
| 2.1.0 | **全自动绑定**：自带 `pet/auto_rig.py`（PIL + numpy）测出眼睛/嘴/脸/肩，写完 `rig.draft.json` 后自动跑 `build-layers.py`，上传一张图即可得到可用项目 |
| 2.0.0 | 合并版本号；面板支持上传图片（校验 + 导入 + 骨架）；零配置自动发现仓库/项目/Electron/Node |
| 1.x | 初版：侧边栏入口、启动/停止、大小与开关、设置持久化 |

### 自动绑定是怎么做的

`pet/auto_rig.py` 不依赖任何外部 AI：

1. **皮肤带定脸**：把皮肤色像素按行/列投影，取最密的一段作为脸框（比皮肤像素的外接框准确得多）
2. **深色团块定眼**：脸框内（向上扩 22% 以容纳睫毛）找深色连通域，按面积、宽高比、关于中心线的对称性配对打分，取最像一对的两块
3. **红色团块定嘴**：脸框下部、靠近中线的偏红连通域
4. **轮廓定头与肩**：alpha 剪影的顶部算头部椭圆，82% 高度处的行宽算肩

眼睛的深色块只是虹膜+睫毛，实际开口更宽，所以横向放大 1.3、纵向 1.15。产物通过仓库的 `tools/validate-rig.mjs`（`Valid complete rig`）。

> 局限：自动测量对「正面、头肩出镜」的图最准；极端侧脸、被手遮住的脸、暗色调皮肤会退化到按比例猜测。这种情况仍可用仓库原来的流程（助手描点）覆盖。

---

## English summary

A DSH bundle that adds a **2D desktop pet** entry to the sidebar. The pet itself is an Electron shell in `pet/`: a transparent, frameless, always-topmost window that renders a Mesh Avatar Studio avatar, drags with magnetic bottom-edge snapping (taskbar, other windows' top/bottom edges), follows a snapped window, mirrors when it is minimised, and lip-syncs to the microphone. `scripts/get-electron.ps1` downloads the runtime, `scripts/start-pet.ps1` launches it, and `pet/settings.json` holds the configuration. The avatar must be a transparent, front-facing, head-and-shoulders PNG at least 800 px tall, ideally with a closed smile.
