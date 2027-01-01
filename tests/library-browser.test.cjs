'use strict';

// 真实 file:// 页面和浏览器下载。上下文始终离线，HTTP(S) 只能由下方替身响应。
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const { chromium } = require('playwright-core');
const codec = require('../src/cbnd-v2.js');

const root = path.resolve(__dirname, '..', 'classic');
let browser, temp;
before(async () => {
    temp = fs.mkdtempSync(path.join(root, '.library-test-'));
    // 只复制发布页，确保离开源码目录后也可以独立打开。
    fs.copyFileSync(path.join(root, 'index.html'), path.join(temp, 'index.html'));
    // Omit only the optional transport. Parsing and the shared view are required dependencies.
    const source = fs.readFileSync(path.join(root, 'dev.html'), 'utf8');
    fs.writeFileSync(path.join(temp, 'dev-alone.html'), source.replace(/<script src="([^"]+)"><\/script>/g,
        (tag, file) => file.endsWith('library-client.js') ? '' :
            '<script src="'+pathToFileURL(path.resolve(root, file)).href+'"></script>'));
    browser = await chromium.launch({
        channel: process.env.CHROME_CHANNEL || 'chrome', headless: true, downloadsPath: temp,
        args: ['--mute-audio', '--disable-background-networking']
    });
    console.log('Chromium', browser.version());
});
after(async () => {
    if (browser) await browser.close();
    if (temp) fs.rmSync(temp, { recursive: true, force: true });
});

// 音乐流程只用同音高测试脉冲。
function midi(key = 60) {
    const track = [0, 0x90, key, 100, 8, 0x80, key, 0, 0x81, 0x38, 0x90, key, 70, 8, 0x80, key, 0, 0, 0xff, 47, 0];
    return Buffer.from([0x4d, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 0x4d, 84, 114, 107, 0, 0, 0, track.length, ...track]);
}
function pulseMidi(count, delta = 10) {
    const data = Buffer.alloc(26 + count * 8);
    midi().copy(data, 0, 0, 18);
    data.writeUInt16BE(100, 12);
    data.writeUInt32BE(count * 8 + 4, 18);
    data.fill(Buffer.from([0, 0x90, 60, 90, delta, 0x80, 60, 0]), 22, data.length - 4);
    data.set([0, 0xff, 47, 0], data.length - 4);
    return data;
}
function cbnd(key = 48, loop = false) {
    let bits = '';
    const write = (n, length) => { bits += n.toString(2).padStart(length, '0'); };
    write(20, 8); write(0, 16); write(0, 4); write(key, 7);
    write(1, 16); write(41, 16); write(65535, 16);
    if (loop) { write(1, 16); write(2, 8); }
    while (bits.length % 8) bits += '0';
    return Buffer.from(bits.match(/.{8}/g).map(s => parseInt(s, 2)));
}

const song = { id: 42, name: '在线脉冲', sec: 2, tempo: 20, group: 1, downloads: 0,
    licenseType: 2, sourceType: 1, source: '模拟数据', geo: '本地' };
const list = (items = [song]) => ({ ok: true, items, total: 25, totalPages: 3 });
const mock = {
    '/api/health': { ok: true, count: 25 },
    '/api/random': { ok: true, data: [song] },
    '/api/songs': list(),
    '/api/song/42': { ok: true, data: song },
    '/api/download/42': cbnd(),
    '/api/upload/quota': { ok: true, data: { rights: { sourceRequiredFor: [2, 4], sourceMaxLen: 200 } } },
    '/api/upload/check': { ok: true, exists: false },
    '/api/upload': { ok: true, status: 'pending', id: 123, quota: { remaining: 1, maxPerHour: 3 } }
};

async function open(t, file, handler = () => undefined, query = 'notice=false') {
    const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block', locale: 'zh-CN' });
    const page = await ctx.newPage();
    const calls = [], errors = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    t.after(async () => {
        await ctx.close();
        assert.deepEqual(errors, []);
    });
    await ctx.route(/^https?:/i, async route => {
        const req = route.request(), url = new URL(req.url());
        const call = { path: url.pathname, query: url.searchParams, method: req.method(),
            headers: req.headers(), bytes: req.postDataBuffer() };
        calls.push(call);
        try {
            assert.equal(url.origin, 'https://api.c.zero0.asia');
            let output = await handler(call, calls);
            if (output === undefined) output = mock[call.path];
            assert.ok(output, '未匹配请求 ' + url);
            if (output === 'offline') return await route.abort('internetdisconnected');
            const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'ETag' };
            if (Buffer.isBuffer(output)) {
                await route.fulfill({ body: output, contentType: 'application/octet-stream', headers });
            } else if (output.http) {
                await route.fulfill({ status: output.http, json: output.json, headers: { ...headers, ...output.headers } });
            } else {
                await route.fulfill({ json: output, headers });
            }
        } catch (error) {
            if (!page.isClosed()) errors.push(error.message);
            await route.abort().catch(() => {});
        }
    });
    await page.addInitScript(() => {
        window.observed = { loads: [], sounds: 0, copied: '' };
        window.addEventListener('cbnote:file-loaded', e => observed.loads.push(e.detail));
        // 记录真实 Web Audio 启动，浏览器进程静音。复制只写入当前测试页。
        const start = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function(...args) {
            observed.sounds++;
            return start.apply(this, args);
        };
        Object.defineProperty(navigator, 'clipboard', { value: {
            async writeText(text) { observed.copied = text; }
        } });
        document.addEventListener('DOMContentLoaded', () => { observed.handler = window.handleFile; });
    });
    const directory = file === 'dev.html' ? root : temp;
    const url = pathToFileURL(path.join(directory, file)).href;
    await page.goto(query === null ? url : url + '?lang=zh-CN&' + query);
    await page.waitForSelector('#loadingOverlay', { state: 'hidden' });
    return { page, calls };
}

async function selectFile(page, name, buffer) {
    await page.setInputFiles('#fileInput', { name, mimeType: 'application/octet-stream', buffer });
}
async function selectedFile(page) {
    return page.locator('#fileInput').evaluate(async input => {
        const file = input.files[0];
        return file ? { name: file.name, bytes: [...new Uint8Array(await file.arrayBuffer())] } : null;
    });
}
async function expectImportFailure(page, name, buffer, reason) {
    await page.evaluate(() => { observed.lastError = document.querySelector('.toast.t-error:last-child'); });
    await selectFile(page, name, buffer);
    await page.waitForFunction(text => {
        const error = document.querySelector('.toast.t-error:last-child');
        return error && error !== observed.lastError && error.textContent.includes(text);
    }, reason);
}

// 替身只控制指定文件的读盘结果，其他读取和解析使用浏览器原有实现。
async function controlReads(page) {
    await page.evaluate(() => {
        const read = FileReader.prototype.readAsArrayBuffer;
        FileReader.prototype.readAsArrayBuffer = function(file) {
            if (file.name === '读盘失败.mid' || file.name === '读取中止.mid') {
                const type = file.name === '读盘失败.mid' ? 'error' : 'abort';
                queueMicrotask(() => this.dispatchEvent(new ProgressEvent(type)));
            } else if (file.name === '同步失败.mid') {
                throw new DOMException('unreadable', 'NotReadableError');
            } else if (file.name.startsWith('迟到')) {
                observed.releaseRead = async () => {
                    if (file.name === '迟到错误.mid') this.dispatchEvent(new ProgressEvent('error'));
                    else this.onload({ target: { result: await file.arrayBuffer() } });
                };
            } else {
                return read.call(this, file);
            }
        };
    });
}

// 模拟解析通过后的异常。只拦截一次，兼容发布页压缩后的函数名。
async function failNextPreparation(page, stage) {
    await page.evaluate(stage => {
        function once(object, method, matches) {
            const original = object[method];
            object[method] = function(...args) {
                if (!matches(...args)) return original.apply(this, args);
                object[method] = original;
                throw new RangeError('test-' + stage);
            };
        }
        if (stage === 'command') once(Number.prototype, 'toFixed', digits => digits === 6);
        if (stage === 'index') once(Map.prototype, 'set', (k, v) => k === 0 && Array.isArray(v) && !v.length);
        if (stage === 'list') once(document, 'createDocumentFragment', () => true);
        if (stage === 'waterfall') once(document.querySelector('#waterfallCanvas'), 'getContext', () => true);
    }, stage);
}

