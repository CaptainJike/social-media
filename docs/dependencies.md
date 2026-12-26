# 组件来源和边界

| 组件 | 本项目用途 | 升级或替换 |
| --- | --- | --- |
| [pixverse-cleaner](https://github.com/erikirby/pixverse-cleaner/tree/d627157) | 沿用本地定制的字幕编辑器、渲染、视频探测、母图修复、语音分句和增强网络加载代码。按职责拆分到 modules/editor、modules/transcription、modules/enhancement 和独立工作进程 | 保留 [MIT 声明](../modules/enhancement/LICENSE.pixverse-cleaner)。不依赖原仓库、原 Web 服务或其虚拟环境 |
| [media-parser](../vendor/media-parser/NOTICE.md) | 精简解析器，适配层位于 modules/extraction | 以 REVISION 和许可证为准。升级需重测静态页面、拒绝非公开目标和文件大小限制 |
| [SocialScript](https://github.com/Fuqianjiao/SocialScript/tree/c5d0493) | 借鉴发布文案和口播分开处理的思路 | 独立实现，无原项目运行依赖 |
| [OpenTV](https://github.com/nexu-io/opentv) | 可选。按账号读取工程、画布和导出内容，跳转画布需要本机服务 | 适配逻辑见 [integrations/opentv](../integrations/opentv/index.mjs) |
| [Concat](https://github.com/jub0t/Concat) | 可选。按账号只读汇总工程信息，不编辑时间线 | 文件格式见 [integrations/concat](../integrations/concat/index.mjs) |
| Codex | 可选。启用账号内任务队列，由用户复制接续说明到本机会话 | 无 SDK、账号凭据或自动调用，关闭后本地制作与审片照常可用 |
| 制作工具 | 独立实现八维试评、口播检查、计时、亮度差采样与接缝检查，复用本机 FFmpeg。工具样例和已采集榜单分开展示 | 无需原工具目录或云端服务，不调用声音克隆、外部生成或付费接口 |
| Ego Lite | 本地合成上传测试辅助 | 可选，不传递账户凭证 |
| FFmpeg、FFprobe、uv、Node.js | 本地运行工具 | 用户环境提供，不包含在源码包中 |

前端使用 package-lock.json，Python 使用 requirements.in 与 requirements.lock。基础环境只安装解析器依赖，按需安装的字幕、语音与增强组件共用锁定版本。安装入口见 [README](../README.md#本地工具按需安装)。模型选择与来源见 models/manifest.json，分发权重前必须另行核对相关授权。核心目录不得直接导入个人工作区或上游仓库。
