## 这个 PR 做了什么

（一句话说清意图，别列文件清单）

## 改了哪一层

- [ ] `bridge/` 工具定义 / 协议 / 校验
- [ ] `extension/background/` 执行层 / 风险闸门
- [ ] `extension/content/` 快照 / ref / DOM 操作
- [ ] `extension/panel/` 长轮询 / UI
- [ ] 文档

## 验证

- [ ] `cd bridge && node test/run.mjs` 全绿（贴最后一行输出）
- [ ] 改了扩展 JS：在真浏览器里手点过，`node --check` 通过
- [ ] 新增工具时同步改了 `tools.mjs`、`background/tools.js`、`test/run.mjs`

```
（贴测试输出）
```

## 有没有影响安全模型

- [ ] 不涉及 `allowRisky` 闸门、网络监听范围、CORS 白名单
- [ ] 涉及，说明原因：

## 其它

（截图、取舍说明、已知限制）
