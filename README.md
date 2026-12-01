# 2D 窗口桌宠 · DSH bundle

把一张插画变成桌面上的透明小人：无边框、始终置顶、可拖动、贴着任务栏或别的窗口吸附并跟随，还能跟着麦克风动嘴。

```
┌─ DSH 侧边栏 ─┐        ┌──────────────┐
│ …            │        │   ╭──────╮   │  ← 透明窗口，只有角色
│ ⚙ 设置        │        │   │ 角色 │   │
│ 🐾 2D窗口桌宠 │  ← 点这里打开设置与说明 │   ╰──────╯
└──────────────┘        └──────────────┘
```

## 安装

**前置条件**

- Windows 10/11 —— 用到 `user32` 的窗口枚举与 z-order
- DSH（DeepSeek Harness）桌面版
- 本机装有 **git**（DSH 从 GitHub 安装包时要用它做一次仓库可达性检查；没有 git 就用下面的 tarball 地址）
- 一份 [mesh-avatar-studio](https://github.com/shinshin86/mesh-avatar-studio) 仓库，且里面至少有一个已经生成好的形象项目（`projects/<名>/`，带 `rig.json` 与 `built/`）
- Electron：DSH 通常自带 `%USERPROFILE%\.dsh\electron\electron.exe`；没有时面板里有「下载 Electron」按钮

**方式一：从 GitHub 安装（推荐）**

1. DSH → **Plugins** → **Add plugin**
2. 填入下面任意一个地址：
   - `github:FDE-fast/dsh-2d-desktop-pet`
   - `https://github.com/FDE-fast/dsh-2d-desktop-pet`
   - 本机没有 git 时用 tarball：`https://codeload.github.com/FDE-fast/dsh-2d-desktop-pet/tar.gz/refs/heads/main`
3. 安装完成后侧边栏出现「2D窗口桌宠」；点开面板 → **启动桌宠**

也可以让 DSH 里的助手代装：

```ts
plugin_manager install_bundle target: "github:FDE-fast/dsh-2d-desktop-pet"
```

**方式二：本地目录（开发用）**

1. `git clone https://github.com/FDE-fast/dsh-2d-desktop-pet`
2. DSH → **Plugins** → **Add plugin** → 选择这个目录

**第一次启动**

插件会自动在桌面、文档、下载和当前工作区里找 `mesh-avatar-studio`；找不到时在面板「高级」里手动填仓库路径。
`pet/settings.json`（仓库路径、项目名、大小、同层开关）属于本地运行时数据，**不随仓库发布**，安装后由插件自己创建。

## 托盘图标（隐藏入口）

桌宠启动后，系统托盘里会出现它的头像图标：

- **左键单击** → 把桌宠叫回前台
- **右键** → 菜单：版本号 / **吸附后与窗口同层** / **置顶（不与窗口同层）** / **退出桌宠**
- 图标不占任务栏、不进 Alt+Tab，桌面上只有透明的角色窗口

## 运行时不依赖仓库

形象打包成**单个 `.mavatar` 文件**后，桌宠只需要插件自己：

```
插件/pet/page/pet.html       页面外壳
插件/pet/page/pet.js         渲染器（esbuild 打包，含 mesh-avatar 运行时，125 KB）
<仓库>/projects/<名>.mavatar  形象包（打包产物）
```

`pet/main.js` 内置一个 40 行的静态服务器（127.0.0.1 随机端口）把这三样发给渲染进程，因此：

- 不需要 `npm run dev`，不需要 vite
- 不需要 Python / OpenCV（只有"从图片生成形象"那一刻需要）
- **形象建好后仓库可以整个删掉**，只剩 `.mavatar`

升级运行时后重新打包页面（需要一份 mesh-avatar-studio 源码与它的 `node_modules`）：

```powershell
node tools/build-page.mjs <mesh-avatar-studio 路径>
```

> 打包产物是 `pet/page/pet.js`，它内含 mesh-avatar 运行时与 fflate，见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 用自己的图做桌宠

面板里点 **选择 PNG 图片**，图片会被校验并导入 `<仓库>/projects/<名称>/`：

| 要求 | 说明 |
|---|---|
| PNG + 透明背景 | 白底会在发丝之间留白边，插件会提示「没有透明通道」 |
| 正面、头肩出镜 | 头顶和肩部都要在画面内 |
| ≥ 800 px 高 | 低于这个值会提示眼部细节会糊；宽高 < 300 px 直接拒绝 |
| 闭嘴微笑最佳 | 引擎把闭合的嘴撑开做口型，原图张嘴说话会被拉扯 |

导入后**全自动**完成绑定：插件用自带的图像分析测出眼睛、嘴、脸部与肩部，写出 `rig.draft.json`，
再由仓库的 `tools/build-layers.py` 生成图层。整个过程不需要助手参与，几秒后项目状态变 **可用**，点 **启动** 就上桌。

> 需要 OpenCV：仓库的 `build-layers.py` 依赖它。插件会自动在工作区、仓库和自身目录里找 `.pydeps/`；
> 都没有时请在该仓库执行一次 `pip install opencv-python numpy`。

> 版本只有一个：面板顶部、右键菜单、日志首行都读同一个 `package.json` 的 `version`。

## 跑起来

**零配置**：不用下载 Electron，也不用填仓库路径和项目名。

1. 侧边栏点「2D窗口桌宠」
2. 点 **启动桌宠**

插件会自动找出：

- **Electron**：`%USERPROFILE%\.dsh\electron\electron.exe`（DSH 自带）
- **Node**：`%USERPROFILE%\.dsh\dsh-runtimes\*\dependencies\node\bin\node.exe`，其次 `Program Files\nodejs`
- **形象仓库**：在桌面、文档、下载、当前工作区里搜 `mesh-avatar-studio`（含 `projects/`）
- **项目**：该仓库 `projects/` 下带 `rig.json` + `built/` 的最新一个

找不到时才会显示手动输入框（折叠在「高级」里）和「下载 Electron」按钮。

命令行等价：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-pet.ps1
```

## 形象图片要求

- **PNG、透明背景**（白底会在发丝间留下白边）
- **正面、头肩出镜**，头顶与肩部都在画面内
- **≥ 800 px 高**（388×322 这类小图眼部会糊）
- 不要侧脸、不要被手或道具挡住脸
- **最好是闭嘴微笑** —— 引擎是把闭合的嘴撑开来做口型，原图张着嘴说话会拉扯

形象由 [mesh-avatar-studio](https://github.com/shinshin86/mesh-avatar-studio) 生成：

```powershell
git clone https://github.com/shinshin86/mesh-avatar-studio
cd mesh-avatar-studio && npm install
# 把插画放进 projects/，让编码助手按 docs/agent-guide.zh.md 生成形象
```

## 功能与设置

| 设置 | 行为 |
|---|---|
| 大小 | 96×80 ~ 1440×1200，滑块 + 还原默认 + 一半 |
| 拖动 | 左键拖动，位置/尺寸记忆 |
| 吸附 | 只吸**底部**：任务栏、其他窗口上沿/下沿；26 px 吸住、80 px 释放 |
| 跟随 | 吸附后松手即跟随；目标最小化时一起进任务栏 |
| 变尺寸 | 最大化/全屏时 X 不变、Y 贴新下沿 |
| 层级 | **同层不置顶**：底部吸附插到窗口正上方（桌宠压在窗口上）；顶部吸附插到窗口正下方（重合部分由窗口覆盖）；之后新开的窗口同时盖住两者 |
| 麦克风 | 右键勾选，`setSpeaking` + `setVoiceLevel` 驱动口型，音频不出本机 |
| 版本 | 右键菜单第一行显示 |

## 目录

```
package.json / cordis.patch.yml   DSH bundle 声明
index.js                          Host 半边
client.js                         侧边栏入口 + 设置面板
locale/{zh,en}.json               插件标题与描述
icon.svg                          图标
docs/DETAIL.md                    详细说明
pet/                              Electron 桌宠外壳
scripts/                          下载 Electron / 启动
```

## 依赖

- Windows 10+（用到 `user32` 的窗口枚举与 z-order）
- DSH 桌面版；从 GitHub 安装时需要 `git`，或改用 tarball 地址
- Electron：优先用 DSH 自带的 `%USERPROFILE%\.dsh\electron\electron.exe`，否则面板可下载
- Node.js：DSH 自带运行时即可（打包 `.mavatar` 用）；仓库的开发服务器需要 Node.js 22.17+
- 一份 `mesh-avatar-studio` 仓库与至少一个形象项目
- 可选：Python 3.10+、NumPy、Pillow、OpenCV —— 只有「从图片生成新形象」时才需要

## 许可

MIT，见 [LICENSE](LICENSE)。随包分发的第三方代码（mesh-avatar 运行时、fflate）的版权与许可见
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)；`pet/windows.ps1` 的内联 C# 只调用系统 API；
形象与仓库素材版权归原作者。
