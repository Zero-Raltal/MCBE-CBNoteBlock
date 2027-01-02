import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {runInNewContext} from 'node:vm';
import {startBrowser} from './browser.mjs';
import {nbs} from './fixtures.mjs';

// Independent big-endian reader for the tag types in both Java download formats.
function readNBT(bytes,rootName){
    let p=0;
    const byte=()=>bytes.readUInt8(p++);
    const short=()=>bytes.readUInt16BE((p+=2)-2);
    const int=()=>bytes.readInt32BE((p+=4)-4);
    const text=()=>{const n=short();return bytes.toString('utf8',p,p+=n);};
    const types={};
    function read(type,depth){
        switch(type){
            case 1:return byte();
            case 2:return short();
            case 3:return int();
            case 7:{const n=int();return bytes.subarray(p,p+=n);}
            case 8:return text();
            case 9:{const item=byte();return Array.from({length:int()},()=>read(item,depth+1));}
            case 10:{
                const obj={};
                for(let tag;(tag=byte());){
                    const key=text();assert.ok(!Object.hasOwn(obj,key),key);
                    if(!depth)types[key]=tag;
                    obj[key]=read(tag,depth+1);
                }
                return obj;
            }
            case 11:return Array.from({length:int()},int);
            default:throw Error('Unexpected NBT tag '+type);
        }
    }
    assert.equal(byte(),10);assert.equal(text(),rootName);
    const root=read(10,0);assert.equal(p,bytes.length);
    if(rootName==='Schematic')assert.deepEqual(types,{Version:3,DataVersion:3,Width:2,Height:2,Length:2,
        Offset:11,PaletteMax:3,Palette:10,BlockData:7,BlockEntities:9});
    return root;
}
function unpack(bytes){
    const s=readNBT(bytes,'Schematic');
    assert.equal(s.Version,2);assert.equal(s.DataVersion,3120);assert.deepEqual(s.Offset,[0,0,0]);
    const palette=[];
    for(const [name,index] of Object.entries(s.Palette)){
        assert.equal(palette[index],undefined);palette[index]=name;
    }
    assert.equal(s.PaletteMax,palette.length);assert.equal(palette[0],'minecraft:air');
    const blocks=new Map(),entities=new Map();let p=0;
    for(let y=0;y<s.Height;y++)for(let z=0;z<s.Length;z++)for(let x=0;x<s.Width;x++){
        let index=0,shift=0,b;
        do{
            assert.ok(shift<35&&p<s.BlockData.length);
            b=s.BlockData[p++];index+=(b&127)*2**shift;shift+=7;
        }while(b&128);
        assert.ok(palette[index]);
        if(index)blocks.set([x,y,z].join(','),palette[index]);
    }
    assert.equal(p,s.BlockData.length);
    for(const {Pos,Id,...payload} of s.BlockEntities){
        const key=Pos.join(',');assert.ok(blocks.has(key)&&!entities.has(key));
        assert.ok(Id&&!('id' in payload)&&!('Data' in payload));
        entities.set(key,{Id,...payload});
    }
    return {size:[s.Width,s.Height,s.Length],blocks,entities};
}
function compare(s,vanilla,rs){
    assert.deepEqual(s.size,vanilla.size);
    assert.equal(s.blocks.size,vanilla.blocks.length);
    let count=0;
    for(const {pos,state,nbt} of vanilla.blocks){
        const {Name,Properties={}}=vanilla.palette[state],key=pos.join(',');
        const pairs=Object.keys(Properties).sort().map(k=>k+'='+Properties[k]);
        assert.equal(s.blocks.get(key),Name+(pairs.length?'['+pairs.join(',')+']':''),key);
        if(rs&&nbt.id==='minecraft:sign'){
            const {id,...fields}=nbt;count++;
            assert.deepEqual(s.entities.get(key),{Id:id,...fields});
        }else if(!rs){
            count++;
            assert.deepEqual(s.entities.get(key),{Id:'minecraft:command_block',Command:nbt.Command,
                auto:nbt.auto,powered:0,conditionMet:0});
        }
    }
    assert.equal(s.entities.size,count);
    if(rs){
        const states=[...s.blocks.values()];
        assert.ok(states.some(v=>v.startsWith('minecraft:note_block[instrument=')));
        assert.ok(states.some(v=>v.startsWith('minecraft:repeater[delay=')));
        assert.ok(count>0);
    }else{
        assert.equal(s.entities.get('0,0,0').auto,0);
        assert.match(s.entities.get('0,0,0').Command,/scoreboard players set @a .* -1/);
        assert.ok([...s.entities.values()].some(b=>b.auto===1&&b.Command.includes('playsound')));
    }
}

