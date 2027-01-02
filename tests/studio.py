"""Offline integration checks for both single-file builds. Requires Playwright and Chrome/Chromium."""
import gzip
import hashlib
import io
import json
import struct
import sys
import zlib
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
SITE = 'https://studio.test/app/'
CORS = {'Access-Control-Allow-Origin': '*'}


def offline_page(browser, filename, errors, api=None, **options):
    """Use a real URL for history/canonical checks. Never forward a request to the network."""
    page = browser.new_page(service_workers='block', **options)
    page.set_default_timeout(7000)
    page.on('pageerror', lambda e: errors.append(str(e)))

    def serve(route):
        url = urlsplit(route.request.url)
        if route.request.is_navigation_request() and url.hostname == 'studio.test' and url.path == '/app/' + filename:
            route.fulfill(path=ROOT / filename, content_type='text/html')
        elif filename == 'dev.html' and url.hostname == 'studio.test' and url.path in {
                '/app/src/cbnd-v2.js',
                '/app/core.js',
                '/app/src/score-view.js',
                '/app/src/assets.js',
                '/app/src/playback.js',
                '/app/src/structure-export.js',
                '/app/src/media-export.js',
                '/app/src/mini-circuit.js',
                '/app/src/mini-save.js',
                '/app/src/library-client.js',
                '/app/src/submission.js',
                '/app/src/share.js',
                '/app/src/visual-quality.js',
                '/app/src/scene-camera.js',
                '/app/src/scene-lod.js',
                '/app/src/scene-render.js',
                '/app/src/piano.js',
                '/app/src/piano-preview.js',
                '/app/src/scene-view.js',
        }:
            route.fulfill(path=ROOT / url.path.removeprefix('/app/'), content_type='text/javascript')
        elif api and url.hostname == 'api.c.zero0.asia':
            api(route, url)
        else:
            route.abort()

    page.context.set_offline(True)
    page.context.route('**/*', serve)
    return page


def check_languages(browser, filename):
    """URL > saved preference > browser. Auto localizes the UI but keeps the static head."""
    errors = []
    page = offline_page(browser, filename, errors, locale='zh-HK')
    base = SITE + filename
    canonical = SITE if filename == 'index.html' else base
    site = 'https://c.zero0.asia/'
    query = '?notice=false&pmt=ab_-1&via=A%2BB&via=%E6%B5%8B%E8%AF%95&empty='
    expected = parse_qs(query[1:], keep_blank_values=True)
    titles = {'zh-CN': 'Minecraft 音乐生成器', 'zh-TW': 'Minecraft 音樂產生器',
              'ja': 'Minecraft 音楽ジェネレーター', 'en': 'Minecraft Music Generator'}
    locales = {'zh-CN': 'zh_CN', 'zh-TW': 'zh_TW', 'ja': 'ja_JP', 'en': 'en_US'}

    def visit(extra=''):
        page.goto(base + query + extra + '#studio')
        page.wait_for_selector('#loadingOverlay', state='hidden')

    def head():
        return page.evaluate("""() => {
            const content=s=>document.querySelector(s).content;
            return {
                title:document.title, description:content('meta[name=description]'),
                language:content('meta[http-equiv=content-language]'),
                canonical:document.querySelector('link[rel=canonical]').href,
                locale:content('[property="og:locale"]'), ogTitle:content('[property="og:title"]'),
                ogDesc:content('[property="og:description"]'), ogUrl:content('[property="og:url"]'),
                twitterTitle:content('[name="twitter:title"]'), twitterDesc:content('[name="twitter:description"]'),
                ld:JSON.parse(document.querySelector('script[type="application/ld+json"]').textContent),
                alternates:Object.fromEntries([...document.querySelectorAll('link[hreflang]')].map(e=>[e.hreflang,e.href]))
            };
        }""")

    def check(lang, explicit):
        assert page.evaluate('[LANG,LANG_EXPLICIT,document.documentElement.lang]') == [lang, explicit, lang]
        assert page.input_value('#langSelect') == (lang if explicit else 'auto')
        assert page.text_content('#chooseFile strong') == words[lang]['selectScore']
        assert page.get_attribute('#apiUploadSource', 'placeholder') == words[lang]['0969']
        meta = head()
        if not explicit:
            assert meta == static
        key = lang if explicit else 'zh-CN'
        assert meta['language'] == key and meta['locale'] == locales[key]
        title = titles[key] + ' by-ZeroRaltal'
        assert meta['title'] == meta['ogTitle'] == meta['twitterTitle'] == title
        assert meta['description'] == meta['ogDesc'] == meta['twitterDesc'] == words[key]['34fc']
        assert meta['canonical'] == (canonical + ('' if lang == 'zh-CN' else '?lang=' + lang) if explicit else site)
        # Upstream keeps the site URLs fixed. Only the canonical varies by language.
        assert meta['ogUrl'] == meta['ld']['url'] == site
        assert meta['alternates'] == static['alternates']
        if explicit:
            alternate = titles['zh-CN'] if lang == 'en' else titles['en'] + ' by-ZeroRaltal'
            assert meta['ld'] == dict(static['ld'], name=title, alternateName=alternate, description=meta['description'])

    def choose(value, lang):
        page.select_option('#langSelect', value)
        check(lang, value != 'auto')
        assert page.evaluate("localStorage.getItem('cbnote.lang')") == (None if value == 'auto' else value)
        url = urlsplit(page.url)
        params = parse_qs(url.query, keep_blank_values=True)
        assert params.pop('lang', []) == ([] if value in ('auto', 'zh-CN') else [value])
        assert params == expected and url.fragment == 'studio'

    visit()
    static = head()
    assert static['ld']['name'] == titles['zh-CN'] and static['ld']['description'] == static['description']
    assert static['ld']['alternateName'] == titles['en'] + ' by-ZeroRaltal'
    assert static['alternates'] == {'x-default': site, 'zh-CN': site, 'zh-TW': site + '?lang=zh-TW',
                                    'en': site + '?lang=en', 'ja': site + '?lang=ja'}
    assert page.evaluate("document.querySelector('meta[name=viewport]').content.includes('width=device-width')")
    words = page.evaluate(r"""() => {
        const dict=i18nDict(), tokens=s=>(s.match(/\{\w+\}/g)||[]).sort().join();
        for(const [key,row] of Object.entries(STUDIO_WORDS)){
            if(row.length!==4||row.some((s,i)=>!s.trim()||tokens(s)!==tokens(row[0])||
                dict[I18N_SUPPORTED[i]][key]!==s))throw Error('Incomplete translation: '+key);
        }
        for(const [lang,entries] of Object.entries(dict)){
            if(Object.values(entries).some(s=>!s?.trim()))throw Error('Empty translation: '+lang);
        }
        return dict;
    }""")
    assert set(words) == set(titles) and len({v['34fc'] for v in words.values()}) == 4
    check('zh-TW', False)
    page.click('#prefs')
    for lang in ('en', 'zh-CN', 'zh-TW', 'ja'):
        choose(lang, lang)
    # A URL override is temporary. Even a malformed lang must leave the saved selection intact.
    for suffix, lang in (('&lang=zh%2DTW', 'zh-TW'), ('&lang=zh-CN', 'zh-CN'), ('&lang=en', 'en'),
                         ('&lang=unsupported', 'ja'), ('&lang=%XX', 'ja'), ('', 'ja')):
        visit(suffix)
        check(lang, True)
        assert page.evaluate("localStorage.getItem('cbnote.lang')") == 'ja'
    page.click('#prefs')
    choose('en', 'en')
    choose('auto', 'zh-TW')
    visit()
    check('zh-TW', False)
    page.evaluate("localStorage.setItem('cbnote.lang','invalid')")
    page.add_init_script("Object.defineProperty(navigator,'languages',{configurable:true,value:['fr-FR','zh-Hans-SG']})")
    visit('&lang=invalid')
    check('zh-CN', False)
    assert page.evaluate("""()=>[['zh-Hant-TW'],['ja-JP'],['fr-FR','en-GB'],['de']].map(value=>{
        Object.defineProperty(navigator,'languages',{configurable:true,value});
        return detectBrowserLang();
    })""") == ['zh-TW', 'ja', 'en', 'en']
    assert not errors, errors
    page.close()
    print(filename, 'languages and metadata passed')


def fixture(count=36, spacing=20):
    """A MIDI track of repeated test impulses at one pitch, no external assets."""
    track = bytearray()
    for i in range(count):
        track.extend((0, 0xc0, (i % 8) * 8, 0, 0x90, 60, 90, spacing, 0x80, 60, 0))
    track.extend((0, 0xff, 0x2f, 0))
    return b'MThd' + struct.pack('>IHHH', 6, 0, 1, 100) + b'MTrk' + struct.pack('>I', len(track)) + track


def pulses(count):
    """One Java command group, one synthetic impulse per game tick."""
    track = bytes((0, 0x90, 60, 90, 10, 0x80, 60, 0)) * count + bytes((0, 0xff, 0x2f, 0))
    return b'MThd' + struct.pack('>IHHH', 6, 0, 1, 100) + b'MTrk' + struct.pack('>I', len(track)) + track


def two_instruments():
    """PPQ 10. The two programs map their keys to one pitch, separated by 11 ticks."""
    track = bytes((0, 0xc0, 0, 0, 0x90, 60, 90, 1, 0x80, 60, 0,
                   10, 0xc0, 8, 0, 0x90, 84, 90, 1, 0x80, 84, 0, 0, 0xff, 0x2f, 0))
    return b'MThd' + struct.pack('>IHHH', 6, 0, 1, 10) + b'MTrk' + struct.pack('>I', len(track)) + track


def drop(page, name, data):
    page.evaluate("""([name,data])=>{
        const transfer=new DataTransfer();
        transfer.items.add(new File([new Uint8Array(data)],name));
        window.dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,cancelable:true}));
    }""", [name, list(data)])


def download(page, ext, button='#exportBtn'):
    with page.expect_download() as result:
        page.click(button)
    assert result.value.suggested_filename.endswith(ext)
    data = result.value.path().read_bytes()
    assert data
    if ext == '.nbt':
        assert gzip.decompress(data)[0] == 10
    elif ext == '.mcstructure':
        assert data[0] == 10
    elif ext == '.mcworld':
        with ZipFile(io.BytesIO(data)) as z:
            assert z.testzip() is None and 'level.dat' in z.namelist()
            assert 'db/000005.ldb' in z.namelist()
    elif ext == '.wav':
        assert data[:4] == b'RIFF'
    elif ext == '.png':
        assert data[:8] == b'\x89PNG\r\n\x1a\n'
    return data


def check_model(page):
    # Every point must stay inside the exported bounding box, including layer transitions.
    page.evaluate("""() => {
        for(const width of [8,16])for(const layout of ['default','vertical','horizontal']){
            const grid=commandGrid(2*width*width+9,width,layout),cells=new Set();
            for(let i=0;i<grid.total;i++){
                const a=grid.posOf(i),p=[a.x,a.y,a.z];
                if(p.some((v,j)=>v<0||v>=grid.size[j])||cells.has(p.join()))throw Error('Bounds');
                cells.add(p.join());
                if(i+1===grid.total)continue;
                const b=grid.posOf(i+1),expected={up:[0,1,0],east:[1,0,0],west:[-1,0,0],
                    north:[0,0,-1],south:[0,0,1]}[grid.facingAt(i)];
                if(expected.join()!==[b.x-a.x,b.y-a.y,b.z-a.z].join())throw Error('Facing');
                const arrow=commandVectors[commandFacingId(grid.facingAt(i))];
                if(arrow.join()!==expected.join())throw Error('Preview direction');
            }
        }
        const bounds={min:[0,0,0],max:[8,3,5]};
        for(const perspective of [false,true]){
            const cam={perspective,zoom:1,panX:18,panY:-9,yaw:.91,pitch:.65};
            const f=cameraFrame(cam,bounds,900,640,{x:450,y:320,w:800,h:550});
            const [x,y]=f.project(2,1,1);
            if(pickBlock(f,[{cx:2,cy:1,cz:1,w:1,h:1,d:1,index:9}],x,y)!==9)throw Error('Picking');
        }
    }""")


def texture_png(rgb, strip=False):
    """Small color swatches. A striped tile lets us verify UV rotation and first-frame selection."""
    def part(tag, raw):
        return struct.pack('>I', len(raw)) + tag + raw + struct.pack('>I', zlib.crc32(tag + raw))

    height = 32 if strip else 16
    rows = [bytes(rgb) * 16] * 16
    if strip:
        rows[:5] = [bytes([250, 0, 250]) * 16] * 5
        rows += [bytes(48)] * 16
    header = struct.pack('>IIBBBBB', 16, height, 8, 2, 0, 0, 0)
    pixels = zlib.compress(b''.join(b'\0' + row for row in rows))
    return b'\x89PNG\r\n\x1a\n' + part(b'IHDR', header) + part(b'IDAT', pixels) + part(b'IEND', b'')


def check_textures(page):
    """Only synthetic textures. Read an actual pixel from each orientation and both renderers."""
    data = io.BytesIO()
    red = texture_png((255, 0, 0))
    with ZipFile(data, 'w') as archive:
        archive.writestr('bedrock/textures/blocks/chain_command_block_front_mipmap.png', red)
        archive.writestr('bedrock/textures/blocks/chain_command_block_back.png', texture_png((0, 0, 255)))
        archive.writestr('bedrock/textures/blocks/chain_command_block_side.png',
                         texture_png((0, 245, 0), strip=True), compress_type=ZIP_DEFLATED)
        archive.writestr('assets/minecraft/textures/block/note_block.png', red, compress_type=ZIP_DEFLATED)
        archive.writestr('textures/blocks/planks_oak.png', red)
        archive.writestr('textures/blocks/stone.png', b'broken')
        archive.writestr('textures/items/iron_block.png', red)
        archive.writestr('../textures/blocks/gold_block.png', red)
    page.evaluate("""async bytes=>{
        const pack=await readPreviewPack([new File([new Uint8Array(bytes)], 'test.zip')]);
        if(pack.tiles.length!==5 || !pack.ids.get('oak_planks'))throw Error('Bad texture mapping');
        for(const api of ['2d','webgl2']){
            const tile=document.createElement('canvas');
            tile.width=tile.height=128;
            const ctx=tile.getContext(api);
            if(!ctx)continue;
            const render=api==='2d'?makeCanvasRenderer(ctx):makeGLRenderer(ctx);
            for(const [facing,dx,dy] of [['east',35,0],['west',-35,0],['south',0,35],['north',0,-35],['up',0,0],['down',0,0]]){
                const block={t:'chain',x:0,y:0,z:0,facing,index:-1};
                const geo=sceneGeometry({blocks:[block],size:[1,1,1]},1,true);
                const cam={yaw:0,pitch:Math.PI/2,zoom:1,panX:0,panY:0};
                const f=cameraFrame(cam,geo,128,128,{x:64,y:64,w:100,h:100});
                render(f,geo,new Set(),true,false,false,pack);
                const pixel=(x,y)=>{
                    if(api==='2d')return ctx.getImageData(64+x,64+y,1,1).data;
                    const p=new Uint8Array(4);
                    ctx.readPixels(64+x,63-y,1,1,ctx.RGBA,ctx.UNSIGNED_BYTE,p);
                    return p;
                };
                const [r,g,b]=pixel(dx,dy);
                const correct=facing==='up'?r>220&&b<40:facing==='down'?b>220&&r<40:
                    r>220&&b>220&&pixel(-dx,-dy)[1]>220;
                if(!correct||g>40)throw Error(api+' '+facing+' '+[r,g,b]);
            }
            if(api==='webgl2'&&ctx.getError()!==ctx.NO_ERROR)throw Error('GL error');
        }
    }""", list(data.getvalue()))
    before = download(page, '.png', '#snapshot')
    page.click('#displayMenu summary')
    with page.expect_file_chooser() as chooser:
        page.click('#loadTextures')
    chooser.value.set_files(dict(name='probe.mcpack', mimeType='application/zip', buffer=data.getvalue()))
    page.wait_for_selector('#resetTextures')
    assert '5' in page.inner_text('#textureStatus')
    page.click('#preferences [data-close]')
    after = download(page, '.png', '#snapshot')
    assert before != after
    drop(page, 'invalid.zip', b'invalid archive')
    page.wait_for_selector('#textureStatus.error', state='attached')
    assert after == download(page, '.png', '#snapshot')
    drop(page, 'noteblock.png', red)
    page.wait_for_function("document.querySelector('#textureStatus').textContent===t('textureReady',{n:1})")
    page.click('#displayMenu summary')
    page.click('#resetTextures')
    assert page.is_hidden('#resetTextures')
    page.click('#preferences [data-close]')
    assert before == download(page, '.png', '#snapshot')


