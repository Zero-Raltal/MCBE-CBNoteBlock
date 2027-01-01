// 文件身份、读入顺序及导入后的界面状态。所有在线结果都在离线页面内模拟。
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startBrowser, upload, probe, enablePlayback } from './browser.mjs';
import { midi, pulses, nbs, cbnd, twoTracks } from './fixtures.mjs';
import codec from '../src/cbnd-v2.js';

const aMidi=midi([66,67,68,69,70,66].flatMap(n=>[1,144,n,100,1,128,n,0]));
const bad=Buffer.from('invalid midi');
const file=(name,buffer)=>({name,buffer,mimeType:'application/octet-stream'});
let browser;
before(async()=>{browser=await startBrowser();});
after(async()=>{await browser?.close();});

async function downloadCBND(page) {
    const wait=page.waitForEvent('download');
    await page.click('#exportBtn');
    const download=await wait;
    const chunks=[];
    for await(const chunk of await download.createReadStream())chunks.push(chunk);
    return {name:download.suggestedFilename(),bytes:Buffer.concat(chunks)};
}

async function chooseInvalid(page,name,bytes) {
    await page.evaluate(()=>document.querySelector('#stats .error, #importError .error')?.remove());
    await page.setInputFiles('#fileInput',file(name,bytes));
    await page.waitForSelector('#stats .error, #importError .error');
}

async function observe(page) {
    await page.evaluate(()=>{
        window.el=id=>document.getElementById(id);
        window.loads=[];
        window.addEventListener('cbnote:file-loaded',e=>loads.push({
            ...e.detail,first:currentNotes[0].key,body:el('cmd-block-0').querySelector('pre').textContent,
            ready:lastChainCmds[0].cmd===el('cmd-block-0').querySelector('pre').textContent
        }));
        window.draft=()=>{
            el('apiUploadName').value='Title-A';
            el('apiUploadName').dispatchEvent(new Event('input'));
            el('apiUploadSourceType').value='2';
            el('apiUploadSourceType').dispatchEvent(new Event('change'));
            el('apiUploadLicenseType').value='3';
            el('apiUploadSource').value='credit-A';
            el('apiUploadStatus').textContent='A status';
        };
        window.fields=()=>['apiUploadName','apiUploadSourceType','apiUploadLicenseType','apiUploadSource']
            .map(id=>el(id).value).concat(el('apiUploadStatus').textContent);
        window.identity=()=>[originalFileName,currentFileOrigin,currentFileType,currentSongId,currentSongName,
            currentSongAuthor,el('enableSnap').disabled,el('exportFileName').textContent,
            el('apiUploadBox').style.display,el('shareBtn').classList.contains('copied'),
            shareParamsImported,!!pendingShareSong];
        window.refs=()=>[currentFile,currentFileArrayBuffer,currentNotes,currentLoop,lastCompilation,lastChainCmds,
            redstoneCache,previewNotes,previewNotesByTick,waterfallBuckets,chainCmdByTick,
            el('cmd-block-0').querySelector('pre'),pendingShareSong];
        window.snapshot=()=>{
            window.saved=refs();
            return [identity(),fields(),previewCurrentTick,importSeq,[...importCopiedSet],loads.length,
                !!el('cmd-block-0').querySelector('button.copied'),currentShareParams(),[...apiBuildCBNDBytes()]];
        };
        window.checkRefs=()=>saved.every((v,i)=>v===refs()[i]);
    });
}

