"""Browser checks for texture recovery using only local HTML and synthetic PNG responses.

Run from the repository root: python3 tests/texture-recovery.py [site directory]
"""
import argparse
import asyncio
import functools
import http.server
import json
import os
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
from threading import Thread
from time import monotonic
from urllib.parse import urlsplit

from playwright.async_api import Error, TimeoutError, async_playwright, expect

from studio import MIRROR_HOST, RAW_HOST, TILE_PATHS, pulses, texture_png


ROOT = Path(__file__).resolve().parents[1]
FIXTURE_NAMES = {
    f'{block}_{side}.png'
    for block in ('command_block', 'chain_command_block', 'repeating_command_block')
    for side in ('front', 'back', 'side')
} | {'grass_top.png'}
SYNTHETIC_PNG = texture_png((15, 220, 90))
LOCAL_PNG = texture_png((245, 25, 35))
CORS = {'Access-Control-Allow-Origin': '*'}
DRAW_TIMEOUT = 12000
SAFE_API = {
    '/api/health': {'ok': True, 'count': 0},
    '/api/announcements': {'ok': True, 'data': {'subtitle': '', 'items': [], 'total': 0}},
    '/api/random': {'ok': True, 'data': []},
    '/api/songs': {'ok': True, 'page': 1, 'size': 12, 'total': 0, 'totalPages': 1, 'items': []},
}


@contextmanager
def local_site(root):
    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *_):
            pass

    with http.server.ThreadingHTTPServer(
        ('127.0.0.1', 0), functools.partial(Handler, directory=str(root))
    ) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}'
        finally:
            server.shutdown()
            thread.join()