TILE_VERSION = '8f675ac1018d3c170a8cc1027421275c7867ad2b/resource_pack/textures/blocks/'
MIRROR_HOST = 'cdn.jsdelivr.net'
RAW_HOST = 'raw.githubusercontent.com'
TILE_PATHS = {
    MIRROR_HOST: '/gh/Mojang/bedrock-samples@' + TILE_VERSION,
    RAW_HOST: '/Mojang/bedrock-samples/' + TILE_VERSION,
}


def check_online_textures(browser, filename):
    """Exercise the online path without downloading any third-party assets."""
    requests, errors = [], []
    page = offline_page(browser, filename, errors, locale='zh-CN', viewport=dict(width=1200, height=760))
    page.set_default_timeout(12000)
    page.context.set_offline(False)
    page.on('pageerror', lambda e: errors.append(str(e)))
    broken = {'chain_command_block_side.png', 'chain_command_block_front.png', 'chain_command_block_back.png'}
    headers = {'Access-Control-Allow-Origin': '*'}
    mode = 'offline'
    tile = texture_png((15, 220, 90))

    def serve(route):
        req = route.request
        url = urlsplit(req.url)
        if url.hostname not in TILE_PATHS:
            route.abort()
            return
        assert req.method == 'GET' and not url.query and not url.fragment
        assert 'referer' not in req.headers and 'cookie' not in req.headers
        assert url.path.startswith(TILE_PATHS[url.hostname])
        name = url.path.split('/')[-1]
        requests.append(name)
        if mode == 'offline':
            route.abort()
        elif mode == 'partial' and name in broken:
            if name.endswith('back.png'):
                route.abort()
            else:
                route.fulfill(status=404 if name.endswith('side.png') else 200, body=b'bad',
                              content_type='image/png', headers=headers)
        else:
            route.fulfill(body=tile, content_type='image/png', headers=headers)

    def wait_status(key, n=0, total=0):
        page.wait_for_function("""([key,n,total])=>!document.querySelector('#vanillaProgress').hidden &&
            document.querySelector('#vanillaStatus').textContent===t(key,{n,total})""", arg=[key, n, total])

    for host in TILE_PATHS:
        page.route(f'https://{host}/**', serve)
    page.goto(SITE + filename + '?notice=false')
    page.wait_for_selector('#loadingOverlay', state='hidden')
    assert not requests and page.is_checked('#onlineTextures')
    page.select_option('#structureFormat', 'structure', force=True)
    page.click('#generate')
    wait_status('vanillaFailed')
    names = set(requests)
    assert len(names) == 10 and len(requests) == 20
    assert all(requests.count(name) == 2 for name in names)
    assert 'grass_top.png' in names and 'noteblock.png' not in names
    fallback = download(page, '.png', '#snapshot')
    page.click('#displayMenu summary')
    page.uncheck('#onlineTextures')
    assert page.is_hidden('#vanillaProgress')
    assert download(page, '.png', '#snapshot') == fallback
    mode = 'partial'
    start = len(requests)
    page.click('#displayMenu summary')
    page.check('#onlineTextures')
    wait_status('vanillaPartial', 7, 10)
    batch = requests[start:]
    assert set(batch) == names and len(batch) == 13 and all(batch.count(name) == 2 for name in broken)
    assert page.is_visible('#retryTextures')
    partial = download(page, '.png', '#snapshot')
    assert partial != fallback
    mode = 'online'
    page.click('#displayMenu summary')
    page.click('#retryTextures')
    wait_status('vanillaReady', 10)
    assert page.is_hidden('#retryTextures')
    assert len(requests) == start + 16 and set(requests[-3:]) == broken
    vanilla = download(page, '.png', '#snapshot')
    assert vanilla != partial
    # A local override only replaces its matching face. Removing it reuses the online tile.
    drop(page, 'chain_command_block_side.png', texture_png((255, 50, 30)))
    wait_status('vanillaReady', 9)
    assert download(page, '.png', '#snapshot') != vanilla
    page.click('#displayMenu summary')
    page.click('#resetTextures')
    wait_status('vanillaReady', 10)
    assert download(page, '.png', '#snapshot') == vanilla
    assert len(requests) == start + 16
    start = len(requests)
    page.click('#goalRs')
    wait_status('vanillaReady', 12)
    batch = requests[start:]
    assert 'noteblock.png' in batch and 'grass_top.png' not in batch
    assert len(batch) == len(set(batch)) == 11
    count = len(requests)
    page.click('#goalCmd')
    wait_status('vanillaReady', 10)
    assert len(requests) == count
    page.click('#displayMenu summary')
    page.uncheck('#onlineTextures')
    page.reload()
    page.wait_for_selector('#loadingOverlay', state='hidden')
    page.select_option('#structureFormat', 'structure', force=True)
    page.click('#generate')
    page.wait_for_selector('#scene')
    assert not page.is_checked('#onlineTextures')
    assert download(page, '.png', '#snapshot') == fallback
    assert len(requests) == count
    # Re-enabling offline reuses the validated disk cache even after reloading the page.
    page.context.set_offline(True)
    page.wait_for_function('!navigator.onLine')
    page.click('#displayMenu summary')
    page.check('#onlineTextures')
    wait_status('vanillaReady', 10)
    assert len(requests) == count
    assert download(page, '.png', '#snapshot') == vanilla
    page.context.set_offline(False)
    wait_status('vanillaReady', 10)
    assert download(page, '.png', '#snapshot') == vanilla
    assert not errors and len(requests) == count
    page.close()
    print(filename, 'online textures passed (mocked)')


def check_seek(page):
    # Capture a real top-down frame to click the center of an exposed note.
    page.evaluate("""() => {
        const projectFrame = cameraFrame;
        cameraFrame = (camera,geo,...args) => {
            const frame = projectFrame(camera,geo,...args);
            if(camera.pitch === Math.PI/2){
                cameraFrame = projectFrame;
                const note = geo.blocks.find(b=>b.t==='noteblock' && b.tick>5);
                const [x,y] = frame.project(note.x+.5,note.y*(1+geo.separation)+.5,note.z+.5);
                const r = document.getElementById('scene').getBoundingClientRect();
                window.testPoint = {x:x+r.left,y:y+r.top,tick:note.tick};
            }
            return frame;
        };
    }""")
    page.select_option('#camera', 'top')
    point = page.wait_for_function("window.testPoint").json_value()
    page.mouse.move(point['x'], point['y'])
    page.wait_for_selector('#blockTip')
    assert page.is_visible('#hoverFrame')
    assert 'Tick ' + str(point['tick']) in page.inner_text('#blockTip')
    page.mouse.click(point['x'], point['y'])
    page.wait_for_function('previewCurrentTick===window.testPoint.tick && !isPlaying')
    page.select_option('#octaveShift', '1')
    assert page.evaluate('previewCurrentTick===window.testPoint.tick && !isPlaying')
    assert page.is_enabled('#stopBtn')
    page.click('#tabNotes')
    page.wait_for_function("waterfallRafId===null")
    bar = page.locator('#progressBar').bounding_box()
    page.mouse.click(bar['x'] + bar['width'] * .6, bar['y'] + bar['height'] / 2)
    page.wait_for_function("previewCurrentTick>previewSongLength*.5 && waterfallDisplayTick===previewCurrentTick-.5")
    page.click('#stopBtn')
    page.click('#tab3d')


def open_model(browser, filename, fallback, init=None):
    """Observe real rendered frames. The visible layout owns picking, highlighting and follow."""
    errors = []
    page = offline_page(browser, filename, errors, viewport=dict(width=1280, height=840),
                        reduced_motion='reduce', locale='zh-CN')
    if fallback:
        page.add_init_script("""const get=HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext=function(type,...args){
                return type==='webgl2'?null:get.call(this,type,...args);
            };""")
    if init:
        page.add_init_script(init)
    page.goto(SITE + filename + '?notice=false')
    page.wait_for_selector('#loadingOverlay', state='hidden')
    page.evaluate("""() => {
        const observe=(make,name)=>(...args)=>{
            const render=make(...args);
            return (frame,geo,active,...rest)=>{
                render(frame,geo,active,...rest);
                window.drawn={frame,geo,active,name};
                if(isPlaying && window.pauseOnFrame===previewCurrentTick && active.size){
                    window.pauseOnFrame=null;
                    queueMicrotask(()=>document.getElementById('playBtn').click());
                }
                if(isPlaying && previewCurrentTick===11 && active.size)
                    window.playingBlocks=[...active].map(i=>geo.blocks[i].index);
            };
        };
        makeGLRenderer=observe(makeGLRenderer,'WebGL');
        makeCanvasRenderer=observe(makeCanvasRenderer,'Canvas 2D');
        window.pointAt=(type,n)=>{
            const {frame,geo,active}=drawn;
            const b=geo.blocks.find(b=>b.t===type && (type==='chain'?b.index:b.tick)===n);
            if(!b)return null;
            const [x,y]=frame.project(b.x+.5,b.y*(1+geo.separation)+.5,b.z+.5);
            const rect=document.querySelector('#scene').getBoundingClientRect();
            return {x:x+rect.left,y:y+rect.top,lit:active.has(geo.blocks.indexOf(b)),
                    centered:Math.hypot(x-frame.rect.x,y-frame.rect.y)<1};
        };
    }""")
    drop(page, 'mapping.mid', two_instruments())
    page.click('#tab3d')
    page.wait_for_selector('#scene')
    page.select_option('#camera', 'top')
    page.wait_for_function('window.drawn?.frame.normal[1]===1 && pointAt("chain",1)')
    renderer = page.evaluate('drawn.name')
    if fallback:
        assert renderer == 'Canvas 2D'
    elif page.evaluate("!!document.createElement('canvas').getContext('webgl2')"):
        assert renderer == 'WebGL'

    return page, renderer, errors


def check_zero_tick(browser, filename, fallback):
    """Paused at tick zero has a selection. Stopped at the same tick does not."""
    page, renderer, errors = open_model(browser, filename, fallback, """
        const gate=new Promise(resolve=>window.releaseDecoder=resolve);
        const decode=AudioContext.prototype.decodeAudioData;
        AudioContext.prototype.decodeAudioData=function(...args){return gate.then(()=>decode.apply(this,args));};
        const start=AudioBufferSourceNode.prototype.start;
        window.starts=[];
        AudioBufferSourceNode.prototype.start=function(...args){
            start.apply(this,args);
            starts.push(previewCurrentTick);
        };
    """)
    # Inspecting a command must not seek or invalidate a pending audio start.
    page.click('#playBtn')
    page.click('#progressBar')
    assert page.evaluate('previewCurrentTick>0')
    pos = page.evaluate("pointAt('chain',0)")
    page.mouse.click(pos['x'], pos['y'])
    page.wait_for_selector('#blockTip.pinned pre')
    assert page.evaluate('previewCurrentTick>0') and not page.query_selector('#blockTip .tip-seek')
    page.click('#blockTip button.link')
    page.focus('#progressBar')
    page.keyboard.press('Home')
    page.wait_for_function('previewCurrentTick===0')
    assert page.get_attribute('#playBtn', 'aria-busy') == 'true' and page.is_disabled('#playBtn')
    assert page.is_enabled('#stopBtn')
    page.click('#stopBtn')
    page.wait_for_function('!drawn.active.size')
    # Stop must also cancel pending playback with a block inspector pinned.
    page.click('#playBtn')
    page.click('#progressBar')
    assert page.evaluate('previewCurrentTick>0')
    page.mouse.click(pos['x'], pos['y'])
    page.click('#stopBtn')
    page.evaluate('releaseDecoder()')
    page.wait_for_timeout(320)
    page.wait_for_function("getAudioSampleState().status==='ready'")
    assert page.evaluate('!isPlaying && !starts.length && !drawn.active.size')
    assert page.is_hidden('#audioWarning') and page.is_disabled('#stopBtn')

    page.select_option('#speedPreset', '0.25')

    def pause_on(tick, index):
        # Pause after the renderer has drawn the target, before the next game tick.
        page.evaluate('tick=>{window.pauseOnFrame=tick;window.starts=[];}', tick)
        page.click('#playBtn')
        page.wait_for_function('window.pauseOnFrame===null && !isPlaying')
        assert page.evaluate('starts') == [tick]
        page.wait_for_timeout(250)  # Outlast the playing frame's 135 ms flash.
        assert page.evaluate("([t,i])=>previewCurrentTick===t && pointAt('chain',i)?.lit", [tick, index])
        assert page.is_enabled('#stopBtn')

    for tick, index in ((0, 0), (11, 1)):
        if tick:
            page.evaluate('seekToTick(11)')
        pause_on(tick, index)
        page.click('#tabNotes')
        page.click('#tab3d')
        page.evaluate('window.oldGeometry=drawn.geo')
        page.select_option('#octaveShift', '1' if tick == 0 else '0')
        page.wait_for_function("i=>drawn.geo!==oldGeometry && pointAt('chain',i)?.lit", arg=index)
        page.evaluate('window.oldGeometry=drawn.geo')
        fail_once(page, 'studio.prepareView')
        drop(page, 'replacement.mid', pulses(12))
        page.wait_for_function("document.querySelector('.toast.t-error')?.textContent.includes('studio.prepareView')")
        page.evaluate("document.getElementById('toastStack').replaceChildren()")
        page.wait_for_timeout(250)
        assert page.evaluate("""([t,i])=>!isPlaying && previewCurrentTick===t && originalFileName==='mapping'
            && drawn.geo===oldGeometry && pointAt('chain',i)?.lit""", [tick, index])
        assert page.is_enabled('#stopBtn')
        page.click('#playBtn')
        page.wait_for_function('t=>isPlaying && previewCurrentTick>t', arg=tick)
        assert page.evaluate('starts') == [tick, tick]
        page.click('#stopBtn')
        page.wait_for_function('!isPlaying && previewCurrentTick===0 && !drawn.active.size')
        assert page.is_disabled('#stopBtn')

    pause_on(0, 0)
    drop(page, 'mapping.mid', pulses(3))
    page.wait_for_function('currentNotes.length===3')
    page.click('#tab3d')
    page.wait_for_function('drawn.geo!==oldGeometry && !drawn.active.size')
    assert page.evaluate('!isPlaying && previewCurrentTick===0') and page.is_disabled('#stopBtn')
    assert not errors, errors
    page.close()
    print(filename, 'pending block selection and pause at ticks 0 and 11 passed', renderer)