for(const fileName of ['dev.html','index.html']){
    function check(label,body) {
        test(fileName+' · '+label,{timeout:30000},async t=>{
            const page=await browser.page(fileName);
            t.after(()=>page.close());
            await observe(page);
            await body(page);
            assert.deepEqual(page.errors,[]);
        });
    }

    check('A.mid 导入后 B.mid 解析失败，下载名、v2 谱面与默认投稿名不变', async page=>{
        await upload(page,aMidi,'A.mid');
        await page.click('[data-wiz=cbnd]');
        assert.equal(await page.locator('#cbndVersion').count(),0);
        const a=await downloadCBND(page);
        assert.equal(a.name,'A.cbnd');
        assert.equal(codec.versionOf(a.bytes),2);
        const score=codec.decodeV2(a.bytes);
        score.notes.sort((a,b)=>a.tick-b.tick);
        assert.deepEqual(score,{tempo:20,songLength:31,loop:null,
            notes:[54,55,56,57,58,54].map((key,i)=>({instrument:0,tick:2*i+1,key,velocity:100}))});
        await chooseInvalid(page,'B.mid',bad);
        const second=await downloadCBND(page);
        assert.deepEqual(second,a);
        assert.deepEqual(await page.evaluate(()=>[originalFileName,el('apiUploadName').value,
            el('exportFileName').textContent,el('fileInput').files[0]?.name]),['A','A','A.cbnd','A.mid']);
        assert.deepEqual(await page.evaluate(()=>[...apiBuildCBNDBytes()]),[...a.bytes]);
    });

    check('空谱、未知扩展名、损坏与读取失败均保留整份已提交状态及草稿', async page=>{
        await upload(page,nbs,'A.nbs');
        await probe(page,fileName);
        await page.click('#cmd-block-0 button');
        await page.click('#importToGameBtn');
        await page.click('#importCanvas');
        await page.click('#importCloseBtn');
        const initial=await page.evaluate(()=>{
            wizSetFromType('rs_structure_be');
            draft();
            seekToTick(7);
            resetCalls();
            return snapshot();
        });
        const verify=async()=>{
            assert.equal(await page.evaluate(()=>checkRefs()),true);
            assert.deepEqual(await page.evaluate(()=>snapshot()),initial);
            assert.equal(await page.evaluate(()=>calls.layout+calls.commands+calls.indexes+calls.waterfall),0);
        };
        const truncated=aMidi.subarray(0,aMidi.length-4);
        for (const [name,buffer] of [['bad.unknown',aMidi],['empty.mid',midi([])],['bad.mid',bad],
            ['truncated.mid',truncated],['empty.cbnd',Buffer.alloc(0)],['bad.nbs',bad]]) {
            await chooseInvalid(page,name,buffer);
            await verify();
        }
        await page.evaluate(()=>{
            window.FileReader=class{
                readAsArrayBuffer(){queueMicrotask(()=>this.onerror(new Event('error')));}
            };
        });
        await chooseInvalid(page,'unreadable.mid',aMidi);
        await verify();
        await page.evaluate(()=>{
            window.FileReader=class{readAsArrayBuffer(){throw Error('read failed');}};
        });
        await chooseInvalid(page,'throws.mid',aMidi);
        await verify();
    });

    check('MIDI 重新对齐只更新同一曲谱，成功换曲才重置投稿与复制记录',async page=>{
        await upload(page,twoTracks(),'A.mix.mid');
        assert.equal(await page.inputValue('#apiUploadName'),'A.mix');
        await page.click('#cmd-block-0 button');
        const first=await page.evaluate(()=>{
            draft();
            return {fields:fields(),ticks:currentNotes.map(n=>n.tick),file:currentFileArrayBuffer.byteLength};
        });
        await page.uncheck('#enableSnap');
        const aligned=await page.evaluate(()=>({fields:fields(),ticks:currentNotes.map(n=>n.tick),
            file:currentFileArrayBuffer.byteLength,events:loads.length,name:originalFileName}));
        assert.deepEqual(first.ticks,[5,26]);
        assert.deepEqual(aligned,{fields:first.fields,ticks:[4,22],file:first.file,events:1,name:'A.mix'});
        await page.setInputFiles('#fileInput',file('B.mid',pulses(12,70)));
        await page.waitForFunction(()=>currentNotes.length===12);
        const state=await page.evaluate(()=>({
            fields:fields(),events:loads.map(({origin,name,id,ready})=>[origin,name,id,ready]),
            copied:el('cmd-block-0').classList.contains('copied'),tick:previewCurrentTick
        }));
        assert.deepEqual(state,{fields:['B','','','',''],events:[['local','A.mix','',true],['local','B','',true]],
            copied:false,tick:0});
    });

    check('晚到的本地读取、错误和在线响应不能覆盖后一次选择',async page=>{
        await page.evaluate(()=>{
            window.reads=[];
            window.FileReader=class{
                readAsArrayBuffer(f){reads.push({f,reader:this});}
                abort(){} // 模拟底层不响应取消
            };
            window.finishRead=async(index,error=false)=>{
                const {f,reader}=reads[index];
                if(error)reader.onerror(new Event('error'));
                else reader.onload({target:{result:await f.arrayBuffer()}});
            };
        });
        await page.setInputFiles('#fileInput',file('slow.mid',aMidi));
        await page.setInputFiles('#fileInput',file('fast.nbs',nbs));
        await page.evaluate(async()=>{await finishRead(1);await finishRead(0);});
        assert.deepEqual(await page.evaluate(()=>[originalFileName,currentFileType,loads.length]),['fast','nbs',1]);
        await page.setInputFiles('#fileInput',file('late-error.mid',bad));
        await page.evaluate(async data=>{
            window.fetch=async()=>new Response(Uint8Array.from(data));
            await loadSongFromPlaylist('/api/download/45','cbnd','Online');
            await finishRead(2,true);
        },[...cbnd]);
        assert.deepEqual(await page.evaluate(()=>[originalFileName,currentSongId,!!el('importError')?.querySelector('.error')]),['Online','45',false]);
        await page.evaluate(()=>{
            window.fetch=()=>new Promise(resolve=>{window.finishOnline=resolve;});
            window.late=loadSongFromPlaylist('/api/download/99','cbnd','Too late');
        });
        await page.setInputFiles('#fileInput',file('last.mid',aMidi));
        await page.evaluate(async data=>{
            await finishRead(3);
            finishOnline(new Response(Uint8Array.from(data)));
            await late;
        },[...cbnd]);
        await page.waitForTimeout(160); // 等过旧入口 100 ms 自动播放延迟
        assert.deepEqual(await page.evaluate(()=>[originalFileName,currentSongId,currentFileOrigin,
            currentNotes.length,isPlaying,loads.map(e=>e.name)]),['last','','local',6,false,['fast','Online','last']]);
    });

    check('播放中编译失败、重新对齐失败不干扰已有计时器或控件',async page=>{
        await upload(page,twoTracks(),'A.mid');
        await enablePlayback(page);
        const result=await page.evaluate(data=>{
            draft();
            seekToTick(6);
            startPreview();
            const before=snapshot(),timer=previewTimer;
            const compile=window.compileScore;
            window.compileScore=()=>{throw new Error('compile failed');};
            try{
                const accepted=handleFile(Uint8Array.from(data).buffer,'nbs','B.nbs');
                el('enableSnap').click();
                const intact=checkRefs();
                return {accepted,intact,playing:isPlaying,timer:timer===previewTimer,
                    snap:el('enableSnap').checked,before,after:snapshot()};
            }finally{
                window.compileScore=compile;
                stopPreview();
            }
        },[...nbs]);
        assert.deepEqual(result,{accepted:false,intact:true,playing:true,timer:true,snap:true,
            before:result.before,after:result.before});
    });

    check('曲库下载失败、空响应、坏谱与分享重试失败保留原来的在线身份和分享参数',async page=>{
        const params={oct:2,plat:'java',mode:'custom',custom:'test.1',snap:'0',vel:1,sb:'my!test'};
        await page.addInitScript(bytes=>{
            window.fetch=async url=>{
                const path=new URL(url,location.href).pathname;
                if(path==='/api/song/73')return Response.json({ok:true,data:{name:'Shared'}});
                if(path==='/api/download/73')return new Response(Uint8Array.from(bytes));
                return new Response('',{status:503});
            };
        },[...cbnd]);
        const url=new URL(page.url());
        url.searchParams.set('shareid','73');
        url.searchParams.set('pmt',Buffer.from(JSON.stringify(params)).toString('base64url'));
        await page.goto(url.href);
        await page.waitForSelector('#shareModal:not(.hidden)');
        await observe(page);
        assert.deepEqual(await page.evaluate(()=>[currentShareParams(),currentSongId,currentFileOrigin,
            originalFileName,shareParamsImported,el('shareCard').textContent.includes('Shared'),
            lastCompilation.options.platform,lastCompilation.options.scoreboardName,
            document.querySelector('[name=soundMode][value=custom]').disabled,isPlaying]),
        [{oct:2,plat:'java',mode:'multi',custom:'',snap:0,vel:1,sb:'mytest'},
            '73','online','Shared',true,true,'java','mytest',true,false]);
        await page.click('#shareCloseBtn');
        await page.click('#shareBtn');
        const before=await page.evaluate(()=>{
            el('octaveShift').value='1';
            el('octaveShift').dispatchEvent(new Event('change'));
            draft();
            return snapshot();
        });
        assert.equal(before[0][9],true);
        const verify=async()=>{
            assert.equal(await page.evaluate(()=>checkRefs()),true);
            assert.deepEqual(await page.evaluate(()=>snapshot()),before);
            assert.equal(await page.evaluate(()=>el('shareModal').classList.contains('hidden')),true);
        };
        await chooseInvalid(page,'local.mid',bad);
        await verify();
        const failures=await page.evaluate(async()=>{
            const outcomes=[];
            for(const fail of [
                ()=>{throw new TypeError('Failed to fetch');},
                ()=>Response.json({ok:false},{status:503}),()=>new Response(''),
                ()=>new Response('invalid CBND'),()=>({ok:true,arrayBuffer:async()=>{throw Error('read');}})
            ]){
                window.fetch=async()=>fail();
                outcomes.push(await loadSongFromPlaylist('/api/download/89','cbnd','Wrong'));
                outcomes.push(await initSharedSong());
            }
            return outcomes;
        });
        assert.deepEqual(failures,Array(10).fill(false));
        await verify();
        await page.setInputFiles('#fileInput',file('valid.mid',aMidi));
        await page.waitForFunction(()=>currentFileType==='midi');
        assert.deepEqual(await page.evaluate(()=>[currentFileOrigin,currentSongId,originalFileName,
            shareParamsImported,pendingShareSong,el('shareBtn').classList.contains('copied'),
            el('shareCard').textContent,fields(),loads.length]),
        ['local','','valid',false,null,false,'',['valid','','','',''],1]);
    });

    check('迟到的分享元数据和下载不能写入参数、弹窗或替换本地文件',async page=>{
        await upload(page,nbs,'old.nbs');
        const result=await page.evaluate(async({song,local})=>{
            const ids=[];
            window.sharedSongId=()=>'73';
            window.decodeShareParams=()=>({plat:'java',oct:4,sb:'remote'});
            const responses=[];
            window.fetch=url=>new Promise(resolve=>{
                ids.push(new URL(url).pathname);
                responses.push(resolve);
            });
            const first=initSharedSong();
            const second=initSharedSong();
            responses[0](Response.json({ok:true,data:{name:'stale'}}));
            await first;
            const afterMeta=ids.slice();
            responses[1](Response.json({ok:true,data:{name:'old'}}));
            const until=performance.now()+4000;
            while(responses.length<3&&performance.now()<until)await new Promise(r=>setTimeout(r,5));
            if(!responses[2])throw Error('分享下载请求未发起');
            handleFile(Uint8Array.from(local).buffer,'midi','Chosen.mid');
            const before=snapshot();
            responses[2](new Response(Uint8Array.from(song)));
            const accepted=await second;
            const intact=checkRefs();
            return {ids,afterMeta,accepted,intact,unchanged:JSON.stringify(before)===JSON.stringify(snapshot()),
                names:loads.map(e=>e.name),modal:el('shareModal').classList.contains('hidden'),settings:currentShareParams()};
        },{song:[...cbnd],local:[...aMidi]});
        assert.deepEqual(result,{ids:['/api/song/73','/api/song/73','/api/download/73'],
            afterMeta:['/api/song/73','/api/song/73'],accepted:false,intact:true,unchanged:true,
            names:['old','Chosen'],modal:true,settings:{oct:0,mode:'multi',custom:'',vel:0,plat:'bedrock',snap:1,sb:'t'}});
    });

    check('新选择失败后，旧请求也不能复活。尚无有效曲谱时不产生文件身份',async page=>{
        await chooseInvalid(page,'first.mid',bad);
        assert.deepEqual(await page.evaluate(()=>[currentFileArrayBuffer,currentFileType,currentFileOrigin,
            currentSongId,originalFileName,currentNotes.length,loads.length,el('fileInput').files.length,
            el('apiUploadName').value,lastCompilation]),[null,null,'','','',0,0,0,'',null]);
        await upload(page,aMidi,'A.mid');
        await page.evaluate(()=>{
            draft();
            window.firstState=snapshot();
            window.fetch=()=>new Promise(resolve=>{window.finishOnline=resolve;});
            window.late=loadSongFromPlaylist('/api/download/99','cbnd','Late');
        });
        await chooseInvalid(page,'latest.nbs',bad);
        assert.deepEqual(await page.evaluate(async data=>{
            finishOnline(new Response(Uint8Array.from(data)));
            const accepted=await late;
            return [accepted,checkRefs(),JSON.stringify(snapshot())===JSON.stringify(firstState),
                el('fileInput').files[0]?.name,!!el('importError')?.querySelector('.error')];
        },[...cbnd]),[false,true,true,'A.mid',true]);
    });
}
