import core from '../core.js';
import codec from '../src/cbnd-v2.js';
import {commandColumns} from './world-files.mjs';
// 从磁盘独立打开两种 UI 的编辑页和单文件页，联网能力只由本地替身提供。
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {mkdtempSync,copyFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {midi,pulses,cbnd,nbs} from './fixtures.mjs';

let browser;
before(async()=>{browser=await chromium.launch(process.env.CHROME_PATH?
    {executablePath:process.env.CHROME_PATH}:{channel:'chrome',args:['--mute-audio']});});
after(async()=>browser?.close());
const pulse=midi([0,192,3,...Array.from({length:4},()=>[0,144,60,90,10,128,60,0]).flat()],100);
const hash=b=>createHash('sha256').update(b).digest('hex');
const input=(page,buffer,name='Impulse.mid')=>page.setInputFiles('#fileInput',{name,mimeType:'audio/midi',buffer});
const mode=(page,value)=>page.locator('[name=soundMode][value="'+value+'"]').evaluate(el=>el.click());
const draft=page=>page.evaluate(()=>Object.values(apiReadUploadDraft()));
async function start(t,file,extra='',initScript,quota={},online={}){
    let path=resolve(file);
    if(file.endsWith('index.html')){
        const isolated=mkdtempSync(resolve(tmpdir(),'cbnote-single-'));
        path=resolve(isolated,'only.html');
        copyFileSync(file,path);
        t.after(()=>rmSync(isolated,{recursive:true,force:true}));
    }
    const page=await browser.newPage({offline:true,locale:'zh-CN',serviceWorkers:'block'});
    const errors=[],checks=[],posts=[];
    page.setDefaultTimeout(7000);
    page.on('pageerror',e=>errors.push(e.message));
    t.after(async()=>{await page.context().close();assert.deepEqual(errors,[]);});
    await page.route(/^https?:/,route=>{
        const req=route.request(),url=new URL(req.url());
        if(url.hostname!=='api.c.zero0.asia')return route.abort();
        const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'};
        if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
        function reply(payload){return route.fulfill({headers,json:{ok:true,...payload}});}
        switch(url.pathname){
            case '/api/health':return reply({count:0});
            case '/api/songs':return reply({items:[{id:72,name:'Retry',sec:5,group:1,tempo:20,...online.meta}],
                total:1,totalPages:1,sha256:'synthetic'});
            case '/api/song/72':return reply({data:{id:72,name:'Shared',sec:73,group:23,loop:true,downloads:4,...online.meta}});
            case '/api/download/72':return route.fulfill({headers,body:online.bytes||cbnd,contentType:'application/octet-stream'});
            case '/api/random':return reply({data:[]});
            case '/api/upload/quota':return reply({data:{},...quota});
            case '/api/upload/check':
                checks.push(url.searchParams.get('sha256'));
                if(online.dedupe&&checks.length>1&&checks.at(-1)===checks[0])return reply({exists:true,where:'library'});
                return reply({exists:false});
            case '/api/upload':
                if(online.dedupe)online.headers.push(req.headers()['x-content-sha256']);
                posts.push({query:Object.fromEntries(url.searchParams),bytes:req.postDataBuffer()});
                return reply({id:9876,status:'pending'});
            default:return route.abort();
        }
    });
    if(initScript)await page.addInitScript(initScript);
    await page.goto(pathToFileURL(path).href+'?lang=zh-CN&notice=false'+extra);
    await page.waitForFunction(()=>apiOnline===true&&!document.body.classList.contains('loading'));
    return {page,checks,posts};
}
async function download(page,studio){
    if(studio){
        await page.click('#goalMedia');
        await page.click('#asCbnd');
    }else await page.selectOption('#exportTypeSelect','cbnd',{force:true});
    const [saved]=await Promise.all([page.waitForEvent('download'),page.click('#exportBtn')]);
    assert.equal(saved.suggestedFilename(),'Impulse.cbnd');
    return readFileSync(await saved.path());
}
for(const studio of [true,false])for(const leaf of ['dev.html','index.html']){
    const file=(studio?'':'classic/')+leaf;
    test(file+' CBND v2 唯一导出、微调、v1 升级与投稿许可剥离',async t=>{
        const {page,posts,checks}=await start(t,file,'',undefined,{cbndVersions:[1]});
        const notes=Array.from({length:512},(_,tick)=>({tick,instrument:0,key:54,velocity:[100,16,127,80][tick%4],pitch:[25,-25,0,50][tick%4]}));
        const original=codec.encodeV2({tempo:12.25,songLength:80000,notes,originalAuthor:'原作',description:'example',extensions:[[222,Uint8Array.of(1,2)]]});
        assert.ok(original[5]&8);
        await input(page,Buffer.from(original),'Draft.cbnd');
        await page.waitForFunction(()=>currentFile?.name==='Draft');
        if(studio){await page.click('#goalMedia');await page.click('#asCbnd');}
        else await page.click('[data-wiz=cbnd]');
        assert.equal(await page.locator('#cbndVersion').count(),0);
        await page.click('#cbndCredits summary');
        await page.fill('#cbnd_songName','脉冲');await page.fill('#cbnd_songAuthor','制谱');
        await page.selectOption('#cbnd_sourceType','2');await page.selectOption('#cbnd_licenseType','3');await page.fill('#cbnd_source','Credit');
        const save=async()=>{const [d]=await Promise.all([page.waitForEvent('download'),page.click('#exportBtn')]);return readFileSync(await d.path())};
        const saved=await save(),score=codec.decodeV2(saved);
        assert.deepEqual(score,{...codec.decodeV2(original),songName:'脉冲',songAuthor:'制谱',sourceType:2,licenseType:3,source:'Credit'});
        assert.deepEqual(await draft(page),['Draft','','','']);
        const linked=Buffer.from(codec.encodeV2({...score,licenseURL:'https://example.org/rights'}));
        await input(page,linked,'Reload.cbnd');await page.waitForFunction(()=>currentFile?.name==='Reload');
        assert.deepEqual(await draft(page),['脉冲','2','3','Credit']);
        assert.equal(await page.inputValue('#cbnd_songAuthor'),'制谱');
        assert.deepEqual(await save(),linked);
        assert.equal(await page.evaluate(()=>new Set(scores.commandsFor('bedrock').filter(c=>!c.isLoop).map(c=>c.pitch)).size),4);
        if(studio)await page.click('#playMenu + #shareBtn[aria-haspopup=dialog]');
        await page.selectOption('#apiUploadLicenseType','4');await page.click('#apiUploadBtn');
        await page.waitForFunction(()=>document.getElementById('apiUploadStatus').textContent.includes('不一致'));
        assert.equal(checks.length,0);
        await page.selectOption('#apiUploadLicenseType','3');await page.click('#apiUploadBtn');
        await page.waitForFunction(()=>document.getElementById('apiUploadStatus').textContent.includes('9876'));
        const submission=Buffer.from(codec.encodeV2({...codec.decodeV2(original),songName:'脉冲',songAuthor:'制谱'}));
        assert.deepEqual(checks,[hash(submission)]);
        assert.deepEqual(posts,[{query:{name:'脉冲.cbnd',sourceType:'2',licenseType:'3',source:'Credit'},bytes:submission}]);
        if(studio)await page.click('#uploadDialog [data-close]');
        await input(page,saved.subarray(0,-2),'Broken.cbnd');
        await page.waitForFunction(()=>document.body.textContent.includes('CBND v2 数据不完整'));
        assert.equal(await page.evaluate(()=>currentFile.name),'Reload');
        await input(page,cbnd,'Legacy.cbnd');await page.waitForFunction(()=>currentFile?.name==='Legacy');
        assert.equal(await page.inputValue('#cbnd_songAuthor'),'');
        const upgraded=await save();assert.equal(codec.versionOf(upgraded),2);
        assert.deepEqual(upgraded,Buffer.from(codec.encodeV2(core.parseCBND(Uint8Array.from(cbnd).buffer))));
    });
    test(file+' 同谱不同许可：查重与请求头使用未注入授权的原始 v2 字节，第二次不发送 POST',async t=>{
        const headers=[];
        const {page,checks,posts}=await start(t,file,'',undefined,{}, {dedupe:true,headers});
        const notes=Array.from({length:512},(_,tick)=>({tick,instrument:0,key:54,velocity:tick%2?32:80,pitch:tick%3?25:0}));
        const score={tempo:20,songLength:800,notes,originalAuthor:'原作者',description:'保留备注',extensions:[[231,Uint8Array.of(0,1,4,6)]]};
        // Simulate a server that retained a valid, non-default choice of note encoding.
        const stored=Buffer.from(codec.encodeV2(score,{compress:false}));
        assert.ok(codec.encodeV2(score)[5]&8);
        const digest=hash(stored);
        for(const [i,license] of [3,6].entries()){
            const name='Copy'+i,source='Source '+i;
            const download=Buffer.from(codec.encodeV2({...score,sourceType:2,licenseType:license,source,licenseURL:'https://example.org/'+i},{compress:false}));
            assert.notEqual(hash(download),digest);
            await input(page,download,name+'.cbnd');
            await page.waitForFunction(n=>currentFile?.name===n,name);
            if(studio)await page.click('#playMenu + #shareBtn[aria-haspopup=dialog]');
            await page.fill('#apiUploadName','Title '+i);
            await page.click('#apiUploadBtn');
            await page.waitForFunction(()=>!document.getElementById('apiUploadBtn').disabled&&!!document.getElementById('apiUploadStatus').textContent);
            assert.deepEqual(checks,Array(i+1).fill(digest));
            assert.deepEqual(headers,[digest]);
            assert.deepEqual(posts,[{query:{name:'Title 0.cbnd',sourceType:'2',licenseType:'3',source:'Source 0'},bytes:stored}]);
            assert.equal(await page.evaluate(()=>scores.current.score.licenseType),license);
            if(studio)await page.click('#uploadDialog [data-close]');
        }
    });
    for(const path of ['local','plain','api','list','missing'])test(file+' CBND 和 NBS 许可转存 '+path,async t=>{
        const isLocal=path==='local'||path==='plain';
        const local=path==='plain'?{}:{sourceType:4,licenseType:6,source:'署名\nsource',licenseURL:'https://example.org/old'};
        const api={sourceType:2,licenseType:3,source:'接口声明',licenseURL:'https://example.org/license'};
        const expected=path==='api'||path==='list'?api:local;
        const common={description:'保留原有说明 🧪',originalAuthor:'原作者'};
        const bytes=Buffer.from(codec.encodeV2({tempo:20,songLength:30,notes:[{tick:7,key:54,instrument:0}],...local,...common}));
        const {page,posts,checks}=await start(t,file,isLocal||path==='list'?'':'&shareid=72',undefined,{}, {bytes,meta:expected===api?api:{}});
        if(path==='list'){
            await page.click(studio?'#openLibrary':'#openPlaylistBtn');
            const row=page.locator('#playlistList .playlist-item').first();
            await (studio?row:row.locator('.pl-song-play')).click();
        }
        if(isLocal)await input(page,bytes,'Original.cbnd');
        await page.waitForFunction(()=>currentFileType==='cbnd');
        if(!isLocal){
            assert.deepEqual(await page.evaluate(()=>scores.current.score.licenseType??null),expected===api?3:null);
            if(path!=='list')await page.click('#shareCloseBtn');
        }
        if(studio)await page.click('#goalMedia');
        for(const format of ['cbnd','nbs']){
            await page.click(studio?(format==='cbnd'?'#asCbnd':'#asNbs'):'[data-wiz='+format+']');
            const [d]=await Promise.all([page.waitForEvent('download'),page.click('#exportBtn')]);
            const data=readFileSync(await d.path());
            if(path==='plain'){
                assert.ok(!data.includes(Buffer.from('[CBND rights]')));
                if(format==='cbnd')assert.deepEqual(data,bytes);
            }else if(format==='nbs')assert.ok(data.includes(Buffer.from(expected===api?'CC BY-SA':'CC BY-NC-SA')));
            const copy=core.parseScore(Uint8Array.from(data).buffer,format);
            for(const [k,v] of Object.entries({...common,...expected}))assert.equal(copy[k],v,k);
            if(path==='plain')for(const k of ['licenseType','licenseURL','sourceType','source'])assert.ok(!(k in copy));
        }
        assert.equal(posts.length+checks.length,0);
    });
    const actions=['local','stop','replace','online','retry','rewind'];
    if(studio)actions.push('refresh');
    for(const action of actions){
        test(file+' 首次播放等待音色，停止及换曲使旧操作失效 '+action,async t=>{
            const {page}=await start(t,file,'',()=>{
                const decode=AudioContext.prototype.decodeAudioData;
                const start=AudioBufferSourceNode.prototype.start;
                const gate=new Promise(resolve=>window.releaseDecoder=resolve);
                window.playEvents=0;
                AudioContext.prototype.decodeAudioData=function(...args){
                    return gate.then(()=>{
                        if(window.rejectDecode)throw new DOMException('fixture','EncodingError');
                        return decode.apply(this,args);
                    });
                };
                AudioBufferSourceNode.prototype.start=function(...args){
                    start.apply(this,args);
                    ++window.playEvents;
                };
            });
            if(action==='online'){
                await page.click(studio?'#openLibrary':'#openPlaylistBtn');
                const row=page.locator('#playlistList .playlist-item').first();
                await (studio?row:row.locator('.pl-song-play')).click();
                await page.waitForFunction(()=>currentSongId==='72');
            }else{
                await input(page,pulses(1),'Same.mid');
                await page.waitForFunction(()=>currentFile?.name==='Same');
                await page.click('#playBtn');
            }
            assert.equal(await page.getAttribute('#playBtn','aria-busy'),'true');
            assert.equal(await page.isEnabled('#stopBtn'),true);
            assert.equal(await page.isVisible('#audioWarning'),true);
            assert.match(await page.innerText('#audioWarningText'),/准备试听/);
            assert.deepEqual(await page.evaluate(()=>[isPlaying,window.playEvents,previewCurrentTick]),[false,0,0]);
            if(action==='rewind'){
                const bar=page.locator('#progressBar');
                await bar.click();
                assert.ok(await page.evaluate(()=>previewCurrentTick>0));
                await bar.click({position:{x:0.5,y:2}});
            }
            if(action==='refresh')await mode(page,'harp');
            const stop=['stop','rewind','refresh'].includes(action);
            if(stop){
                assert.equal(await page.evaluate(()=>previewCurrentTick),0);
                assert.equal(await page.getAttribute('#playBtn','aria-busy'),'true');
                assert.equal(await page.isDisabled('#playBtn'),true);
                assert.equal(await page.isEnabled('#stopBtn'),true);
                await page.click('#stopBtn');
                assert.equal(await page.getAttribute('#playBtn','aria-busy'),null);
                assert.equal(await page.isVisible('#audioWarning'),false);
                assert.equal(await page.isDisabled('#stopBtn'),true);
            }
            if(action==='replace'){
                await input(page,pulses(2),'Same.mid');
                await page.waitForFunction(()=>currentNotes.length===2);
            }
            // The sample decoder can complete well after the initial activation window.
            if(action==='local'&&leaf==='index.html')await page.waitForTimeout(1600);
            await page.evaluate(reject=>{
                window.rejectDecode=reject;
                window.releaseDecoder();
            },action==='retry');
            if(action==='retry'){
                await page.waitForFunction(()=>getAudioSampleState().status==='failed'&&!document.getElementById('playBtn').disabled);
                assert.equal(await page.isVisible('#retrySamples'),true);
                await page.evaluate(()=>{window.rejectDecode=false;});
                await page.click('#retrySamples');
            }
            await page.waitForFunction(()=>getAudioSampleState().status==='ready'&&!document.getElementById('playBtn').disabled);
            if(stop||action==='replace'||action==='retry'){
                assert.deepEqual(await page.evaluate(()=>[isPlaying,window.playEvents,previewCurrentTick]),[false,0,0]);
                await page.click('#playBtn');
            }
            await page.waitForFunction(()=>window.playEvents>0);
            if(action==='local')assert.equal(await page.evaluate(()=>window.playEvents),1);
            assert.equal(await page.getAttribute('#playBtn','aria-busy'),null);
            assert.equal(await page.isVisible('#audioWarning'),false);
        });
    }
    test(file+' 当前下载自行中止可手动重试，主动取消无迟到错误',async t=>{
        const {page,posts}=await start(t,file);
        await input(page,pulse);
        await page.waitForFunction(()=>currentFile?.name==='Impulse');
        await page.evaluate(()=>{
            const realFetch=window.fetch;
            window.attempts=0;
            window.fetch=async(url,opts)=>{
                if(new URL(url,location.href).pathname==='/api/download/72'){
                    const abort=()=>new DOMException('aborted','AbortError');
                    switch(++window.attempts){
                        case 1:throw abort();
                        case 2:return {ok:true,status:200,arrayBuffer:async()=>{throw abort();}};
                        case 3:return new Promise((_,reject)=>opts.signal.addEventListener(
                            'abort',()=>reject(abort()),{once:true}));
                    }
                }
                return realFetch(url,opts);
            };
        });
        await page.click(studio?'#openLibrary':'#openPlaylistBtn');
        const row=page.locator('#playlistList .playlist-item').first();
        const play=studio?row:row.locator('.pl-song-play');
        const status=page.locator(studio?'#songAction':'#playlistModal [data-selection-panel] [role=status]');
        const cancel=page.locator(studio?'#cancelSongLoad':'#playlistModal .pl-selection-cancel');
        for(const n of [1,2]){
            await play.click();
            await page.waitForFunction(x=>window.attempts===x,n);
            await cancel.waitFor({state:'hidden'});
            assert.match(await status.innerText(),/下载中断.*重试/);
            assert.deepEqual(await page.evaluate(()=>[currentFile.name,currentNotes.length,isPlaying]),
                ['Impulse',4,false]);
        }
        await play.click();
        await cancel.click();
        await cancel.waitFor({state:'hidden'});
        assert.doesNotMatch(await status.isVisible()?await status.innerText():'',/下载中断/);
        await play.click();
        await page.waitForFunction(()=>currentSongId==='72');
        assert.equal(await page.evaluate(()=>window.attempts),4);
        assert.equal(posts.length,0);
    });
    test(file+' NBS 长空拍、最大循环起点及越界后的下载保护',async t=>{
        const {page}=await start(t,file);
        // 同一批 CBND 脉冲位于 0、40000、45000 刻，两个文件只有循环起点不同。
        const valid=Buffer.from('FAAABsAAM4g1+T//8AAAYA==','base64');
        const invalid=Buffer.from('FAAABsAAM4g1+T//8AAgYA==','base64');
        const files=[];
        page.on('download',d=>files.push(d.suggestedFilename()));
        await input(page,valid,'Long.cbnd');
        await page.waitForFunction(()=>currentFile?.name==='Long');
        if(studio){
            await page.click('#goalMedia');
            await page.locator('label:has(#asNbs)').first().click();
        }else await page.click('#wizL1 [data-wiz=nbs]');
        const [saved]=await Promise.all([page.waitForEvent('download'),page.click('#exportBtn')]);
        const data=readFileSync(await saved.path());
        const score=core.parseScore(Uint8Array.from(data).buffer,'nbs');
        assert.deepEqual(score.notes.map(n=>n.tick),[0,40000,45000]);
        assert.equal(score.loop.startTick,32767);
        assert.equal(score.loop.totalLoops,3);
        await page.getByText(/NBS 文件头的长度上限/).first().waitFor();
        await input(page,invalid,'BadLoop.cbnd');
        await page.waitForFunction(()=>currentFile?.name==='BadLoop');
        await page.click('#exportBtn');
        await page.getByText(/NBS 循环起点必须在第 0 至 32767 刻之间/).first().waitFor();
        assert.deepEqual(files,['Long.nbs']);
        assert.equal(await page.evaluate(()=>currentLoop.startTick),32768);
    });
    test(file+' Java 计分板初值、循环回跳和双平台导出来自同一份编译结果',async t=>{
        const {page}=await start(t,file);
        await input(page,nbs,'Clock.nbs');
        await page.waitForFunction(()=>currentFile?.name==='Clock');
        if(studio){
            await page.click('#goalCmd');
            await page.selectOption('#structureFormat','text');
        }else await page.click('#wizL1 [data-wiz="text"]');
        const name='qa.pulse-01';
        await page.fill('#scoreboardName',name);
        await page.locator('#scoreboardName').blur();
        const body=async platform=>{
            if(studio)await page.selectOption('#targetPlatform',platform);
            else await page.check('[name=targetPlatform][value='+platform+']');
            const reset='scoreboard players set @a '+name+(platform==='java'?' -1':' 0');
            const cycle='scoreboard players add @a '+name+' 1';
            const jump=platform==='java'?'scoreboard players set @a[scores={qa.pulse-01=20..}] qa.pulse-01 6':
                'scoreboard players set @a[scores={qa.pulse-01=22..}] qa.pulse-01 7';
            const setup=await page.evaluate(()=>['#chatSetZero','#pulseReset','#cycleCmd pre'].map(selector=>
                document.querySelector(selector).textContent.trim()));
            assert.deepEqual(setup,['/'+reset,reset,cycle]);
            const commands=await page.locator('#chainList pre').allTextContents();
            assert.equal(commands.at(-1),jump);
            const [saved]=await Promise.all([page.waitForEvent('download'),page.click('#exportBtn')]);
            assert.equal(saved.suggestedFilename(),'Clock.txt');
            const lines=readFileSync(await saved.path(),'utf8').split(/\r?\n/).filter(line=>/^\/?(?:execute |scoreboard )/.test(line));
            // Only the Java text template has a separate impulse-block section.
            const impulse=platform==='java'?[reset]:[];
            assert.deepEqual(lines,['/scoreboard objectives add '+name+' dummy','/'+reset,...impulse,cycle,...commands]);
            const [je,be]=await page.evaluate(()=>['java','bedrock'].map(platform=>getExportData(platform).resetCmd));
            assert.deepEqual([je,be],['scoreboard players set @a '+name+' -1','scoreboard players set @a '+name+' 0']);
        };
        for(const lang of ['zh-CN','zh-TW','ja','en']){
            await page.evaluate(l=>setLanguage(l),lang);
            await body('java');
            await body('bedrock');
        }
    });
    test(file+' NBS 经典墙上火把朝外且有附着方块，单层与多层均保持信号通路',async t=>{
        const {page}=await start(t,file);
        for(const count of [1,5,9]){
            const check=await page.evaluate(n=>{
                const notes=Array.from({length:n},()=>({instrument:0,tick:0,key:54,velocity:100}));
                const layout=buildRedstoneLayout(notes,{style:'nbs',msPerTick:50,notesPerRow:8});
                const blocks=new Map(layout.blocks.map(b=>[[b.x,b.y,b.z].join(','),b]));
                const normals={north:[0,-1],south:[0,1],east:[1,0],west:[-1,0]};
                return layout.blocks.filter(b=>b.t==='torch').map(b=>{
                    const block=rsJavaBlock(b),face=block.props.facing;
                    const [dx,dz]=normals[face];
                    const support=blocks.get([b.x-dx,b.y,b.z-dz].join(','));
                    return [block.name,face,support?.t];
                });
            },count);
            assert.equal(check.length,2*Math.ceil(count/4));
            for(const [id,face,support] of check){
                assert.equal(id,'minecraft:redstone_wall_torch');
                assert.equal(support,'solid','missing support behind '+face+' for '+count+' notes');
            }
        }
    });
    for(const initial of ['similar','multi']){
        test(file+' INT-01 首次 '+initial+'，切换、回退、下载和模拟投稿',async t=>{
            const {page,posts,checks}=await start(t,file);
            await mode(page,initial);
            await input(page,pulse);
            await page.waitForFunction(()=>currentFile?.name==='Impulse');
            await page.evaluate(()=>{
                window.identity=currentFile;
                seekToTick(2);
            });
            if(studio)await page.click('#playMenu + #shareBtn[aria-haspopup=dialog]');
            await page.fill('#apiUploadName','Draft.v2');
            await page.selectOption('#apiUploadSourceType','2');
            await page.selectOption('#apiUploadLicenseType','3');
            await page.fill('#apiUploadSource','Credit');
            if(studio)await page.click('#uploadDialog [data-close]');
            async function verify(expected){
                const count=expected==='similar'?8:4;
                const state=await page.evaluate(()=>[currentFile===window.identity,
                    currentNotesMode,document.querySelector('[name=soundMode]:checked').value,
                    currentNotes.length,previewNotes.length,previewCurrentTick,
                    parseCBND(apiBuildCBNDBytes().buffer).notes.length,
                    scores.current.score.notes===currentNotes,previewHarpOnly]);
                assert.deepEqual(state,[true,expected,expected,count,count,2,count,true,false]);
                assert.deepEqual(await draft(page),['Draft.v2','2','3','Credit']);
                const body=await download(page,studio);
                const original=core.parseScore(Uint8Array.from(pulse).buffer,'midi',{soundMode:expected});
                assert.deepEqual(body,Buffer.from(codec.encodeV2({...original,tempo:20})));
                return body;
            }
            await verify(initial);
            const other=initial==='similar'?'multi':'similar';
            await page.evaluate(()=>{
                const original=window.parseMIDI;
                window.parseMIDI=(...args)=>{
                    window.parseMIDI=original;
                    window.failedParse=true;
                    throw new Error('injected mapping');
                };
            });
            await mode(page,other);
            assert.equal(await page.evaluate(()=>window.failedParse),true);
            await verify(initial);
            await mode(page,other);
            await verify(other);
            await mode(page,'multi');
            const bytes=await verify('multi');
            if(studio)await page.click('#playMenu + #shareBtn[aria-haspopup=dialog]');
            await page.click('#apiUploadBtn');
            await page.waitForFunction(()=>document.getElementById('apiUploadStatus').textContent.includes('9876'));
            const submitted=Buffer.from(codec.encodeV2({...codec.decodeV2(bytes),songName:'Draft.v2'}));
            assert.deepEqual(checks,[hash(submitted)]);
            assert.deepEqual(posts,[{query:{name:'Draft.v2.cbnd',sourceType:'2',licenseType:'3',source:'Credit'},bytes:submitted}]);
            if(studio)await page.click('#uploadDialog [data-close]');
            await input(page,pulse,'Fresh.mid');
            await page.waitForFunction(()=>currentFile.name==='Fresh');
            assert.deepEqual(await draft(page),['Fresh','','','']);
            assert.equal(await page.evaluate(()=>currentNotes.length),4);
        });
    }
    if(studio)test(file+' R4-A1 重绘异常恢复复制的指令和按钮，换曲清空',async t=>{
        const {page}=await start(t,file);
        await input(page,pulses(4));
        await page.waitForFunction(()=>currentNotes.length===4);
        await page.click('#goalCmd');
        await page.selectOption('#structureFormat','text');
        await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>{window.copied=s;}}})&&true);
        await page.click('#cmd-block-0 .copy-btn');
        await page.waitForSelector('#cmd-block-0.copied .copy-btn.copied');
        await page.evaluate(()=>{
            const prepare=studio.prepareView;
            studio.prepareView=(...args)=>{
                studio.prepareView=prepare;
                prepare(...args);
                window.injected=true;
                throw new Error('R4-A1');
            };
        });
        await input(page,pulses(9));
        await page.waitForFunction(()=>window.injected);
        assert.equal(await page.locator('#cmd-block-0.copied .copy-btn.copied').count(),1);
        // content-visibility:auto 会推迟还原行的布局。先验内容，再确认绘制后的可见文本。
        const copied=await page.evaluate(()=>window.copied);
        assert.ok(copied.length>0);
        assert.equal(await page.textContent('#cmd-block-0 pre'),copied);
        await page.locator('#cmd-block-0').scrollIntoViewIfNeeded();
        await page.waitForFunction(()=>document.querySelector('#cmd-block-0 pre')?.innerText===window.copied);
        assert.equal(await page.innerText('#cmd-block-0 pre'),copied);
        await input(page,pulses(9));
        await page.waitForFunction(()=>currentNotes.length===9);
        assert.equal(await page.locator('#cmd-block-0.copied').count(),0);
    });
}

