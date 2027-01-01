// 曲库协议与请求生命周期。开发页用普通 script 加载，发布页直接内联。
const CBNoteLibrary = (() => {
    'use strict';

    const DEFAULT_BASE = 'https://api.c.zero0.asia';
    const TIMEOUTS = { health: 2500, request: 8000, download: 32000, quota: 16000, upload: 30000 };
    const SORT_FIELDS = Object.freeze(['id', 'time', 'name', 'duration', 'group', 'downloads']);
    const DEFAULT_RIGHTS = Object.freeze({ sourceMaxLen: 200, sourceRequiredFor: Object.freeze([2, 4]) });
    const MAX_BYTES = 512 * 1024;

    class LibraryError extends Error {
        constructor(kind, { status, code, message, detail, cause } = {}) {
            super(message || code || kind);
            this.name = 'LibraryError';
            this.kind = kind;
            this.status = status;
            this.code = code;
            this.detail = detail;
            this.serverMessage = message;
            this.cause = cause;
        }
    }

    function check(condition, code) {
        if (!condition) throw new LibraryError('validation', { code });
    }
    function expect(condition) {
        if (!condition) throw new LibraryError('invalid');
    }
    function isRecord(value) {
        return !!value && typeof value === 'object' && !Array.isArray(value);
    }
    function cancelled(signal) {
        if (signal && signal.aborted) throw new LibraryError('cancelled');
    }
    // fetch 或响应流可能自行中止，此时调用方的 signal 仍然有效。
    function rethrowAbort(cause, status) {
        if (cause && cause.name === 'AbortError') throw new LibraryError('cancelled', { status, cause });
    }
    function isCount(value) {
        return Number.isSafeInteger(value) && value >= 0;
    }

    // 一个视图一个实例。即便底层没有 AbortController 或忽略中止，也不提交过期结果。
    function createLatest() {
        let active;
        function cancel() {
            const old = active;
            active = null;
            if (old && old.controller) old.controller.abort();
        }
        async function run(task) {
            const old = active;
            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            const current = active = { controller };
            try {
                // 先订阅再取消，连续请求相同的 GET 时可以共用传输。
                const work = task(controller ? controller.signal : undefined);
                if (old && old.controller) old.controller.abort();
                return await work;
            } finally {
                if (active !== current) throw new LibraryError('cancelled');
                active = null;
            }
        }
        return { run, cancel };
    }

    // Chrome's Response.json() can replace a stream's AbortError with TypeError.
    // Read the original stream once so explicit cancellation survives preflight.
    const DUPLICATES = ['DUPLICATE', 'DUPLICATE_IN_LIBRARY', 'DUPLICATE_IN_REVIEW'];
    function stopCode(value) {
        return value === 'CLIENT_ABORTED' || DUPLICATES.includes(value);
    }
    async function readJSON(response) {
        if (!response.body?.getReader || Object.hasOwn(response, 'json')) return response.json();
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let text = '';
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) {
                    text = (text + decoder.decode()).trim();
                    // 兼容少数预检接口以纯文本返回的明确拒绝码。其他正文仍须是 JSON。
                    return stopCode(text) ? text : JSON.parse(text);
                }
                text += decoder.decode(value, { stream: true });
            }
        } finally {
            reader.releaseLock();
        }
    }

    async function readResponse(response, binary) {
        const status = response.status;
        if (status === 304) return { status };
        if (response.ok && binary) {
            const buffer = await response.arrayBuffer();
            expect(buffer instanceof ArrayBuffer && buffer.byteLength > 0);
            return buffer;
        }
        let body;
        if (response.ok) expect(typeof response.json === 'function');
        try {
            body = await readJSON(response);
        } catch (cause) {
            rethrowAbort(cause, status);
            // 成功响应的流中断与 JSON 语法错误分别处理。HTTP 失败仍保留原状态码。
            if (response.ok) {
                const kind = cause instanceof TypeError ? 'network' : 'invalid';
                throw new LibraryError(kind, { status, cause });
            }
        }
        if (stopCode(body)) throw new LibraryError(response.ok ? 'api' : 'http', { status, code: body });
        if (!response.ok || (body && body.ok === false)) {
            const envelope = isRecord(body) ? body : {};
            const error = isRecord(envelope.error) ? envelope.error : {};
            // 保留嵌套错误字段，兼容顶层 code 和字符串形式的 error。
            throw new LibraryError(response.ok ? 'api' : 'http', {
                status, code: error.code ?? envelope.code,
                message: error.message ?? (typeof envelope.error === 'string' ? envelope.error : envelope.message),
                detail: error.detail
            });
        }
        expect(isRecord(body) && body.ok === true);
        return { status, body, etag: response.headers && response.headers.get('ETag') };
    }

    // 每次传输一个计时器，包含响应体读取。GET 的各订阅者可以独立离开。
    function createTransport(baseUrl, send) {
        const pending = new Map();

        function start(path, init, timeout, binary, key) {
            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            if (controller) init.signal = controller.signal;
            let timer, abort;
            const stop = new Promise((_, reject) => {
                abort = kind => {
                    // 先确定超时或主动取消的原因，再中止传输。底层 AbortError 不覆盖超时。
                    reject(new LibraryError(kind));
                    if (controller) controller.abort();
                };
                timer = setTimeout(() => abort('timeout'), timeout);
            });
            const read = async () => {
                let response;
                try {
                    response = await send(baseUrl + path, init);
                    return await readResponse(response, binary);
                } catch (cause) {
                    if (cause instanceof LibraryError) throw cause;
                    rethrowAbort(cause, response && response.status);
                    throw new LibraryError('network', { cause });
                }
            };
            const entry = { users: 0, abort };
            entry.promise = Promise.race([read(), stop]).finally(() => {
                clearTimeout(timer);
                if (pending.get(key) === entry) pending.delete(key);
            });
            if (key) pending.set(key, entry);
            return entry;
        }

        return async function request(path, { signal, timeout, binary, etag, post, priority } = {}) {
            cancelled(signal);
            const key = post ? null : JSON.stringify([path, etag]);
            const init = { cache: 'no-store', ...post };
            if (priority) init.priority = priority;
            if (etag) init.headers = { 'If-None-Match': etag };
            const entry = pending.get(key) || start(path, init, timeout, binary, key);
            entry.users++;
            let onAbort, subscribed = true;
            function leave() {
                if (!subscribed) return;
                subscribed = false;
                if (--entry.users === 0 && signal && signal.aborted) {
                    if (pending.get(key) === entry) pending.delete(key);
                    entry.abort('cancelled');
                }
            }
            try {
                if (!signal) return await entry.promise;
                const stop = new Promise((_, reject) => {
                    onAbort = () => {
                        // 同步摘除最后一个订阅者，关闭后立即重开不会接上已取消的传输。
                        leave();
                        reject(new LibraryError('cancelled'));
                    };
                    signal.addEventListener('abort', onAbort, { once: true });
                    if (signal.aborted) onAbort();
                });
                return await Promise.race([entry.promise, stop]);
            } finally {
                if (onAbort) signal.removeEventListener('abort', onAbort);
                leave();
            }
        };
    }

    function validId(value) {
        return isCount(value) || (typeof value === 'string' && value.trim() && !/^\.{1,2}$/.test(value));
    }

    function song(item, fallbackId) {
        expect(isRecord(item));
        const id = item.id == null ? fallbackId : item.id;
        expect(validId(id));
        expect(typeof item.name === 'string' || (fallbackId != null && item.name == null));
        return Object.freeze({
            id, name: item.name || '', type: 'cbnd',
            ...(item.hasCover === true ? { hasCover: true } : {}),
            durationSec: item.sec, instrumentGroups: item.group ?? 0, tempo: item.tempo ?? 20,
            supportsLoop: item.loop === true, downloads: item.downloads || 0,
            geo: item.geo || '', source: String(item.source ?? ''),
            ...(typeof item.licenseURL === 'string' && item.licenseURL ? {licenseURL:item.licenseURL} : {}),
            sourceType: item.sourceType ?? null, licenseType: item.licenseType ?? null
        });
    }

    function pagePath({ page = 1, size = 12, query = '', sort = 'time', order = 'desc' }) {
        check(Number.isSafeInteger(page) && page > 0 && Number.isSafeInteger(size) && size > 0, 'BAD_PAGE');
        check(SORT_FIELDS.includes(sort) && ['asc', 'desc'].includes(order), 'BAD_SORT');
        const q = String(query).trim();
        const prefix = q ? '/api/search?q=' + encodeURIComponent(q) + '&' : '/api/songs?';
        return prefix + 'page=' + page + '&size=' + size + '&sort=' + sort + '&order=' + order;
    }

    // 缺少总页数时可以用默认值显示，只有明确的页数才能淘汰同一查询的其他页。
    function pageLimit(body) {
        return body.totalPages == null ? null : Math.max(1, body.totalPages);
    }

    function normalizePage(body) {
        expect(isRecord(body) && body.ok === true && Array.isArray(body.items));
        expect(body.unchanged == null || body.unchanged === false);
        expect(body.total == null || isCount(body.total));
        expect(body.totalPages == null || isCount(body.totalPages));
        expect(body.sha256 == null || typeof body.sha256 === 'string');
        return Object.freeze({
            items: Object.freeze(body.items.map(item => song(item))),
            total: body.total || 0, totalPages: pageLimit(body) || 1
        });
    }

    function limitedSet(map, key, value, limit) {
        map.delete(key);
        map.set(key, value);
        if (map.size > limit) map.delete(map.keys().next().value);
    }

    // 同一关键词、每页大小和排序才共享页数上限。关键词已编码，不会误匹配其中的 page=。
    function pageGroup(path) {
        return path.replace(/page=\d+&/, '');
    }

    function prunePages(map, path, totalPages) {
        if (totalPages == null) return false;
        const group = pageGroup(path);
        let changed = false;
        for (const key of map.keys()) {
            const match = /page=(\d+)&/.exec(key);
            if (match && Number(match[1]) > totalPages && key.replace(match[0], '') === group) {
                map.delete(key);
                changed = true;
            }
        }
        return changed;
    }

    // 共用同一存储对象的视图只共享在途次序。没有会话存储时由实例自行管理。
    const sessionReads = new WeakMap();
    function createPages(request, baseUrl, storage) {
        const pages = new Map();
        if (!isRecord(storage)) storage = null;
        const reads = sessionReads.get(storage) || new Set();
        if (storage) sessionReads.set(storage, reads);
        const storageKey = 'cbnd_api_pages_v2:' + baseUrl;
        let saved = new Map(), serialized = null;

        // 会话快照兼容旧的 [path, {body, etag}]，其中 etag 仅属于普通 URL，可缺省。
        function syncStorage() {
            if (!storage) return;
            let raw;
            try {
                raw = storage.getItem(storageKey);
            } catch (_) {
                storage = null;
                saved.clear();
                return;
            }
            if (raw === serialized) return;
            // 另一客户端写过同一会话，后续读写以最新的快照集合为准。
            serialized = raw;
            let entries;
            try { entries = JSON.parse(raw); } catch (_) {}
            if (!Array.isArray(entries)) {
                saved.clear();
                return;
            }
            saved = new Map(entries.filter(pair => Array.isArray(pair) &&
                typeof pair[0] === 'string' && isRecord(pair[1])).slice(-60));
            pages.clear();
        }

        function restore(path, requestedPage) {
            const record = saved.get(path);
            if (!record) return;
            try {
                const value = normalizePage(record.body);
                expect(requestedPage <= value.totalPages);
                const tag = record.etag;
                const etag = typeof tag === 'string' && /^[\x20-\x7e\x80-\xff]+$/.test(tag) ? tag : null;
                return { body: record.body, value, etag };
            } catch (_) { saved.delete(path); }
        }

        function save(path, requestedPage, record) {
            syncStorage();
            const { body, value, etag } = record;
            const inRange = requestedPage <= value.totalPages;
            const limit = pageLimit(body);
            prunePages(pages, path, limit);
            if (inRange) limitedSet(pages, path, record, 30);
            if (!storage) return;
            let changed = prunePages(saved, path, limit);
            if (inRange) {
                const previous = saved.get(path);
                // 并发订阅者共用同一响应。普通 URL 的校验器变化也需要写回。
                if (!previous || (previous.etag || null) !== etag ||
                    (previous.body !== body && JSON.stringify(previous.body) !== JSON.stringify(body))) {
                    limitedSet(saved, path, { body, etag }, 60);
                    changed = true;
                }
            }
            if (!changed) return;
            try {
                const text = JSON.stringify([...saved]);
                storage.setItem(storageKey, text);
                serialized = text;
            } catch (_) {
                // 无写权限或空间不足时仍可用已校验的内存页。
                storage = null;
                saved.clear();
            }
        }

        function confirm(current, response, body) {
            const limit = pageLimit(body);
            // Set 按发起顺序遍历。共用传输的订阅者拿到同一个 response，不会相互淘汰。
            if ((current.replacedBy && current.replacedBy !== response) ||
                (current.newerLimit != null && limit != null && current.newerLimit !== limit)) {
                throw new LibraryError('cancelled');
            }
            for (const prior of reads) {
                if (prior === current) break;
                if (prior.group !== current.group) continue;
                if (prior.page === current.page || (limit != null && prior.page > limit)) prior.replacedBy = response;
                if (limit != null) prior.newerLimit = limit;
            }
        }

        return async function page(params = {}, { signal, onCached, priority, warmed } = {}) {
            cancelled(signal);
            const path = pagePath(params);
            const requestedPage = params.page || 1;
            syncStorage();
            const local = pages.get(path);
            const hit = local || restore(path, requestedPage);
            if (hit && onCached) onCached(hit.value);
            // Only consume the exact response just validated by this view's prefetch.
            if (local && warmed === local.value) return local.value;
            // 指纹查询与原 URL 是不同的资源，不能混用 ETag。
            const fp = local && local.body.sha256;
            const url = fp ? path + '&sha256=' + encodeURIComponent(fp) : path;
            const current = { group: baseUrl + pageGroup(path), page: requestedPage };
            reads.add(current);
            try {
                let response = await request(url, { signal, priority, etag: !fp && hit && hit.etag });
                cancelled(signal);
                if (response.status === 304 || response.body.unchanged === true) {
                    if (hit) {
                        confirm(current, response, hit.body);
                        limitedSet(pages, path, hit, 30);
                        return hit.value;
                    }
                    // 缓存已被清空时无条件重取一次，避免把空响应当作空页。
                    if (current.replacedBy) throw new LibraryError('cancelled');
                    response = await request(path, { signal, priority });
                    cancelled(signal);
                }
                const { body, etag } = response;
                const value = normalizePage(body);
                confirm(current, response, body);
                // 指纹 URL 的 ETag 不能用于普通 URL，也不能沿用旧版的 ETag。
                save(path, requestedPage, { value, body, etag: url === path ? etag || null : null });
                return value;
            } catch (error) {
                cancelled(signal);
                if (current.replacedBy) throw new LibraryError('cancelled');
                if (hit && (error.kind === 'network' || error.kind === 'timeout')) {
                    return { ...hit.value, stale: true };
                }
                throw error;
            } finally {
                reads.delete(current);
            }
        };
    }

    // Keep the original validator/cache as the sole source of page contents. One
    // foreground subscriber may promote a speculative request before we cancel it.
    function createPager(read) {
        const active = createLatest();
        const recent = new Map();
        const fresh = entry => entry && Date.now() >= entry.time && Date.now() - entry.time < 15000;
        let generation = 0, stopIdle, background;
        function stop() {
            stopIdle?.();
            stopIdle = null;
            background?.abort();
            background = null;
        }
        function cancel() {
            generation++;
            stop();
            active.cancel();
        }
        function canPrefetch() {
            const nav = globalThis.navigator;
            return typeof AbortController === 'function' && nav?.onLine !== false &&
                !nav?.connection?.saveData && !['2g', 'slow-2g'].includes(nav?.connection?.effectiveType) &&
                globalThis.document?.visibilityState !== 'hidden';
        }
        function next(params, end, token) {
            if (token !== generation || params.page > end || !canPrefetch()) return;
            const key = pagePath(params);
            const after = () => next({ ...params, page: params.page + 1 }, end, token);
            if (fresh(recent.get(key))) return after();
            async function run() {
                if (generation !== token || !canPrefetch()) return;
                stopIdle = null;
                const task = background = new AbortController();
                try {
                    const value = await read(params, { signal: task.signal, priority: 'low' });
                    if (generation !== token || value.stale || params.page > value.totalPages) return;
                    limitedSet(recent, key, { time: Date.now(), value }, 30);
                    end = Math.min(end, value.totalPages);
                    after();
                } catch (_) {
                    // A speculative failure never replaces the visible page or disables manual retry.
                } finally {
                    if (background === task) background = null;
                }
            }
            if (typeof requestIdleCallback === 'function' && typeof cancelIdleCallback === 'function') {
                const id = requestIdleCallback(run, { timeout: 1200 });
                stopIdle = () => cancelIdleCallback(id);
            } else {
                const id = setTimeout(run, 160);
                stopIdle = () => clearTimeout(id);
            }
        }
        async function page(input = {}, { onCached } = {}) {
            const params = { page: 1, ...input };
            const key = pagePath(params);
            const entry = recent.get(key);
            const warmed = fresh(entry) ? entry.value : undefined;
            const token = ++generation;
            const waiting = active.run(signal => read(params, { signal, onCached, warmed }));
            stop();
            const value = await waiting;
            if (token !== generation) throw new LibraryError('cancelled');
            if (!value.stale && params.page <= value.totalPages) {
                limitedSet(recent, key, { time: Date.now() }, 30);
                next({ ...params, page: params.page + 1 }, Math.min(value.totalPages, params.page + 2), token);
            }
            return value;
        }
        return Object.freeze({ page, cancel });
    }

    function normalizeRights(raw = {}) {
        const length = Number(raw.sourceMaxLen);
        const types = Array.isArray(raw.sourceRequiredFor) ? raw.sourceRequiredFor.map(Number) : [];
        return {
            sourceMaxLen: Number.isSafeInteger(length) && length > 0 && length <= 0x7fffffff
                ? length : DEFAULT_RIGHTS.sourceMaxLen,
            sourceRequiredFor: types.length && types.every(n => [1, 2, 3, 4].includes(n))
                ? types : DEFAULT_RIGHTS.sourceRequiredFor
        };
    }

    function validateRights(fields, rules = DEFAULT_RIGHTS) {
        const st = String(fields.sourceType ?? '').trim();
        const lt = String(fields.licenseType ?? '').trim();
        const source = String(fields.source ?? '').trim();
        check(st, 'MISSING_SOURCE_TYPE');
        check(/^[1-4]$/.test(st), 'INVALID_SOURCE_TYPE');
        check(lt, 'MISSING_LICENSE_TYPE');
        check(/^[1-8]$/.test(lt), 'INVALID_LICENSE_TYPE');
        check(source || !rules.sourceRequiredFor.includes(Number(st)), 'MISSING_SOURCE');
        check([...source].length <= rules.sourceMaxLen, 'SOURCE_TOO_LONG');
        return { sourceType: Number(st), licenseType: Number(lt), source };
    }

    function createClient(options = {}) {
        const baseUrl = (options.baseUrl || DEFAULT_BASE).replace(/\/+$/, '');
        const times = { ...TIMEOUTS, ...options.timeouts };
        const send = options.fetch || ((url, init) => fetch(url, init));
        const transport = createTransport(baseUrl, send);
        const request = (path, config) => transport(path, { timeout: times.request, ...config });
        const page = createPages(request, baseUrl, options.storage);

        async function json(path, config) {
            const { body } = await request(path, config);
            expect(body);
            return body;
        }
        async function health({ signal } = {}) {
            const { count } = await json('/api/health', { signal, timeout: times.health });
            expect(isCount(count));
            return { count };
        }
        async function random(count = 5, { signal } = {}) {
            check(Number.isSafeInteger(count) && count > 0, 'BAD_COUNT');
            const body = await json('/api/random?count=' + count, { signal });
            const items = body.data || body.items;
            expect(Array.isArray(items));
            return items.map(item => song(item));
        }
        async function detail(id, { signal } = {}) {
            check(validId(id), 'BAD_ID');
            const body = await json('/api/song/' + encodeURIComponent(id), { signal });
            return song(body.data, id);
        }
        function coverUrl(id) {
            check(validId(id), 'BAD_ID');
            return baseUrl + '/api/song/' + encodeURIComponent(id) + '/cover';
        }
        async function download(id, { signal } = {}) {
            check(validId(id), 'BAD_ID');
            const buffer = await request('/api/download/' + encodeURIComponent(id),
                { signal, timeout: times.download, binary: true });
            expect(buffer instanceof ArrayBuffer);
            return buffer;
        }
        async function announcements({ limit = 5, offset = 0, signal } = {}) {
            check(isCount(limit) && limit > 0 && isCount(offset), 'BAD_PAGE');
            const { data } = await json('/api/announcements?limit=' + limit + '&offset=' + offset, { signal });
            expect(isRecord(data) && isCount(data.total) && Array.isArray(data.items));
            for (const item of data.items) {
                expect(isRecord(item) && (item.items == null || Array.isArray(item.items)));
                expect((item.items || []).every(isRecord));
            }
            return data;
        }
        async function quota({ signal } = {}) {
            const { data } = await json('/api/upload/quota', { signal, timeout: times.quota });
            expect(isRecord(data));
            return { ...data, rights: normalizeRights(data.rights || {}) };
        }
        async function checkUpload(sha256, { signal } = {}) {
            check(/^[a-f0-9]{64}$/.test(sha256), 'BAD_SHA256');
            let body, failure;
            try {
                body = await json('/api/upload/check?sha256=' + sha256, { signal });
            } catch (error) {
                failure = error;
            }
            // Explicit cancellation / duplicate decisions win over fallback (including
            // a 200 response containing both exists:false and a known rejection code).
            const fields = failure ? [failure.code, failure.serverMessage] :
                [body.code, body.message, body.error?.code, body.error?.message, body.error];
            if (fields.includes('CLIENT_ABORTED')) {
                throw new LibraryError('cancelled', {
                    code: 'CLIENT_ABORTED', status: failure?.status ?? 200,
                    detail: failure?.detail, cause: failure
                });
            }
            const message = fields.find(value => DUPLICATES.includes(value));
            if (message) return { exists: true, where: message === 'DUPLICATE_IN_REVIEW' ? 'review' : 'library', message };
            if (failure) throw failure;
            expect(typeof body.exists === 'boolean' || body.exists === 1 || body.exists === 0);
            return { exists: !!body.exists, where: body.where, message: body.message };
        }

        let submitting = null;
        async function submit({ name, bytes, ...fields }, { signal, rights, onUploading, isCurrent } = {}) {
            check(!submitting || submitting.signal?.aborted || submitting.isCurrent?.() === false, 'UPLOAD_IN_PROGRESS');
            function assertCurrent() {
                cancelled(signal);
                if (isCurrent && !isCurrent()) throw new LibraryError('cancelled');
            }
            check(typeof name === 'string' && name.trim(), 'MISSING_NAME');
            check(bytes instanceof Uint8Array && bytes.length > 0, 'EMPTY_BODY');
            check(bytes.length <= MAX_BYTES, 'PAYLOAD_TOO_LARGE');
            const { sourceType, licenseType, source } = validateRights(fields, rights);
            assertCurrent();
            const token = submitting = { signal, isCurrent };
            try {
                // 保留原版尽力预检。取消或明确查重时绝不进入 POST，也不重试 POST。
                const payload = new Uint8Array(bytes);
                let digest;
                try {
                    digest = await (options.digest || apiSha256Hex)(payload);
                    assertCurrent();
                    const result = await checkUpload(digest, { signal });
                    if (result.exists) return { duplicate: true, ...result };
                } catch (error) {
                    if (error.kind === 'cancelled') throw error;
                    rethrowAbort(error); // 本地摘要操作不经过传输层。
                    if (error.kind !== 'http') digest = null;
                }
                assertCurrent();
                if (onUploading) onUploading();
                assertCurrent();
                const headers = { 'Content-Type': 'application/octet-stream' };
                if (digest) headers['X-Content-Sha256'] = digest;
                const path = '/api/upload?name=' + encodeURIComponent(name.trim() + '.cbnd')
                    + '&sourceType=' + sourceType + '&licenseType=' + licenseType
                    + (source ? '&source=' + encodeURIComponent(source) : '');
                const result = await json(path, {
                    signal, timeout: times.upload,
                    post: { method: 'POST', headers, body: payload }
                });
                return {
                    duplicate: false, pending: result.status === 'pending',
                    id: result.id, name: result.name || name, quota: result.quota
                };
            } finally {
                if (submitting === token) submitting = null;
            }
        }
        return { baseUrl, health, page, createPager: () => createPager(page), random, detail, coverUrl, download, announcements, quota, checkUpload, submit };
    }

    // 沿用项目原有摘要实现，在不提供 Web Crypto 的离线页面也能预检。
    async function apiSha256Hex(bytes){
        const subtle=(typeof crypto!=='undefined'&&crypto.subtle)?crypto.subtle:null;
        if(subtle){
            const buf=await subtle.digest('SHA-256',bytes);
            return Array.from(new Uint8Array(buf))
                .map(b=>b.toString(16).padStart(2,'0')).join('');
        }
        return apiSha256HexFallback(bytes);
    }
    function apiSha256HexFallback(bytes){
        const K=[
            0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
            0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
            0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
            0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
            0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
            0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
            0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
            0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
        ];
        let H=[0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
        const len=bytes.length;
        const withOne=len+1;
        const blocks=Math.ceil((withOne+8)/64);
        const total=blocks*64;
        const msg=new Uint8Array(total);
        msg.set(bytes);
        msg[len]=0x80;
        const dv=new DataView(msg.buffer);
        const bitLenHi=Math.floor(len*8/0x100000000);
        const bitLenLo=(len*8)>>>0;
        dv.setUint32(total-8,bitLenHi);
        dv.setUint32(total-4,bitLenLo);
        const rotr=(x,n)=>(x>>>n)|(x<<(32-n));
        for(let i=0;i<total;i+=64){
            const w=new Array(64);
            for(let t=0;t<16;t++)w[t]=dv.getUint32(i+t*4);
            for(let t=16;t<64;t++){
                const s0=rotr(w[t-15],7)^rotr(w[t-15],18)^(w[t-15]>>>3);
                const s1=rotr(w[t-2],17)^rotr(w[t-2],19)^(w[t-2]>>>10);
                w[t]=(w[t-16]+s0+w[t-7]+s1)>>>0;
            }
            let [a,b,c,d,e,f,g,h]=H;
            for(let t=0;t<64;t++){
                const S1=rotr(e,6)^rotr(e,11)^rotr(e,25);
                const ch=(e&f)^((~e)&g);
                const temp1=(h+S1+ch+K[t]+w[t])>>>0;
                const S0=rotr(a,2)^rotr(a,13)^rotr(a,22);
                const maj=(a&b)^(a&c)^(b&c);
                const temp2=(S0+maj)>>>0;
                h=g;g=f;f=e;e=(d+temp1)>>>0;
                d=c;c=b;b=a;a=(temp1+temp2)>>>0;
            }
            H=[(H[0]+a)>>>0,(H[1]+b)>>>0,(H[2]+c)>>>0,(H[3]+d)>>>0,
               (H[4]+e)>>>0,(H[5]+f)>>>0,(H[6]+g)>>>0,(H[7]+h)>>>0];
        }
        return H.map(x=>x.toString(16).padStart(8,'0')).join('');
    }

    return Object.freeze({ createClient, createLatest, digest: apiSha256Hex, LibraryError, SORT_FIELDS, DEFAULT_RIGHTS, validateRights });
})();

if (typeof module !== 'undefined' && module.exports) module.exports = CBNoteLibrary;
