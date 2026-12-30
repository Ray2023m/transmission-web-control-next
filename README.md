# Transmission Web Control Next

Transmission 的浏览器管理界面（Web UI 主题），通信层采用 Transmission 新 RPC 协议（JSON-RPC 2.0 + snake_case），要求 Transmission ≥ 4.1.0，基于 4.1.5 验证。

纯静态文件，无构建步骤。把 `web/` 目录指向 Transmission 即可使用。

> **AI 驱动开发（AI-driven development）**：本项目由 AI 编写与维护，经人工验收后发布。代码、测试与文档均由 AI 生成，功能与显示口径逐项对照原项目源码与 Transmission 官方规范核实。

## 界面截图
居中登录页：

![居中登录页](docs/screenshot-login.svg)

黑夜模式主界面：

![黑夜模式主界面](docs/screenshot-dark.svg)

白天模式与系统配置：

![白天模式与系统配置](docs/screenshot-light.svg)

替换 Tracker 对话框：

![替换 Tracker 对话框](docs/screenshot-tracker.svg)

## 功能

- **新协议通信**：JSON-RPC 2.0 + snake_case，每字段对照官方 rpc-spec；409 CSRF 握手，增量刷新（`recently_active`）只取精简字段。
- **白天/黑夜双模式**：深色工作台与白天模式一键切换并记住，顶栏与登录页均有切换按钮。
- **居中登录页**：保留 Transmission Basic Auth，前端居中大圆角卡登录。凭据只存 base64 编码值于 sessionStorage，不存明文，关标签页清除；顶栏有登出按钮，可立即清除凭据回到登录页；无认证实例直接进入。
- **左栏导航树**：状态、服务器分布、下载目录（树形分组，父节点计数含子目录）、标签、数据统计（累计与当前会话，置于最下）。折叠状态持久化，可用空间与总大小显示口径照原主题。
- **列表**：21 列，列宽拖拽调整（持久化，双击恢复默认），支持排序、分页、全选/取消、搜索过滤。进度条按状态着色，分享率保留 3 位小数（-1 显示 `-`，-2 显示 `∞`）。
- **右键菜单**：开始、暂停、改名、删除、校验、获取更多 Peer、改目录、复制目录、队列移动、复制磁力链接、设置标签、编辑 Tracker。多选时作用于选中集。
- **Tracker 增删改**：详情服务器页签与右键入口，保存走新规范 `tracker_list`（`tracker_add` 等已弃用）。
- **替换 Tracker**：顶栏按钮打开对话框，旧/新 Tracker 各一个输入框，各带格式化按钮（一键只保留域名，带端口保留端口）。子串替换保留路径与 passkey，范围可选单个、选中、全部，先预览命中再执行并汇报。
- **用户国家列**：详情用户页签独立「国家」列，平面长方形国旗 + 中文国名。默认关闭，在用户页签手动开启后才把活跃 Peer 的 IP 发送至 FreeIPAPI 查询归属（限流，缓存只存 IP 哈希与国家代码 30 天，内网 IP 不查，失败静默）。

## 安装

### 方法一：替换 Transmission 的 web 目录