for(const file of ['dev.html','index.html','classic/dev.html','classic/index.html']){
    test(file+' 水平世界存档的 39 个方块在 Z 轴连续跨越 3 个区块',async t=>{
        const {page}=await start(t,file);
        const events=Array.from({length:37},(_,i)=>[0,144,44+i,90,0,128,44+i,0]).flat();
        await input(page,midi(events,100));
        await page.waitForFunction(()=>currentNotes.length===37);
        if(file.startsWith('classic/')){
            await page.selectOption('#exportTypeSelect','mcworld',{force:true});
            await page.locator('#wizL4 [data-wiz="horizontal"]').evaluate(el=>el.click());
        }else{
            await page.click('#goalCmd');
            await page.selectOption('#targetPlatform','bedrock');
            await page.selectOption('#structureFormat','world');
            await page.selectOption('#cmdLayout','horizontal');
        }
        const [download]=await Promise.all([page.waitForEvent('download'),page.click('#exportBtn')]);
        assert.equal(download.suggestedFilename(),'Impulse.mcworld');
        const columns=commandColumns(readFileSync(await download.path()));
        assert.deepEqual(columns.map(c=>c.length),[16,16,7]);
        assert.deepEqual(columns.flat(),Array.from({length:39},(_,i)=>i));
    });
}