class Scene:
    def __init__(self, context, page, origin, entry_file, timer_ms=None):
        self.context = context
        self.page = page
        self.origin = origin
        self.entry_file = entry_file
        self.handlers = {}
        self.default = 'ok'
        self.calls = []
        self.errors = []
        self.unexpected = []
        self.active = 0
        self.max_active = 0
        self.browser_offline = False
        self.timer_ms = timer_ms

    @classmethod
    async def open(cls, browser, origin, entry_file, locale='zh-CN', timer_ms=None):
        context = await browser.new_context(
            locale=locale, service_workers='block', viewport={'width': 1200, 'height': 840},
            reduced_motion='reduce', accept_downloads=True,
        )
        page = await context.new_page()
        page.set_default_timeout(DRAW_TIMEOUT)
        scene = cls(context, page, origin, entry_file, timer_ms=timer_ms)
        page.on('pageerror', lambda error: scene.errors.append(str(error)))
        await context.route('**/*', scene.intercept)
        if timer_ms:
            await context.add_init_script(f"""(() => {{
                const original = window.setTimeout;
                window.setTimeout = (callback, delay, ...args) =>
                    original(callback, delay === 3500 ? {timer_ms} : delay, ...args);
            }})();""")
        return scene

    async def intercept(self, route):
        request = route.request
        url = urlsplit(request.url)
        request_origin = f'{url.scheme}://{url.netloc}'
        try:
            if request_origin == self.origin and request.method == 'GET':
                if url.path == '/' and (self.browser_offline or self.entry_file.name == 'dev.html'):
                    await route.fulfill(path=self.entry_file, content_type='text/html')
                elif self.entry_file.name == 'dev.html' and url.path.endswith('.js'):
                    file = (self.entry_file.parent / url.path[1:]).resolve()
                    if file.is_relative_to(self.entry_file.parent) and file.is_file():
                        await route.fulfill(path=file, content_type='text/javascript')
                    else:
                        await route.abort()
                else:
                    await route.continue_()
                return
            if url.scheme != 'https' or request.method != 'GET':
                self.unexpected.append(request.url)
                await route.abort()
                return
            if url.hostname == 'api.c.zero0.asia' and url.path in SAFE_API:
                if self.browser_offline:
                    await route.abort('internetdisconnected')
                else:
                    await route.fulfill(json=SAFE_API[url.path], headers=CORS)
                return
            prefix = TILE_PATHS.get(url.hostname)
            if not prefix or not url.path.startswith(prefix):
                self.unexpected.append(request.url)
                await route.abort()
                return
            name = url.path.removeprefix(prefix)
            headers = await request.all_headers()
            if (name not in FIXTURE_NAMES or url.query or url.fragment or request.post_data
                or {'referer', 'cookie', 'authorization'} & headers.keys()):
                self.unexpected.append(request.url)
                await route.abort()
                return
            attempt = 1 + sum(call['name'] == name for call in self.calls)
            mode = self.handlers.get(name, self.default)
            if isinstance(mode, tuple):
                mode = mode[min(attempt - 1, len(mode) - 1)]
            self.calls.append({'name': name, 'host': url.hostname, 'mode': mode, 'time': monotonic()})
            self.active += 1
            self.max_active = max(self.max_active, self.active)
            try:
                if mode in {'slow', 'timeout'}:
                    await asyncio.sleep(0.4 if mode == 'slow' else 0.36)
                if mode == 'network':
                    await route.abort('failed')
                elif mode == 'missing':
                    await route.fulfill(status=404, body='missing', headers=CORS)
                else:
                    await route.fulfill(
                        status=200,
                        body=b'Not a png!' if mode == 'corrupt' else SYNTHETIC_PNG,
                        content_type='image/png',
                        headers={'Access-Control-Allow-Origin': 'https://unrelated.invalid'}
                        if mode == 'cors' else CORS,
                    )
            finally:
                self.active -= 1
        except Error as error:
            message = str(error).lower()
            if 'already' in message or 'closed' in message:
                # A simulated slow server can finish after the app cancels the request.
                return
            self.errors.append(str(error))

    async def draw(self, lang='zh-CN', expect_scene=True):
        await self.page.goto(f'{self.origin}/?notice=false&lang={lang}')
        await expect(self.page.locator('#loadingOverlay')).to_be_hidden()
        # Use the structure fixture, not the default world with a sign and lever.
        await self.page.select_option('#structureFormat', 'structure', force=True)
        await self.page.locator('#generate').click()
        if expect_scene:
            await expect(self.page.locator('#scene')).to_be_visible()

    async def status(self, key, n=0, total=10):
        try:
            await self.page.wait_for_function(
                """({key,n,total}) => document.querySelector('#vanillaStatus').textContent === t(key,{n,total})""",
                arg={'key': key, 'n': n, 'total': total},
            )
        except TimeoutError as error:
            actual = await self.page.locator('#vanillaStatus').text_content()
            raise AssertionError(f'Expected {key} ({n}/{total}), got {actual!r}; requests {self.counts()}') from error

    async def set_online(self, enable):
        menu = self.page.locator('#displayMenu')
        if await menu.get_attribute('open') is None:
            await menu.locator('summary').click()
        await self.page.locator('#onlineTextures').set_checked(enable)
        if await menu.get_attribute('open') is not None:
            await menu.locator('summary').click()

    async def snapshot(self):
        async with self.page.expect_download() as requested:
            await self.page.locator('#snapshot').click()
        download = await requested.value
        data = Path(await download.path()).read_bytes()
        assert data.startswith(b'\x89PNG\r\n\x1a\n')
        return data

    async def assert_warning(self):
        warning = self.page.locator('#textureWarning')
        await expect(warning).to_be_visible()
        warning_text = (await warning.inner_text()).strip()
        assert warning_text
        return warning_text

    async def cached_tiles(self):
        return await self.page.evaluate("""async prefix => {
            const keys = [];
            for (const cacheName of await caches.keys()) {
                const cache = await caches.open(cacheName);
                keys.push(...(await cache.keys()).map(request => request.url));
            }
            return keys.filter(url => url.startsWith(prefix)).map(url => url.slice(prefix.length));
        }""", f'https://{RAW_HOST}{TILE_PATHS[RAW_HOST]}')

    async def offline(self):
        self.browser_offline = True
        await self.context.set_offline(True)
        await self.page.wait_for_function('!navigator.onLine')

    async def close(self):
        await self.context.close()
        assert not self.unexpected, self.unexpected
        assert not self.errors, self.errors

    def counts(self):
        return Counter(call['name'] for call in self.calls)

    def summary(self):
        if not self.calls:
            return {'requests': [], 'max_observed_requests_in_flight': 0}
        start = self.calls[0]['time']
        calls = [
            {'name': item['name'], 'host': item['host'], 'response': item['mode'], 'offset_ms': round((item['time'] - start) * 1000)}
            for item in self.calls
        ]
        return {'requests': calls, 'max_observed_requests_in_flight': self.max_active}


