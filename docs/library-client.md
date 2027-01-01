# 在线曲库客户端接入指南

单独复制 [Studio](../index.html) 或[经典页](../classic/index.html)即可直接使用。开发页按相对路径加载全部共享脚本。见[开发者接入方式](integration.md)。

[HTTP 契约](library-api.md) 记录上游 `cdf6e77` 实际使用的接口、参数、响应和待确认项。本页说明新客户端的调用方式和行为变化。

## 职责与入口

| 位置 | 职责 |
| --- | --- |
| [src/library-client.js](../src/library-client.js) 中的 `CBNoteLibrary` | 配置、传输、取消、超时、协议校验、曲目映射、分页缓存、预检和投稿。无 DOM、Toast、语言及指令生成依赖 |
| [Studio](../dev.html)、[经典页](../classic/dev.html) | 注入可用的 sessionStorage、读取页面条件、协调请求、显示列表和翻译错误 |
| [core.js](../core.js) 与 [score-view.js](../src/score-view.js) | 确认文件身份，读取有效曲谱并同步编码 |
| [submission.js](../src/submission.js) | 绑定有效曲谱与授权，校验操作是否过期，显示重复、取消或审核结果 |
| [scripts/build.mjs](../scripts/build.mjs) | 从两个开发入口生成各自可独立打开的文件 |

## 独立调用

普通网页用 `<script src="./src/library-client.js"></script>` 加载，再在后续脚本中访问 `CBNoteLibrary`。Node 可用 CommonJS。下例可从仓库根目录用 Node 运行，所有请求都由本地函数处理。

```js
const { createClient, createLatest } = require('./src/library-client.js')
const client = createClient({
    baseUrl: 'https://library.invalid/',
    fetch: async url => {
        const path = new URL(url).pathname
        if (path === '/api/health') return Response.json({ ok: true, count: 1 })
        if (path === '/api/search') return Response.json({
            ok: true, items: [{ id: 42, name: '测试脉冲', sec: 2 }], total: 1, totalPages: 1
        })
        throw new Error('未配置的模拟请求')
    }
})
const latest = createLatest()
async function search(query) {
    const params = { query, page: 1, size: 5, sort: 'time', order: 'desc' }
    try {
        const result = await latest.run(signal => client.page(params, {
            signal,
            onCached: cached => console.log('缓存', cached.items)
        }))
        console.log(result.stale ? '离线缓存' : '查询结果', result.items)
    } catch (error) {
        if (error.kind !== 'cancelled') throw error
    }
}
search('#42').catch(console.error)
```

`createClient({baseUrl, fetch, storage, timeouts})` 的配置均可省略。默认使用原服务地址和当前环境的 fetch。测试应显式注入替身。`storage` 接收带 `getItem`、`setItem` 的对象，默认仅在内存缓存。时间单位为毫秒，默认 `{health:2500, request:8000, download:32000, quota:16000, upload:30000}`。普通选歌与分享下载均限时 32 秒，计时覆盖响应头及正文。

| 调用 | 返回值或行为 |
| --- | --- |
| `client.health({signal})` | `{count}`，0 表示在线空库，仍可使用投稿和搜索 |
| `client.page(params, {signal, onCached})` | `{items, total, totalPages, stale?}`。按 query 是否为空选择列表或搜索。默认第 1 页、12 条、time 降序 |
| `client.random(5, {signal})` | 曲目数组，兼容 data 和 items |
| `client.detail(id, {signal})` | 曲目对象。分享页面在详情失败时仍会下载 |
| `client.download(id, {signal})` | 非空 ArrayBuffer。文件内容由调用方交给 CBND 解析器 |
| `client.announcements({limit, offset, signal})` | `{subtitle, total, items}`，默认 5 条，从 0 开始 |
| `client.quota({signal})` | 原 data 加规范化后的 `rights`。原版页面在失败时使用 `CBNoteLibrary.DEFAULT_RIGHTS`，下次展示投稿区或提交时可重试 |
| `client.checkUpload(sha256, {signal})` | `{exists, where, message}`。传小写十六进制摘要，无文件正文 |
| `client.submit(fields, {signal, rights, onUploading, isCurrent})` | 返回 `{duplicate:true, exists, where, message}` 或 `{duplicate:false, pending, id, name, quota}`。回调在预检通过或按原版策略跳过预检后、实际 POST 前调用 |

