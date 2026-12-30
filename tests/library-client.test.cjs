'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const library = require('../src/library-client.js');

const base = 'https://library.invalid';
const item = { id: 42, name: '脉冲', sec: 2, group: 1, tempo: 20, loop: true, downloads: 5,
    sourceType: 1, licenseType: 2, source: '测试', geo: '本地' };
const page = { ok: true, items: [item], total: 12, totalPages: 3 };
const json = (body, etag) => Response.json(body, etag ? { headers: { ETag: etag } } : {});
const offline = () => { throw new TypeError('offline'); };
const noChange = () => new Response(null, { status: 304 });
const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};

function fixture(respond, options = {}, lib = library) {
    const calls = [];
    const client = lib.createClient({ baseUrl: base + '///', ...options, fetch(url, init) {
        const call = { url, init, path: url.slice(base.length) };
        calls.push(call);
        return respond(call, calls.length);
    } });
    return { client, calls };
}
function memoryStorage() {
    const map = new Map();
    return { getItem: key => map.get(key), setItem: (key, value) => map.set(key, value) };
}

test('不依赖 DOM，健康检查允许空库，列表、搜索和排序按协议编码', async () => {
    const { client, calls } = fixture(({ path }) => {
        if (path === '/api/health') return json({ ok: true, count: 0 });
        if (path.startsWith('/api/search?')) return json({ ok: true, items: [], total: 0, totalPages: 0 });
        return json(page);
    });
    assert.deepEqual(await client.health(), { count: 0 });
    const result = await client.page({ page: 2, size: 5 });
    assert.deepEqual(result, { total: 12, totalPages: 3, items: [{
        id: 42, name: '脉冲', type: 'cbnd', durationSec: 2, instrumentGroups: 1, tempo: 20,
        supportsLoop: true, downloads: 5, sourceType: 1, licenseType: 2, source: '测试', geo: '本地'
    }] });
    assert.deepEqual(await client.page({ query: ' #42 +&测试 ', sort: 'downloads', order: 'asc' }),
        { total: 0, totalPages: 1, items: [] });
    await client.page({ query: '  ' });
    assert.deepEqual(calls.map(c => c.path), [
        '/api/health', '/api/songs?page=2&size=5&sort=time&order=desc',
        '/api/search?q=%2342%20%2B%26%E6%B5%8B%E8%AF%95&page=1&size=12&sort=downloads&order=asc',
        '/api/songs?page=1&size=12&sort=time&order=desc'
    ]);
    assert.ok(calls.every(c => c.url.startsWith(base + '/api/') && c.init.cache === 'no-store'));
    await assert.rejects(client.page({ sort: 'other' }), { code: 'BAD_SORT' });
    await assert.rejects(client.page({ page: 0 }), { code: 'BAD_PAGE' });
    assert.equal(calls.length, 4);
});

test('推荐兼容 data/items 两种响应，详情与下载编码路径，公告按条目数分页', async () => {
    const data = { subtitle: '说明', total: 8, items: [{ title: '信息', items: [{ html: '内容' }] }] };
    const { client, calls } = fixture((_, n) => [
        json({ ok: true, data: [item] }), json(page),
        json({ ok: true, data: { name: '详情' } }), new Response(Uint8Array.of(1, 2, 3)),
        json({ ok: true, data })
    ][n - 1]);
    assert.deepEqual(await client.random(), await client.random(3));
    assert.equal((await client.detail('a/b +')).id, 'a/b +');
    assert.deepEqual(new Uint8Array(await client.download('a/b +')), Uint8Array.of(1, 2, 3));
    assert.deepEqual(await client.announcements({ offset: 5 }), data);
    assert.deepEqual(calls.map(c => c.path), [
        '/api/random?count=5', '/api/random?count=3', '/api/song/a%2Fb%20%2B',
        '/api/download/a%2Fb%20%2B', '/api/announcements?limit=5&offset=5'
    ]);
});

test('404、500、业务错误保留状态和结构化明细，不写入分页缓存', async () => {
    const detail = { retryAfterMs: 550 };
    const { client, calls } = fixture((_, n) => {
        if (n === 1) return Response.json({ error: { code: 'SONG_NOT_FOUND', message: 'gone' } }, { status: 404 });
        if (n === 2) return new Response('not JSON', { status: 500 });
        if (n === 3) return json({ ok: false, error: { code: 'RATE_LIMITED', detail } }, '"bad"');
        return json(page);
    });
    await assert.rejects(client.download(1), { kind: 'http', status: 404, code: 'SONG_NOT_FOUND', serverMessage: 'gone' });
    await assert.rejects(client.page(), { kind: 'http', status: 500 });
    await assert.rejects(client.page(), { kind: 'api', status: 200, code: 'RATE_LIMITED', detail });
    await client.page({}, { onCached: assert.fail });
    assert.equal(calls[3].init.headers, undefined);
});