async function importFile(page, name = '本地脉冲.mid', buffer = midi()) {
    const previous = await page.evaluate(() => observed.loads.length);
    await selectFile(page, name, buffer);
    await page.waitForFunction(n => observed.loads.length === n + 1, previous);
    await page.waitForSelector('#stats .success');
    assert.equal(await page.evaluate(() => observed.loads.at(-1).origin), 'local');
}
async function play(page) {
    const before = await page.evaluate(() => observed.sounds);
    await page.click('#playBtn');
    await page.waitForFunction(n => observed.sounds > n && document.querySelector('#playBtn.running')
        && document.querySelector('#progressFill').style.width !== '0%', before);
    await page.click('#stopBtn');
}
async function download(page, kind) {
    await page.selectOption('#exportTypeSelect', kind, { force: true });
    const downloading = page.waitForEvent('download');
    await page.click('#exportBtn');
    const file = await downloading;
    const buffer = fs.readFileSync(await file.path());
    assert.ok(buffer.length, '导出文件为空');
    if (kind === 'cbnd') assert.equal(codec.versionOf(buffer), 2);
    return { name: file.suggestedFilename(), buffer };
}
function assertLoopScore(buffer, key) {
    assert.deepEqual(codec.decodeV2(buffer), {
        tempo: 20, songLength: 41, loop: { enabled: true, startTick: 0, totalLoops: 2, songLength: 41 },
        notes: [0, 40].map(tick => ({ instrument: 0, key, tick, velocity: 100 }))
    });
}
function assertPulseScore(buffer, count) {
    const { notes, ...header } = codec.decodeV2(buffer);
    assert.deepEqual(header, { tempo: 20, songLength: count + 19, loop: null });
    assert.equal(notes.length, count);
    assert.ok(notes.every((n, i) => n.tick === i && n.instrument === 0 && n.key === 48 && n.velocity === 100));
}
function assertSubmission(post, local) {
    const score = codec.decodeV2(local);
    assert.deepEqual(Object.keys(score).sort(), ['loop', 'notes', 'songLength', 'tempo']);
    const expected = Buffer.from(codec.encodeV2({ ...score, songName: post.query.get('name').slice(0, -5) }));
    assert.equal(codec.versionOf(post.bytes), 2);
    assert.notDeepEqual(post.bytes, local);
    assert.deepEqual(post.bytes, expected);
    assert.equal(post.headers['x-content-sha256'], createHash('sha256').update(expected).digest('hex'));
}
async function waitText(page, selector, text) {
    await page.waitForFunction(([selector, text]) => document.querySelector(selector)?.textContent.includes(text),
        [selector, text]);
}

function gate() {
    let release, entered;
    const waiting = new Promise(resolve => { release = resolve; });
    const started = new Promise((resolve, reject) => {
        const limit = setTimeout(() => reject(new Error('未收到预期请求')), 5000);
        limit.unref();
        entered = () => { clearTimeout(limit); resolve(); };
    });
    return { started, release, async hold() { entered(); await waiting; } };
}
async function snapshot(page) {
    return page.evaluate(() => ({
        stats: document.querySelector('#stats').textContent,
        cycle: document.querySelector('#cycleCmd').textContent,
        chains: document.querySelector('#chainList').textContent,
        file: document.querySelector('#fileInput').value,
        name: document.querySelector('#apiUploadName').value,
        song: observed.loads.at(-1), loads: observed.loads.length,
        octave: document.querySelector('#octaveShift').value,
        snap: document.querySelector('#enableSnap').disabled
    }));
}
async function changeLanguage(page, value) {
    // 程序化派发 change，避免测试工具主动移动当前输入焦点。
    await page.evaluate(lang => {
        const select = document.querySelector('#langSelect');
        select.value = lang;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    }, value);
}
async function fillDraft(page, [name, type, license, source]) {
    await page.fill('#apiUploadName', name);
    await page.selectOption('#apiUploadSourceType', type);
    await page.selectOption('#apiUploadLicenseType', license);
    await page.fill('#apiUploadSource', source);
}
async function readDraft(page) {
    return page.evaluate(() => ['Name', 'SourceType', 'LicenseType', 'Source']
        .map(suffix => document.getElementById('apiUpload' + suffix).value));
}

