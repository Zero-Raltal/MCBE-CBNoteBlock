# 在线曲库 HTTP 契约

本文按 [Issue #1](https://github.com/betacarr/MCBE-CBNoteBlock/issues/1) 的曲库范围整理。依据为上游 `cdf6e77` 的 [dev.html](https://github.com/Zero-Raltal/MCBE-CBNoteBlock/blob/cdf6e77/dev.html) 和单文件 `index.html`。仓库没有服务端源码。下文的「确认」指客户端实际发送或读取的内容。示例是本地构造的最小数据，未经线上探测。

开发接入、行为变化、模拟示例和测试命令见[客户端指南](library-client.md)。

## 共同基线的请求与响应

默认 API 根地址为 `https://api.c.zero0.asia`。请求使用路径和查询参数，文本按 `encodeURIComponent` 编码。除投稿外均为 GET。基线的 `apiFetch` 设置 `cache: 'no-store'`，没有主动附加登录凭据。分享站点的地址独立于 API。

| 路径及参数示例 | 客户端读取的成功响应 | 基线超时 | 基线缓存与失败行为 |
| --- | --- | --- | --- |
| `/api/health` | `{"ok":true,"count":15}`，count 为数值 | 2.5 秒 | 不缓存。失败显示离线，count 为 0 时原页面不启用分页 |
| `/api/songs?page=1&size=12&sort=time&order=desc` | 顶层 `ok, items, total, totalPages, sha256?` | 8 秒 | 分页缓存，失败显示列表错误 |
| `/api/search?q=%2342&page=1&size=5&sort=id&order=asc` | 同列表，q 为去首尾空白的名称或 `#ID` 文本 | 8 秒 | 与普通列表分键。输入防抖 250 ms，空查询回到 songs |
| `/api/random?count=5` | `{"ok":true,"data":[…]}`，兼容顶层 `items` 数组 | 8 秒 | 无请求缓存。页面保留推荐用于切换语言，失败仅记警告 |
| `/api/song/42` | `{"ok":true,"data":{…}}`，分享卡片使用曲目元数据 | 8 秒 | 不缓存。详情失败仍尝试下载，回退名为 `song-42` |
| `/api/download/42` | 非空二进制，交给现有 CBND 解析器 | 分享 32 秒，普通选歌无显式上限 | 共享链接走 apiFetch，普通选歌直接 fetch，沿用浏览器默认缓存 |
| `/api/upload/check?sha256=<64 位小写十六进制>` | 顶层 `ok, exists, where?, message?` | 8 秒 | 不缓存。明确重复时停止，原版预检失败仍尝试提交 |
| `POST /api/upload?name=demo.cbnd&sourceType=1&licenseType=2` | 顶层 `ok, status?, id?, name?, quota?` | 30 秒 | 不缓存，不自动重试。待审核和立即发布分开显示 |
| `/api/upload/quota` | `{"ok":true,"data":{"rights":{"sourceMaxLen":200,"sourceRequiredFor":[2,4]}}}` | 16 秒 | 基线首次显示本地投稿区时请求一次，失败沿用默认规则 |
| `/api/announcements?limit=5&offset=0` | `{"ok":true,"data":{"subtitle":"","total":1,"items":[{"date":"2026-01-01","title":"说明","items":[{"html":"内容","highlight":true}]}]}}` | 8 秒 | 追加显示，offset 按实际条目数递增。加载中忽略重复点击，失败显示状态 |

### CBND 文件和许可

下载支持 v1 / v2。上传只发送 v2，不通过配额接口降级。上传前清除正文的来源与许可（TLV 1、4、6），请求参数保留 sourceType、licenseType 和选填 source。服务端把声明保存在数据库，下载时才注入 CBND。`GET /api/upload/check?sha256=…` 的预检值与 `X-Content-Sha256` 都取自同一份去许可的 POST 正文。服务端去重应与入库时未注入许可的版本比较，而不是下载响应的摘要。保留非许可元数据及音符位流，内容相同但编码不同的文件不保证有相同摘要。

曲库、搜索和分享展示以接口中的 sourceType、licenseType、source、licenseURL 为准。推荐缺少详情时请求曲目详情。下载为 CBND 或 NBS 时沿用接口许可；若接口无许可，保留已有的文件许可仅供转存。

### 分页与曲目

页码从 1 开始。横屏每页 12 条，竖屏 5 条。排序字段支持 `id`、`time`、`name`、`duration`、`group`、`downloads`，方向为 `asc` 或 `desc`，默认 `time/desc`。页面把偏好保存在 localStorage 的 `cbnd_api_sort` 和 `cbnd_api_order`。客户端把空结果当成至少 1 页展示。

```json
{
  "ok": true,
  "items": [{
    "id": 42, "name": "测试脉冲", "sec": 2, "group": 1, "tempo": 20,
    "loop": false, "downloads": 0, "geo": "", "sourceType": 1,
    "licenseType": 2, "source": ""
  }],
  "total": 1, "totalPages": 1, "sha256": "page-fingerprint"
}
```

`id` 用于构造下载路径。列表把 `sec` 映射为秒数，`group` 映射为乐器组数，`tempo` 映射为每秒 tick 数，`loop === true` 表示循环。缺少组数、速度、下载量时分别显示 0、20、0。详情卡片可缺部分字段。地域和来源说明按文本显示。

基线有两种不同的校验机制。分页内存缓存最多 30 项，键含页码、大小、关键词、排序和方向。命中时先展示，再追加 `&sha256=<上次指纹或空串>` 校验。服务端可返回 `{"ok":true,"unchanged":true}`，也可返回完整页。sessionStorage 的 `cbnd_api_fp_v1` 保存至多 80 个 URL 指纹。另有 `cbnd_api_etag_v1` 保存至多 60 组 URL、ETag 与 JSON。命中时带 `If-None-Match`，收到 304 复用原响应，缺失正文则无条件重试一次。基线请求抛出网络异常时也会复用对应 ETag 正文。普通 HTTP 错误不走该回退。分页指纹与投稿文件摘要用途不同。

### 当前客户端的分页校验边界

下表描述本分支的客户端行为，线上路径、参数和响应形状沿用上表。普通 URL 指带完整分页、排序及可选搜索条件、未追加 `sha256` 的地址。快照保存通过协议校验的完整页，用来立即显示或离线回退。ETag 是可选的 HTTP 校验器，只能随产生它的 URL 使用。两者的生命周期分开管理。

| 请求及服务端结果 | 客户端如何处理 |
| --- | --- |
| 普通 URL 返回完整页 v1、指纹 fp1、ETag e1 | 按普通 URL 保存 v1 和 e1。没有 ETag 也保存快照 |
| 命中内存页，GET 同一地址追加 `&sha256=fp1` | 不带 e1。收到 `{"ok":true,"unchanged":true}` 时复用 v1 并保留普通 URL 的 e1 |
| 指纹请求返回完整页 v2、指纹 fp2，可带 ETag e2 | 用 v2 替换 v1，清除 e1。e2 属于指纹请求，不能用于普通 URL。下次内存校验可带 fp2 |
| 新客户端从会话恢复 v2 | 先回显，再请求普通 URL。此时没有可复用的校验器，省略 `If-None-Match`。普通 URL 返回完整页后可重新保存对应 ETag |
| 新客户端恢复带 e1 的 v1，普通 URL 返回 HTTP 304 | 使用 `If-None-Match: "e1"` 校验，复用已有页。304 和 unchanged 都不提供新正文，缺少有效快照时最多无条件重取一次，再缺正文则报 `invalid` |

只对相同条件的有效快照提供断网或超时回退，返回值带 `stale:true`。HTTP 失败、业务失败、非法 JSON 或非法页结构分别报告 `http`、`api`、`invalid`，保留原快照。缩页时清除同一服务、关键词、每页大小和排序下的越界页。取消或过期的结果不用于刷新快照。会话存储格式和并发规则见[客户端指南](library-client.md#分页快照与重新验证)。

替换服务端时应始终支持普通 URL 返回完整页，并在列表内容或影响分页的元数据变化时更新指纹和相应的校验器。若未实现指纹，可省略 `sha256`。若跨域环境无法使用 ETag，仍可通过完整页恢复。指纹例值仅用于说明先后关系。

### 投稿与许可

1. 仅本地加载成功且服务在线时显示投稿区。页面使用 `apiBuildCBNDBytes(metadata)` 生成不含许可和来源的 CBND v2，大小上限为 512 KiB。歌名输入框 maxlength 为 120。导入时去掉一次文件扩展名，默认标题和导出共用该名称。手填标题只去掉末尾一个受支持的音乐文件后缀，留空时依次取已处理的文件名、曲谱名、`upload`。客户端给 POST 查询参数 `name` 补上 `.cbnd`。
2. `sourceType` 必选，1 原创，2 二次创作，3 基于公共领域作品的创作，4 转载。`licenseType` 必选，1 CC0，2 署名，3 署名-同种方式共享，4 署名-禁止演绎，5 署名-非商业使用，6 署名-非商业使用-同种方式共享，7 署名-非商业使用-禁止演绎，8 仅限个人学习使用。
3. `source` 去首尾空白，非空时追加到查询参数。默认 2 和 4 必填，1 和 3 选填。校验按 Unicode 码点数计，默认最多 200。配额接口的 `data.rights` 可调整长度和必填类型。
4. 在本地对实际 CBND 字节算 SHA-256。预检 `exists:true` 时不传文件，`where:"review"` 区分审核中重复，其余按 `message` 或已入库重复显示。原版预检发生异常时可不带摘要继续提交，预检 HTTP 失败时可能仍保留摘要。服务端仍须独立查重。
5. POST 正文为 CBND 原始字节，`Content-Type: application/octet-stream`，有摘要时附 `X-Content-Sha256`。成功示例为 `{"ok":true,"status":"pending","id":12,"name":"测试脉冲","quota":{"remaining":2,"maxPerHour":3}}`。`pending` 显示审核编号，其他成功状态按已发布处理。原页面用本机时间估算距下一整点的倒计时。实际读取的余量来自上传响应。README 提及按 IP 每小时限额，具体执行细节需服务端确认。

#### 当前客户端的预检分支

`GET /api/upload/check` 识别 `exists`、嵌套的 `error.code` 和 `error.message`，也兼容顶层 `code`、`message` 及字符串 `error`。明确取消或重复优先于 `exists:false`。以下均为离线模拟结果，尚未确认生产接口会返回所有变体。

| 模拟响应或异常 | 客户端处理 | 文件 POST 次数 |
| --- | --- | ---: |
| HTTP 400，`{"ok":false,"error":{"code":"CLIENT_ABORTED"}}` | 预检已取消，提示用户可重试 | 0 |
| 预检 `fetch` 直接抛出原生 `AbortError` | 请求已中止，保留草稿 | 0 |
| 读取预检正文时抛出原生 `AbortError` | 即使已收到 HTTP 200 或 409，仍按中止处理 | 0 |
| HTTP 200，`{"ok":true,"exists":false,"message":"DUPLICATE_IN_REVIEW"}` | 明确的审核队列重复码优先 | 0 |
| HTTP 409，`{"ok":false,"code":"DUPLICATE_IN_REVIEW"}` | 已在审核队列 | 0 |
| HTTP 409，`{"ok":false,"error":"DUPLICATE_IN_REVIEW"}` | 已在审核队列 | 0 |

- 仅精确匹配业务码。除上表外，`DUPLICATE_IN_LIBRARY` 和 `DUPLICATE` 也阻止上传。单凭 HTTP 409 或未知码无法判定重复。HTTP 成功且正文为 `ok:false` 时同样识别这些业务码。
- 原生中止属于客户端传输异常，不新增服务端错误码。即使没有外部 `AbortSignal`，也将其归为 `cancelled`。客户端定时器到期时先确定 `timeout`，再中止底层请求，随后产生的 `AbortError` 不改变超时分类。
- 保留原版的预检降级。其他 HTTP 失败可携带已算出的摘要继续尝试一次，网络中断或预检超时可不带摘要尝试一次。服务端仍须执行查重和配额校验。客户端不会自动重试文件 POST。发送文件或读取上传回执时若中止，服务端可能已收到文件，页面提示用户先核实投稿状态。
- 页面只对完成导入并已绑定表单的本地文件接受提交。曲谱越界或正在绘制候选曲谱时不发起预检。点击时固定名称、来源、许可和正文。Studio 编辑会放弃尚未发送的预检，经典页可按原值完成。两者都保护新输入，详见[接入指南](library-client.md)。

### 分享与公告

默认分享链接为 `https://c.zero0.asia/?shareid=42`。只有非默认设置才写入 `pmt`（UTF-8 JSON，无填充 Base64URL）。旧字段 `oct`、`mode`、`custom`、`vel`、`plat`、`snap`、`sb` 仍可读取。自定义音色的初始值是 `note.pling`，未启用时无需携带空字符串。

Studio 的 `buildMode` 默认为 `cmd`，另外三个值为 `rs`、`media`、`mini`。其他生成、播放和预览选项沿用配置文件字段名。当前平台与目标的输出格式用 `structureFormat`（Java 默认 `structure`，WorldEdit 为 `schem`）。不同于默认值的其他格式记忆用 `bedrockCmd`、`bedrockRs`、`javaCmd`、`javaRs`；`commandSound` 记录切回命令方块时是否恢复自定义音色，`layers` 按布局记录显示层。文件、材质、投稿和署名草稿不写入链接。

接收端以应用默认值补全参数，在首次编译时使用链接目标；曲谱和参数一起确认，失败则恢复原状态。详情及下载请求只使用曲目 ID，不带 `pmt`。分享不自动播放，普通选歌自动试听。若公告尚未关闭，则延后弹出分享卡片。

`notice=false`、`0`、`off`、`no` 及页面识别的爬虫跳过公告请求。Studio 将公告副标题、日期、标题和正文按 HTML 渲染，保留文字格式、链接与媒体控件，过滤脚本、事件属性及不安全的地址。服务端也应限制可提交的标记。

### 错误与基线限制

HTTP 非成功或 JSON 的 `ok` 不为 true 时，常见错误形状为 `{"ok":false,"error":{"code":"RATE_LIMITED","message":"RATE_LIMITED","detail":{"retryAfterMs":2000}}}`。页面先匹配 message，再匹配 code，未命中时回退到 HTTP 状态。可选的 `detail.remainingAttempts`、`retryAfterMs` 和 `maxBytes` 用于追加提示。错误码表还包含管理接口的文案，不能据此推断管理协议。

基线超时只覆盖等待响应头，未覆盖读取正文。分页请求只比较部分当前条件，慢响应可能覆盖新排序。普通下载在成功前清空本地文件框并写入分享 ID，解析失败还会改写曲谱状态。投稿初始化会替换 `handleFile` 并监听 DOM 变动。以上记录用于说明此次解耦的起点。

## 仍需服务端确认

- 实际使用的预检状态码、重复与取消码所在字段，以及成功标识与拒绝码冲突时的语义。

- ID 的合法形式、字段可空性、搜索匹配和排序规则、越界页响应、分页上限及空库语义。
- ETag 的作用域、跨域请求头许可和暴露、分页指纹算法及 `unchanged` 的精确条件。
- 最终查重与审核的原子性、摘要头是否强制、配额窗口与时区、限额数值、计数规则、许可枚举的长期稳定性。
- 下载文件的 MIME、最大尺寸和下载计数时机，公告 HTML 的允许范围，错误明细的稳定性。以上均未通过线上请求推定。
