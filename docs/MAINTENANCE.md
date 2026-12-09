# 源码与维护

## 主要职责

- `core.mjs`：设置迁移、主题独立参数与项目排序。
- `native.mjs`、`native-loader.mjs` 与 `adapters/`：原生节点、模块接口、导航和版本适配。
- `ui.mjs`、`ui-template.html`、`companion-drag.mjs`：设置面板、首页和入口拖动。
- `motion.mjs`：共享呼吸时钟，仅修改输入框装饰层。
- `wallpaper-player.mjs`、`wallpaper-glass.mjs`：共享壁纸解码与有限 URL 生命周期；玻璃效果及原生交互需要实机复验。
- `host-main.cjs`、`host-storage.cjs`、`host-backgrounds.cjs`：经过主窗口验证的 IPC、本地设置和图片读取。
- `scripts/setup.py`：首次安装及公开渠道初始化，默认独立资料。
- `scripts/bootstrap.mjs`：只依赖 Node 内置模块的启动前维护更新器。
- `scripts/auto-care.mjs`、`auto-policy.mjs`：自动检查和恢复决策。
- `managed_runtime.py`、`native_update.py`、`managed_storage.py`：事务、检查点、验证、容量与资料保护。

## 发布目录与本机工作区

main 包含当前主题和维护源码，以及适用于干净下载的安装包装。公开构建不依赖私人预览；首次安装只附带 `assets/aemeath.webp`，不附带壁纸。快捷方式优先使用用户已有图标，否则使用程序图标。

公开 `check.mjs`、`doctor.mjs`、安装和快捷方式脚本使用通用路径。维护者本机签名包保留已经实测的维护工具快照。主题 `src/`、原生适配和核心更新事务代码保持一致；发布记录明确两套测试范围，不把缺少私有官方样本的公开测试说成本机原生验收。

不要复制 data、profiles、runtime、诊断、私钥或原生代码缓存来“补全”仓库。历史一次性迁移工具保留为源码，但不应对不明目录执行；正常更新使用事务管理器。

## 适配与验证

核对真实版本和源文件哈希后再更新适配表，禁止只改版本字段。至少检查首页／聊天、侧栏悬停／固定、菜单、长输入框、选字、侧聊引用、主侧输入框、项目导航、深浅主题、入口拖动与归位，以及禁用后的原生恢复。

公开默认构建保持回归基线。对已有适配目标可执行 `npm run build -- --app-version <版本>`；首次安装器会自动选择本机对应目标。新增依赖必须更新锁文件。

发布前运行构建、语法和两套语言测试；源码变化后重签包。使用 Git 引用的预期旧 SHA 做非强制更新，回读实际公开地址并校验签名及字节哈希，不能只凭分支存在就宣称发布。

本机私钥只属于发布者，其他贡献者无需生成或上传私钥。创建 Fork 时应配置自己的渠道和信任身份，不能冒用原发布渠道。
