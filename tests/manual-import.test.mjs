import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import codec from '../src/cbnd-v2.js';

const music={timePerTick:100,songLength:90,tempo:10,notes:[0,1,2,3].map((instrument,i)=>({instrument,key:48,tick:i*10,velocity:100}))};
const input={name:'Manual.cbnd',mimeType:'application/octet-stream',buffer:Buffer.from(codec.encodeV2(music))};
for(const file of ['dev.html','index.html'])test(`${file} 手动导入：触屏关闭保护、复制进度与重新解析`,async t=>{
    const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,hasTouch:true,viewport:{width:390,height:844},locale:'zh-CN',reducedMotion:'reduce'});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.goto(pathToFileURL(resolve(file)).href+'?notice=false&lang=zh-CN');
    await page.waitForSelector('body:not(.loading)');
    await page.setInputFiles('#fileInput',input);
    await page.waitForSelector('#tabImport');
    await page.evaluate(()=>{
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.lastCopy=text;}}});
        apiOnline=true;studio.publish();
    });
    const keepOpen=async(selector,close,x=2,y=2)=>{
        await page.waitForSelector(selector);
        await page.touchscreen.tap(x,y);
        assert.ok(await page.isVisible(selector),selector+' backdrop');
        await page.keyboard.press('Escape');
        assert.ok(await page.isVisible(selector),selector+' cancel');
        await page.tap(close);
        await page.waitForSelector(selector,{state:'hidden'});
    };
    for(const [button,dialog] of [['#shareBtn','#uploadDialog'],['#prefs','#preferences'],['#openLibrary','#library']]){
        await page.tap(button);
        await keepOpen(dialog,dialog+' [data-close]');
    }
    await page.evaluate(()=>document.getElementById('updateModal').showModal());
    await keepOpen('#updateModal','#modalCloseBtn');
    await page.evaluate(()=>openShareModal({name:'Fixture'},'1'));
    await keepOpen('#shareModal','#shareCloseBtn');
    await page.tap('#panelToggle');
    await keepOpen('#paramScrim','#panelToggle',388,450);
    assert.equal(await page.innerText('#tabImport'),'手动导入');
    await page.tap('#tabImport');
    assert.ok(await page.isVisible('#manualImport')&&await page.isHidden('#outputBox'));
    assert.equal(await page.locator('#importModal,#importToGameBtn').count(),0);
    const state=()=>page.evaluate(()=>[importSeq,[...importCopiedSet],copiedCommands.size]);
    const commands=()=>page.evaluate(()=>lastChainCmds.map(c=>c.cmd));
    const original=await commands();
    assert.ok(await page.isDisabled('#importReset'));
    assert.equal(await page.innerText('#importReset'),'重置复制进度');
    await page.focus('#importCanvas');
    await page.keyboard.press('Space');
    await page.waitForFunction(()=>importCopiedSet.has(0));
    assert.ok(await page.evaluate(()=>!isPlaying&&lastCopy===lastChainCmds[0].cmd));
    assert.deepEqual(await state(),[1,[0],0]);
    await page.tap('#tabCode');
    await page.tap('#cmd-block-1 .copy-btn');
    await page.waitForSelector('#cmd-block-1.copied');
    const partial=await state();
    assert.deepEqual(partial,[1,[0],1]);
    await page.tap('#goalMini');
    assert.ok(await page.isHidden('#tabImport'));
    await page.tap('#goalCmd');
    await page.tap('#tabImport');
    assert.deepEqual(await commands(),original);
    assert.deepEqual(await state(),partial);
    await page.evaluate(()=>updateRenderAndRestoreState());
    assert.deepEqual(await state(),partial);
    await page.tap('#prefs');await page.selectOption('#langSelect','ja');await page.tap('#preferences [data-close]');
    await page.tap('#tabCode');
    assert.ok(await page.isVisible('#cmd-block-1.copied'));
    await page.tap('#tabImport');
    for(const [width,height] of [[320,568],[568,320],[1280,800]]){
        await page.setViewportSize({width,height});
        await page.waitForFunction(()=>document.querySelector('.workspace').classList.contains('collapsed')===matchMedia('(max-width:720px)').matches);
        // Container query units and the backing bitmap settle after viewport resize.
        await page.waitForFunction(()=>{
            const panel=document.getElementById('manualImport');
            return panel.scrollHeight<=panel.clientHeight+1&&panel.scrollWidth<=panel.clientWidth+1&&
                importCanvas.width===Math.round(importCanvas.getBoundingClientRect().width*devicePixelRatio);
        });
        assert.ok(await page.isEnabled('#importReset'));
        const reset=await page.locator('#importReset').boundingBox();
        const next=await page.locator('#importNextBtn').boundingBox();
        assert.ok(reset.y>=next.y+next.height&&reset.y+reset.height<=height,'reset placement '+width);
        for(const id of ['manualImport','resultBar','views']){
            const [dx,dy]=await page.locator('#'+id).evaluate(el=>[el.scrollWidth-el.clientWidth,el.scrollHeight-el.clientHeight]);
            assert.ok(dx<=1&&dy<=1,`${id} overflow ${width}: ${dx},${dy}`);
        }
    }
    assert.deepEqual(await state(),partial);
    await page.setInputFiles('#fileInput',{...input,buffer:Buffer.from('invalid')});
    await page.waitForSelector('.toast.t-error');
    assert.deepEqual(await state(),partial);
    // Same number of commands, different text: clear both kinds of markers.
    await page.selectOption('#octaveShift','1');
    const shifted=await commands();
    assert.equal(shifted.length,original.length);
    assert.notDeepEqual(shifted,original);
    assert.deepEqual(await state(),[0,[],0]);
    await page.selectOption('#octaveShift','0');
    assert.deepEqual(await commands(),original);
    assert.deepEqual(await state(),[0,[],0]);
    await page.tap('#tabCode');
    assert.equal(await page.locator('.cmd-block.copied').count(),0);
    await page.tap('#cmd-block-1 .copy-btn');
    await page.tap('#tabImport');
    await page.tap('#importCanvas');
    const total=await page.evaluate(()=>lastChainCmds.length);
    for(let i=1;i<total;i++)await page.tap('#importCanvas');
    await page.waitForFunction(()=>importCopiedSet.size===lastChainCmds.length);
    await page.tap('#importCanvas');
    assert.equal((await state())[1].length,total);
    await page.tap('#importReset');
    assert.deepEqual(await state(),[0,[],0]);
    assert.ok(await page.isDisabled('#importReset'));
    await page.tap('#tabCode');
    assert.equal(await page.locator('.cmd-block.copied').count(),0);
    await page.tap('#tabImport');
    await page.tap('#importCanvas');
    await page.waitForFunction(()=>importCopiedSet.has(0));
    await page.evaluate(()=>{window.copyBefore=importCopiedSet;});
    await page.setInputFiles('#fileInput',input);
    await page.waitForFunction(()=>importCopiedSet!==copyBefore);
    assert.deepEqual(await state(),[0,[],0]);
    await page.tap('#tabCode');
    assert.equal(await page.locator('.cmd-block.copied').count(),0);
    assert.deepEqual(errors,[]);
});
