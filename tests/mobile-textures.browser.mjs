import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

// Synthetic, opaque PNGs make a black or swapped array layer detectable in the rendered frame.
for(const file of ['dev.html','index.html'])test(`${file} 移动端材质：乱序分批加载、缩小采样与上传失败恢复`,async t=>{
    const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
    t.after(()=>browser.close());
    const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:3});
    await p.route('https://**/*',route=>route.abort());
    await p.goto(pathToFileURL(resolve(file)).href+'?notice=false&lang=zh-CN');
    await p.waitForSelector('body:not(.loading)');
    const result=await p.evaluate(async()=>{
        const names=['note_block','repeater','stone','dirt'];
        const colors=[[216,57,71],[55,175,84],[38,98,210],[218,162,46]];
        const layout={size:[4,1,1],blocks:['noteblock','repeater','solid','instrument'].map((t,x)=>({x,y:0,z:0,t,ins:0,note:2,facing:'north',delay:1}))};
        const geo=sceneGeometry(layout,1,true);
        for(const id of ['noteColors','noteClicks','repeaterDelay'])document.getElementById(id).checked=false;
        const queue=new Map();
        let ready;
        const requested=new Promise(resolve=>{ready=resolve;});
        window.fetch=url=>new Promise(resolve=>{
            const name=String(url).split('/').pop();
            queue.set(name,resolve);
            if(names.every(k=>queue.has(bedrockFiles.get(k)+'.png')))ready();
        });
        const png=document.createElement('canvas');png.width=png.height=16;
        const ink=png.getContext('2d');
        let notify;
        const materials=createPreviewMaterials(()=>notify());
        const canvas=()=>{const c=document.createElement('canvas');c.width=400;c.height=100;return c;};
        const cpu=canvas(),gpu=canvas(),gl=gpu.getContext('webgl2',{antialias:false});
        if(!gl)throw Error('WebGL2 unavailable');
        const drawCPU=makeCanvasRenderer(cpu.getContext('2d')),drawGPU=makeGLRenderer(gl);
        const upload=gl.texImage3D.bind(gl);
        let fail=0,errors=[],uploads=0;
        gl.texImage3D=(...args)=>{
            if(!(args.at(-1) instanceof Uint8Array))throw Error('Expected packed RGBA upload');
            uploads++;
            if(fail>0){fail--;gl.enable(-1);return;}
            upload(...args);
        };
        function render(pack,scale,compare=true){
            const f=cameraFrame({yaw:0,pitch:Math.PI/2,zoom:1,panX:0,panY:0,fit:scale},geo,400,100,{x:200,y:50,w:400,h:100});
            for(const draw of [drawCPU,drawGPU])draw(f,geo,new Set(),true,false,false,pack);
            const pixels=new Uint8Array(4);
            names.forEach((name,i)=>{
                if(!pack?.ids.has(name))return;
                const x=Math.floor(200+(i-1.5-.29)*scale);
                gl.readPixels(x,49,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
                const c=cpu.getContext('2d').getImageData(x,50,1,1).data;
                const matches=rgb=>colors[i].every((v,j)=>Math.abs(v-rgb[j])<35);
                if(!matches(c)||(compare?!matches(pixels):Math.max(...pixels.slice(0,3))<40))errors.push({name,scale,c:[...c],pixels:[...pixels]});
            });
            if(gl.getError()!==gl.NO_ERROR)throw Error('WebGL error after render');
        }
        const pack=()=>materials.forView(geo.blocks,false);
        render(pack(),100);
        // CacheStorage can settle after toBlob; wait for the four actual cache misses.
        await Promise.race([requested,new Promise((_,reject)=>setTimeout(()=>reject(Error('Requests: '+[...queue.keys()])),3000))]);
        for(const i of [3,1,2,0]){
            const name=bedrockFiles.get(names[i])+'.png';
            ink.fillStyle='rgb('+colors[i]+')';ink.fillRect(0,0,16,16);
            const blob=await new Promise(resolve=>png.toBlob(resolve));
            const changed=new Promise(resolve=>{notify=resolve;});
            if(!queue.has(name))throw Error('Missing request '+name);
            queue.get(name)(new Response(blob,{headers:{'content-type':'image/png'}}));
            await changed;
            if(i===2)fail=1;
            render(pack(),100);render(pack(),22);
        }
        const all=pack(),entries=names.map(n=>[n,all.tiles[all.ids.get(n)-1]]);
        fail=2;render(makePreviewPack(new Map(entries)),100,false);
        render(makePreviewPack(new Map(entries.reverse())),100);
        return {errors,uploads,loaded:all.ids.size};
    });
    assert.equal(result.loaded,4);assert.ok(result.uploads>=9);assert.deepEqual(result.errors,[]);
});

for(const file of ['dev.html','index.html'])test(`${file} 超窄屏生成目标保留图标、选中态和读屏名称`,async t=>{
    const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
    t.after(()=>browser.close());
    const p=await browser.newPage({viewport:{width:279,height:730},isMobile:true,hasTouch:true,offline:true});
    await p.goto(pathToFileURL(resolve(file)).href+'?notice=false&lang=zh-CN');
    await p.waitForSelector('body:not(.loading)');
    const check=async width=>{
        await p.setViewportSize({width,height:730});
        const result=await p.evaluate(()=>[...document.querySelectorAll('#inspector #buildMode label')].map(l=>{
            const text=getComputedStyle(l.querySelector('span')),icon=l.querySelector('i');
            return [text.clipPath!=='none',icon.offsetWidth>0,l.getBoundingClientRect().right<=innerWidth];
        }));
        assert.equal(result.length,5);
        for(const [hidden,icon,fits] of result){assert.equal(hidden,width<280);if(hidden)assert.ok(icon&&fits);}
    };
    await check(279);
    await p.getByRole('radio',{name:'红石音乐'}).tap();
    await p.tap('#generate');await p.waitForSelector('.workspace.collapsed #buildMode');
    await check(240);await check(260);await check(279);await check(280);
    assert.equal(await p.getByRole('radio',{name:'红石音乐'}).isChecked(),true);
});
