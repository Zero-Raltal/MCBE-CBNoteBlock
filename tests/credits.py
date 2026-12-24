"""Run with python tests/credits.py after installing Playwright and Chromium.
All API calls are intercepted. The test builds its own tiny NBS file in memory.
"""
import hashlib
import json
import struct
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def project(loop=False, import_name='', keys=(45, 47, 49), tick_gap=4):
    def string(value):
        data = value.encode()
        return struct.pack('<I', len(data)) + data

    header = struct.pack('<HBBHH', 0, 5, 16, 9, 1)
    header += b''.join(map(string, ['Test', '制谱人', 'Composer', 'local note']))
    header += struct.pack('<HBBB5i', 2000, 0, 10, 4, 0, 0, 0, 0, 0)
    header += string(import_name) + struct.pack('<BBH', loop, 2, 4)
    notes = b''.join(struct.pack('<HHBBBBhH', step, 1, 0, key, 100, 100, 0, 0)
                     for step, key in zip((1, tick_gap, tick_gap), keys))
    return header + notes + b'\0\0' + string('Layer') + bytes([0, 100, 100, 0])


class Credits(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch()

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()

    def open_page(self, filename, loop=False, lang='en', region_items=None, **options):
        self.region_items = region_items
        self.revalidated = []
        self.checks, self.posts, self.errors = [], [], []
        self.downloads = []
        self.duplicate = False
        page = self.browser.new_page()
        self.addCleanup(page.close)
        page.on('pageerror', lambda error: self.errors.append(str(error)))
        page.add_init_script("""
            sessionStorage.setItem('cbnd_api_etag_v1', 'old-city')
            sessionStorage.setItem('cbnd_api_etag_v2', '{}')
            sessionStorage.setItem('unrelated', 'keep')
        """)
        page.route('**/*', self.respond)
        page.goto((ROOT / filename).as_uri() + '?lang=' + lang)
        page.locator('#modalCloseBtn').click()
        page.locator('#latestSongs .playlist-item').first.wait_for()
        page.set_input_files('#fileInput', dict(name='test.nbs', mimeType='application/octet-stream',
                                                buffer=project(loop, **options)))
        expect(page.locator('#apiUploadBox')).to_be_visible()
        return page

    def respond(self, route):
        req = route.request
        url = urlsplit(req.url)
        if url.scheme in ('file', 'blob', 'data'):
            return route.continue_()
        headers = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*'}
        if req.method == 'OPTIONS':
            return route.fulfill(status=204, headers=headers)
        data = {'ok': True}
        if url.path == '/api/health':
            data['count'] = 1
        elif url.path == '/api/announcements':
            data['data'] = {'items': [], 'total': 0}
        elif url.path == '/api/random':
            data['data'] = self.region_items or [dict(id=7, name='Test', geo='中国-四川省-成都市')]
        elif url.path in ('/api/songs', '/api/search'):
            headers.update({'ETag': '"demo"', 'Access-Control-Expose-Headers': 'ETag'})
            if self.region_items and req.headers.get('if-none-match') == '"demo"':
                self.revalidated.append(url.path)
                return route.fulfill(status=304, headers=headers)
            songs = self.region_items or [
                dict(id=7, name='Test (Piano)', sec=59.9, group=74, downloads=9, geo='private-city'),
                dict(id=8, name='Listed', ip='192.0.2.1', downloads=0, instruments=[5, 1, 5], minKey=42,
                     maxKey=66, credits=dict(author='<b>Test</b>', license='CC-BY-4.0',
                                           geo='private-city', importName='/private/score.mid'))
            ]
            data.update(total=len(songs), totalPages=1, items=songs)
        elif url.path == '/api/upload/check':
            self.checks.append(parse_qs(url.query)['sha256'][0])
            data['exists'] = self.duplicate
        elif url.path == '/api/upload' and req.method == 'POST':
            self.posts.append((req.post_data_buffer, req.headers['x-content-sha256']))
            data.update(id=17, status='pending')
        elif url.path == '/api/download/7':
            self.downloads.append(url.path)
            if not self.posts:
                return route.fulfill(body=b'bad file', headers=headers)
            return route.fulfill(body=self.posts[0][0], headers=headers)
        else:
            self.errors.append(url.path)
            return route.abort()
        route.fulfill(json=data, headers=headers)

    def fill(self, page):
        expect(page.locator('#creditAuthor')).to_have_value('制谱人')
        expect(page.locator('#creditComposer')).to_have_value('Composer')
        expect(page.locator('#creditLicense')).to_have_value('')
        expect(page.locator('#creditSource')).to_have_value('')
        page.fill('#creditUploader', 'Reviewer')
        page.select_option('#creditGenre', 'other')
        page.select_option('#creditSource', 'repost')
        page.select_option('#creditLicense', 'CC-BY-4.0')
        page.fill('#creditUrl', 'https://example.org/score')
        page.fill('#creditBasis', 'Example terms')

    def test_round_trip(self):
        for filename, loop in [('index.html', False), ('dev.html', True)]:
            with self.subTest(filename=filename):
                page = self.open_page(filename, loop)
                self.fill(page)
                with page.expect_download() as download:
                    page.click('#saveCredits')
                self.assertEqual(self.checks, [])
                page.check('#creditConsent')
                page.click('#apiUploadBtn')
                expect(page.locator('#apiUploadStatus')).to_contain_text('17')
                self.assertEqual(len(self.posts), 1)
                body, digest = self.posts[0]
                self.assertEqual(download.value.path().read_bytes(), body)
                self.assertEqual(hashlib.sha256(body).hexdigest(), digest)
                self.assertEqual(len(self.checks), 2)
                self.assertEqual(self.checks[-1], digest)
                self.assertNotIn(b'local note', body)
                credits = json.loads(body.split(b'CBAT\x01', 1)[1])
                self.assertEqual(credits['author'], '制谱人')
                self.assertEqual(credits['uploader'], 'Reviewer')
                self.assertEqual(credits['license'], 'CC-BY-4.0')
                page.locator('#latestSongs .pl-play').first.click()
                expect(page.locator('#songCreditText')).to_contain_text('Reviewer')
                expect(page.locator('#apiUploadBox')).to_be_hidden()
                expect(page.locator('#stats')).to_contain_text('3')
                if loop:
                    expect(page.locator('#stats')).to_contain_text('Loop')
                else:
                    expect(page.locator('#stats')).not_to_contain_text('Loop')
                page.select_option('#exportTypeSelect', 'nbs')
                with page.expect_download() as nbs:
                    page.click('#exportBtn')
                result = nbs.value.path().read_bytes()
                expect(page.locator('#latestSongs .pl-geo')).to_have_text('Upload IP region · Sichuan')
                for value in ['四川', '成都', 'Sichuan']:
                    self.assertNotIn(value.encode(), body)
                    self.assertNotIn(value.encode(), result)
                for value in ['制谱人', 'Composer', 'https://example.org/score', 'CC BY 4.0']:
                    self.assertIn(value.encode(), result)
                self.assertFalse(self.errors)

    def test_blocked_submissions(self):
        for filename in ('dev.html', 'index.html'):
            with self.subTest(filename=filename):
                page = self.open_page(filename)
                self.fill(page)
                page.click('#apiUploadBtn')
                expect(page.locator('#creditConsent')).to_be_focused()
                for field, value in [('creditAuthor', 'Reviewer'), ('creditUrl', 'data:text/plain,invalid'),
                                     ('creditBasis', '   '), ('apiUploadName', '')]:
                    control = page.locator('#' + field)
                    original = control.input_value()
                    control.fill(value)
                    page.check('#creditConsent')
                    page.click('#apiUploadBtn')
                    expect(control).to_be_focused()
                    control.fill(original)
                    expect(page.locator('#creditConsent')).not_to_be_checked()
                self.assertEqual(self.checks, [])
                self.duplicate = True
                page.check('#creditConsent')
                page.click('#apiUploadBtn')
                expect(page.locator('#apiUploadStatus')).to_contain_text('already')
                self.assertEqual(len(self.checks), 1)
                self.assertEqual(self.posts, [])
                self.assertFalse(self.errors)

    def test_card_summary_and_privacy(self):
        for filename in ('dev.html', 'index.html'):
            with self.subTest(filename=filename):
                page = self.open_page(filename)
                page.check('input[name=targetPlatform][value=java]')
                expect(page.locator('#stats')).not_to_contain_text('Adjusted notes')
                page.click('#openPlaylistBtn')
                items = page.locator('#playlistList .playlist-item')
                expect(items).to_have_count(2)
                expect(items.first.locator('.pl-name')).to_have_text('Test (Piano)')
                expect(items.first.locator('.pl-status')).to_contain_text('not shown in the playlist')
                expect(page.locator('#latestSongs .pl-downloads')).to_have_count(0)
                count = items.first.locator('.pl-downloads')
                expect(count).to_have_text('9')
                expect(count).to_have_attribute('title', 'Downloads: 9')
                expect(count).to_have_attribute('aria-label', 'Downloads: 9')
                expect(count.locator('svg')).to_have_attribute('aria-hidden', 'true')
                count.hover()
                expect(items.last.locator('.pl-downloads')).to_have_text('0')
                expect(items.first.locator('.pl-meta .pl-duration')).to_have_text('1:00')
                expect(items.first.locator('.pl-top .pl-id')).to_have_count(0)
                expect(items.first.locator('.pl-meta .pl-id')).to_have_text('#7')
                expect(items.first.locator('.pl-count,.pl-fit,.pl-adjust')).to_have_count(0)
                listed = items.last
                expect(listed.locator('.pl-author')).to_contain_text('<b>Test</b>')
                expect(listed.locator('b')).to_have_count(0)
                expect(listed.locator('.pl-count')).to_contain_text('2')
                expect(listed.locator('.pl-fit')).to_have_text('Original pitch on all platforms')
                expect(listed.locator('.pl-import')).to_have_text('MIDI import · score.mid')
                info = listed.locator('.pl-info')
                details = listed.locator('.pl-extra')
                expect(info).to_have_attribute('aria-controls', details.get_attribute('id'))
                expect(info).to_have_attribute('aria-expanded', 'false')
                expect(details).to_be_hidden()
                info.click()
                expect(details).to_be_visible()
                expect(info).to_have_attribute('aria-expanded', 'true')
                expect(details.locator('.pl-range-labels b')).to_have_text(['F#3 – F#5', 'F#3 – F#5'])
                expect(details.locator('.pl-range-outside')).to_have_count(0)
                expect(details.locator('.pl-explanation')).to_contain_text('original pitch')
                expect(details.locator('.pl-instrument')).to_have_count(2)
                info.click()
                expect(details).to_be_hidden()
                expect(page.locator('#playlistModal')).to_be_visible()
                self.assertEqual(self.downloads, [])
                page.fill('#playlistSearch', 'Test')
                page.wait_for_function("JSON.stringify(sessionStorage).includes('/api/search')")
                cache = page.evaluate("JSON.stringify(sessionStorage)")
                self.assertIn('cbnd_api_etag_v3', cache)
                self.assertNotIn('cbnd_api_etag_v2', cache)
                self.assertEqual(page.evaluate("sessionStorage.getItem('unrelated')"), 'keep')
                expect(page.locator('#playlistList .pl-geo')).to_have_count(0)
                for value in ('old-city', 'private-city', '192.0.2.1', '/private/'):
                    self.assertNotIn(value, cache)
                    self.assertNotIn(value, page.content())
                self.assertFalse(self.errors)

    def test_upload_region_and_cache(self):
        cases = [
            ('中国-广东-深圳', '广东'), ('中国-北京市-朝阳区', '北京'),
            ('中国-广西壮族自治区-南宁市', '广西'), ('中國-臺灣省-臺北', '台湾'),
            ('中国香港-九龙', '香港'), ('中国-澳门特别行政区-花地玛堂区', '澳门'),
            ('中国-福州市', '中国'), ('福建省', '福建'), ('日本-东京都-新宿区', '日本'),
            ('192.0.2.8', None), ('2001:db8::1', None), ('<b>private-city</b>', None),
            ('福州市', None), (None, None), ({'city': 'private-city'}, None)
        ]
        rows = [dict(id=i, name='Test', geo=geo, ip='192.0.2.5', city='private-city',
                     credits={'geo': 'private-city', 'region': 'private-city'})
                for i, (geo, _) in enumerate(cases, 1)]
        expected = ['投稿 IP 属地 · ' + label for _, label in cases if label]
        for filename in ('dev.html', 'index.html'):
            with self.subTest(filename=filename):
                page = self.open_page(filename, lang='zh-CN', region_items=rows)
                expect(page.locator('#latestSongs .pl-geo').first).to_have_text(expected[0])
                expect(page.locator('#creditPreview .pl-geo')).to_have_count(0)
                expect(page.locator('#creditFields')).to_contain_text('国内最多显示到省级')
                page.click('#openPlaylistBtn')
                regions = page.locator('#playlistList .pl-geo')
                expect(regions).to_have_text(expected)
                page.fill('#playlistSearch', 'Test')
                page.wait_for_function("JSON.stringify(sessionStorage).includes('/api/search')")
                expect(regions).to_have_text(expected)
                cache = page.evaluate("JSON.stringify(sessionStorage)")
                self.assertIn('广东', cache)
                html = page.content()
                for value in ('深圳', '朝阳区', '南宁市', '臺北', '九龙', '花地玛堂区', '福州市',
                              '新宿区', 'private-city', '192.0.2.', '2001:db8::1'):
                    self.assertNotIn(value, cache)
                    self.assertNotIn(value, html, f'Sensitive geo value in page: {value}')

                # A 304 must reuse only the coarse region and translate it for the current page.
                page.goto((ROOT / filename).as_uri() + '?lang=en')
                page.click('#modalCloseBtn')
                page.click('#openPlaylistBtn')
                expect(regions.first).to_have_text('Upload IP region · Guangdong')
                expect(regions.last).to_have_text('Upload IP region · Japan')
                self.assertIn('/api/songs', self.revalidated)
                self.assertFalse(self.errors)

    def test_card_inspection_and_midi_name(self):
        for filename, keys, effect in [('dev.html', (32, 42, 57), 'too low'),
                                       ('index.html', (33, 42, 58), 'too high')]:
            with self.subTest(filename=filename):
                page = self.open_page(filename, import_name=r'C:\private\原曲.MID', keys=keys)
                self.fill(page)
                expect(page.locator('#creditPreview')).to_contain_text('MIDI import')
                expect(page.locator('#shareImportName')).not_to_be_checked()
                with page.expect_download() as saved:
                    page.click('#saveCredits')
                body = saved.value.path().read_bytes()
                self.assertIn(b'"importType":"midi"', body)
                self.assertNotIn(b'importName', body)
                self.assertNotIn('原曲.MID'.encode(), body)
                page.check('#shareImportName')
                page.check('#creditConsent')
                page.click('#apiUploadBtn')
                expect(page.locator('#apiUploadStatus')).to_contain_text('17')
                uploaded = self.posts[0][0]
                self.assertIn('原曲.MID'.encode(), uploaded)
                self.assertNotIn(b'private', uploaded)
                page.click('#openPlaylistBtn')
                card = page.locator('#playlistList .playlist-item').first
                card.locator('.pl-info').click()
                expect(card.locator('.pl-import')).to_have_text('MIDI import · 原曲.MID')
                expect(card).not_to_contain_text('private')
                expect(card.locator('.pl-adjust')).to_have_text('JE needs pitch changes')
                expect(card.locator('.pl-explanation')).to_contain_text(effect)
                expect(card.locator('.pl-explanation')).to_contain_text('octaves')
                expect(card.locator('.pl-range-outside')).to_have_count(1)
                expect(card.locator('.pl-range-labels b').last).to_have_text('F#3 – F#5')
                expect(card.locator('.pl-status')).to_have_count(0)
                expect(card.locator('.pl-count')).to_contain_text('1')
                expect(card.locator('.pl-author')).to_contain_text('制谱人')
                expect(card.locator('.pl-license')).to_contain_text('CC BY 4.0')
                expect(page.locator('#apiUploadBox')).to_be_visible()
                expect(page.locator('#playlistModal')).to_be_visible()
                expect(page.locator('#latestSongs .pl-import')).to_have_text('MIDI import · 原曲.MID')
                card.locator('.pl-play').click()
                expect(page.locator('#apiUploadBox')).to_be_hidden()
                page.keyboard.press('Escape')
                expect(page.locator('#playlistModal')).to_be_hidden()
                expect(page.locator('#songCreditText')).to_contain_text('原曲.MID')
                self.assertEqual(self.downloads, ['/api/download/7'])
                commands = page.locator('#chainList pre')
                pitches = [float(line.split()[-1]) for line in commands.all_text_contents()]
                self.assertTrue(any(p < .5 or p > 2 for p in pitches))
                page.check('input[name=targetPlatform][value=java]')
                expect(page.locator('#stats')).to_contain_text('Adjusted notes outside the playable range: 1')
                java = [float(line.split()[-1]) for line in commands.all_text_contents()]
                self.assertTrue(java and all(.5 <= p <= 2 for p in java))
                self.assertFalse(self.errors)

    def test_inspect_retry_and_legacy_file(self):
        for filename in ('dev.html', 'index.html'):
            with self.subTest(filename=filename):
                page = self.open_page(filename, lang='zh-CN', keys=(20, 42, 70),
                                      import_name='/private/bridge.schematic')
                expect(page.locator('#creditPreview')).to_contain_text('从结构文件导入')
                expect(page.locator('#importNameValue')).to_have_text('bridge.schematic')
                page.select_option('#exportTypeSelect', 'cbnd')
                with page.expect_download() as cbnd:
                    page.click('#exportBtn')
                # Remove only the optional credits, leaving the old note stream and empty loop slot.
                legacy = cbnd.value.path().read_bytes().split(b'CBAT\1')[0]
                card = page.locator('#latestSongs .playlist-item').first
                expect(card.locator('.pl-name')).to_have_text('Test')
                expect(card.locator('.pl-status')).to_have_text('歌单未列出署名和许可')
                card.locator('.pl-info').click()
                expect(card.locator('.pl-info')).to_contain_text('重试')
                expect(page.locator('#creditPreview')).to_contain_text('从结构文件导入')
                self.posts.append((legacy, None))
                card.locator('.pl-info').click()
                expect(card.locator('.pl-name')).to_have_text('Test')
                expect(card.locator('.pl-status')).to_have_text(['未注明制谱人', '未说明使用许可'])
                expect(card.locator('.pl-adjust')).to_have_text('JE 需移调')
                expect(card.locator('.pl-import')).to_have_count(0)
                expect(card.locator('.pl-extra')).to_contain_text('竖琴')
                expect(card.locator('.pl-range-outside')).to_have_count(2)
                expect(card.locator('.pl-range-labels b')).to_have_text(['F2 – G6', 'F#3 – F#5'])
                expect(card.locator('.pl-explanation')).to_contain_text('八度')
                card.locator('.pl-info').press('Space')
                expect(card.locator('.pl-extra')).to_be_hidden()
                self.assertEqual(len(self.downloads), 2)
                self.assertFalse(self.errors)

    def test_tag_editor_and_live_preview(self):
        for filename in ('dev.html', 'index.html'):
            with self.subTest(filename=filename):
                page = self.open_page(filename, lang='zh-CN', import_name=r'C:\private\乐谱.mid')
                self.fill(page)
                preview = page.locator('#creditPreview .playlist-item')
                expect(page.locator('.credit-section')).to_have_count(3)
                expect(preview.locator('.pl-id,.pl-downloads')).to_have_count(0)
                expect(preview.locator('.pl-import')).to_have_text('从 MIDI 导入')
                expect(preview.locator('.pl-fit')).to_have_text('全平台原调')
                expect(preview.locator('.pl-license')).to_have_text('CC BY 4.0')
                expect(preview.locator('.pl-dots .pl-dot')).to_have_count(1)
                page.fill('#apiUploadName', '欢乐颂')
                expect(preview.locator('.pl-name')).to_have_text('欢乐颂')
                page.check('#shareImportName')
                expect(preview.locator('.pl-import')).to_have_text('从 MIDI 导入 · 乐谱.mid')
                preview.locator('.pl-info').click()
                expect(preview.locator('.pl-range-labels b').first).to_have_text('F#4 – A#4')
                expect(preview.locator('.pl-fields')).to_contain_text('音符: 3')
                entry = page.locator('#creditTags')
                chips = page.locator('#creditTagList bdi')
                entry.fill('古典')
                entry.press('Enter')
                expect(chips).to_have_text(['古典'])
                expect(entry).to_have_value('')
                entry.fill('钢琴')
                entry.press(',')
                entry.fill('合奏，古典,电音')
                entry.press('Enter')
                expect(chips).to_have_text(['古典', '钢琴', '合奏', '电音'])
                expect(preview.locator('.pl-keyword')).to_have_text(['#古典', '#钢琴', '#合奏', '#电音'])
                expect(page.locator('#apiUploadStatus')).to_be_empty()
                expect(page.locator('#creditSummaryFields')).to_contain_text('标签')
                self.assertEqual([self.checks, self.posts, self.downloads], [[], [], []])
                page.check('#creditConsent')
                page.get_by_role('button', name='删除标签「钢琴」').click()
                expect(page.locator('#creditConsent')).not_to_be_checked()
                expect(chips).to_have_text(['古典', '合奏', '电音'])
                entry.press('Backspace')
                expect(chips).to_have_text(['古典', '合奏'])
                entry.fill('变奏')
                with page.expect_download() as saved:
                    page.click('#saveCredits')
                data = saved.value.path().read_bytes()
                self.assertEqual(json.loads(data.split(b'CBAT\x01')[1])['tags'], '古典, 合奏, 变奏')
                page.check('#creditConsent')
                page.click('#apiUploadBtn')
                expect(page.locator('#apiUploadStatus')).to_contain_text('17')
                self.assertEqual(data, self.posts[0][0])
                page.set_input_files('#fileInput', dict(name='demo.cbnd', mimeType='application/octet-stream',
                                                        buffer=data))
                expect(chips).to_have_text(['古典', '合奏', '变奏'])
                expect(page.locator('#shareImportName')).not_to_be_checked()
                expect(preview.locator('.pl-import')).to_have_text('从 MIDI 导入')
                page.set_input_files('#fileInput', dict(name='other.nbs', mimeType='application/octet-stream',
                                                        buffer=project()))
                expect(chips).to_have_count(0)
                expect(entry).to_have_value('')
                expect(page.locator('[name=tags]')).to_have_value('')
                self.assertFalse(self.errors)

    def test_local_filters_and_playback(self):
        for filename in ('dev.html', 'index.html'):
            with self.subTest(filename=filename):
                page = self.open_page(filename, loop=True, tick_gap=320)
                self.fill(page)
                with page.expect_download() as saved:
                    page.click('#saveCredits')
                page.fill('#creditDescription', 'Keep my draft')
                quick = page.locator('#latestSongs .playlist-item').first
                quick.locator('.pl-name').click()
                quick.click(position={'x': 3, 'y': 3})
                expect(page.locator('#creditDescription')).to_have_value('Keep my draft')
                page.click('#openPlaylistBtn')
                cards = page.locator('#playlistList .playlist-item')
                filters = page.locator('#playlistFilters')
                for key in ('pitch', 'license', 'loop'):
                    button = filters.locator('[data-filter=' + key + ']')
                    button.click()
                    expect(button).to_have_attribute('aria-pressed', 'true')
                    expect(cards.first).to_be_hidden()
                    if key == 'loop':
                        expect(cards.last).to_be_hidden()
                        expect(page.locator('#playlistFilterStatus')).to_contain_text('No matches')
                    else:
                        expect(cards.last).to_be_visible()
                filters.locator('[data-filter=all]').click()
                expect(cards.first).to_be_visible()
                self.assertEqual(self.downloads, [])
                # A broken remote song must leave the local project and its draft intact.
                cards.first.locator('.pl-play').click()
                expect(cards.first.locator('.pl-play')).to_have_attribute('aria-busy', 'false')
                expect(page.locator('#apiUploadBox')).to_be_visible()
                expect(page.locator('#creditDescription')).to_have_value('Keep my draft')
                self.assertEqual(self.downloads, ['/api/download/7'])
                self.posts.append((saved.value.path().read_bytes(), None))
                cards.first.locator('.pl-info').click()
                expect(cards.first.locator('.pl-loop')).to_be_visible()
                expect(page.locator('#creditDescription')).to_have_value('Keep my draft')
                filters.locator('[data-filter=loop]').click()
                expect(cards.first).to_be_visible()
                expect(cards.last).to_be_hidden()
                play = cards.first.locator('.pl-play')
                play.click()
                expect(play).to_have_attribute('aria-pressed', 'true')
                expect(quick.locator('.pl-play')).to_have_attribute('aria-pressed', 'true')
                expect(page.locator('#playlistList .is-current')).to_have_count(1)
                cards.first.locator('.pl-name').click()
                expect(play).to_have_attribute('aria-pressed', 'true')
                play.click()
                expect(play).to_have_attribute('aria-pressed', 'false')
                expect(play).to_have_attribute('aria-label', 'Resume Test')
                expect(page.locator('#latestSongs .is-current')).to_have_count(1)
                page.click('#closePlaylistBtn')
                quick.locator('.pl-play').press('Enter')
                expect(play).to_have_attribute('aria-pressed', 'true')
                page.click('#playBtn')
                expect(play).to_have_attribute('aria-pressed', 'false')
                page.click('#stopBtn')
                expect(page.locator('.playlist-item.is-current')).to_have_count(0)
                self.assertEqual(self.downloads, ['/api/download/7'] * 2)
                self.assertFalse(self.errors)

    def test_tag_composition_and_combined_limit(self):
        for filename in ('dev.html', 'index.html'):
            with self.subTest(filename=filename):
                page = self.open_page(filename)
                self.fill(page)
                entry = page.locator('#creditTags')
                chips = page.locator('#creditTagList bdi')
                entry.evaluate("""el => {
                    el.value='钢琴，';
                    el.dispatchEvent(new InputEvent('input', {bubbles:true,isComposing:true}));
                    el.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true,key:'Enter',isComposing:true}));
                }""")
                expect(chips).to_have_count(0)
                entry.dispatch_event('compositionend')
                expect(chips).to_have_text(['钢琴'])
                entry.fill('a' * 75)
                entry.press('Enter')
                entry.fill('b' * 50)
                entry.press('Enter')
                page.click('#saveCredits')
                expect(entry).to_have_attribute('aria-invalid', 'true')
                expect(page.locator('#apiUploadStatus')).to_contain_text('120')
                entry.press('Backspace')
                expect(chips).to_have_count(2)
                expect(page.locator('#apiUploadStatus')).to_be_empty()
                self.assertEqual([self.checks, self.posts, self.downloads, self.errors], [[], [], [], []])

    def test_late_song_does_not_replace_an_edited_draft(self):
        for filename in ('dev.html', 'index.html'):
            with self.subTest(filename=filename):
                page = self.open_page(filename, tick_gap=80)
                self.fill(page)
                with page.expect_download() as saved:
                    page.click('#saveCredits')
                held = []
                page.route('**/api/download/7', lambda route: held.append(route))
                quick = page.locator('#latestSongs .playlist-item').first
                play = quick.locator('.pl-play')
                with page.expect_request('**/api/download/7'):
                    play.click()
                expect(play).to_have_attribute('aria-busy', 'true')
                page.fill('#apiUploadName', 'Still editing')
                expect(play).to_have_attribute('aria-busy', 'false')
                held[0].fulfill(body=saved.value.path().read_bytes(), headers={'Access-Control-Allow-Origin': '*'})
                expect(quick.locator('.pl-fit')).to_be_visible()
                expect(play).to_have_attribute('aria-pressed', 'false')
                expect(page.locator('#creditPreview .pl-name')).to_have_text('Still editing')
                expect(page.locator('#apiUploadBox')).to_be_visible()
                self.assertFalse(self.errors)

    def test_playback_finishes(self):
        for filename in ('dev.html', 'index.html'):
            with self.subTest(filename=filename):
                page = self.open_page(filename, tick_gap=10)
                self.fill(page)
                with page.expect_download() as saved:
                    page.click('#saveCredits')
                self.posts.append((saved.value.path().read_bytes(), None))
                play = page.locator('#latestSongs .pl-play').first
                play.click()
                expect(play).to_have_attribute('aria-pressed', 'true')
                expect(play).to_have_attribute('aria-pressed', 'false')
                expect(page.locator('#latestSongs .is-current')).to_have_count(0)
                expect(page.locator('#stopBtn')).to_be_disabled()
                self.assertFalse(self.errors)


if __name__ == '__main__':
    unittest.main()