test('非法 JSON、异常响应结构、损坏的条目和空文件不会冒充成功', async () => {
    for (const [method, args, response] of [
        ['page', [], new Response('<html>')],
        ['page', [], json({ ok: true, items: 'bad' })],
        ['page', [], json({ ...page, totalPages: -2 })],
        ['page', [], json({ ...page, items: [null] })],
        ['page', [], json({ ...page, items: [{ name: 'no id' }] })],
        ['detail', [42], json({ ok: true })],
        ['health', [], json({ ok: true, count: '3' })],
        ['random', [], json({ ok: true, data: {} })],
        ['announcements', [], json({ ok: true, data: { items: [{}] } })],
        ['quota', [], json({ ok: true, data: [] })],
        ['download', [42], new Response(null)]
    ]) {
        const { client } = fixture(() => response);
        await assert.rejects(client[method](...args), { kind: 'invalid' });
    }
});

test('超时覆盖请求、JSON 和二进制正文，超时后可重新请求', async () => {
    for (const [method, args, response] of [
        ['health', [], new Promise(() => {})],
        ['page', [], { ok: true, json: () => new Promise(() => {}) }],
        ['download', [1], { ok: true, arrayBuffer: () => new Promise(() => {}) }]
    ]) {
        const { client, calls } = fixture((_, n) => n === 1 ? response : json(page),
            { timeouts: { health: 10, request: 10, download: 10 } });
        await assert.rejects(client[method](...args), { kind: 'timeout' });
        assert.equal(calls[0].init.signal.aborted, true);
        assert.equal((await client.page()).items.length, 1);
    }
});

test('同一 GET 共享请求，独立取消，最后一个订阅者离开后中止传输', async () => {
    const slow = deferred();
    const { client, calls } = fixture(() => slow.promise);
    const a = new AbortController(), b = new AbortController();
    const first = client.page({}, { signal: a.signal });
    const second = client.page({}, { signal: b.signal });
    assert.equal(calls.length, 1);
    a.abort();
    await assert.rejects(first, { kind: 'cancelled' });
    assert.equal(calls[0].init.signal.aborted, false);
    slow.resolve(json(page));
    assert.equal((await second).total, 12);
    const c = new AbortController();
    const next = client.health({ signal: c.signal });
    c.abort();
    await assert.rejects(next, { kind: 'cancelled' });
    assert.equal(calls[1].init.signal.aborted, true);
    await assert.rejects(client.health({ signal: c.signal }), { kind: 'cancelled' });
    assert.equal(calls.length, 2);
});

test('连续相同查询共用传输，慢请求无法覆盖新排序或新搜索词', async () => {
    const latest = library.createLatest();
    const slow = deferred();
    const { client, calls } = fixture((_, n) => n === 1 ? slow.promise : json(page));
    const run = params => latest.run(signal => client.page(params, { signal }));
    const first = assert.rejects(run({ query: 'old' }), { kind: 'cancelled' });
    const second = assert.rejects(run({ query: 'old' }), { kind: 'cancelled' });
    assert.equal(calls.length, 1);
    const third = assert.rejects(run({ query: 'old', sort: 'id' }), { kind: 'cancelled' });
    const last = await run({ query: 'new', sort: 'id' });
    slow.resolve(json({ ...page, total: 500 }));
    await Promise.all([first, second, third]);
    assert.equal(last.total, 12);
    assert.equal(calls.length, 3);
    assert.ok(calls[0].init.signal.aborted);
    await client.page({ query: 'old' }, { onCached: assert.fail });
});

test('无 AbortController 时仍有超时和过期响应保护', async () => {
    const source = readFileSync(require.resolve('../src/library-client.js'), 'utf8');
    const lib = runInNewContext(source + '\nCBNoteLibrary', { setTimeout, clearTimeout });
    const latest = lib.createLatest();
    const slow = deferred();
    const old = latest.run(() => slow.promise);
    assert.equal(await latest.run(() => Promise.resolve(2)), 2);
    slow.resolve(1);
    await assert.rejects(old, { kind: 'cancelled' });
    const { client } = fixture(() => new Promise(() => {}), { timeouts: { health: 10 } }, lib);
    await assert.rejects(client.health(), { kind: 'timeout' });
});

test('内存首屏立即回显，指纹未变复用，更新后覆盖，断网仅回退相同查询', async () => {
    const { client, calls } = fixture((_, n) => {
        if (n === 1) return json({ ...page, sha256: 'v+1' });
        if (n === 2) return json({ ok: true, unchanged: true });
        if (n === 3) return json({ ...page, total: 10, sha256: 'v2' });
        if (n < 10) return offline();
        return json({ ...page, total: 9 });
    });
    const first = await client.page();
    let painted;
    const work = client.page({}, { onCached: value => { painted = value; } });
    assert.equal(painted, first);
    assert.equal(await work, first);
    assert.match(calls[1].path, /&sha256=v%2B1$/);
    assert.equal((await client.page()).total, 10);
    const stale = await client.page();
    assert.equal(stale.stale, true);
    assert.equal(stale.total, 10);
    assert.match(calls[3].path, /&sha256=v2$/);
    for (const params of [{ page: 2 }, { size: 5 }, { query: 'a' }, { order: 'asc' }, { sort: 'id' }]) {
        await assert.rejects(client.page(params, { onCached: assert.fail }), { kind: 'network' });
    }
    assert.equal((await client.page()).total, 9);
});