for(const file of ['dev.html','index.html','classic/dev.html','classic/index.html']){
    test(file+' 同步呈现期间的 CBND 读取只可见上一首已确认的曲谱',async t=>{
        const {page,checks,posts}=await start(t,file);
        const studioPage=!file.startsWith('classic/');
        await input(page,pulses(4),'Before.mid');
        await page.waitForFunction(()=>currentFile?.name==='Before');
        if(studioPage)await page.click('#playMenu + #shareBtn[aria-haspopup=dialog]');
        await page.fill('#apiUploadName','Before');
        await page.selectOption('#apiUploadSourceType','2');
        await page.selectOption('#apiUploadLicenseType','3');
        await page.fill('#apiUploadSource','Before Credit');
        if(studioPage)await page.click('#uploadDialog [data-close]');
        await page.evaluate(studioPage=>{
            window.beforeBytes=[...apiBuildCBNDBytes()];
            const target=studioPage?studio:window;
            const key=studioPage?'prepareView':'wizRender';
            const render=target[key];
            target[key]=function(...args){
                if(scores.view===scores.current)return render.apply(this,args);
                target[key]=render;
                render.apply(this,args);
                window.reentrant={view:scores.view.file.name,confirmed:scores.current.file.name,bytes:[...apiBuildCBNDBytes()]};
                window.triedSend=apiUploadCurrentSong();
                throw new Error('draw after preparing candidate');
            };
        },studioPage);
        await input(page,pulses(12),'After.mid');
        await page.waitForFunction(()=>window.reentrant&&currentFile?.name==='Before');
        const state=await page.evaluate(async()=>{
            await window.triedSend;
            return {read:window.reentrant,before:window.beforeBytes,after:[...apiBuildCBNDBytes()]};
        });
        t.diagnostic(JSON.stringify({confirmed:state.read.confirmed,view:state.read.view,expected:state.before.length,
            observed:state.read.bytes.length,checks:checks.length,posts:posts.map(p=>[p.query.name,p.bytes.length])}));
        assert.deepEqual(state.read,{view:'After',confirmed:'Before',bytes:state.before});
        assert.deepEqual(state.after,state.before);
        assert.deepEqual([checks,posts],[[],[]]);
        assert.deepEqual(await draft(page),['Before','2','3','Before Credit']);
    });
}