def check_model_snapshot(browser, filename, fallback):
    page, renderer, errors = open_model(browser, filename, fallback)

    def inspect(kind, n):
        pos = page.evaluate('args=>pointAt(...args)', [kind, n])
        page.mouse.move(pos['x'], pos['y'])
        page.wait_for_selector('#blockTip')
        tip = page.inner_text('#blockTip')
        if kind == 'chain':
            assert '#' + str(n + 1) in tip, tip
        else:
            assert 'Tick ' + str(page.evaluate('previewNotes.at(-1).tick')) in tip, tip
        return pos

    def locate(kind, n):
        pos = inspect(kind, n)
        page.mouse.click(pos['x'], pos['y'])
        page.wait_for_selector('#blockTip.pinned')
        if kind == 'chain':
            assert page.inner_text('#blockTip pre') and not page.query_selector('#blockTip .tip-seek')
        page.click('#blockTip button.link')
        # A stale snapshot has no seek button. Use the transport clock, not its block index.
        page.evaluate('seekToTick(previewNotes.at(-1).tick)')
        page.wait_for_function('args=>previewCurrentTick===previewNotes.at(-1).tick && pointAt(...args)?.lit', arg=[kind, n])
        page.click('#displayMenu summary')
        page.check('#follow')
        page.keyboard.press('Escape')
        page.wait_for_function('args=>pointAt(...args)?.centered', arg=[kind, n])

    def play(n):
        page.select_option('#speedPreset', '0.5')
        page.evaluate('window.playingBlocks=null;seekToTick(10)')
        page.click('#playBtn')
        page.wait_for_function('window.playingBlocks')
        assert page.evaluate('playingBlocks') == [n]
        page.click('#playBtn')
        page.evaluate('seekToTick(11)')

    def failed_switch(stage, kind, index):
        page.evaluate('window.oldGeometry=drawn.geo')
        fail_once(page, stage)
        drop(page, 'replacement.mid', pulses(12))
        page.wait_for_function("s=>document.querySelector('.toast.t-error')?.textContent.includes(s)", arg=stage)
        assert page.is_visible('#refreshModel') and page.is_disabled('#snapshot') and page.is_checked('#follow')
        assert page.evaluate("originalFileName==='mapping' && previewCurrentTick===previewNotes.at(-1).tick && drawn.geo===oldGeometry")
        assert inspect(kind, index)['lit']
        page.evaluate("document.getElementById('toastStack').replaceChildren()")

    assert page.evaluate('lastChainCmds.map(c=>c.ticks)') == [[0], [11]]
    inspect('chain', 1)
    page.click('#displayMenu summary')
    page.uncheck('#autoRefresh')
    page.keyboard.press('Escape')
    page.click('input[name=soundMode][value=harp]')
    page.wait_for_selector('#refreshModel')
    assert page.is_disabled('#snapshot') and page.evaluate('lastChainCmds.map(c=>c.ticks)') == [[0, 11]]
    locate('chain', 1)
    play(1)
    # Pause in the same task as an active tick. An old 135 ms flash timer
    # must not clear the paused selection, with or without import rollback.
    page.evaluate('seekToTick(1)')
    page.click('#playBtn')
    page.wait_for_function('isPlaying')
    page.evaluate('''() => {
        seekToTick(11);
        document.getElementById('playBtn').click();
    }''')
    page.wait_for_function("!isPlaying && previewCurrentTick===11 && pointAt('chain',1)?.lit")
    page.wait_for_timeout(250)
    assert page.evaluate("pointAt('chain',1)?.lit && pointAt('chain',1).centered")
    failed_switch('studio.prepareView', 'chain', 1)
    # The merged first command must now own both ticks. At tick 1 its next target is 11.
    page.click('#refreshModel')
    page.wait_for_function("!pointAt('chain',1) && pointAt('chain',0)?.lit")
    assert page.is_enabled('#snapshot') and page.is_hidden('#refreshModel')
    assert page.is_checked('#follow'), 'refresh dropped the active follow mode'
    page.wait_for_function("pointAt('chain',0)?.centered")
    page.click('#fit')
    page.wait_for_function("!pointAt('chain',0).centered")
    page.evaluate('seekToTick(1)')
    locate('chain', 0)
    play(0)
    page.click('#fit')
    page.click('input[name=soundMode][value=multi]')
    page.click('#displayMenu summary')
    page.check('#autoRefresh')
    page.keyboard.press('Escape')
    page.wait_for_function("pointAt('chain',1)?.lit && !pointAt('chain',0).lit")
    # Filtering an old vertical model rebuilds the visible geometry from its original mapping.
    page.select_option('#cmdLayout', 'vertical')
    page.click('#displayMenu summary')
    page.uncheck('#autoRefresh')
    page.keyboard.press('Escape')
    page.click('input[name=soundMode][value=harp]')
    page.click('#displayMenu summary')
    page.select_option('#sliceLayer', '2')
    page.wait_for_function("!pointAt('chain',1) && pointAt('chain',0)")
    assert page.evaluate('!drawn.geo.ticks.has(11) && !drawn.active.size')
    page.select_option('#sliceLayer', 'all')
    page.wait_for_function("pointAt('chain',1)?.lit && !pointAt('chain',0).lit")
    page.keyboard.press('Escape')
    # Redstone carries ticks on the blocks. Re-filtering the stale geometry must preserve them.
    page.click('#goalRs')
    page.wait_for_function("pointAt('noteblock',11)")
    page.click('#displayMenu summary')
    page.uncheck('#autoRefresh')
    page.keyboard.press('Escape')
    page.select_option('#rsStyle', 'nbs')
    page.wait_for_selector('#refreshModel')
    page.click('#displayMenu summary')
    page.uncheck('#showSupports')
    page.keyboard.press('Escape')
    page.evaluate('seekToTick(1)')
    locate('noteblock', 11)
    failed_switch('initWaterfall', 'noteblock', 11)
    page.evaluate('window.oldGeometry=drawn.geo')
    page.click('#refreshModel')
    page.wait_for_function("drawn.geo!==oldGeometry && pointAt('noteblock',11)?.lit")
    assert page.is_checked('#follow')
    page.wait_for_function("pointAt('noteblock',11)?.centered")
    assert not errors, errors
    page.close()
    print(filename, 'manual refresh picking, highlighting and follow passed', renderer)


def check_playback(page):
    """Observe the camera used for actual frames, then follow the transport across tabs."""
    page.evaluate("""() => {
        const project=cameraFrame;
        cameraFrame=(cam,...args)=>{window.testCam=cam;return project(cam,...args);};
        window.endCapture=()=>{cameraFrame=project;delete window.testCam;};
    }""")
    page.select_option('#camera', 'top')
    page.wait_for_function('window.testCam?.pitch===Math.PI/2')
    page.focus('#scene')
    page.keyboard.press('ArrowDown')
    assert page.input_value('#camera') == 'iso'
    page.keyboard.press('Shift+ArrowRight')
    page.keyboard.press('=')
    page.wait_for_function('testCam.zoom>1 && testCam.panX>0')
    page.keyboard.press('f')
    page.wait_for_function('testCam.zoom===1 && testCam.panX===0')
    page.select_option('#camera', 'top')
    page.click('#displayMenu summary')
    page.check('#follow')
    page.keyboard.press('Escape')
    page.wait_for_function('Math.abs(testCam.panX)+Math.abs(testCam.panY)>5')
    initial = page.evaluate('[testCam.panX,testCam.panY]')
    page.focus('#scene')
    page.keyboard.press('Space')
    page.wait_for_function("""([x,y])=>isPlaying && previewCurrentTick>5 &&
        Math.hypot(testCam.panX-x,testCam.panY-y)>5""", arg=initial)
    page.keyboard.press('Space')
    assert page.evaluate("!isPlaying && !previewTimer && document.querySelector('#playBtn').getAttribute('aria-label')===t('29ab')")
    tick = page.evaluate('previewCurrentTick')
    assert int(page.get_attribute('#progressBar', 'aria-valuenow')) == tick
    page.click('#tabNotes')
    page.wait_for_function('waterfallDisplayTick===previewCurrentTick-.5')
    assert page.is_visible('#waterfallCanvas') and page.evaluate('previewCurrentTick') == tick
    page.press('#progressBar', 'End')
    assert page.evaluate('previewCurrentTick===previewSongLength-1 && !isPlaying')
    page.keyboard.press('Home')
    page.keyboard.press('ArrowRight')
    assert page.evaluate('previewCurrentTick===Math.round(1000/previewTimePerTick)')
    page.click('#playBtn')
    page.wait_for_function('isPlaying && waterfallRafId && previewCurrentTick>21 && waterfallDisplayTick>21')
    page.click('#playBtn')
    page.wait_for_function('!isPlaying && !waterfallRafId')
    assert page.evaluate('previewCurrentTick>21 && waterfallDisplayTick===previewCurrentTick-.5')
    page.click('#stopBtn')
    page.click('#tab3d')
    page.click('#fit')
    assert not page.is_checked('#follow')
    assert page.evaluate('previewCurrentTick===0 && !isPlaying')
    page.evaluate('endCapture()')


def check_chunks(page):
    # Observe the actual world serializer just before compression.
    result = page.evaluate("""async()=>{
        const sub=mcwBuildSubChunk,table=mcwBuildSSTable,cmds=lastChainCmds;
        const layout=document.getElementById('cmdLayout'),previous=layout.value;
        const columns=[],counts=[];
        try{
            layout.value='horizontal';
            lastChainCmds=Array.from({length:37},()=>cmds[0]);
            mcwBuildSubChunk=(palette,blocks,y)=>{
                if(blocks.some(b=>[b.x,b.y,b.z].some(v=>v<0||v>15)))throw Error('Out of chunk');
                counts.push(blocks.length-1024);
                return sub(palette,blocks,y);
            };
            mcwBuildSSTable=entries=>{
                for(const {key} of entries)if(key.length===10&&key[8]===47){
                    const view=new DataView(key.buffer,key.byteOffset,key.length);
                    if(view.getInt32(0,true)===0)columns.push(view.getInt32(4,true));
                }
                throw Error('captured');
            };
            await exportMcWorld();
        }catch(e){if(e.message!=='captured')throw e;}
        finally{mcwBuildSubChunk=sub;mcwBuildSSTable=table;lastChainCmds=cmds;layout.value=previous;}
        return [columns,counts.sort((a,b)=>a-b)];
    }""")
    assert result == [[0, 1, 2], [2, 7, 16, 16]], result


def check_announcements(page, url):
    """Serve only local fixtures. Verify the home card and the archive use the same feed."""
    path = 'https://api.c.zero0.asia/api/announcements?*'
    offsets = []
    latest = dict(date='2026.12.26', title='发布记录', items=[
        dict(html='<b>保留格式</b> <a href="https://example.org/docs" onclick="alert()">说明</a>'),
        dict(html='<a href="javascript:alert(1)">无效地址</a><script>window.unexpected=1</script>'),
        dict(html='提示', highlight=True),
    ] + [dict(html='长文本' * 20) for _ in range(8)])
    archive = [latest] + [dict(title=f'记录 {n}', items=[]) for n in range(1, 7)]

    def serve(route):
        params = parse_qs(urlsplit(route.request.url).query)
        first, limit = (int(params[key][0]) for key in ('offset', 'limit'))
        assert route.request.method == 'GET' and limit == 5
        offsets.append(first)
        if first and offsets.count(first) == 1:
            route.abort()
            return
        data = dict(items=archive[first:first + limit], total=len(archive), subtitle='历史记录',
                    hasMore=first + limit < len(archive))
        route.fulfill(json=dict(ok=True, data=data), headers={'Access-Control-Allow-Origin': '*'})

    # The initial request was deliberately blocked. Retrying must not reload the page.
    page.wait_for_function("annError && !annLoading")
    assert page.is_visible('#homeNews') and page.is_hidden('#updateModal')
    assert page.is_enabled('#chooseFile') and page.is_enabled('#generate')
    page.route(path, serve)
    page.click('#homeNewsAction')
    page.wait_for_selector('#homeHeadline')
    assert page.inner_text('#homeDate') == latest['date']
    assert page.inner_text('#homeHeadline') == latest['title']
    assert page.inner_text('#homeBody b') == '保留格式'
    assert page.inner_text('#homeBody .ann-hl') == '提示'
    assert '记录 1' not in page.inner_text('#homeNews')
    assert page.locator('#homeBody a').count() == 1
    assert page.locator('#homeBody a').get_attribute('href') == 'https://example.org/docs'
    assert page.locator('#homeBody script, #homeBody [onclick], #annList script').count() == 0
    assert page.evaluate('!window.unexpected')
    page.set_viewport_size(dict(width=320, height=568))
    assert page.locator('#homeFeed').evaluate('e=>e.clientHeight>0 && e.scrollHeight>e.clientHeight')
    assert page.locator('#homeNewsAction').evaluate("""e=>{
        const r=e.getBoundingClientRect();
        return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===e;
    }""")
    page.click('#homeNewsAction')
    assert page.is_visible('#updateModal') and page.locator('#annList article').count() == 5
    page.click('#annMoreBtn')
    page.wait_for_function('annError && !annLoading')
    assert page.locator('#annList article').count() == 5
    page.click('#annMoreBtn')
    page.wait_for_function('annOffset===7 && !annLoading')
    assert page.is_hidden('#annMoreBtn') and page.locator('#annList article').count() == 7
    page.click('#updateModal [data-close]')
    page.wait_for_selector('#updateModal', state='hidden')
    page.set_viewport_size(dict(width=1280, height=800))
    drop(page, 'home.mid', fixture(12))
    page.wait_for_selector('#homeNews', state='hidden')
    assert page.is_visible('#scene') and page.is_visible('#cameraTools')
    assert page.evaluate('window.sceneInitialized')
    assert page.is_hidden('#outputBox') and page.locator('#chainList article').count() == 0
    assert page.get_attribute('#tab3d', 'aria-selected') == 'true'
    page.click('#news')
    assert page.locator('#annList article').count() == 7
    page.click('#modalCloseBtn')
    assert page.evaluate("originalFileName==='home' && currentNotes.length===12")
    page.goto(url + '?notice=false')
    page.wait_for_selector('#loadingOverlay', state='hidden')
    assert page.is_hidden('#homeNews') and page.is_hidden('#news')
    assert offsets == [0, 5, 5], offsets
    page.goto(url)
    page.wait_for_selector('#homeHeadline')
    assert offsets == [0, 5, 5, 0] and page.is_hidden('#updateModal')
    page.unroute(path, serve)