for (const file of ['dev.html', 'index.html']) {
    test(file + ' 完全离线导入 MIDI、NBS、CBND，试听、循环与跨平台导出', async t => {
        const { page, calls } = await open(t, file, () => 'offline');
        await page.waitForSelector('#apiStatus');
        await importFile(page);
        assert.ok(await page.isHidden('#apiUploadBox'));
        await play(page);
        const first = await download(page, 'cbnd');
        assert.equal(first.name, '本地脉冲.cbnd');
        assert.deepEqual(codec.decodeV2(first.buffer), { tempo: 20, songLength: 35, loop: null,
            notes: [{ instrument: 0, key: 48, tick: 0, velocity: 100 },
                { instrument: 0, key: 48, tick: 15, velocity: 64 }] });
        const nbs = await download(page, 'nbs');
        assert.equal(nbs.name, '本地脉冲.nbs');
        await importFile(page, '回读.nbs', nbs.buffer);
        await play(page);
        await importFile(page, '回读.cbnd', first.buffer);
        assert.deepEqual((await download(page, 'cbnd')).buffer, first.buffer);
        await importFile(page, '循环.cbnd', cbnd(48, true));
        await play(page);
        const converted = await download(page, 'cbnd');
        assert.equal(converted.name, '循环.cbnd');
        assertLoopScore(converted.buffer, 48);
        await page.selectOption('#octaveShift', '1');
        await page.locator('#enableVelocity').evaluate(el => el.click());
        await page.locator('[name=targetPlatform][value=java]').evaluate(el => el.click());
        assert.ok(await page.isChecked('[name=targetPlatform][value=java]'));
        assert.match((await download(page, 'text')).buffer.toString(), /playsound/);
        assert.match((await download(page, 'structure_be')).name, /\.mcstructure$/);
        assert.match((await download(page, 'structure_java')).name, /\.nbt$/);
        assert.deepEqual(await download(page, 'cbnd'), converted);
        assert.deepEqual(calls.map(c => c.path), ['/api/health']);
    });

    test(file + ' 在线下载失败保留本地文件、试听、指令和已填投稿名，恢复后可选歌分享', async t => {
        let response;
        const { page } = await open(t, file, call => {
            if (call.path === '/api/download/42') return response;
        });
        await page.waitForSelector('#latestSongs .playlist-item');
        await importFile(page);
        await page.fill('#apiUploadName', '自定义名');
        const local = await snapshot(page);
        for (response of [{ http: 404, json: { error: { code: 'SONG_NOT_FOUND' } } },
            { http: 500, json: {} }, 'offline', Buffer.alloc(0), Buffer.from('bad CBND')]) {
            const count = await page.locator('.toast.t-error').count();
            await page.click('#latestSongs .playlist-item');
            await page.waitForFunction(n => document.querySelectorAll('.toast.t-error').length > n, count);
            assert.deepEqual(await snapshot(page), local);
        }
        await play(page);
        assert.equal((await download(page, 'cbnd')).name, '本地脉冲.cbnd');
        response = cbnd();
        await page.click('#latestSongs .playlist-item');
        await page.waitForSelector('#playBtn.running');
        assert.ok(await page.isHidden('#apiUploadBox'));
        assert.equal((await snapshot(page)).song.id, '42');
        assert.equal((await snapshot(page)).file, '');
        await page.click('#stopBtn');
        await page.click('#shareBtn');
        assert.equal(await page.evaluate(() => observed.copied), 'https://c.zero0.asia/?shareid=42');
        response = Buffer.from('bad CBND');
        const online = await snapshot(page);
        const count = await page.locator('.toast.t-error').count();
        await page.click('#latestSongs .playlist-item');
        await page.waitForFunction(n => document.querySelectorAll('.toast.t-error').length > n, count);
        assert.deepEqual(await snapshot(page), online);
        await importFile(page, '另一首.mid');
        assert.equal(await page.inputValue('#apiUploadName'), '另一首');
    });

    test(file + ' 无效本地导入保留当前文件身份、投稿、分享、试听和导出', async t => {
        const { page } = await open(t, file);
        async function failImport() {
            const before = await snapshot(page);
            const count = await page.locator('.toast.t-error').count();
            await page.setInputFiles('#fileInput', {
                name: '损坏.mid', mimeType: 'audio/midi', buffer: Buffer.from('invalid')
            });
            await page.waitForFunction(n => document.querySelectorAll('.toast.t-error').length > n, count);
            assert.deepEqual(await snapshot(page), before);
        }
        await importFile(page, '有效.mid');
        const draft = ['自定义投稿名', '2', '3', '本地测试'];
        await fillDraft(page, draft);
        const local = await download(page, 'cbnd');
        assert.equal(local.name, '有效.cbnd');
        await page.click('#playBtn');
        await page.waitForSelector('#playBtn.running');
        await failImport();
        assert.ok(await page.isVisible('#playBtn.running'));
        await page.click('#stopBtn');
        assert.deepEqual(await readDraft(page), draft);
        assert.deepEqual(await download(page, 'cbnd'), local);
        await page.click('#latestSongs .playlist-item');
        await page.waitForSelector('#playBtn.running');
        await page.click('#stopBtn');
        const online = await download(page, 'cbnd');
        await failImport();
        await page.click('#shareBtn');
        assert.equal(await page.evaluate(() => observed.copied), 'https://c.zero0.asia/?shareid=42');
        assert.deepEqual(await download(page, 'cbnd'), online);
    });

    test(file + ' R3-C3 首次导入失败清空选择器，允许重选同名修正文件', async t => {
        const { page } = await open(t, file);
        await expectImportFailure(page, 'B.mid', Buffer.from('bad'), '解析失败');
        assert.equal(await selectedFile(page), null);
        assert.equal(await page.inputValue('#fileInput'), '');
        assert.equal((await snapshot(page)).loads, 0);
        await importFile(page, 'B.mid', midi(65));
        assert.deepEqual(await selectedFile(page), { name: 'B.mid', bytes: [...midi(65)] });
        assert.equal((await download(page, 'cbnd')).name, 'B.cbnd');
    });

    test(file + ' R3-C3 解析失败、空谱、格式不支持和读盘失败时恢复 A 的原生文件与草稿', async t => {
        const { page, calls } = await open(t, file);
        await controlReads(page);
        await importFile(page, 'A.mid');
        const draft = ['保留草稿', '2', '3', '本地测试'];
        await fillDraft(page, draft);
        const before = await snapshot(page);
        const local = await download(page, 'cbnd');
        assert.equal(local.name, 'A.cbnd');
        // 只有轨道结束事件的有效 MIDI。
        const empty = Buffer.concat([midi().subarray(0, 18), Buffer.from([0, 0, 0, 4, 0, 255, 47, 0])]);
        for (const [name, buffer, reason] of [
            ['B.mid', Buffer.from('invalid'), '解析失败'],
            ['A.mid', Buffer.from('same name, bad content'), '解析失败'],
            ['空.mid', empty, '未提取到任何音符'],
            ['错误.txt', midi(63), '请选择'],
            ['读盘失败.mid', midi(64), '文件读取失败'],
            ['读取中止.mid', midi(64), '文件读取失败'],
            ['同步失败.mid', midi(65), '文件读取失败']
        ]) {
            await expectImportFailure(page, name, buffer, reason);
            assert.deepEqual(await snapshot(page), before);
            assert.deepEqual(await selectedFile(page), { name: 'A.mid', bytes: [...midi()] });
            assert.deepEqual(await readDraft(page), draft);
        }
        assert.deepEqual(await download(page, 'cbnd'), local);
        await page.click('#apiUploadBtn');
        await waitText(page, '#apiUploadStatus', '待审核编号 123');
        const posts = calls.filter(c => c.method === 'POST');
        assert.equal(posts.length, 1);
        assert.deepEqual(Object.fromEntries(posts[0].query),
            { name: '保留草稿.cbnd', sourceType: '2', licenseType: '3', source: '本地测试' });
        assertSubmission(posts[0], local.buffer);
        await importFile(page, 'B.mid', midi(65));
        assert.equal((await download(page, 'cbnd')).name, 'B.cbnd');
    });

    test(file + ' R3-C3 浏览器禁止回填时清空错误选择并显示有效文件，成功换曲后移除提示', async t => {
        const { page } = await open(t, file);
        await importFile(page, 'A.mix.mid');
        await page.evaluate(() => {
            const input = document.querySelector('#fileInput');
            const { get, set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files');
            Object.defineProperty(input, 'files', {
                get,
                set(files) {
                    if (files[0]?.name === 'A.mix.mid') throw new DOMException('blocked', 'SecurityError');
                    set.call(this, files);
                }
            });
        });
        await expectImportFailure(page, 'B.mid', Buffer.from('bad'), '解析失败');
        assert.equal(await selectedFile(page), null);
        assert.equal(await page.inputValue('#fileInput'), '');
        assert.equal(await page.innerText('#fileInputHint'), '文件: A.mix.mid');
        await changeLanguage(page, 'en');
        assert.equal(await page.innerText('#fileInputHint'), 'File: A.mix.mid');
        assert.equal((await download(page, 'cbnd')).name, 'A.mix.cbnd');
        await importFile(page, 'B.mid');
        assert.equal(await page.locator('#fileInputHint').count(), 0);
        assert.equal((await selectedFile(page)).name, 'B.mid');
    });

    test(file + ' R3-C3 快速改选后迟到的读取成功、解析失败和读盘错误都不能回滚新文件', async t => {
        const { page } = await open(t, file);
        await controlReads(page);
        await importFile(page, 'A.mid');
        for (const [index, name] of ['迟到成功.mid', '迟到损坏.mid', '迟到错误.mid'].entries()) {
            await selectFile(page, name, index === 1 ? Buffer.from('bad') : midi(54));
            const current = 'C' + index + '.mid', bytes = midi(61 + index);
            await importFile(page, current, bytes);
            const draft = ['新草稿' + index, '4', '7', '新来源'];
            await fillDraft(page, draft);
            const before = await snapshot(page);
            await page.evaluate(() => observed.releaseRead());
            assert.deepEqual(await snapshot(page), before);
            assert.deepEqual(await selectedFile(page), { name: current, bytes: [...bytes] });
            assert.deepEqual(await readDraft(page), draft);
            assert.equal(await page.locator('.toast.t-error').count(), 0);
        }
        assert.equal((await download(page, 'cbnd')).name, 'C2.cbnd');
    });

    test(file + ' R3-C3 本地读取期间改选在线曲目且下载失败，控件与当前曲谱都留在 A', async t => {
        const { page } = await open(t, file, call => {
            if (call.path === '/api/download/42') return 'offline';
        });
        await controlReads(page);
        await importFile(page, 'A.mid');
        const before = await snapshot(page);
        await selectFile(page, '迟到成功.mid', midi(52));
        await page.click('#latestSongs .playlist-item');
        await page.waitForSelector('.toast.t-error');
        await page.evaluate(() => observed.releaseRead());
        assert.deepEqual(await snapshot(page), before);
        assert.deepEqual(await selectedFile(page), { name: 'A.mid', bytes: [...midi()] });
    });

    test(file + ' R3-C3 Java 16 万个同音脉冲成功换曲，指令、下载与重新授权后的投稿一致', async t => {
        const { page, calls } = await open(t, file);
        const java = page.locator('[name=targetPlatform][value=java]');
        if (file === 'dev.html') await java.evaluate(el => el.click());
        await importFile(page, 'A.mid', pulseMidi(4));
        if (file === 'index.html') await java.evaluate(el => el.click());
        await fillDraft(page, ['Title-A', '2', '3', 'credit-A']);
        const a = await download(page, 'cbnd');
        assert.equal(a.name, 'A.cbnd');
        assertPulseScore(a.buffer, 4);
        assert.match(await page.textContent('#cmd-block-0 pre'), /t=0\.\.3\}/);
        const data = pulseMidi(160000);
        assert.equal(data.length, 1280026);
        await selectFile(page, 'B.mid', data);
        await page.waitForFunction(() => observed.loads.length === 2 || document.querySelector('.toast.t-error'),
            null, { timeout: 20000 });
        assert.equal(await page.locator('.toast.t-error').count(), 0);
        const state = await snapshot(page);
        assert.equal(state.loads, 2);
        assert.deepEqual(state.song, { origin: 'local', name: 'B', id: '' });
        assert.match(state.file, /B\.mid$/);
        assert.equal(await page.textContent('#tickDisplay'), 'Tick: 0 / 160019');
        assert.match(await page.textContent('#wfNoteCount'), /160000/);
        assert.equal(await page.locator('#chainList .cmd-block').count(), 1);
        assert.match(await page.textContent('#cmd-block-0 pre'), /t=0\.\.159999\}/);
        assert.deepEqual(await readDraft(page), ['B', '', '', '']);
        const text = await download(page, 'text');
        assert.equal(text.name, 'B.txt');
        assert.match(text.buffer.toString(), /t=0\.\.159999\}/);
        // v2 保留超出旧版上限的尾部；同名换曲至旧版边界后也必须提交新谱面。
        for (const [index, count] of [160000, 65534].entries()) {
            if (index) {
                await importFile(page, 'B.mid', pulseMidi(count));
                assert.deepEqual(await readDraft(page), ['B', '', '', '']);
                assert.match(await page.textContent('#cmd-block-0 pre'), /t=0\.\.65533\}/);
            }
            const b = await download(page, 'cbnd');
            assert.equal(b.name, 'B.cbnd');
            assertPulseScore(b.buffer, count);
            await page.click('#apiUploadBtn');
            await waitText(page, '#apiUploadStatus', '请选择来源属性');
            assert.equal(calls.filter(c => c.method === 'POST' || c.path === '/api/upload/check').length, 2 * index);
            await fillDraft(page, ['Title-B', '4', '6', 'credit-B']);
            await page.click('#apiUploadBtn');
            await waitText(page, '#apiUploadStatus', '待审核编号 123');
            const posts = calls.filter(c => c.method === 'POST');
            assert.equal(posts.length, index + 1);
            assert.deepEqual(Object.fromEntries(posts[index].query),
                { name: 'Title-B.cbnd', sourceType: '4', licenseType: '6', source: 'credit-B' });
            assertSubmission(posts[index], b.buffer);
        }
    });

    test(file + ' R3-C3 Java 稀疏长序列沿用原上限和分段，保留单刻及多刻间隙', async t => {
        const { page } = await open(t, file);
        await page.locator('[name=targetPlatform][value=java]').evaluate(el => el.click());
        await page.locator('#enableSnap').evaluate(el => el.click());
        // 由 e90f85b 对同一组合成脉冲生成的原始指令序列，逐字节比较分段和间隙。
        for (const [delta, lengths, hash] of [
            [20, [31490, 31490, 4923], 'a02d2c4a96d370f183534e94d74dade90ab2b8fff588ea848cc8bf72f705a725'],
            [30, [31493, 31494, 17915], 'ece56419fbef41f1baf124ee652912e75e63f2659c2ea51650f75f42a213c46b']
        ]) {
            await importFile(page, '间隔' + delta + '.mid', pulseMidi(2200, delta));
            const commands = await page.locator('#chainList .cmd-block pre').allTextContents();
            assert.deepEqual(commands.map(c => c.length), lengths);
            assert.equal(createHash('sha256').update(commands.join('\n')).digest('hex'), hash);
        }
    });

    test(file + ' R3-C3 分享导入在生成时失败，恢复导入前的参数且不误触发成功通知', async t => {
        const sharing = gate();
        const pmt = { oct: 2, sb: 'shared', mode: 'custom', custom: 'note.snare', vel: 1, snap: 0 };
        const { page } = await open(t, file, async call => {
            if (call.path === '/api/download/42') await sharing.hold();
        }, 'notice=false&shareid=42&pmt=' + Buffer.from(JSON.stringify(pmt)).toString('base64url'));
        await sharing.started;
        const controls = () => page.evaluate(() => ({
            mode: document.querySelector('[name=soundMode]:checked').value,
            custom: document.querySelector('#customSoundInput').value,
            disabled: document.querySelector('#customSoundInput').disabled,
            octave: document.querySelector('#octaveShift').value,
            velocity: document.querySelector('#enableVelocity').checked,
            snap: document.querySelector('#enableSnap').checked,
            sb: document.querySelector('#scoreboardName').value,
            cycle: document.querySelector('#cycleCmd').textContent
        }));
        const before = await controls();
        await failNextPreparation(page, 'command');
        sharing.release();
        await page.waitForSelector('.toast.t-error');
        assert.deepEqual(await controls(), before);
        assert.ok(await page.isHidden('#shareModal'));
        assert.equal((await snapshot(page)).loads, 0);
        assert.equal(await selectedFile(page), null);
        await importFile(page);
        assert.deepEqual(await controls(), before);
        await play(page);
    });

    test(file + ' R3-C3 指令、索引、瀑布图或列表绘制失败保留 A 的试听、导出与实际投稿内容', async t => {
        const { page, calls } = await open(t, file);
        // 文本文件的头部包含本地导出时间。仅固定 Date，保留播放计时和完整字节断言。
        await page.clock.setFixedTime(new Date('2026-01-01T03:04:05Z'));
        await page.locator('[name=targetPlatform][value=java]').evaluate(el => el.click());
        await failNextPreparation(page, 'command');
        await expectImportFailure(page, '首次.mid', pulseMidi(6), 'test-command');
        assert.equal(await selectedFile(page), null);
        assert.equal((await snapshot(page)).loads, 0);
        assert.ok(await page.isHidden('#apiUploadBox'));
        assert.ok(await page.isHidden('#exportArea'));
        await importFile(page, 'A.mid', pulseMidi(4));
        const draft = ['Title-A', '2', '3', 'credit-A'];
        await fillDraft(page, draft);
        const before = await snapshot(page);
        const text = await download(page, 'text');
        const a = await download(page, 'cbnd');
        await page.locator('#previewSpeed').evaluate(el => {
            el.value = '0.1';
            el.dispatchEvent(new Event('input'));
        });
        await page.click('#playBtn');
        await page.waitForSelector('#playBtn.running');
        for (const stage of ['command', 'index', 'waterfall', 'list']) {
            await failNextPreparation(page, stage);
            await expectImportFailure(page, 'B.cbnd', cbnd(62, true), 'test-' + stage);
            assert.deepEqual(await snapshot(page), before, stage);
            assert.deepEqual(await selectedFile(page), { name: 'A.mid', bytes: [...pulseMidi(4)] });
            assert.deepEqual(await readDraft(page), draft);
            assert.ok(await page.isVisible('#playBtn.running'));
            assert.match(await page.textContent('#tickDisplay'), /\/ 23$/);
            assert.match(await page.textContent('#wfNoteCount'), /4$/);
        }
        await page.click('#stopBtn');
        assert.deepEqual(await download(page, 'text'), text);
        assert.deepEqual(await download(page, 'cbnd'), a);
        await page.click('#apiUploadBtn');
        await waitText(page, '#apiUploadStatus', '待审核编号 123');
        const posts = calls.filter(c => c.method === 'POST');
        assert.equal(posts.length, 1);
        assert.deepEqual(Object.fromEntries(posts[0].query),
            { name: 'Title-A.cbnd', sourceType: '2', licenseType: '3', source: 'credit-A' });
        assertSubmission(posts[0], a.buffer);
        // 重新解析也必须来自 A 的原始 MIDI，不能只恢复页面上的文件名。
        await page.locator('#enableSnap').evaluate(el => el.click());
        assert.deepEqual(await download(page, 'cbnd'), a);
        await play(page);
        await importFile(page, 'B.cbnd', cbnd(62, true));
        const b = await download(page, 'cbnd');
        assert.equal(b.name, 'B.cbnd');
        assertLoopScore(b.buffer, 62);
    });

    test(file + ' R3-C3 A 预检期间同名大文件生成失败，只发送已确认的 A 和原授权', async t => {
        const checking = gate();
        const { page, calls } = await open(t, file, async call => {
            if (call.path === '/api/upload/check') await checking.hold();
        });
        await page.locator('[name=targetPlatform][value=java]').evaluate(el => el.click());
        await importFile(page, 'A.mid', pulseMidi(4));
        const a = await download(page, 'cbnd');
        const draft = ['Title-A', '2', '3', 'credit-A'];
        await fillDraft(page, draft);
        const before = await snapshot(page);
        await page.click('#apiUploadBtn');
        await checking.started;
        try {
            await failNextPreparation(page, 'command');
            await expectImportFailure(page, 'A.mid', pulseMidi(160000), 'test-command');
            assert.deepEqual(await snapshot(page), before);
            assert.deepEqual(await selectedFile(page), { name: 'A.mid', bytes: [...pulseMidi(4)] });
            assert.deepEqual(await readDraft(page), draft);
            assert.deepEqual(await download(page, 'cbnd'), a);
        } finally {
            checking.release();
        }
        await waitText(page, '#apiUploadStatus', '待审核编号 123');
        const posts = calls.filter(c => c.method === 'POST');
        assert.equal(posts.length, 1);
        assert.deepEqual(Object.fromEntries(posts[0].query),
            { name: 'Title-A.cbnd', sourceType: '2', licenseType: '3', source: 'credit-A' });
        assertSubmission(posts[0], a.buffer);
    });

    test(file + ' R3-C3 在线曲目生成失败保留本地文件，随后本地生成失败保留在线分享身份', async t => {
        const { page } = await open(t, file);
        await importFile(page, 'local.mid');
        const draft = ['本地曲谱', '2', '3', '本地来源'];
        await fillDraft(page, draft);
        const local = await snapshot(page);
        const a = await download(page, 'cbnd');
        await failNextPreparation(page, 'command');
        await page.click('#latestSongs .playlist-item');
        await page.waitForSelector('.toast.t-error');
        assert.deepEqual(await snapshot(page), local);
        assert.deepEqual(await readDraft(page), draft);
        assert.deepEqual(await download(page, 'cbnd'), a);
        assert.ok(await page.isVisible('#apiUploadBox'));
        await page.click('#latestSongs .playlist-item');
        await page.waitForSelector('#playBtn.running');
        await page.click('#stopBtn');
        const online = await snapshot(page);
        const b = await download(page, 'cbnd');
        await failNextPreparation(page, 'command');
        await expectImportFailure(page, 'bad.mid', midi(65), 'test-command');
        assert.deepEqual(await snapshot(page), online);
        assert.equal(await selectedFile(page), null);
        assert.ok(await page.isHidden('#apiUploadBox'));
        assert.deepEqual(await download(page, 'cbnd'), b);
        await page.click('#shareBtn');
        assert.equal(await page.evaluate(() => observed.copied), 'https://c.zero0.asia/?shareid=42');
    });

    test(file + ' 旧下载晚于本地导入完成时，不能切回在线曲谱或自动播放', async t => {
        const slow = gate();
        const { page } = await open(t, file, async call => {
            if (call.path === '/api/download/42') await slow.hold();
        });
        await page.click('#latestSongs .playlist-item');
        await slow.started;
        await importFile(page);
        const local = await snapshot(page);
        slow.release();
        // 超过普通选歌的 100 ms 自动播放延迟。
        await page.waitForTimeout(180);
        assert.deepEqual(await snapshot(page), local);
        assert.ok(await page.isVisible('#apiUploadBox'));
        assert.equal(await page.evaluate(() => observed.sounds), 0);
    });

    test(file + ' 页码、排序、不同方向的屏幕、快速搜索和失败回退互不串页', async t => {
        const slow = gate();
        const { page, calls } = await open(t, file, async call => {
            const q = call.query;
            if (call.path === '/api/songs') {
                const label = [q.get('page'), q.get('size'), q.get('sort'), q.get('order')].join('-');
                return list([{ ...song, name: label }]);
            }
            if (call.path === '/api/search') {
                const keyword = q.get('q');
                if (keyword === '旧搜索') await slow.hold();
                if (keyword === '空') return { ok: true, items: [], total: 0, totalPages: 0 };
                if (keyword === '失败') return { http: 500, json: {} };
                return list([{ ...song, name: keyword }]);
            }
        });
        const title = '#playlistList .pl-card-name';
        await page.click('#openPlaylistBtn');
        await waitText(page, title, '1-12-time-desc');
        await page.click('#playlistNext');
        await waitText(page, title, '2-12-time-desc');
        await page.fill('#playlistJump', '3');
        await page.click('#playlistJumpBtn');
        await waitText(page, title, '3-12-time-desc');
        assert.ok(await page.isDisabled('#playlistNext'));
        await page.selectOption('#apiSortField', 'downloads');
        await waitText(page, title, '1-12-downloads-desc');
        await page.click('#apiSortDir');
        await waitText(page, title, '1-12-downloads-asc');
        await page.setViewportSize({ width: 520, height: 840 });
        await waitText(page, title, '1-5-downloads-asc');
        await page.fill('#playlistSearch', '旧搜索');
        await slow.started;
        await page.fill('#playlistSearch', 'x');
        await page.fill('#playlistSearch', ' #42 +& ');
        await waitText(page, title, '#42 +&');
        slow.release();
        await page.waitForTimeout(80);
        assert.equal(await page.textContent(title), '#42 +&');
        assert.deepEqual(calls.filter(c => c.path === '/api/search').map(c => c.query.get('q')), ['旧搜索', '#42 +&']);
        await page.fill('#playlistSearch', '失败');
        await page.press('#playlistSearch', 'Enter');
        await page.waitForSelector('.toast.t-error');
        assert.equal(await page.textContent(title), '#42 +&');
        assert.equal(await page.inputValue('#playlistSearch'), '#42 +&');
        await page.fill('#playlistSearch', '空');
        await waitText(page, '#playlistList', '简体中文');
        assert.ok(await page.isDisabled('#playlistPrev'));
        assert.ok(await page.isDisabled('#playlistNext'));
        await page.fill('#playlistSearch', '');
        await waitText(page, title, '1-5-downloads-asc');
        await page.click('#closePlaylistBtn');
    });

    test(file + ' 指纹校验晚于重新排序时不覆盖新页，切换语言不重新请求', async t => {
        const slow = gate();
        const { page, calls } = await open(t, file, async call => {
            if (call.path !== '/api/songs') return;
            if (call.query.get('sha256') === 'fp') {
                await slow.hold();
                return list([{ ...song, name: '迟到的校验页' }]);
            }
            if (call.query.get('sort') === 'id') return list([{ ...song, name: '新排序' }]);
            return { ...list(), sha256: 'fp' };
        });
        const title = '#playlistList .pl-card-name';
        await page.click('#openPlaylistBtn');
        await waitText(page, title, song.name);
        await page.click('#closePlaylistBtn');
        await page.click('#openPlaylistBtn');
        await slow.started;
        assert.equal(await page.textContent(title), song.name);
        await page.selectOption('#apiSortField', 'id');
        await waitText(page, title, '新排序');
        slow.release();
        const count = calls.length;
        await page.selectOption('#langSelect', 'en', { force: true });
        await page.waitForTimeout(100);
        assert.equal(await page.textContent(title), '新排序');
        assert.equal(calls.length, count);
    });

    test(file + ' 指纹更新后重新加载单页，离线显示新版快照并在恢复时重新验证', async t => {
        const refreshing = gate();
        let offline = false, version = 0;
        const { page, calls } = await open(t, file, async call => {
            if (offline) return 'offline';
            if (call.path !== '/api/songs') return;
            if (++version === 2) await refreshing.hold();
            return {
                http: 200,
                headers: { ETag: '"e' + version + '"' },
                json: { ...list([{ ...song, name: '版本' + version }]), sha256: 'fp' + version }
            };
        });
        const pages = () => calls.filter(c => c.path === '/api/songs');
        await page.click('#openPlaylistBtn');
        await waitText(page, '#playlistList', '版本1');
        await page.click('#closePlaylistBtn');
        await page.click('#openPlaylistBtn');
        await refreshing.started;
        assert.equal(pages()[1].query.get('sha256'), 'fp1');
        await page.fill('#playlistJump', '3');
        await changeLanguage(page, 'en');
        refreshing.release();
        await waitText(page, '#playlistList', '版本2');
        assert.equal(await page.inputValue('#playlistJump'), '3');
        offline = true;
        await page.reload();
        await page.waitForSelector('#apiStatus');
        const failed = page.waitForEvent('requestfailed', request => request.url().includes('/api/songs?'));
        await page.click('#openPlaylistBtn');
        await failed;
        await waitText(page, '#playlistList', '版本2');
        assert.equal(await page.locator('#playlistList .playlist-item').count(), 1);
        await page.click('#closePlaylistBtn');
        offline = false;
        await page.click('#openPlaylistBtn');
        await waitText(page, '#playlistList', '版本3');
        assert.ok(await page.isHidden('#apiStatus'));
        assert.deepEqual(pages().map(c => c.query.get('sha256')), [null, 'fp1', null, null]);
        assert.ok(pages().every(c => !c.headers['if-none-match']));
    });

    test(file + ' 切换语言保留跳转草稿、焦点、输入选区和排序，只更新列表文案', async t => {
        const search = gate();
        const { page, calls } = await open(t, file, async call => {
            if (call.path === '/api/search') {
                await search.hold();
                return list([{ ...song, name: call.query.get('q') }]);
            }
        });
        const requests = () => calls.filter(c => ['/api/songs', '/api/search'].includes(c.path));
        await page.click('#openPlaylistBtn');
        await waitText(page, '#playlistList', '原创');
        await page.fill('#playlistJump', '3');
        await page.focus('#playlistJump');
        await changeLanguage(page, 'en');
        assert.equal(await page.inputValue('#playlistJump'), '3');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'playlistJump');
        assert.equal(await page.textContent('#playlistPageInfo'), 'Page 1 / 3');
        assert.equal(await page.textContent('#playlistList .pl-source'), 'Original work');
        assert.match(await page.textContent('#playlistList .pl-card-geo'), /Uploaded from/);
        assert.equal(requests().length, 1);
        await page.click('#playlistJumpBtn');
        await waitText(page, '#playlistPageInfo', 'Page 3 / 3');
        await page.selectOption('#apiSortField', 'name');
        await waitText(page, '#playlistPageInfo', 'Page 1 / 3');
        assert.equal(await page.inputValue('#playlistJump'), '1');
        const sorted = page.waitForResponse(r => r.url().includes('sort=name&order=asc'));
        await page.click('#apiSortDir');
        await sorted;
        await page.evaluate(() => {
            const el = document.querySelector('#playlistSearch');
            el.focus();
            el.value = '  新关键词  ';
            el.setSelectionRange(2, 5, 'backward');
            el.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await changeLanguage(page, 'ja');
        assert.deepEqual(await page.evaluate(() => {
            const el = document.activeElement;
            return [el.id, el.value, el.selectionStart, el.selectionEnd, el.selectionDirection];
        }), ['playlistSearch', '  新关键词  ', 2, 5, 'backward']);
        await search.started;
        const count = requests().length;
        await changeLanguage(page, 'zh-TW');
        assert.equal(await page.inputValue('#apiSortField'), 'name');
        assert.match(await page.textContent('#apiSortDir'), /↑/);
        search.release();
        await waitText(page, '#playlistList', '新关键词');
        assert.equal(requests().length, count);
        assert.equal(requests().at(-1).query.toString(), new URLSearchParams({
            q: '新关键词', page: 1, size: 12, sort: 'name', order: 'asc'
        }).toString());
        assert.equal(await page.inputValue('#playlistJump'), '1');
    });

    test(file + ' 从末页搜索并排序，关闭再打开按新查询第一页恢复，忽略旧响应', async t => {
        const pending = gate();
        let searches = 0;
        const { page, calls } = await open(t, file, async call => {
            if (call.path !== '/api/search') return;
            if (++searches === 1) {
                await pending.hold();
                return list([{ ...song, name: '已取消' }]);
            }
            return list([{ ...song, name: '新的第' + call.query.get('page') + '页' }]);
        });
        await page.click('#openPlaylistBtn');
        await waitText(page, '#playlistList', song.name);
        await page.fill('#playlistJump', '3');
        await page.click('#playlistJumpBtn');
        await waitText(page, '#playlistPageInfo', '3 / 3');
        await page.fill('#playlistSearch', '搜索词');
        await page.selectOption('#apiSortField', 'id');
        await pending.started;
        await changeLanguage(page, 'en');
        await page.click('#closePlaylistBtn');
        await page.click('#openPlaylistBtn');
        await waitText(page, '#playlistList', '新的第');
        pending.release();
        await changeLanguage(page, 'zh-CN');
        assert.equal(await page.textContent('#playlistList .pl-card-name'), '新的第1页');
        assert.equal(await page.inputValue('#playlistJump'), '1');
        assert.equal(await page.inputValue('#playlistSearch'), '搜索词');
        assert.equal(await page.inputValue('#apiSortField'), 'id');
        assert.deepEqual(calls.filter(c => c.path === '/api/search').map(c => c.query.get('page')), ['1', '1']);
    });

    for (const [format, http, fields, hint] of [
        ['嵌套取消码', 400, { error: { code: 'CLIENT_ABORTED' } }, /取消/],
        ['顶层重复码', 409, { code: 'DUPLICATE_IN_REVIEW' }, /正在等管理员审核/],
        ['字符串重复码', 409, { error: 'DUPLICATE_IN_REVIEW' }, /正在等管理员审核/]
    ]) {
        test(file + ' R3-C1 预检' + format + '不发送文件，保留草稿、恢复按钮并可手动重试', async t => {
            let checks = 0;
            const { page, calls } = await open(t, file, call => {
                if (call.path === '/api/upload/check' && ++checks === 1) {
                    return { http, json: { ok: false, ...fields } };
                }
            });
            await importFile(page);
            const draft = ['保留稿件', '2', '6', '完整来源'];
            await fillDraft(page, draft);
            await page.click('#apiUploadBtn');
            await page.waitForSelector('#apiUploadBtn:enabled');
            const posts = () => calls.filter(c => c.method === 'POST');
            assert.equal(checks, 1);
            assert.equal(posts().length, 0);
            assert.match(await page.textContent('#apiUploadStatus'), hint);
            assert.deepEqual(await readDraft(page), draft);
            await page.click('#apiUploadBtn');
            await waitText(page, '#apiUploadStatus', '待审核编号 123');
            assert.equal(checks, 2);
            assert.equal(posts().length, 1);
            assert.deepEqual(Object.fromEntries(posts()[0].query),
                { name: '保留稿件.cbnd', sourceType: '2', licenseType: '6', source: '完整来源' });
        });
    }

    test(file + ' R4-C1 真实部分 JSON 响应中止不会误发文件，普通断网保留原策略', async t => {
        const { page, calls } = await open(t, file);
        await importFile(page);
        const values = ['Title-A', '2', '3', 'credit-A'];
        await fillDraft(page, values);
        for (const status of [200,409]) {
            for (const abort of [true,false]) {
                await page.evaluate(({status,abort}) => {
                    const send = window.fetch;
                    window.fetch = async function(url, options) {
                        if (!String(url).includes('/api/upload/check?')) return send.call(this,url,options);
                        window.fetch = send;
                        const error = abort ? new DOMException('partial','AbortError') : new TypeError('offline');
                        return new Response(new ReadableStream({
                            start(c) { c.enqueue(new TextEncoder().encode('{"ok":true,')); },
                            pull(c) { c.error(error); }
                        }),{status});
                    };
                }, {status,abort});
                const posts = () => calls.filter(c => c.method === 'POST').length;
                const before = posts();
                await page.click('#apiUploadBtn');
                await page.waitForSelector('#apiUploadBtn:enabled');
                assert.equal(posts()-before,abort?0:1);
                if (abort) {
                    assert.match(await page.textContent('#apiUploadStatus'), /取消.*未发送文件/);
                    assert.deepEqual(await readDraft(page),values);
                } else {
                    await fillDraft(page,values);
                }
            }
        }
    });

    test(file + ' R3-C1 服务端取消预检时按界面语言说明未发送文件，和 POST 失败分开显示', async t => {
        let cancelled = true;
        const { page, calls } = await open(t, file, call => {
            if ((cancelled && call.path === '/api/upload/check') || call.path === '/api/upload') {
                return { http: 400, json: { ok: false, error: { code: 'CLIENT_ABORTED' } } };
            }
        });
        await importFile(page);
        const draft = ['待提交', '2', '6', '测试来源'];
        await fillDraft(page, draft);
        for (const [lang, hint] of [['en', /No file was sent/], ['zh-TW', /未傳送檔案/],
            ['ja', /ファイルは送信されていません/], ['zh-CN', /未发送文件/]]) {
            await changeLanguage(page, lang);
            await page.click('#apiUploadBtn');
            await page.waitForSelector('#apiUploadBtn:enabled');
            assert.match(await page.textContent('#apiUploadStatus'), hint);
            assert.deepEqual(await readDraft(page), draft);
        }
        assert.equal(calls.filter(c => c.method === 'POST').length, 0);
        cancelled = false;
        await page.click('#apiUploadBtn');
        await page.waitForSelector('#apiUploadBtn:enabled');
        assert.match(await page.textContent('#apiUploadStatus'), /上传失败/);
        assert.doesNotMatch(await page.textContent('#apiUploadStatus'), /未发送文件/);
        assert.equal(calls.filter(c => c.method === 'POST').length, 1);
        assert.deepEqual(await readDraft(page), draft);
    });

    for (const stage of ['fetch', 'json']) {
        test(file + ' R3-C4 预检 ' + stage + ' 原生中止时零 POST，保留草稿并允许重试', async t => {
            const { page, calls } = await open(t, file);
            await importFile(page);
            const draft = ['Title-A', '2', '3', 'credit-A'];
            await fillDraft(page, draft);
            const a = await download(page, 'cbnd');
            await page.evaluate(stage => {
                const send = window.fetch;
                window.fetch = async function(url, options) {
                    if (new URL(url).pathname !== '/api/upload/check') return send.call(this, url, options);
                    window.fetch = send;
                    observed.aborted = stage;
                    const abort = new DOMException('Mock cancelled request', 'AbortError');
                    if (stage === 'fetch') throw abort;
                    return { ok: true, status: 200, async json() { throw abort; } };
                };
            }, stage);
            await page.click('#apiUploadBtn');
            await page.waitForSelector('#apiUploadBtn:enabled');
            assert.equal(await page.evaluate(() => observed.aborted), stage);
            assert.equal(calls.filter(c => c.method === 'POST').length, 0);
            assert.match(await page.textContent('#apiUploadStatus'), /取消.*未发送文件/);
            assert.deepEqual(await readDraft(page), draft);
            await page.click('#apiUploadBtn');
            await waitText(page, '#apiUploadStatus', '待审核编号 123');
            const posts = calls.filter(c => c.method === 'POST');
            assert.equal(posts.length, 1);
            assert.deepEqual(Object.fromEntries(posts[0].query),
                { name: 'Title-A.cbnd', sourceType: '2', licenseType: '3', source: 'credit-A' });
            assertSubmission(posts[0], a.buffer);
        });
    }

    test(file + ' R3-C4 已发送 POST 后读取回执中止，提示收件状态未知且不自动重试', async t => {
        const { page, calls } = await open(t, file);
        await importFile(page);
        const draft = ['Title-A', '2', '3', 'credit-A'];
        await fillDraft(page, draft);
        await page.evaluate(() => {
            const send = window.fetch;
            window.fetch = async function(url, options) {
                const response = await send.call(this, url, options);
                if (new URL(url).pathname === '/api/upload') {
                    response.json = async () => { throw new DOMException('Mock receipt aborted', 'AbortError'); };
                }
                return response;
            };
        });
        await page.click('#apiUploadBtn');
        await page.waitForSelector('#apiUploadBtn:enabled');
        assert.equal(calls.filter(c => c.method === 'POST').length, 1);
        const message = await page.textContent('#apiUploadStatus');
        assert.match(message, /无法确认/);
        assert.doesNotMatch(message, /未发送文件/);
        assert.deepEqual(await readDraft(page), draft);
    });

    for (const [group, cases] of [
        ['默认投稿名和下载名一致，空标题回退保留点号', [
            ['A.mix.mid', 'A.mix', null, 'A.mix.cbnd'],
            ['A.mid', 'A', null, 'A.cbnd'],
            ['A.v2.mix.MIDI', 'A.v2.mix', '  ', 'A.v2.mix.cbnd'],
            ['A.mid.mid', 'A.mid', null, 'A.mid.cbnd'],
            ['前奏.nbs.mid', '前奏.nbs', null, '前奏.nbs.cbnd'],
            ['回读.mix.cbnd', '回读.mix', null, '回读.mix.cbnd']
        ]],
        ['手填标题只去掉实际音乐文件后缀', [
            ['B.mid', 'B', '自定义名称', '自定义名称.cbnd'],
            ['C.mid', 'C', '  新版.live  ', '新版.live.cbnd'],
            ['D.mid', 'D', '新名.v2.CBND', '新名.v2.cbnd'],
            ['E.mid', 'E', '片段.mix.mid', '片段.mix.cbnd'],
            ['F.mid', 'F', '改名.MIDI', '改名.cbnd'],
            ['G.mid', 'G', '修改.nbs', '修改.cbnd']
        ]]
    ]) {
        test(file + ' R3-C2 ' + group, async t => {
            const { page, calls } = await open(t, file);
            for (const [index, [input, title, edited, expected]] of cases.entries()) {
                await importFile(page, input, input.endsWith('.cbnd') ? cbnd() : midi());
                assert.equal(await page.inputValue('#apiUploadName'), title);
                const output = await download(page, 'cbnd');
                assert.equal(output.name, title + '.cbnd');
                if (edited !== null) await page.fill('#apiUploadName', edited);
                await page.selectOption('#apiUploadSourceType', '1');
                await page.selectOption('#apiUploadLicenseType', '2');
                await page.click('#apiUploadBtn');
                await page.waitForSelector('#apiUploadBtn:enabled');
                const posted = calls.filter(c => c.method === 'POST');
                assert.equal(posted.length, index + 1);
                assert.equal(posted.at(-1).query.get('name'), expected);
                assertSubmission(posted.at(-1), output.buffer);
            }
        });
    }

    test(file + ' 同曲投稿期间编辑下一份草稿，已发出的 POST 成功后不能清空编辑', async t => {
        const pending = gate();
        const { page, calls } = await open(t, file, async call => {
            if (call.path === '/api/upload') await pending.hold();
        });
        await importFile(page);
        await fillDraft(page, ['提交名', '2', '3', '来源 A']);
        await page.click('#apiUploadBtn');
        await pending.started;
        await fillDraft(page, ['新草稿', '4', '7', '来源 B']);
        await page.evaluate(() => document.querySelector('#apiUploadBtn').click());
        pending.release();
        await waitText(page, '#apiUploadStatus', '待审核编号 123');
        assert.deepEqual(await readDraft(page), ['新草稿', '4', '7', '来源 B']);
        const posts = calls.filter(c => c.method === 'POST');
        assert.equal(posts.length, 1);
        assert.equal(posts[0].query.get('name'), '提交名.cbnd');
        assert.equal(posts[0].query.get('source'), '来源 A');
    });

    test(file + ' 等待许可规则时锁定点击时的投稿内容，换曲后忽略已发出的旧投稿结果', async t => {
        const quota = gate(), posting = gate();
        const { page, calls } = await open(t, file, async call => {
            if (call.path === '/api/upload/quota') await quota.hold();
            if (call.path === '/api/upload') await posting.hold();
        });
        await importFile(page);
        await quota.started;
        const first = ['已确认', '2', '6', '原始来源'];
        await fillDraft(page, first);
        await page.click('#apiUploadBtn');
        await fillDraft(page, ['未确认', '1', '2', '编辑中']);
        quota.release();
        await posting.started;
        const posts = calls.filter(c => c.method === 'POST');
        assert.equal(posts.length, 1);
        assert.deepEqual(Object.fromEntries(posts[0].query), {
            name: '已确认.cbnd', sourceType: '2', licenseType: '6', source: '原始来源'
        });
        await importFile(page, '下一首.mid', midi(62));
        await fillDraft(page, ['下一首', '4', '7', '新来源']);
        posting.release();
        await page.waitForFunction(() => !document.querySelector('#apiUploadBtn').disabled);
        assert.deepEqual(await readDraft(page), ['下一首', '4', '7', '新来源']);
        assert.equal(await page.textContent('#apiUploadStatus'), '');
        assert.equal(calls.filter(c => c.path === '/api/upload/quota').length, 1);
    });

    test(file + ' 表单校验、预检重复、审核编号及配额，POST 正文仅比本地下载多标题', async t => {
        let duplicate = true;
        const { page, calls } = await open(t, file, call => {
            if (call.path === '/api/upload/check' && duplicate) return { ok: true, exists: true, where: 'review' };
            if (call.path === '/api/upload/quota') {
                return { ok: true, data: { cbndVersions: [1], rights: { sourceRequiredFor: [2, 4], sourceMaxLen: 32 } } };
            }
        });
        await importFile(page);
        await page.waitForSelector('#apiUploadBox');
        await page.waitForFunction(() => document.querySelector('#apiUploadSource').maxLength === 32);
        assert.match(await page.textContent('#apiQuotaCountdown'), /^\d\d:\d\d$/);
        const status = '#apiUploadStatus';
        await page.click('#apiUploadBtn');
        await waitText(page, status, '请选择来源属性');
        await page.selectOption('#apiUploadSourceType', '2');
        await page.click('#apiUploadBtn');
        await waitText(page, status, '请选择许可协议');
        await page.selectOption('#apiUploadLicenseType', '6');
        await page.click('#apiUploadBtn');
        await waitText(page, status, '必须填写来源');
        assert.equal(calls.filter(c => c.path === '/api/upload/check').length, 0);
        await page.fill('#apiUploadSource', '  测试 +&  ');
        await page.click('#apiUploadBtn');
        await waitText(page, status, '正在等管理员审核');
        assert.equal(calls.filter(c => c.method === 'POST').length, 0);
        duplicate = false;
        await page.locator('[name=targetPlatform][value=java]').evaluate(el => el.click());
        const expected = (await download(page, 'cbnd')).buffer;
        await page.fill('#apiUploadName', '模拟投稿.cbnd');
        await page.click('#apiUploadBtn');
        await waitText(page, status, '待审核编号 123');
        assert.match(await page.textContent(status), /剩余配额 1\/3/);
        const posted = calls.filter(c => c.method === 'POST');
        assert.equal(posted.length, 1);
        const post = posted[0];
        assert.equal(post.path, '/api/upload');
        assert.deepEqual(Object.fromEntries(post.query), {
            name: '模拟投稿.cbnd', sourceType: '2', licenseType: '6', source: '测试 +&'
        });
        assert.equal(post.headers['content-type'], 'application/octet-stream');
        assertSubmission(post, expected);
        assert.deepEqual((await download(page, 'cbnd')).buffer, expected);
        assert.equal(await page.inputValue('#apiUploadSourceType'), '');
        assert.equal(await page.inputValue('#apiUploadLicenseType'), '');
        assert.equal(await page.inputValue('#apiUploadSource'), '');
    });

    test(file + ' 公告分页、分享元数据、设置回填和分享链接，分享导入不自动播放', async t => {
        const pmt = { plat: 'java', oct: 1, sb: 'pulse', snap: 1, vel: 1 };
        const query = 'shareid=42&pmt=' + Buffer.from(JSON.stringify(pmt)).toString('base64url');
        const { page, calls } = await open(t, file, call => {
            if (call.path === '/api/announcements') {
                const i = Number(call.query.get('offset'));
                return { ok: true, data: { total: 2, subtitle: '副标题', items: [
                    { date: '2026-01-01', title: '公告' + i, items: [{ html: '<b>正文</b>', highlight: true }] }
                ] } };
            }
        }, query);
        await page.waitForSelector('#stats .success');
        await page.waitForSelector('#annList .ann-hl b');
        assert.equal(await page.textContent('#annSubtitle'), '副标题');
        assert.ok(await page.isHidden('#shareModal'));
        await page.click('#annMoreBtn');
        await waitText(page, '#annList', '公告1');
        assert.equal(await page.locator('#annList .ann-item').count(), 2);
        assert.ok(await page.isHidden('#annMoreBtn'));
        await page.click('#modalCloseBtn');
        await page.waitForSelector('#shareModal');
        await waitText(page, '#shareCard', '在线脉冲');
        await waitText(page, '#shareCard', '模拟数据');
        assert.ok(await page.isVisible('#shareParamsNote'));
        assert.equal(await page.inputValue('#octaveShift'), '1');
        assert.equal(await page.inputValue('#scoreboardName'), 'pulse');
        assert.ok(await page.isChecked('[name=targetPlatform][value=java]'));
        assert.equal(await page.evaluate(() => observed.sounds), 0);
        assert.deepEqual(calls.filter(c => c.path === '/api/announcements').map(c => c.query.toString()),
            ['limit=5&offset=0', 'limit=5&offset=1']);
        assert.deepEqual(calls.filter(c => /\/(song|download)\//.test(c.path)).map(c => c.path),
            ['/api/song/42', '/api/download/42']);
        await page.click('#shareCloseBtn');
        await page.click('#shareBtn');
        const link = new URL(await page.evaluate(() => observed.copied));
        assert.equal(link.searchParams.get('shareid'), '42');
        const params = JSON.parse(Buffer.from(link.searchParams.get('pmt'), 'base64url').toString());
        assert.deepEqual(params, { plat: 'java', oct: 1, sb: 'pulse', vel: 1 });
    });

    test(file + ' 分享详情 404 时仍可下载，初始空库可用，断网恢复后重试健康检查', async t => {
        let online = false;
        const { page, calls } = await open(t, file, call => {
            if (call.path === '/api/health') return online ? { ok: true, count: 0 } : 'offline';
            if (call.path === '/api/song/42') return { http: 404, json: {} };
        }, 'shareid=42&notice=no');
        await page.waitForSelector('#shareModal');
        await page.click('#shareCloseBtn');
        assert.equal((await download(page, 'cbnd')).name, 'song-42.cbnd');
        await page.waitForSelector('#apiStatus');
        await importFile(page);
        assert.ok(await page.isHidden('#apiUploadBox'));
        online = true;
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await page.waitForSelector('#apiUploadBox');
        await waitText(page, '#latestSongs', '暂无歌曲');
        assert.equal(await page.inputValue('#apiUploadName'), '本地脉冲');
        assert.equal(calls.filter(c => c.path === '/api/health').length, 2);
        assert.ok(!calls.some(c => ['/api/random', '/api/announcements'].includes(c.path)));
    });

    test(file + ' 关闭弹窗取消下载，预检过程中另选本地文件不提交前一首', async t => {
        const downloading = gate(), checking = gate();
        const { page, calls } = await open(t, file, async call => {
            if (call.path === '/api/download/42') await downloading.hold();
            if (call.path === '/api/upload/check') await checking.hold();
        });
        await importFile(page);
        const local = await snapshot(page);
        await page.click('#openPlaylistBtn');
        await page.click('#playlistList .playlist-item');
        await downloading.started;
        await page.click('#closePlaylistBtn');
        downloading.release();
        await page.waitForTimeout(150);
        assert.deepEqual(await snapshot(page), local);
        await page.selectOption('#apiUploadSourceType', '1');
        await page.selectOption('#apiUploadLicenseType', '8');
        await page.click('#apiUploadBtn');
        await checking.started;
        await importFile(page, '下一首.mid', midi(61));
        checking.release();
        await page.waitForFunction(() => !document.querySelector('#apiUploadBtn').disabled);
        assert.ok(!calls.some(c => c.method === 'POST'));
        assert.equal(await page.inputValue('#apiUploadName'), '下一首');
        assert.equal(await page.textContent('#apiUploadStatus'), '');
        assert.equal(await page.inputValue('#apiUploadLicenseType'), '');
    });

    test(file + ' 新列表已成功时，迟到的旧健康检查不能关闭投稿区', async t => {
        const health = gate();
        const { page, calls } = await open(t, file, async call => {
            if (call.path === '/api/health') {
                await health.hold();
                return 'offline';
            }
            if (call.path === '/api/upload/quota') return 'offline';
        });
        await health.started;
        await importFile(page);
        await page.click('#openPlaylistBtn');
        await waitText(page, '#playlistList', song.name);
        await page.click('#closePlaylistBtn');
        health.release();
        await page.waitForTimeout(100);
        assert.ok(await page.isVisible('#apiUploadBox'));
        assert.ok(await page.isHidden('#apiStatus'));
        await page.waitForSelector('#latestSongs .playlist-item');
        await page.selectOption('#langSelect', 'en');
        assert.equal(calls.filter(c => c.path === '/api/upload/quota').length, 1);
    });

    test(file + ' 健康检查超时前本地流程已经可用，分享请求晚到不能应用旧参数', async t => {
        const health = gate(), sharing = gate();
        const { page } = await open(t, file, async call => {
            if (call.path === '/api/health') await health.hold();
            if (call.path === '/api/song/42') await sharing.hold();
        }, 'notice=false&shareid=42&pmt=' + Buffer.from('{"oct":3}').toString('base64url'));
        await Promise.all([health.started, sharing.started]);
        await importFile(page);
        const local = await snapshot(page);
        await play(page);
        await page.waitForSelector('#apiStatus');
        await waitText(page, '#apiStatus', '超时');
        health.release();
        sharing.release();
        await page.waitForTimeout(100);
        assert.deepEqual(await snapshot(page), local);
        assert.ok(await page.isHidden('#apiUploadBox'));
        assert.ok(await page.isHidden('#shareModal'));
        assert.equal((await download(page, 'cbnd')).name, '本地脉冲.cbnd');
    });
}

test('开发页不带客户端文件仍可本地运行', async t => {
    const { page, calls } = await open(t, 'dev-alone.html');
    assert.ok(await page.isDisabled('#openPlaylistBtn'));
    assert.ok(await page.isVisible('#apiStatus'));
    await importFile(page);
    const local = await snapshot(page);
    await expectImportFailure(page, 'B.mid', Buffer.from('bad'), '解析失败');
    assert.deepEqual(await snapshot(page), local);
    await play(page);
    await download(page, 'cbnd');
    assert.deepEqual(calls, []);
});

test('开发页保留 handleFile，投稿编码不写回冻结的指令缓存', async t => {
    const { page } = await open(t, 'dev.html');
    await importFile(page, '低音.mid', midi(0));
    const actual = await page.evaluate(() => {
        const key = lastChainCmds[0].key;
        const first = Array.from(apiBuildCBNDBytes());
        for (const cmd of lastChainCmds) Object.freeze(cmd);
        const second = Array.from(apiBuildCBNDBytes());
        return { key, now: lastChainCmds[0].key, first, second, handler: observed.handler === handleFile };
    });
    assert.ok(actual.handler);
    assert.equal(actual.key, -12);
    assert.equal(actual.now, -12);
    assert.deepEqual(actual.first, actual.second);
    assert.deepEqual([...((await download(page, 'cbnd')).buffer)], actual.first);
});

test('双击单文件发布页的默认路径，断网公告可关闭并继续本地操作', async t => {
    const { page, calls } = await open(t, 'index.html', () => 'offline', null);
    assert.equal(new URL(page.url()).search, '');
    assert.equal(await page.locator('script[src]').count(), 0);
    await page.waitForSelector('#annStatus:not(:empty)');
    await page.click('#modalCloseBtn');
    await importFile(page);
    await play(page);
    assert.equal((await download(page, 'nbs')).name, '本地脉冲.nbs');
    assert.deepEqual(calls.map(c => c.path).sort(), ['/api/announcements', '/api/health']);
});
