# Codex-theme-Aemeath · 小爱的星海

<img src="assets/aemeath.webp" alt="小爱主题入口" width="130" align="right"/>

给 Windows Codex 加上浅粉／深粉紫配色、文件夹壁纸轮播、玻璃卡片和输入框星光。保留原生输入、发送、项目导航与侧边聊天，在项目内维护一份主题运行程序。

**当前版本：0.3.0（2026-12-09）。** 本仓库 main 已同步当前源码；签名更新文件也放在 main。旧安装继续通过原有 `theme-updates` 地址接收相同版本。

[安装与更新](#安装与更新) · [更新记录](docs/CHANGELOG.md) · [更新与恢复](docs/UPDATES.md) · [源码维护](docs/MAINTENANCE.md) · [发布校验](docs/RELEASES.md)

## 功能

- 两套主题分别保存背景、轮播、透明度、模糊和星光参数；支持 PNG、JPEG、WebP、GIF 文件夹轮播。
- 首页四个可固定的项目卡片，支持项目和聊天导航、项目切换与滚动列表。
- 侧边聊天引用、主／侧输入框、悬停／固定侧栏以及原生菜单的主题适配。
- 七条独立玻璃滑条：卡片透明度／模糊、输入框透明度／模糊、侧栏模糊、外沿模糊、外沿过渡范围。
- 输入框星光支持呼吸与固定亮度。
- 小爱入口可直接拖动并记住位置，原来的左下／右下归位、大小和两个标签保留。
- 日常入口自检、签名更新、原生适配检查、独立空资料启动探测及失败恢复。

## 兼容范围

| 项目 | 当前说明 |
| --- | --- |
| 主题／维护程序 | 0.3.0 |
| 最近本机启动确认 | Codex 26.1201.41126，Windows MSIX 26.1201.5006.0 |
| 通用构建与测试基线 | Codex 26.1123.101703 |
| 官方原生程序 | 从使用者自己的 Windows 安装读取，不随仓库分发 |

安装器按本机版本选择已校验适配表并重新构建，验证源文件哈希、归档摘要和运行时保护。历史适配表保留供兼容检查，不代表所有历史版本都完成了本轮实机验收。未知接口变化会停止适配；不会只改版本号强行安装。暂不提供 macOS／Linux 原生安装。

## 安装与更新

准备 Windows、已安装并打开过一次的官方 Codex、Node.js 22+ 和 Python 3.10+。

### 首次安装

```powershell
git clone https://github.com/WhaleLee1996/Codex-theme-Aemeath.git
cd Codex-theme-Aemeath
npm ci
python -B scripts/setup.py --check
python -B scripts/setup.py
```

默认使用项目内独立资料，需要单独登录、添加项目。安装完成后保存工作，完全退出已有 Codex，再打开生成的 `小爱 Codex（日常）.lnk`；安装脚本不会替你启动应用。

若明确希望使用原账号和聊天，在首次安装时改为 `python -B scripts/setup.py --profile original`。这会正常读写现有资料，仅引用原目录，不复制登录或聊天；目录不存在时停止。

进入小爱设置后选择自己的背景文件夹。仓库不附带壁纸。

### 已有新版小爱

继续使用日常入口即可。启动器定期检查可信更新；也可使用“更新与恢复”窗口。保存内容并正常退出后再应用更新，当前窗口不会被强制关闭。

### 从旧 Git／ZIP 源码版更新

先保存内容并完全退出 Codex。保留 `data/`、`profiles/`、背景和当前 `runtime/`，然后更新源码：

```powershell
git pull --ff-only
npm ci
npm run build
python -B scripts/setup.py --configure-updates
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/create-launchers.ps1
```

再打开日常入口，由事务更新器验证并更新已有运行程序。ZIP 用户只覆盖仓库源码文件。已经安装的项目不要重复运行首次安装流程来堆叠完整运行副本。

## 更新和存储边界

启动前检查程序、版本和实例占用。新原生版本先用空资料探测；打开个人资料前可从完整检查点恢复，之后禁止自动降级，只能做同版本修复。临时目录被占用不会撤销已成功的启动。

项目按 **4,000,000,000 字节**预算管理，包括备份、缓存、候选和日志；仅两个指定背景目录例外。这不是系统硬配额，外部写入仍可能超限，管理器不会靠删除个人数据来强行守限。更多见 [更新与恢复](docs/UPDATES.md)。

## 开发与验证

```powershell
npm ci
npm run build
npm run check
npm test
npm run test:python
```

公开测试使用合成夹具，不依赖维护者的预览、诊断、聊天或官方 JavaScript 缓存。签名发布包另有维护者本机的完整回归与实际启动验证；具体范围见 [发布校验](docs/RELEASES.md)。自动测试和主题就绪信号不能代替不同电脑的视觉与交互验收。

## 仓库结构

| 路径 | 内容 |
| --- | --- |
| `src/` | 主题与设置界面源码 |
| `adapters/` | 已审查的原生版本接口、文件哈希 |
| `scripts/` | 构建、安装、自检、签名更新及恢复工具 |
| `tests/` | 可公开的合成回归测试 |
| `assets/` | 唯一附带的入口图及素材说明 |
| `docs/` | 更新记录、使用边界、维护和发布证据 |
| `channel.json` / `control-channel.json` | 最新签名主题包／维护包 |
| `update-channel.example.json` | 可公开的渠道地址与公钥，首次安装时复制到本地资料目录 |

运行程序、用户数据、诊断、背景、缓存和签名私钥不进 Git。旧版本由 Git 历史保留。

## 许可与反馈

原创代码采用 [MIT](LICENSE)。小爱角色图不适用 MIT，见 [素材说明](assets/NOTICE.md)。项目与 OpenAI、KURO GAMES 没有官方关联；本地重新打包副本不保留原发布者签名，官方安装目录不被修改。

报告问题请附版本和复现步骤。原始诊断可能含本机路径，不要直接公开聊天、凭据或完整资料目录。
