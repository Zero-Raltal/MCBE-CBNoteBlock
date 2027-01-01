import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import core from '../core.js';
import { startBrowser, upload, rename } from './browser.mjs';
import { nbs, cbnd, loop, pulses } from './fixtures.mjs';

import {worldFiles} from './world-files.mjs';

async function download(page,type,layout) {
    await page.evaluate(({type,layout}) => {
        const selector=document.getElementById('exportTypeSelect');
        selector.value=type;
        selector.dispatchEvent(new Event('change'));
        if (layout) document.querySelector('#wizL4 [data-wiz="'+layout+'"]').click();
    },{type,layout});
    // 在本机连续下载第 11 个文件时收不到事件，主动限制测试的点击频率。
    await delay(120);
    const download = page.waitForEvent('download',{timeout:10000});
    await page.click('#exportBtn');
    const handle = await download;
    const chunks=[];
    for await (const chunk of await handle.createReadStream()) chunks.push(chunk);
    const ext = type.endsWith('structure_java')?'nbt':type.endsWith('structure_be')?'mcstructure':
        type.endsWith('mcworld')?'mcworld':type==='text'?'txt':type;
    assert.ok(handle.suggestedFilename().endsWith('.'+ext),type);
    return Buffer.concat(chunks);
}

function verifyCommands(bytes,type,commands) {
    if (type==='structure_java') bytes=gunzipSync(bytes);
    if (type==='mcworld') bytes=worldFiles(bytes).get('db/000005.ldb');
    for (const command of commands) {
        assert.ok(bytes.includes(command),type+' 缺少 '+command.slice(0,80));
    }
}

