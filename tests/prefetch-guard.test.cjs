'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');

const source = readFileSync(require.resolve('../src/library-client.js'), 'utf8');
const base = 'https://pager.invalid';
const defaultCatalog = { page: 1, size: 12, query: '', sort: 'time', order: 'desc' };
const catalogPages = 5;
const turn = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

function catalogJson(params, totalPages = catalogPages) {
    const { page, size, query, sort, order } = params;
    const name = [page, size, query, sort, order].join('/');
    return Response.json({
        ok: true,
        items: [{ id: page, name }],
        total: size * totalPages,
        totalPages
    });
}

function setup(t, reply = call => catalogJson(call.params), connection = {}) {
    const waiting = new Map();
    const calls = [];
    let idleId = 0;
    const navigator = {
        onLine: true,
        connection: { saveData: false, effectiveType: '4g', ...connection }
    };
    const library = runInNewContext(source + '\nCBNoteLibrary', {
        AbortController, AbortSignal, TextDecoder, URL, URLSearchParams, navigator,
        performance, queueMicrotask, setTimeout, clearTimeout,
        requestIdleCallback(callback) {
            const id = ++idleId;
            waiting.set(id, callback);
            return id;
        },
        cancelIdleCallback(id) {
            waiting.delete(id);
        }
    }, { filename: 'library-client.js' });
    const client = library.createClient({
        baseUrl: base,
        fetch(url, init) {
            const { origin, pathname, searchParams } = new URL(url);
            assert.equal(origin, base);
            assert.ok(pathname === '/api/songs' || pathname === '/api/search');
            const params = {
                page: Number(searchParams.get('page')), size: Number(searchParams.get('size')),
                query: searchParams.get('q') || '', sort: searchParams.get('sort'),
                order: searchParams.get('order')
            };
            const call = { params, low: init.priority === 'low', signal: init.signal };
            calls.push(call);
            return reply(call);
        }
    });
    const pager = client.createPager();
    t.after(() => pager.cancel());

    async function runIdle() {
        const next = waiting.entries().next().value;
        if (!next) return false;
        const [id, callback] = next;
        waiting.delete(id);
        callback({ didTimeout: false, timeRemaining: () => 50 });
        await turn();
        return true;
    }

    // Each idle callback and its mocked transport settle without a wall-clock sleep.
    async function drain() {
        for (let index = 0; index < 12; index++) {
            if (!await runIdle()) await turn();
        }
    }
    return { pager, calls, navigator, drain, runIdle, waiting };
}

const pageNumbers = calls => calls.map(call => call.params.page);
const priorities = calls => calls.map(call => call.low ? 'background' : 'foreground');

test('空闲时连续预取后两页，保留搜索、排序和每页数量', async t => {
    const { pager, calls, drain, waiting } = setup(t);
    const params = { page: 2, size: 5, query: '  #42 +&  ', sort: 'downloads', order: 'asc' };
    const { items } = await pager.page(params);
    assert.equal(items[0].name, '2/5/#42 +&/downloads/asc');
    assert.deepEqual(pageNumbers(calls), [2]);
    assert.ok(waiting.size > 0);

    await drain();
    assert.deepEqual(pageNumbers(calls), [2, 3, 4]);
    assert.deepEqual(priorities(calls), ['foreground', 'background', 'background']);
    for (const { params: call } of calls) {
        assert.deepEqual(call, { ...params, page: call.page, query: '#42 +&' });
    }
});

test('前台加入下一页预取，取消后丢弃迟到响应并重新发请求', async t => {
    const slow = deferred();
    let block = true;
    const { pager, calls, runIdle, drain } = setup(t, call => {
        if (call.params.page === 2 && block) return slow.promise;
        return catalogJson(call.params);
    });
    await pager.page(defaultCatalog);
    assert.equal(await runIdle(), true);
    assert.deepEqual(pageNumbers(calls), [1, 2]);
    assert.deepEqual(priorities(calls), ['foreground', 'background']);

    const active = pager.page({ ...defaultCatalog, page: 2 });
    const rejected = assert.rejects(active, { kind: 'cancelled' });
    await drain();
    assert.deepEqual(pageNumbers(calls), [1, 2]);
    assert.equal(calls[1].signal.aborted, false);
    pager.cancel();
    await rejected;
    assert.equal(calls[1].signal.aborted, true);
    slow.resolve(catalogJson(calls[1].params));
    await drain();
    assert.deepEqual(pageNumbers(calls), [1, 2]);

    block = false;
    const result = await pager.page({ ...defaultCatalog, page: 2 }, { onCached: assert.fail });
    assert.equal(result.items[0].name, '2/12//time/desc');
    assert.deepEqual(pageNumbers(calls), [1, 2, 2]);
    assert.deepEqual(priorities(calls), ['foreground', 'background', 'foreground']);
});