for(const file of ['dev.html','index.html','classic/dev.html','classic/index.html']){
    test(file+' 分享参数在曲谱确认后生效，同名本地文件清除旧分享状态',async t=>{
        const settings={plat:'java',sb:'probe',mode:'similar',vel:1,snap:0,oct:1,custom:''};
        const pmt=Buffer.from(JSON.stringify(settings)).toString('base64url');
        const {page,checks,posts}=await start(t,file,'&shareid=72&pmt='+pmt);
        await page.waitForSelector('#shareModal:not(.hidden)');
        const fields=await page.locator('#shareCard .pl-card-meta span').allTextContents();
        assert.ok(fields[0].endsWith('1:13'),JSON.stringify(fields));
        assert.deepEqual(fields.slice(1),['23 CB','20 t/s','↓4']);
        assert.equal(await page.locator('#shareCard .pl-card-head .pl-badge').count(),1);
        const snapshot=()=>page.evaluate(()=>({
            params:currentShareParams(),id:currentSongId,imported:shareParamsImported,
            snap:scores.current.snap,octave:cachedOctaveShift,playing:isPlaying
        }));
        const before=await snapshot();
        assert.deepEqual(before,{params:settings,id:'72',imported:true,snap:false,octave:0,playing:false});
        const link=new URL(await page.evaluate(()=>buildShareLink(currentSongId)));
        assert.equal(link.searchParams.get('shareid'),'72');
        assert.deepEqual(JSON.parse(Buffer.from(link.searchParams.get('pmt'),'base64url')),{plat:'java',sb:'probe',mode:'similar',vel:1,snap:0,oct:1});
        await page.click('#shareCloseBtn');
        await page.evaluate(()=>{
            Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{}}});
            window.sharedSongId=()=>'72';
            window.decodeShareParams=()=>({plat:'bedrock',mode:'harp',oct:-2,sb:'changed',snap:1});
            const generate=window.generateCommands;
            window.generateCommands=(...args)=>{
                window.generateCommands=generate;
                window.duringCompile=currentShareParams();
                throw Error('reject shared file');
            };
        });
        await page.evaluate(()=>initSharedSong());
        const during=await page.evaluate(()=>window.duringCompile);
        const restored=await snapshot();
        await page.click('#shareBtn');
        await page.waitForSelector('#shareBtn.copied');
        await input(page,pulses(7),'Shared.mid');
        await page.waitForFunction(()=>currentFileOrigin==='local'&&currentNotes.length===7);
        const moved=await page.evaluate(()=>[currentSongId,shareParamsImported,
            document.querySelector('#shareBtn').classList.contains('copied'),document.querySelector('#shareCard').textContent]);
        t.diagnostic(JSON.stringify({during,restored,moved:moved.slice(0,3)}));
        assert.deepEqual(during,settings);
        assert.deepEqual(restored,before);
        assert.deepEqual(moved,['',false,false,'']);
        assert.deepEqual([checks,posts],[[],[]]);
    });
}