所有 signal 和回调均可省略。`Song` 统一包含 `id, name, type, durationSec, instrumentGroups, tempo, supportsLoop, downloads, geo, sourceType, licenseType, source`。其中 `type` 固定为 `cbnd`。地址由客户端根据 ID 构造，页面无需拼接或反解下载 URL。

### 错误、取消与过期结果

- 捕获 `LibraryError` 后按 `kind` 处理。`http` 为 HTTP 非成功，`api` 为 JSON 声明失败，`invalid` 为无法解析或结构不符，`validation` 为本地输入校验，`network` 为传输失败，`timeout` 为超时，`cancelled` 为取消或过期。可选的 `status, code, serverMessage, detail, cause` 保留诊断信息。订阅方按错误类型和协议码选择文案。已过期的结果静默丢弃。当前稿件预检中止时提示用户并保留草稿。
- `fetch`、JSON 正文、二进制读取或摘要操作抛出 `AbortError` 时，返回 `kind: 'cancelled'`。保留原始 `cause` 和已知的 HTTP 状态。原生 JSON 响应优先用流读取器读取，防止部分正文中止被 `response.json()` 转为普通网络错误。没有读取器或自定义 `json` 方法的适配器沿用该方法。计时器先到期仍归类为 `timeout`。
- 用户主动取消、关闭列表或切换曲目后，旧下载不再更新工程或显示中断错误。当前曲目请求仍有效但传输自行中止时，结束加载并提示手动重试，保留原工程。不会自动重试下载。
- 同一客户端中，URL 和校验头都相同的并发 GET 共用一次传输。订阅者独立取消，最后一个订阅者离开时立即移除这次传输并中止请求。关闭后立即重开可以重新请求。超时覆盖正文读取，取消不会触发离线回退。
- 每个视图持有自己的 `createLatest()`。在新输入开始防抖、关闭弹窗或卸载时调用 `latest.cancel()`。在 `await latest.run(...)` 成功后提交最终结果，忽略 `cancelled`。没有 AbortController 时仍有超时与视图层的过期结果保护。
- 同一实例或同一脚本中共用同一个 storage 对象的实例，会按发起顺序跟踪在途分页。较新的有效结果确认同页或改变页数时，冲突的迟到请求按 `cancelled` 处理。正常并行读取不同页不会互相取消。不同 API 地址和查询条件独立。

### 分页快照与重新验证

