import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { baseline, startBrowser, upload, rename, probe, enablePlayback } from './browser.mjs';
import { manual, pulses, cbnd, nbs, loop, noteSet } from './fixtures.mjs';
import codec from '../src/cbnd-v2.js';

let browser;
before(async () => { browser = await startBrowser(); });
after(async () => { await browser?.close(); });

for (const file of ['dev.html','index.html']) {
    function check(name, fn) {
        test(file + ' · ' + name, async t => {
            const page = await browser.page(file);
            t.after(() => page.close());
            await probe(page,file);
            await fn(page,t);
            assert.deepEqual(page.errors,[]);
        });
    }

    check('语言与主题保留手动输入、已复制按钮及播放位置', async (page,t) => {
        await page.check('#enableVelocity');
        await upload(page,manual);
        assert.equal(await page.locator('#chainList pre').count(),4);
        await page.click('#cmd-block-0 button');
        await page.click('#importToGameBtn');
        await page.click('#importCanvas');
        await page.click('#importCanvas');
        await page.click('#importCloseBtn');
        await page.click('#progressBar',{position:{x:30,y:2}});
        const state = () => page.evaluate(() => {
            const {index,copied,tick} = readState();
            return { index,copied,tick,button:!!document.querySelector('#cmd-block-0.copied button.copied') };
        });
        const initial = await state();
        assert.equal(initial.index,2);
        assert.deepEqual(initial.copied,[0,1]);
        assert.ok(initial.button && initial.tick > 0);
        const body = await page.locator('#chainList pre').allTextContents();
        await page.selectOption('#themeSelect','light');
        assert.deepEqual(await state(),initial);
        await page.evaluate(() => resetCalls());
        await page.selectOption('#langSelect','zh-CN');
        await page.click('#importToGameBtn');
        const updated = await state();
        t.diagnostic(JSON.stringify({initial,updated}));
        assert.deepEqual(await page.locator('#chainList pre').allTextContents(),body);
        assert.deepEqual(updated, baseline ? {index:0,copied:[],tick:initial.tick,button:false} : initial);
        if (!baseline) {
            assert.equal((await page.locator('#cmd-block-0 button').innerText()).trim(),'已复制');
            assert.equal(await page.evaluate(() => calls.commands),0);
        }
    });

    if (!baseline) check('播放中切换四种语言和自动检测，不重启时钟、不请求曲库', async page => {
        await upload(page,nbs,'pulse.nbs');
        await enablePlayback(page);
        const result = await page.evaluate(() => {
            const el = id => document.getElementById(id);
            wizSetFromType('rs_structure_java');
            seekToTick(7);
            startPreview();
            const timer=previewTimer,start=playbackStartTime;
            const commands=lastChainCmds,index=previewNotesByTick,highlight=chainCmdByTick;
            const pre=el('cmd-block-0').querySelector('pre');
            const geometry=getRedstoneGeometry();
            const row=el('cmd-block-'+(commands.length-1));
            const wizard=JSON.stringify(WIZ);
            const samples=[];
            let requests=0;
            window.fetch=()=>{ requests++;throw Error('意外的联网操作'); };
            el('playlistModal').classList.remove('hidden');
            apiDisplayedPage={params:{page:1,query:''},data:{items:[],totalPages:1,total:0}};
            el('playlistJump').value='8';
            el('apiUploadName').value='Draft';
            el('apiUploadName').dispatchEvent(new Event('input'));
            wavProgress(0.45);
            resetCalls();
            for(const lang of ['zh-CN','zh-TW','ja','en','auto']){
                setLanguage(lang);
                samples.push({
                    clock:isPlaying&&previewCurrentTick===7&&previewTimer===timer&&playbackStartTime===start,
                    retained:commands===lastChainCmds&&index===previewNotesByTick&&highlight===chainCmdByTick&&
                        pre===el('cmd-block-0').querySelector('pre')&&geometry===redstoneCache.layout,
                    labels:row.querySelector('b').textContent===t('2b48')&&
                        el('playBtn').innerText.includes(t('44f9'))&&el('stopBtn').innerText.includes(t('4b7f'))&&
                        el('wfNoteCount').textContent===t('0cee',{n:4})&&
                        el('stats').textContent.includes(t('0cee',{n:4}))&&
                        el('playlistList').textContent===t('9380'),
                    controls:JSON.stringify(WIZ)===wizard&&el('wavProgressText').textContent==='45%'&&
                        el('playlistJump').value==='8'&&el('apiUploadName').value==='Draft'
                });
            }
            return {samples,requests,calls};
        });
        assert.equal(result.requests,0);
        for (const sample of result.samples) assert.deepEqual(sample,{clock:true,retained:true,labels:true,controls:true});
        assert.ok(Object.values(result.calls).every(n => n===0));
        await page.waitForFunction(() => previewCurrentTick!==7);
        assert.equal(await page.evaluate(() => isPlaying),true);
    });

    check('Java 改名重新分段，标题、时间、正文、复制与高亮同步', async (page,t) => {
        const long = 'abcdefghijklmnop', shorter = long.slice(0,-1);
        await page.check('[name=targetPlatform][value=java]');
        await rename(page,long);
        await upload(page,pulses(800));
        const state = () => page.evaluate(() => {
            const {cmds,byTick} = readState();
            const blocks = [...document.querySelectorAll('#chainList .cmd-block')];
            return {
                counts:cmds.map(c => c.tickCount),
                titles:blocks.map(b => +b.querySelector('.cmd-header').textContent.match(/(\d+) times/)[1]),
                time:blocks.map((b,i) => b.lastElementChild.textContent === 'Time points: ' +
                    cmds[i].ticks.slice(0,20).join(', ') + ' ... total ' + cmds[i].tickCount),
                bodies:blocks.every((b,i) => b.querySelector('pre').textContent === cmds[i].cmd),
                boundary:byTick.get(1390)
            };
        });
        // Wait for the audio context before testing synchronous start/pause at the boundary.
        if (!baseline) await enablePlayback(page);
        await page.evaluate(() => {
            jump(1390);
            document.getElementById('playBtn').click();
            document.getElementById('playBtn').click();
        });
        const playing = () => page.locator('#chainList .playing').getAttribute('id');
        assert.equal(await playing(),'cmd-block-1');
        const initial = await state();
        await page.evaluate(() => resetCalls());
        await rename(page,shorter);
        const updated = await state();
        const counts = await page.evaluate(() => calls);
        t.diagnostic(JSON.stringify({initial,updated,counts}));
        assert.deepEqual(initial,{counts:[695,105],titles:[695,105],time:[true,true],bodies:true,boundary:[1]});
        assert.deepEqual(updated,{counts:[710,90],titles:baseline ? [695,105] : [710,90],
            time:baseline ? [false,false] : [true,true],bodies:true,boundary:[0]});
        assert.equal(await playing(),baseline ? 'cmd-block-1' : 'cmd-block-0');
        assert.equal(counts.commands,1);
        if (!baseline) {
            assert.equal(counts.indexes,0);
            assert.equal(counts.waterfall,0);
            assert.equal(counts.layout,0);
        }
        for (const selector of ['#chatAddObj','#chatSetZero','#pulseReset','#cycleCmd pre','#cmd-block-0 pre','#cmd-block-1 pre']) {
            const value = await page.textContent(selector);
            assert.ok(value.includes(shorter) && !value.includes(long),selector);
        }
        await page.click('#cmd-block-1 button');
        assert.equal(await page.evaluate(() => copiedText),await page.textContent('#cmd-block-1 pre'));
    });

    if (!baseline) check('连锁条数增减、输入失焦直接复制、播放中改名', async page => {
        await page.check('[name=targetPlatform][value=java]');
        await upload(page,pulses(800));
        await page.click('#cmd-block-0 button');
        await page.click('#importToGameBtn');
        await page.click('#importCanvas');
        await page.click('#importCloseBtn');
        await page.fill('#scoreboardName','abcdefghijklmnop');
        // 鼠标按下导致计分板框失焦；此时按钮必须仍能收到 click。
        await page.click('#cmd-block-0 button');
        assert.equal(await page.locator('#chainList .cmd-block').count(),2);
        assert.equal(await page.evaluate(() => copiedText),await page.textContent('#cmd-block-0 pre'));
        assert.equal(await page.evaluate(() => importCopiedSet.size),0);
        await page.click('#cmd-block-1 button');
        assert.equal(await page.locator('#chainList .copied.copy-btn').count(),2);
        await enablePlayback(page);
        const result = await page.evaluate(() => {
            const input=document.getElementById('scoreboardName');
            const notes=previewNotes,byTick=previewNotesByTick,buckets=waterfallBuckets;
            const groups=lastCompilation.prepared.groups;
            seekToTick(1390);
            startPreview();
            const timer=previewTimer,start=playbackStartTime;
            resetCalls();
            input.value='!t ';
            input.dispatchEvent(new Event('change'));
            input.dispatchEvent(new Event('blur'));
            flushScoreboardUpdate();
            updateRenderAndRestoreState();
            const snapshot={
                commands:calls.commands,java:calls.java,ticks:calls.ticks,
                reused:notes===previewNotes&&byTick===previewNotesByTick&&byTick===waterfallBuckets&&
                    buckets===waterfallBuckets&&groups===lastCompilation.prepared.groups,
                playing:isPlaying&&timer===previewTimer&&start===playbackStartTime&&previewCurrentTick===1390,
                highlighted:document.querySelector('#chainList .playing')?.id
            };
            pausePreview();
            return snapshot;
        });
        assert.deepEqual(result,{commands:1,java:1,ticks:800,reused:true,playing:true,highlighted:'cmd-block-0'});
        assert.equal(await page.locator('#chainList .cmd-block').count(),1);
        assert.equal(await page.locator('#chainList .copied').count(),0);
        assert.equal(await page.inputValue('#scoreboardName'),'t');
        await page.click('#copyAll');
        assert.equal(await page.evaluate(() => copiedText),await page.textContent('#cmd-block-0 pre'));
    });

    if (!baseline) check('垂直高度按导出平台的分段数判断，改名更新提示，翻译与重复导出复用结果', async page => {
        const result=await page.evaluate(() => {
            // 378 组音符。16 字符名称使 Java 的一组额外分段，加上两个头部方块刚好超高。
            const notes=Array.from({length:700},(_,i)=>({tick:i*2,key:54,instrument:0,velocity:100}));
            for(let instrument=0;instrument<16;instrument++){
                for(let key=42;key<=66&&notes.length<1077;key++){
                    if(instrument!==0||key!==54)notes.push({tick:0,key,instrument,velocity:100});
                }
            }
            const input=document.getElementById('scoreboardName');
            input.value='abcdefghijklmnop';
            handleFile(buildNBSFile(notes,1400,20,null).bytes.buffer,'nbs');
            const hint=document.getElementById('blockLayoutHint');
            const showsWarning=()=>hint.style.display==='block'&&hint.textContent===t('886b',{h:385,maxHeight:319});
            const visible=lastChainCmds;
            resetCalls();
            wizSetFromType('structure_java');
            wizSelect(4,'vertical');
            const java=getExportData('java').chainCmds;
            const before=[visible.length,java.length,showsWarning(),calls.commands];
            resetCalls();
            setLanguage('zh-CN');
            const lang=[showsWarning(),calls.commands,calls.layout];
            const reuse=getExportData('java').chainCmds===java&&lastChainCmds===visible&&calls.commands===0;
            input.value='abcdefghijklmno';
            flushScoreboardUpdate();
            const shorter=getExportData('java').chainCmds;
            const after=[shorter.length,hint.textContent,hint.style.display,calls.commands,calls.indexes,calls.waterfall];
            // 反向跨平台，预览超高，但导出的基岩版未超高。
            wizSetFromType('structure_be');
            document.querySelector('[name=targetPlatform][value=java]').click();
            input.value='abcdefghijklmnop';
            flushScoreboardUpdate();
            wizSelect(4,'vertical');
            const reverse=[lastChainCmds.length,getExportData('bedrock').chainCmds.length,hint.textContent];
            return {before,lang,reuse,after,reverse};
        });
        assert.deepEqual(result,{before:[378,379,true,1],lang:[true,0,0],reuse:true,
            after:[378,'','none',2,0,0],reverse:[379,378,'']});
    });

    if (!baseline) check('分批渲染过程中切语言并改名，不残留过期片段', async page => {
        const count = await page.evaluate(() => {
            const notes=Array.from({length:480},(_,i) =>
                ({tick:0,key:42+i%30,instrument:Math.floor(i/30),velocity:100}));
            handleFile(buildNBSFile(notes,1,20,null).bytes.buffer,'nbs');
            const initial=document.getElementById('chainList').children.length;
            setLanguage('ja');
            document.getElementById('scoreboardName').value='next';
            flushScoreboardUpdate();
            setLanguage('zh-CN');
            return initial;
        });
        assert.equal(count,200);
        await page.waitForFunction(() => document.querySelectorAll('#chainList pre').length===480);
        assert.ok(await page.evaluate(() => {
            const blocks=Array.from(document.getElementById('chainList').children);
            return blocks.length===lastChainCmds.length&&blocks.every((b,i) =>
                b.id==='cmd-block-'+i&&b.querySelector('pre').textContent===lastChainCmds[i].cmd&&
                b.querySelector('pre').textContent.includes('next=')&&
                b.querySelector('button').innerText.trim()===t('658f')&&
                b.querySelector('.cmd-header').textContent.includes(t('5bf6',{n:1})));
        }));
    });

    if (!baseline) check('按变更范围更新试听索引，异步复制不得标记新指令', async page => {
        await upload(page,nbs,'pulse.nbs');
        const results = await page.evaluate(async () => {
            const input=document.getElementById('scoreboardName');
            let resolve;
            navigator.clipboard.writeText=()=>new Promise(done=>resolve=done);
            document.querySelector('#cmd-block-0 button').click();
            input.value='music';
            flushScoreboardUpdate();
            resolve();
            await Promise.resolve();
            const stale=!!document.querySelector('#cmd-block-0.copied');
            const steps=[];
            const change=fn=>{
                resetCalls();
                fn();
                steps.push([calls.commands,calls.indexes,calls.waterfall,calls.layout,waterfallBuckets===previewNotesByTick]);
            };
            const shift=value=>{
                const el=document.getElementById('octaveShift');
                el.value=value;
                el.dispatchEvent(new Event('change'));
            };
            change(()=>document.getElementById('enableVelocity').click());
            change(()=>document.querySelector('[name=soundMode][value=harp]').click());
            change(()=>shift('1'));
            change(()=>document.querySelector('[name=targetPlatform][value=java]').click());
            change(()=>shift('-1'));
            change(()=>shift('-1'));
            change(()=>document.querySelector('[name=targetPlatform][value=bedrock]').click());
            return {steps,stale};
        });
        assert.equal(results.stale,false);
        const commandsOnly=[1,0,0,0,true],notesChanged=[1,1,1,0,true];
        assert.deepEqual(results.steps,[commandsOnly,commandsOnly,commandsOnly,notesChanged,notesChanged,[0,0,0,0,true],notesChanged]);
    });

    check('CBND 下载与投稿前编码保留缓存音高', async (page,t) => {
        await upload(page,pulses(1,0));
        const keys = () => page.evaluate(() => {
            const {notes,preview,cmds} = readState();
            return [notes[0].key,preview[0].key,cmds[0].key];
        });
        assert.deepEqual(await keys(),[-12,-12,-12]);
        await page.click('[data-wiz=cbnd]');
        if (!baseline) assert.equal(await page.locator('#cbndVersion').count(),0);
        const download = page.waitForEvent('download');
        await page.click('#exportBtn');
        const bytes = [];
        for await (const chunk of await (await download).createReadStream()) bytes.push(...chunk);
        const downloaded = await keys();
        t.diagnostic(JSON.stringify({downloaded,bytes}));
        assert.deepEqual(downloaded,[-12,-12,baseline ? 0 : -12]);
        if (!baseline) {
            assert.equal(codec.versionOf(bytes),2);
            assert.deepEqual(codec.decodeV2(bytes),{tempo:20,songLength:20,loop:null,
                notes:[{instrument:0,tick:0,key:-12,velocity:100}]});
        }
        if (!baseline || await page.evaluate(() => typeof apiBuildCBNDBytes === 'function')) {
            // 重新导入使投稿入口也从未编码过的缓存开始。不发送请求。
            const api = await page.evaluate(() => {
                handleFile(currentFileArrayBuffer,'midi');
                return Array.from(apiBuildCBNDBytes());
            });
            assert.deepEqual(api,bytes);
            assert.deepEqual(await keys(),downloaded);
            assert.equal(await page.evaluate(data => parseCBND(Uint8Array.from(data).buffer).notes[0].key,bytes),baseline ? 0 : -12);
        }
    });

    if (!baseline) check('本地与曲库缓冲区共用解析路径，MIDI 重置作者和循环', async page => {
        await upload(page,nbs,'pulse.nbs');
        const state = () => page.evaluate(() => ({
            title:currentSongName,author:currentSongAuthor,loop:currentLoop,
            length:previewSongLength,ms:previewTimePerTick,snap:!document.getElementById('enableSnap').disabled,
            commands:lastChainCmds.map(c => c.cmd)
        }));
        const local = await state();
        assert.equal(local.title,'Pulse');
        assert.equal(local.author,'测');
        assert.deepEqual(local.loop,loop);
        assert.equal(local.ms,80);
        assert.equal(local.snap,false);
        await page.evaluate(() => loadAndParseBuffer(currentFileArrayBuffer,'nbs','pulse.nbs','online',false));
        assert.deepEqual(await state(),local);
        await page.setInputFiles('#fileInput',{name:'pulse.cbnd',mimeType:'application/octet-stream',buffer:cbnd});
        await page.waitForFunction(()=>currentFileType==='cbnd');
        const localCBND=await state();
        await page.evaluate(data => loadAndParseBuffer(Uint8Array.from(data).buffer,'cbnd','pulse.cbnd','online',false),[...cbnd]);
        const imported = await state();
        assert.deepEqual(imported,localCBND);
        assert.deepEqual(imported.commands,local.commands);
        assert.equal(imported.ms,50);
        assert.equal(imported.title,'CBND import');
        await page.evaluate(data => handleFile(Uint8Array.from(data).buffer,'midi'),[...pulses(4)]);
        const midi = await state();
        assert.equal(midi.snap,true);
        assert.equal(midi.loop,null);
        assert.equal(midi.author,'');
        assert.equal(midi.title,'MIDI import');
        assert.equal(midi.length,26);
        await page.uncheck('#enableSnap');
        assert.deepEqual(await state(),midi);
        assert.equal(await page.evaluate(() => isPlaying),false);
    });

    if (!baseline) check('网页自定义音效保留原输入过滤，直接调用两个核心入口保留命名空间',async page=>{
        await upload(page,pulses(1));
        await page.check('[name=soundMode][value=custom]');
        const id='my_pack:instrument.note';
        await page.fill('#customSoundInput',id);
        await page.locator('#customSoundInput').blur();
        assert.equal(await page.inputValue('#customSoundInput'),'mypackinstrument.note');
        const actual=await page.evaluate(id=>{
            const groups=groupNotesByInstrumentAndPitch(currentNotes);
            const legacy=generateCommands(groups,0,true,id,false);
            const modern=CBNoteCore.compileScore(currentNotes,{soundMode:'custom',customSoundKey:id});
            return [lastChainCmds[0].sound,legacy.chainCmds[0].sound,modern.chainCmds[0].sound];
        },id);
        assert.deepEqual(actual,['mypackinstrument.note',id,id]);
    });

    if (!baseline) check('预览与两平台导出使用同一组参数，跨平台不覆盖页面', async page => {
        await upload(page,nbs,'pulse.nbs');
        await page.selectOption('#octaveShift','-2');
        await page.check('#enableVelocity');
        await page.check('[name=soundMode][value=custom]');
        await page.fill('#customSoundInput','note.!pling');
        await page.locator('#customSoundInput').blur();
        await rename(page,'a-1');
        const compare = async platform => {
            const result = await page.evaluate(platform => {
                const before=lastChainCmds;
                const target=platform==='java'?'bedrock':'java';
                const visible=getExportData(platform);
                const cross=getExportData(target);
                const expected=compileScore(currentNotes,readCommandOptions(target));
                const legacy=generateChainCmdsForPlatform(target);
                const override=generateChainCmdsForPlatform(target,readCommandOptions(platform));
                return {
                    reused:visible.chainCmds===before, untouched:before===lastChainCmds,
                    match:[legacy,override,cross.chainCmds].every(cmds=>JSON.stringify(cmds)===JSON.stringify(expected.chainCmds)),
                    current:visible.chainCmds.map(c=>c.cmd), target:cross.chainCmds.map(c=>c.cmd),
                    name:cross.name,cycle:cross.cycleCmd
                };
            },platform);
            assert.ok(result.reused && result.untouched && result.match);
            assert.equal(result.name,'a-1');
            assert.equal(result.cycle,'scoreboard players add @a a-1 1');
            assert.deepEqual(result.current,await page.locator('#chainList pre').allTextContents());
            assert.ok(result.target.every(cmd => cmd.includes('a-1')));
            // 独立检查原版七参数入口。它保留页面职责，输出与显式编译一致。
            const legacyView=await page.evaluate(()=>{
                const options=readCommandOptions();
                const ok=renderResults(currentNotes,previewSongLength,currentSongName,options.octaveShift,
                    options.soundMode!=='multi',previewTimePerTick,options.customSoundKey);
                resetCalls();
                updateRenderAndRestoreState();
                return {ok,body:lastChainCmds.map(c=>c.cmd),rebuilds:calls.commands,
                    reused:getExportData(options.platform).chainCmds===lastChainCmds};
            });
            assert.deepEqual(legacyView,{ok:true,body:result.current,rebuilds:0,reused:true});
            return result;
        };
        const custom = await compare('bedrock');
        assert.match(custom.current[0],/playsound note\.pling /);
        assert.match(custom.target[0],/playsound minecraft:block\.note_block\.harp /);
        await page.check('[name=soundMode][value=harp]');
        await page.check('[name=targetPlatform][value=java]');
        const java = await compare('java');
        assert.deepEqual(java.current,custom.target);
        await page.check('[name=targetPlatform][value=bedrock]');
        assert.deepEqual((await compare('bedrock')).current,java.target);
    });

    if (!baseline) for (const platform of ['bedrock','java']) {
        check('CBND · ' + platform + ' 预览下下载、投稿前重复编码与循环标记', async page => {
            await page.check('[name=targetPlatform][value=' + platform + ']');
            await page.check('#enableVelocity');
            await upload(page,nbs,'pulse.nbs');
            const api = await page.evaluate(() => {
                [currentNotes,previewNotes,lastChainCmds].forEach(items => {
                    items.forEach(item => {
                        if (item.ticks) Object.freeze(item.ticks);
                        Object.freeze(item);
                    });
                    Object.freeze(items);
                });
                Object.freeze(currentLoop);
                resetCalls();
                const bytes = apiBuildCBNDBytes();
                const without = CBNoteCore.exportToCBND({notes:currentNotes,tempo:12.5,songLength:21});
                return {
                    first:[...bytes], second:[...apiBuildCBNDBytes()], without:[...without],
                    loop:parseCBND(bytes.buffer).loop, omitted:parseCBND(without.buffer).loop
                };
            });
            assert.equal(codec.versionOf(api.first),2);
            const score=codec.decodeV2(api.first);
            const notes=noteSet.map((note,i)=>i ? note : {...note,velocity:16});
            assert.deepEqual({...score,notes:score.notes.slice().sort((a,b)=>a.tick-b.tick)},
                {tempo:12.5,songLength:21,loop,notes,songName:'Pulse',songAuthor:'测'});
            assert.deepEqual(codec.decodeV2(api.without),{tempo:12.5,songLength:21,notes:score.notes,loop:null});
            assert.deepEqual(api.second,api.first);
            assert.deepEqual(api.loop,loop);
            assert.equal(api.omitted,null);
            await page.click('[data-wiz=cbnd]');
            assert.equal(await page.locator('#cbndVersion').count(),0);
            const download = page.waitForEvent('download');
            await page.click('#exportBtn');
            const bytes = [];
            for await (const chunk of await (await download).createReadStream()) bytes.push(...chunk);
            assert.deepEqual(bytes,api.first);
            assert.equal(await page.evaluate(() => calls.commands),0);
        });
    }

    if (!baseline) check('红石布局复用、失效与导出时告示牌更新', async page => {
        await upload(page,nbs,'pulse.nbs');
        const counts = await page.evaluate(() => {
            const steps = [];
            const step = fn => { resetCalls();fn();steps.push(calls.layout); };
            const change = (id,value,event='change') => {
                const el=document.getElementById(id);
                el.value=value;
                el.dispatchEvent(new Event(event));
            };
            step(() => change('rsRowLen','32')); // 未选格式
            step(() => wizSetFromType('rs_structure_java'));
            step(() => { wizRender();updateRedstoneInfo();wizSetFromType('rs_structure_be'); });
            step(() => change('rsRowLen','48'));
            step(() => change('rsNotesPerRow','8')); // 非 NBS 样式
            step(() => change('rsStyle','nbs'));
            step(() => change('rsRowLen','64'));
            step(() => change('rsNotesPerRow','16'));
            step(() => change('rsSupportBlock','stone','input')); // 规范化后仍为 stone
            step(() => change('rsSupportBlock','gold_block','input'));
            step(() => document.getElementById('enableVelocity').click());
            step(() => document.querySelector('[name=targetPlatform][value=java]').click());
            step(() => document.querySelector('[name=soundMode][value=harp]').click());
            step(() => change('octaveShift','1'));
            step(() => handleFile(currentFileArrayBuffer,'nbs')); // 相同设置，新文件
            return steps;
        });
        assert.deepEqual(counts,[0,1,0,1,0,1,0,1,0,1,0,0,1,1,1]);
        const sign = await page.evaluate(() => {
            resetCalls();
            const geometry=getRedstoneGeometry();
            const text = layout => layout.blocks.find(b => b.t==='sign').text;
            const first=buildCurrentRedstoneLayout();
            setLanguage('zh-CN');
            const second=buildCurrentRedstoneLayout();
            return { first:text(first),second:text(second),cached:text(geometry),layout:calls.layout };
        });
        assert.match(sign.first,/Export time/);
        assert.match(sign.second,/导出时间/);
        assert.equal(sign.cached,'');
        assert.equal(sign.layout,0);
    });

    for (const size of [400,800]) {
        check('Java ' + size + ' 脉冲 · 红石导出与语言刷新调用次数', async (page,t) => {
            await page.check('[name=targetPlatform][value=java]');
            await upload(page,pulses(size));
            const body = await page.locator('#chainList pre').allTextContents();
            assert.equal(body.length,1);
            async function change(id,value) {
                return page.evaluate(([id,value]) => {
                    const el = document.getElementById(id);
                    el.value = value;
                    resetCalls();
                    const start = performance.now();
                    el.dispatchEvent(new Event('change',{bubbles:true}));
                    return {...calls,ms:performance.now()-start};
                },[id,value]);
            }
            const noWizard = await change('langSelect','ja');
            await page.click('[data-wiz=rs]');
            await page.click('#wizL2 [data-wiz=java]');
            await page.click('#wizL3Java [data-wiz=structure]');
            const info = await page.textContent('#rsInfo');
            const theme = await change('themeSelect','light');
            const lang = await change('langSelect','zh-CN');
            t.diagnostic(JSON.stringify({noWizard,theme,lang}));
            assert.notEqual(await page.textContent('#rsInfo'),info);
            assert.deepEqual(await page.locator('#chainList pre').allTextContents(),body);
            assert.equal(theme.java + theme.commands + theme.layout,0);
            for (const item of [noWizard,lang]) {
                assert.equal(item.java,baseline ? size+1 : 0);
                assert.equal(item.ticks,baseline ? size*(size+3)/2 : 0);
                assert.equal(item.commands,baseline ? 1 : 0);
                assert.equal(item.layout,baseline ? (item === lang ? 3 : 1) : 0);
                if (!baseline) assert.equal(item.indexes + item.waterfall,0);
            }
        });
    }
}