async def normal_and_cached(browser, origin, entry, _reports):
    scene = await Scene.open(browser, origin, entry)
    try:
        scene.default = 'slow'
        await scene.draw()
        await scene.status('vanillaReady', 10)
        assert scene.counts() == Counter({name: 1 for name in FIXTURE_NAMES}), scene.counts()
        assert all(call['host'] == MIRROR_HOST for call in scene.calls)
        assert 1 < scene.max_active <= 4, scene.summary()
        await expect(scene.page.locator('#textureWarning')).to_be_hidden()
        vanilla = await scene.snapshot()
        await scene.set_online(False)
        fallback = await scene.snapshot()
        assert fallback != vanilla
        await expect(scene.page.locator('#vanillaProgress')).to_be_hidden()
        await expect(scene.page.locator('#textureWarning')).to_be_hidden()
        assert len(scene.calls) == 10
        await scene.set_online(True)
        await scene.status('vanillaReady', 10)
        assert await scene.snapshot() == vanilla

        # Import an override for one face, then remove it. Online copies remain reusable.
        await scene.page.locator('#textureInput').set_input_files({
            'name': 'chain_command_block_side.png', 'mimeType': 'image/png', 'buffer': LOCAL_PNG,
        })
        await scene.status('vanillaReady', 9)
        assert await scene.snapshot() != vanilla
        await scene.page.locator('#displayMenu summary').click()
        await scene.page.locator('#resetTextures').click()
        await scene.page.locator('#displayMenu summary').click()
        await scene.status('vanillaReady', 10)
        assert await scene.snapshot() == vanilla
        assert len(scene.calls) == 10

        await scene.offline()
        scene.default = 'network'
        await scene.draw()
        await scene.status('vanillaReady', 10)
        assert len(scene.calls) == 10
        assert await scene.snapshot() == vanilla
        return {
            **scene.summary(), 'offline_reloaded_after_cache_warm': True,
            'local_pack_overrides_cached_tile': True, 'offline_snapshot_matched': True,
        }
    finally:
        await scene.close()


async def retry_failed_tiles(browser, origin, entry, reports):
    scene = await Scene.open(browser, origin, entry)
    missing = 'chain_command_block_side.png'
    corrupt = 'chain_command_block_front.png'
    cors = 'chain_command_block_back.png'
    network = 'grass_top.png'
    scene.handlers = {missing: 'missing', corrupt: 'corrupt', cors: 'cors', network: 'network'}
    try:
        await scene.draw()
        await scene.status('vanillaPartial', 6)
        warning = await scene.assert_warning()
        await scene.page.screenshot(path=reports / 'partial-failure.png')
        counts = scene.counts()
        assert counts[missing] == counts[corrupt] == 2, counts
        for name in scene.handlers:
            assert [call['host'] for call in scene.calls if call['name'] == name] == [MIRROR_HOST, RAW_HOST]
        assert counts[cors] == counts[network] == 2, counts
        assert max(counts.values()) == 2, counts
        assert scene.max_active <= 4, scene.summary()
        assert not set(await scene.cached_tiles()).intersection(scene.handlers)
        partial = await scene.snapshot()

        scene.handlers.clear()
        before_retry = len(scene.calls)
        await scene.page.locator('#retryVisibleTextures').click()
        await scene.status('vanillaReady', 10)
        await expect(scene.page.locator('#textureWarning')).to_be_hidden()
        retries = Counter(x['name'] for x in scene.calls[before_retry:])
        assert retries == Counter({missing: 1, corrupt: 1, cors: 1, network: 1}), retries
        assert await scene.snapshot() != partial
        return {**scene.summary(), 'warning': warning, 'manually_retried_files': sorted(retries)}
    finally:
        await scene.close()