for (const change of [
    { query: 'new #id' }, { sort: 'name' }, { order: 'asc' }, { size: 5 }, { page: 3 }
]) {
    const field = Object.keys(change)[0];
    test(`更改 ${field} 会中止旧的预取并按新参数重新安排`, async t => {
        const stale = deferred();
        const { pager, calls, runIdle, drain } = setup(t, call => {
            if (call.low && calls.length === 2) return stale.promise;
            return catalogJson(call.params);
        });
        await pager.page(defaultCatalog);
        assert.equal(await runIdle(), true);
        assert.deepEqual(pageNumbers(calls), [1, 2]);

        const params = { ...defaultCatalog, ...change };
        const result = await pager.page(params, { onCached: assert.fail });
        assert.equal(result.items[0].id, params.page);
        assert.equal(calls[1].signal.aborted, true);
        stale.resolve(catalogJson(calls[1].params));
        await drain();

        // A late response cannot seed a chain for the abandoned query.
        const latestCalls = calls.slice(2);
        assert.deepEqual(pageNumbers(latestCalls), [params.page, params.page + 1, params.page + 2]);
        assert.deepEqual(priorities(latestCalls), ['foreground', 'background', 'background']);
        for (const { params: latest } of latestCalls) {
            assert.deepEqual(latest, { ...params, page: latest.page });
        }
    });
}

test('取消尚未运行的空闲预取，末页不会请求超出范围的页', async t => {
    const { pager, calls, drain, waiting } = setup(t);
    await pager.page({ page: catalogPages - 1 });
    assert.ok(waiting.size > 0);
    pager.cancel();
    await drain();
    assert.deepEqual(pageNumbers(calls), [catalogPages - 1]);

    await pager.page({ page: catalogPages });
    await drain();
    assert.deepEqual(pageNumbers(calls), [catalogPages - 1, catalogPages]);
    assert.deepEqual(priorities(calls), ['foreground', 'foreground']);
});

test('陈旧缓存不会启动预取，失败的预取让前台重新请求', async t => {
    let offline = false;
    let failedPrefetch = false;
    const { pager, calls, drain } = setup(t, call => {
        if (offline) throw new TypeError('fixture disconnected');
        if (call.low && call.params.page === 2 && !failedPrefetch) {
            failedPrefetch = true;
            throw new TypeError('fixture prefetch disconnected');
        }
        return catalogJson(call.params);
    });
    await pager.page(defaultCatalog);
    pager.cancel();

    offline = true;
    let cached;
    const stale = await pager.page(defaultCatalog, { onCached: data => { cached = data; } });
    assert.equal(cached.items[0].id, 1);
    assert.equal(stale.stale, true);
    await drain();
    assert.deepEqual(pageNumbers(calls), [1, 1]);
    await assert.rejects(pager.page({ ...defaultCatalog, query: 'uncached' }), { kind: 'network' });
    await drain();
    assert.equal(calls.at(-1).params.query, 'uncached');
    assert.ok(calls.every(call => !call.low));

    offline = false;
    await pager.page(defaultCatalog);
    await drain();
    assert.ok(failedPrefetch);
    const result = await pager.page({ ...defaultCatalog, page: 2 }, { onCached: assert.fail });
    assert.equal(result.items[0].id, 2);
    const secondPage = calls.filter(call => call.params.page === 2);
    assert.deepEqual(priorities(secondPage), ['background', 'foreground']);
});

test('刚完成的预取首次翻页无需二次传输，再次刷新仍正常校验', async t => {
    const { pager, calls, drain } = setup(t);
    await pager.page(defaultCatalog);
    await drain();
    const second = { ...defaultCatalog, page: 2 };
    let cached;
    const value = await pager.page(second, { onCached: data => { cached = data; } });
    assert.equal(value, cached);
    assert.deepEqual(pageNumbers(calls), [1, 2, 3]);
    await pager.page(second);
    assert.deepEqual(pageNumbers(calls), [1, 2, 3, 2]);
    assert.equal(calls.at(-1).low, false);
});

test('节流模式、慢速连接和离线时不进行后台预取', async t => {
    for (const connection of [{ saveData: true }, { effectiveType: '2g' }, null]) {
        const scope = setup(t, undefined, connection || {});
        if (!connection) scope.navigator.onLine = false;
        await scope.pager.page(defaultCatalog);
        await scope.drain();
        assert.deepEqual(pageNumbers(scope.calls), [1]);
    }
});