def check_commands(page):
    """The command mode keeps setup, placement and playback tied to the active score."""
    assert page.is_visible('#scene') and page.locator('#views button').first.get_attribute('id') == 'tab3d'
    assert page.is_hidden('#outputBox') and page.is_enabled('#exportBtn')
    download(page, '.mcstructure')
    page.focus('#tab3d')
    page.keyboard.press('ArrowRight')
    assert page.get_attribute('#tabCode', 'aria-selected') == 'true'
    assert page.is_visible('#outputBox') and page.is_visible('#scoreboardName')
    assert page.is_hidden('#cameraTools') and page.is_hidden('#rsControl')
    assert page.is_hidden('#wavRateRow') and page.is_visible('#enableVelocity')
    assert page.is_visible('#customMode') and page.is_visible('#enableSnap')
    assert page.evaluate('lastChainCmds.length===document.querySelectorAll("#chainList article").length')
    page.evaluate("""() => {
        Object.defineProperty(navigator,'clipboard',{configurable:true,
            value:{writeText:async text=>{window.testCopy=text;}}});
    }""")
    page.click('[data-copy=chatAddObj]')
    assert page.evaluate("testCopy===document.getElementById('chatAddObj').textContent")
    page.click('#copyCycle')
    assert page.evaluate("testCopy===getScoreboardCommands().cycleCmd")
    page.fill('#findCommand', '#2')
    page.wait_for_function('document.querySelectorAll("#chainList article").length===1')
    page.click('#cmd-block-1 .copy-btn')
    assert page.evaluate('testCopy===lastChainCmds[1].cmd')
    for i in (0, 1):
        page.locator('#cmd-block-1 [data-seek]').nth(i).click()
        assert page.evaluate('i=>previewCurrentTick===lastChainCmds[1].ticks[i]', arg=i)
    page.click('#copyAll')
    assert page.evaluate(r"testCopy===lastChainCmds.map(c=>c.cmd).join('\n\n')")
    page.fill('#findCommand', 'no such command')
    page.wait_for_selector('#noCommands')
    page.fill('#findCommand', '')
    page.wait_for_function('document.querySelectorAll("#chainList article").length===lastChainCmds.length')
    page.click('#tabImport')
    assert page.is_visible('#manualImport') and page.is_hidden('#outputBox')
    page.focus('#importCanvas')
    assert page.evaluate("""document.activeElement.id==='importCanvas' && !document.querySelector('.studio').inert &&
        importCanvas.getAttribute('aria-label')===t('61ac')+lastChainCmds[0].seq && lastChainCmds[0].seq===1""")
    # A denied write and a failed legacy fallback must leave the same command ready to retry.
    page.evaluate("""() => {
        window.originalWrite=navigator.clipboard.writeText;
        navigator.clipboard.writeText=async()=>{throw Error('denied');};
        document.execCommand=()=>false;
    }""")
    page.keyboard.press('Enter')
    page.wait_for_selector('.toast.t-error')
    assert page.evaluate("importSeq===0 && !importCopiedSet.size && document.activeElement===importCanvas")
    page.evaluate("""() => {
        document.getElementById('toastStack').replaceChildren();
        document.execCommand=op=>op==='copy' && !!(window.testCopy=document.activeElement.value);
    }""")
    page.keyboard.press('Space')
    assert page.evaluate("importSeq===1 && importCopiedSet.has(0) && testCopy===lastChainCmds[0].cmd && !isPlaying")
    page.evaluate("navigator.clipboard.writeText=originalWrite;delete document.execCommand")
    page.click('#importPrevBtn')
    page.click('#importNextBtn')
    assert page.evaluate("importSeq===1 && importCanvas.getAttribute('aria-label')===t('61ac')+2")
    page.click('#importCanvas')
    assert page.evaluate('importCopiedSet.has(1) && testCopy===lastChainCmds[1].cmd')
    page.click('#tabCode')
    assert page.is_hidden('#manualImport') and page.is_visible('#outputBox')
    # A language change must not regenerate the score, restart playback or dirty the model.
    page.click('#tab3d')
    page.click('#displayMenu summary')
    page.uncheck('#autoRefresh')
    page.keyboard.press('Escape')
    page.click('#playBtn')
    page.wait_for_function('isPlaying && previewCurrentTick>0')
    page.evaluate('window.priorChain=lastChainCmds;window.priorStart=playbackStartTime')
    page.click('#prefs')
    page.select_option('#langSelect', 'en')
    page.click('#preferences [data-close]')
    assert page.evaluate("""isPlaying && playbackStartTime===priorStart && lastChainCmds===priorChain &&
        importCopiedSet.has(1) && importSeq===2 && document.querySelector('#playBtn').getAttribute('aria-label')===t('44f9')""")
    assert page.is_enabled('#snapshot') and page.is_hidden('#refreshModel')
    assert 'blocks' in page.inner_text('#blockCount') and page.text_content('#sliceLayer option:first-child') == 'All layers'
    page.click('#stopBtn')
    page.click('#displayMenu summary')
    page.check('#autoRefresh')
    page.keyboard.press('Escape')
    page.click('#tabCode')
    assert 'Chain commands' in page.inner_text('#chainCount')
    page.click('#prefs')
    page.select_option('#langSelect', 'zh-CN')
    page.click('#preferences [data-close]')
    assert '连锁指令' in page.inner_text('#chainCount')
    page.check('#customMode input')
    page.fill('#customSoundInput', 'note.pling')
    page.locator('#customSoundInput').blur()
    assert 'note.pling' in page.text_content('#chainList')
    page.click('#goalMedia')
    assert page.is_hidden('#customMode') and page.is_hidden('#enableVelocity')
    assert page.is_visible('#mediaFormat') and page.is_hidden('#targetPlatform')
    assert page.locator('#chainList article').count() == 0
    page.click('#goalCmd')
    assert page.is_checked('#customMode input')
    page.check('[name=soundMode][value=multi]')
    if page.is_enabled('#stopBtn'):
        page.click('#stopBtn')


def check_controls(page):
    """Exercise the timeline, manual preview, JSON round trip and tab-local history."""
    page.click('#playMenu summary')
    page.fill('#seekTick', '5')
    page.press('#seekTick', 'Enter')
    assert page.evaluate('previewCurrentTick===5')
    page.click('#step')
    assert page.evaluate('previewCurrentTick===6 && !isPlaying')
    page.select_option('#jumpTo', 'next')
    assert page.evaluate('previewCurrentTick===currentNotes.find(n=>n.tick>6).tick')
    page.select_option('#jumpTo', 'prev')
    assert page.evaluate('previewCurrentTick===currentNotes.filter(n=>n.tick<=6).at(-1).tick')
    page.select_option('#speedPreset', '1.5')
    assert float(page.input_value('#previewSpeed')) == 1.5
    page.select_option('#speedPreset', '1')
    page.click('#stopBtn')
    page.click('#displayMenu summary')
    page.uncheck('#autoRefresh')
    page.keyboard.press('Escape')
    page.select_option('#rsRowLen', '64')
    assert page.get_attribute('#previewStatus', 'data-tone') == 'warn'
    assert page.is_disabled('#snapshot')
    page.click('#prefs')
    page.select_option('#langSelect', 'ja')
    assert page.text_content('#previewStatus') == page.evaluate("t('stale')")
    assert page.is_disabled('#snapshot') and page.is_visible('#refreshModel')
    page.select_option('#langSelect', 'zh-CN')
    page.click('#preferences [data-close]')
    page.keyboard.press('Control+Enter')
    assert page.get_attribute('#previewStatus', 'data-tone') == 'ok'
    assert page.is_enabled('#snapshot')
    page.click('#displayMenu summary')
    page.check('#autoRefresh')
    page.keyboard.press('Escape')
    page.select_option('#rsRowLen', 'auto')
    page.click('#prefs')
    page.click('#advancedPane summary')
    raw = download(page, '.json', '#saveConfig')
    saved = json.loads(raw)
    assert saved['schema'] == 'cb-noteblock/1' and b'probe' not in raw
    assert json.loads(page.input_value('#configEditor')) == saved
    for invalid in ('{', json.dumps(dict(saved, explode=-10, rsRowLen='32')),
                    json.dumps(dict(saved, targetPlatform='java', soundMode='custom'))):
        page.fill('#configEditor', invalid)
        page.click('#applyConfig')
        assert page.is_visible('#configMessage.error')
        assert page.input_value('#rsRowLen') == 'auto'
    page.click('#resetConfig')
    assert json.loads(page.input_value('#configEditor')) == saved
    legacy = {k: v for k, v in saved.items() if k not in ('mediaFormat', 'wavSampleRate')}
    page.fill('#configEditor', json.dumps(legacy))
    page.click('#applyConfig')
    assert json.loads(page.input_value('#configEditor')) == dict(legacy, mediaFormat='wav', wavSampleRate=48000)
    changed = dict(saved, buildMode='cmd', targetPlatform='java', scoreboardName='time2',
                   softLight=False, gridToggle=True, explode=2, previewSpeed=1.35)
    page.fill('#configEditor', json.dumps(changed))
    page.click('#applyConfig')
    assert json.loads(page.input_value('#configEditor')) == changed
    assert page.input_value('#speedPreset') == '1.35' and page.is_checked('#gridToggle')
    assert page.is_disabled('input[name=soundMode][value=custom]')
    assert page.locator('#structureFormat [value=world]').is_disabled()
    page.click('#preferences [data-close]')
    assert 'time2' in page.text_content('#cycleCmd')
    page.fill('#scoreboardName', saved['scoreboardName'])
    page.locator('#scoreboardName').blur()
    assert 'time2' not in page.text_content('#cycleCmd')
    page.click('#prefs')
    page.click('#advancedPane summary')
    page.set_input_files('#configInput', dict(name='settings.json', mimeType='application/json', buffer=raw))
    page.wait_for_function("document.getElementById('goalRs').checked")
    assert page.is_enabled('#structureFormat') and page.is_hidden('#customMode')
    assert json.loads(page.input_value('#configEditor')) == saved
    page.click('#preferences [data-close]')
    drop(page, 'second.mid', fixture(5))
    page.wait_for_function('currentNotes.length===5')
    page.select_option('#recentSongs', label='probe.mid')
    page.wait_for_function("currentNotes.length===36 && originalFileName==='probe'")


def upload_bytes(page):
    """Only the normalized title goes into the CBND body; rights travel in the query."""
    return bytes(page.evaluate("""() => {
        const draft=apiReadUploadDraft();
        return Array.from(apiBuildCBNDBytes({songName:apiUploadTitle(draft.name)}));
    }"""))


def check_upload(browser, filename):
    """Capture real fetch requests in an offline context, including the binary and encoded source."""
    errors, checks, posts, held = [], [], [], []
    pending_quota = []
    rights = dict(sourceRequiredFor=[2, 4], sourceMaxLen=64)
    reject = True
    duplicate = False

    def serve(route, url):
        req = route.request
        params = parse_qs(url.query, keep_blank_values=True)
        if url.path == '/api/health':
            route.fulfill(json=dict(ok=True, count=1), headers=CORS)
        elif url.path == '/api/upload/quota':
            if rights is None:
                pending_quota.append(route)
            else:
                route.fulfill(json=dict(ok=True, data=dict(rights=rights, cbndVersions=[1])), headers=CORS)
        elif url.path == '/api/upload/check':
            checks.append((req.method, params))
            if duplicate:
                held.append(route)
            else:
                route.fulfill(json=dict(ok=True, exists=False), headers=CORS)
        elif url.path == '/api/upload' and req.method == 'POST':
            posts.append((params, req.headers, req.post_data_buffer))
            if reject:
                route.fulfill(status=429, json=dict(ok=False, error=dict(code='QUOTA_EXCEEDED')), headers=CORS)
            elif params.get('sourceType') == ['4']:
                route.fulfill(json=dict(ok=True, name='Published <b>test</b>',
                                        quota=dict(remaining='<b>1</b>', maxPerHour=2)), headers=CORS)
            else:
                route.fulfill(json=dict(ok=True, status='pending', id=709), headers=CORS)
        else:
            route.abort()

    page = offline_page(browser, filename, errors, serve, locale='zh-CN', viewport=dict(width=1280, height=800))
    page.goto(SITE + filename + '?notice=false')
    page.wait_for_function('apiOnline===true && !navigator.onLine')
    with page.expect_file_chooser() as chooser:
        page.click('#chooseFile')
    chooser.value.set_files(dict(name='trial.midi', mimeType='audio/midi', buffer=fixture()))
    page.wait_for_selector('#playMenu + #shareBtn[aria-haspopup=dialog]')
    page.wait_for_function("document.querySelector('#apiUploadSource').maxLength===64")
    local = bytes(page.evaluate('Array.from(apiBuildCBNDBytes())'))
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    source, kind, license_type = '#apiUploadSource', '#apiUploadSourceType', '#apiUploadLicenseType'
    assert page.input_value('#apiUploadName') == 'trial'
    name = '测试 + & #1'
    page.fill('#apiUploadName', name)
    assert page.is_hidden(source) and page.is_disabled(source)

    def invalid(key):
        page.click('#apiUploadBtn')
        assert page.text_content('#apiUploadStatus') == page.evaluate('key=>t(key,{n:64})', key)
        assert not checks and not posts

    invalid('1ea4')
    page.select_option(kind, '2')
    invalid('a56a')
    page.select_option(license_type, '3')
    for value in ('2', '4'):
        page.select_option(kind, value)
        assert page.is_visible(source) and page.is_enabled(source)
        assert page.locator(source).evaluate('e=>e.required')
        page.fill(source, '   ')
        invalid('4620')
    # Programmatic values can exceed maxlength, for example when a late quota response lowers it.
    for value in ('4', '3'):
        page.select_option(kind, value)
        assert not page.text_content('#apiUploadStatus')
        page.locator(source).evaluate("e=>e.value='a'.repeat(65)")
        invalid('sourceLimit')
        assert '64' in page.inner_text('#apiUploadStatus')
    credit = '原作者 & studio + 50% #1 / ?ref=测试'
    page.fill(source, '  ' + credit + '  ')
    for value in ('2', '1', '', '4', '3'):
        page.select_option(kind, value)
        assert page.is_visible(source) == page.is_enabled(source) == bool(value)
        assert page.locator(source).evaluate('e=>e.required') == (value in ('2', '4'))
        assert page.input_value(source).strip() == credit
    page.click('#uploadDialog [data-close]')
    page.click('#prefs')
    page.select_option('#langSelect', 'en')
    page.click('#preferences [data-close]')
    page.set_viewport_size(dict(width=320, height=568))
    page.wait_for_selector('.workspace.collapsed')
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    assert page.input_value(source).strip() == credit
    assert page.inner_text('#apiSourceRule') == 'Optional'
    assert page.locator('#uploadDialog').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
    page.set_viewport_size(dict(width=568, height=320))
    assert page.locator('#uploadDialog').evaluate('e=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight<=e.clientHeight+1')
    assert page.input_value(source).strip() == credit
    page.set_viewport_size(dict(width=320, height=568))
    page.click('#apiUploadBtn')
    page.wait_for_function("document.querySelector('#apiUploadStatus').textContent.includes(t('153b'))")
    assert page.input_value(source).strip() == credit and page.input_value(kind) == '3'
    assert len(checks) == len(posts) == 1
    reject = False
    for value, text in (('3', credit), ('1', ''), ('3', '   '), ('1', credit), ('2', credit), ('4', credit)):
        page.select_option(kind, value)
        page.select_option(license_type, '3')
        assert page.inner_text('#apiSourceRule') == ('Required' if value in ('2', '4') else 'Optional')
        page.fill(source, text)
        sample = upload_bytes(page)
        assert sample.startswith(b'CBND\x02') and sample != local
        digest = hashlib.sha256(sample).hexdigest()
        count = len(posts)
        page.click('#apiUploadBtn')
        page.wait_for_selector(source, state='hidden')
        if value == '4':
            message = page.inner_text('#apiUploadStatus')
            assert 'Published <b>test</b>' in message and '<b>1</b>/2' in message
            assert not page.locator('#apiUploadStatus b').count()
        else:
            assert '709' in page.inner_text('#apiUploadStatus')
        assert page.input_value(source) == page.input_value(kind) == page.input_value(license_type) == ''
        assert len(checks) == len(posts) == count + 1 and checks[-1] == ('GET', {'sha256': [digest]})
        params, headers, body = posts[-1]
        expected = dict(name=[name + '.cbnd'], sourceType=[value], licenseType=['3'])
        if text.strip():
            expected['source'] = [text.strip()]
        assert params == expected, params
        assert headers['content-type'] == 'application/octet-stream' and headers['x-content-sha256'] == digest
        assert body == sample
    assert posts[0][0] == posts[1][0]
    # Hold the quota response until after selecting a type. The default rules may change.
    rights = None
    page.set_viewport_size(dict(width=1280, height=800))
    page.reload()
    page.wait_for_selector('#loadingOverlay', state='hidden')
    with page.expect_request('**/api/upload/quota'):
        drop(page, 'policy.mid', fixture())
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    page.select_option(kind, '1')
    page.select_option(license_type, '3')
    assert page.is_disabled('#apiUploadBtn') and page.inner_text('#apiSourceRule') == page.evaluate("t('2e7e')")
    page.fill(source, credit)
    policy = dict(sourceRequiredFor=[1, 3], sourceMaxLen=36)
    pending_quota.pop().fulfill(json=dict(ok=True, data=dict(rights=policy)), headers=CORS)
    page.wait_for_function("document.querySelector('#apiUploadSource').maxLength===36")
    assert page.is_enabled('#apiUploadBtn') and page.input_value(source) == credit
    assert page.inner_text('#apiSourceRule') == 'Required'
    assert page.get_attribute(source, 'placeholder') == page.evaluate("t('af7b')")
    page.fill(source, '')
    count = len(posts)
    page.click('#apiUploadBtn')
    assert page.text_content('#apiUploadStatus') == page.evaluate("t('sourceNeeded')")
    assert len(checks) == len(posts) == count
    page.select_option(kind, '2')
    assert page.inner_text('#apiSourceRule') == 'Optional'
    # While a precheck is in flight, a second click must not start another submission.
    duplicate = True
    with page.expect_request('**/api/upload/check?*'):
        page.dblclick('#apiUploadBtn')
    assert page.is_disabled('#apiUploadBtn') and len(held) == 1
    held[0].fulfill(json=dict(ok=True, exists=True, where='review'), headers=CORS)
    page.wait_for_function("document.querySelector('#apiUploadStatus').textContent===t('0288')")
    assert page.is_enabled('#apiUploadBtn') and len(posts) == count and len(checks) == count + 1
    # A failed quota request must release the form and restore the upstream defaults.
    page.reload()
    page.wait_for_selector('#loadingOverlay', state='hidden')
    with page.expect_request('**/api/upload/quota'):
        drop(page, 'fallback.mid', fixture())
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    page.select_option(kind, '2')
    page.select_option(license_type, '3')
    page.click('#uploadDialog [data-close]')
    drop(page, 'replacement.mid', fixture(8))
    page.wait_for_function("originalFileName==='replacement'")
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    assert upload_fields(page) == ['replacement', '', '', '']
    assert page.is_disabled('#apiUploadBtn') and len(pending_quota) == 1
    page.select_option(kind, '2')
    page.select_option(license_type, '3')
    pending_quota.pop().fulfill(status=503, json=dict(ok=False), headers=CORS)
    page.wait_for_function("!document.querySelector('#apiUploadBtn').disabled")
    assert page.inner_text('#apiSourceRule') == 'Required'
    assert page.get_attribute(source, 'maxlength') == '200'
    page.click('#apiUploadBtn')
    assert page.text_content('#apiUploadStatus') == page.evaluate("t('4620')")
    page.select_option(kind, '1')
    assert page.inner_text('#apiSourceRule') == 'Optional' and len(posts) == count and len(checks) == count + 1
    assert not errors, errors
    page.close()
    print(filename, 'upload validation and requests passed (mocked)')


