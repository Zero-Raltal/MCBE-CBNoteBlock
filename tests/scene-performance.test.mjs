import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {pulses} from './fixtures.mjs';

async function start(t,file,canvas=false){
    const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true,locale:'zh-CN',viewport:{width:1280,height:820},deviceScaleFactor:2});
    page.setDefaultTimeout(8000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',m=>{if(/WebGL: INVALID|ERROR: 0:|ReferenceError:|TypeError:/.test(m.text()))errors.push(m.text().slice(0,250));});
    t.after(()=>assert.deepEqual(errors,[]));
    if(canvas)await page.addInitScript(()=>{
        const get=HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext=function(type,...args){return type==='webgl2'?null:get.call(this,type,...args);};
    });
    await page.goto(pathToFileURL(resolve(file)).href+'?notice=false&lang=zh-CN');
    await page.waitForSelector('body:not(.loading)');
    await page.evaluate(()=>{
        const grass=makeGrassTile;window.grassCount=0;
        makeGrassTile=()=>{grassCount++;return grass();};
        const wrap=(make,kind)=>(...args)=>{
            const render=make(...args);
            return (frame,geo,active,light,grid,ground,pack)=>{
                render(frame,geo,active,light,grid,ground,pack);
                window.probe={frame,geo,ground,kind};
            };
        };
        makeGLRenderer=wrap(makeGLRenderer,'gl');makeCanvasRenderer=wrap(makeCanvasRenderer,'canvas');
        document.querySelector('#onlineTextures:checked')?.click();
    });
    await page.setInputFiles('#fileInput',{name:'scene.mid',mimeType:'audio/midi',buffer:pulses(140)});
    await page.waitForSelector('#tabNotes[aria-selected=true]');
    return page;
}
for(const file of ['dev.html','index.html']){
    for(const canvas of [false,true])test(`${file} 透视位移、视差、按键焦点和按格式加载地面 (${canvas?'Canvas':'WebGL'})`,async t=>{
        const p=await start(t,file,canvas);
        await p.selectOption('#targetPlatform','java');
        await p.selectOption('#structureFormat','schem');
        await p.click('#tab3d');await p.selectOption('#camera','perspective');
        await p.waitForFunction(()=>window.probe?.frame.eye);
        const before=await p.evaluate(()=>{
            const {frame:f,kind,ground}=probe;
            const r=document.querySelector('#scene').getBoundingClientRect();
            window.fixedPoints=[4,12].map(k=>f.eye.map((v,i)=>v-k*f.normal[i]));
            return {ground,grassCount,kind,x:r.left+f.ox,y:r.top+f.oy,scale:f.scale,ox:f.ox,eye:f.eye};
        });
        assert.equal(before.kind,canvas?'canvas':'gl');assert.equal(before.ground,false);assert.equal(before.grassCount,0);
        await p.mouse.move(before.x,before.y);await p.mouse.down({button:'right'});
        await p.mouse.move(before.x+50,before.y,{steps:3});await p.mouse.up({button:'right'});
        await p.waitForFunction(()=>probe.frame.project(...fixedPoints[1])[0]>probe.frame.ox+1);
        const after=await p.evaluate(()=>{
            const f=probe.frame;return {shifts:fixedPoints.map(point=>f.project(...point)[0]-f.ox),eye:f.eye,ox:f.ox};
        });
        assert.ok(Math.abs(after.shifts[0]/after.shifts[1]-3)<1e-5);
        assert.notDeepEqual(after.eye,before.eye);assert.equal(after.ox,before.ox);
        await p.mouse.wheel(0,-120);
        await p.waitForFunction(old=>dot3(probe.frame.normal,probe.frame.eye.map((v,i)=>v-old[i]))<-.1,after.eye);
        assert.equal(await p.evaluate(()=>probe.frame.scale),before.scale);
        for(const [key,axis,sign] of [['w','normal',-1],['s','normal',1],['a','right',-1],['d','right',1],['Space','y',1],['Shift','y',-1]]){
            const old=await p.evaluate(()=>probe.frame.eye);
            await p.keyboard.down(key);
            await p.waitForFunction(({old,axis,sign})=>{
                const f=probe.frame,delta=f.eye.map((v,i)=>v-old[i]);
                return sign*(axis==='y'?delta[1]:dot3(delta,f[axis]))>.08;
            },{old,axis,sign});
            await p.keyboard.up(key);
            if(axis!=='y')assert.equal(await p.evaluate(()=>probe.frame.eye[1]),old[1]);
        }
        assert.equal(await p.evaluate(()=>isPlaying),false);
        await p.keyboard.down('w');await p.focus('#camera');await p.keyboard.up('w');
        const stopped=await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(probe.frame.eye)))));
        await p.keyboard.press('d');
        assert.deepEqual(await p.evaluate(()=>probe.frame.eye),stopped);
        await p.selectOption('#structureFormat','structure');await p.waitForFunction(()=>!probe.ground);
        assert.equal(await p.evaluate(()=>grassCount),0);
        await p.selectOption('#targetPlatform','bedrock');await p.selectOption('#structureFormat','world');
        await p.waitForFunction(()=>probe.ground&&grassCount===1);
        await p.selectOption('#camera','iso');await p.waitForFunction(()=>!probe.frame.eye);
        const isoStart=await p.evaluate(()=>probe.frame.center);
        await p.keyboard.down('w');
        await p.waitForFunction(old=>dot3(probe.frame.normal,probe.frame.center.map((v,i)=>v-old[i]))<-.1,isoStart);
        await p.keyboard.up('w');
        assert.equal(await p.evaluate(()=>probe.frame.center[1]),isoStart[1]);
        await p.keyboard.down('Space');await p.waitForFunction(y=>probe.frame.center[1]>y+.05,isoStart[1]);
        await p.keyboard.up('Space');assert.equal(await p.evaluate(()=>isPlaying),false);
        await p.keyboard.down('Shift');await p.waitForFunction(y=>probe.frame.center[1]<y,isoStart[1]);
        await p.keyboard.up('Shift');await p.keyboard.press('f');
        await p.waitForFunction(old=>probe.frame.center.every((v,i)=>v===old[i]),isoStart);
    });
    test(`${file} 大结构继续渲染，切层恢复内部面，静止视角复用`,async t=>{
        const p=await start(t,file);
        await p.evaluate(()=>{window.fitsOriginal=fitsRedstonePreview;fitsRedstonePreview=(_,manual)=>!!manual;});
        await p.evaluate(()=>document.querySelector('#goalRs').click());await p.click('#tab3d');await p.click('#continueRender');
        await p.waitForFunction(()=>window.probe?.geo.boxes.length>0&&document.querySelector('#renderMessage').hidden);
        const result=await p.evaluate(()=>{
            fitsRedstonePreview=fitsOriginal;
            const prior=lastChainCmds;lastChainCmds=Array(16*16*300-2).fill({cmd:'',ticks:[]});
            const layout=previewCommandLayout(true);lastChainCmds=prior;
            const full=sceneGeometry(layout,Infinity,true),slice=sceneGeometry(layout,3,true),exploded=sceneGeometry(layout,Infinity,true,1);
            const top=slice.boxes.filter(b=>b.cy===3.5).length;
            const f=probe.frame;
            document.getElementById('softLight').dispatchEvent(new Event('change'));
            return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve({same:f===probe.frame,top,full:full.boxes.length,all:exploded.boxes.length}))));
        });
        t.diagnostic(JSON.stringify(result));
        assert.equal(result.top,256);assert.equal(result.full,result.all-14*14*298);assert.equal(result.same,true);
    });
    test(`${file} 持续卡顿降级、平稳恢复、关闭持久化及 Web Audio 预约清理`,async t=>{
        const p=await start(t,file);
        const levels=await p.evaluate(()=>{
            const actual=requestAnimationFrame,cancel=cancelAnimationFrame;
            let tick=0,id=0;const waiting=new Map();
            Object.defineProperty(performance,'now',{configurable:true,value:()=>tick});
            window.requestAnimationFrame=cb=>{waiting.set(++id,cb);return id;};window.cancelAnimationFrame=i=>waiting.delete(i);
            const step=ms=>{const list=[...waiting.values()];waiting.clear();tick+=ms;list.forEach(f=>f(tick));};
            const control=createVisualQuality(()=>{}),out=[];control.watch();
            for(const [frames,ms] of [[15,52],[15,52],[370,17],[13,55]]){
                for(let n=0;n<frames;n++){control.watch();step(ms);}out.push(control.level);
            }
            document.querySelector('#autoQuality').click();out.push(control.level);
            delete performance.now;window.requestAnimationFrame=actual;window.cancelAnimationFrame=cancel;return out;
        });
        assert.deepEqual(levels,[1,2,0,1,0]);
        await p.reload();await p.waitForSelector('body:not(.loading)');assert.equal(await p.isChecked('#autoQuality'),false);
        await p.setInputFiles('#fileInput',{name:'audio.mid',mimeType:'audio/midi',buffer:pulses(50)});
        await p.waitForSelector('#tabNotes[aria-selected=true]');await p.click('#playBtn');await p.waitForFunction(()=>isPlaying);
        assert.deepEqual(await p.evaluate(()=>{
            const n=previewNotes[0];previewNotesByTick=new Map([[0,[n]],[1,[n]],[2,[n]],[3,[n]]]);
            previewTimePerTick=50;previewSpeed=1;seekToTick(0);
            const times=[...pendingAudio.values()];pausePreview();
            return [times.length,Math.round((times[1]-times[0])*1000),pendingAudio.size];
        }),[2,50,0]);
    });
}