test('ETag 跨实例命中、304 无正文时只重取一次，缓存按服务地址隔离', async () => {
    const storage = memoryStorage();
    await fixture(() => json(page, '"v1"'), { storage }).client.page();
    const { client, calls } = fixture(() => noChange(), { storage });
    assert.equal((await client.page()).total, 12);
    assert.equal(calls[0].init.headers['If-None-Match'], '"v1"');
    const other = fixture((_, n) => n === 1 ? noChange() : json(page),
        { storage, baseUrl: 'https://another.invalid' });
    await other.client.page({}, { onCached: assert.fail });
    assert.equal(other.calls.length, 2);
    assert.ok(other.calls.every(c => !c.init.headers));
    const broken = fixture(noChange);
    await assert.rejects(broken.client.page(), { kind: 'invalid' });
    assert.equal(broken.calls.length, 2);
});

test('缓存禁用或损坏仍可请求。只保存校验过的成功响应，限制内存容量', async () => {
    for (const getItem of [offline, () => '{', () => 'null', () => '[]']) {
        const { client } = fixture(() => json(page, '"v"'), { storage: { getItem, setItem: offline } });
        assert.equal((await client.page()).total, 12);
    }
    const storage = memoryStorage();
    const { client } = fixture((_, n) => n === 1 ? json({ ok: true, items: [{}] }, '"bad"') : json(page), { storage });
    await assert.rejects(client.page(), { kind: 'invalid' });
    await client.page({}, { onCached: assert.fail });
    // 只验证内存的 30 页上限，避免淘汰后仍能从 60 条会话快照中恢复。
    const memoryOnly = fixture(() => json(page)).client;
    await memoryOnly.page();
    for (let i = 0; i < 30; i++) await memoryOnly.page({ query: String(i) });
    await memoryOnly.page({}, { onCached: assert.fail });
    let retained;
    await memoryOnly.page({ query: '29' }, { onCached: data => { retained = data; } });
    assert.equal(retained.items[0].id, item.id);
});

const upload = { bytes: Uint8Array.of(20, 0, 0, 1), name: '测试 +&', sourceType: 1, licenseType: 2 };
const digest = createHash('sha256').update(upload.bytes).digest('hex');

test('投稿来源和许可必选，默认 2 和 4 必填，1 和 3 选填，支持服务端下发规则', async () => {
    const rights = { sourceMaxLen: 2, sourceRequiredFor: [1] };
    const { client, calls } = fixture(() => json({ ok: true, data: { rights } }));
    const quota = await client.quota();
    assert.deepEqual(quota.rights, rights);
    assert.equal(calls[0].path, '/api/upload/quota');
    for (const [fields, code] of [
        [{ sourceType: '' }, 'MISSING_SOURCE_TYPE'], [{ sourceType: 5 }, 'INVALID_SOURCE_TYPE'],
        [{ licenseType: '' }, 'MISSING_LICENSE_TYPE'], [{ licenseType: '01' }, 'INVALID_LICENSE_TYPE'],
        [{ sourceType: 2, source: '  ' }, 'MISSING_SOURCE'], [{ sourceType: 4 }, 'MISSING_SOURCE'],
        [{ source: '中'.repeat(201) }, 'SOURCE_TOO_LONG'],
        [{ bytes: new Uint8Array(512 * 1024 + 1) }, 'PAYLOAD_TOO_LARGE']
    ]) {
        await assert.rejects(client.submit({ ...upload, ...fields }), { kind: 'validation', code });
    }
    assert.equal(calls.length, 1);
    for (const st of [1, 3]) {
        assert.equal(library.validateRights({ sourceType: st, licenseType: 8 }).source, '');
    }
    assert.throws(() => library.validateRights(upload, rights), { code: 'MISSING_SOURCE' });
    assert.equal(library.validateRights({ ...upload, source: ' 甲🌱 ' }, rights).source, '甲🌱');
    assert.throws(() => library.validateRights({ ...upload, source: '甲🌱乙' }, rights), { code: 'SOURCE_TOO_LONG' });
});

test('预检在库和待审重复都阻止 POST，摘要对应实际字节', async () => {
    for (const where of ['library', 'review']) {
        const { client, calls } = fixture(() => json({ ok: true, exists: true, where }));
        const result = await client.submit(upload, { onUploading: assert.fail });
        assert.equal(result.duplicate, true);
        assert.equal(result.where, where);
        assert.deepEqual(calls.map(c => c.path), ['/api/upload/check?sha256=' + digest]);
        assert.equal(calls[0].init.body, undefined);
    }
});

test('POST 使用原始二进制和编码后的参数，保留审核编号、配额和立即发布状态', async () => {
    const quota = { remaining: 1, maxPerHour: 3 };
    for (const source of ['', ' 原作 &+ ']) {
        const { client, calls } = fixture((_, n) => n === 1 ? json({ ok: true, exists: false })
            : json({ ok: true, id: 8, status: source ? 'pending' : 'published', quota }));
        const result = await client.submit({ ...upload, source });
        assert.equal(result.pending, !!source);
        assert.equal(result.id, 8);
        assert.deepEqual(result.quota, quota);
        assert.equal(calls.length, 2);
        const { path, init } = calls[1];
        assert.equal(path, '/api/upload?name=' + encodeURIComponent(upload.name + '.cbnd')
            + '&sourceType=1&licenseType=2' + (source ? '&source=' + encodeURIComponent(source.trim()) : ''));
        assert.equal(init.method, 'POST');
        assert.deepEqual(init.body, upload.bytes);
        assert.equal(init.headers['Content-Type'], 'application/octet-stream');
        assert.equal(init.headers['X-Content-Sha256'], digest);
    }
});

