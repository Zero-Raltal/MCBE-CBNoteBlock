import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import codec from '../src/cbnd-v2.js';
import {worldFiles} from './world-files.mjs';
const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const {PianoLayout,compileScore}=runInNewContext(read('core.js')+'\n'+read('src/piano.js')+'\n;({PianoLayout,compileScore})',{TextDecoder,TextEncoder});
const note=(tick,midi,instrument=0,props={})=>({tick,key:midi-12,instrument,velocity:95,...props});
function build(notes,songLength=20,octaveShift=0,loop){
    const commands=compileScore(notes,{platform:'bedrock',scoreboardName:'p88',octaveShift,loop});
    return PianoLayout.build({notes,octaveShift,songLength,commands,signText:'test sign'});
}
const coords=b=>[b.x,b.y,b.z].join();
const directions=[[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]];
function target(b,offsets){return offsets.map((v,i)=>[b.x,b.y,b.z][i]+Number(v.slice(1))).join();}
function checkChain(l){
    const occupied=new Map(l.blocks.map(b=>[coords(b),b]));
    assert.equal(l.blocks.length,occupied.size);
    for(const b of l.blocks)assert.ok([b.x,b.y,b.z].every((n,i)=>n>=0&&n<l.size[i]));
    const commands=l.blocks.filter(b=>b.command);
    assert.equal(commands.length,l.commandCount);
    const roots=commands.filter(b=>!b.auto).sort((a,b)=>a.index-b.index);
    assert.deepEqual(Array.from(roots,b=>b.t),['impulse','impulse','repeat']);
    const visited=new Set();
    for(let first of roots){
        while(first?.command){
            assert.ok(!visited.has(first));visited.add(first);
            const [x,y,z]=directions[first.facing];
            first=occupied.get([first.x+x,first.y+y,first.z+z].join());
        }
    }
    assert.equal(visited.size,commands.length);
    const lever=l.blocks.find(b=>b.t==='lever');
    assert.equal(occupied.get([lever.x+1,lever.y,lever.z].join()).block,'minecraft:black_concrete');
    assert.equal(coords(roots[0]),[lever.x+2,lever.y,lever.z].join());
    assert.equal(l.blocks.filter(b=>b.t==='sign'&&b.wallFacing==='west').length,1);
    const [pulse,off,repeat]=roots;
    const torch=occupied.get([lever.x+1,lever.y+1,lever.z].join());
    assert.equal(torch.t,'torch');assert.equal(torch.att,'top');
    assert.equal(coords(off),[torch.x,torch.y+1,torch.z].join());
    assert.equal(repeat.command,'scoreboard players add @a p88 1');
    assert.match(off.command,/^setblock .* minecraft:air$/);
    assert.ok(commands.some(b=>b.command.endsWith('minecraft:redstone_block')));
    for(const b of commands)for(const [dx,dy,dz] of directions){
        let x=b.x,y=b.y,z=b.z,covered=false;
        while(x>=0&&y>=0&&z>=0&&x<l.size[0]&&y<l.size[1]&&z<l.size[2]){
            x+=dx;y+=dy;z+=dz;
            if(occupied.get([x,y,z].join())?.t==='solid'){covered=true;break;}
        }
        assert.ok(covered,'exposed command '+coords(b)+' direction '+[dx,dy,dz]);
    }
    assert.match(pulse.command,/objectives add p88 dummy/);
    for(const b of commands){
        const set=b.command.match(/setblock (\S+ \S+ \S+)/);
        if(set){const pos=target(b,set[1].split(' '));assert.equal(pos,[repeat.x,repeat.y-1,repeat.z].join());assert.ok(!occupied.has(pos));}
        assert.doesNotMatch(b.command,/if block|open_bit|unless block/);
        assert.ok(Buffer.byteLength(b.command)<65536);
    }
}
test('A0–C8 共 88 个独立键，命令链不外露，跨行和跨层仍能顺序走完',()=>{
    const notes=Array.from({length:88},(_,i)=>note(0,21+i));
    const l=build(notes);checkChain(l);
    assert.deepEqual(Array.from(l.size),[64,150,232]);
    assert.equal(l.keys.filter(k=>k.black).length,36);
    assert.equal(l.keys.filter(k=>!k.black).length,52);
    assert.equal(l.events.get(0).length,88);
    for(const k of l.keys){
        const parts=l.blocks.filter(b=>b.pianoKey===k.midi);
        assert.equal(parts.length,k.rects.reduce((a,[x,z,u,v])=>a+2*(u-x+1)*(v-z+1),0));
        assert.equal(k.y,k.black?63:62);
        for(const b of parts){
            // 右边始终以四格宽的前端为准，不能跟着后段的凹槽向左移。
            const rim=b.x===5||b.z===k.rects[0][3];
            assert.equal(b.block,k.black?'minecraft:black_terracotta':rim?'minecraft:white_concrete':'minecraft:smooth_quartz');
        }
    }
    const solids=new Map(l.blocks.map(b=>[coords(b),b]));
    for(const b of l.blocks.filter(b=>b.pianoKey!=null)){
        assert.ok(solids.get([b.x,b.y-1,b.z].join())?.block,'floating '+coords(b));
        if(b.block==='minecraft:black_terracotta')for(const dz of [-1,1]){
            const beside=solids.get([b.x,b.y,b.z+dz].join());
            if(beside?.block===b.block)assert.equal(beside.pianoKey,b.pianoKey);
        }
    }
    for(const [i,k] of l.keys.entries()){
        const [x0,z0,x1,z1]=k.rects[0];
        if(!k.black){assert.equal(z1-z0+1,4);continue;}
        assert.equal(z1-z0+1,2);
        assert.equal(l.keys[i-1].rects[0][3],z0);
        assert.equal(l.keys[i+1].rects[0][1],z1);
        for(let x=x0;x<=x1;x++)for(const [z,d] of [[z0-1,-1],[z1+1,1]])
            assert.equal(solids.get([x,k.y,z].join()).pianoKey,k.midi+d,'slot '+k.midi);
    }
    const lights=l.blocks.filter(b=>b.t==='light');
    assert.ok(lights.some(b=>b.x<35&&b.y>35&&b.y<56));
    assert.ok(lights.some(b=>b.x>35&&b.y>80));
    assert.ok(lights.every(b=>b.block==='minecraft:light_block_15'));
    const lever=l.blocks.find(b=>b.t==='lever'),sign=l.blocks.find(b=>b.t==='sign');
    assert.equal((lever.z+sign.z)/2,l.size[2]/2);assert.equal(lever.y,50);
    assert.equal(solids.get([l.spawn.x,l.spawn.y-1,l.spawn.z].join()).t,'solid');
    assert.ok(!solids.has(coords(l.spawn)));
    const run=runFills(l);run(1,Array.from(l.events.get(0)));run(4,[]);run(1,Array.from(l.events.get(0)));run(-1,[]);
    // 超过一层，含同键不同乐器、不同音分。
    const big=build(Array.from({length:1200},(_,i)=>note(i%10,40+(i%48),0,{pitch:Math.floor(i/48)})));
    assert.ok(big.commandCount>1040);checkChain(big);
});
// 从相对坐标解析实际 fill 命令，在同一张方块表上逐刻重放，避免只测动画事件表。
function runFills(layout){
    const grid=new Map(layout.blocks.filter(b=>b.block).map(b=>[coords(b),b.block]));
    const fills=layout.blocks.filter(b=>b.command?.includes('fill ')).sort((a,b)=>a.index-b.index);
    return function run(score,expected){
        for(const b of fills){
            const stop=b.command.startsWith('fill ');
            if(stop!==(score<0))continue;
            const [condition,cmd]=stop?['',b.command.slice(5)]:b.command.split(' run fill ');
            const selectors=condition.match(/scores=\{([^}]+)\}/g);
            const matches=stop||selectors.every(sel=>sel.slice(8,-1).split(',').every(item=>{
                const [_,neg,lo,hi]=item.match(/^p88=(!?)(-?\d+)(?:\.\.(\d*))?$/);
                return (score>=+lo&&score<=(hi===''?Infinity:+(hi??lo)))!==!!neg;
            }))!==condition.includes('unless entity');
            if(!matches)continue;
            const args=cmd.split(' '),block=args[6];
            const [x0,y,z]=target(b,args.slice(0,3)).split(',').map(Number);
            const [x1,y1,z1]=target(b,args.slice(3,6)).split(',').map(Number);
            assert.equal(y,y1);
            for(let x=x0;x<=x1;x++)for(let zz=z;zz<=z1;zz++){
                const id=[x,y,zz].join();
                if(args[7]==='replace'&&grid.has(id))continue;
                if(block==='minecraft:air')grid.delete(id);else grid.set(id,block);
            }
        }
        for(const k of layout.keys)for(const [x0,z0,x1,z1,material] of k.faces){
            for(let x=x0;x<=x1;x++)for(let z=z0;z<=z1;z++){
                assert.equal(grid.get([x,k.y,z].join()),material,'key core '+k.midi);
                assert.equal(grid.get([x,k.y+1,z].join()),expected.includes(k.midi)?undefined:material,`score ${score}, MIDI ${k.midi}`);
                assert.ok(grid.has([x,k.y-1,z].join()));
            }
        }
    };
}
test('F#4 和弦与重复起音逐刻降一格，不吞打击乐；末刻、关杆及循环回跳复位',()=>{
    const notes=[note(0,66),note(0,66,1),note(0,65,12),note(0,60,2),note(0,61,3),note(0,62,4),note(0,63,11,{channel:9}),note(1,66),note(3,66),note(6,108)];
    const l=build(notes,7),run=runFills(l);
    assert.ok(l.keys[66-21].black);
    assert.equal(l.blocks.filter(b=>b.command?.includes(' run playsound ')).length,8);
    const frames=[[65,66],[65,66],[65],[66],[66],[66],[108],[]];
    frames.forEach((f,i)=>{assert.deepEqual(Array.from(l.events.get(i)||[]).sort(),f);run(i+1,f);});
    run(1,frames[0]);run(-1,[]);run(1,frames[0]);
    const loop=build(notes,7,0,{enabled:true,startTick:3,songLength:7});
    assert.equal(loop.blocks.find(b=>b.index===loop.commandCount-1).command,'scoreboard players set @a[scores={p88=8..}] p88 3');
    assert.deepEqual(Array.from(build([note(0,54,0,{pitch:55}),note(0,108),note(0,4)],10,1).events.get(0)),[67,108,28]);
});
for(const file of ['dev.html','index.html'])test(file+' 钢琴目标可从 Java 切入并还原，预览按键与双格式下载一致',async t=>{
    const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,locale:'zh-CN',viewport:{width:1280,height:850}});
    page.setDefaultTimeout(25000);
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(resolve(file)).href+'?notice=false&lang=zh-CN');
    await page.waitForSelector('body:not(.loading)');
    await page.evaluate(()=>{
        const original=sceneGeometry;sceneGeometry=(layout,...args)=>{
            const geo=original(layout,...args);if(layout.piano){window.pianoLayout=layout;window.pianoGeo=geo;}return geo;
        };
        document.querySelector('#onlineTextures:checked')?.click();
    });
    const notes=[note(0,66),note(0,65,7),note(0,60,2),note(70,72)];
    const buffer=Buffer.from(codec.encodeV2({tempo:20,timePerTick:50,songLength:90,notes}));
    await page.setInputFiles('#fileInput',{name:'keys.cbnd',mimeType:'application/octet-stream',buffer});
    await page.waitForSelector('#tabNotes[aria-selected=true]');
    await page.selectOption('#targetPlatform','java');await page.selectOption('#structureFormat','schem');
    await page.click('#goalPiano');await page.waitForFunction(()=>window.pianoGeo?.piano.size===88);
    assert.equal(await page.inputValue('#targetPlatform'),'bedrock');assert.ok(await page.isDisabled('#targetPlatform'));
    assert.deepEqual(await page.evaluate(()=>Array.from(document.querySelector('#structureFormat').options).filter(o=>!o.disabled).map(o=>o.value)),['structure','world']);
    assert.equal(await page.evaluate(()=>pianoGeo.ticks.get(0).length),2);
    const view=await page.evaluate(()=>{
        const g=pianoGeo,keys=visibleTextureKeys(g.blocks,false);
        const player={x:-10,y:22,z:109,yaw:-.35,pitch:-.24};
        const f=walkFrame(player,400,603,{x:200,y:301,w:400,h:603},g);
        // 从琴身中部斜看远端琴腿，沿腿正面两侧之间取样。旧的 96 格裁面将上半段切成天空。
        const [x,y,d]=f.project(5,35,7);
        const samples=['webgl2','2d'].map(type=>{
            const c=document.createElement('canvas');c.width=400;c.height=603;
            const ctx=c.getContext(type),gpu=type==='webgl2';
            const draw=gpu?makeGLRenderer(ctx):makeCanvasRenderer(ctx);
            draw(f,g,new Set(),true,false,false);
            if(!gpu)return [...ctx.getImageData(Math.floor(x),Math.floor(y),1,1).data];
            const px=new Uint8Array(4);ctx.readPixels(Math.floor(x),602-Math.floor(y),1,1,ctx.RGBA,ctx.UNSIGNED_BYTE,px);
            return [...px];
        });
        return {samples,depth:1-d,far:f.far,path:keys.has('deepslate_tiles')&&bedrockFiles.get('deepslate_tiles')};
    });
    assert.equal(view.path,'deepslate/deepslate_tiles');assert.ok(view.depth>96&&view.far>view.depth);
    for(const pixel of view.samples)assert.ok(pixel[3]===255&&pixel[2]<110,JSON.stringify(view));
    await page.click('#playBtn');await page.waitForFunction(()=>isPlaying&&previewCurrentTick>=5);
    assert.equal(await page.evaluate(()=>pianoGeo.piano.get(66).down),false);await page.click('#stopBtn');
    for(const format of ['world','structure']){
        await page.selectOption('#structureFormat',format);
        const [download]=await Promise.all([page.waitForEvent('download'),page.click('#exportBtn')]);
        assert.equal(download.suggestedFilename(),format==='structure'?'keys_piano.mcstructure':'keys_piano.mcworld');
        const bytes=readFileSync(await download.path());
        const raw=format==='structure'?bytes:worldFiles(bytes).get('db/000005.ldb');
        if(format==='structure'){assert.equal(bytes[0],10);assert.ok(bytes.length>64*150*232*8);}
        assert.ok(!raw.includes('open_bit"='));assert.ok(raw.includes('minecraft:redstone_torch'));
        for(const s of ['minecraft:black_terracotta','minecraft:smooth_quartz','minecraft:white_concrete','minecraft:light_block_15','minecraft:black_concrete','note.harp',' run fill ','minecraft:lever','minecraft:wall_sign','scoreboard objectives add','minecraft:redstone_block'])assert.ok(raw.includes(Buffer.from(s)),s);
    }
    assert.equal(await page.evaluate(()=>studio.readShared(studio.sharedChanges()).data.structureFormat),'structure');
    await page.click('#goalCmd');assert.equal(await page.inputValue('#targetPlatform'),'java');assert.equal(await page.inputValue('#structureFormat'),'schem');
    await page.click('#goalPiano');assert.equal(await page.inputValue('#structureFormat'),'structure');
    assert.deepEqual(errors,[]);
});