def upload_fields(page):
    return page.evaluate("""() => ['Name','SourceType','LicenseType','Source'].map(
        key=>document.getElementById('apiUpload'+key).value)""")


def fill_draft(page, title):
    page.fill('#apiUploadName', 'Title-' + title)
    page.select_option('#apiUploadSourceType', '2')
    page.select_option('#apiUploadLicenseType', '3')
    page.fill('#apiUploadSource', 'credit-' + title)
    return ['Title-' + title, '2', '3', 'credit-' + title]


class UploadSession:
    """Hold a specific fetch and observe completion of the real click handler without sleeping."""

    def __init__(self, browser, filename, *, initial=True):
        self.errors, self.checks, self.posts = [], [], []
        self.hold = self.pending = None
        self.check_reply = (200, dict(ok=True, exists=False))
        self.page = offline_page(browser, filename, self.errors, self.serve, locale='zh-CN',
                                 viewport=dict(width=1280, height=800))
        self.page.add_init_script("""window.addEventListener('DOMContentLoaded',()=>{
            const submit=apiUploadCurrentSong;
            window.uploadTasks=[];
            apiUploadCurrentSong=(...args)=>{
                const id=uploadTasks.push(false)-1;
                return submit(...args).finally(()=>{uploadTasks[id]=true;});
            };
        })""")
        self.page.goto(SITE + filename + '?notice=false')
        self.page.wait_for_function('apiOnline===true && !navigator.onLine')
        if initial:
            self.load('A.mid', 6)

    def serve(self, route, url):
        req = route.request
        if url.path == '/api/health':
            route.fulfill(json=dict(ok=True, count=1), headers=CORS)
            return
        if url.path == '/api/upload/quota':
            route.fulfill(json=dict(ok=True, data={}), headers=CORS)
            return
        if url.path == '/api/upload/check' and req.method == 'GET':
            self.checks.append(parse_qs(url.query))
            stage, reply = 'check', self.check_reply
        elif url.path == '/api/upload' and req.method == 'POST':
            self.posts.append((parse_qs(url.query), req.post_data_buffer))
            stage, reply = 'post', (200, dict(ok=True, status='pending', id=9876))
        else:
            route.abort()
            return
        if stage == self.hold:
            self.hold, self.pending = None, route
            self.page.evaluate('window.heldRequest=true')
        elif isinstance(reply[1], str):
            route.fulfill(status=reply[0], body=reply[1], headers=CORS)
        else:
            route.fulfill(status=reply[0], json=reply[1], headers=CORS)

    def load(self, name, count, drag=False):
        page = self.page
        if page.is_visible('#uploadDialog'):
            page.click('#uploadDialog [data-close]')
        if drag:
            drop(page, name, fixture(count))
        else:
            page.set_input_files('#fileInput', dict(name=name, mimeType='audio/midi', buffer=fixture(count)))
        page.wait_for_function('n=>currentNotes.length===n', arg=count)
        page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
        page.wait_for_function('apiRightsLoaded')

    def submit(self, hold=None):
        page = self.page
        task = page.evaluate('window.heldRequest=false;uploadTasks.length')
        assert page.is_enabled('#apiUploadBtn'), 'another score still owns the submit button'
        self.hold = hold
        page.click('#apiUploadBtn')
        if hold:
            page.wait_for_function('window.heldRequest')
            route, self.pending = self.pending, None
            return task, route
        self.wait(task)

    def wait(self, task):
        self.page.wait_for_function('i=>uploadTasks[i]', arg=task)
        assert not self.errors, self.errors

    def close(self):
        assert not self.errors, self.errors
        self.page.close()


def text_commands(page):
    with page.expect_download() as result:
        page.click('#exportBtn')
    lines = result.value.path().read_text().splitlines()
    return result.value.suggested_filename, [line for line in lines if line.startswith('execute ')]


def check_large_import(browser, filename):
    """The filename, playback, Java export and subsequent local upload must all switch to B."""
    session = UploadSession(browser, filename, initial=False)
    page = session.page
    page.set_input_files('#fileInput', dict(name='A.mid', mimeType='audio/midi', buffer=pulses(4)))
    page.wait_for_function('currentNotes.length===4')
    page.click('#goalCmd')
    page.select_option('#targetPlatform', 'java')
    page.select_option('#structureFormat', 'text')
    name, lines = text_commands(page)
    assert name == 'A.txt' and len(lines) == 1 and 'scores={t=0..3}' in lines[0]
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    page.wait_for_function('apiRightsLoaded')
    fill_draft(page, 'A')
    page.click('#uploadDialog [data-close]')
    data = pulses(160000)
    assert len(data) == 1280026
    page.set_input_files('#fileInput', dict(name='B.mid', mimeType='audio/midi', buffer=data))
    page.wait_for_function("currentNotes.length===160000 || document.querySelector('.toast.t-error')", timeout=20000)
    name, actual = text_commands(page)
    assert (name, actual) == ('B.txt', [lines[0].replace('t=0..3', 't=0..159999')]), (
        name, actual[:1], upload_fields(page), page.text_content('#tickDisplay'), session.errors)
    assert page.evaluate("""currentFileArrayBuffer.byteLength===1280026 && currentFileType==='midi' &&
        currentFileOrigin==='local' && originalFileName==='B' && currentNotes.length===160000 &&
        previewNotes.length===160000 && previewSongLength===160019 && previewCurrentTick===0 &&
        lastChainCmds[0].ticks.every((tick,i)=>tick===i) && lastChainCmds[0].tickCount===160000 &&
        previewNotesByTick.get(159999)[0]===previewNotes[159999] && chainCmdByTick.get(159999)[0]===0 &&
        waterfallAllNotes===previewNotes && waterfallBuckets.has(159999)""")
    page.click('#tabCode')  # a new file starts on the waterfall; commands render on demand
    assert page.text_content('#sourceName') == 'B' and page.text_content('#cmd-block-0 pre') == actual[0]
    assert page.input_value('#fileInput').endswith('B.mid') and not page.locator('.toast.t-error').count()
    assert upload_fields(page) == ['B', '', '', ''] and not page.text_content('#apiUploadStatus')
    page.evaluate('seekToTick(159999)')
    assert page.text_content('#tickDisplay') == 'Tick: 159999 / 160019'
    page.click('#goalMedia')
    page.click('#asCbnd')
    assert not page.locator('#cbndVersion').count()

    def check_cbnd(data, metadata):
        summary = page.evaluate("""data=>{
            const {notes,cbndVersion,songLength,tempo,loop,...metadata}=parseCBND(Uint8Array.from(data).buffer);
            return [cbndVersion,songLength,notes.length,notes.every((note,i)=>note.tick===i),
                notes[65534]?.tick,notes.at(-1)?.tick,metadata];
        }""", list(data))
        assert summary == [2, 160019, 160000, True, 65534, 159999, metadata], summary

    local = download(page, 'B.cbnd')
    assert local == bytes(page.evaluate('Array.from(apiBuildCBNDBytes())'))
    check_cbnd(local, {})
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    session.submit()
    assert not session.checks and not session.posts
    fill_draft(page, 'B')
    expected = upload_bytes(page)
    session.submit()
    assert session.posts == [(dict(name=['Title-B.cbnd'], sourceType=['2'], licenseType=['3'],
                                   source=['credit-B']), expected)]
    uploaded = session.posts[0][1]
    assert uploaded != local
    check_cbnd(uploaded, dict(songName='Title-B'))
    session.close()
    print(filename, '160000-pulse Java import, playback, text export and complete CBND v2 download and upload passed (mocked)')


def check_java_segments(browser, filename):
    """Merged, overlapping and sparse groups must keep the exact greedy command boundaries."""
    errors = []
    page = offline_page(browser, filename, errors)
    page.goto(SITE + filename + '?notice=false')
    ticks = [10 * i + j for i in range(1100) for j in (0, 1, 3)]
    commands = page.evaluate("""ticks=>{
        document.getElementById('scoreboardName').value='long.board-12345';
        const groups=[{key:48,instrument:0,ticks:ticks.slice(0,2000)},
                      {key:48,instrument:1,ticks:ticks.slice(1800)}];
        return generateJavaCommands(groups,0,true,false,{scoreboardName:getScoreboardName()}).chainCmds.map(c=>[c.ticks,c.cmd]);
    }""", ticks)

    def command(segment):
        start, end = segment[0], segment[-1]
        span = str(start) if start == end else f'{start}..{end}'
        text = 'execute as @a[scores={long.board-12345=' + span + '}] at @s'
        for left, right in zip(segment, segment[1:]):
            if right > left + 1:
                text += f' unless score @s long.board-12345 matches {left+1}'
                if right > left + 2:
                    text += f'..{right-1}'
        return text + ' run playsound minecraft:block.note_block.harp record @s ~ ~ ~ 1.00 0.707107'

    assert len(commands) > 1 and [tick for segment, _ in commands for tick in segment] == ticks
    for i, (segment, text) in enumerate(commands):
        assert text == command(segment) and len(text) <= 31520
        if i + 1 < len(commands):
            assert len(command(segment + commands[i+1][0][:1])) > 31520
    assert not errors, errors
    page.close()
    print(filename, 'Java gap ranges, merged ticks and exact command length boundaries passed')


def fail_once(page, function):
    """Throw after the real calculation to expose writes made before it has finished."""
    page.evaluate("""name=>{
        const owner=name.startsWith('studio.')?studio:window;
        const key=name.split('.').at(-1),original=owner[key];
        if(typeof original!=='function')throw Error(name);
        owner[key]=(...args)=>{
            owner[key]=original;
            original(...args);
            throw Error('injected '+name);
        };
    }""", function)


def check_failed_import(browser, filename):
    """An exception after parsing may neither replace A nor invalidate its pending upload."""
    session = UploadSession(browser, filename)
    page = session.page
    page.click('#uploadDialog [data-close]')
    page.select_option('#targetPlatform', 'java')
    page.select_option('#structureFormat', 'text')
    original = text_commands(page)
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    draft = fill_draft(page, 'A')
    sample = upload_bytes(page)
    task, route = session.submit('check')
    status = page.text_content('#apiUploadStatus')
    page.click('#uploadDialog [data-close]')
    page.evaluate("""() => {
        seekToTick(3);
        importSeq=1;
        importCopiedSet.add(0);
        window.scoreRefs=()=>[currentFileArrayBuffer,currentNotes,currentLoop,previewNotes,lastChainCmds,
            previewNotesByTick,chainCmdByTick,waterfallAllNotes,waterfallBuckets,activeUpload,importCopiedSet];
        window.oldScore=scoreRefs();
    }""")
    for stage in ('generateJavaCommands', 'buildPreviewIndexes', 'ensureAudioChain', 'initWaterfall',
                  'renderResults', 'studio.prepareView'):
        fail_once(page, stage)
        drop(page, 'B.mid', pulses(12))
        page.wait_for_function("stage=>document.querySelector('.toast.t-error')?.textContent.includes(stage)", arg=stage)
        actual = text_commands(page)
        assert actual == original, (actual, upload_fields(page), page.text_content('#tickDisplay'), session.errors)
        assert page.evaluate("""scoreRefs().every((item,i)=>item===oldScore[i]) && previewCurrentTick===3 &&
            importSeq===1 && importCopiedSet.has(0) && previewSongLength===30 &&
            originalFileName==='A' && currentFileType==='midi' && currentFileOrigin==='local' &&
            !isPlaying && document.querySelector('#fileInput').files[0].name==='A.mid'""")
        assert page.text_content('#sourceName') == 'A' and 'B.mid' not in page.text_content('#recentSongs')
        assert page.text_content('#cmd-block-0 pre') == original[1][0]
        assert upload_fields(page) == draft and page.text_content('#apiUploadStatus') == status
        assert page.is_disabled('#apiUploadBtn') and not session.posts and not session.errors
        page.evaluate("document.getElementById('toastStack').replaceChildren()")
    route.fulfill(json=dict(ok=True, exists=False), headers=CORS)
    session.wait(task)
    assert session.posts == [(dict(name=['Title-A.cbnd'], sourceType=['2'], licenseType=['3'],
                                   source=['credit-A']), sample)]
    assert page.is_enabled('#apiUploadBtn') and '9876' in page.text_content('#apiUploadStatus')
    session.close()
    print(filename, 'failed generation and preview indexing preserve score, export and active upload passed (mocked)')


