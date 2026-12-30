# 组件来源和边界

| 组件 | 本项目用途 | 升级或替换 |
| --- | --- | --- |
| esbuild（MIT） | 本机打包页面、按需加载样式并生成资源清单，取代 Vite 和 Rollup。只处理公开源码 | 版本见 npm 锁文件。升级或回退时同步构建脚本、页面入口和锁文件，复验懒加载和字幕编辑器 |
| [NumberFlow](https://number-flow.barvian.me/)（MIT） | 首页四项计数使用 `@number-flow/react` 和 `number-flow` 0.6.2（© 2024 Maxwell Barvian），间接依赖 `esm-env` 1.2.2（MIT，© 2022 Benjamin McCann）。许可证随 npm 包安装。只在本机渲染已有数字，无额外请求或存储 | 升级时核对锁文件，复测跨位数、未变化同步和减少动态效果。移除时在 overview.jsx 显示原始计数，去掉相关导入和安装检查，更新 npm 锁文件 |
| [pixverse-cleaner](https://github.com/erikirby/pixverse-cleaner/tree/d627157) | 沿用本地定制的字幕编辑器、渲染、视频探测、母图修复、语音分句和增强网络加载代码。按职责拆分到 modules/editor、modules/transcription、modules/enhancement 和独立工作进程 | 保留 [MIT 声明](../modules/enhancement/LICENSE.pixverse-cleaner)。不依赖原仓库、原 Web 服务或其虚拟环境 |
| [media-parser](../vendor/media-parser/NOTICE.md) | 精简解析器，适配层位于 modules/extraction | 以 REVISION 和许可证为准。升级需重测静态页面、拒绝非公开目标和文件大小限制 |
| [抖音上传助手](https://github.com/CaptainJike/social-media-upload-douyin/tree/517a728ec6cfbb388800543e4929b2bbffdd40e1) | 复用 [单视频流程及 MIT 声明](../modules/publishing/douyin_upload.mjs) 和模拟页面。移除 CLI 与命令生成页，改用本机管道、工作台确认、账号浏览器目录、SQLite 选片防重和封面复核。与浏览器测试共用 Node.js playwright-core，旧 Python 入口转发到同一进程，浏览器另装，成本为本机存储、算力和上传流量 | 查重时标题送往抖音，用户另行确认选片后才提交视频及所选文案与封面。升级时核对页面控件与回读逻辑，运行离线回归。停用后仍可下载原件手动发布 |
| [SocialScript](https://github.com/Fuqianjiao/SocialScript/tree/c5d0493) | 借鉴发布文案和口播分开处理的思路 | 独立实现，无原项目运行依赖 |
| [Infinite Canvas v1.1.0](../vendor/infinite-canvas/NOTICE.md)（MIT） | 复用计划步骤读取、待确认状态判断与渠道模型名整理。参考上游 text-agent 的串行工具调用、结果回传和审批暂停，在[本地执行循环](../modules/topics/tool-loop.mjs)中限制工具权限、调用次数和上下文。工作台负责模型请求、工具校验、账号隔离与恢复，无上游进程、额外包或数据传输 | 版本和源码位置见许可说明。升级或替换三个函数时运行 Agent、模型和浏览器测试。画布仍使用 OpenTV |
| [OpenTV](https://github.com/nexu-io/opentv) | 可选。按账号读已有工程，自动接收正式导出，另通过本地 MCP 创建独立画布和素材节点。跳转已关联画布需要本机服务 | [读取](../integrations/opentv/index.mjs)与[建画布](../integrations/opentv/storyboard.mjs)分开。以实际工具列表和节点回读为准 |
| [Concat](https://github.com/jub0t/Concat) | 可选。只读汇总旧工程，[自动回传](../integrations/exports.mjs)已绑定工程的成片。通过官方 MCP 独立进程生成新时间线、导入素材、写字幕和回读核对 | [读取](../integrations/concat/index.mjs)与[建工程](../integrations/concat/timeline.mjs)分开。使用 0.2.15 测试，未复制或打包上游代码 |
| [OpenAI Responses API](https://developers.openai.com/api/docs/guides/structured-outputs) | 可选付费分析。使用 Node 原生请求，按账号配置模型与推理强度，逐次确认发送范围。密钥只在服务内存中 | 更换模型先核对结构化输出与推理参数，停用时清除密钥。可改为本地推理或手写 |
| [llama.cpp b13368](https://github.com/ggml-org/llama.cpp/releases/tag/b13368) 与 [Qwen3 4B Instruct](https://ollama.com/library/qwen3:4b-instruct) | 可选本机分析。按需下载 macOS arm64 运行包与 GGUF 权重，分别遵循 MIT、Apache 2.0。约 2.52 GB 下载，运行时占用本机内存与算力。临时输入放在账号目录，任务结束清理，无常驻服务 | 版本与摘要见模型清单。升级时核对许可证、输出标记、指令格式和结构约束，用合成样本复验。退出时停止推理，可单独移走对应 .tools 版本目录和 models 权重，已有分析卡仍可用 |
| Codex | 可选。启用账号内任务队列，由用户复制接续说明到本机会话 | 无 SDK、账号凭据或自动调用，关闭后本地制作与审片照常可用 |
| 制作工具 | 独立实现八维试评、口播检查、计时、亮度差采样与接缝检查，复用本机 FFmpeg。工具样例和已采集榜单分开展示 | 无需原工具目录或云端服务，不调用声音克隆、外部生成或付费接口 |
| Ego Lite | 本地合成上传测试辅助 | 可选，不传递账户凭证 |
| FFmpeg、FFprobe、uv、Node.js | 本地运行工具 | 用户环境提供，不包含在源码包中 |

两个外部程序按各自项目许可独立安装和升级。仅用 [本地标准输入输出](../integrations/editor-mcp.mjs) 连接，不转发工作台中的密钥或账号凭据。生成操作不调用模型，新增开销来自本机算力和工程存储。卸载外部程序后可用本地 FFmpeg 和字幕编辑器继续。升级后可设置两个程序入口，运行 `STORYBOARD_TEST_EDITORS=1 node --test tests/storyboard.test.mjs`，使用临时账号和合成素材核对两条联动链路。

前端使用 package-lock.json，Python 使用 requirements.in 与 requirements.lock。基础环境只安装解析器依赖，按需安装的字幕、语音、增强与上传组件共用锁定版本。安装入口见 [README](../README.md#本地工具按需安装)。模型选择与来源见 models/manifest.json，分发权重前必须另行核对相关授权。核心目录不得直接导入个人工作区或上游仓库。

## 工作台动效

首页首屏直接显示本账号的真实数量。后续更新时数字按增减方向滚动 360 毫秒，增减位淡入淡出 140 毫秒。链接的可访问名称始终包含当前数值。费用、时间码和视频编辑区保持原有显示方式。

其余效果使用 CSS 和 Web Animations API，下面各库仅作设计参考，没有复制源码或增加运行依赖。

- 参考 [Motion 的共享布局](https://motion.dev/docs/react-layout-animations)，导航高亮和页签下划线从上一次可见位置移动，随距离用时 180 至 260 毫秒。快速反向切换时从途中的位置接续。按钮和文字始终留在原位。
- 参考 [Animate UI 的按压反馈](https://animate-ui.com/docs/primitives/animate-ui/button) 和 [Bézier Easing](https://github.com/gre/bezier-easing)，主按钮按下用时 80 毫秒，松开轻微回弹 180 毫秒。弹窗与提示进入用时 200 毫秒，关闭时立即释放焦点。同步转圈延后 120 毫秒，短请求不闪烁。
- 参考 [React Bits 的星空交互](https://reactbits.dev/backgrounds/galaxy) 和 [Magic UI 的卡片光效](https://magicui.design/docs/components/magic-card)，鼠标移动时只平移、缩放和旋转已有星空画布，统计卡片使用局部光晕。没有常驻绘制循环。系统开启“减少动态效果”时保留静态高亮和操作结果。
- [Liquid Glass React](https://github.com/rdev/liquid-glass-react) 的边缘折射会干扰密集文字，保留原有透明背景。[dnd kit](https://dndkit.com/react/guides/sortable-state-management/) 的可排序交互涉及排序和手势规则，分镜继续使用原有上移、下移操作。