for(const file of ['dev.html','index.html'])test(`${file} 低机位的地面连续，远景标记平滑过渡`,async t=>{
    const p=await start(t,file);
    const samples=await p.evaluate(()=>{
        const results=[];
        for(const gpu of [false,true]){
            const surface=document.createElement('canvas'),copy=document.createElement('canvas');
            const w=surface.width=copy.width=320,h=surface.height=copy.height=220;
            const ctx=copy.getContext('2d',{willReadFrequently:true});
            const gl=gpu&&surface.getContext('webgl2',{preserveDrawingBuffer:true,stencil:true});
            if(gpu&&!gl)continue;
            const render=gpu?makeGLRenderer(gl):makeCanvasRenderer(surface.getContext('2d'));
            function pixels(frame,geo,grid,ground){
                render(frame,geo,new Set(),true,grid,ground);
                ctx.drawImage(surface,0,0);
                return ctx.getImageData(0,0,w,h).data;
            }
            const model={boxes:[],blocks:[]},rect={x:w/2,y:h/2,w,h};
            const low=perspectiveFrame(cameraAxes({yaw:0,pitch:.1}),[0,5,0],w,h,rect,240,300,40);
            const turf=pixels(low,model,false,true),lines=pixels(low,model,true,true);
            let grass=0,grid=0;
            for(let i=w*(h-32)*4;i<turf.length;i+=4){
                if(turf[i+1]>turf[i+2]+15)grass++;
                if(turf[i+1]>lines[i+1]+3)grid++;
            }
            const note=sceneGeometry({size:[1,1,1],blocks:[{t:'noteblock',x:0,y:0,z:0,note:8,ins:0}]},Infinity,true);
            const toggle=document.querySelector('#noteClicks');
            const below=perspectiveFrame(cameraAxes({yaw:0,pitch:-.65}),[0,-4,0],w,h,rect,240,300,.04);
            const underside=pixels(below,model,false,true);
            let dirt=0;
            for(let i=0;i<underside.length;i+=4)if(underside[i]>underside[i+1]+12&&underside[i+1]>underside[i+2]+5)dirt++;
            const contrast=[1.5,5,9,12,14].map(size=>{
                const eye=[.5,.5+240/size,.5];
                const frame=perspectiveFrame(cameraAxes({yaw:0,pitch:Math.PI/2}),eye,w,h,rect,240,300,.045);
                toggle.checked=false;const off=pixels(frame,note,false,false);
                toggle.checked=true;const on=pixels(frame,note,false,false);
                let diff=0;
                for(let i=0;i<off.length;i+=4)diff+=Math.abs(off[i+1]-on[i+1]);
                return diff;
            });
            // 距顶面中心 10 格，投影宽度约 32 像素。改变俯仰不能抹掉未被压缩方向的笔画。
            const sharpness=[[Math.PI/2,0],[.28,0],[.28,.65],[.42,.65]].map(([pitch,yaw])=>{
                const axes=cameraAxes({yaw,pitch});
                const eye=axes.normal.map((v,i)=>10*v+(i===1?1:.5));
                const frame=perspectiveFrame(axes,eye,w,h,rect,320,300,.045);
                toggle.checked=false;const off=pixels(frame,note,false,false);
                toggle.checked=true;const on=pixels(frame,note,false,false);
                let peak=0,edge=0;
                for(let i=1;i<off.length-4;i+=4){
                    const d=on[i]-off[i];
                    peak=Math.max(peak,d);edge=Math.max(edge,Math.abs(d-(on[i+4]-off[i+4])));
                }
                return [peak,edge];
            });
            results.push({gpu,grass,grid,dirt,contrast,sharpness});
        }
        return results;
    });
    for(const s of samples){
        t.diagnostic(JSON.stringify(s));
        assert.ok(s.grass>320*30&&s.grid>100,'the floor and grid must extend to the bottom of the viewport');
        assert.ok(s.dirt>320*160,'brown underside must face the camera below ground');
        const [vertical,...oblique]=s.sharpness;
        for(const [peak,edge] of oblique){
            assert.ok(peak>vertical[0]*.75&&edge>vertical[1]*.5,'shallow angles must preserve the uncompressed stroke edges');
        }
        const [tiny,faint,medium,readable,near]=s.contrast;
        assert.ok(faint>0&&faint<medium,'5px is still visible with filtered strokes');
        assert.equal(tiny,0);assert.ok(medium>0&&readable>medium&&near>0,'markers should fade before becoming too small');
    }
});