def check_import_recovery(browser, filename):
    """Exercise first import, stale reads, MIDI realignment and recent files with a loop."""
    session = UploadSession(browser, filename, initial=False)
    page = session.page

    def error():
        page.wait_for_selector('.toast.t-error')
        page.evaluate("document.getElementById('toastStack').replaceChildren()")
        assert not session.errors, session.errors

    fail_once(page, 'generateCommands')
    drop(page, 'first.mid', pulses(4))
    error()
    assert page.evaluate('!currentFileArrayBuffer && !currentNotes.length && !lastChainCmds.length')
    assert not page.input_value('#fileInput') and page.is_disabled('#playBtn') and page.is_hidden('#resultBar')
    session.load('A.mid', 36)
    draft = fill_draft(page, 'A')
    page.click('#uploadDialog [data-close]')
    for name in ('broken.mid', 'unsupported.txt', 'unreadable.mid'):
        if name == 'unreadable.mid':
            page.evaluate("""() => {
                const read=File.prototype.arrayBuffer;
                File.prototype.arrayBuffer=function(){
                    File.prototype.arrayBuffer=read;
                    return Promise.reject(Error('read failed'));
                };
            }""")
        drop(page, name, b'bad')
        error()
        assert page.input_value('#fileInput').endswith('A.mid') and upload_fields(page) == draft

    # A late read must not revive a superseded choice, even if the newer selection failed.
    page.evaluate("""() => {
        const read=File.prototype.arrayBuffer;
        File.prototype.arrayBuffer=function(){
            File.prototype.arrayBuffer=read;
            return new Promise(resolve=>{window.finishRead=async()=>resolve(await read.call(this));});
        };
    }""")
    drop(page, 'late.mid', pulses(10))
    drop(page, 'unsupported.txt', b'bad')
    error()
    page.evaluate('finishRead()')
    page.click('#playBtn')
    page.wait_for_function('isPlaying && previewCurrentTick>0')
    page.evaluate('window.startTime=playbackStartTime')
    fail_once(page, 'generateCommands')
    page.click('#enableSnap')
    error()
    assert page.is_checked('#enableSnap') and page.input_value('#fileInput').endswith('A.mid')
    assert page.evaluate("isPlaying && playbackStartTime===startTime && originalFileName==='A' && currentNotes.length===36")
    assert upload_fields(page) == draft
    page.click('#stopBtn')

    loop = bytes(page.evaluate("""Array.from(exportToCBND({notes:currentNotes,tempo:12,
        songLength:previewSongLength,loop:{enabled:true,startTick:2,totalLoops:3}}))"""))
    assert loop.startswith(b'CBND\x02')
    drop(page, 'loop.cbnd', loop)
    page.wait_for_function("currentFileType==='cbnd'")
    page.select_option('#targetPlatform', 'java')
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    draft = fill_draft(page, 'loop')
    page.click('#uploadDialog [data-close]')
    fail_once(page, 'generateJavaCommands')
    page.select_option('#recentSongs', label='A.mid')
    error()
    assert page.evaluate("""originalFileName==='loop' && currentLoop.startTick===2 && previewTimePerTick===1000/12 &&
        lastChainCmds.at(-1).isLoop && lastChainCmds.at(-1).totalLoops===3""")
    assert page.input_value('#fileInput').endswith('loop.cbnd') and upload_fields(page) == draft
    page.select_option('#recentSongs', label='A.mid')
    assert page.evaluate("!currentLoop && !lastChainCmds.some(c=>c.isLoop) && previewTimePerTick===50")
    assert upload_fields(page) == ['A', '', '', ''] and page.input_value('#fileInput').endswith('A.mid')
    # Legacy v1 input: one harp note at tick 0. Re-export always upgrades it to v2.
    drop(page, 'legacy.cbnd', bytes.fromhex('14 00 00 06 00 00 3f ff e0'))
    page.wait_for_function("currentFileType==='cbnd' && originalFileName==='legacy'")
    assert page.evaluate('currentNotes.length===1 && currentNotes[0].key===48 && currentNotes[0].tick===0')
    page.click('#goalMedia')
    page.click('#asCbnd')
    assert download(page, 'legacy.cbnd').startswith(b'CBND\x02')
    # Even rights embedded in a local v2 file must stay out of the submission body.
    credited = bytes(page.evaluate("Array.from(apiBuildCBNDBytes({sourceType:2,licenseType:3,source:'credit'}))"))
    drop(page, 'credited.cbnd', credited)
    page.wait_for_function("originalFileName==='credited'")
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    assert upload_fields(page) == ['credited', '2', '3', 'credit']
    session.submit()
    params, body = session.posts[0]
    assert params == dict(name=['credited.cbnd'], sourceType=['2'], licenseType=['3'], source=['credit'])
    assert page.evaluate("""data=>{
        const score=parseCBND(Uint8Array.from(data).buffer);
        return score.cbndVersion===2 && !('songName' in score) &&
            !['sourceType','licenseType','source'].some(key=>key in score);
    }""", list(body))
    session.close()
    print(filename, 'first import, stale reads, playing MIDI, loop and recent file recovery passed (mocked)')


def check_upload_drafts(browser, filename):
    """Only a different, successfully parsed file starts a clean draft."""
    session = UploadSession(browser, filename)
    page = session.page
    a = fill_draft(page, 'A')
    page.click('#uploadDialog [data-close]')
    page.click('#prefs')
    page.select_option('#langSelect', 'en')
    page.click('#preferences [data-close]')
    page.select_option('#octaveShift', '1')
    page.click('#enableSnap')
    page.click('#playBtn')
    page.wait_for_function('isPlaying')
    page.click('#playBtn')
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    assert upload_fields(page) == a
    page.click('#uploadDialog [data-close]')
    for bad in (b'not a score', fixture(0)):
        drop(page, 'broken.mid', bad)
        page.wait_for_selector('.toast.t-error')
        assert page.evaluate("originalFileName==='A' && currentNotes.length===6")
        assert upload_fields(page) == a
        page.evaluate("document.getElementById('toastStack').replaceChildren()")
    sample_a = bytes(page.evaluate('Array.from(apiBuildCBNDBytes())'))
    session.load('B.mid', 12, drag=True)
    sample_b = bytes(page.evaluate('Array.from(apiBuildCBNDBytes())'))
    assert sample_a != sample_b
    assert upload_fields(page) == ['B', '', '', ''], upload_fields(page)
    assert page.is_hidden('#apiUploadSource') and not page.text_content('#apiUploadStatus')
    session.submit()
    assert not session.posts and not session.checks
    page.select_option('#apiUploadSourceType', '1')
    page.select_option('#apiUploadLicenseType', '4')
    expected = upload_bytes(page)
    assert expected != sample_b
    session.submit()
    assert session.posts == [(dict(name=['B.cbnd'], sourceType=['1'], licenseType=['4']), expected)]
    assert '9876' in page.inner_text('#apiUploadStatus')
    # Same name, different bytes. A recent selection can also reuse an earlier ArrayBuffer.
    session.load('B.mid', 14)
    assert upload_fields(page) == ['B', '', '', ''] and not page.text_content('#apiUploadStatus')
    fill_draft(page, 'B')
    page.click('#uploadDialog [data-close]')
    page.select_option('#recentSongs', label='A.mid')
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    assert upload_fields(page) == ['A', '', '', ''] and page.evaluate('currentNotes.length===6')
    # A late digest must not start even a precheck for an obsolete file.
    fill_draft(page, 'A')
    page.evaluate("""()=>{
        const digest=apiSha256Hex;
        apiSha256Hex=async bytes=>{
            apiSha256Hex=digest;
            await new Promise(resolve=>{window.releaseHash=resolve;});
            return digest(bytes);
        };
    }""")
    task = page.evaluate('uploadTasks.length')
    page.click('#apiUploadBtn')
    session.load('draft.v2.mid', 18)
    page.evaluate('releaseHash()')
    session.wait(task)
    assert len(session.checks) == len(session.posts) == 1
    assert page.input_value('#apiUploadName') == 'draft.v2'
    page.select_option('#apiUploadSourceType', '1')
    page.select_option('#apiUploadLicenseType', '1')
    session.submit()
    assert session.posts[-1][0]['name'] == ['draft.v2.cbnd']
    session.close()
    print(filename, 'upload draft ownership passed (mocked)')


def check_upload_races(browser, filename):
    """A held precheck may not submit a previous score or restore a superseded button."""
    session = UploadSession(browser, filename)
    page = session.page
    fill_draft(page, 'A')
    task_a, check_a = session.submit('check')
    session.load('B.mid', 12)
    b = fill_draft(page, 'B')
    check_a.fulfill(json=dict(ok=True, exists=False), headers=CORS)
    session.wait(task_a)
    assert not session.posts, 'precheck for A still sent a POST after B loaded'
    assert upload_fields(page) == b and not page.text_content('#apiUploadStatus')
    assert page.is_enabled('#apiUploadBtn') and not page.locator('.toast').count()
    task_b, post_b = session.submit('post')
    session.load('C.mid', 20, drag=True)
    c = fill_draft(page, 'C')
    task_c, check_c = session.submit('check')
    status = page.text_content('#apiUploadStatus')
    post_b.fulfill(json=dict(ok=True, status='pending', id=2222), headers=CORS)
    session.wait(task_b)
    assert upload_fields(page) == c and page.text_content('#apiUploadStatus') == status
    assert page.is_disabled('#apiUploadBtn') and page.get_attribute('#apiUploadBtn', 'aria-busy') == 'true'
    assert not page.locator('.toast').count()
    check_c.fulfill(json=dict(ok=True, exists=False), headers=CORS)
    session.wait(task_c)
    assert '9876' in page.text_content('#apiUploadStatus') and page.is_enabled('#apiUploadBtn')
    assert [params['name'] for params, _ in session.posts] == [['Title-B.cbnd'], ['Title-C.cbnd']]
    page.evaluate("document.getElementById('toastStack').replaceChildren()")
    # C -> D -> C brings back the same buffer. Neither an old failure nor a precheck is current.
    for stage in ('post', 'check'):
        fill_draft(page, 'old-C')
        task, route = session.submit(stage)
        count = len(session.posts)
        page.evaluate('window.oldBuffer=currentFileArrayBuffer')
        session.load('D.mid', 24)
        page.click('#uploadDialog [data-close]')
        page.select_option('#recentSongs', label='C.mid')
        page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
        assert page.evaluate('oldBuffer===currentFileArrayBuffer')
        newer = fill_draft(page, 'new-C')
        if stage == 'check':
            route.abort()
        else:
            route.fulfill(status=429, json=dict(ok=False, error=dict(code='QUOTA_EXCEEDED')), headers=CORS)
        session.wait(task)
        assert upload_fields(page) == newer and not page.text_content('#apiUploadStatus')
        assert len(session.posts) == count and not page.locator('.toast').count()
    session.close()
    print(filename, 'out-of-order uploads across scores passed (mocked)')


def check_upload_edits(browser, filename):
    session = UploadSession(browser, filename)
    page = session.page
    fill_draft(page, 'initial')
    task, route = session.submit('post')
    edited = fill_draft(page, 'edited')
    page.select_option('#apiUploadSourceType', '4')
    page.select_option('#apiUploadLicenseType', '6')
    edited[1:3] = ['4', '6']
    assert page.is_disabled('#apiUploadBtn')  # The first POST is already on the wire.
    route.fulfill(json=dict(ok=True, status='pending', id=3333), headers=CORS)
    session.wait(task)
    assert upload_fields(page) == edited and not page.text_content('#apiUploadStatus')
    assert page.is_enabled('#apiUploadBtn') and not page.locator('.toast').count()
    task, route = session.submit('check')
    page.fill('#apiUploadSource', 'temporary')
    page.fill('#apiUploadSource', 'credit-edited')
    retry_task, retry_route = session.submit('check')
    retry_status = page.text_content('#apiUploadStatus')
    route.fulfill(json=dict(ok=True, exists=False), headers=CORS)
    session.wait(task)
    assert len(session.posts) == 1 and upload_fields(page) == edited
    assert page.text_content('#apiUploadStatus') == retry_status and page.is_disabled('#apiUploadBtn')
    # A failed import is not a new score. Its predecessor's valid submission must still complete.
    page.click('#uploadDialog [data-close]')
    drop(page, 'invalid.mid', b'bad')
    page.wait_for_selector('.toast.t-error')
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    assert upload_fields(page) == edited and page.is_disabled('#apiUploadBtn')
    retry_route.fulfill(json=dict(ok=True, exists=False), headers=CORS)
    session.wait(retry_task)
    assert len(session.posts) == 2 and '9876' in page.text_content('#apiUploadStatus')
    assert session.posts[-1][0] == dict(name=['Title-edited.cbnd'], sourceType=['4'],
                                       licenseType=['6'], source=['credit-edited'])
    session.close()
    print(filename, 'in-flight draft edits and failed replacements passed (mocked)')


def check_upload_precheck(browser, filename):
    session = UploadSession(browser, filename)
    page = session.page
    draft = fill_draft(page, 'dup')
    for status, payload, key in (
        (409, dict(ok=False, error=dict(code='DUPLICATE_IN_REVIEW')), '0288'),
        (409, dict(ok=False, error=dict(code='DUPLICATE_IN_LIBRARY')), '0fd0'),
        (409, dict(ok=False, error=dict(message='DUPLICATE_IN_LIBRARY')), '0fd0'),
        (200, dict(ok=False, error=dict(code='DUPLICATE')), 'af82'),
        (409, dict(ok=False, code='DUPLICATE_IN_REVIEW'), '0288'),
        (200, dict(ok=False, code='DUPLICATE_IN_LIBRARY'), '0fd0'),
        (409, dict(ok=False, error='DUPLICATE_IN_REVIEW'), '0288'),
        (409, 'DUPLICATE_IN_LIBRARY', '0fd0'),
        (200, dict(ok=True, exists=True, where='library'), '0fd0'),
        (200, dict(ok=True, exists=True, where='review'), '0288'),
        (200, dict(ok=False, code='CLIENT_ABORTED'), '9494'),
        (400, dict(ok=False, error='CLIENT_ABORTED'), '9494'),
    ):
        session.check_reply = status, payload
        session.submit()
        assert not session.posts, payload
        assert page.text_content('#apiUploadStatus') == page.evaluate('key=>t(key)', key)
        assert upload_fields(page) == draft and page.is_enabled('#apiUploadBtn')
    assert page.locator('.toast.t-warn').count() == 1
    session.load('retry.mid', 9)
    assert not page.locator('.toast').count() and not page.text_content('#apiUploadStatus')
    draft = fill_draft(page, 'retry')
    # An unavailable precheck retains the upstream direct-upload fallback for the current draft.
    session.check_reply = 503, dict(ok=False)
    task, route = session.submit('post')
    route.abort('internetdisconnected')
    session.wait(task)
    assert page.is_enabled('#apiUploadBtn') and upload_fields(page) == draft
    assert page.text_content('#apiUploadStatus') and len(session.posts) == 1
    page.clock.install()
    session.check_reply = 200, dict(ok=True, exists=False)
    task, route = session.submit('post')
    page.clock.fast_forward(31000)
    session.wait(task)
    route.abort('timedout')  # Release Playwright's held route after the browser has timed out.
    assert page.is_enabled('#apiUploadBtn') and upload_fields(page) == draft
    assert page.evaluate("document.querySelector('#apiUploadStatus').textContent.includes(t('d40b'))")
    session.submit()
    assert len(session.posts) == 3 and '9876' in page.text_content('#apiUploadStatus')
    session.close()
    print(filename, 'duplicate codes, disconnect, timeout and retry passed (mocked)')


def assert_upload_cancelled(session, draft):
    page = session.page
    status = page.text_content('#apiUploadStatus')
    assert not session.posts, (len(session.posts), upload_fields(page), status)
    assert upload_fields(page) == draft
    assert page.is_enabled('#apiUploadBtn') and page.get_attribute('#apiUploadBtn', 'aria-busy') is None
    assert status == page.evaluate("t('9494')") and '9876' not in status
    assert page.locator('.toast.t-warn .toast-body').all_text_contents() == [status]
    assert not page.locator('.toast.t-ok').count()


def check_upload_cancellation(browser, filename):
    """A cancelled precheck leaves the complete draft available for a manual retry."""
    session = UploadSession(browser, filename)
    page = session.page
    draft = fill_draft(page, 'A')
    sample = upload_bytes(page)
    session.check_reply = 400, dict(ok=False, error=dict(code='CLIENT_ABORTED'))
    session.submit()
    assert len(session.checks) == 1
    assert_upload_cancelled(session, draft)
    session.check_reply = 200, dict(ok=True, exists=False)
    session.submit()
    assert session.checks == [dict(sha256=[hashlib.sha256(sample).hexdigest()])] * 2
    assert session.posts == [(dict(name=['Title-A.cbnd'], sourceType=['2'], licenseType=['3'],
                                   source=['credit-A']), sample)]
    assert upload_fields(page) == ['Title-A', '', '', ''] and '9876' in page.text_content('#apiUploadStatus')
    assert page.is_enabled('#apiUploadBtn') and page.get_attribute('#apiUploadBtn', 'aria-busy') is None
    assert not page.locator('.toast.t-warn').count()
    session.close()
    print(filename, 'CLIENT_ABORTED: 0 POSTs, manual retry: 1 POST, draft and button passed (mocked)')


def check_upload_abort(browser, filename):
    """Abort a real fetch before its deadline, then test inconclusive failures separately."""
    session = UploadSession(browser, filename)
    page = session.page
    page.click('#uploadDialog [data-close]')
    page.click('#prefs')
    page.select_option('#langSelect', 'en')
    page.click('#preferences [data-close]')
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    draft = fill_draft(page, 'A')
    # Capture just the next controller. A Playwright route.abort() alone yields a network TypeError.
    page.evaluate("""() => {
        const Controller=window.AbortController;
        window.AbortController=class extends Controller {
            constructor(){
                super();
                window.AbortController=Controller;
                window.cancelCheck=()=>this.abort();
            }
        };
    }""")
    task, route = session.submit('check')
    page.evaluate('cancelCheck()')
    session.wait(task)
    route.abort('aborted')
    assert_upload_cancelled(session, draft)

    page.clock.install()
    for count, failure in enumerate(('timedout', 'internetdisconnected'), 1):
        fill_draft(page, 'A')
        task, route = session.submit('check')
        if failure == 'timedout':
            page.clock.fast_forward(9000)
            session.wait(task)
            route.abort(failure)
        else:
            route.abort(failure)
            session.wait(task)
        assert len(session.posts) == count and '9876' in page.text_content('#apiUploadStatus')
        assert page.is_enabled('#apiUploadBtn')
    assert len(session.checks) == 3
    session.close()
    print(filename, 'local abort: 0 POSTs, timeout and disconnect fallback passed (mocked)')


