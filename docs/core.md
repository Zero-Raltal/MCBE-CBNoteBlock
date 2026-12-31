# 共享曲谱核心和浏览器接口

针对 [Issue #1](https://github.com/betacarr/MCBE-CBNoteBlock/issues/1)，以 `cdf6e77` 为兼容基线。复现步骤、对照范围与实测耗时见[离线回归测试](../tests/README.md)。

| 文件 | 职责 |
| --- | --- |
| [core.js](../core.js) | 从字节解析曲谱，准备试听音符和分组，编译双平台指令，生成索引、命令方块和红石几何，编码 CBND、NBS 与 WAV。只读调用方传入的数据。 |
| [src/score-view.js](../src/score-view.js) | 把已确认的曲谱、预览参数、跨平台结果和编码错误接到界面。 |
| [Studio](../dev.html) 和[经典页](../classic/dev.html) | 读取控件、渲染视图、保存进度。两种界面都经过同一个会话确认曲谱。 |
| [scripts/build.mjs](../scripts/build.mjs) | 按开发页引用的脚本顺序生成两份独立的单文件页面，保留 HTML、CSS、内置资源和顶层函数名。 |
| [Studio 发布页](../index.html) 和[经典发布页](../classic/index.html) | 任选一份即可双击、离线使用本地功能。参见[接入与构建](integration.md)。 |

## 最小调用

浏览器用普通 `<script src="core.js"></script>` 加载，通过 `CBNoteCore` 调用。Node.js 用 `require('./core.js')`，也可像下例一样在 ES 模块中导入。核心无需浏览器、翻译表或 npm 运行时依赖。

下面的代码可在仓库根目录用 `node --input-type=module` 运行。实际文件可直接用 `await file.arrayBuffer()`。Node.js 的 Buffer 可能与其他数据共享底层内存，注意只传本文件的字节范围。

```js
import core from './core.js';
import { nbs } from './tests/fixtures.mjs';

const score = core.parseScore(Uint8Array.from(nbs).buffer, 'nbs');
const options = {
    platform: 'java', octaveShift: 1, soundMode: 'multi',
    enableVelocity: true, scoreboardName: 'pulse', loop: score.loop
};
const view = core.compileScore(score.notes, options);
const byTick = core.indexCommandsByTick(view.chainCmds);
const renamed = core.compileScore(score.notes, { ...options, scoreboardName: 'song' }, view.prepared);

// CBND 一律取基岩版分组，与当前预览平台无关。
const be = core.compileScore(score.notes, { ...options, platform: 'bedrock' });
const tempo = Math.min(255, Math.round(1000 / score.timePerTick));
const bytes = core.exportToCBND(be.chainCmds, tempo, score.loop);
console.log(view.name, byTick.get(7), renamed.cycleCmd, bytes.length);
```

### 输入与返回值

- `parseScore(arrayBuffer, fileType, { enableSnap = true, soundMode = 'multi' } = {})` 接受 `midi`、`nbs`、`cbnd`。返回 `notes`、`songLength`、`tempo`、`timePerTick`、`songName`、`songAuthor`、`loop`，保留解析器的其他元数据。音符至少有 `tick`、`key`、`instrument`、`velocity`。MIDI 的 `tempo` 用来对齐触发点，播放仍为每 tick 50 ms。NBS 和 CBND 按正数速度计算 `1000 / tempo`，否则用 50 ms。
- `validateScore(score)` 在提交前检查非空曲谱、可用时长和每个音符的 tick、音高、乐器及力度，成功返回原对象。`parseScore` 保留对空谱的解析能力。MIDI 读取严格限制在各轨道范围内，截断的事件、超过四字节的变长数、零分辨率等会被拒绝。
- `loop` 为 `null` 或 `{enabled: true, startTick, totalLoops, songLength}`。命令编译和文件编码均需要显式传入。循环指令有 `isLoop`、`loopStart`、`loopEnd`、`loopThreshold`、`totalLoops`，其 `ticks` 为空。页面根据这些字段翻译标题。
- `compileScore(notes, options = {}, previousPrepared)` 返回 `{prepared, name, resetCmd, cycleCmd, chainCmds}`。每条指令含 `cmd`、从 1 开始的 `seq`、`ticks`、`tickCount`、音高和乐器信息。索引和播放游标使用从 0 开始的原始 tick。指令正文的目标分数保留各平台原有偏移规则。
- `prepareNotes(notes, options, previousPrepared)` 返回 `sourceNotes`、`platform`、`octaveShift`、`previewNotes`、`effectiveOctaveShift`、`groups`。基岩版直接借用源音符，在播放和写指令时移调。Java 先移调，再把音高按八度折入 42–66，试听时的有效移调为 0。
- `compilePrepared(prepared, options)` 用已准备好的分组生成 `{name, resetCmd, cycleCmd, chainCmds}`。传入的平台或移调与准备结果矛盾时抛出 `TypeError`。需要切换二者时用上例的 `compileScore`。
- `indexNotesByTick(notes)` 与 `indexCommandsByTick(chainCmds)` 分别返回 `Map<tick, 音符[]>` 和 `Map<tick, 从 0 开始的指令下标[]>`。同一 tick 可以点亮多条指令。
- 文件错误可按 `error.code` 展示文案。现有代码有 `FILE_TYPE`、`SCORE_EMPTY`、`INVALID_SCORE`、`MIDI_INVALID`、`NBS_PARSE`、`NBS_EMPTY`、`CBND_START`、`CBND_EOF`、`CBND_TICK_RANGE`、`STALE_SCORE`、`WAV_NO_SAMPLES`、`WAV_EMPTY`、`WAV_TOO_LONG`。MIDI 的底层错误仍可读取 `error.message`。

| 编译选项 | 默认值 | 约定 |
| --- | --- | --- |
| `platform` | `bedrock` | `bedrock` 或 `java`。 |
| `octaveShift` | `0` | 整数八度，原版页面允许 −4 到 +4。 |
| `soundMode` | `multi` | `multi`、`similar`、`harp`、`custom`。`similar` 在 MIDI 解析阶段生成分层音符，切换时需使用源字节。`harp`、`custom` 保留打击乐器。自定义音色跨平台编译成 Java 指令时沿用竖琴。 |
| `customSoundKey` | 空 | 基岩版自定义音效 ID，调用 `validateCustomSound` 校验，空值回落到 `note.harp`。 |
| `enableVelocity` | `false` | 控制指令的 8 档力度分组。试听、WAV、NBS 仍使用音符自身的力度。 |
| `scoreboardName` | `t` | `sanitizeScoreboardName` 保留字母、数字、下划线、点、加减号，最长 16，空值回落到 `t`。 |
| `loop` | 无 | 使用解析结果中的 `score.loop`。 |

### 自定义音效的兼容范围

- 原版页面输入框和分享参数继续显式调用 `sanitizeCustomSound(value)`，保留英文字母、数字与点，截取前 64 个字符。希望使用同样输入规则的界面可在读取控件时调用它。
- 五参数 `generateCommands` 在 `harpOnly === true` 时，以及基岩版 `compileScore`、`compilePrepared` 在 `soundMode === 'custom'` 时，统一通过 `validateCustomSound(value)` 校验完整标识符。去掉首尾 ASCII 空格后最长 64 个字符，允许英文字母、数字、点、下划线和连字符，可用一个冒号分隔非空命名空间和名称。保留大小写。`null`、`undefined`、空串或全空格使用竖琴。打击乐器保持原映射。
- 除上述空值以外的非字符串、超长 ID、控制字符、内部空白、多个冒号或其他不支持的字符会触发 `error.code === 'INVALID_SOUND_ID'`。调用方可在提交前单独调用 `validateCustomSound`，它返回去掉首尾空格的 ID 或空串。不要先过滤完整 ID，否则会改变它指向的音效。
- 例如 `generateCommands(groups, 0, true, 'my_pack:instrument.note', false)` 和 `compileScore(notes, {soundMode: 'custom', customSoundKey: 'my_pack:instrument.note'})` 都在基岩版指令中保留 `my_pack:instrument.note`。Java 仍按竖琴映射。校验限定命令中的单个参数，不检查资源包内是否存在该音效。

### 布局和音频

- `buildCommandLayout(compiled, {layout, format})` 返回 `{size, total, blockAt}`。传入编译结果或 `getExportData` 的返回值。布局为 `default`、`vertical`、`horizontal`。默认 `format: 'structure'` 每层 8×8，`mcworld` 每层 16×16。通过 `blockAt(i)` 获取相对位置、`blockName`、`cmd`、`auto`、Java 的 `facing` 和基岩的 `facingDirection`。前两块是重置与循环方块。无需遍历即可检查高度。
- `buildRedstoneLayout(score.notes, options)` 直接使用源音符。传入 `msPerTick: score.timePerTick`、`octaveShift`、`soundMode`、`supportBlock`、`signText`。默认样式用 `rowSpan`，`style: 'nbs'` 用 `notesPerRow`。红石保持原版规则，仅 `harp` 替换非打击乐器。返回 `{blocks, size, stats, ...}`，无音符时返回 `null`。
- `previewNoteParams(note, effectiveOctaveShift, harpOnly)` 返回 `{soundName, playbackRate, gain}`。使用 `prepared.previewNotes` 和 `prepared.effectiveOctaveShift`，避免 Java 重复移调。
- `await buildWAVFile(notes, samples, options)` 返回单声道 16 位 PCM 的 `ArrayBuffer`。音源按音色名索引，每项为 `{data: Float32Array, sampleRate}`。传入试听音符及 `songLength`、`timePerTick`、`sampleRate`、`octaveShift`、`harpOnly`，可选 `onProgress(fraction)` 和异步 `yieldControl()`。页面负责解码音源、设置计时器和显示进度。

## 从 cdf6e77 迁移

以下列出从原版页面迁移所需的入口。表中涉及 DOM 的历史签名对应经典页，Studio 采用工作台控件。接入新界面时通过 `CBNoteCore` 调用计算接口。

| 旧入口 | 现在的调用与迁移 |
| --- | --- |
| `generateCommands(groups, octaveShift, harpOnly, customSoundKey, enableVelocity)` | 保留五个参数，自定义 ID 按上文校验。末尾可增传 `{scoreboardName, loop}`。省略时使用 `t` 和无循环。 |
| `generateJavaCommands(groups, octaveShift, harpOnly, enableVelocity)` | 保留四个参数，末尾同样增传 `{scoreboardName, loop}`。两种生成器都在 `cycleCmd, chainCmds` 之外返回 `name, resetCmd`。 |
| `renderResults(notes, songLength, songName, octaveShift, harpOnly, timePerTick, customSoundKey)` | 原签名作为页面兼容入口。导入新曲时重置播放和进度。新代码通过 `loadScore` 统一导入，再调用 `renderScore(notes, songLength, songName, timePerTick, options, compiled?)`，传入预编译结果只渲染一次。 |
| `updateRenderAndRestoreState()` | 原签名。只处理影响编译的参数。语言切换改走 `refreshLanguageUI()`。 |
| `generateChainCmdsForPlatform(targetPlatform)` | 单参数调用不变。可额外传完整 `options` 快照，平台始终服从第一个参数，返回指令数组。 |
| `getExportData(targetPlatform)` | 签名及返回的 `{name, resetCmd, cycleCmd, chainCmds}` 不变。可能借用预览或上次跨平台结果，禁止原地编辑。 |
| `exportToCBND(chainCmds, tempo, loopOverride)` | 原先第三参为 `undefined` 时隐式读页面循环。现在 `exportToCBND(chainCmds, tempo, loop = null)`，省略表示无循环。传基岩版指令和明确的循环对象，返回 `Uint8Array`。 |
| `apiBuildCBNDBytes()` | 保留无参同步调用。下载和投稿都通过 `scores.encodeCBND()` 返回新的 `Uint8Array`。无有效曲谱或超出格式范围时抛错。 |
| `buildRedstoneLayout(notes, options)` | 保留签名，选项增加 `octaveShift` 和 `soundMode`。如果传入的音符已经转换过，省略这两项即可。 |
| `buildNBSFile(notes, songLength, tempoValue, loopInfo, songName, songAuthor)` | 末尾增加 `harpOnly = false, octaveShift = 0`，返回 `{bytes, dropped, lengthLimited}`。传试听音符和有效移调时，无需手工复制移调。 |
| `refreshScoreboardExamples()` | 仍可无参调用。也可传入含 `name, resetCmd, cycleCmd` 的编译结果，避免重新读取控件。 |
| `renderChainListChunked(chainCmds)` | 新增可选第二参 `reuse = false`。同曲修改时传 `true`，保留按钮节点并更新分段信息。 |
| 曲库语言刷新 | 经典页调用 `apiRefreshPageLabels()`。展示与查询各自维护，刷新文字时保留跳页输入。 |

`parseMIDI`、`parseNBS`、`parseCBND` 仍可单独调用。MIDI 的默认标题改为空字符串，界面按文件类型翻译。内部的 `buildLoopEntry(name)` 改为 `buildLoopEntry(name, loop)`，循环标识用 `isLoop` 判断。

以下旧内部函数不再保留。

- `foldKeysInPlace(items, lo, hi)`、`normalizeCmdKeyRange(cmds, lo, hi)` 和 `normalizeNbsKeyRange(notes, loByte, hiByte)` 的调用方直接使用编码器，写出时用局部变量按八度折叠。
- `cmdLayoutTotal(chainCmds)` 改用 `buildCommandLayout(compiled, options).total`。`cmdLayoutHeightWarn(layout, chainCmds)` 改用 `updateBlockLayoutHint()` 读取实际目标平台的高度，切换语言只调用 `renderBlockLayoutHint()`。

## 曲谱会话

`createScoreSession()` 的实例独立保存有效曲谱。一次加载包含读取标识、原始字节、文件身份、解析及校验结果、编译参数和指令。浏览器上的 `currentFile`、`currentFileArrayBuffer`、`currentNotes` 和 `currentLoop` 等属性仅供读取。

```js
const scores = core.createScoreSession();
const load = scores.begin();
const candidate = scores.prepare({
    load, type: 'nbs', buffer: Uint8Array.from(nbs).buffer,
    file: {origin: 'local', name: 'test', id: ''}, snap: true, options
});
if (candidate && scores.commit(candidate, () => {})) {
    const {score, compiled} = scores.current;
    const target = scores.commandsFor('bedrock');
    const cbnd = scores.encodeCBND();
    console.log(score.notes.length, compiled.chainCmds.length, target.length, cbnd.length);
}
```

- 在文件选择、在线下载或分享导入开始前调用 `begin()`，用返回值的 `signal` 取消旧请求。旧读取传给 `prepare` 时返回 `null`，过期候选交给 `commit` 时返回 `false`。
- `prepare` 调用 `parseScore`、`validateScore` 和 `compileScore`，以候选曲谱的循环参数为准。`snap` 默认开启。`file` 由宿主提供名称、来源和在线 ID 等信息。即使复用同一字节缓冲区，每次新导入也得到新的文件身份。
- `commit(candidate, render, rollback)` 只接受同步视图更新。`render(candidate, previous)` 期间 `view` 暂时指向候选，`current` 保持原状。失败时先恢复旧视图引用，再调用 `rollback(previous, error)` 并抛出异常。成功后再通知曲库、切换表单、更新最近曲谱。
- `reconfigure(fullOptions, snap)` 用于同一文件的参数调整。返回的候选仍需 `commit`。更改 MIDI 对齐或切入、切出相似映射时重读原始字节，保留文件身份。过期或绘制失败不能污染原曲谱的跨平台结果。
- `commandsFor(platform, overrides)` 以当前视图的曲谱为准，保留正在显示的编译和最近一次其他参数的结果。`encodeCBND()` 只从已确认的文件取基岩版指令、时间和循环。在首个文件确认前抛出 `SCORE_EMPTY`。
- CBND 保留 `0` 和 `65535` 作为分隔、结束标记。触发刻或启用的循环起点必须是 `0..65533` 范围的整数。`exportToCBND` 对首次越界抛出带 `tick` 的 `CBND_TICK_RANGE`，整份文件停止写出。Java 指令、试听和其他格式仍然可用。

## 与曲库对接

`apiBuildCBNDBytes()` 同步读取会话，不发起网络请求。提交前由 `src/submission.js` 检查文件身份、草稿、绘制状态，随后使用 `client.submit()`进行预检和上传。POST 已发出时客户端无法保证撤回。各界面的编辑和重试策略见[客户端指南](library-client.md)。

## 经典页刷新和缓存的边界

曲谱会话管理跨平台指令，调用者管理视图缓存。核心可以连续处理多首曲谱，不读取上一首的参数。**已经用于计算的音符、循环、分组和指令按只读数据使用。** 编辑时创建新数组和新的已变更对象。只改数组元素而沿用同一数组引用会导致缓存失效判断不准确。

| 变化 | 经典页处理 |
| --- | --- |
| 新文件、MIDI 重新对齐或切换相似映射 | 从原始字节重新解析和编译。新文件重置播放与复制进度。调整参数保留已确认文件身份。 |
| 切语言 | 更新文案及可见画布的文字。保留计时器、当前 tick、指令正文节点、复制标记、手动输入序号、导出向导和进度条。 |
| 计分板改名 | 重新判断 Java 的 31,520 字符边界。按新分段更新标题、时间提示、正文、复制值、触发点索引、当前高亮和目标平台高度提示。复用试听索引、瀑布图和红石几何。 |
| 改力度、音色或基岩移调 | 复用试听索引和瀑布图。声音参数与指令根据新配置更新。力度和自定义音色名不影响红石几何。 |
| 切平台、Java 移调 | 从源音符生成新的试听序列及分组，重建试听索引与瀑布图。播放不中断。 |
| 跨平台导出 | 预览和最近一次目标平台的指令各保留一份，按源数组和完整选项校验。垂直高度提示、下载和投稿前编码复用目标结果。 |
| 红石配置 | 只缓存最近一次布局，按源数组、每 tick 时长、移调、是否仅用竖琴、支撑方块、样式及该样式有效的行宽参数判断。导出时单独填入当前语言和时间的告示牌。 |

指令正文实际变化时，原版页面清除旧手动输入进度，取消变更行的已复制标记，避免把旧内容标成已复制。晚到的剪贴板成功回调也会检查对应节点和当前正文。

## 对接其他界面

通过 `scores.current` 确定已经生效的文件。展示层只保存必要的视图进度与缓存，按 `previewNotes` 引用判断是否重建试听索引，按新的 `chainCmds` 更新高亮。接口职责、依赖方向和生成方式见[共享接入说明](integration.md)。

## 兼容范围

- CBND 沿用原有的 8 位整数速度、16 种乐器、7 位音高和 `tick + 1` 编码，可写触发 tick 为 0–65,533。格式不保存逐音力度或自定义音色字符串。基岩版移调作用在播放速率和指令 pitch 上，CBND 仍取分组的原始音高。
- MIDI 的优化开关沿用原有规则。关闭时按速度图和 PPQ 换算后取 `round(sec × 20)`。开启时从 15 到 25 按 0.05 递增，选取起音离整数刻的平方误差总和最小的候选，仅误差严格降低时替换。返回的 `tempo` 是量化倍率。MIDI 试听仍以每刻 50 ms 调度。
- Java 计分板先加 1 再检测刻号。聊天初始化和脉冲重置均设为 `-1`。最后一刻的音符执行完再写入 `startTick - 1`，下一次加 1 正好触发循环起点。Java 命令与曲谱一刻对一刻。支持 `/tick rate` 的版本可以按需要自行调整世界速率，导出文件不会自动更改它。基岩版指令沿用原有设置。
- NBS v5 按谱面刻号写入。相隔超过 32,767 刻时，先写没有音符的过渡列，保留首次延迟和中间的空拍。曲长超过有符号短整数范围时，文件头写 32,767，`lengthLimited` 为真，界面提示部分播放器可能显示较短的时长。可从音符间隔还原实际触发刻号。启用的循环起点超出 `0..32767` 时抛出 `NBS_LOOP_RANGE`，停止本次 NBS 导出。无效音符刻号抛出 `NBS_TICK_RANGE`。
- NBS 和 CBND 保留循环元数据。原版试听与计分板指令按循环起点回跳，未新增有限循环计数器。原有 NBS 解析器在导入时只接收 9–96 的音高，写出上限仍为 97。
- 本地验证覆盖浏览器和实际文件字节。未在游戏中逐个放置结构或加载存档，未向线上服务投稿。