for(const file of ['dev.html','index.html'])test(`${file} 同一帧按距离合并方块，播放和靠近时恢复原几何`,async t=>{
    const page=await start(t,file);
    const result=await page.evaluate(()=>{
        const blocks=[];
        for(const z of [0,120])for(let x=0;x<32;x++)blocks.push({x,y:0,z,t:'solid'});
        const geo=sceneGeometry({size:[32,1,121],blocks},Infinity,true);
        const lod=createSceneLOD(geo.boxes,blocks),visible=makeViewBatches(geo.boxes,lod);
        const rect={x:320,y:180,w:640,h:360},axes=cameraAxes({yaw:0,pitch:0});
        function camera(z){return perspectiveFrame(axes,[16,.5,z],640,360,rect,300,400,.045);}
        const mixed=camera(142),far=camera(230);
        function count(frame,id){
            let n=0;lod.update(new Set(id==null?[]:[id]));visible(frame,false,(a,b)=>n+=b-a);return n;
        }
        const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
        const gl=canvas.getContext('webgl2',{preserveDrawingBuffer:true});
        const data={raw:geo.boxes.length,mixed:count(mixed),far:count(far),lit:count(far,1),again:count(far),hit:pickBlock(mixed,geo.boxes,321,180)};
        if(gl){
            const render=makeGLRenderer(gl),submit=gl.drawElementsInstanced.bind(gl);
            let n=0;gl.drawElementsInstanced=(...args)=>{n+=args[4];submit(...args);};
            render(mixed,geo,new Set(),true,false,false);data.submitted=n;
        }
        return data;
    });
    t.diagnostic(JSON.stringify(result));
    assert.ok(result.far<result.mixed&&result.mixed<result.raw);
    assert.equal(result.lit,result.mixed);assert.equal(result.far,result.again);
    assert.equal(result.hit,48);if(result.submitted!=null)assert.equal(result.submitted,result.mixed);
});