test('Sponge v2: multi-byte palette IDs, air gaps, Unicode signs and size guard',async()=>{
    const ctx={Blob,TextEncoder,t:k=>k};
    runInNewContext(readFileSync('src/structure-export.js','utf8'),ctx);
    for(const size of [[0,1,1],[1,65536,1],[1,1,65536],[65535,65535,1]]){
        assert.throws(()=>ctx.spongeSchematic(size,()=>assert.fail()),/schemLimit/);
    }
    const file=ctx.spongeSchematic([11,2,15],place=>{
        for(let i=0;i<140;i++)place({x:i%10,y:1,z:Math.floor(i/10)},'minecraft:note_block',
            {note:String(i%25),instrument:['harp','bass','snare','hat','flute','bell'][Math.floor(i/25)]});
        place({x:10,y:0,z:14},'minecraft:oak_sign',{rotation:'0'},[
            {name:'id',type:8,value:'minecraft:sign'},{name:'Text1',type:8,value:JSON.stringify({text:'导出 🎹'})}]);
    });
    const {blocks,entities}=unpack(Buffer.from(await file.arrayBuffer()));
    assert.equal(blocks.size,141);
    assert.equal(blocks.get('7,1,12'),'minecraft:note_block[instrument=bell,note=2]');
    assert.equal(JSON.parse(entities.get('10,0,14').Text1).text,'导出 🎹');
});

async function download(page,ext){
    const name=await page.textContent('#exportFileName');
    const [saved]=await Promise.all([page.waitForEvent('download'),page.click('#exportBtn')]);
    assert.equal(saved.suggestedFilename(),name);assert.ok(name.endsWith(ext));
    return gunzipSync(readFileSync(await saved.path()));
}
for(const file of ['dev.html','index.html'])for(const classic of [false,true]){
    test(`${classic?'Classic':'Studio'} ${file}: Java .schem matches .nbt in all command and redstone layouts`,async t=>{
        const session=await startBrowser(false);t.after(()=>session.close());
        const page=await session.page((classic?'':'../')+file);
        page.on('dialog',d=>d.accept());
        await page.clock.setFixedTime(new Date('2026-01-02T00:00:00Z'));
        await page.setInputFiles('#fileInput',{name:'Probe.nbs',mimeType:'application/octet-stream',buffer:nbs});
        await page.waitForFunction(()=>currentNotes.length>0);
        for(const rs of [false,true]){
            const goal=rs?'rs':'cmd';
            if(classic){
                await page.click(`#wizL1 [data-wiz=${goal}]`);await page.click('#wizL2 [data-wiz=java]');
            }else{
                if(rs)await page.click('#goalRs');
                await page.selectOption('#targetPlatform','java');
                assert.equal(await page.inputValue('#structureFormat'),'structure');
                assert.ok(await page.isEnabled('#structureFormat'));
                assert.ok(await page.isDisabled('#structureFormat [value=world]'));
            }
            for(const layout of rs?['default','nbs']:['default','vertical','horizontal']){
                const select=async format=>{
                    if(classic){
                        await page.click(`#wizL3Java [data-wiz=${format}]`);
                        if(!rs)await page.click(`#wizL4 [data-wiz=${layout}]`);
                    }else{
                        await page.selectOption('#structureFormat',format);
                        if(!rs)await page.selectOption('#cmdLayout',layout);
                    }
                    if(rs)await page.selectOption('#rsStyle',layout);
                };
                await select('structure');const vanilla=readNBT(await download(page,'.nbt'),'');
                await select('schem');
                assert.equal(await page.textContent('#exportFileName'),rs?'Probe_redstone.schem':'Probe.schem');
                const result=unpack(await download(page,'.schem'));
                compare(result,vanilla,rs);
            }
        }
        if(!classic){
            assert.equal(await page.evaluate(()=>studio.sharedChanges().javaCmd),'schem');
            await page.selectOption('#targetPlatform','bedrock');
            assert.equal(await page.inputValue('#structureFormat'),'world');
            assert.ok(await page.isDisabled('#structureFormat [value=schem]'));
            assert.equal(await page.evaluate(()=>studio.sharedChanges().javaRs),'schem');
            await page.selectOption('#targetPlatform','java');
            assert.equal(await page.inputValue('#structureFormat'),'schem');
            await page.click('#goalCmd');
            assert.equal(await page.inputValue('#structureFormat'),'schem');
            for(const lang of ['zh-CN','zh-TW','ja','en']){
                await page.evaluate(l=>setLanguage(l),lang);
                assert.match(await page.textContent('#formatHint'),/WorldEdit.*\/\/paste -a/);
            }
            await page.click('#prefs');await page.locator('#advancedPane').evaluate(e=>e.open=true);
            await page.waitForFunction(()=>document.querySelector('#configEditor').value.includes('schem'));
            const config=JSON.parse(await page.inputValue('#configEditor'));
            for(const targetPlatform of ['bedrock','java']){
                await page.fill('#configEditor',JSON.stringify({...config,targetPlatform}));
                await page.click('#applyConfig');
                assert.equal(await page.locator('#configMessage.error').count(),targetPlatform==='bedrock'?1:0);
            }
        }
        assert.deepEqual(page.errors,[]);
    });
}
