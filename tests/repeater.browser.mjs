import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {writeFile} from 'node:fs/promises';

for(const file of ['dev.html','index.html'])test(`${file} 中继器四向贴图、箭头、档位与实际线路一致`,async t=>{
    const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
    t.after(()=>browser.close());
    const page=await browser.newPage({offline:true});
    await page.goto(pathToFileURL(resolve(file)).href+'?notice=false&lang=zh-CN');
    const result=await page.evaluate(()=>{
        const inputs=['north','south','west','east'],outputs=[[0,1],[0,-1],[1,0],[-1,0]];
        const errors=[],pictures=[];
        const geo=sceneGeometry({size:[4,1,1],blocks:inputs.map((facing,x)=>({t:'repeater',x,y:0,z:0,facing,delay:x+1}))},1,true);
        const overlay=document.getElementById('repeaterDelay');
        const tile=document.createElement('canvas');tile.width=tile.height=previewTileSize;
        const ink=tile.getContext('2d');ink.fillStyle='#ddd9ce';ink.fillRect(0,0,128,128);
        // An asymmetric marker on the tile's output edge detects inverted UVs.
        ink.fillStyle='#007dee';ink.fillRect(53,0,22,9);
        const pack={tiles:[tile],ids:new Map([['repeater',1]]),faces:new Map()};
        const notes=Array.from({length:60},(_,i)=>({tick:i*2,key:54,instrument:0}));
        for(const style of ['default','nbs']){
            const layout=buildRedstoneLayout(notes,{style,rowSpan:16,notesPerRow:4,includeTicks:true,msPerTick:50});
            const facings=new Set();
            for(const b of layout.blocks){
                if(b.t!=='repeater'||!b.rsStart)continue;
                const [dx,dz]=outputs[inputs.indexOf(b.facing)];
                // NBS powers the solid block in front and the wire one level below it.
                const y=b.y-(style==='nbs'?1:0);
                const out=layout.blocks.find(n=>n.x===b.x+dx&&n.y===y&&n.z===b.z+dz);
                if(!out||!['wire','repeater'].includes(out.t)||out.rsStart!==b.rsStart+(out.delay||0)){
                    errors.push([style,'downstream',b.facing,b.rsStart,out?.t,out?.rsStart]);
                }else facings.add(b.facing);
            }
            if(facings.size<2)errors.push([style,'missing turn',Array.from(facings)]);
        }
        for(const webgl of [false,true]){
            const canvas=document.createElement('canvas');canvas.width=800;canvas.height=200;
            const frame=cameraFrame({yaw:0,pitch:Math.PI/2,zoom:1,panX:0,panY:0,fit:200},geo,800,200,{x:400,y:100,w:800,h:200});
            const render=webgl?makeGLRenderer(canvas.getContext('webgl2',{preserveDrawingBuffer:true})):makeCanvasRenderer(canvas.getContext('2d'));
            const read=document.createElement('canvas');read.width=800;read.height=200;
            const ctx=read.getContext('2d');
            for(const textures of [false,true])for(const enabled of [false,true]){
                overlay.checked=enabled;
                render(frame,geo,new Set(),true,false,false,textures?pack:null);
                ctx.drawImage(canvas,0,0);
                if(enabled&&textures)pictures.push(read.toDataURL());
                const pixels=ctx.getImageData(0,0,800,200).data;
                const pixel=(x,y)=>Array.from(pixels.slice((y*800+x)*4,(y*800+x)*4+3));
                const dark=rgb=>rgb.every(c=>c<80);
                outputs.forEach(([dx,dz],i)=>{
                    const x=100+200*i,y=100;
                    const marker=pixel(x+90*dx,y+90*dz);
                    if(textures!==(marker[2]>marker[0]+100))errors.push([webgl,textures,enabled,i,'texture',marker]);
                    const mark=(a,b)=>dark(pixel(x+dx*a-Math.abs(dz)*(54+b),y+dz*a-Math.abs(dx)*(54+b)));
                    if(mark(0,0)!==enabled||mark(0,25)!==enabled||mark(0,-25)!==enabled||mark(-24,23)||mark(36,14)||mark(36,0)!==enabled||mark(-36,0)!==enabled||mark(12,19)!==enabled||mark(-12,19))errors.push([webgl,textures,enabled,i,'arrow']);
                    let mask=0;
                    for(let j=0;j<15;j++){
                        const kx=x+Math.abs(dz)*54+12*(Math.floor(j/3)-2);
                        const ky=y+Math.abs(dx)*54-12*(j%3-1);
                        mask=mask*2+Number(dark(pixel(kx,ky)));
                    }
                    if(mask!==(enabled?noteDigits[i+1]:0))errors.push([webgl,textures,enabled,i,'digit',mask]);
                });
            }
        }
        return {errors,pictures};
    });
    if(process.env.SHOW_REPEATERS)for(const [i,image] of result.pictures.entries())await writeFile(`.test-output/repeater-${i}.png`,Buffer.from(image.split(',')[1],'base64'));
    assert.deepEqual(result.errors,[]);
});
