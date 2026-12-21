# 来源、致谢与改动记录

这个项目和文字游戏版 `coplay-aru-fork` 是分开的两个项目。下面把「真正复用了的代码」「使用的运行依赖」「只读过、没有拿来用的资料」分开写，避免把参考误写成来源。

## 复用并改写的代码（MIT）

### Coplay

- 原项目：[CabowithKai/coplay](https://github.com/CabowithKai/coplay)
- 作者：CabowithKai
- 许可：MIT，原版权与许可文本保留在根目录 `LICENSE`。

### Coplay Aru Fork（本地文字游戏二改版）

本项目复用了 Coplay Aru Fork（MIT）中由 DeepSeek Harness 的 DeepSeek 模型编写的本地底座代码，再为多类型游戏改写。它不是 Coplay 原作者的官方版本；上游 Coplay 的原版权同上。

实际复用并修改的地方：

- `local/aru/wake-client.mjs`：通过 Aru Host 触发器发送加密短消息。基本沿用原实现。
- `local/mcp/`：搭档可调用的本机工具接口（Streamable HTTP）。沿用协议处理，改写工具说明并新增 `game_state`。
- `local/eyes/`、`local/public/`、`local/runtime/`：按需窗口截图、本地电脑聊天窗及设置/状态/聊天记录的本地存储。沿用并改写了文字、默认端口与节奏设置。
- `local/core/`：原来的「叫醒、已读、不丢未读」逻辑被改造成通用事件版：
  - 原来按文字台词/选项累计；现在普通事件与台词累积，**每回合的普通选项、选牌动作和状态变化不再立即叫醒**。
  - 新增「攒够后等操作安静下来」和「两次主动叫搭档之间有冷却」。
  - 新增独立的最近状态快照（`game_state`），不混入剧情日志；新增 `milestone` 大事优先。
  - 原来的三套进度（已读 / 知道过 / 已通知）、一轮只等一个回复、电脑窗消息优先且不串线等逻辑保留。
- `local/core/worldbook.mjs`：以文字游戏版的通用世界书为底稿，按本项目的「一起探索、不剧透、不主动攻略、按需截图、回复回电脑窗」规则改写。
- `local/adapters/event-tailer.mjs`：沿用读取本地 JSONL 的方式，来源白名单改为接受任意声明的游戏适配器。

## 本轮新增功能：没有新增外部代码

以下功能由 DeepSeek Harness 的 DeepSeek 模型为本项目新写，没有复制新的第三方源码，也没有引入新的许可义务：

- 屏幕可见文字采集（含 `RichTextBlock`）、`visible_text` 全量快照，以及“新增可见文字写为 `game_read` 普通事件”。
- 成就定义轮询、`LocalUnrealParam` 解包、只读已解锁成就、`game_achievements` 工具与 5 秒游戏心跳。
- 读档／回退的“读档了”按钮、旧轮次作废、旧日志清理和提醒。

它们只用到了 UE4SS 已提供的 Lua 反射接口，以及上面“只读过的资料”中已经列出的游戏字段名/引擎类名（例如 `UBCS_AchievementSubsystem`、`TextBlock`、`RichTextBlock`）。字段名和接口行为是对游戏互操作所需的事实，不是复制代码。除原有的 Coplay / Coplay Aru Fork（MIT）和 RE-UE4SS（MIT）外，没有新增要致谢的代码来源。

## 运行依赖

### RE-UE4SS

- 项目：[UE4SS-RE/RE-UE4SS](https://github.com/UE4SS-RE/RE-UE4SS)
- 使用版本：官方 `v4.0.0` 发布包 `UE4SS_v4.0.0.zip`
- 许可：MIT
- 用途：加载本项目的只读 Lua 读取模组。UE4SS 是可单独安装、可移除的游戏模组加载器；本项目只写了 `adapters/pukey-goddess/lua/main.lua`，没有复制 UE4SS 的源码或把它打包进仓库。
- 安装脚本会核对官方压缩包的 SHA-256：`251ad0d1381a241750e036f5918cbf2b5d7ec58ebc608cb2dd09d459d0c81e45`。

## 只读过的资料（没有复制代码）

这些资料帮助确认「哪款游戏、哪个字段、什么线索」；没有把它们的源码、二进制或游戏素材放进本项目。正式代码来源以上面两节为准。

- [ckccbaize/PukeyModKit](https://github.com/ckccbaize/PukeyModKit)：未找到许可证。只读了文档和协议/字段名，确认游戏里对白子系统、可见选项控件、状态字段叫什么；没有复制它的 Lua 框架或 SDK 文件。类名、属性名属于对游戏互操作的事实。
- [Unnori/cortico-world-dgr](https://github.com/Unnori/cortico-world-dgr)：代码/文档 MIT。读了它对对白、状态和 UI 焦点的协议说明及内部符号记录，帮助交叉核对字段；没有复制它的求解器、自动操作、原生桥接或界面代码。
- [NagiBridge](https://github.com/Rina-nagi/NagiBridge)：只读看了它「游戏内模组出事实、本机接口给外部 AI、实时状态与事件」的接口思路；没有复用它的 C# 代码或游戏内控制动作。另一个 Remix 二改采用 PolyForm Noncommercial 1.0.0，本项目不包含它。

## 边界

本项目不包含任何游戏本体、语音、图片、剧本全文、存档、账号、口令、局域网地址或本机绝对路径。游戏读取只发生在玩家自己的电脑上，只读当前已经显示给玩家的内容。