async function collect(session,file,legacy=false) {
    const page = await session.page(file);
    page.on('dialog', dialog => dialog.accept());
    await page.clock.setFixedTime(new Date('2026-12-20T08:00:00Z'));
    const files = new Map();
    const add = async (type,variant,layout) => {
        const bytes = await download(page,type,layout).catch(async error => {
            console.error(file,variant,type,layout,page.errors,await page.textContent('#toastStack'));
            throw error;
        });
        files.set([variant,type,layout].filter(Boolean).join('/'),bytes);
        return bytes;
    };
    try {
        await page.check('#enableVelocity');
        await page.selectOption('#octaveShift','1');
        await upload(page,nbs,'pulse.nbs');
        await rename(page,'pulse.x');
        const expected = platform => page.evaluate(platform => {
            const {resetCmd,cycleCmd,chainCmds}=getExportData(platform);
            return [resetCmd,cycleCmd,...chainCmds.map(c=>c.cmd)];
        },platform);
        const bedrock=await expected('bedrock'),java=await expected('java');
        assert.ok(bedrock.every(c => c.includes('pulse.x')) && java.every(c => c.includes('pulse.x')));
        for (const platform of ['bedrock','java']) {
            await page.check('[name=targetPlatform][value='+platform+']');
            const target = platform==='bedrock'?bedrock:java;
            assert.deepEqual(await page.locator('#chainList pre').allTextContents(),target.slice(2));
            verifyCommands(await add('text',platform),'text',target);
            verifyCommands(await add('structure_java',platform),'structure_java',java);
            verifyCommands(await add('structure_be',platform),'structure_be',bedrock);
            verifyCommands(await add('mcworld',platform),'mcworld',bedrock);
            const binary=await add('cbnd',platform);
            if(legacy)assert.deepEqual(binary,Buffer.from([13,...cbnd.subarray(1)]));
            else{
                const source=core.parseNBS(Uint8Array.from(nbs).buffer);
                assert.deepEqual(binary,Buffer.from(core.exportToCBND(source)));
                assert.equal(core.parseCBND(Uint8Array.from(binary).buffer).tempo,12.5);
            }
            const score = core.parseScore(Uint8Array.from(await add('nbs',platform)).buffer,'nbs');
            assert.deepEqual(score.loop,loop);
            assert.equal(score.tempo,12.5);
            assert.ok(score.notes.every(n => n.key===66));
            const wav = await add('wav',platform);
            assert.equal(wav.toString('ascii',0,4),'RIFF');
            assert.equal(wav.toString('ascii',8,12),'WAVE');
            assert.equal(wav.readUInt32LE(24),48000);
            assert.equal(wav.readUInt32LE(40),wav.length-44);
            assert.ok(wav.subarray(44).some(x=>x!==0));
        }
        for (const layout of ['vertical','horizontal']) {
            verifyCommands(await add('structure_java','cmd',layout),'structure_java',java);
            verifyCommands(await add('structure_be','cmd',layout),'structure_be',bedrock);
            verifyCommands(await add('mcworld','cmd',layout),'mcworld',bedrock);
        }
        for (const style of ['default','nbs']) {
            await page.evaluate(style => {
                const el=document.getElementById('rsStyle');
                el.value=style;
                el.dispatchEvent(new Event('change'));
            },style);
            const je=gunzipSync(await add('rs_structure_java',style));
            const be=await add('rs_structure_be',style);
            const db=worldFiles(await add('rs_mcworld',style)).get('db/000005.ldb');
            assert.ok(je.includes('minecraft:note_block')&&be.includes('Music')&&db.includes('Music'));
            for (const body of [je,be,db]) assert.ok(body.includes('Export time'));
        }
        // 加上重置与循环方块后，恰好填满一层或刚跨到下一层。
        await page.selectOption('#octaveShift','0');
        for (const count of [62,63,254,255]) {
            const grid=Array.from({length:count},(_,i)=>({
                tick:i,key:42+i%25,instrument:Math.floor(i/25),velocity:100
            }));
            const buffer=Buffer.from(core.buildNBSFile(grid,count,20,null,'Grid','').bytes);
            await page.setInputFiles('#fileInput',{name:'grid.nbs',mimeType:'application/octet-stream',buffer});
            await page.waitForFunction(n=>currentFileType==='nbs'&&lastChainCmds.length===n,count);
            const types=count<64?['structure_java','structure_be']:['mcworld'];
            for (const type of types) {
                const target=await expected(type==='structure_java'?'java':'bedrock');
                assert.equal(target.length,count+2);
                verifyCommands(await add(type,'grid-'+count),type,target);
            }
        }
        await page.selectOption('#octaveShift','1');
        // 重命名确实改变了 Java 分段，检查文件内而非仅检查页面缓存。
        await rename(page,'abcdefghijklmnop');
        await page.setInputFiles('#fileInput',{name:'long.mid',mimeType:'audio/midi',buffer:pulses(800)});
        await page.waitForFunction(() => currentFileType==='midi'&&lastChainCmds.length===2);
        await rename(page,'abcdefghijklmno');
        const updated = await expected('java');
        assert.deepEqual(updated.slice(2),await page.locator('#chainList pre').allTextContents());
        for (const type of ['text','structure_java']) verifyCommands(await add(type,'long'),type,updated);
        verifyCommands(await add('structure_be','long'),'structure_be',await expected('bedrock'));
        assert.deepEqual(page.errors,[]);
        return files;
    } finally {
        await page.close();
    }
}

