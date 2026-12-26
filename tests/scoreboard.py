"""Run python tests/scoreboard.py with Playwright and Chromium installed."""
import gzip
import io
import unittest
import zipfile
from pathlib import Path

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
PAGES = ('dev.html', 'index.html')


def fixture(ticks):
    # Single CBND group. Use 1-based ticks and a loop back to the start.
    bits = f'{20:08b}{0:016b}{0:04b}{55:07b}' + ''.join(f'{n:016b}' for n in ticks)
    bits += f'{65535:016b}{1:016b}{0:08b}'
    bits += '0' * (-len(bits) % 8)
    return int(bits, 2).to_bytes(len(bits) // 8, 'big')


def commands(data, order):
    # Read the length-prefixed Command strings from the exported NBT.
    tag = b'\x08' + (7).to_bytes(2, order) + b'Command'
    return [field[2:2 + int.from_bytes(field[:2], order)].decode()
            for field in data.split(tag)[1:]]


class Scoreboard(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch()

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()

    def open_page(self, filename):
        page = self.browser.new_page(viewport={'width': 390, 'height': 844})
        self.addCleanup(page.close)
        page.route('**/*', lambda r: r.abort() if r.request.url.startswith('http') else r.continue_())
        page.add_init_script("""Object.defineProperty(navigator, 'clipboard', {
            value: {writeText: async text => {window.copied = text}}
        })""")
        page.goto((ROOT / filename).as_uri() + '?lang=zh-CN')
        page.click('#modalCloseBtn')
        return page

    def load(self, page, ticks):
        page.set_input_files('#fileInput', dict(name='ticks.cbnd', mimeType='application/octet-stream',
                                                buffer=fixture(ticks)))
        page.wait_for_selector('#cmd-block-0 pre')

    def copy(self, page, selector):
        page.evaluate('window.copied = null')
        page.click(selector)
        text = page.evaluate('window.copied')
        self.assertIsNotNone(text, f'{selector} did not copy on first click')
        return text

    def export(self, page, kind):
        page.select_option('#exportTypeSelect', kind)
        with page.expect_download() as download:
            page.click('#exportBtn')
        return download.value.path().read_bytes()

    def test_final_range_and_copy(self):
        for filename in PAGES:
            for ticks, end in [([1, 13, 745], 'MUSIC=!1,MUSIC=!13,MUSIC=!745'),
                               ([1, 2, 8, 9, 10], 'MUSIC=!1..2,MUSIC=!8..10'),
                               ([1, 2, 3], 'MUSIC=!1..3')]:
                with self.subTest(filename=filename, ticks=ticks):
                    page = self.open_page(filename)
                    self.load(page, ticks)
                    page.fill('#scoreboardName', 'MUSIC')
                    page.locator('#scoreboardName').blur()
                    first = page.inner_text('#cmd-block-0 pre')
                    self.assertIn('scores={MUSIC=-1..}', first)
                    self.assertIn('scores={' + end + '}', first)
                    lines = page.locator('#chainList pre').all_text_contents()
                    self.assertEqual(lines[-1], f'scoreboard players set @a[scores={{MUSIC={ticks[-1]+1}..}}] MUSIC 0')
                    self.assertEqual(self.copy(page, '#copyAll'), '\n\n'.join(lines))
                    # Clicking directly after editing must not lose the first click on blur.
                    page.fill('#scoreboardName', 'Beat')
                    self.assertEqual(self.copy(page, '#cmd-block-0 .copy-btn'), first.replace('MUSIC', 'Beat'))
                    page.fill('#scoreboardName', '')
                    page.locator('#scoreboardName').blur()
                    self.assertEqual(page.input_value('#scoreboardName'), 't')
                    self.assertEqual(page.inner_text('#cmd-block-0 pre'), first.replace('MUSIC', 't'))

    def test_structure_and_world_commands(self):
        for filename in PAGES:
            with self.subTest(filename=filename):
                page = self.open_page(filename)
                name = 'Beat.2-A_B+1'
                reset = f'scoreboard players set @a {name} 0'
                cycle = f'scoreboard players add @a {name} 1'
                page.fill('#scoreboardName', name)
                self.assertEqual(self.copy(page, '#copyCycle'), cycle)
                self.assertEqual(page.inner_text('#chatAddObj'), f'/scoreboard objectives add {name} dummy')
                self.assertEqual(page.inner_text('#chatSetZero'), '/' + reset)
                self.assertEqual(page.inner_text('#pulseReset'), reset)
                self.load(page, [1, 13, 745])
                be = page.locator('#chainList pre').all_text_contents()
                self.assertIn(f'{name}=!745', be[0])
                self.assertIn(be[0], self.export(page, 'text').decode())
                # Export the other platform without changing the displayed platform.
                java = gzip.decompress(self.export(page, 'structure_java'))
                page.check('[name=targetPlatform][value=java]')
                je = page.locator('#chainList pre').all_text_contents()
                self.assertIn(f'unless score @s {name} matches 13..743', je[0])
                self.assertEqual(commands(java, 'big'), [reset, cycle, *je])
                self.assertIn(je[0], self.export(page, 'text').decode())
                self.assertEqual(commands(self.export(page, 'structure_be'), 'little'), [reset, cycle, *be])
                with zipfile.ZipFile(io.BytesIO(self.export(page, 'mcworld'))) as world:
                    db = b''.join(world.read(k) for k in world.namelist() if k.endswith('.ldb'))
                self.assertIn(b'DisplayName' + len(name).to_bytes(2, 'little') + name.encode(), db)
                self.assertEqual(commands(db, 'little'), [reset, cycle, *be])
                self.assertEqual(self.copy(page, '#copyAll'), '\n\n'.join(je))

    def test_rename_during_export(self):
        for filename in PAGES:
            with self.subTest(filename=filename):
                page = self.open_page(filename)
                self.load(page, [1])
                page.fill('#scoreboardName', 'MUSIC')
                page.locator('#scoreboardName').blur()
                page.select_option('#exportTypeSelect', 'structure_java')
                with page.expect_download() as download:
                    page.evaluate("""() => {
                        document.querySelector('#exportBtn').click();
                        const field = document.querySelector('#scoreboardName');
                        field.value = 'Beat';
                        field.dispatchEvent(new Event('input', {bubbles: true}));
                        field.dispatchEvent(new Event('change', {bubbles: true}));
                    }""")
                java = gzip.decompress(download.value.path().read_bytes())
                self.assertIn('scores={MUSIC=0}', commands(java, 'big')[2])
                self.assertIn('scores={Beat=1}', self.copy(page, '#copyAll'))


if __name__ == '__main__':
    unittest.main()
