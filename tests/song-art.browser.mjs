import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

for(const file of ['dev.html','index.html'])for(const width of [390,1280]){
    test(`${file} ${width}px 曲库只绘制本地黑胶唱片，不查询或下载封面`,async t=>{
        const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
        t.after(()=>browser.close());
        const touch=width<500;
        const p=await browser.newPage({offline:true,viewport:{width,height:844},isMobile:touch,hasTouch:touch,locale:'zh-CN'});
        p.setDefaultTimeout(5000);
        const extra=[],errors=[];
        p.on('pageerror',e=>errors.push(e.message));
        await p.addInitScript(()=>{
            localStorage.setItem('cbnd_online_covers','on');
            localStorage.setItem('cbnd_netease_covers','on');
        });
        const items=[{id:1,name:'月下拾光',hasCover:true,sec:182},{id:2,name:'远方',hasCover:false,sec:96},{id:3,name:'夏夜',sec:173}];
        await p.route(/^https?:/,async route=>{
            const url=new URL(route.request().url()),path=url.pathname;
            const json=data=>route.fulfill({json:data,headers:{'access-control-allow-origin':'*'}});
            if(url.host==='api.c.zero0.asia'){
                if(path==='/api/health')return json({ok:true,count:13});
                if(path==='/api/announcements')return json({ok:true,data:{total:0,items:[]}});
                if(path==='/api/random')return json({ok:true,data:items});
                if(path==='/api/songs')return json({ok:true,total:13,totalPages:2,items:url.searchParams.get('page')==='2'?[{id:13,name:'天光',hasCover:true,sec:215}]:items});
                if(path==='/api/search')return json({ok:true,total:1,totalPages:1,items:items.slice(0,1)});
            }
            extra.push(url.href);return route.abort();
        });
        const click=id=>touch?p.tap(id):p.click(id);
        await p.goto(pathToFileURL(resolve(file)).href+'?notice=false&lang=zh-CN');
        assert.equal(await p.locator('#onlineCovers,#neteaseCovers').count(),0);
        await click('#openLibrary');
        await p.waitForSelector('#latestSongs .vinyl');
        await p.waitForSelector('#playlistList .vinyl');
        assert.equal(await p.locator('#library .vinyl').count(),6);
        const discs=await p.locator('#library .vinyl').evaluateAll(nodes=>nodes.map(e=>{
            const {width,height}=e.getBoundingClientRect();
            return width>40&&Math.abs(width-height)<1&&getComputedStyle(e).backgroundImage.includes('gradient');
        }));
        assert.ok(discs.every(Boolean));
        const labels=section=>p.locator(section+' .vinyl svg').evaluateAll(nodes=>nodes.map(e=>e.outerHTML));
        const initial=await labels('#latestSongs');
        assert.equal(new Set(initial).size,3);
        assert.deepEqual(await labels('#playlistList'),initial);
        assert.equal(await p.evaluate(()=>recordLabel(13)===recordLabel('13')),true);
        assert.equal(await p.evaluate(()=>recordLabel(13)===recordLabel(14)),false);
        assert.equal(await p.textContent('#playlistList [data-song="1"] .song-duration'),'3:02');
        await click('#playlistNext');
        await p.waitForSelector('#playlistList [data-song="13"] .vinyl');
        await p.fill('#playlistSearch','月下拾光');await p.press('#playlistSearch','Enter');
        await p.waitForSelector('#playlistList [data-song="1"] .vinyl');
        await click('#playlistList .song-expand');await p.waitForSelector('#songDetails');
        assert.equal(await p.locator('#library img,#library canvas,#library .cover-missing').count(),0);
        assert.deepEqual(await labels('#playlistList'),[initial[0]]);
        items[0].name='改名不换图案';items.reverse();
        await p.reload();await click('#openLibrary');await p.waitForSelector('#latestSongs .vinyl');
        assert.deepEqual(await labels('#latestSongs'),initial.slice().reverse());
        assert.deepEqual(extra,[]);assert.deepEqual(errors,[]);
    });
}
