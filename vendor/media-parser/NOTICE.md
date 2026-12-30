# media-parser 后端依赖

来源为 [ucmao/media-parser](https://github.com/ucmao/media-parser/tree/3bba2d58e6d5a3346752bee2978e4b793536af63)，原作者 ucmao，按 [MIT 许可](LICENSE) 保留上游声明。精确提交见 [REVISION](REVISION)。

本目录从该提交提取下列文件。工作台的接口和适配代码位于工作台自己的 modules/extraction/ 目录。

- `configs/` 下的包入口、站点映射、常量与本地兼容日志入口
- `src/` 的包入口、解析器注册表、`utils/parser_transport.py` 与所需的 `parsers/` 模块
- `utils/` 的包入口、`web_fetcher.py` 与 `html_video_extractor.py`

发行清单另行排除含上游应用密钥或签名参数的央视、剪映、酷狗音乐、快影、闲鱼和新片场专用模块。干净安装时这些来源只使用公开页面元数据，可能无法取得媒体。已有本地模块不进入 Git 或源码包。

本地版按平台归集精确域名，复用浏览器标识、匿名 JSON 请求、链接参数与通用字段读取，移除上游后台凭据、环境文件加载、代理池分支和文件日志。新增本地 `utils/page.py`，统一通过 lxml 读取公开网页，移除 Beautiful Soup 和 Soup Sieve。通过 page_value 统一读取页面赋值中的 JSON，不执行页面脚本。复用页面请求、分享页跳转、嵌套媒体字段遍历、歌词时间码和分集解析，作者信息只提取工作台使用的显示名。仅保留匿名解析及单次请求的会话与超时控制。

未引入上游网站、管理端、Flask 服务、用户、支付、数据库或代理池。未引入 `douyin`、`xigua`、`toutiao`、`tencent_channel`、`yangshipin`、`pinduoduo`、`doubao`、`fanqie` 的专用解析器及关联脚本。对应站点只尝试读取公开网页。

`requirements.txt` 和 `requirements.lock` 为本地精简的依赖清单。升级时需同步更新提交号、许可与依赖，核对平台表和海螺公开分享页字段，再按[工作台后端说明](../../README.md)运行离线测试。
