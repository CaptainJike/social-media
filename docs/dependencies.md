# 组件来源和边界

| 组件 | 本项目用途 | 升级或替换 |
| --- | --- | --- |
| [openid-client](https://github.com/panva/openid-client) 6.9.1 | MIT，团队入口按部署方选定的身份源验证授权码、PKCE 与 ID Token。个人模式不初始化身份连接。隔离回归注入模拟身份源，不传素材、业务数据和真实凭据 | 锁文件固定依赖。启用真实身份前需单独核对身份服务的采购、地域和数据去向。替换时重新验证 issuer 与 subject 映射、回调、撤权及会话，不能按邮箱接管旧身份 |
| [pixverse-cleaner](https://github.com/erikirby/pixverse-cleaner/tree/d627157) | 沿用本地定制的字幕编辑器、渲染、视频探测、母图修复、语音分句和增强网络加载代码。按职责拆分到 modules/editor、modules/transcription、modules/enhancement 和独立工作进程 | 保留 [MIT 声明](../modules/enhancement/LICENSE.pixverse-cleaner)。不依赖原仓库、原 Web 服务或其虚拟环境 |
| [media-parser](../vendor/media-parser/NOTICE.md) | 精简解析器，适配层位于 modules/extraction | 以 REVISION 和许可证为准。升级需重测静态页面、拒绝非公开目标和文件大小限制 |
| [抖音上传助手](https://github.com/CaptainJike/social-media-upload-douyin/tree/517a728ec6cfbb388800543e4929b2bbffdd40e1) | 复用 [Python 核心及 MIT 声明](../modules/publishing/douyin_upload.py) 和模拟页面。移除 CLI 与命令生成页，改用本机管道、工作台确认、账号浏览器目录、SQLite 选片防重和封面复核。可选 Python Playwright 与 greenlet 使用项目虚拟环境，浏览器另装，成本为本机存储、算力和上传流量 | 查重时标题送往抖音，用户另行确认选片后才提交视频及所选文案与封面。升级时核对页面控件与回读逻辑，运行离线回归。停用后仍可下载原件手动发布 |
| [SocialScript](https://github.com/Fuqianjiao/SocialScript/tree/c5d0493) | 借鉴发布文案和口播分开处理的思路 | 独立实现，无原项目运行依赖 |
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
