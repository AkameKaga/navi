# 参与 Navi

欢迎提 issue、提 PR。这个项目小、零依赖，改动门槛不高。

## 报问题

先开 [issue](https://github.com/AkameKaga/navi/issues)，请带上：

1. 浏览器与版本（Chrome / Edge 几版），是否在用侧边栏
2. 桥的版本（`bridge/package.json` 里那个）与 Node 版本
3. 复现步骤：说了什么、工具调用序列、出错那一句的原文
4. 侧边栏日志截图，或 `bridge` 进程的 stderr 片段（含 `[navi-bridge]` 前缀的行）

**别贴 cookie、token、密码、真实姓名/手机号、内网地址。** 页面 URL 可以改成 `https://example.com/…`。

## 开发环境

不需要 `npm install`——桥只用 Node 标准库，扩展是纯静态文件。

```bash
git clone https://github.com/AkameKaga/navi.git
cd navi/bridge
node test/run.mjs        # 15 个端到端用例，应全绿
```

改扩展：`chrome://extensions` → 找到 Navi → 点刷新图标。不用重新加载解压。

## 改动的分层约定

| 目录 | 只该出现什么 | 不该出现什么 |
| --- | --- | --- |
| `bridge/server/` | 协议、路由、校验、命令翻译 | 页面操作的具体实现 |
| `extension/background/` | `chrome.*` 调用、执行编排、风险闸门 | DOM 选择器逻辑 |
| `extension/content/` | DOM 快照、`ref` 分配、原子操作 | `chrome.*` 依赖（要能脱离扩展跑单测） |
| `extension/panel/` | 长轮询、UI、日志渲染 | 业务判断 |

加新工具时三处一起改：`bridge/server/tools.mjs` 的 schema 与 `toCommand`、`extension/background/tools.js` 的 `execute`、以及 `bridge/test/run.mjs` 里至少一个用例。

## PR 要求

- 一个 PR 一件事，别顺手重构无关文件。
- 改了桥的行为 → `node test/run.mjs` 必须全绿，并在 PR 描述里贴结果。
- 改了扩展的 JS → 至少 `node --check` 过（CI 也会查），并在真浏览器里手点一遍。
- 提交信息用 `type: 一句话`，type 取 `feat` / `fix` / `docs` / `refactor` / `test` / `chore`。
- 新增文案沿用现有语气：直给、不吹、不写"赋能/一站式"这类词。

## 不接受的方向

- 突破登录墙、验证码、付费墙的自动化。
- 绕过 `allowRisky` 闸门，或把风险判定做成"自动猜"。
- 给桥加遥测、外联上报、云端中转。
- 引入构建链或依赖，除非它能证明值得（目前整条链路零依赖是特性）。

## 许可

提交 PR 即表示同意以 [MIT](./LICENSE) 授权你的贡献。