test('预检不可用时沿用原版尽力提交策略，第三方错误和超时均不重试 POST', async () => {
    for (const [kind, response] of [['http', new Response(null, { status: 500 })], ['timeout', new Promise(() => {})]]) {
        const { client, calls } = fixture((_, n) => n === 1 ? offline() : response, { timeouts: { upload: 10 } });
        await assert.rejects(client.submit(upload), { kind });
        assert.equal(calls.length, 2);
        assert.equal(calls[1].init.method, 'POST');
        assert.equal(calls[1].init.headers['X-Content-Sha256'], undefined);
    }
});

test('重复点击不产生重复投稿，取消预检不能降级成 POST', async () => {
    const checking = deferred();
    const { client, calls } = fixture(() => {
        checking.resolve();
        return new Promise(() => {});
    });
    const ctrl = new AbortController();
    const first = client.submit(upload, { signal: ctrl.signal });
    await checking.promise;
    await assert.rejects(client.submit(upload), { code: 'UPLOAD_IN_PROGRESS' });
    ctrl.abort();
    await assert.rejects(first, { kind: 'cancelled' });
    assert.equal(calls.length, 1);
});

test('预检即使通过 HTTP 错误报告重复，也不会继续 POST', async () => {
    for (const error of [{ code: 'DUPLICATE_IN_REVIEW' }, { message: 'DUPLICATE_IN_LIBRARY' }]) {
        const { client, calls } = fixture(() => Response.json({ ok: false, error }, { status: 409 }));
        const result = await client.submit(upload);
        assert.equal(result.duplicate, true);
        assert.equal(calls.length, 1);
    }
});

for (const [format, status, fields, code] of [
    ['嵌套取消码', 400, { error: { code: 'CLIENT_ABORTED' } }, 'CLIENT_ABORTED'],
    ['顶层重复码', 409, { code: 'DUPLICATE_IN_REVIEW' }, 'DUPLICATE_IN_REVIEW'],
    ['字符串重复码', 409, { error: 'DUPLICATE_IN_REVIEW' }, 'DUPLICATE_IN_REVIEW']
]) {
    test('R3-C1 预检' + format + '不触发上传，允许下一次手动重试', async () => {
        let sending = 0;
        const { client, calls } = fixture(({ init }, n) => {
            if (n === 1) return Response.json({ ok: false, ...fields }, { status });
            return json(init.method === 'POST' ? { ok: true, id: 8 } : { ok: true, exists: false });
        });
        const submit = () => client.submit(upload, { onUploading() { sending++; } });
        const outcome = await submit().catch(error => error);
        assert.equal(calls.filter(c => c.init.method === 'POST').length, 0);
        assert.equal(sending, 0);
        assert.deepEqual(calls.map(c => c.path), ['/api/upload/check?sha256=' + digest]);
        if (code === 'CLIENT_ABORTED') {
            assert.ok(outcome instanceof library.LibraryError);
            assert.equal(outcome.status, status);
            assert.equal(outcome.code, code);
            assert.equal(outcome.kind, 'cancelled');
            assert.equal(outcome.cause.kind, 'http');
        } else {
            assert.deepEqual(outcome, { duplicate: true, exists: true, where: 'review', message: code });
        }
        assert.equal((await submit()).id, 8);
        assert.equal(sending, 1);
        assert.deepEqual(calls.map(c => c.init.method || 'GET'), ['GET', 'GET', 'POST']);
    });
}

test('R3-C1 预检按精确业务码区分取消、已入库和审核中重复，兼容 HTTP 成功的失败正文', async () => {
    for (const [fields, code, where] of [
        [{ error: { message: 'CLIENT_ABORTED' } }, 'CLIENT_ABORTED'],
        [{ code: 'CLIENT_ABORTED' }, 'CLIENT_ABORTED'],
        [{ error: 'CLIENT_ABORTED' }, 'CLIENT_ABORTED'],
        [{ error: { code: 'DUPLICATE' } }, 'DUPLICATE', 'library'],
        [{ error: { message: 'DUPLICATE_IN_REVIEW' } }, 'DUPLICATE_IN_REVIEW', 'review'],
        [{ code: 'DUPLICATE_IN_LIBRARY' }, 'DUPLICATE_IN_LIBRARY', 'library'],
        [{ error: 'DUPLICATE_IN_LIBRARY' }, 'DUPLICATE_IN_LIBRARY', 'library']
    ]) {
        const { client, calls } = fixture(() => json({ ok: false, ...fields }));
        if (where) {
            assert.deepEqual(await client.submit(upload), { duplicate: true, exists: true, where, message: code });
        } else {
            await assert.rejects(client.submit(upload), error =>
                error.kind === 'cancelled' && error.status === 200 && error.code === code && error.cause.kind === 'api');
        }
        assert.equal(calls.length, 1);
    }
});

