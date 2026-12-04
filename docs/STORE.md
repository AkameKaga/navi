# 上架手册

结论先说：**可以上架，Edge 更容易，Chrome 要走付费 + 人工审核，且 `<all_urls>` 会被重点看。** 本文把两家都走一遍，包括会被问什么、怎么答。

## 0. 两家商店对比

| | Chrome Web Store | Edge Add-ons |
| --- | --- | --- |
| 费用 | **$5 一次性**（[注册页](https://developer.chrome.com/docs/webstore/register)） | 免费 |
| 账号 | Google 账号 + **强制两步验证**；新开发者最多同时上架 2 个扩展 | 个人 Microsoft 账号（或 GitHub 登录）；公司账号需企业验证 |
| 审核 | 自动 + 人工，几天到数周；`<all_urls>` 与「危险权限」会拖长 | 认证最长 7 个工作日 |
| 包格式 | `.zip`（扩展根目录直接打，manifest 在 zip 根） | `.zip`（同上） |
| 必填 | 单一用途、每项权限理由、数据用途问卷、隐私政策 URL、测试说明 | 描述 250–10,000 字符、单一用途、权限理由、隐私政策 URL、认证备注 |
| 图片 | 1280×800 或 640×400 截图 ≤5；可选 440×280 / 1400×560 宣传图 | 300×300 logo、640×480 或 1280×800 截图 ≤6 |

## 1. 上架包

```bash
node scripts/package.mjs
# ✓ 校验通过 → release/navi-extension-2.0.0.zip
```

脚本会先做一遍静态校验（清单字段、`_locales` 完整性、引用文件是否存在、MV3 禁止的 `eval`/`new Function`/动态 `import()`、`update_url`、非 ASCII 文件名），再打出标准 zip。校验不过就不出包。

已被约定好的清单事实：

- `manifest_version: 3`，`default_locale: zh_CN`，名称/描述走 `_locales`（中英各一套），非中文用户看到英文
- 版本 `2.0.0`，与桥同步
- 权限保持 `storage / tabs / scripting / sidePanel` + 主机权限 `<all_urls>`
- 无 `update_url`、无远程代码、无外部请求（只访问 `127.0.0.1`）

## 2. 还差的外部材料

| 材料 | 状态 | 怎么补 |
| --- | --- | --- |
| 隐私政策 URL | **已上线**：<https://akamekaga.github.io/navi/privacy.html>（GitHub Pages，源为 `docs/`） | 已验证返回 200；改政策后重新提交即自动更新 |
| 5 张截图 1280×800 | **待拍** | 按 `store/listing.zh-CN.md` 与 `store/listing.en.md` 里的分镜表拍，拍法见 §6 |
| 商店文案 | 已备好 | 直接复制 `store/listing.zh-CN.md` / `store/listing.en.md` |
| 账号 | 待注册 | Chrome 需处理 $5 + 2FA；Edge 注册即用 |
| 清单合法性 | **已验证** | `chrome --pack-extension` 打包成功、无清单报错，说明 `__MSG__` + `_locales` 写法 Chrome 接受 |

开启 Pages（有仓库写权限时一条命令，本仓库已执行）：

```bash
gh api -X POST repos/AkameKaga/navi/pages \
  -f 'source[branch]=main' -f 'source[path]=/docs'
```

## 3. Chrome Web Store 提审

1. 开发者后台 → *Add new item* → 上传 `release/navi-extension-2.0.0.zip`。
2. **Store listing**：名称、简短说明、详细说明、分类（效率）、语言（中文 + English 各一份）、截图。
3. **Privacy practices**（拒审重灾区，逐条照抄 `store/listing.zh-CN.md`）：
   - 单一用途：一句话
   - 每项权限理由：`storage` / `tabs` / `scripting` / `sidePanel` / `<all_urls>` 各有现成文案
   - 数据用途问卷：全部选「否」，网站内容也选「否」——理由写进政策与描述里（本机处理，不出设备）
   - 远程代码：否
   - 隐私政策 URL：填 Pages 那个地址
4. **Test instructions**：把 `store/listing.zh-CN.md` 里那段整块粘进去。审核员不会自己猜怎么启动本地桥，这段决定了会不会被判「无法使用」。
5. 提交，等审核。首次账号 + 广域权限，按 1–3 周预估。

## 4. Edge Add-ons 提审

1. Partner Center → Edge 程序 → 新建扩展。
2. 上传同一个 zip。
3. **Properties**：分类「效率」、隐私政策 URL、单一用途、权限理由、是否远程代码（否）。
4. **Store listing**：每语言一份描述（≥250 字符），logo 300×300，截图 ≤6。
5. **Notes for certification**：同样粘测试说明，另外写明「扩展依赖用户本机的开源桥进程；未启动时面板刻意显示未连接」。
6. 提交，最长 7 个工作日。

## 5. 六个高风险点与对策

| 风险 | 为什么会被盯上 | 对策 |
| --- | --- | --- |
| `<all_urls>` | 安装时给用户最强警告「读取和更改你在所有网站上的数据」，审核更慢 | 权限理由写清「只处理当前活动标签页、只在用户连接时工作、不后台扫描」；描述里也提一次；截图 2 展示日志留痕 |
| 「这扩展自己不能干活」 | 不跑桥时面板只显示未连接，审核员可能判「无功能」 | Test instructions 给完整命令 + 预期输出；必要时附一段 30 秒屏幕录像 |
| 远程控制观感 | 外部进程指挥浏览器，容易被联想成后门 | 强调三点：只连 `127.0.0.1`、面板关掉即断开、不可逆操作需用户确认；隐私政策里写明「扩展自身无外部请求」 |
| 数据用途答错 | 问卷答案与代码行为不一致 = 直接拒 | 页内容只在本机流转，答「否」；同时在描述与政策里主动披露「内容会交给你自己的 AI 客户端」 |
| 单一用途不清晰 | 「AI 浏览器智能体」听着太宽 | 用固定句式：把当前页面转换成 AI 可读可操作的结构化工具，并在不可逆操作前请求确认 |
| 截图不规范 | 拉伸、模糊、带他人隐私 | 1280×800 原尺寸截取，页面用 example.com 或自己的站点，打码任何真实姓名与账号 |

## 6. 截图怎么拍

窗口宽度拉到 1280 以上，`Ctrl+Shift+Y` 开侧边栏，用系统截图工具框选 1280×800 的区域。五张分镜：

1. 已连接 + 当前页面卡片 + 两条日志
2. 点开某条日志，显示耗时与返回内容
3. 执行中的状态（`正在执行 click`）
4. 设置弹窗（端口 / 快照上限 / 自动连接）
5. 风险闸门对话：模型问「即将点提交订单」，你回复同意

第 5 张拍聊天界面即可，不必露出真实账号名。

## 7. 想让审核更好过，可选的工程改动

按性价比排序：

1. **把 `<all_urls>` 换成按需注入**：移除声明式 `content_scripts`，改用 `activeTab` + `chrome.scripting.executeScript`，用户点图标才授权当前页。安装警告从「所有网站」降级为「点击时」，审核显著变快。代价：切标签页后需重新点一次图标，多标签连续操作体验变差——这也是我们目前保留广域权限的原因。
2. **加一个「演示模式」**：桥连不上时，用扩展内的假数据把面板跑起来（明确标注演示）。审核员 5 分钟内能看到界面在工作，直接消掉「无功能」风险。需要改 `panel.js`，建议同时加一条设置项，默认关闭。
3. **把桥发到 npm**：审核员 `npx navi-browser-bridge` 一条命令就能起桥，比 `git clone` 友好。发布前把 `bridge/package.json` 的 `private` 去掉（目前已是公开字段全齐的形态）。

## 8. 上架之后

- 改版本号只改 `extension/manifest.json` 的 `version`，重新 `node scripts/package.mjs`，上传新包。桥的版本独立演进，不必同步。
- 新增权限会**禁用现有用户的扩展**直到他们重新同意，能不新增就不新增。
- 政策实质变更（本篇 §5 任一条）要同步更新 `PRIVACY.md` / `PRIVACY.en.md` / `docs/privacy.html` 的日期与内容，并在更新说明里写出来。
