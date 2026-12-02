# AI_Chat

个人ai聊天app支持自定义模型 和图片上传识别

使用 React Native、Expo 和 TypeScript 开发。手机直接连接用户配置的 OpenAI 兼容接口。

项目的生产质量门槛见 [生产质量标准](docs/production-quality-standard.md)，最近一轮检查结果见 [生产审查记录](docs/production-audit-2026-12-02.md)。

## 当前功能

- 配置 API Key、Base URL 和模型 ID，支持文字连接测试。
- OpenAI 和 DeepSeek 分别保存地址、Key 和模型，在聊天顶部快捷切换。
- 聊天输入区可对单条消息开启联网搜索，支持打开回复中的网页引用。
- 新对话优先显示游戏攻略、代码知识、旅游攻略和实时新闻，全部场景也包含娱乐攻略和日常小知识。
- 从服务商获取模型列表，支持搜索、选择和刷新，也可手动填写模型 ID。
- 多轮文字聊天、流式回复、停止生成和失败重试。
- Markdown 回复排版，支持标题、加粗、列表、引用、链接，以及可横向滚动的表格和代码块。
- 自动控制请求上下文，展示消息或图片被省略时的提示。
- 混合式长对话上下文：保留近期原文、按问题召回较早对话，并可选整理带原文引用的记忆。
- 相册选图、压缩、预览和图片问答，每条消息可附带一张图片；启动时清理未被会话引用的残留图片。
- 本地保存会话，支持新建、切换、单条删除和批量删除。
- 手机端使用系统安全存储保存 Key，普通本地存储仅包含接口配置和聊天记录。

## 本地启动

需要 Node.js 22.13 或更高的受支持版本，推荐 Node.js 22 LTS。

```sh
npm ci
npm start
```

手机安装与项目 SDK 匹配的 Expo Go，手机和电脑连接同一个局域网，扫描开发服务器二维码。安卓也可以在启动页按 `a`，使用已安装的 Android 模拟器。

```sh
npm run android
npm run ios
npm run web
npm run typecheck
```

`npm run ios` 通过 iOS 模拟器启动需要 macOS。Windows 上可以运行开发服务器，使用 iPhone 的 Expo Go 访问。

## 配置自己的 API

在 App 右上角进入「API 配置」，先选 OpenAI 或 DeepSeek，再填写地址和 Key，点击「获取模型列表」，搜索并选择聊天模型后保存。也可以直接填写模型 ID。两个服务商分别保存配置，保存时将选中的服务商设为当前使用项。

OpenAI 默认地址为 `https://api.openai.com/v1`，DeepSeek 默认地址为 `https://api.deepseek.com/v1`，均可修改为自己的兼容接口。配置过的服务商可以从聊天顶部的模型名称处快捷切换。首次升级会自动迁移原有单服务商配置，包括自定义地址和 Key。

保存后的 API Key 在配置页只显示固定遮罩。点「更换 Key」可输入新值，点「保存配置」后生效。点「删除 Key」并确认会立即清除该服务商的 Key，地址和模型设置会保留。

| 字段 | 示例 |
| --- | --- |
| Base URL | `https://api.openai.com/v1` |
| API Key | 你自己的服务商密钥 |
| 模型 ID | 服务商控制台中支持 Chat Completions 的模型 ID |

基础地址会自动追加 `/chat/completions`，只填域名时默认使用 `/v1/chat/completions`。也可以填写完整的 Chat Completions 请求地址，或使用类似 `/api/paas/v4` 的自定义路径。

模型列表通过同一基础路径的 `GET /models` 获取，使用填写的 Key 认证。例如 `/v1/chat/completions` 对应 `/v1/models`。获取列表无需预先填写模型 ID。服务商返回的模型列表会去重并按名称排序，修改地址或 Key 后需要重新获取。服务商未开放模型列表接口时，可以手动填写。模型的图片输入能力以服务商说明为准。

聊天通过 `POST /chat/completions` 调用。图片使用 `image_url` 内容块发送，手机端将图片转换为 JPEG，最长边限制为 1600 像素，并使用 Base64 传输。需要服务商和模型支持图片输入。

「测试连接」会发送一次简短的文字请求，费用遵循服务商定价。图片能力需要在聊天中实际发图验证。模型调用费用由用户自己的 API 账户承担。

## 同一会话切换模型