for (const [stage, status] of [['fetch'], ['成功正文', 200], ['错误正文', 409]]) {
    test('R3-C4 预检' + stage + '原生 AbortError 终止投稿，保留原因并可手动重试', async () => {
        for (const signal of [undefined, new AbortController().signal]) {
            const abort = new DOMException('Mock cancelled request', 'AbortError');
            let sending = 0;
            const { client, calls } = fixture(({ init }, n) => {
                if (n > 2 || init.method === 'POST') {
                    return json(init.method === 'POST' ? { ok: true, id: 8 } : { ok: true, exists: false });
                }
                if (!status) throw abort;
                return { ok: status === 200, status, async json() { throw abort; } };
            });
            const cancelled = error => error instanceof library.LibraryError && error.kind === 'cancelled'
                && error.cause === abort && error.status === status && error.code === undefined;
            await assert.rejects(client.checkUpload(digest, { signal }), cancelled);
            const submit = () => client.submit(upload, { signal, onUploading() { sending++; } });
            await assert.rejects(submit(), cancelled);
            assert.equal(signal?.aborted ?? false, false);
            assert.equal(sending, 0);
            assert.deepEqual(calls.map(c => c.path), Array(2).fill('/api/upload/check?sha256=' + digest));
            assert.equal((await submit()).id, 8);
            assert.equal(sending, 1);
            assert.deepEqual(calls.map(c => c.init.method || 'GET'), ['GET', 'GET', 'GET', 'POST']);
        }
    });
}

test('R3-C4 已收到部分 JSON 时中止原生流，不提交或误判为语法错误', async () => {
    const abort = new DOMException('partial response', 'AbortError');
    const { client, calls } = fixture(() => new Response(new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode('{"ok":true,')); },
        pull(controller) { controller.error(abort); }
    })));
    await assert.rejects(client.submit(upload), error =>
        error.kind === 'cancelled' && error.cause === abort && error.status === 200);
    assert.deepEqual(calls.map(c => c.path), ['/api/upload/check?sha256=' + digest]);
});

test('R3-C4 网络异常的消息文字包含 AbortError 时仍按网络失败处理', async () => {
    const { client, calls } = fixture(({ init }) => {
        if (init.method === 'POST') return json({ ok: true, id: 8 });
        throw new TypeError('AbortError');
    });
    await assert.rejects(client.checkUpload(digest), { kind: 'network' });
    assert.equal((await client.submit(upload)).id, 8);
    assert.equal(calls.filter(c => c.init.method === 'POST').length, 1);
});

test('R3-C4 内部超时引发的 AbortError 仍是 timeout，预检降级只发送一次', async () => {
    for (const body of [false, true]) {
        const { client, calls } = fixture(({ init }) => {
            if (init.method === 'POST') return json({ ok: true, id: 9 });
            const wait = () => new Promise((_, reject) => init.signal.addEventListener('abort',
                () => reject(new DOMException('timer', 'AbortError')), { once: true }));
            return body ? { ok: true, status: 200, json: wait } : wait();
        }, { timeouts: { request: 15 } });
        await assert.rejects(client.checkUpload(digest), { kind: 'timeout' });
        assert.equal((await client.submit(upload)).id, 9);
        assert.deepEqual(calls.map(c => c.init.method || 'GET'), ['GET', 'GET', 'POST']);
        assert.equal(calls[2].init.headers['X-Content-Sha256'], undefined);
    }
});

test('R3-C4 二进制读取、已有快照的分页及已发送的 POST 中止，不降级、不重试', async () => {
    const abort = new DOMException('cancelled', 'AbortError');
    const cancelled = e => e.kind === 'cancelled' && e.cause === abort;
    const { client, calls } = fixture(({ path, init }, n) => {
        if (n === 1) return json(page);
        if (path.startsWith('/api/songs')) throw abort;
        if (path.startsWith('/api/download')) return { ok: true, status: 200, async arrayBuffer() { throw abort; } };
        if (init.method === 'POST') return { ok: true, status: 200, async json() { throw abort; } };
        return json({ ok: true, exists: false });
    });
    const cached = await client.page();
    let hit;
    await assert.rejects(client.page({}, { onCached: data => { hit = data; } }), cancelled);
    assert.deepEqual(hit, cached);
    await assert.rejects(client.download(42), cancelled);
    await assert.rejects(client.submit(upload), cancelled);
    assert.equal(calls.filter(c => c.init.method === 'POST').length, 1);
});

test('R3-C4 本地摘要操作明确中止时不开始预检或上传', async () => {
    const abort = new DOMException('cancelled', 'AbortError');
    const source = readFileSync(require.resolve('../src/library-client.js'), 'utf8');
    const lib = runInNewContext(source + '\nCBNoteLibrary', { setTimeout, clearTimeout, Uint8Array,
        crypto: { subtle: { async digest() { throw abort; } } } });
    const { client, calls } = fixture(() => json({ ok: true }), {}, lib);
    await assert.rejects(client.submit(upload), e => e.kind === 'cancelled' && e.cause === abort);
    assert.equal(calls.length, 0);
});

test('R3-C1 未知 409 不误报重复，预检不可用、断网或超时仍按原策略只尝试一次 POST', async () => {
    const conflict = () => Response.json({ ok: false, error: { code: 'NOT_DUPLICATE' } }, { status: 409 });
    await assert.rejects(fixture(conflict).client.checkUpload(digest),
        { kind: 'http', status: 409, code: 'NOT_DUPLICATE' });
    for (const [respond, header] of [
        [conflict, digest],
        [() => new Response('unavailable', { status: 503 }), digest],
        [offline, undefined],
        [() => new Promise(() => {}), undefined]
    ]) {
        const { client, calls } = fixture((_, n) => n === 1 ? respond() : json({ ok: true, id: 9 }),
            { timeouts: { request: 15 } });
        assert.equal((await client.submit(upload)).id, 9);
        assert.deepEqual(calls.map(c => c.init.method || 'GET'), ['GET', 'POST']);
        assert.equal(calls[1].init.headers['X-Content-Sha256'], header);
    }
});

