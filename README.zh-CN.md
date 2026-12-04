# si-notify-server（服务器）

[![Pipeline](https://github.com/rastawarlord/si-notify-server/actions/workflows/ci.yml/badge.svg)](https://github.com/rastawarlord/si-notify-server/actions/workflows/ci.yml) [![Security scan](https://github.com/rastawarlord/si-notify-server/actions/workflows/codeql.yml/badge.svg)](https://github.com/rastawarlord/si-notify-server/actions/workflows/codeql.yml)

[English](README.md)

**SI Notify**（超级智能通知）的服务器。你的 AI 助手、智能体和脚本在任务完成或失败时告诉它；它保存消息、向你的
iPhone 发送推送通知，并为 [SI Notify 应用](https://github.com/rastawarlord/si-notify)提供数据。它运行在你自己的电脑上，
免费，支持简体中文和英文。应用的使用方法见应用仓库的中文说明。

## 安装

需要 Node.js 20.19 或更高版本。

```bash
cd ~/Documents/si-notify-server && npm install
```

```bash
npm run setup
```

```bash
npm run service:install -- --lang zh
```

查看状态：`npm run service:status`。卸载自动启动：`npm run service:uninstall`。

## 常用设置

| 选项 | 含义 |
|---|---|
| `--lan` | 同时在家庭网络上以 http 监听（未加密） |
| `--no-tunnel`、`--public-url <地址>` | 不用快速隧道，或使用你自己的地址 |
| `--lang zh` / `--lang en` | 服务器自带语句的语言 |
| `--utc-logs` | 日志使用 UTC 时间（默认使用电脑的本地时区） |

## 发送通知

```bash
scripts/notify.sh "构建完成" "所有检查都通过了"
```

```bash
scripts/status.sh "构建机器人" working
```

状态：`ok` 和 `working` 显示绿色，`waiting` 黄色，`error` 红色。

## 连接 AI 工具

`sender/si_notify.py`（Python 3.8 以上，无需安装依赖）。`python3 sender/si_notify.py snippet mcp` 打印 MCP 配置；
把 `mcp` 换成 `claude-code`、`gemini-cli` 或 `codex` 可打印其他工具的配置。设置 `SI_NOTIFY_LANG=zh` 让脚本用中文书写
它自己的语句。你自己写的标题和正文按原样发送。

## 安全

- 不要打印或分享通知令牌和配对码。
- 同一地址输错配对码 5 次会被封锁 5 小时；所有地址累计输错 50 次后，只有以前登录成功过的地址可以尝试。`npm run unlock` 解除。
- `npm run setup` 要求配对码至少 8 个字符。
- 网页推送只发往苹果、谷歌、Mozilla 和 Windows 的推送服务，最多保留 20 个订阅。
- 自备的 `--public-url` 如果是 Cloudflare 隧道，请加 `--behind-cloudflare`。
- 家庭网络访问不加密，只在你信任的网络中使用。

完整说明（接口、限制、隧道、地址查找）见[英文版](README.md)。

## 自动化流水线（GitHub Actions）

代码检查 → 测试（Linux、macOS、Windows）→ 打包 → 发布（仅版本标签）。另有 CodeQL 安全扫描、Gitleaks 密钥扫描、npm audit 和 Dependabot 每周更新检查。
Windows 尚未手动试用过，因此它的测试结果只显示、不阻止流水线。

## 许可证与反馈

[MIT](LICENSE)。欢迎所有人反馈，可用中文或英文：请在[应用仓库的 Issues](https://github.com/rastawarlord/si-notify/issues/new/choose) 提交。