for(const file of ['dev.html','index.html']){
    test(file+' 下一帧前的连续镜头缩放可叠加，复位时清空待处理输入',async t=>{
        const {page}=await start(t,file);
        await input(page,pulses(8));
        await page.click('#tab3d');
        await page.waitForSelector('#scene:visible');
        const observed=await page.evaluate(async()=>{
            const project=cameraFrame,canvas=document.querySelector('#scene');
            let current;
            window.cameraFrame=(cam,...args)=>{current=cam;return project(cam,...args);};
            const tick=()=>new Promise(resolve=>requestAnimationFrame(resolve));
            const press=key=>canvas.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
            const reset=()=>document.querySelector('#fit').click();
            reset();press('=');press('=');
            await tick();await tick();
            const twice=current.zoom;
            reset();press('=');press('f');
            await tick();await tick();
            const fit=current.zoom;
            reset();document.querySelector('#zoomOut').click();
            await tick();await tick();
            const button=current.zoom;
            window.cameraFrame=project;
            return {twice,fit,button};
        });
        assert.deepEqual(observed,{twice:1.5625,fit:1,button:1/1.28});
    });
}

// Two independent tabs share localStorage, but each catalog belongs to its own session.
for(const studio of [true,false]){
    const file=studio?'index.html':'classic/index.html';
    test(file+' 迟到的旧列表不会覆盖另一标签页的新快照，离线刷新保留各自的版本',{timeout:25000},async t=>{
        const context=await browser.newContext({serviceWorkers:'block',locale:'zh-CN'});
        t.after(()=>context.close());
        const entry='https://catalog.invalid/'+file;
        const legacy='cbnd_api_pages_v2:https://api.c.zero0.asia';
        const unrelated='cbnd_api_pages_v2:https://another.invalid';
        await context.addInitScript(({legacy,unrelated})=>{
            if(location.origin!=='https://catalog.invalid'||localStorage.getItem(unrelated))return;
            localStorage.setItem(legacy,'[["/api/songs?q=old-search",{}]]');
            localStorage.setItem(unrelated,'keep');
            localStorage.setItem('cbnd_online_textures','off');
        },{legacy,unrelated});
        const first=await context.newPage(),second=await context.newPage();
        const html=readFileSync(file);
        const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'};
        let hold,offline=false;
        const pending=new Promise(resolve=>{hold=resolve;});
        const errors=[],requests=[];
        for(const page of [first,second]){
            page.setDefaultTimeout(7000);
            page.on('pageerror',error=>errors.push(error.message));
        }
        const deliver=(route,name)=>route.fulfill({headers:cors,json:{ok:true,
            items:[{id:1,name,sec:2,group:1,tempo:20}],total:1,totalPages:1,sha256:name}});
        await context.route('**/*',async route=>{
            const req=route.request(),url=new URL(req.url());
            if(req.isNavigationRequest()&&url.origin+url.pathname===entry){
                return route.fulfill({body:html,contentType:'text/html; charset=utf-8'});
            }
            if(url.origin!=='https://api.c.zero0.asia'||req.method()!=='GET')return route.abort();
            if(url.pathname==='/api/songs'){
                const fromA=req.frame().page()===first;
                requests.push([fromA?'A':'B',offline]);
                if(offline)return route.abort();
                if(fromA){hold(route);return;}
                return deliver(route,'Fresh-B');
            }
            if(url.pathname==='/api/health')return route.fulfill({headers:cors,json:{ok:true,count:1}});
            if(url.pathname==='/api/random')return route.fulfill({headers:cors,json:{ok:true,data:[]}});
            if(url.pathname==='/api/upload/quota')return route.fulfill({headers:cors,json:{ok:true}});
            return route.abort();
        });
        async function open(page){
            await page.goto(entry+'?notice=false');
            await page.waitForFunction(()=>apiOnline===true&&!document.body.classList.contains('loading'));
            await page.click(studio?'#openLibrary':'#openPlaylistBtn');
        }
        const shows=(page,name)=>page.waitForFunction(
            s=>document.getElementById('playlistList').textContent.includes(s),name);
        await open(first);
        const delayed=await pending;
        await open(second);
        await shows(second,'Fresh-B');
        await deliver(delayed,'Old-A');
        await shows(first,'Old-A');
        offline=true;
        for(const [page,name] of [[second,'Fresh-B'],[first,'Old-A']]){
            const failed=page.waitForEvent('requestfailed',req=>new URL(req.url()).pathname==='/api/songs');
            await open(page);
            await failed;
            await shows(page,name);
            assert.deepEqual(await page.evaluate(({legacy,unrelated})=>[
                localStorage.getItem(legacy),localStorage.getItem(unrelated),
                localStorage.getItem('cbnd_online_textures'),!!sessionStorage.getItem(legacy)
            ],{legacy,unrelated}),[null,'keep','off',true]);
        }
        await first.close();
        await second.close();
        const reopened=await context.newPage();
        await reopened.goto(entry+'?notice=false');
        assert.deepEqual(await reopened.evaluate(key=>[
            localStorage.getItem(key),sessionStorage.getItem(key)
        ],legacy),[null,null]);
        assert.deepEqual(requests,[['A',false],['B',false],['B',true],['A',true]]);
        assert.deepEqual(errors,[]);
    });
}