// Apply the exact, intentional deltas to the historical oracle, never to the
// product under test. A missing legacy value or a different byte elsewhere fails.
function reviseLegacyExport(key,bytes) {
    const from='【Mode: Instrument mapping】',to='【Mode: Default mapping】';
    const name=key.startsWith('long/')?'abcdefghijklmno':'pulse.x';
    const oldReset='scoreboard players set @a '+name+' 0';
    const reset='scoreboard players set @a '+name+' -1';
    const oldJump='scoreboard players set @a[scores={pulse.x=22..}] pulse.x 7';
    const jump='scoreboard players set @a[scores={pulse.x=20..}] pulse.x 6';
    function replace(text,old,value,count=1) {
        assert.equal(text.split(old).length,count+1,key+' missing expected occurrence of '+old);
        return text.replaceAll(old,value);
    }
    if(key.endsWith('/text')){
        let text=replace(bytes.toString(),from,to);
        if(key!=='bedrock/text')text=replace(text,oldReset,reset,2);
        if(key==='java/text')text=replace(text,oldJump,jump);
        return Buffer.from(text);
    }
    // In this fixture the affected NBT strings are short ASCII values. Retain
    // the tag names and both length bytes in the comparison.
    const string=value=>String.fromCharCode(0,value.length)+value;
    let data=gunzipSync(bytes).toString('latin1');
    if(key==='nbs/rs_structure_java'){
        const facing=string('minecraft:redstone_wall_torch')+'\x0a'+string('Properties')+'\x08'+string('facing');
        data=replace(data,facing+string('south'),facing+string('north'));
        data=replace(data,facing+string('west'),facing+string('east'));
    }else{
        data=replace(data,string(oldReset),string(reset));
        if(!key.startsWith('grid-')&&!key.startsWith('long/'))data=replace(data,string(oldJump),string(jump));
    }
    return Buffer.from(data,'latin1');
}

test('离线双页导出文件内容与跨平台指令', async t => {
    const session = await startBrowser();
    const isolated = mkdtempSync(resolve('.test-output','single-file-'));
    try {
        copyFileSync('classic/index.html',resolve(isolated,'index.html'));
        await t.test('不带参数打开独立发布页，关闭公告后离线载入并播放内置采样',async()=>{
            const page=await session.page(resolve(isolated,'index.html'),'');
            try {
                assert.equal(new URL(page.url()).search,'');
                assert.equal(await page.locator('script[src]').count(),0);
                await page.click('#modalCloseBtn');
                await upload(page,pulses(80));
                await page.click('#playBtn');
                await page.waitForFunction(()=>isPlaying&&previewCurrentTick>0&&
                    previewContext.state==='running'&&activeSources.some(s=>s.buffer?.length>0));
                await page.click('#stopBtn');
                assert.equal(await page.evaluate(()=>isPlaying),false);
                assert.deepEqual(page.errors,[]);
            } finally { await page.close(); }
        });
        const dev=await collect(session,'dev.html');
        const compare = (actual,source) => {
            assert.equal(actual.size,dev.size);
            const changed=[];
            for (const [key,bytes] of dev) {
                const expected=actual.get(key);
                if(source==='cdf6e77'&&key.endsWith('/cbnd')){
                    assert.ok(!bytes.equals(expected));
                    changed.push(key);
                }else if(source==='cdf6e77'&&(key.endsWith('/text')||key.split('/')[1]==='structure_java'||key==='nbs/rs_structure_java')){
                    assert.ok(!bytes.equals(expected),key+' should differ from cdf6e77');
                    const raw=key.endsWith('/text')?bytes:gunzipSync(bytes);
                    assert.ok(raw.equals(reviseLegacyExport(key,expected)),source+' unexpected byte difference '+key);
                    changed.push(key);
                }else assert.ok(bytes.equals(expected),source+' 字节不同 '+key);
            }
            if(source==='cdf6e77')assert.deepEqual(changed,[
                'bedrock/text','bedrock/structure_java','bedrock/cbnd','java/text','java/structure_java','java/cbnd',
                'cmd/structure_java/vertical','cmd/structure_java/horizontal','nbs/rs_structure_java',
                'grid-62/structure_java','grid-63/structure_java','long/text','long/structure_java'
            ]);
            t.diagnostic(source+' 与开发页逐字节相同 '+(dev.size-changed.length)+' 份'+
                (changed.length?'，另有 '+changed.length+' 份仅含已断言的 CBND 版本、映射标题、Java 计分或火把朝向差异':''));
        };
        compare(await collect(session,resolve(isolated,'index.html')),'独立 index.html');
        if (process.argv.includes('--compare')) {
            const old = await startBrowser(true);
            try { compare(await collect(old,'dev.html',true),'cdf6e77'); }
            finally { await old.close(); }
        }
    } finally {
        await session.close();
        rmSync(isolated,{recursive:true,force:true});
    }
});