for(const file of ['dev.html','index.html'])test(`${file} NBS 经典独立粉为十字，墙上火把根部贴支撑、头部朝外`,async t=>{
    const p=await start(t,file);
    const checks=await p.evaluate(()=>{
        const errors=[],dirs={north:[0,-1],south:[0,1],east:[1,0],west:[-1,0]};
        let wires=0,torches=0;
        for(const count of [1,5,9]){
            const notes=Array.from({length:count},()=>({instrument:0,tick:0,key:54,velocity:100}));
            const layout=buildRedstoneLayout(notes,{style:'nbs',msPerTick:50,notesPerRow:8});
            const cells=new Map(layout.blocks.map(b=>[[b.x,b.y,b.z].join(),b]));
            const geo=sceneGeometry(layout,Infinity,true);
            const peek=(b,x,z)=>cells.get([b.x+x,b.y,b.z+z].join());
            geo.blocks.forEach((b,i)=>{
                if(b.t==='torch'){
                    const [dx,dz]=dirs[b.att],parts=geo.boxes.filter(q=>q.index===i);
                    const [stem,tip]=parts;
                    const offset=q=>(q.cx-b.x-.5)*dx+(q.cz-b.z-.5)*dz;
                    const base=turnSceneVector(stem,[0,-stem.h/2,0]);
                    if(peek(b,dx,dz)?.t!=='solid'||Math.abs(offset(stem)+base[0]*dx+base[2]*dz-.5)>1e-6||
                        !(offset(stem)>offset(tip)&&tip.cy>stem.cy))errors.push(['attachment',b]);
                    const [fx,fz]=dirs[rsJavaBlock(b).props.facing];
                    if(fx!==-dx||fz!==-dz||rsBedrockPaletteInfo(b).states[0].value!==b.att)errors.push(['export',b]);
                    torches++;
                }else if(b.t==='wire'){
                    const links=Object.values(dirs).filter(([x,z])=>['wire','button','torch','repeater'].includes(peek(b,x,z)?.t));
                    const parts=geo.boxes.filter(q=>q.index===i);
                    const step=b.x===0&&(b.z===2||b.z===3);
                    if(step){
                        if(!parts.some(q=>q.d===1)||parts.some(q=>q.w===1))errors.push(['stairs',b]);
                        if(b.z===2&&!parts.some(q=>q.h>=1&&Math.abs(q.cz-3)<.04))errors.push(['vertical',b]);
                    }else if(!links.length){
                        if(!parts.some(q=>q.w===1)||!parts.some(q=>q.d===1))errors.push(['cross',b]);
                        wires++;
                    }else for(const [dx,dz] of links){
                        if(!parts.some(q=>dx?q.w===1:q.d===1))errors.push(['straight',b]);
                    }
                }
            });
        }
        const rect={x:100,y:100,w:200,h:200},frame=cameraFrame({yaw:0,pitch:Math.PI/2,panX:0,panY:0,zoom:1,fit:180},
            {min:[0,0,0],max:[1,1,1]},200,200,rect);
        for(const gpu of [false,true]){
            const canvas=document.createElement('canvas'),copy=document.createElement('canvas');
            canvas.width=copy.width=canvas.height=copy.height=200;
            const ctx=copy.getContext('2d',{willReadFrequently:true});
            const gl=gpu&&canvas.getContext('webgl2',{preserveDrawingBuffer:true});
            if(gpu&&!gl)continue;
            const draw=gpu?makeGLRenderer(gl):makeCanvasRenderer(canvas.getContext('2d'));
            const render=b=>{
                const geo=sceneGeometry({style:'nbs',size:[1,1,1],blocks:[{x:0,y:0,z:0,...b}]},Infinity,true);
                draw(frame,geo,new Set(),true,false,false);ctx.drawImage(canvas,0,0);return geo;
            };
            const red=(x,y)=>{const [r,g]=ctx.getImageData(x,y,1,1).data;return r>g+50;};
            const dust=render({t:'wire'});
            if(red(150,150))errors.push(['dust corner',gpu]);
            for(const [att,[x,z]] of Object.entries(dirs)){
                if(!red(100+x*72,100+z*72)||pickBlock(frame,dust.boxes,100+x*72,100+z*72)!==0)errors.push(['arm',gpu,att]);
            }
            for(const [att,[x,z]] of Object.entries(dirs)){
                const geo=render({t:'torch',att,lit:true});
                const u=100+x*48,v=100+z*48;
                if(!red(u,v)||red(100,100)||pickBlock(frame,geo.boxes,u,v)!==0||pickBlock(frame,geo.boxes,100,100)!==-1)errors.push(['tilt',gpu,att]);
            }
            // 火把相对静止状态反相；移除脉冲后恢复，不能把木柄染成高亮青色。
            for(const lit of [true,false]){
                const geo=render({t:'torch',att:'east',lit});
                const sample=()=>ctx.getImageData(148,100,1,1).data[0];
                const idle=sample();
                draw(frame,geo,new Set([0]),true,false,false);ctx.drawImage(canvas,0,0);
                const active=sample();
                draw(frame,geo,new Set(),true,false,false);ctx.drawImage(canvas,0,0);
                if((lit?idle-active:active-idle)<50||sample()!==idle)errors.push(['inversion',gpu,lit,idle,active,sample()]);
            }
            const floor=render({t:'torch',att:'top',lit:true});
            if(!red(100,100)||pickBlock(frame,floor.boxes,100,100)!==0)errors.push(['floor',gpu]);
        }
        return {wires,torches,errors};
    });
    t.diagnostic(JSON.stringify(checks));assert.deepEqual(checks.errors,[]);
    assert.equal(checks.torches,12);assert.ok(checks.wires>0);
});
