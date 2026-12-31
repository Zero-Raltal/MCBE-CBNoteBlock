import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {pulses,nbs,cbnd} from './fixtures.mjs';

for(const file of ['dev.html','index.html'])for(const mode of ['desktop','touch','canvas']){
    test(`${file} 第一人称 ${mode} 移动、跳跃、交互和退出`,async t=>{
        const touch=mode!=='desktop';
        const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
        t.after(()=>browser.close());
        const page=await browser.newPage({hasTouch:touch,isMobile:touch,offline:true,locale:'zh-CN',viewport:touch?{width:390,height:844}:{width:1260,height:800}});
        page.setDefaultTimeout(5000);
        const errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        page.on('console',m=>{if(/Error:|WebGL: INVALID/.test(m.text()))errors.push(m.text().slice(0,200));});
        if(mode==='canvas')await page.addInitScript(()=>{
            const get=HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext=function(type,...args){return type==='webgl2'?null:get.call(this,type,...args);};
        });
        await page.goto(pathToFileURL(resolve(file)).href+'?notice=false&lang=zh-CN');
        await page.waitForSelector('body:not(.loading)');
        await page.evaluate(()=>{
            const project=walkFrame;
            walkFrame=(p,...args)=>{window.walker=p;return project(p,...args);};
            document.querySelector('#onlineTextures:checked')?.click();
        });
        assert.equal(await page.getAttribute('#fileInput','accept'),null);
        if(mode==='touch'){
            for(const [name,buffer,type] of [['Tune.NbS',nbs,'nbs'],['Tune.CBND',cbnd,'cbnd']]){
                await page.setInputFiles('#fileInput',{name,buffer,mimeType:'application/octet-stream'});
                await page.waitForFunction(t=>currentFileType===t,type);
            }
            await page.setInputFiles('#fileInput',{name:'NotMusic.pdf',buffer:nbs,mimeType:'audio/midi'});
            assert.equal(await page.evaluate(()=>currentFileType),'cbnd');
        }
        await page.setInputFiles('#fileInput',{name:'Walk.mid',mimeType:'audio/midi',buffer:pulses(140)});
        await page.waitForFunction(()=>currentFileType==='midi'&&currentNotes.length===140);
        await page.waitForSelector('#tabNotes[aria-selected=true]');
        const press=id=>touch?page.tap(id):page.click(id);
        await press('#tab3d');await press('#walkToggle');
        await page.waitForFunction(()=>window.walker);
        const start=await page.evaluate(()=>({x:walker.x,yaw:walker.yaw}));
        assert.equal(await page.isVisible('#walkPad'),touch);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        const use=()=>touch?press('#walkUse'):page.keyboard.press('e');
        await use();await page.waitForFunction(()=>isPlaying);
        await use();await page.waitForFunction(()=>!isPlaying);
        if(touch){
            const cdp=await page.context().newCDPSession(page);
            const send=(type,touchPoints)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints});
            const pad=await page.locator('#walkPad').boundingBox();
            const a={x:pad.x+pad.width*.5,y:pad.y+pad.height*.16,id:1},b={x:248,y:400,id:2};
            await send('touchStart',[a]);
            await page.waitForFunction(x=>walker.x>x+.15,start.x);
            await send('touchStart',[a,b]);
            await send('touchMove',[a,{...b,x:310,y:430}]);
            await page.waitForFunction(yaw=>Math.abs(walker.yaw-yaw)>.1,start.yaw);
            await send('touchEnd',[]);
            await page.waitForFunction(()=>!document.querySelector('#walkPad.active'));
            await press('#walkJump');
        }else{
            await page.waitForFunction(()=>document.pointerLockElement===document.getElementById('scene'));
            await page.evaluate(()=>{
                window.contexts=[];
                document.addEventListener('contextmenu',e=>contexts.push(e.defaultPrevented));
                walker.yaw=-Math.PI/2+.11;walker.pitch=.22;
                document.querySelector('#groundToggle').dispatchEvent(new Event('change'));
            });
            await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>r())));
            await page.mouse.down({button:'right'});await page.mouse.up({button:'right'});
            await page.waitForSelector('#blockTip.pinned');
            assert.ok(await page.evaluate(()=>!!document.pointerLockElement&&contexts.every(Boolean)));
            await page.evaluate(()=>document.dispatchEvent(new MouseEvent('mousemove',{movementY:-400})));
            await page.waitForFunction(()=>walker.pitch<-.4);
            assert.ok(await page.isVisible('#blockTip.pinned'));
            await page.mouse.down({button:'right'});await page.mouse.up({button:'right'});
            await page.waitForSelector('#blockTip',{state:'hidden'});
            assert.ok(await page.evaluate(()=>!!document.pointerLockElement&&contexts.every(Boolean)));
            await page.keyboard.press('r');
            await page.keyboard.down('w');
            await page.waitForFunction(()=>walker.x>-.36);
            await page.keyboard.up('w');
            assert.ok(await page.evaluate(()=>walker.x<=-.279));
            await page.keyboard.press('Space');
        }
        await page.waitForFunction(()=>walker.y>.3);
        await page.waitForFunction(()=>walker.grounded);
        assert.equal(await page.evaluate(()=>isPlaying),false);
        const doubleJump=async()=>{
            if(touch){
                const r=await page.locator('#walkJump').boundingBox();
                for(let i=0;i<2;i++)await page.touchscreen.tap(r.x+r.width/2,r.y+r.height/2);
            }else for(let i=0;i<2;i++)await page.keyboard.press('Space');
        };
        await doubleJump();await page.waitForFunction(()=>walker.flying);
        const session=touch?await page.context().newCDPSession(page):null;
        const control=async(id,down)=>{
            if(!touch){await page.keyboard[down?'down':'up'](id==='walkJump'?'Space':'Shift');return;}
            const box=await page.locator('#'+id).boundingBox();
            await session.send('Input.dispatchTouchEvent',{type:down?'touchStart':'touchEnd',
                touchPoints:down?[{x:box.x+box.width/2,y:box.y+box.height/2,id:1}]:[]});
        };
        const y=await page.evaluate(()=>walker.y);
        await control('walkJump',true);await page.waitForFunction(h=>walker.y>h+1.6,y);await control('walkJump',false);
        const high=await page.evaluate(()=>walker.y);
        await control('walkDown',true);await page.waitForFunction(h=>walker.y<h-.4,high);await control('walkDown',false);
        await page.waitForTimeout(335);
        await doubleJump();await page.waitForFunction(()=>!walker.flying&&walker.grounded);
        assert.equal(await page.evaluate(()=>isPlaying),false);
        if(touch)await press('#walkToggle');else await page.keyboard.press('Escape');
        await page.waitForSelector('#walkHud',{state:'hidden'});
        await press('#goalRs');await press('#walkToggle');
        await page.waitForFunction(()=>walker.y>0&&document.querySelector('#walkToggle').getAttribute('aria-pressed')==='true');
        await use();await page.waitForFunction(()=>isPlaying);
        await use();await page.waitForFunction(()=>!isPlaying);
        if(touch){
            await press('#tabNotes');assert.equal(await page.getAttribute('#walkToggle','aria-pressed'),'false');
        }
        assert.deepEqual(errors,[]);
    });
}