test('R3-C1 文件 POST 已发出时的 CLIENT_ABORTED 保留 HTTP 错误，不重发也不误报预检取消', async () => {
    const { client, calls } = fixture((_, n) => n === 1 ? json({ ok: true, exists: false })
        : Response.json({ ok: false, error: { code: 'CLIENT_ABORTED' } }, { status: 400 }));
    await assert.rejects(client.submit(upload), { kind: 'http', status: 400, code: 'CLIENT_ABORTED' });
    assert.deepEqual(calls.map(c => c.init.method || 'GET'), ['GET', 'POST']);
});

test('列表缩短导致页码失效后，不能再回退到那一页的旧数据', async () => {
    const storage = memoryStorage();
    const { client } = fixture((_, n) => {
        if (n === 1) return json(page, '"old"');
        if (n === 2) return json({ ok: true, total: 1, totalPages: 1, items: [] });
        return offline();
    }, { storage });
    const params = { page: 2 };
    await client.page(params);
    assert.equal((await client.page(params)).totalPages, 1);
    for (const c of [client, fixture(offline, { storage }).client]) {
        await assert.rejects(c.page(params, { onCached: assert.fail }), { kind: 'network' });
    }
});

const pagesKey = 'cbnd_api_pages_v2:' + base;
const firstPath = '/api/songs?page=1&size=12&sort=time&order=desc';
const version = n => ({ ...page, sha256: 'fp' + n, items: [{ ...item, name: 'v' + n }] });
function countedStorage() {
    const store = memoryStorage();
    return {
        writes: 0,
        getItem: store.getItem,
        setItem(key, value) { this.writes++; store.setItem(key, value); },
        entries() { return new Map(JSON.parse(this.getItem(pagesKey) || '[]')); }
    };
}
async function assertOfflinePage(client, name, params = {}) {
    const cached = [];
    const result = await client.page(params, { onCached: value => cached.push(value.items[0].name) });
    assert.deepEqual(cached, [name]);
    assert.equal(result.stale, true);
    assert.equal(result.items[0].name, name);
}

for (const tag of ['"e2"', undefined]) {
    test('指纹更新' + (tag ? '带 ETag' : '无 ETag') + '，重建客户端离线回显新版，恢复时按普通 URL 重新验证', async () => {
        const storage = countedStorage();
        const { client, calls } = fixture((_, n) => n === 1 ? json(version(1), '"e1"') : json(version(2), tag), { storage });
        assert.equal((await client.page()).items[0].name, 'v1');
        assert.equal(storage.entries().get(firstPath).etag, '"e1"');
        const before = fixture(offline, { storage });
        await assertOfflinePage(before.client, 'v1');
        assert.equal(before.calls[0].init.headers['If-None-Match'], '"e1"');

        const painted = [];
        const refreshed = await client.page({}, { onCached: data => painted.push(data.items[0].name) });
        assert.deepEqual(painted, ['v1']);
        assert.equal(refreshed.items[0].name, 'v2');
        assert.deepEqual(calls.map(c => c.path), [firstPath, firstPath + '&sha256=fp1']);
        assert.equal(calls[1].init.headers, undefined);
        assert.equal(storage.entries().get(firstPath)?.body.items[0].name, 'v2');
        assert.equal(storage.writes, 2);

        const after = fixture((_, n) => n === 1 ? offline() : json(version(3), '"e3"'), { storage });
        await assertOfflinePage(after.client, 'v2');
        assert.equal((await after.client.page()).items[0].name, 'v3');
        assert.equal(after.calls.length, 2);
        assert.ok(after.calls.every(c => c.path === firstPath && !c.init.headers));
        assert.equal(storage.entries().get(firstPath).etag, '"e3"');
        assert.equal(storage.writes, 3);
        await assertOfflinePage(fixture(offline, { storage }).client, 'v3');
    });
}

test('普通 URL 无校验器也可持久回显，正文超时返回 stale，HTTP 和协议错误不改快照', async () => {
    const storage = countedStorage();
    await fixture(() => json(page), { storage }).client.page();
    const stuck = { ok: true, status: 200, json: () => new Promise(() => {}) };
    const hit = fixture(() => stuck, { storage, timeouts: { request: 10 } });
    await assertOfflinePage(hit.client, item.name);
    assert.ok(hit.calls[0].init.signal.aborted);
    for (const [kind, response] of [
        ['http', new Response('busy', { status: 500 })],
        ['api', json({ ok: false, error: { code: 'INTERNAL' } })],
        ['invalid', json({ ...page, items: [null] }, '"bad"')],
        ['invalid', new Response('bad json')],
        ['invalid', json({ ...page, unchanged: 'bad' })],
        ['invalid', json({ ...page, sha256: {} })]
    ]) {
        const { client } = fixture(() => response, { storage });
        const cached = [];
        await assert.rejects(client.page({}, { onCached: value => cached.push(value) }), { kind });
        assert.equal(cached.length, 1);
        assert.equal(cached[0].items[0].name, item.name);
    }
    await assertOfflinePage(fixture(offline, { storage }).client, item.name);
    assert.equal(storage.writes, 1);
});

