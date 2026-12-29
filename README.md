# Transmission Web Control Next

Transmission 浏览器管理界面（Web UI 主题），采用 Transmission 新 RPC 协议
（JSON-RPC 2.0 + snake_case，Transmission ≥ 4.1.0，基于 4.1.5 验证）独立重写。
纯静态文件，无构建步骤，把 `web/` 目录指向 Transmission 即可使用。

> **AI 驱动开发（AI-driven development）**：本项目由 AI 编写与维护，
> 经人工验收后发布。代码、测试与文档均由 AI 生成，功能与显示口径逐项
> 对照原项目源码与 Transmission 官方规范核实。

<!-- 截图预留：![主界面](docs/screenshot.png) -->

## 来源说明

- 本项目的**界面布局与功能设计参考**
  [ronggang/transmission-web-control](https://github.com/ronggang/transmission-web-control)
  （作者：栽培者，该项目已于 2025-06-01 归档停更，MIT 许可证）。
  原项目 1.6.1 基于旧 RPC 协议与 jQuery/EasyUI，在 Transmission 4.x 上
  存在显示口径错误（分享率哨兵值、空配置字段、1970 时间等）。
- 本项目是**独立重写实现**：前端原生 JS、通信层原生 JSON-RPC 2.0，
  未复用原项目代码；**不是原项目的官方续作**，与原作者无隶属关系。
- 保留 MIT 许可证及原作者版权声明（见 [LICENSE](LICENSE)）。
- RPC 协议依据 Transmission 官方规范：
  <https://github.com/transmission/transmission/blob/main/docs/rpc-spec.md>
- 速度显示口径依据 Transmission 官方 Web UI 源码
  （`web/src/formatter.js`、`web/src/transmission.js`）。

## 功能

- **新协议通信**：JSON-RPC 2.0 + snake_case，每字段对照官方 rpc-spec；
  409 CSRF 握手、增量刷新（`recently_active`）精简字段。
- **居中登录页**：保留 Transmission Basic Auth，前端居中卡片登录，
  凭据只存 base64 编码值于 sessionStorage（不存明文，关标签页清除）；
  无认证实例直接进入。
- **左栏导航树**：状态/服务器分布/下载目录（树形分组，父节点计数含
  子目录）/标签/数据统计（累计与当前会话，置于最下），折叠状态持久化，
  可用空间与总大小显示口径照原主题。
- **列表**：21 列、列宽拖拽调整（持久化、双击恢复默认）、排序、分页、
  全选/取消、搜索过滤、进度条按状态着色、分享率 3 位小数
  （-1 显示 `-`、-2 显示 `∞`）。
- **右键菜单**：开始/暂停/改名/删除/校验/获取更多 Peer/改目录/
  复制目录/队列移动/复制磁力链接/设置标签/编辑 Tracker，
  多选时作用于选中集。
- **Tracker 增删改**：详情服务器页签与右键入口，保存走新规范
  `tracker_list`（`tracker_add` 等已弃用）。
- **详情区**：常规/文件/用户/服务器四页签，文件 wanted 勾选，
  拖拽调高、折叠隐藏。
- **左栏拖宽**、次要操作收进「更多」菜单默认隐藏、关于对话框。
- **固定 5 秒自动刷新**（照官方 Web UI），速度逐种求和、
  单位 kB/s / MB/s、0 速度显示 `0 kB/s`。

已知取舍：中文界面、无主题切换、无插件、无移动端专用页。

## 安装

### 方法一：替换 Transmission 的 web 目录

把本仓库 `web/` 下 5 个文件（`index.html`、`app.js`、`rpc.js`、
`format.js`、`style.css`）覆盖到 Transmission 的 Web UI 目录，
或从 [Releases](https://github.com/Ray2023m/transmission-web-control-next/releases)
下载 `transmission-web-control-next-web.tar.gz` 解压覆盖。
刷新浏览器（强刷）即可。

### 方法二：TRANSMISSION_WEB_HOME（Docker 常用）

把 `web/` 目录挂载进容器并指定环境变量，例如 linuxserver 镜像：

```yaml
environment:
  - TRANSMISSION_WEB_HOME=/web
volumes:
  - /path/to/web:/web
```

打开 `http://<机器IP>:9091/transmission/web/` 使用。

## 本地验证

```bash
node test/test.js   # mock 新协议 RPC，83 项断言
```

## 许可证

MIT，见 [LICENSE](LICENSE)（含原作者版权声明）。