async def corrupt_payloads_are_distinguished(browser, origin, entry, reports):
    scene = await Scene.open(browser, origin, entry)
    scene.default = 'corrupt'
    try:
        await scene.draw()
        await scene.status('tileInvalid', 0)
        warning = await scene.assert_warning()
        assert scene.counts() == Counter({name: 2 for name in FIXTURE_NAMES})
        assert not await scene.cached_tiles()
        await scene.snapshot()
        await scene.page.screenshot(path=reports / 'invalid-data.png')
        return {**scene.summary(), 'warning': warning, 'invalid_responses_cached': 0}
    finally:
        await scene.close()


async def rendering_fallback_is_separate(browser, origin, entry, reports):
    result = {}
    for deny_canvas in (False, True):
        scene = await Scene.open(browser, origin, entry)
        denied = ['webgl2', '2d'] if deny_canvas else ['webgl2']
        await scene.page.add_init_script(f"""(() => {{
            const original = HTMLCanvasElement.prototype.getContext;
            const denied = {json.dumps(denied)};
            HTMLCanvasElement.prototype.getContext = function(type, ...args) {{
                if (this.id === 'scene' && denied.includes(type)) return null;
                return original.call(this, type, ...args);
            }};
        }})();""")
        try:
            await scene.draw(expect_scene=not deny_canvas)
            message = scene.page.locator('#renderMessage')
            if deny_canvas:
                await expect(message).to_be_visible()
                text = await scene.page.evaluate("t('failed3d')")
                await expect(message).to_have_text(text)
                await scene.page.screenshot(path=reports / 'renderer-unavailable.png')
                result['rendering_error'] = text
            else:
                await scene.status('vanillaReady', 10)
                assert await scene.page.locator('#scene').evaluate("canvas => !!canvas.getContext('2d')")
                await expect(message).to_be_hidden()
                await scene.snapshot()
                result['canvas_2d_without_webgl'] = scene.summary()
            await expect(scene.page.locator('#textureWarning')).to_be_hidden()
        finally:
            await scene.close()
    return result


async def mirror_fallback(browser, origin, entry, _reports):
    scene = await Scene.open(browser, origin, entry)
    scene.handlers = {
        'grass_top.png': ('corrupt', 'ok'),
        'command_block_front.png': ('missing', 'ok'),
        'chain_command_block_back.png': ('cors', 'ok'),
        'chain_command_block_side.png': ('network', 'ok'),
    }
    try:
        await scene.draw()
        await scene.status('vanillaReady', 10)
        for name in FIXTURE_NAMES:
            hosts = [call['host'] for call in scene.calls if call['name'] == name]
            assert hosts == ([MIRROR_HOST, RAW_HOST] if name in scene.handlers else [MIRROR_HOST]), hosts
        await expect(scene.page.locator('#textureWarning')).to_be_hidden()
        before = len(scene.calls)
        await scene.offline()
        await scene.draw()
        await scene.status('vanillaReady', 10)
        assert len(scene.calls) == before
        return scene.summary()
    finally:
        await scene.close()


async def timeout_then_recover(browser, origin, entry, _reports):
    scene = await Scene.open(browser, origin, entry, timer_ms=130)
    file = 'command_block_front.png'
    scene.handlers[file] = ('timeout', 'ok')
    try:
        await scene.draw()
        await scene.status('vanillaReady', 10)
        attempts = [entry for entry in scene.calls if entry['name'] == file]
        assert len(attempts) == 2 and len(scene.calls) == 11, scene.summary()
        gap_ms = (attempts[1]['time'] - attempts[0]['time']) * 1000
        assert [call['host'] for call in attempts] == [MIRROR_HOST, RAW_HOST]
        assert gap_ms >= scene.timer_ms - 25, gap_ms
        await expect(scene.page.locator('#textureWarning')).to_be_hidden()
        await asyncio.sleep(0.36)
        return {**scene.summary(), 'timeout_then_retry_gap_ms': round(gap_ms)}
    finally:
        await scene.close()


