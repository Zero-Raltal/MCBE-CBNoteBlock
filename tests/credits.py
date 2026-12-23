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


def project(loop=False):
    def string(value):
        data = value.encode()
        return struct.pack('<I', len(data)) + data

    header = struct.pack('<HBBHH', 0, 5, 16, 9, 1)
    header += b''.join(map(string, ['Test', '制谱人', 'Composer', 'local note']))
    header += struct.pack('<HBBB5i', 2000, 0, 10, 4, 0, 0, 0, 0, 0)
    header += string('') + struct.pack('<BBH', loop, 2, 4)
    notes = b''.join(struct.pack('<HHBBBBhH', step, 1, 0, key, 100, 100, 0, 0)
                     for step, key in [(1, 45), (4, 47), (4, 49)])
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

    def open_page(self, filename, loop=False):
        self.checks, self.posts, self.errors = [], [], []
        self.duplicate = False
        page = self.browser.new_page()
        self.addCleanup(page.close)
        page.on('pageerror', lambda error: self.errors.append(str(error)))
        page.route('**/*', self.respond)
        page.goto((ROOT / filename).as_uri() + '?lang=en')
        page.locator('#modalCloseBtn').click()
        page.locator('#latestSongs .playlist-item').first.wait_for()
        page.set_input_files('#fileInput', dict(name='test.nbs', mimeType='application/octet-stream',
                                                buffer=project(loop)))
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
            data['items'] = [{'id': 7, 'name': 'Test'}]
        elif url.path == '/api/upload/check':
            self.checks.append(parse_qs(url.query)['sha256'][0])
            data['exists'] = self.duplicate
        elif url.path == '/api/upload' and req.method == 'POST':
            self.posts.append((req.post_data_buffer, req.headers['x-content-sha256']))
            data.update(id=17, status='pending')
        elif url.path == '/api/download/7':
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
                page.locator('#latestSongs .playlist-item').first.click()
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
                for value in ['制谱人', 'Composer', 'https://example.org/score', 'CC BY 4.0']:
                    self.assertIn(value.encode(), result)
                self.assertFalse(self.errors)

    def test_blocked_submissions(self):
        page = self.open_page('dev.html')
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


if __name__ == '__main__':
    unittest.main()
