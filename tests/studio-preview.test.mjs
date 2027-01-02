import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {midi} from './fixtures.mjs';

// Synthetic boundary pitches, separate source ticks that collapse onto a redstone step.
const score=midi([0,144,24,100,1,128,24,0, 0,144,75,95,1,128,75,0,
    0,144,100,90,1,128,100,0, 8,192,11,0,144,63,96,1,128,63,0, 25,144,67,88,1,128,67,0]);
for(const file of ['dev.html','index.html'])for(const touch of [false,true]){
    test(`${file} ${touch?'mobile Canvas':'desktop'}: world, inspect, redstone clock and media`,async t=>{
        const browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
        t.after(()=>browser.close());
        const page=await browser.newPage({offline:true,locale:'zh-CN',hasTouch:touch,viewport:touch?{width:390,height:844}:{width:1360,height:850}});
        page.setDefaultTimeout(6000);
        const errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        page.on('console',m=>{if(m.type()==='warning'&&/Error:|ERROR: 0:/.test(m.text()))errors.push(m.text().slice(0,300));});
        if(touch)await page.addInitScript(()=>{
            const get=HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext=function(type,...args){return type==='webgl2'?null:get.call(this,type,...args);};
        });
        await page.goto(pathToFileURL(resolve(file)).href+'?notice=false&lang=zh-CN');
        await page.waitForSelector('body:not(.loading)');
        await page.evaluate(()=>{
            const wrap=(make,name)=>(...args)=>{
                const render=make(...args);
                return (frame,geo,active,...rest)=>{
                    render(frame,geo,active,...rest);
                    window.drawn={frame,geo,active,name};
                };
            };
            makeGLRenderer=wrap(makeGLRenderer,'WebGL');makeCanvasRenderer=wrap(makeCanvasRenderer,'Canvas');
            document.querySelector('#onlineTextures:checked')?.click();
        });
        await page.setInputFiles('#fileInput',{name:'boundary.mid',mimeType:'audio/midi',buffer:score});
        await page.waitForSelector('#tabNotes[aria-selected=true]');
        assert.equal(await page.evaluate(()=>studio.exportType()),'mcworld');
        if(!touch){
            await page.selectOption('#targetPlatform','java');
            assert.equal(await page.evaluate(()=>studio.exportType()),'structure_java');
            await page.selectOption('#targetPlatform','bedrock');
            assert.equal(await page.evaluate(()=>studio.exportType()),'mcworld');
        }
        await page.click('#tab3d');
        await page.selectOption('#camera','top');
        await page.waitForFunction(()=>window.drawn?.frame.normal[1]===1);
        t.diagnostic(await page.evaluate(()=>drawn.name));
        if(!touch&&await page.evaluate(()=>!!document.createElement('canvas').getContext('webgl2')))assert.equal(await page.evaluate(()=>drawn.name),'WebGL');
        const inspect=async type=>{
            const point=await page.evaluate(type=>{
                const {geo,frame}=drawn,rect=document.querySelector('#scene').getBoundingClientRect();
                for(const b of geo.blocks){
                    if(b.t!==type||type==='chain'&&!b.ticks?.[0])continue;
                    const [x,y]=frame.project(b.x+.5,b.y+1,b.z+.5);
                    if(document.elementFromPoint(x+rect.left,y+rect.top)?.id!=='scene'||geo.blocks[pickBlock(frame,geo.boxes,x,y)]!==b)continue;
                    return {x:x+rect.left,y:y+rect.top,tick:b.rsTick??b.ticks[0],cmd:b.command,note:b.note,ins:INSTRUMENT_SOUND_MAP[b.ins]};
                }
            },type);
            assert.ok(point,type+' should be visible');
            if(touch)await page.touchscreen.tap(point.x,point.y);else await page.mouse.click(point.x,point.y);
            await page.waitForSelector('#blockTip.pinned');
            await page.waitForTimeout(270);
            assert.equal(await page.evaluate(()=>previewCurrentTick),0);
            return point;
        };
        const hitControl=async type=>{
            const point=await page.evaluate(()=>{
                const {frame,geo}=drawn,rect=document.getElementById('scene').getBoundingClientRect();
                const box=geo.boxes[geo.moving[0]];
                const [x,y]=frame.project(box.cx,box.cy,box.cz);
                return {x:x+rect.left,y:y+rect.top,hit:geo.blocks[pickBlock(frame,geo.boxes,x,y)]?.t};
            });
            assert.equal(point.hit,type);
            if(touch)await page.touchscreen.tap(point.x,point.y);else await page.mouse.click(point.x,point.y);
        };
        const cmd=await inspect('chain');
        assert.equal(await page.textContent('#blockTip pre'),cmd.cmd);
        assert.match(await page.innerText('#blockTip'),/连锁命令方块 #\d+/);
        assert.equal(await page.locator('#blockTip .tip-seek').count(),0);
        assert.doesNotMatch(await page.innerText('#blockTip'),/Tick d+/);
        assert.ok(await page.evaluate(()=>{
            const {geo}=drawn,sign=geo.blocks.find(b=>b.t==='sign'),lever=geo.blocks.find(b=>b.t==='lever');
            return sign?.text&&sign.x===-1&&sign.z===1&&sign.rot===4&&lever?.x===-1&&lever.z===0&&lever.facing==='west';
        }));
        await page.click('#goalRs');
        assert.equal(await page.evaluate(()=>studio.exportType()),'rs_mcworld');
        assert.equal(await page.getAttribute('#tab3d','aria-selected'),'true');
        await page.waitForFunction(()=>window.drawn?.geo.blocks.some(b=>b.t==='noteblock'));
        const legend=page.locator('#blockLegend');
        assert.ok(await legend.isVisible());
        assert.deepEqual(await page.evaluate(()=>{
            const ids=[...new Set(drawn.geo.blocks.filter(b=>b.t==='noteblock').map(b=>b.ins))].sort((a,b)=>a-b);
            const items=[...document.querySelectorAll('#blockLegend .legend-item')];
            return [items.length===ids.length,ids.every((id,i)=>{
                const name=t('base_'+RS_INS_BLOCKS[id].java.slice(10));
                const rgb=WF_INSTRUMENT_COLORS[id].slice(1).match(/../g).map(c=>parseInt(c,16));
                return !name.startsWith('base_')&&items[i].textContent===name&&getComputedStyle(items[i].firstElementChild).backgroundColor===`rgb(${rgb.join(', ')})`;
            })];
        }),[true,true]);
        // The legend changes the usable viewport. Pick only after the next rendered frame.
        for(const visible of [false,true]){
            await page.evaluate(()=>{
                window.beforeLegend=drawn.frame;
                document.getElementById('noteColors').click();
            });
            await page.waitForFunction(()=>drawn.frame!==window.beforeLegend);
            assert.equal(await legend.isVisible(),visible);
        }
        const note=await inspect('noteblock');
        const text=await page.innerText('#blockTip');
        const name={harp:'竖琴/钢琴',xylophone:'木琴',iron_xylophone:'铁木琴（颤音琴）',bell:'铃铛（钟琴）',chime:'管钟'}[note.ins];
        assert.ok(name&&text.includes(`音色：${name}`)&&text.includes(`点击 ${note.note} 次`),text);
        await page.click('#blockTip .tip-seek');
        await page.waitForFunction(()=>['noteblock','wire','repeater'].every(type=>[...drawn.active].some(i=>drawn.geo.blocks[i].t===type)));
        assert.equal(await page.evaluate(()=>previewCurrentTick),note.tick);
        assert.ok(await page.evaluate(()=>{
            const {geo}=drawn;
            const boxes=geo.blocks.filter(b=>b.t==='noteblock');
            return previewTimePerTick===100&&cachedOctaveShift===0&&previewNotes.length===boxes.length&&
                currentNotes.some(n=>n.key<42||n.key>66)&&previewNotes.every(n=>n.key>=42&&n.key<=66&&boxes.some(b=>b.rsTick===n.tick&&b.ins===n.instrument&&b.note===n.key-42))&&
                geo.boxes.filter(b=>b.material===surface.slab).every(b=>{
                    const {delay,facing}=geo.blocks[b.index];
                    return (b.rotation&3)+1===delay&&commandAxes[b.rotation>>2]===({north:'+Z',south:'-Z',west:'+X',east:'-X'})[facing];
                })&&
                geo.boxes.filter(b=>b.material===surface.note).every(b=>b.c===parseInt(WF_INSTRUMENT_COLORS[geo.blocks[b.index].ins].slice(1),16)&&b.rotation===geo.blocks[b.index].note);
        }));
        await page.click('#stopBtn');
        await page.waitForFunction(()=>!drawn.active.size);
        await page.click('#goalCmd');
        await page.selectOption('#camera','iso');
        await page.waitForFunction(()=>drawn.frame.normal[1]<1&&drawn.geo.boxes[drawn.geo.moving[0]]?.pivot);
        assert.ok(await legend.isHidden());
        await hitControl('lever');
        await page.waitForFunction(()=>isPlaying&&drawn.geo.boxes[drawn.geo.moving[0]].pose===1);
        await hitControl('lever');
        await page.waitForFunction(()=>!isPlaying&&drawn.geo.boxes[drawn.geo.moving[0]].pose===0);
        await page.click('#stopBtn');
        await page.click('#goalRs');
        await page.selectOption('#camera','top');
        await page.waitForFunction(()=>drawn.frame.normal[1]===1&&drawn.geo.boxes[drawn.geo.moving[0]]?.pushAxis);
        await hitControl('button');
        await page.waitForFunction(()=>isPlaying&&drawn.geo.boxes[drawn.geo.moving[0]].h===1/16);
        await page.waitForFunction(()=>isPlaying&&previewCurrentTick>=10&&drawn.geo.boxes[drawn.geo.moving[0]].h===2/16);
        await hitControl('button');
        await page.waitForFunction(()=>!isPlaying);
        await hitControl('button');
        await page.waitForFunction(()=>isPlaying&&previewCurrentTick>12);
        await page.waitForFunction(()=>drawn.geo.boxes[drawn.geo.moving[0]].pose===0);
        await page.click('#stopBtn');
        const style=value=>page.evaluate(value=>{
            const field=document.getElementById('rsStyle');field.value=value;field.dispatchEvent(new Event('change',{bubbles:true}));
        },value);
        await style('nbs');
        await page.waitForFunction(()=>drawn.geo.blocks.some(b=>b.t==='torch'));
        await page.evaluate(()=>{
            window.buttonFrames=[];
            const original=setControlPose;
            setControlPose=(box,p)=>{if(box.pushAxis)buttonFrames.push(p);original(box,p);};
        });
        await hitControl('button');
        await page.waitForFunction(()=>isPlaying&&buttonFrames.includes(1));
        await page.waitForFunction(()=>previewCurrentTick>=10&&buttonFrames.at(-1)===0);
        assert.ok(await page.evaluate(()=>{
            const peak=buttonFrames.indexOf(1),mid=v=>v>0&&v<1;
            const torch=drawn.geo.blocks.find(b=>b.t==='torch'&&b.att==='south');
            return buttonFrames.slice(0,peak).some(mid)&&buttonFrames.slice(peak+1).some(mid)&&
                torch.rsStart===1&&torch.rsEnd===11&&redstoneStartup>=2&&
                previewNotes.every(n=>drawn.geo.ticks.has(n.tick));
        }));
        await page.click('#stopBtn');
        await style('default');
        await page.click('#goalMedia');
        assert.ok(await page.evaluate(()=>{
            const src=previewNotes,idx=previewNotesByTick,compiled=scores.current.compiled;
            const change=id=>document.getElementById(id).click();
            for(const id of ['asNbs','asCbnd','asWav']){
                change(id);
                if(src!==previewNotes||idx!==previewNotesByTick||compiled!==scores.current.compiled)return false;
            }
            return previewTimePerTick===50&&previewNotes===currentNotes;
        }));
        await page.click('#goalCmd');
        assert.equal(await page.getAttribute('#tab3d','aria-selected'),'true');
        await page.click('#tabNotes');
        await page.click('#goalRs');
        assert.equal(await page.getAttribute('#tabNotes','aria-selected'),'true');
        await page.click('#tab3d');
        await page.click('#displayMenu summary');
        const prefs=['follow','gridToggle','axisToggle','softLight','autoRefresh','noteColors','noteClicks','repeaterDelay'];
        const values=await page.evaluate(ids=>ids.map(id=>{
            const el=document.getElementById(id);if(!el.offsetWidth)throw Error(id+' hidden');el.click();return el.checked;
        }),prefs);
        await page.selectOption('#sliceLayer','1');
        await page.evaluate(()=>{
            const slider=document.getElementById('explode');slider.value='1.5';
            for(const name of ['input','change'])slider.dispatchEvent(new Event(name,{bubbles:true}));
        });
        await page.reload();
        await page.waitForSelector('body:not(.loading)');
        await page.setInputFiles('#fileInput',{name:'boundary.mid',mimeType:'audio/midi',buffer:score});
        await page.waitForSelector('#tabNotes[aria-selected=true]');
        await page.click('#goalRs');await page.click('#tab3d');
        assert.deepEqual(await page.evaluate(ids=>ids.map(id=>document.getElementById(id).checked),prefs),values);
        assert.equal(await page.inputValue('#sliceLayer'),'1');
        assert.equal(await page.inputValue('#explode'),'1.5');
        assert.deepEqual(errors,[]);
    });
}