async def uncached_offline_and_languages(browser, origin, entry, reports):
    notes = {}
    export_verified = False
    reconnect_verified = False
    for language in ('zh-CN', 'zh-TW', 'en', 'ja'):
        scene = await Scene.open(browser, origin, entry, locale=language)
        scene.default = 'network'
        try:
            # Serve the application at a trustworthy origin, with no texture cache and an offline browser.
            scene.browser_offline = True
            await scene.context.set_offline(True)
            await scene.draw(language)
            await scene.page.wait_for_function('!navigator.onLine')
            assert await scene.page.locator('html').get_attribute('lang') == language
            await scene.status('vanillaFailed', 0)
            notes[language] = await scene.assert_warning()
            await expect(scene.page.locator('#retryVisibleTextures')).to_be_visible()
            assert not scene.calls, scene.summary()
            await scene.snapshot()
            if language == 'zh-CN':
                await scene.page.screenshot(path=reports / 'offline-fallback.png')
                await scene.page.set_viewport_size({'width': 390, 'height': 844})
                await scene.assert_warning()
                await expect(scene.page.locator('#retryVisibleTextures')).to_be_visible()
                await scene.page.screenshot(path=reports / 'offline-fallback-mobile.png')
                dimensions = await scene.page.locator('#textureWarning').evaluate("""node => {
                    const {left,right,top,bottom} = node.getBoundingClientRect();
                    return {left,right,top,bottom,innerWidth,innerHeight,
                        scrollWidth:node.scrollWidth,clientWidth:node.clientWidth};
                }""")
                assert dimensions['left'] >= -1 and dimensions['right'] <= dimensions['innerWidth'] + 1, dimensions
                assert dimensions['top'] >= -1 and dimensions['bottom'] <= dimensions['innerHeight'] + 1, dimensions
                assert dimensions['scrollWidth'] <= dimensions['clientWidth'] + 1, dimensions
                await scene.page.set_viewport_size({'width': 1200, 'height': 840})
                # A synthetic local MIDI should still compile and export while the warning is shown.
                await scene.page.locator('#fileInput').set_input_files({
                    'name': 'texture-test-impulses.mid', 'mimeType': 'audio/midi', 'buffer': pulses(12),
                })
                await scene.page.wait_for_function("currentFileOrigin==='local' && currentNotes.length===12")
                await scene.page.locator('#tab3d').click()
                await scene.assert_warning()
                async with scene.page.expect_download() as requested:
                    await scene.page.locator('#exportBtn').click()
                output = await requested.value
                assert output.suggested_filename.endswith('.mcstructure')
                assert Path(await output.path()).read_bytes().startswith(b'\x0a')
                assert not scene.calls
                export_verified = True
            elif language == 'en':
                scene.default = 'ok'
                scene.browser_offline = False
                await scene.context.set_offline(False)
                await scene.status('vanillaReady', 10)
                await expect(scene.page.locator('#textureWarning')).to_be_hidden()
                assert scene.counts() == Counter({name: 1 for name in FIXTURE_NAMES})
                reconnect_verified = True
        finally:
            await scene.close()
    assert len(set(notes.values())) == 4, notes
    return {
        'offline_warning_by_language': notes,
        'synthetic_structure_export': export_verified,
        'automatic_recovery_after_reconnect': reconnect_verified,
    }


async def run(root, reports, dev):
    cases = [
        normal_and_cached, retry_failed_tiles, corrupt_payloads_are_distinguished,
        rendering_fallback_is_separate, mirror_fallback, timeout_then_recover, uncached_offline_and_languages,
    ]
    entry = root / ('dev.html' if dev else 'index.html')
    assert entry.is_file(), entry
    async with async_playwright() as driver:
        installed = Path(driver.chromium.executable_path).is_file()
        browser = await driver.chromium.launch(
            executable_path=os.environ.get('CHROME_PATH'),
            channel=None if installed or os.environ.get('CHROME_PATH') else 'chrome',
            args=[
                '--disable-background-networking',
                '--no-proxy-server',
                '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
            ],
        )
        reports.mkdir(parents=True, exist_ok=True)
        try:
            with local_site(root) as origin:
                result = {}
                for case in cases:
                    result[case.__name__] = await case(browser, origin, entry, reports)
                    print('PASS', case.__name__, flush=True)
                (reports / 'results.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
        finally:
            await browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('site', nargs='?', type=Path, default=ROOT)
    parser.add_argument('--report-dir', type=Path, default=ROOT / '.test-output/texture-recovery')
    parser.add_argument('--dev', action='store_true', help='Start from dev.html and use its local scripts')
    args = parser.parse_args()
    asyncio.run(run(args.site.resolve(), args.report_dir.resolve(), args.dev))