def check_upload_body(browser, filename):
    """Returning headers alone must neither release ownership nor cancel the timeout."""
    session = UploadSession(browser, filename)
    page = session.page
    page.clock.install()
    page.evaluate("""() => {
        const original=window.fetch;
        window.fetch=async(url,options)=>{
            const response=await original(url,options);
            if(options?.method!=='POST')return response;
            const data=await response.arrayBuffer();
            return new Response(new ReadableStream({
                start(controller){
                    window.finishBody=()=>{controller.enqueue(new Uint8Array(data));controller.close();};
                    options.signal.addEventListener('abort',()=>controller.error(options.signal.reason));
                }
            }));
        };
    }""")
    fill_draft(page, 'A')
    page.click('#apiUploadBtn')
    page.wait_for_function("typeof window.finishBody==='function'")
    session.load('B.mid', 20)
    draft = fill_draft(page, 'B')
    page.evaluate('finishBody();window.finishBody=null')
    session.wait(0)
    assert upload_fields(page) == draft and not page.text_content('#apiUploadStatus')
    page.click('#apiUploadBtn')
    page.wait_for_function("typeof window.finishBody==='function'")
    page.clock.fast_forward(31000)
    session.wait(1)
    assert upload_fields(page) == draft and page.is_enabled('#apiUploadBtn')
    assert page.evaluate("document.querySelector('#apiUploadStatus').textContent.includes(t('d40b'))")
    session.close()
    print(filename, 'delayed response bodies and timeout passed (mocked)')


def check_library(page):
    """Open one catalog, test navigation, then select only locally generated scores."""
    # The downloaded file deliberately disagrees with the library and share metadata.
    sample = bytes(page.evaluate("Array.from(apiBuildCBNDBytes({sourceType:4,licenseType:6,source:'file'}))"))
    song = dict(id=7, name='Local probe', sec=59.5, group=4, downloads=10, hasCover=True,
                sourceType=2, licenseType=3, geo='测试地区', source='<b>source</b>')

    def check_online_rights():
        assert page.evaluate("""() => {
            const {sourceType,licenseType,source}=parseCBND(apiBuildCBNDBytes().buffer);
            return [sourceType,licenseType,source];
        }""") == [song['sourceType'], song['licenseType'], song['source']]

    other = dict(id=9, name='Long title ' * 10 + 'end', sec=14, group=1, tempo=20, loop=True,
                 hasCover=True, source='x' * 200)
    picks = [dict(id=7, name=song['name'], hasCover=True), dict(id=8, name='Old server'),
             dict(id=10, name='Not found', hasCover=True), dict(id=11, name='Unavailable', hasCover=False)]
    requests, held, pending_details = [], [], []
    headers = {'Access-Control-Allow-Origin': '*'}
    retry = {'health': True, 'random': True, 'catalog': True}

    def serve(route):
        url = urlsplit(route.request.url)
        path, params = url.path, parse_qs(url.query)
        requests.append((route.request.method, path, params))
        if path == '/api/song/7':
            route.fulfill(json=dict(ok=True, data=song), headers=headers)
        elif path == '/api/song/8':
            pending_details.append(route)
        elif path == '/api/song/10':
            route.fulfill(status=503, json=dict(ok=False), headers=headers)
        elif path in ('/api/download/7', '/api/download/8'):
            route.fulfill(body=sample, headers=headers, content_type='application/octet-stream')
        elif path == '/api/download/9':
            route.fulfill(status=503, json={'ok': False}, headers=headers)
        elif path == '/api/health':
            if retry.pop('health', False):
                route.abort()
            else:
                route.fulfill(json=dict(ok=True, count=13), headers=headers)
        elif path == '/api/random':
            if retry.pop('random', False):
                route.abort()
            else:
                route.fulfill(json=dict(ok=True, data=picks), headers=headers)
        elif path in ('/api/songs', '/api/search'):
            if retry.pop('catalog', False):
                route.abort()
                return
            q = params.get('q', [''])[0]
            if q == 'slow':
                held.append(route)
                return
            second = params['page'] == ['2']
            items = [other] if second else [song, other]
            if q:
                items = [song] if q == '#7' else []
            data = dict(ok=True, items=items, total=len(items) if q else 13, totalPages=1 if q else 2)
            route.fulfill(json=data, headers=headers)
        elif path == '/api/upload/quota':
            route.fulfill(json=dict(ok=True, data={}), headers=headers)
        elif path == '/api/announcements':
            route.fulfill(json=dict(ok=True, data=dict(total=0, items=[])), headers=headers)
        else:
            route.abort()

    page.route('https://**/*', serve)
    page.reload()
    page.wait_for_function('annLoaded && !annLoading && apiOnline===false')
    assert page.is_visible('#homeNotice') and page.is_hidden('#homeHeadline')
    assert page.is_visible('#scoreEntry #openLibrary') and page.is_visible('#chooseFile')
    assert page.locator('#library canvas, #library img, #openPlaylistBtn, #playlistModal').count() == 0
    assert not any(path in ('/api/songs', '/api/random') for _, path, _ in requests)
    page.click('#openLibrary')
    page.wait_for_selector('#catalogRetry')
    page.wait_for_selector('#picksStatus')
    assert page.locator('dialog[open]').count() == 1
    page.click('#catalogRetry')
    page.wait_for_selector('#playlistList .playlist-item')
    page.click('#shuffleSongs')
    page.wait_for_selector('#latestSongs .playlist-item')
    page.mouse.move(1, 1)
    assert page.locator('#library .playlist-item .vinyl').count() == len(picks) + 2
    assert page.locator('#library img').count() == 0
    assert not any(path.endswith('/cover') for _, path, _ in requests)
    assert page.locator('#library canvas').count() == 0
    assert page.is_visible('#playlistSearch') and page.is_visible('#apiSortField')
    assert page.locator('#playlistList .playlist-item').count() == 2
    assert page.locator('#playlistList .song-duration').first.inner_text() == '1:00'
    assert page.is_hidden('#songDetails') and '测试地区' not in page.inner_text('#playlistList')
    # The two cards differ in title length and attribution. The first title lines
    # and the bottom facts must still line up, even when the row expands.
    def card_layout():
        return page.locator('#playlistList .playlist-item').evaluate_all("""cards=>cards.map(c=>{
            const r=c.getBoundingClientRect(),top=s=>c.querySelector(s).getBoundingClientRect().top-r.top;
            return [r.width,r.height,top('.song-name'),top('.song-facts')].map(Math.round);
        })""")

    initial = card_layout()
    assert initial[0] == initial[1]
    first = '#playlistList [data-song="7"] + .song-expand'
    second = '#playlistList [data-song="9"] + .song-expand'
    page.press(first, 'Enter')
    assert page.get_attribute(first, 'aria-expanded') == 'true' and card_layout() == initial
    assert '<b>source</b>' in page.inner_text('#songDetails')
    assert page.locator('.song-source b').count() == 0
    assert '测试地区' in page.inner_text('#songDetails')
    page.click(second)
    assert page.get_attribute(first, 'aria-expanded') == 'false'
    assert page.locator('#songDetails').count() == 1 and card_layout() == initial
    assert other['name'] in page.inner_text('#songDetails') and '20 t/s' in page.inner_text('#songDetails')
    for width in (768, 390, 320, 1366):
        page.set_viewport_size({'width': width, 'height': 768})
        sizes = card_layout()
        assert sizes[0] == sizes[1] and page.evaluate("""()=>{
            const details=document.querySelector('#songDetails'),r=details.getBoundingClientRect();
            const card=document.querySelector('[aria-controls="songDetails"]').getBoundingClientRect();
            return r.top>=card.bottom && details.scrollWidth<=details.clientWidth+1 &&
                Math.abs(r.width-document.querySelector('#playlistList').getBoundingClientRect().width)<1;
        }""")
    page.click(second)
    assert page.is_visible('#library') and page.is_hidden('#songDetails')
    assert page.locator(second).evaluate('el=>el===document.activeElement')
    assert not any(path.startswith('/api/song/') for _, path, _ in requests)
    # Expanding a recommendation fetches just metadata. A slow response from
    # an earlier selection must never replace the active details.
    pick = '#latestSongs [data-song="7"] + .song-expand'
    with page.expect_request('**/api/song/8'):
        page.click('#latestSongs [data-song="8"] + .song-expand')
    page.click(pick)
    page.wait_for_selector('#playlistQuick .song-source')
    with page.expect_response('**/api/song/8'):
        pending_details[0].fulfill(json=dict(ok=True, data=dict(id=8, name='Late', sec=7)), headers=headers)
    assert '测试地区' in page.inner_text('#songDetails')
    page.click(pick)
    assert page.is_hidden('#songDetails')
    page.click(pick)
    assert '测试地区' in page.inner_text('#songDetails')
    assert sum(path == '/api/song/7' for _, path, _ in requests) == 1
    page.click('#latestSongs [data-song="10"] + .song-expand')
    page.wait_for_function("document.querySelector('#songDetails p')?.textContent===t('detailsFailed')")
    assert page.is_enabled('#latestSongs [data-song="10"]')
    assert not any('/download/' in path for _, path, _ in requests)
    page.click('#playlistNext')
    page.wait_for_selector('#playlistList [data-song="9"]')
    assert page.is_hidden('#songDetails')
    assert page.locator('#playlistList .playlist-item').count() == 1
    assert page.is_disabled('#playlistNext')
    page.fill('#playlistJump', '1')
    page.press('#playlistJump', 'Enter')
    page.wait_for_selector('#playlistList [data-song="7"]')
    page.select_option('#apiSortField', 'downloads')
    page.wait_for_function("apiSort==='downloads' && !document.querySelector('#playlistList').hasAttribute('aria-busy')")
    page.click('#apiSortDir')
    page.wait_for_function("apiOrder==='asc' && !document.querySelector('#playlistList').hasAttribute('aria-busy')")
    assert any(p.get('sort') == ['downloads'] and p.get('order') == ['asc'] for _, _, p in requests)
    page.select_option('#apiSortField', 'name')
    page.wait_for_function("apiSort==='name' && apiOrder==='asc'")
    page.select_option('#apiSortField', 'time')
    page.wait_for_function("apiSort==='time' && !document.querySelector('#playlistList').hasAttribute('aria-busy')")
    page.click('#closePlaylistBtn')
    assert page.is_visible('#homeNotice') and '13' in page.inner_text('#entryCount')
    drop(page, 'upload-test.mid', fixture())
    page.wait_for_selector('#scene')
    assert page.is_visible('.top-actions #openLibrary')
    page.click('#playMenu + #shareBtn[aria-haspopup=dialog]')
    assert page.is_visible('#uploadDialog #apiUploadBox')
    local_draft = fill_draft(page, 'local')
    page.click('#uploadDialog [data-close]')
    page.click('#tabCode')
    page.click('#openLibrary')
    page.click('#playlistList [data-song="9"]')
    page.wait_for_selector('#songAction.error')
    assert page.evaluate("originalFileName==='upload-test' && currentFileOrigin==='local'")
    assert upload_fields(page) == local_draft
    page.focus('#closePlaylistBtn')
    page.keyboard.press('/')
    assert page.evaluate("document.activeElement.id==='playlistSearch'")
    page.fill('#playlistSearch', 'absent')
    page.keyboard.press('Enter')
    page.wait_for_selector('#catalogMessage')
    assert page.is_hidden('#catalogRetry') and page.is_visible('#latestSongs .playlist-item')
    page.click('#clearSearch')
    page.wait_for_selector('#playlistList [data-song="7"]')
    # Make this one transport deliberately ignore cancellation so the late HTTP
    # response still arrives. The new client must both abort and ignore its result.
    page.evaluate("""() => {
        const send=window.fetch;
        window.fetch=(url,options)=>{
            if(!String(url).includes('/api/search?q=slow'))return send(url,options);
            window.fetch=send;
            window.slowSignal=options.signal;
            return send(url,{...options,signal:undefined});
        };
    }""")
    page.fill('#playlistSearch', 'slow')
    with page.expect_request('**/api/search?q=slow*'):
        page.press('#playlistSearch', 'Enter')
    page.fill('#playlistSearch', '#7')
    page.press('#playlistSearch', 'Enter')
    page.wait_for_selector('#playlistList [data-song="7"]')
    assert held and page.evaluate("apiQuery==='#7'")
    page.wait_for_selector('#playlistList [data-song="7"] .vinyl')
    assert page.evaluate('window.slowSignal.aborted')
    with page.expect_response('**/api/search?q=slow*'):
        held[0].fulfill(json=dict(ok=True, items=[other], total=1, totalPages=1), headers=headers)
    assert page.is_hidden('#playlistList [data-song="9"]')
    page.click(first)
    assert '测试地区' in page.inner_text('#songDetails')
    fail_once(page, 'buildPreviewIndexes')
    page.click('#latestSongs [data-song="8"]')
    page.wait_for_selector('#songAction.error')
    assert sum(path == '/api/download/8' for _, path, _ in requests) == 1
    assert 'injected buildPreviewIndexes' in page.text_content('#toastStack')
    assert page.is_visible('#library') and page.input_value('#fileInput').endswith('upload-test.mid')
    assert page.evaluate("originalFileName==='upload-test' && currentFileOrigin==='local' && !currentSongId")
    assert upload_fields(page) == local_draft
    page.click('#playlistList [data-song="7"]')
    page.wait_for_function("currentFileOrigin==='online' && String(currentSongId)==='7' && isPlaying")
    check_online_rights()
    assert page.is_hidden('#library') and page.is_visible('#scene')
    assert not page.input_value('#fileInput')
    assert page.is_visible('#playMenu + #shareBtn:not([aria-haspopup])')
    assert upload_fields(page) == ['', '', '', ''] and not page.text_content('#apiUploadStatus')
    page.click('#stopBtn')
    page.click('#openLibrary')
    assert page.input_value('#playlistSearch') == '#7'
    page.click('#latestSongs .playlist-item')
    page.wait_for_function('isPlaying')
    assert page.is_hidden('#library') and page.inner_text('#sourceName') == song['name']
    page.click('#stopBtn')
    assert all(method == 'GET' for method, _, _ in requests), requests
    assert sum(path == '/api/download/7' for _, path, _ in requests) == 2
    # Exercise the actual copy button. Reopen only the query on the local file, never the public link.
    page.evaluate("""() => Object.defineProperty(navigator,'clipboard',{configurable:true,
        value:{writeText:async text=>{window.copiedLink=text;}}})""")
    page.select_option('#octaveShift', '1')
    page.fill('#scoreboardName', 'shareTick')
    page.locator('#scoreboardName').blur()
    page.click('#shareBtn')
    link = urlsplit(page.wait_for_function('window.copiedLink').json_value())
    params = parse_qs(link.query)
    assert link.netloc == 'c.zero0.asia' and params['shareid'] == ['7'] and params['pmt']
    page.set_viewport_size(dict(width=320, height=568))
    page.goto(page.url.split('?')[0] + '?' + link.query + '&notice=false&lang=zh-TW#song')
    page.wait_for_selector('#shareModal')
    assert page.evaluate("document.activeElement.id==='shareCloseBtn' && document.querySelector('.studio').inert")
    assert page.is_visible('#shareParamsNote') and page.is_hidden('#homeNews')
    assert page.inner_text('#shareCard .pl-card-name') == song['name']
    assert song['source'] in page.inner_text('#shareCard') and not page.locator('#shareCard b').count()
    assert page.locator('.share-modal-box').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
    assert page.evaluate("currentFileOrigin==='online' && currentSongId==='7' && !isPlaying && previewCurrentTick===0")
    check_online_rights()
    assert page.input_value('#octaveShift') == '1' and 'shareTick' in page.text_content('#cycleCmd')
    page.click('#shareCloseBtn')
    page.wait_for_selector('#shareModal', state='hidden')
    assert not page.evaluate("document.querySelector('.studio').inert")
    page.click('#prefs')
    page.select_option('#langSelect', 'ja')
    page.click('#preferences [data-close]')
    changed = urlsplit(page.url)
    assert parse_qs(changed.query) == dict(params, notice=['false'], lang=['ja']) and changed.fragment == 'song'
    assert sum(path == '/api/download/7' for _, path, _ in requests) == 3
    assert all(method == 'GET' for method, _, _ in requests)