for(const file of ['dev.html','index.html']){
    test(file+' WorldEdit 分享：首次打开还原 Java 的命令和红石格式，不污染基岩版',async t=>{
        const {page}=await start(t,file,'&shareid=72');
        await page.click('#shareCloseBtn');
        await page.selectOption('#targetPlatform','java');
        await page.selectOption('#structureFormat','schem');
        await page.click('#goalRs');
        await page.selectOption('#structureFormat','schem');
        const open=async(source,expected)=>{
            const url=new URL(await source.evaluate(()=>buildShareLink(currentSongId)));
            assert.deepEqual(JSON.parse(Buffer.from(url.searchParams.get('pmt'),'base64url')),expected);
            const {page:other}=await start(t,file,'&'+url.search.slice(1));
            await other.click('#shareCloseBtn');
            assert.equal(await other.inputValue('#structureFormat'),'schem');
            assert.equal(await other.evaluate(()=>buildShareLink(currentSongId)),url.href);
            return other;
        };
        const rs=await open(page,{plat:'java',buildMode:'rs',structureFormat:'schem',javaCmd:'schem'});
        assert.equal(await rs.evaluate(()=>studio.exportType()),'rs_schem_java');
        await rs.click('#goalCmd');
        const cmd=await open(rs,{plat:'java',structureFormat:'schem',javaRs:'schem'});
        assert.equal(await cmd.evaluate(()=>studio.exportType()),'schem_java');
        await cmd.selectOption('#targetPlatform','bedrock');
        assert.equal(await cmd.inputValue('#structureFormat'),'world');
        assert.equal(await cmd.evaluate(()=>studio.readShared({structureFormat:'schem'}).data.structureFormat),'world');
    });
    test(file+' 分享差量：四个目标在新页面还原，默认值不继承本地设置',async t=>{
        const {page}=await start(t,file,'&shareid=72');
        await page.waitForSelector('#shareModal:not(.hidden)');await page.click('#shareCloseBtn');
        const link=async()=>new URL(await page.evaluate(()=>buildShareLink(currentSongId)));
        assert.equal((await link()).search,'?shareid=72');
        const snapshot=p=>p.evaluate(()=>({config:studio.shareSnapshot(),goal:currentGoal(),type:studio.exportType(),
            speed:previewSpeed,mode:currentNotesMode,cmd:lastChainCmds.map(c=>c.cmd),ms:previewTimePerTick,
            rs:redstonePreview,octave:cachedOctaveShift,platform:scores.current.options.platform}));
        const roundTrip=async expected=>{
            const src=await link(),value=src.searchParams.get('pmt');
            const params=value?JSON.parse(Buffer.from(value,'base64url')):{};
            assert.deepEqual(params,expected);
            const {page:other}=await start(t,file,'&'+src.search.slice(1),()=>{
                localStorage.setItem('cbnote.display.v1',JSON.stringify({gridToggle:true,softLight:false,noteColors:false,explode:5,'layer:cmd:default':1}));
                localStorage.setItem('cbnd_progress_unit','tick');
            });
            await other.waitForSelector('#shareModal:not(.hidden)');
            assert.deepEqual(await snapshot(other),await snapshot(page));
            assert.equal(await other.evaluate(()=>buildShareLink(currentSongId)),src.href);
            assert.equal(await other.evaluate(()=>localStorage.getItem('cbnd_progress_unit')),'tick');
            await other.click('#shareCloseBtn');
            return other;
        };
        await roundTrip({});
        await page.selectOption('#cmdLayout','vertical');
        await page.selectOption('#structureFormat','text');
        await page.fill('#scoreboardName','beat');await page.locator('#scoreboardName').blur();
        await page.check('#enableVelocity');await page.selectOption('#octaveShift','1');
        await page.selectOption('#speedPreset','1.5');
        await mode(page,'custom');
        await page.fill('#customSoundInput','note.guitar');await page.locator('#customSoundInput').blur();
        const shared={sb:'beat',vel:1,oct:1,custom:'note.guitar',cmdLayout:'vertical',previewSpeed:1.5};
        await roundTrip({...shared,mode:'custom',structureFormat:'text'});
        await page.click('#goalRs');
        await page.selectOption('#rsStyle','nbs');await page.selectOption('#rsNotesPerRow','32');
        await page.fill('#rsSupportBlock','minecraft:glass');
        await page.selectOption('#structureFormat','structure');
        const rs={...shared,bedrockCmd:'text',commandSound:true,rsStyle:'nbs',rsNotesPerRow:'32',rsSupportBlock:'minecraft:glass'};
        await roundTrip({...rs,buildMode:'rs',structureFormat:'structure'});
        await page.click('#goalMedia');await page.fill('#wavSampleRate','44100');await page.click('#asCbnd');
        const conversion={...rs,bedrockRs:'structure',mediaFormat:'cbnd',wavSampleRate:44100};
        await roundTrip({...conversion,buildMode:'media'});
        await page.click('#goalMini');await page.selectOption('#miniSpan','64');await page.selectOption('#miniStyle','nbs');
        await page.selectOption('#miniPerRow','40');await page.click('#miniVoiceBox summary');await page.selectOption('#miniVoice0','0');
        const other=await roundTrip({...conversion,buildMode:'mini',miniSpan:'64',miniStyle:'nbs',miniPerRow:'40',miniVoice0:'0'});
        await other.click('#goalRs');assert.equal(await other.inputValue('#structureFormat'),'structure');
        await other.click('#goalCmd');assert.equal(await other.inputValue('#structureFormat'),'text');
        assert.ok(await other.isChecked('[name=soundMode][value=custom]'));
        assert.equal(await other.inputValue('#customSoundInput'),'note.guitar');
        await other.click('#goalMini');assert.equal(await other.inputValue('#miniVoice0'),'0');
    });
    test(file+' 公告 HTML：标题、格式、链接及媒体在首页和历史记录一致',async t=>{
        const {page}=await start(t,file);
        await page.route('**/api/announcements?*',route=>route.fulfill({headers:{'Access-Control-Allow-Origin':'*'},json:{ok:true,data:{
            subtitle:'<em>Subtitle</em>',total:1,items:[{date:'<b>Today</b>',title:'<strong>Update</strong>',items:[
                {html:'<a style="color:#72ff30;text-decoration:underline" href="https://example.org/">Info</a><audio src="./sample.ogg"></audio><br><span style="font-weight:bold">Example</span>'},
                {html:'<script>window.unexpected=true</script><a href="javascript:void(0)" onclick="alert()">Text</a>'}
            ]}]
        }}}));
        await page.goto(pathToFileURL(resolve(file)).href+'?lang=zh-CN');
        await page.waitForSelector('#homeHeadline strong');
        assert.equal(await page.textContent('#homeDate b'),'Today');
        assert.equal(await page.textContent('#annSubtitle em'),'Subtitle');
        assert.equal(await page.textContent('#annList h3 strong'),'Update');
        for(const root of ['#homeBody','#annList']){
            assert.equal(await page.locator(root+' a').count(),1);
            assert.equal(await page.locator(root+' a').evaluate(el=>el.style.color),'rgb(114, 255, 48)');
            assert.equal(await page.locator(root+' audio[controls][preload=none]').count(),1);
            assert.equal(await page.locator(root+' script,'+root+' [onclick]').count(),0);
        }
    });
}
