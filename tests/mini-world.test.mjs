import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';
import codec from '../src/cbnd-v2.js';

const score={tempo:12.5,timePerTick:80,songLength:20,loop:{enabled:true,startTick:1,totalLoops:2},notes:[
    {tick:10,key:54,velocity:64,instrument:0},
    {tick:1,key:55,velocity:80,instrument:1,pitch:-25},
    {tick:1,key:54,velocity:100,instrument:0}
]};
test('Cover ID matches the native PNG cache calculation, not a random seed',async()=>{
    const {runInNewContext}=await import('node:vm');
    const {createHash}=await import('node:crypto');
    const script=readFileSync(resolve('src/mini-save.js'),'utf8');
    const api=runInNewContext(script.replace('return {world,','return {pngDigest,coverIndex,world,')+'\nMiniWorldSave;',{MiniWorldCircuit:{},TextEncoder});
    for(const size of [0,1,55,56,64,1563,2568,3500]){
        const bytes=Uint8Array.from({length:size},(_,i)=>(i*73+i*i)%256);
        const md5=createHash('md5').update(bytes).digest('hex');assert.equal(api.pngDigest(bytes),md5);
        let x=0,y=10613;
        for(const c of md5.slice(3,12)){x=x%47737*y+c.charCodeAt(0);y=y*1997%49891;}
        assert.equal(api.coverIndex(bytes),x);
    }
});
test('Map description contains only license, mm:ss, source ticks and note count',async()=>{
    const {default:save}=await import('../src/mini-save.js');
    const song={...score,songName:'长曲名',songAuthor:'作者',description:'第一行\r\n第二行',source:'https://example.org/score',songLength:2175};
    for(const [metadata,options,expected] of [
        [{licenseType:8},{},'仅限个人学习 02:54 2175ticks 3notes'],
        [{licenseType:2,licenseURL:'https://example.org/long'},{},'CC BY 02:54 2175ticks 3notes'],
        [{},{exportRights:{licenseType:3}},'CC BY-SA 02:54 2175ticks 3notes'],
        [{licenseURL:'https://example.org/custom'},{},'自定义许可 02:54 2175ticks 3notes'],
        [{songLength:20},{},'许可未注明 00:02 20ticks 3notes']
    ]){
        const {files}=save.world({...song,...metadata},'unused',options);
        const d=Buffer.from(files.get('wdesc.fb')),q=116+d.readUInt32LE(116);
        assert.equal(d.subarray(q+4,q+4+d.readUInt32LE(q)).toString(),expected);
    }
});
test('Calibrated defaults place all 16 NBS instruments on their requested block and click count',async()=>{
    const {default:c}=await import('../src/mini-circuit.js');
    const expected=[[695,0],[694,0],[693,1],[693,4],[693,4],[695,1],[695,5],[695,6],
        [694,5],[694,2],[694,6],[694,3],[695,4],[694,1],[695,7],[694,7]];
    const notes=expected.map((_,instrument)=>({instrument,tick:instrument,key:48,velocity:100}));
    for(const style of ['default','nbs']){
        const layout=c.saveLayout({notes,timePerTick:100,songLength:16},{style});
        assert.deepEqual(layout.cells.filter(c=>c[3]>=693&&c[3]<=695).map(c=>c.slice(3)),expected);
    }
});
test('Snare splits at C4 before pitch rounding and folding, unless a fixed voice is selected',async()=>{
    const {default:c}=await import('../src/mini-circuit.js');
    const notes=[[24,0],[47,0],[48,-1],[48,0],[47,100],[49,0],[72,0]].map(([key,pitch],tick)=>
        ({key,pitch,tick,velocity:100,instrument:3}));
    const song={notes,timePerTick:100,songLength:notes.length};
    for(const style of ['default','nbs']){
        const drums=opts=>c.plan(song,{style,...opts}).cells.filter(cell=>cell[3]===693).map(cell=>cell[4]);
        assert.deepEqual(drums({}),[3,3,3,4,4,4,4]);
        assert.deepEqual(drums({harp:true,octave:1}),[3,4,4,4,4,4,4]);
        assert.deepEqual(drums({octave:-1}),[3,3,3,3,3,3,4]);
        for(const slot of [0,3,4])assert.deepEqual(drums({voices:{3:slot}}),notes.map(()=>slot));
    }
});
test('Both layouts lock the sky at noon and disable natural spawning without pausing simulation',async()=>{
    const {default:save}=await import('../src/mini-save.js');
    for(const style of ['default','nbs']){
        const {files}=save.world(score,'Noon',{style});
        const b=Buffer.from(files.get('wglobal.fb'));
        const dest=p=>p+b.readUInt32LE(p);
        function field(obj,index){
            const vt=obj-b.readInt32LE(obj),off=b.readUInt16LE(vt+4+index*2);
            assert.ok(off&&off<b.readUInt16LE(vt+2));return obj+off;
        }
        const world=dest(0),settings=dest(field(world,11)),rules=dest(field(settings,1));
        assert.equal(b.readUInt32LE(field(world,5)),1);
        assert.equal(b.readUInt32LE(field(world,12)),6000);
        const entries=Array.from({length:b.readUInt32LE(rules)},(_,i)=>{
            const rule=dest(rules+4+i*4);
            return [b.readUInt16LE(field(rule,0)),b.readFloatLE(field(rule,2))];
        });
        assert.deepEqual(entries,[[1,12],[2,1],[26,0]]);
    }
});
test('All 24 manual settings use the proper block and state',async()=>{
    const {default:c}=await import('../src/mini-circuit.js');
    for(let v=0;v<24;v++)assert.deepEqual(c.instrument(0,{voices:[v]}),[693+(v>>3),v&7]);
    assert.throws(()=>c.instrument(0,{voices:[24]}));
});
test('PC 0.44.2: reproduce native empty chunk and the manually calibrated six-block row',async()=>{
    const {runInNewContext}=await import('node:vm');
    const {createHash}=await import('node:crypto');
    // Exercise the internal codec without publishing a mutable codec API in Studio.
    const script=readFileSync(resolve('src/mini-save.js'),'utf8');
    const {compress,flatChunk}=runInNewContext(script.replace('return {world,','return {compress,flatChunk,world,')+'\nMiniWorldSave;', {MiniWorldCircuit:{},TextEncoder});
    const buf=flatChunk(),v=new DataView(buf.buffer);
    const fingerprint=()=>createHash('sha256').update(compress(buf)).digest('hex');
    assert.equal(fingerprint(),'0db177c9909e61033ced7ad4764128a7734cc92faee2a18ba3d86a58a4e5ffcc');
    for(let x=0;x<6;x++){
        const i=7*256+15*16+x;
        v.setUint16(4236+2*i,690+x+(5<<12),true);v.setUint16(4236+2*(i-256),101,true);buf[136+i]=0;
    }
    assert.equal(fingerprint(),'7c87d6913a29f08bc77dfd8d5d845a7b4a6c3cde48da37e3160edc9a21c03979');
});
test('ZIP: standalone only, song metadata, timing, conductor geometry and vertical overflow',async()=>{
    const {default:save}=await import('../src/mini-save.js');
    const midi={timePerTick:50,songLength:7,notes:[0,6].map((tick,i)=>({key:i?55:48,tick,sec:i*.4,instrument:0,velocity:100}))};
    assert.equal(typeof save.build,'function');
    const fresh=save.world(midi,'新建地图 🎹'),other=save.world(midi,'新建地图 🎹');
    assert.ok(fresh.standalone);assert.equal(fresh.x,0);assert.equal(fresh.z,0);
    const desc=fresh.files.get('wdesc.fb');
    assert.equal('w'+new DataView(desc.buffer).getBigUint64(152,true),fresh.root);
    assert.equal(new DataView(desc.buffer).getUint32(104,true)+104,164);
    assert.ok(Buffer.from(desc).includes(Buffer.from('新建地图 🎹')));
    assert.ok(![...fresh.files.keys()].some(k=>k.startsWith('roles/')||k.startsWith('ss/')));
    assert.notDeepEqual(fresh.files.get('wdesc.fb'),other.files.get('wdesc.fb'));
    assert.deepEqual(fresh.files.get('wsize.fb'),fresh.files.get('wglobal.fb').slice(152,156));
    assert.deepEqual(fresh.layout.cells,save.plan(midi).cells);
    assert.equal(save.loadTemplate,undefined);
    assert.deepEqual(fresh.layout.cells.filter(c=>c[3]===702).map(c=>c[4]),[2,14]);
    const notes=n=>Array.from({length:n},(_,i)=>({...midi.notes[0],tick:i,sec:i*.1}));
    const credited=save.world({...midi,songName:'歌名',songAuthor:'作者',source:'Local',licenseType:3},'filename');
    const b=Buffer.from(credited.files.get('wdesc.fb'));
    const strAt=p=>{const off=p+b.readUInt32LE(p);return b.subarray(off+4,off+4+b.readUInt32LE(off)).toString();};
    assert.equal(strAt(104),'歌名');assert.equal(strAt(124),'CBNote By ZeroRaltal');
    assert.equal(strAt(116),'CC BY-SA 00:00 7ticks 2notes');assert.doesNotMatch(strAt(116),/@ZeroRaltal|[\r\n]/);
    for(const style of ['default','nbs']){
        for(const list of [notes(65).map(n=>({...n,sec:0})),notes(5000),[{...midi.notes[0],sec:2000}]]){
            const plan=save.plan({...midi,songLength:6000,notes:list},{style});
            assert.equal(plan.cells.filter(c=>c[3]>=690&&c[3]<=692).length,list.length);
            const coords=new Set(plan.cells.map(c=>c.slice(0,3).join(',')));assert.equal(coords.size,plan.cells.length);
            const blocks=new Map(plan.cells.map(([z,y,x,id])=>[[z,y,x].join(','),id]));
            const idAt=(z,y,x)=>blocks.get([z,y,x].join(','));
            for(const [z,y,x,id]of plan.cells){
                if(id===706)assert.equal(idAt(z,y-1,x),104);
                if(id===104)assert.equal(idAt(z,y+1,x),706);
                if(id===702||id>=690&&id<=692)assert.equal(idAt(z,y-1,x),undefined);
                if(id>=690&&id<=692){
                    assert.equal((y-1)%3,0);assert.ok(idAt(z,y+1,x)>=693&&idAt(z,y+1,x)<=695);
                    assert.equal([x-1,x+1].filter(r=>idAt(z,y+1,r)===104&&idAt(z,y+2,r)===706).length,1);
                }
            }
            assert.equal(plan.banks,1);
            if(list.length===65){assert.equal(plan.peak,65);assert.equal(plan.layers,style==='nbs'?17:9);assert.equal(plan.rows,1);}
            else assert.ok(plan.rows>1);
        }
    }
});
test('Both layouts share exact time, mapped timbre and multiplicity across entire rows',async()=>{
    const {default:circuit}=await import('../src/mini-circuit.js');
    const notes=Array.from({length:200},(_,tick)=>Array.from({length:tick%5?3:25},(_,i)=>({key:40+i%28,tick,velocity:100,instrument:i%16}))).flat();
    const song={timePerTick:100,notes,songLength:201};
    for(const style of ['default','nbs']){
        const p=circuit.saveLayout(song,{style,rowSpan:16,notesPerRow:8});
        assert.equal(p.notes.length,notes.length);assert.ok(p.rows>4);
        assert.deepEqual(p.notes.map(n=>n.step),notes.map(n=>n.tick));
        assert.equal(new Set(p.notes.map(n=>[n.top,n.data].join(','))).size,16);
        assert.equal(p.cells.filter(c=>c[3]>=693&&c[3]<=695).length,notes.length);
        assert.deepEqual(circuit.instrument(1,{harp:true}),[695,0]);assert.deepEqual(circuit.instrument(2,{harp:true}),[693,1]);
        assert.deepEqual(circuit.instrument(1,{voices:[0,9]}),[694,1]);
    }
});
for(const file of ['dev.html','index.html'])test(file+' Studio 独立目标，仅导出免模板电路存档、兼容旧配置并切回原目标',async t=>{
    const b=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
    t.after(()=>b.close());
    const page=await b.newPage({offline:true,serviceWorkers:'block',viewport:{width:1280,height:820}});
    page.setDefaultTimeout(6000);
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(resolve(file)).href+'?notice=false&lang=zh-CN');
    await page.click('#goalMini');
    assert.equal(await page.isVisible('#generate'),false);
    assert.equal(await page.locator('#miniMode,#miniTrigger,#miniMusic,#miniSoundFields').count(),0);
    await page.setInputFiles('#fileInput',{name:'test.cbnd',mimeType:'application/octet-stream',buffer:Buffer.from(codec.encodeV2({...score,notes:score.notes.map((n,i)=>i===0?{...n,instrument:3}:n)}))});
    await page.waitForSelector('#miniReadout');
    await page.click('#miniVoiceBox summary');
    const snare=page.locator('#miniVoice3');
    assert.equal(await snare.inputValue(),'auto');
    assert.match(await snare.getAttribute('title'),/C4/);
    assert.equal(await snare.locator('option[value="3"]').textContent(),'鼓 · 3');
    assert.equal(await snare.locator('option[value="23"]').textContent(),'综合 · 7');
    await snare.selectOption('3');
    assert.equal(await page.evaluate(()=>miniOptions().voices[3]),3);
    assert.equal(await page.evaluate(()=>studio.readShared(studio.sharedChanges()).data.miniVoice3),'3');
    await page.click('#miniVoiceReset');
    assert.equal(await page.evaluate(()=>miniOptions().voices[3]),'auto');
    assert.equal(await page.evaluate(()=>Object.hasOwn(studio.sharedChanges(),'miniVoice3')),false);
    await page.click('#miniVoiceBox summary');
    for(const id of ['gameOptions','mediaFormat','tabCode','tab3d','fileOptions'])assert.equal(await page.isVisible('#'+id),false,id);
    assert.ok(await page.isVisible('#waterfallWrapper'));
    assert.equal(await page.locator('#miniLua,#miniClock').count(),0);
    assert.equal(await page.locator('[name=miniMode]').count(),0);
    assert.equal(await page.locator('#miniFormat,#miniBasePicker,#miniBaseFiles,#miniCircuitFormat').count(),0);
    assert.match(await page.innerText('#miniReadout'),/3 个音符/);
    assert.match(await page.innerText('#exportBtn'),/导出存档 ZIP/);
    assert.equal(await page.isVisible('#miniBaseButton'),false);
    const downloadFresh=async(expected='test-miniworld.zip')=>{
        const [d]=await Promise.all([page.waitForEvent('download'),page.click('#exportBtn')]);
        assert.equal(d.suggestedFilename(),expected);
        const zip=readFileSync(await d.path());
        for(const k of ['wdesc.fb','wglobal.fb','thumb.png_','thumb.webp_','m0/x0z0.r','m0/x-1z-1.r','objlibs/livingtool.fb','pack_manifest.json'])assert.ok(zip.includes(Buffer.from(k)),k);
        for(const k of ['u1.p','.lua','.mid','.cbnd'])assert.equal(zip.includes(Buffer.from(k)),false,k);
    };
    await downloadFresh();
    assert.equal(await page.inputValue('#miniStyle'),'default');
    await page.selectOption('#miniStyle','nbs');assert.ok(await page.isVisible('#miniPerRow'));
    assert.equal(await page.isVisible('#miniSpan'),false);
    await page.click('#miniVoiceBox summary');await page.selectOption('#miniVoice0','5');
    assert.equal(await page.evaluate(()=>miniOptions().voices[0]),5);
    await page.click('#miniVoiceReset');assert.equal(await page.inputValue('#miniVoice0'),'16');
    await downloadFresh();
    assert.equal(await page.locator('#miniVoice0 option').count(),24);
    await page.click('#prefs');
    await page.locator('#advancedPane').evaluate(e=>e.open=true);
    await page.waitForFunction(()=>document.getElementById('configEditor').value.length>0);
    const config=JSON.parse(await page.inputValue('#configEditor'));
    assert.equal(config.miniVoice3,'auto');
    assert.equal(config.buildMode,'mini');assert.ok(!('miniMode' in config));assert.equal(config.miniVoiceSlots,8);
    assert.ok(!('miniClock' in config));assert.ok(!('miniFormat' in config));
    delete config.miniVoiceSlots;Object.assign(config,{miniClock:'Game.RunTime',miniFormat:'builder',miniMode:'trigger',miniRoot:'54',miniMusic:'67',miniVolume:'50',miniVoice0:'13'});
    await page.click('#preferences [data-close]');
    await page.click('#goalCmd');await page.selectOption('#structureFormat','text');
    await page.click('#goalMini');await page.click('#goalMedia');
    assert.ok(await page.isVisible('#mediaFormat'));assert.equal(await page.isVisible('#miniMode'),false);
    await page.click('#goalCmd');assert.equal(await page.inputValue('#structureFormat'),'text');
    await page.click('#prefs');await page.locator('#advancedPane').evaluate(e=>e.open=true);
    await page.waitForFunction(()=>document.querySelector('#configEditor').value.includes('"cmd"'));
    await page.fill('#configEditor',JSON.stringify(config));
    await page.locator('#applyConfig').click();
    await page.waitForFunction(()=>document.querySelector('#configMessage').textContent.length>0);
    assert.equal(await page.locator('#configMessage.error').count(),0);
    await page.click('#preferences [data-close]');
    assert.equal(await page.isChecked('#goalMini'),true);assert.equal(await page.locator('#miniTrigger').count(),0);
    for(const width of [320,390,720,768,1280]){
        await page.setViewportSize({width,height:730});
        await page.waitForFunction(()=>!matchMedia('(max-width:720px)').matches||document.querySelector('.workspace').classList.contains('collapsed'));
        assert.equal(await page.evaluate(()=>['buildMode','resultBar'].every(id=>{const e=document.getElementById(id);return e.scrollWidth<=e.clientWidth+1})),true,'width '+width);
    }
    assert.equal(await page.inputValue('#miniVoice0'),'17');
    assert.ok(await page.isEnabled('#exportBtn'));
    assert.equal(await page.textContent('#exportFileName'),'test-miniworld.zip');
    await page.setInputFiles('#fileInput',{name:'import.cbnd',mimeType:'application/octet-stream',buffer:Buffer.from(codec.encodeV2({...score,songName:'试音:01'}))});
    await page.waitForFunction(()=>document.getElementById('exportFileName').textContent==='试音_01-miniworld.zip');
    await downloadFresh('试音_01-miniworld.zip');
    assert.equal(await page.locator('#publish,#publishGroup').count(),0);
    await page.evaluate(()=>{apiOnline=true;studio.publish();});
    const action=page.locator('#playMenu + #shareBtn');
    assert.equal(await action.getAttribute('aria-label'),'投稿到曲库');
    await page.click('#prefs');
    for(const [lang,harp,iron] of [['ja','ハープ','鉄琴'],['zh-TW','豎琴/鋼琴','鐵木琴（顫音琴）'],['zh-CN','竖琴/钢琴','铁木琴（颤音琴）']]){
        await page.selectOption('#langSelect',lang);
        assert.equal(await page.locator('#wfLegend [data-instrument="0"]').textContent(),harp);
        assert.equal(await page.locator('#miniVoiceList label').nth(10).locator('span').textContent(),iron);
    }
    await page.click('#preferences [data-close]');
    const guide=page.locator('#miniImport');
    assert.equal(await guide.locator('ol li').count(),4);
    assert.match(await guide.innerText(),/官方版导入方法[\s\S]*新建一个空存档[\s\S]*只删除其 M0[\s\S]*保留文件夹[\s\S]*解压 ZIP[\s\S]*打开 m0[\s\S]*直接复制[\s\S]*无需重启游戏/);
    assert.equal(await guide.locator('code').isVisible(),false);
    await guide.locator('summary').last().click();
    assert.match(await guide.innerText(),/0\.44\.2[\s\S]*关闭游戏/);
    assert.ok(await guide.locator('code').isVisible());
    await guide.locator('summary').first().click();
    assert.equal(await page.textContent('#miniImport code'),String.raw`%APPDATA%\miniworddata1\data`);
    for(const width of [320,390,570,571,725,1280]){
        await page.setViewportSize({width,height:740});
        await page.waitForFunction(()=>!matchMedia('(max-width:720px)').matches||document.querySelector('.workspace').classList.contains('collapsed'));
        assert.equal(await page.isVisible('#resultBar'),width>570);
        if(width<=570){
            const gap=await page.evaluate(()=>document.getElementById('waterfallWrapper').getBoundingClientRect().top-document.getElementById('inspector').getBoundingClientRect().bottom);
            assert.ok(gap>=0&&gap<=12,`empty bar left ${gap}px at ${width}px`);
        }
        assert.ok(await action.evaluate(btn=>{
            const row=btn.parentElement,rect=btn.getBoundingClientRect();
            const menu=btn.previousElementSibling.querySelector('summary'),bounds=menu.getBoundingClientRect();
            return rect.left>bounds.right&&rect.width>=32&&rect.width===bounds.width&&rect.height===bounds.height&&
                getComputedStyle(menu).borderRadius===getComputedStyle(btn).borderRadius&&
                row.scrollWidth<=row.clientWidth+1&&getComputedStyle(btn).backgroundColor!=='rgba(0, 0, 0, 0)';
        }),`action at ${width}px`);
    }
    assert.deepEqual(errors,[]);
});