同一会话可以切换服务商或模型，下一条消息会将当前对话历史发送给选中的服务商。正在生成回复时，需先停止生成或等待回复结束再切换。每条新回复保存并显示实际使用的服务商和模型。

「图片输入」开关默认开启，需根据服务商对所选模型的说明调整。DeepSeek 官方的 `deepseek-flash` 支持图片输入，其他模型请查看对应文档。关闭图片输入后，如果本次实际携带的上下文中包含图片，发送前会提示切换模型或新建文字对话。

## 联网搜索

点聊天输入区下方的「联网搜索」，再发送需要核实最新资料的问题。每次只对下一条成功发送的消息开启。引用来自服务商返回的网页资料，可点开原文，也会随对话保存和备份。展开回复下方的「网页来源」可先查看网页标题和域名。

使用 OpenAI 官方地址时，请选择支持 Responses API 网页搜索的模型。使用 DeepSeek 官方地址时，可选择 `deepseek-flash` 或 `deepseek-v4-pro`。DeepSeek 根据问题决定是否使用工具，未使用时回复会明确标记。若本次需要发送图片，DeepSeek 搜索请选择 `deepseek-flash`。 [OpenAI 网页搜索](https://developers.openai.com/api/docs/guides/tools-web-search) · [DeepSeek 网页工具](https://api-docs.deepseek.com/guides/web_tools/)

使用 OpenAI 兼容中转站时，先向服务商确认配置的模型和 Key 支持 `POST /responses` 的 `web_search` 工具。在「设置 → OpenAI」填写中转站的 HTTPS 地址，打开「中转站联网搜索」并保存。应用会保留中转站的域名或 IP、端口和路径前缀。例如 Base URL 为 `https://relay.example/api/v1` 时，搜索请求发送到 `https://relay.example/api/v1/responses`。只开放 `/chat/completions` 的中转站仍可普通聊天。设置页的「测试连接」验证的是普通文字聊天，联网能力可用一条需要最新资料的问题验证。回复出现「已联网搜索」后，可展开「网页来源」核对出处。

搜索使用当前服务商的 API Key 和聊天上下文，可能增加 API 用量。请求失败后可选择「联网重试」或「普通重试」。

### 使用 Exa Lite 独立搜索

在「API 配置 → 独立联网搜索 · Exa Lite」打开开关，填入 Exa API Key，点「保存 Exa 设置」。联网消息会向 Exa 发送当前文字问题，最多查一次并取回 5 条网页摘录。App 会把摘录作为资料交给当前聊天模型，网页链接可在回复下方展开。中转站只支持普通聊天也可以使用。关闭 Exa 后，支持原生搜索的服务商仍可通过「联网搜索」查询。Exa Lite 使用缓存里的网页摘录，报道、票价和公告仍应打开原文核对。[Exa 搜索文档](https://exa.ai/docs/search/quickstart)

App 默认每月最多登记 2,000 次 Exa 请求，可以把上限调低。按 UTC 月份和本机安装计数，接近上限会提示，达到上限或无法保存计数时停止 Exa 请求。请求先计数再发送，超时、取消和返回错误也可能占用本机次数。更换或删除 Exa Key 不会清零。同一 Exa 账户在其他设备、浏览器或工具的使用量请在 Exa 账单查看。Exa 免费额度和模型 API 费用分别计算。[Exa 定价](https://exa.ai/pricing/) · [Exa 控制台](https://dashboard.exa.ai/)

Exa Key 与聊天模型 Key 分开配置，手机端存入系统安全存储，保存后可更换或删除。在 Web 预览中刷新后需重新输入。独立搜索只发送当前文字问题，会过滤可识别的密钥，不发送对话历史和图片。附图提问请写明要搜的内容，图片仍按模型的图片能力发送给聊天模型。

## 提问场景

在新对话可直接选择游戏攻略或代码知识。点「全部提问场景」，可在「娱乐」下选择游戏攻略或娱乐攻略，在「知识」下选择代码知识或小知识。已有对话可点输入框下方的「提问场景」。选择后输入框会给出提问示例，保留原有草稿，准备好后再发送。场景只应用于这条消息。

- **游戏攻略**先核对游戏、平台和版本或赛季，再给出前置条件、步骤和配装建议。版本变更优先核对官方补丁公告，打法参考注明适用版本的攻略。
- **代码知识**先给结论或排错步骤，再按用户的语言与环境补最小示例、适用版本和验证方法。默认关闭联网，查新 API 或版本兼容性时可以手动开启。
- **旅游攻略**按目的地、日期、人数和预算组织路线，优先核对开放时间、票价与预约。
- **娱乐攻略**按城市和日期比较演出、展览或周末去处，优先查场馆与主办方公布的场次和票务信息。
- **小知识**先给简短结论，再解释原理，按需补充例子。默认关闭联网搜索。
- **实时新闻**优先查官方消息、当事方原始材料和可靠报道，区分事件时间、报道时间与未确认进展。

游戏、旅游、娱乐和新闻会在支持搜索的配置下为本条预选联网，可以手动关闭。搜索不可用或关闭时，输入区会提示无法实时核实，模型仍可提供背景和查证渠道。相关请求会以设备日期和时区帮助理解「今天」「周末」等相对时间。

## 长对话上下文

每个服务商配置有独立的输入预算和输出长度预留。发送时预留 15% 输入空间以吸收图片估算、消息格式和兼容接口之间的差异。当前选择最近 12 轮原文，并使用 BM25 相关性评分和 MMR 去重，从较早对话中找回最多 2 轮相关内容。近期原文和召回内容一起受预算限制。最多发送 2 张图片，超出的历史图片会用占位文字说明。超长的新消息会在发送前提示。

token 数由 `gpt-tokenizer` 的 GPT tokenizer 估算，图片按保守值估算。DeepSeek、自定义模型或中转服务的切词和图片计费可能不同，所以界面显示的是约数，服务商返回的实际用量才是准数。输入预算默认 12k，可在 API 配置中选择 6k、12k 或 24k。回复长度预留可选择 1k、2k 或 4k。模型上下文较小时选较低输入预算。

API 配置中的「整理较早对话」默认关闭。开启后，每当有足够的较早用户消息需要归档，应用会通过当前选中的服务商发送一小批用户文字，整理成目标、偏好、决定、事实和待办，并保存来源消息 ID 与原文引用。助手回复不会被当作长期事实来源。应用会校验引用是否仍能在本地用户原文中找到，过滤明显的密钥格式，并允许后续有原文依据的更正替换旧记忆。上下文会同时提供原文引用，提醒模型以用户原话为准。图片像素不会发给摘要请求。摘要失败时仍用近期原文和相关历史继续回答。

开启记忆整理会产生额外 API 用量，聊天原文仍会发送给你当前配置的服务商。记忆保存在本地会话记录中。关闭该开关后不再请求摘要，已有记忆也不会加入模型上下文。你可以删除会话来删除对应记忆。切换 OpenAI 和 DeepSeek 后继续使用同一会话记忆，但请求会发送到新选择的服务商。

输入框上方显示下次请求的估算 token、记忆条目和历史召回数量。回复中会记录该次请求的上下文摘要。失败重试会重新计算上下文。

## 构建安卓 APK

推送到 `main` 后，GitHub Actions 会自动构建可直接安装的 Android 预览 APK。登录 GitHub，打开成功的运行记录，在 Artifacts 区域下载 `AI-Chat-android-preview`，解压后安装 `AI-Chat-android-preview.apk`。压缩包内含 `SHA256SUMS.txt`，产物保留 7 天。也可以在工作流页面手动运行。 [Android preview APK 工作流](https://github.com/2022cainiao/AI_Chat/actions/workflows/android-apk.yml)

项目已提供 EAS 的 `preview` 配置。使用自己的 Expo 账号登录并关联项目后，可以执行以下命令。

```sh
npx eas-cli login
npx eas-cli build:configure
npx eas-cli build --platform android --profile preview
```

上述云端构建流程需要 Expo 账号。当前 Android 包名和 iOS Bundle ID 为 `com.cainiao.aichat`，正式发布前可以按需要调整。

## 项目结构

```text
App.tsx                        应用入口
src/components/ChatScreen.tsx  聊天、选图与图片预览
src/components/SettingsModal.tsx API 配置与连接测试
src/components/ProviderPicker.tsx 已保存服务商快捷切换
src/components/ProviderIcon.tsx 官方服务商图标
src/components/MessageMarkdown.tsx 手机端 Markdown 回复排版
src/components/HistoryModal.tsx 本地会话管理
src/hooks/useChat.ts            会话状态和请求生命周期
src/services/openai.ts          OpenAI 兼容请求
src/services/images.ts          图片压缩和本地图片管理
src/services/storage.ts         安全存储和会话持久化
src/services/backup.ts          手机端备份文件分享与恢复
src/lib/openai-protocol.ts      地址处理和 SSE 事件解析
src/lib/backup-format.ts        备份归档结构与校验
src/lib/backup-recovery.ts      恢复写入及中断清理
src/lib/providers.ts            服务商默认配置、迁移与图片能力检查
src/lib/context.ts              上下文选择、图片限制与 token 估算
src/types.ts                   数据类型
```

## 当前范围

目前支持 OpenAI、DeepSeek 两个服务商配置，普通聊天使用 OpenAI 兼容的 Chat Completions 协议，联网搜索可使用服务商的 Responses API 或独立的 Exa Lite 搜索。助手回复使用 Markdown 排版，用户消息按原文显示。代码块和表格支持手机横向滚动。回复中的图片语法显示图片说明文字，HTTP/HTTPS 链接可打开。应用图标采用冰蓝底、蓝紫色与白色双卡片及三个输入圆点，提供安卓自适应图标、主题图标和网页 favicon。实际服务商的文字、图片和流式兼容性需要结合用户的 Key 联调。

服务商图标位于 `src/components/ProviderIcon.tsx`，保留原始 SVG 和原色。OpenAI Blossom 来自 [OpenAI 官方品牌资源](https://cdn.openai.com/brand/openai-logos.zip)，DeepSeek 图标来自 [DeepSeek 官方仓库](https://github.com/deepseek-ai/awesome-deepseek-integration/blob/main/docs/_logo%20svg/ICON.svg)。各商标及图标归对应权利人所有。

网页构建用于界面预览。网页 Key 只保留在本次会话，图片不保证刷新后可用，接口请求受浏览器跨域规则限制。手机端的图片保存在应用文档目录。被选入请求上下文的历史图片会再次发送，多轮对话会增加 API 使用量。

聊天和配置默认保存在设备本地，图片与聊天内容在调用模型时发送至用户配置的服务商。请使用自己信任的服务商。

卸载应用或更换手机可能导致本地聊天、图片和配置丢失。在 Android 或 iOS 的「历史对话」中点「导出备份」，勾选对话后点「导出所选」。可以搜索后勾选，也可以全选。ZIP 未加密，包含所选对话的聊天原文、图片和会话记忆，请保存到可信位置。设置中的 API Key 不会被导出，聊天原文中手动输入的内容会原样保留。ZIP 文件、解压后的归档内容及恢复写入的图片总量均以 100 MB 为上限，实际恢复还受设备可用存储和单会话大小影响。

恢复会合并历史。首次恢复遇到本机已有的会话 ID 时，会保留原记录并另建恢复副本。再次选择内容完全相同的 ZIP 时，只恢复本机已删除的会话，仍在本机的会话会被跳过。重新导出的 ZIP 可能被识别为新备份。

当前原生构建的最低目标为 Android 7.0（API 24）和 iOS 16.4，安装和启动结果见 [设备验证待办](docs/device-validation-backlog.md)。

## 查找和重命名历史对话

「历史对话」会即时筛选标题。点「搜索消息正文」或提交搜索，可同时查找保存的用户消息和助手回复。匹配支持中英文、大小写和全角半角，搜索在本机逐段读取，对话图片内容和会话记忆摘要不参与匹配。清空搜索可回到完整列表。

点会话旁的铅笔按钮可修改标题。标题最长 100 字符，保存后保留原有消息和排序日期。保存失败时可继续编辑或取消。新聊天、备份和恢复入口在完整列表中显示。

在「历史对话」点「批量删除」，逐条勾选或全选当前列表，再点「删除所选」并核对数量。切换搜索条件会保留已勾选的对话，底部会提示有多少段已选对话未出现在当前结果中。取消确认可返回调整选择。确认后会删除所选对话和会话记忆，仍被其他对话使用的图片会保留。

项目下载的依赖、工具和其他外部资源记录在 [项目下载清单](docs/dependency-downloads.md)。

## 自动检查

GitHub Actions 会在推送到 `main` 或提交 Pull Request 时运行 TypeScript 检查、单元测试、合成长对话容量测试、Expo 依赖检查、生产依赖审计，以及 Android、iOS 和 Web bundle 导出。测试使用模拟数据，不需要真实服务商 API Key。真实手机、低存储、断网和辅助功能回归见 [设备验证待办](docs/device-validation-backlog.md)。

## 许可证

沿用仓库的 Apache-2.0 许可证，详见 [LICENSE](LICENSE)。