1. 列表与搜索以服务地址、路径、关键词、页码、大小、排序字段和方向分键。内存最多 30 页，注入可用的 `sessionStorage` 后另存最多 60 页，键为 `cbnd_api_pages_v2:<baseUrl>`。沿用 `[普通路径, {body, etag}]` 的数组，兼容旧的有效 v2 记录，`etag` 允许为空或缺省。v1 的两个独立缓存不参与读取。下载、公告、配额、预检和投稿结果不持久化。
2. 一次 `page()` 如命中，会同步调用一次 `onCached`，随后进行网络校验。内存页有指纹时追加 `sha256`，不发普通 URL 的校验头。仅从会话恢复时先请求普通 URL，只在快照有该 URL 自己的 ETag 时发送 `If-None-Match`。具体报文见[分页校验边界](library-api.md#当前客户端的分页校验边界)。
3. 协议校验成功后保存最新正文，包括没有 ETag 的完整页。指纹请求返回新版时替换快照并清掉旧的普通 URL 校验器，舍弃指纹 URL 的 ETag。304 或 `unchanged:true` 复用原对象，缺快照时无条件重取一次。重复的相同正文和校验器、共享 GET、未修改响应及离线回退都不会重复写入。
4. 网络中断或超时且命中时返回同页数据和 `stale:true`，无快照时抛出对应错误。HTTP、业务或协议错误直接上报，保留最近有效页。恢复后再次调用 `page()` 重新验证，正常结果不带 stale。存储受限或写满时退回内存，损坏的记录跳过。会话结束或存储被清理后不能保证离线回显。
5. 服务端明确给出总页数时，同一查询、分页大小和排序下超出新范围的页同时从内存和会话中淘汰。缺省页数时沿用页面显示的默认值，不据此清理其他页。迟到的越界页不会再次写入。UI 收到存在有效末页的越界空响应时再请求末页。

Studio 和经典页均在当前标签页使用 `sessionStorage`。启动时只移除旧版 Studio 在 `localStorage` 写入的 `cbnd_api_pages_v2:<当前服务地址>`，不读取其中的搜索词，不清除界面设置或其他服务的键。浏览器限制存储时仍可在当前页面使用内存缓存。

列表验证成功后，两页在空闲时按顺序最多预取后面两页的元数据，不预取谱面文件。分页参数和查询条件完全相同时，15 秒内可以使用本次预取的有效结果。切换查询或关闭曲库会取消待执行的预取，前台翻页可复用相同的在途请求。离线、节流网络或开启节省流量时跳过预取。

### 投稿示例

下面的函数只向模拟服务预检，固定返回审核队列重复。传入的 bytes 为现有编码器产生的 Uint8Array，name 为去扩展名后的名称。

```js
async function simulateDuplicate(bytes) {
    const { createClient, DEFAULT_RIGHTS } = require('./src/library-client.js')
    const local = createClient({
        baseUrl: 'https://library.invalid',
        fetch: async (url, init) => {
            if (init.method === 'POST') throw new Error('该示例不允许上传')
            return Response.json({ ok: true, exists: true, where: 'review' })
        }
    })
    return local.submit({
        name: '测试脉冲', bytes, sourceType: 2, licenseType: 6, source: '本地测试数据'
    }, { rights: DEFAULT_RIGHTS })
}
```

`CBNoteLibrary.validateRights(fields, rules)` 也可用于表单即时校验。客户端为一次提交固定字节副本，限制 512 KiB。同一实例不并行投稿。明确的重复结果、重复错误码和取消均阻止 POST。沿用上游策略，摘要或预检服务不可用时仍可能提交一次，服务端必须检查文件、查重和执行配额。POST 不自动重试，超时后服务端可能已经收件。

`submit()` 接收标题，自行追加一次 `.cbnd`。共享的 `apiUploadTitle()` 直接复用导入时的默认标题，空标题优先回退到同一名称。比如 `A.mix.mid` 的默认标题为 `A.mix`，下载名和 POST 参数均为 `A.mix.cbnd`。手动改名时仅去掉末尾一个 `.mid`、`.midi`、`.nbs` 或 `.cbnd`，忽略大小写，保留 `.mix`、`.live` 等标题内容。

预检沿用 `exists:true` 和嵌套错误码，额外兼容顶层 `code` 与字符串 `error`。这些额外格式仅通过[本地模拟验证](library-api.md#当前客户端的预检分支)。两种界面按以下结果处理。

| 情况 | 客户端结果与界面处理 |
| --- | --- |
| 确认重复 | `checkUpload()` 返回 `exists:true`，`submit()` 返回 `duplicate:true`，按 `where` 区分审核中和已入库 |
| 服务端明确取消预检 | 两个方法都抛出 `LibraryError`，`kind === 'cancelled'` 且 `code === 'CLIENT_ABORTED'`。保留 HTTP 状态及原始 `cause`，显示文件尚未发送，允许手动重试 |
| 原生中止 | 摘要操作、预检请求或预检正文读取抛出 `AbortError` 时，`submit()` 抛出 `kind === 'cancelled'`，保留 `cause`，不设置服务端业务码。即使调用方未传信号或信号仍有效也停止投稿 |
| 调用方中止 | `kind === 'cancelled'` 且没有上述业务码。预检中止后不进入上传，过期回调不修改当前表单 |
| 预检不可用 | 单独调用 `checkUpload()` 会报告相应的 `http`、`network`、`timeout` 等错误。`submit()` 沿用尽力预检策略，不凭 HTTP 409 猜测重复 |

预检取消与重复都不会调用 `onUploading`。页面保留草稿，在 `finally` 中恢复按钮，下一次手动点击重新预检。Studio 在每次提交开始时将上传标记设为 `false`，在 `onUploading` 通过文件校验后设为 `true`。标记仍为 `false` 的取消表示文件尚未发送。进入上传阶段后若请求或回执中止，收件状态未知，先核对投稿状态，避免自动重传。

## 已确认文件与草稿

1. 选择文件、打开分享或下载歌曲前创建新的 `scores.begin()` 标识。只有最新操作能确认曲谱。格式不支持、读取失败、严格校验或绘制异常时恢复先前文件、试听、参数、分享身份和草稿。首次失败时没有可投稿的文件。两页的绘制适配不同，确认和编码接口相同。
2. 新文件完成提交后才调用 `bindUploadDraft`。经典页通过 `cbnote:file-loaded` 事件通知，Studio 经 `apiResetUploadDraft` 同步。相同路径、同名或复用同一个 `ArrayBuffer` 的新导入都有独立的 `scores.current.file`。成功换曲后清空旧来源、许可和说明，再用当前文件的 v2 声明预填。同曲调整不创建新身份。
3. `apiBuildCBNDBytes(metadata)` 只生成 CBND v2。直接投稿已验证的 v2 文件时，`CBNDv2.stripRights` 只移除 TLV 1、4、6，保留文件内原曲名（包括缺失）、未知字段和压缩流。表单标题仅作请求参数。MIDI、NBS 和 v1 先按原有规则转换成 v2，再执行相同的去许可步骤。原谱不变。绘制候选视图时禁止发起投稿。丢失绑定的草稿也不能提交。
4. `apiUploadCurrentSong({signal})` 在首次等待前固定名称、来源、许可和说明。检查本地声明、生成文件后等待配额并按实际投稿字节预检。`client.submit` 通过 `isCurrent` 在异步边界核对请求与文件。`onUploading` 标识即将发送文件的阶段。切换成功时取消旧预检，旧 POST 回执无法改写新表单。编辑后立即重试时不复用已经取消的同摘要请求。
5. Studio 在预检中编辑会取消本次预检，已发出 POST 后编辑会保留新草稿。经典页允许原请求按点击时的值完成，成功回执到达后仅在四项原值仍相同时清空授权字段。两种界面均保留新输入，不会自动重试已发出的 POST。
6. 列表展示参数和正在输入的草稿独立保存。切换语言只更新文字，不重新请求曲库，不重置待跳转页码。客户端不可用时仍可离线导入和导出本地文件。

## 构建和验证

```sh
npm ci
npm run build
npm run build:check
npm run test:library
npm run test:integration
```

单独运行 `node --test tests/library-client.test.cjs` 不需要浏览器。浏览器测试用本机 Chrome、临时目录和模拟 API。`node tools/inline-library.cjs --check` 转交同一个构建脚本。Studio 的专项回归还需安装 Python Playwright，详见[测试说明](../tests/README.md)。

[客户端单测](../tests/library-client.test.cjs)覆盖协议、并发、取消和缓存。[经典页浏览器测试](../tests/library-browser.test.cjs)与 [Studio 测试](../tests/studio.py)检查实际交互。[跨界面验收](../tests/integration.browser.mjs)用独立发布文件核对导入、切换映射、下载、模拟上传和视图回滚。
## 替换服务端时的验收顺序

- **先读接口。** 依照 [HTTP 契约](library-api.md) 实现 health、songs、search、random、song、download 和 announcements。可用 Go 标准库的 HTTP 路由和测试服务器加载本地夹具。排序用稳定的次级键，覆盖空页、末页、越界、非 ASCII 搜索、精确 ID、详情缺失和二进制下载。先核对真实服务可选字段，再确定严格程度。
- **再校验缓存。** 明确完整 URL 的 ETag、304 和分页指纹规则。核实生产站点和本地文件来源的跨域策略，验证 `If-None-Match`、`Content-Type`、`X-Content-Sha256` 的预检与 `ETag` 的可见性。公告原样支持富文本，服务端应限制可提交的 HTML，界面端也需按信任来源决定允许的标记。
- **最后启用写接口。** 先验证 quota 和 upload/check，再用本地夹具验证 upload。服务端重新计算摘要并原子检查已发布库和审核队列，约束字节长度、文件格式、来源、许可与配额，明确重复、剩余额度、重置时区和审核编号的返回方式。禁止把客户端预检作为唯一校验。
- **上线前另行确认。** 以上为接口建议。本分支没有 Go 运行时依赖，未启动或部署替代服务，也未切换现有线上地址。模拟测试无法确认线上 CORS 设置、服务端配额执行和审核行为。