把本仓库 `web/` 下 5 个文件（`index.html`、`app.js`、`rpc.js`、`format.js`、`style.css`）覆盖到 Transmission 的 Web UI 目录，或从 [Releases](https://github.com/Ray2023m/transmission-web-control-next/releases) 下载 `transmission-web-control-next-web.tar.gz` 解压覆盖。

覆盖后强刷浏览器即可。

### 方法二：TRANSMISSION_WEB_HOME（Docker 常用）

把 `web/` 目录挂载进容器并指定环境变量，例如 linuxserver 镜像：

```yaml
environment:
  - TRANSMISSION_WEB_HOME=/web
volumes:
  - /path/to/web:/web
```

打开 `http://<机器IP>:9091/transmission/web/` 使用。

> **安全警告**：`http://` 是明文传输，登录凭据（Basic Auth）与 Tracker passkey 在网络上可被窃听。只在可信局域网内直连 HTTP；公网或不可信网络请在前面加 HTTPS 反向代理，不要把 9091 端口直接暴露到公网。

## 来源说明

- 本项目的界面布局与功能设计参考 [ronggang/transmission-web-control](https://github.com/ronggang/transmission-web-control)（作者：栽培者，该项目已于 2025-06-01 归档停更，MIT 许可证）。原项目 1.6.1 基于旧 RPC 协议与 jQuery/EasyUI，在 Transmission 4.x 上存在显示口径错误（分享率哨兵值、空配置字段、1970 时间等）。
- 本项目是独立重写实现：前端原生 JS，通信层原生 JSON-RPC 2.0，未复用原项目代码。不是原项目的官方续作，与原作者无隶属关系。
- 保留 MIT 许可证及原作者版权声明，见 [LICENSE](LICENSE)。
- RPC 协议依据 Transmission 官方规范：<https://github.com/transmission/transmission/blob/main/docs/rpc-spec.md>



## 更新日志

### v1.2.1（2026-12-29）

- 替换 Tracker 预览示例分成两行：第一行旧地址、第二行新地址；
  passkey/authkey 脱敏显示，只露前 4 位（实际写回不受影响）。
- 中文字号再下调一档（正文 11.5px、列表种子名 12px）。
- 左栏恢复 v1.1.1 显示内容：分组「导航 → 服务器分布 → 数据目录 →
  标签 → 数据统计」，状态项名称与顺序全常显（含正在校验），
  「全部」与服务器分布恢复总大小显示；新界面样式保留。

### v1.2.0（2026-12-29）

- 全新界面：深色工作台（绿调黑底 + 酸性柠檬绿强调）与白天模式，
  顶栏/登录页均可切换并记住选择；功能与显示口径不变。
- 变速杆 logo 改透明背景，顶栏与登录页共用。
- 登录页换新设计：居中大圆角卡、透明 logo、主题切换、柠檬绿登录按钮。
- 顶栏新增下载/上传速度胶囊与种子计数副行，搜索框上移顶栏；
  列表进度条改细条 + 右侧百分比，详情页签激活态柠檬胶囊。
- 对话框重设计：替换 Tracker（分段胶囊选范围、预览命中卡片）、
  系统配置（分组、开关控件）、关于（透明 logo、参照旧主题）。
- 用户国家列改平面长方形国旗 + 中文国名，加载失败保留中文名。
- 中文字号整体下调一档；数据统计默认展开；左栏状态行对齐修正。

### v1.1.1（2026-12-29）

- 修复详情区折叠双箭头显示错位：分隔条增高到 16px，
  双箭头完整落在分隔条内并垂直居中，不再上下跨界。

### v1.1.0（2026-12-29）

- 新增用户页签独立「国家」列：平面长方形国旗 + 中文国名，在线查询活跃 Peer
  IP 归属，限流 + 30 天缓存，IPv4/IPv6 均支持。
- 新增顶栏「替换 Tracker」按钮：单个/选中/全部范围，预览命中后执行；
  旧/新 Tracker 双输入框，各带格式化按钮只保留域名（带端口保留端口）。
  修复旧主题同名功能全等匹配与已弃用 `trackerReplace` 导致的失效。
- 顶栏加 Transmission 图标（最左侧 56px），标题在按钮上方。
- 详情区折叠按钮改双箭头，位于分隔条右端，折叠后翻转。
- 数据统计文案修正：全角冒号、活动时间省略零值、零字节显示 `0.00`；
  去掉数据统计下方多余树虚线尾巴。
- 顶栏恢复全部按钮平铺（去掉「更多」下拉），关于按钮保留，
  版本号更新为 1.1.0。

### v1.0.0（2026-12-29）

- 首个版本：新协议通信、居中登录页、左栏导航树与数据统计、
  右键菜单、Tracker 增删改、目录树分组、列宽拖拽、固定 5 秒刷新。

## 许可证

MIT，见 [LICENSE](LICENSE)（含原作者版权声明）。
