import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

for(const file of ['dev.html','index.html'])for(const touch of [false,true]){
    test(`${file} 首页 harp 彩蛋：${touch?'多指和弦与单独松指':'鼠标黑白键滑奏和键盘'}`,async t=>{
        const b=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
        t.after(()=>b.close());
        const p=await b.newPage({offline:true,locale:'zh-CN',hasTouch:touch,isMobile:touch,viewport:{width:touch?390:1320,height:820}});
        p.setDefaultTimeout(4500);
        const errors=[];p.on('pageerror',e=>errors.push(e.message));
        await p.goto(pathToFileURL(resolve(file)).href+'?notice=false&lang=zh-CN');
        await p.waitForFunction(()=>sampleBuffers.harp&&document.querySelector('#homePiano [data-note]')&&!document.body.classList.contains('loading'));
        const scenery=()=>p.locator('#horizon').innerHTML();
        const first=await scenery();
        assert.match(first,/#fir/);assert.match(first,/#cloudbank/);
        await p.reload();
        await p.waitForFunction(()=>sampleBuffers.harp&&document.querySelector('#homePiano [data-note]')&&!document.body.classList.contains('loading'));
        const second=await scenery();assert.notEqual(second,first);
        for(const theme of ['dark','light']){
            await p.evaluate(v=>document.documentElement.dataset.theme=v,theme);
            assert.equal(await p.isVisible('.sky-light .night path'),theme==='dark');
            assert.equal(await p.isVisible('.sky-light .day path'),theme==='light');
            assert.equal(await scenery(),second);
        }
        await p.evaluate(()=>{
            window.heard=[];window.stops=[];
            const start=AudioBufferSourceNode.prototype.start,stop=AudioBufferSourceNode.prototype.stop;
            AudioBufferSourceNode.prototype.start=function(...args){
                if(this.buffer===sampleBuffers.harp)heard.push(Math.round(Math.log2(this.playbackRate.value)*12+54));
                return start.apply(this,args);
            };
            AudioBufferSourceNode.prototype.stop=function(...args){stops.push(Math.round(Math.log2(this.playbackRate.value)*12+54));return stop.apply(this,args);};
        });
        const points=await p.evaluate(()=>{
            const keys=document.getElementById('homePiano'),matrix=keys.getScreenCTM();
            const w=140/keys.querySelectorAll('[data-note]:not(.black)').length;
            return Array.from(keys.querySelectorAll('[data-note]'),key=>{
                const {x,y}=key.getBBox(),black=key.classList.contains('black');
                const pt=new DOMPoint(x+(black?w*.32+3.4:w*.5+1.5),y+(black?5:16)).matrixTransform(matrix);
                return {x:pt.x,y:pt.y,n:Number(key.dataset.note),hit:Number(document.elementFromPoint(pt.x,pt.y)?.dataset.note)};
            });
        });
        assert.deepEqual(points.map(v=>v.n).sort((a,b)=>a-b),Array.from({length:24},(_,i)=>48+i));
        assert.ok(points.every(v=>v.n===v.hit),JSON.stringify(points));
        const pos=n=>points.find(v=>v.n===n);
        const down=()=>p.evaluate(()=>[...document.querySelectorAll('#homePiano .pressed')].map(e=>Number(e.dataset.note)).sort());
        if(touch){
            const cdp=await p.context().newCDPSession(p);
            const gesture=(type,...notes)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:notes.map(([id,n])=>({id,x:pos(n).x,y:pos(n).y}))});
            await gesture('touchStart',[1,48],[2,52],[3,55]);
            assert.deepEqual(await down(),[48,52,55]);
            await gesture('touchMove',[1,48],[2,53],[3,55]);
            await p.waitForFunction(()=>document.querySelector('#homePiano [data-note="53"].pressed'));
            assert.deepEqual(await down(),[48,53,55]);
            await gesture('touchEnd',[2,53]);
            assert.deepEqual(await down(),[48,55]);
            await gesture('touchEnd');
            await p.waitForFunction(()=>previewContext.state==='running');
            assert.deepEqual(await p.evaluate(()=>heard),[48,52,55,53]);
            await gesture('touchStart',[4,49],[5,61],[6,71]);
            assert.deepEqual(await down(),[49,61,71]);
            assert.deepEqual(await p.evaluate(()=>heard.slice(-3)),[49,61,71]);
            await gesture('touchCancel');
        }else{
            const move=n=>p.mouse.move(pos(n).x,pos(n).y);
            await move(48);await p.mouse.down();assert.deepEqual(await down(),[48]);
            await move(49);await move(49);await move(50);await p.mouse.up();
            assert.deepEqual(await p.evaluate(()=>heard),[48,49,50]);
            await p.focus('#homePiano [data-note="48"]');await p.keyboard.press('ArrowRight');await p.keyboard.press('Space');
            assert.deepEqual(await p.evaluate(()=>heard),[48,49,50,49]);
        }
        assert.deepEqual(await down(),[]);
        await p.waitForFunction(()=>previewContext.state==='running');
        assert.deepEqual(await p.evaluate(()=>[isPlaying,previewCurrentTick]),[false,0]);
        assert.deepEqual(await p.evaluate(()=>stops.slice().sort()),await p.evaluate(()=>heard.slice().sort()));
        assert.deepEqual(errors,[]);
    });
}