def check_touch(browser, filename, fallback):
    errors = []
    page = browser.new_page(viewport={'width': 390, 'height': 844}, has_touch=True,
                            is_mobile=True, device_scale_factor=2, locale='zh-CN')
    page.set_default_timeout(7000)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('https://**/*', lambda r: r.abort())
    if fallback:
        page.add_init_script("""const get = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function(name,...args){
                return name==='webgl2' ? null : get.call(this,name,...args);
            };""")
    page.goto((ROOT / filename).resolve().as_uri())
    page.wait_for_selector('#loadingOverlay', state='hidden')
    drop(page, 'touch.mid', fixture())
    page.wait_for_function('currentNotes.length===36')
    assert page.is_visible('#scene') and page.is_hidden('#outputBox')
    page.tap('#tabCode')
    assert page.is_visible('#outputBox') and page.is_hidden('#cameraTools')
    page.set_viewport_size(dict(width=568, height=320))
    page.tap('#tabImport')
    assert page.locator('#manualImport').evaluate('e=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight<=e.clientHeight+1')
    page.tap('#importNextBtn')
    assert page.evaluate("importSeq===1 && importCanvas.getAttribute('aria-label')===t('61ac')+2")
    page.tap('#tabCode')
    page.set_viewport_size(dict(width=390, height=844))
    page.tap('#goalMedia')
    assert page.is_visible('#waterfallWrapper') and page.is_hidden('#views')
    page.tap('#asNbs')
    assert '.nbs' in page.inner_text('#exportBtn')
    page.tap('#goalRs')
    assert page.is_visible('#cameraTools') and page.is_visible('#scene')
    if fallback:
        assert page.evaluate("!!document.getElementById('scene').getContext('2d')")
    page.tap('#panelToggle')
    assert page.is_visible('#rsStyle') and page.is_hidden('#scoreboardName')
    assert page.is_visible('#panelToggle [data-icon=close]')
    page.tap('#panelToggle')
    assert page.is_hidden('#paramBox') and page.is_visible('#goalCmd')
    page.evaluate("""() => {
        const makeFrame=cameraFrame;
        cameraFrame=(cam,...rest)=>{window.testCam=cam;return makeFrame(cam,...rest);};
    }""")
    session = page.context.new_cdp_session(page)

    def gesture(start, end):
        def touch(action, points):
            fingers = [dict(id=i+1, x=x, y=y) for i, (x, y) in enumerate(points)]
            session.send('Input.dispatchTouchEvent', dict(type=action, touchPoints=fingers))
        touch('touchStart', start)
        for k in range(1, 8):
            touch('touchMove', [(x+(u-x)*k/7, y+(v-y)*k/7)
                                for (x, y), (u, v) in zip(start, end)])
        touch('touchEnd', [])

    page.tap('#fit')
    yaw = page.wait_for_function('window.testCam?.yaw').json_value()
    gesture([(140, 366)], [(212, 420)])
    page.wait_for_function('initial=>testCam.yaw<initial-.2', arg=yaw)
    gesture([(135, 366), (225, 366)], [(87, 355), (258, 355)])
    page.wait_for_function('testCam.zoom>1.5')
    page.tap('#fit')
    page.wait_for_function('testCam.zoom===1')
    # On short screens the bottom of the scrollable menu can reach the transport.
    page.set_viewport_size(dict(width=320, height=568))
    page.tap('#displayMenu summary')
    page.locator('#zoomIn').scroll_into_view_if_needed()
    assert page.locator('#zoomIn').evaluate("""e=>{
        const r=e.getBoundingClientRect();
        return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===e;
    }""")
    page.tap('#zoomIn')
    page.wait_for_function('testCam.zoom>1')
    page.tap('#displayMenu summary')
    page.set_viewport_size(dict(width=390, height=844))
    page.tap('#fit')
    bar = page.locator('#progressBar').bounding_box()
    x, y = bar['x'], bar['y'] + bar['height'] / 2
    gesture([(x+10, y)], [(x+bar['width']*.44, y)])
    page.wait_for_function('previewCurrentTick>0 && !isDraggingProgress')
    assert page.is_visible('#exportBtn') and page.is_enabled('#exportBtn')
    page.tap('#prefs')
    page.select_option('#themeSelect', 'light')
    page.tap('#preferences [data-close]')
    assert page.locator('html').get_attribute('data-theme') == 'light'
    with page.expect_download() as capture:
        page.tap('#snapshot')
    snapshot = capture.value.path().read_bytes()
    assert snapshot.startswith(b'\x89PNG') and len(snapshot) > 20000
    # A closed settings drawer must never hide a lossy circuit layout.
    drop(page, 'dense.mid', fixture(45, spacing=0))
    page.wait_for_selector('#layoutWarning')
    assert '23' in page.inner_text('#layoutWarning') and page.is_hidden('#paramBox')
    assert page.evaluate('buildCurrentRedstoneLayout().stats.dropped===23')
    page.tap('#layoutWarning')
    assert page.is_visible('#exportCaution') and page.is_visible('#fixLayout')
    page.tap('#fixLayout')
    assert page.input_value('#rsStyle') == 'nbs' and page.is_hidden('#layoutWarning')
    assert page.is_hidden('#paramBox') and page.is_visible('#scene')
    assert page.evaluate('buildCurrentRedstoneLayout().stats.dropped===0')
    assert not errors, errors
    page.close()
    print(filename, 'touch passed', '(Canvas 2D)' if fallback else '(automatic renderer)')


def run(browser, filename):
    errors = []
    page = browser.new_page(locale='zh-CN', viewport={'width': 1280, 'height': 800})
    page.set_default_timeout(7000)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('dialog', lambda d: d.accept())
    page.route('https://**/*', lambda r: r.abort())
    page.add_init_script('''const get = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(name,...args){
            if(this.id==='scene')window.sceneInitialized=true;
            return get.call(this,name,...args);
        };''')
    url = (ROOT / filename).resolve().as_uri()
    page.goto(url)
    page.wait_for_selector('#loadingOverlay', state='hidden')
    assert page.is_visible('#viewEmpty') and page.is_hidden('#cameraTools')
    assert page.is_hidden('#paramBox') and page.is_hidden('.transport')
    assert page.is_hidden('#exportBtn') and page.is_hidden('#resultBar')
    assert page.is_checked('#goalCmd') and not page.evaluate('window.sceneInitialized')
    check_announcements(page, url)
    assert page.is_visible('#homeNews') and not page.is_checked('#gridToggle')
    page.click('#goalRs')
    page.click('#generate')
    page.wait_for_function("!!document.getElementById('blockCount').textContent")
    assert page.is_disabled('#exportBtn') and page.is_disabled('#playBtn')
    assert page.evaluate("document.elementFromPoint(820,400).id") == 'scene'
    assert page.evaluate("new Set([...document.querySelectorAll('[id]')].map(e=>e.id)).size===document.querySelectorAll('[id]').length")
    check_model(page)
    check_textures(page)
    assert page.is_hidden('#viewEmpty') and page.is_enabled('#snapshot')
    page.click('#exitSample')
    assert page.is_visible('#homeNews') and page.is_hidden('#resultBar')
    page.click('#goalCmd')
    drop(page, 'probe.mid', fixture())
    page.wait_for_function("currentNotes.length===36")
    drop(page, 'broken.mid', b'not midi')
    page.wait_for_selector('.toast.t-error')
    assert page.evaluate("originalFileName==='probe' && currentNotes.length===36")
    page.evaluate("document.getElementById('toastStack').replaceChildren()")
    check_commands(page)
    check_chunks(page)
    page.click('#goalRs')
    check_controls(page)
    page.click('#displayMenu summary')
    page.fill('#explode', '2')
    page.keyboard.press('Escape')
    check_seek(page)
    page.select_option('#rsRowLen', '32')
    page.wait_for_function("document.getElementById('dimensions').textContent===buildCurrentRedstoneLayout().size.join(' × ')")
    full = page.locator('#blockCount').text_content()
    page.click('#displayMenu summary')
    page.fill('#explode', '0')
    page.uncheck('#showSupports')
    assert full != page.locator('#blockCount').text_content()
    page.check('#showSupports')
    page.select_option('#sliceLayer', '1')
    assert full != page.locator('#blockCount').text_content()
    page.select_option('#sliceLayer', 'all')
    page.keyboard.press('Escape')
    page.select_option('#camera', 'perspective')
    page.mouse.move(710, 380)
    page.mouse.down()
    page.mouse.move(830, 410, steps=6)
    page.mouse.up()
    page.click('#displayMenu summary')
    page.click('#zoomIn')
    page.keyboard.press('Escape')
    page.click('#fit')
    check_playback(page)
    page.select_option('#rsStyle', 'nbs')
    assert page.locator('#rsNotesPerRowWrap').is_visible() and page.is_hidden('#rsRowLenWrap')
    page.select_option('#rsNotesPerRow', '8')
    download(page, '.mcstructure')
    page.select_option('#structureFormat', 'world')
    download(page, '.mcworld')
    page.select_option('#targetPlatform', 'java')
    download(page, '.nbt')
    page.select_option('#targetPlatform', 'bedrock')
    page.click('#goalCmd')
    page.fill('#scoreboardName', 'probeTick')
    page.locator('#scoreboardName').blur()
    assert page.is_visible('#scene') and page.is_hidden('#outputBox')
    page.click('#tabCode')
    assert 'probeTick' in page.inner_text('#cycleCmd')
    assert page.is_hidden('#scene') and page.is_visible('#outputBox')
    page.select_option('#structureFormat', 'world')
    assert page.inner_text('#dimensions').startswith('16 ×')
    download(page, '.mcworld')
    page.select_option('#targetPlatform', 'java')
    assert page.locator('#structureFormat [value=world]').is_disabled()
    assert page.input_value('#structureFormat') == 'structure'
    assert page.inner_text('#dimensions').startswith('8 ×')
    download(page, '.nbt')
    download(page, '.png', '#snapshot')
    # Simulate a chain taller than the world limit without needing a large score.
    page.evaluate('window.testChain=lastChainCmds;lastChainCmds=Array(420).fill(testChain[0])')
    page.select_option('#cmdLayout', 'vertical')
    assert page.is_visible('#blockLayoutHint') and page.is_visible('#fixLayout')
    page.click('#panelToggle')
    assert page.is_visible('#layoutWarning')
    page.click('#layoutWarning')
    page.click('#fixLayout')
    assert page.input_value('#cmdLayout') == 'default' and page.is_hidden('#blockLayoutHint')
    page.evaluate('lastChainCmds=testChain;updateRenderAndRestoreState()')
    page.select_option('#structureFormat', 'text')
    assert page.is_visible('#outputBox') and page.is_hidden('#tab3d') and page.is_hidden('#cmdLayout')
    text = download(page, '.txt').decode('utf-8')
    assert 'probeTick' in text and 'playsound' in text
    page.select_option('#octaveShift', '3')
    assert page.evaluate('previewNotes.every(n=>n.key<=JAVA_KEY_MAX)')
    page.click('#goalMedia')
    assert page.is_hidden('#gameOptions') and page.is_hidden('#views')
    assert page.is_visible('#waterfallWrapper') and page.is_visible('#asWav')
    assert page.evaluate('previewNotes===currentNotes && cachedOctaveShift===3 && !lastChainCmds.length')
    page.select_option('#octaveShift', '0')
    page.click('input[name=soundMode][value=harp]')
    assert page.inner_text('#wfLegend').strip() == '竖琴/钢琴'
    assert '1 种乐器' in page.inner_text('#rollStats')
    assert page.evaluate("getInstrumentColor(1)===getInstrumentColor(0) && getSoundFileName(2,true)==='bd'")
    page.click('input[name=soundMode][value=multi]')
    assert page.locator('#wfLegend .legend-item').count() > 1
    for ext in ['wav', 'cbnd', 'nbs']:
        page.click('#as'+ext.capitalize())
        assert '.'+ext in page.inner_text('#exportBtn')
        assert page.is_visible('#wavSampleRate') == (ext == 'wav')
        assert page.is_visible('#octaveShift') == (ext != 'cbnd')
        if ext == 'wav':
            page.fill('#wavSampleRate', '12000')
        data = download(page, '.' + ext)
        if ext == 'wav':
            # Delay loading the samples and change settings while the export is in progress.
            page.evaluate("""() => {
                const preload = preloadAllSamples;
                preloadAllSamples = () => new Promise(resolve => {
                    window.resumeExport = () => {preloadAllSamples = preload; resolve(preload());};
                });
            }""")
            with page.expect_download() as capture:
                page.click('#exportBtn')
                page.fill('#wavSampleRate', '24000')
                page.click('#asNbs')
                page.click('input[name=soundMode][value=harp]')
                page.evaluate('resumeExport()')
            assert capture.value.path().read_bytes() == data
            assert '.nbs' in page.inner_text('#exportBtn') and page.is_enabled('#exportBtn')
            page.click('input[name=soundMode][value=multi]')
        if ext in ('cbnd', 'nbs'):
            drop(page, 'reimport.'+ext, data)
            page.wait_for_function("ext=>currentFileType===ext && currentNotes.length===36", arg=ext)
            assert page.is_hidden('#enableSnap')
    page.click('#goalCmd')
    assert page.input_value('#structureFormat') == 'text'
    assert page.is_visible('#exportBtn svg')
    for language in ('en', 'zh-TW', 'ja', 'zh-CN'):
        page.click('#prefs')
        page.select_option('#langSelect', language)
        page.click('#preferences [data-close]')
        assert page.locator('html').get_attribute('lang') == language
        assert page.evaluate("""() => [...document.querySelectorAll('*')].every(e=>
            [...e.attributes].every(a=>!a.name.startsWith('data-i18n') || a.value in i18nDict()[LANG]))""")
    for width, height in [(320, 568), (390, 844), (768, 1024), (900, 600), (1366, 768)]:
        page.set_viewport_size({'width': width, 'height': height})
        assert page.evaluate("""() => [...document.querySelectorAll('.studio,.workspace,#resultBar,.transport,.inspector,.topbar')].every(e=>e.scrollWidth<=e.clientWidth+1)"""), width
    check_library(page)
    assert not errors, errors
    page.close()
    print(filename, 'passed')


if __name__ == '__main__':
    with sync_playwright() as driver:
        installed = Path(driver.chromium.executable_path).is_file()
        browser = driver.chromium.launch(channel=None if installed else 'chrome')
        try:
            for file in sys.argv[1:] or ('dev.html', 'index.html'):
                check_languages(browser, file)
                check_upload(browser, file)
                check_large_import(browser, file)
                check_java_segments(browser, file)
                check_failed_import(browser, file)
                check_import_recovery(browser, file)
                check_upload_drafts(browser, file)
                check_upload_races(browser, file)
                check_upload_edits(browser, file)
                check_upload_cancellation(browser, file)
                check_upload_abort(browser, file)
                check_upload_precheck(browser, file)
                check_upload_body(browser, file)
                check_zero_tick(browser, file, fallback=False)
                check_zero_tick(browser, file, fallback=True)
                check_model_snapshot(browser, file, fallback=False)
                check_model_snapshot(browser, file, fallback=True)
                run(browser, file)
                check_online_textures(browser, file)
                check_touch(browser, file, fallback=False)
                check_touch(browser, file, fallback=True)
        finally:
            browser.close()
