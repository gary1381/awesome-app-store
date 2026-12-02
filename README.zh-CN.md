# Awesome 应用商店

[English](README.md)

一个应用商店，不是链接列表：在 GitHub 上找开源软件，一键安装，装好就能用，连命令行工具也有图形界面。

永久免费，不捆绑软件，不弹广告，不收集任何使用数据。软件按好不好用排名，不接受付费排名。

| 首页 | 应用页 | 第一次打开 |
|---|---|---|
| ![首页](docs/screenshots/06-simple-home-zh.png) | ![应用页](docs/screenshots/07-simple-app-zh.png) | ![第一次打开](docs/screenshots/09b-simple-welcome-picks-zh.png) |

## 两种模式

- **简单模式（默认）：** 给不懂电脑的人用。打开就问"想用电脑做什么？"，按任务找软件，也可以直接说"我想把 PDF 转成 Word"。约 200 个精选开源软件，每个都有签名、带校验的安装步骤，并且在真机上装过、确认能打开。
- **高级模式（在设置里打开）：** 可以安装 GitHub 上的任意项目，商店自己判断怎么装、怎么用。

## 软件怎么选

不只看星数。综合真实使用量（Flathub、Homebrew 安装量，GitHub 下载数）、成熟度（被多少个 Linux 发行版收录）、维护情况、易用性和能否装好打分，再经过几道门槛：开源许可证、没有停止维护、两年内有新版本、能装好。详见 [docs/CURATION.md](docs/CURATION.md)。

## 安全

- 每个软件装在自己的文件夹里，不需要管理员密码，卸载就是删掉这个文件夹。
- 下载的文件必须和 sha256 校验值一致，否则停止安装并恢复旧版本。
- 精选目录有数字签名，被改动过的目录会被拒绝。
- Linux 上，命令行工具和网页应用在沙箱里运行，只能看到自己的文件夹和你选的文件。桌面窗口程序不在沙箱里。
- 安装最多占用 2 个 CPU 核。

## AI 代理也能用

Claude Code、Codex、Cursor 等 AI 代理可以通过商店的 MCP 服务器查找、安装和使用这些软件，比如用 LibreOffice 转换文档、用 yt-dlp 读取视频信息。安装前会先问你。详见英文 README 的 "Use it from an AI agent"。

## 运行

需要 Node.js 20 或更新版本。

```bash
npm install
```

```bash
npm start
```

## 参与

- 报告装不上的软件、推荐软件、修改中文简介：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全问题请私下报告：[SECURITY.md](SECURITY.md)

## 许可证

代码采用 [MIT](LICENSE)。精选目录里本项目自己写的内容采用 [CC0](catalog/LICENSE.md)；来自 Flathub、Homebrew、Scoop 的内容沿用原来的许可证。软件名称和图标归各自项目所有。