test('unchanged 与 304 只复用有效快照，合并并发 GET 且不重复写入', async () => {
    const storage = countedStorage();
    const { client, calls } = fixture((_, n) => n === 1 ? json(version(1), '"e1"')
        : json({ ok: true, unchanged: true }, '"fp-tag"'), { storage });
    const [first, second] = await Promise.all([client.page(), client.page()]);
    assert.deepEqual(first, second);
    assert.equal(calls.length, 1);
    assert.equal(storage.writes, 1);
    assert.deepEqual(await client.page(), first);
    assert.equal(calls[1].path, firstPath + '&sha256=fp1');
    const restored = fixture(noChange, { storage });
    assert.deepEqual(await restored.client.page(), first);
    assert.equal(restored.calls.length, 1);
    assert.equal(restored.calls[0].init.headers['If-None-Match'], '"e1"');
    const same = fixture(() => json(version(1), '"e1"'), { storage });
    assert.deepEqual(await same.client.page(), first);
    assert.equal(storage.writes, 1);
});

test('兼容旧会话记录。坏条目不影响其他页，缺少有效快照的 304 只重取一次', async () => {
    const storage = countedStorage();
    const otherPath = firstPath.replace('page=1', 'page=2');
    storage.setItem(pagesKey, JSON.stringify([
        [firstPath, { etag: '"old"', body: page }], null,
        [otherPath, { etag: '"broken"', body: { ...page, items: [null] } }]
    ]));
    const { client, calls } = fixture((_, n) => n < 3 ? noChange() : json(version(2)), { storage });
    assert.equal((await client.page()).items[0].name, item.name);
    assert.equal(calls[0].init.headers['If-None-Match'], '"old"');
    assert.equal((await client.page({ page: 2 }, { onCached: assert.fail })).items[0].name, 'v2');
    assert.deepEqual(calls.map(c => c.path), [firstPath, otherPath, otherPath]);
    assert.ok(calls.slice(1).every(c => !c.init.headers));
    await assertOfflinePage(fixture(offline, { storage }).client, 'v2', { page: 2 });
});

test('没有快照时重复的 304 或 unchanged 不能写入，存储不可读写时内存仍可回显', async () => {
    for (const reply of [noChange, () => json({ ok: true, unchanged: true })]) {
        const storage = countedStorage();
        const { client, calls } = fixture(reply, { storage });
        await assert.rejects(client.page(), { kind: 'invalid' });
        assert.equal(calls.length, 2);
        assert.equal(storage.writes, 0);
    }
    for (const storage of [{ getItem: offline, setItem: offline }, { getItem: () => '{', setItem: offline }]) {
        const { client } = fixture((_, n) => n === 1 ? json(page) : offline(), { storage });
        await client.page();
        await assertOfflinePage(client, item.name);
    }
});

test('会话最多 60 条快照，服务地址之间相互隔离', async () => {
    const storage = countedStorage();
    const { client } = fixture(() => json(page), { storage });
    for (let i = 0; i < 61; i++) await client.page({ query: String(i) });
    assert.equal(storage.entries().size, 60);
    const restored = fixture(offline, { storage }).client;
    await assert.rejects(restored.page({ query: '0' }, { onCached: assert.fail }), { kind: 'network' });
    for (const query of ['1', '60']) await assertOfflinePage(restored, item.name, { query });
    const other = fixture(offline, { storage, baseUrl: 'https://other.invalid' }).client;
    await assert.rejects(other.page({ query: '60' }, { onCached: assert.fail }), { kind: 'network' });
    assert.equal(storage.writes, 61);
});

test('第一页报告缩页时同步淘汰同一查询的越界页，保留其他查询与分页规格', async () => {
    const storage = countedStorage();
    const { client } = fixture((_, n) => {
        if (n <= 4) return json(page, '"old"');
        if (n === 5) return json({ ...page, total: 1, totalPages: 1 });
        return offline();
    }, { storage });
    for (const params of [{ page: 2 }, { page: 3 }, { page: 3, size: 5 }, { query: 'B', page: 2 }, {}]) {
        await client.page(params);
    }
    for (const c of [client, fixture(offline, { storage }).client]) {
        for (const p of [2, 3]) await assert.rejects(c.page({ page: p }, { onCached: assert.fail }), { kind: 'network' });
        await assertOfflinePage(c, item.name, { page: 3, size: 5 });
        await assertOfflinePage(c, item.name, { query: 'B', page: 2 });
    }
});

test('取消指纹校验后同一页立即重开，迟到的响应不能落盘或覆盖新快照', async () => {
    const storage = countedStorage(), late = deferred();
    const { client, calls } = fixture((_, n) => {
        if (n === 1) return json(version(1), '"e1"');
        if (n === 2) return late.promise;
        return json(version(3), '"e3"');
    }, { storage });
    await client.page();
    const latest = library.createLatest();
    const run = () => latest.run(signal => client.page({}, { signal }));
    const old = assert.rejects(run(), { kind: 'cancelled' });
    latest.cancel();
    const next = run();
    assert.equal(calls.length, 3);
    assert.equal((await next).items[0].name, 'v3');
    late.resolve(json(version(2)));
    await old;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls[1].init.signal.aborted, true);
    assert.equal(storage.writes, 2);
    await assertOfflinePage(fixture(offline, { storage }).client, 'v3');
});

