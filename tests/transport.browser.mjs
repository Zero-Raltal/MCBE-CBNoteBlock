import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {pulses} from './fixtures.mjs';

for(const file of ['dev.html','index.html']){
    test(`${file} 播放栏: 刻数统计、切换、拖动、图标、红石时钟与刷新`,async t=>{
        const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
        t.after(()=>browser.close());
        const p=await browser.newPage({offline:true,locale:'zh-CN',viewport:{width:1280,height:800}});
        p.setDefaultTimeout(6000);
        const errors=[];
        p.on('pageerror',e=>errors.push(e.message));
        const load=async()=>{
            await p.setInputFiles('#fileInput',{name:'节拍.mid',mimeType:'audio/midi',buffer:pulses(320)});
            await p.waitForSelector('#playBtn:enabled');
            return p.evaluate(()=>previewSongLength);
        };
        const unit=async value=>{
            await p.click('#prefs');await p.selectOption('#progressUnit',value);await p.click('#preferences [data-close]');
        };
        const icon=()=>p.getAttribute('#playBtn svg path','d');
        const text=id=>p.textContent('#'+id);
        await p.goto(pathToFileURL(resolve(file)).href+'?notice=false&lang=zh-CN');
        const total=await load(),play=await icon();
        assert.ok(play);assert.equal(await text('playBtn'),'');
        assert.equal(await p.inputValue('#progressUnit'),'time');
        assert.equal(await text('playTime'),'00:00');
        const duration=await text('endTime');
        assert.match(duration,/^\d+:\d\d$/);
        assert.ok((await text('rollStats')).includes(`${duration} · ${total} Tick`));
        await p.evaluate(()=>seekToTick(123));
        const before=await text('playTime');
        await unit('tick');
        assert.equal(await text('playTime'),'123t');assert.equal(await text('endTime'),`${total}t`);
        assert.equal(await p.getAttribute('#progressBar','aria-valuetext'),`123 / ${total} Tick`);
        await unit('time');assert.equal(await text('playTime'),before);
        await p.click('#playBtn');await p.waitForFunction(()=>isPlaying&&previewCurrentTick>123);
        assert.notEqual(await icon(),play);
        const start=await p.evaluate(()=>playbackStartTime);
        await unit('tick');await p.click('#prefs');
        for(const lang of ['en','ja','zh-TW','zh-CN']){
            await p.selectOption('#langSelect',lang);
            assert.ok(await p.evaluate(()=>{
                const b=document.getElementById('playBtn');
                return isPlaying&&b.getAttribute('aria-label')===t('44f9')&&b.title===t('44f9')&&document.getElementById('playTime').textContent===previewCurrentTick+'t';
            }));
        }
        await p.click('#preferences [data-close]');assert.equal(await p.evaluate(()=>playbackStartTime),start);
        await p.click('#playBtn');assert.equal(await icon(),play);
        assert.equal(await p.getAttribute('#playBtn','aria-label'),await p.evaluate(()=>t('29ab')));
        const bar=await p.locator('#progressBar').boundingBox();
        await p.mouse.move(bar.x+bar.width*.4,bar.y+bar.height/2);await p.mouse.down();
        await p.mouse.move(bar.x+bar.width*.65,bar.y+bar.height/2);
        const target=await p.evaluate(()=>dragTargetTick);
        assert.ok(Math.abs(target-total*.65)<3);assert.equal(await text('playTime'),target+'t');
        await p.mouse.up();assert.equal(await p.evaluate(()=>previewCurrentTick),target);
        await p.click('#stopBtn');assert.equal(await text('playTime'),'0t');
        await p.click('#goalRs');await p.click('#tabNotes');
        const redstone=await p.evaluate(()=>previewSongLength);
        assert.notEqual(redstone,total);assert.equal(await text('endTime'),redstone+'t');
        assert.ok((await text('rollStats')).includes(redstone+' Tick'));
        await p.reload();await load();assert.equal(await p.inputValue('#progressUnit'),'tick');
        for(const width of [768,390,320]){
            await p.setViewportSize({width,height:760});
            await p.waitForSelector(width>570?'#rollDuration':'#wfDuration');
            assert.ok(await p.evaluate(()=>{
                const bar=document.querySelector('.transport');
                const stats=document.querySelector(innerWidth>570?'#rollDuration':'#wfDuration');
                return stats.textContent.includes(previewSongLength+' Tick')&&stats.scrollWidth<=stats.clientWidth+1&&bar.scrollWidth<=bar.clientWidth+1;
            }));
        }
        assert.deepEqual(errors,[]);
    });
}