test('取消单个订阅者不影响其他订阅者，最后一次取消不能触发 stale 或持久化', async () => {
    const storage = countedStorage(), slow = deferred();
    const { client, calls } = fixture((_, n) => n === 1 ? json(version(1)) : slow.promise, { storage });
    await client.page();
    const a = new AbortController(), b = new AbortController();
    const first = assert.rejects(client.page({}, { signal: a.signal }), { kind: 'cancelled' });
    const second = assert.rejects(client.page({}, { signal: b.signal }), { kind: 'cancelled' });
    a.abort();
    await first;
    assert.equal(calls[1].init.signal.aborted, false);
    b.abort();
    await second;
    assert.equal(calls[1].init.signal.aborted, true);
    slow.resolve(json(version(2)));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 2);
    assert.equal(storage.writes, 1);
    await assertOfflinePage(fixture(offline, { storage }).client, 'v1');
});

test('多个客户端共享会话时后写入的其他查询不会覆盖已经刷新的快照', async () => {
    const storage = countedStorage();
    const first = fixture((_, n) => json(version(n), '"e' + n + '"'), { storage }).client;
    await first.page();
    const second = fixture(({ path }) => path.includes('q=extra') ? json(page) : offline(), { storage }).client;
    await assertOfflinePage(second, 'v1');
    await first.page();
    await second.page({ query: 'extra' });
    const restored = fixture(offline, { storage }).client;
    await assertOfflinePage(restored, 'v2');
    await assertOfflinePage(restored, item.name, { query: 'extra' });
});

test('读取 JSON 期间网络中断可以回退，错误响应的 HTTP 状态优先', async () => {
    const storage = countedStorage();
    const { client } = fixture((_, n) => {
        if (n === 1) return json(page);
        return { ok: n === 2, status: n === 2 ? 200 : 503, json: offline };
    }, { storage });
    await client.page();
    await assertOfflinePage(client, item.name);
    await assert.rejects(client.page(), { kind: 'http', status: 503 });
    assert.equal(storage.writes, 1);
});

test('新结果确认缩页后，迟到的越界完整页、304 和断网都不能复活旧页', async () => {
    for (const reply of [() => json(version(2)), noChange, offline]) {
        const storage = countedStorage(), slow = deferred();
        const { client } = fixture(async (_, n) => {
            if (n === 1) return json(version(1), '"e1"');
            if (n === 2) {
                await slow.promise;
                return reply();
            }
            if (n === 3) return json({ ...version(3), total: 1, totalPages: 1 });
            return offline();
        }, { storage });
        const last = { page: 3 };
        await client.page(last);
        const late = assert.rejects(client.page(last), { kind: 'cancelled' });
        await client.page();
        slow.resolve();
        await late;
        for (const c of [client, fixture(offline, { storage }).client]) {
            await assert.rejects(c.page(last, { onCached: assert.fail }), { kind: 'network' });
        }
        assert.equal(storage.writes, 2);
    }
});

test('同一会话中先发后到的请求不覆盖其他客户端已确认的同页和新页数', async () => {
    for (const newer of [{}, { page: 3 }]) {
        const storage = countedStorage(), slow = deferred();
        const first = fixture(() => slow.promise, { storage }).client;
        const second = fixture(() => json(version(2)), { storage }).client;
        const late = assert.rejects(first.page(), { kind: 'cancelled' });
        await second.page(newer);
        slow.resolve(json({ ...version(1), total: 1, totalPages: 1 }));
        await late;
        await assertOfflinePage(fixture(offline, { storage }).client, 'v2', newer);
        assert.equal(storage.writes, 1);
    }
});

test('并行分页互不取消，带信号与不带信号的订阅者均可取得同一个响应', async () => {
    const storage = countedStorage(), slow = deferred();
    const { client, calls } = fixture((_, n) => n === 1 ? slow.promise : json(version(2)), { storage });
    const a = client.page({}, { signal: new AbortController().signal });
    const b = client.page();
    await client.page({ page: 2 });
    slow.resolve(json(version(1)));
    assert.deepEqual(await a, await b);
    assert.equal(calls.length, 2);
    assert.equal(storage.writes, 2);
    const offlineClient = fixture(offline, { storage }).client;
    await assertOfflinePage(offlineClient, 'v1');
    await assertOfflinePage(offlineClient, 'v2', { page: 2 });
});

test('页数缺省时保留其他页，损坏的校验头不影响快照或后续普通请求', async () => {
    const storage = countedStorage();
    storage.setItem(pagesKey, JSON.stringify([[firstPath, { etag: '损坏\n', body: version(1) }]]));
    const { client, calls } = fixture((_, n) => {
        if (n === 1) return json(version(2));
        if (n === 2) return json({ ok: true, items: [item] });
        return offline();
    }, { storage });
    await client.page({ page: 3 });
    let cached;
    await client.page({}, { onCached(data) { cached = data; } });
    assert.equal(cached.items[0].name, 'v1');
    assert.equal(calls[1].init.headers, undefined);
    for (const c of [client, fixture(offline, { storage }).client]) {
        await assertOfflinePage(c, 'v2', { page: 3 });
    }
});
