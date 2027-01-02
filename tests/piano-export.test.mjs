import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {worldFiles} from './world-files.mjs';

const api={TextEncoder,Uint8Array,CompressionStream,Response};
runInNewContext(readFileSync(new URL('../src/structure-export.js',import.meta.url),'utf8'),api);
const meta={durationStr:'1:23',instrumentCount:2};
const worldName='测试钢琴 🎹';
// Only canvas drawing is replaced. The writer must not access the page or initiate a download.
api.generateWorldIcon=(...args)=>{
    assert.deepEqual(args,[worldName,meta.durationStr,meta.instrumentCount]);
    return new Uint8Array(128);
};
const solids=['black_concrete','quartz_block','netherite_block','polished_blackstone','gold_block','red_wool'];
const layout={size:[34,36,58],spawn:{x:-3,y:0,z:27},name:'piano88',blocks:[
    ...solids.map((s,i)=>({t:'solid',x:1,y:1,z:27+i,block:'minecraft:'+s})),
    {t:'lever',x:0,y:1,z:27,facing:'west',open:false},
    {t:'sign',x:0,y:1,z:28,wallFacing:'west',text:'§6钢琴\n开关'},
    ...['repeat','chain','chain','chain','chain','impulse'].map((t,i)=>({
        t,x:[15,16,17,31,32,33][i],y:[0,11,12,27,28,35][i],z:[15,16,31,32,47,57][i],
        facing:i,auto:i===5?0:1,command:`say 测试 ${i}`
    }))
]};

// Decode little-endian NBT independently, including concatenated block entities and palette entries.
function reader(buf,pos=0){
    const byte=()=>buf.readUInt8(pos++);
    function int(){pos+=4;return buf.readInt32LE(pos-4);}
    function string(){const size=buf.readUInt16LE(pos);pos+=2;const s=buf.toString('utf8',pos,pos+size);pos+=size;return s;}
    function value(type){
        switch(type){
            case 1:return byte();
            case 3:return int();
            case 4:pos+=8;return buf.readBigInt64LE(pos-8);
            case 8:return string();
            case 9:{const item=byte();return Array.from({length:int()},()=>value(item));}
            case 10:{
                const data={};
                for(let id=byte();id;id=byte()){
                    const name=string();
                    if(['conditional_bit','open_bit','auto'].includes(name))assert.equal(id,1,name);
                    if(name==='facing_direction')assert.equal(id,3,name);
                    data[name]=value(id);
                }
                return data;
            }
            default:throw Error(`Unsupported tag ${type} at ${pos}`);
        }
    }
    function root(){assert.equal(byte(),10);assert.equal(string(),'');return value(10);}
    return {root,int,done:()=>pos===buf.length};
}

function checkBlocks(getBlock,getEntity,yOffset){
    const names={repeat:'repeating_command_block',chain:'chain_command_block',impulse:'command_block'};
    for(const b of layout.blocks){
        const {x,z}=b,y=b.y+yOffset;
        const {name,states,version}=getBlock(x,y,z);
        assert.equal(version,18168865);
        const entity=getEntity(x,y,z);
        if(b.t==='solid'){
            assert.equal(name,b.block);
            assert.deepEqual(states,b.block==='minecraft:quartz_block'?{pillar_axis:'y'}:{});
            assert.equal(entity,undefined);
        }else if(b.t==='lever'){
            assert.equal(name,'minecraft:lever');
            assert.deepEqual(states,{lever_direction:'west',open_bit:0});
            assert.equal(entity,undefined);
        }else{
            assert.deepEqual([entity.x,entity.y,entity.z],[x,y,z]);
            if(b.t==='sign'){
                assert.equal(name,'minecraft:wall_sign');
                assert.deepEqual(states,{facing_direction:4});
                assert.equal(entity.id,'Sign');
                assert.equal(entity.FrontText.Text,b.text);
            }else{
                assert.equal(name,'minecraft:'+names[b.t]);
                assert.deepEqual(states,{conditional_bit:0,facing_direction:b.facing});
                assert.equal(entity.id,'CommandBlock');
                assert.equal(entity.Command,b.command);
                assert.equal(entity.auto,b.auto);
                assert.equal(entity.TickDelay,0);
            }
        }
    }
    assert.equal(getBlock(1,2+yOffset,27).name,'minecraft:air');
}

test('钢琴结构写入显式空气、局部坐标、六个方向和方块实体',()=>{
    const bytes=api.buildPianoStructure(layout);
    assert.ok(bytes instanceof Uint8Array);
    const nbt=reader(Buffer.from(bytes)),root=nbt.root();
    assert.ok(nbt.done());
    assert.equal(root.format_version,1);
    assert.deepEqual(root.size,layout.size);
    assert.deepEqual(root.structure_world_origin,[0,0,0]);
    const [w,h,d]=root.size;
    const [blocks,water]=root.structure.block_indices;
    assert.equal(blocks.length,w*h*d);
    assert.equal(water.length,blocks.length);
    assert.ok(water.every(n=>n===-1));
    const {block_palette:palette,block_position_data:data}=root.structure.palette.default;
    assert.equal(Object.keys(data).length,7);
    assert.equal(blocks.filter(n=>palette[n].name!=='minecraft:air').length,layout.blocks.length);
    const index=(x,y,z)=>(x*h+y)*d+z;
    checkBlocks((...p)=>palette[blocks[index(...p)]],(...p)=>data[index(...p)]?.block_entity_data,0);
});

// Follow SSTable handles from the footer, not byte patterns in a compressed ZIP.
function* records(db){
    function varint(cursor){
        let n=0;
        for(let shift=0;shift<35;shift+=7){
            const b=db.readUInt8(cursor.pos++);n+=(b&127)*2**shift;
            if(b<128)return n;
        }
        throw Error('Bad SSTable varint');
    }
    function* entries(handle){
        const start=varint(handle),end=start+varint(handle);
        assert.equal(db[end],0);
        const count=db.readUInt32LE(end-4);
        for(let i=0;i<count;i++){
            const c={pos:start+db.readUInt32LE(end-4*(1+count-i))};
            assert.equal(varint(c),0);
            const keyLength=varint(c),size=varint(c);
            const key=db.subarray(c.pos,c.pos+keyLength-8);
            yield {key,pos:c.pos+keyLength,size};
        }
    }
    const footer={pos:db.length-48};
    varint(footer);varint(footer);
    for(const index of entries(footer))for(const {key,pos,size} of entries(index))yield [key,db.subarray(pos,pos+size)];
}

test('钢琴存档跨 X/Z 和负 Y 子区块，出生点地面、世界规则、计分板和实体位置正确',async()=>{
    const bytes=await api.buildPianoWorld(layout,worldName,meta);
    assert.ok(bytes instanceof Uint8Array);
    const files=worldFiles(Buffer.from(bytes));
    assert.equal(files.get('levelname.txt').toString(),worldName);
    const level=files.get('level.dat');
    assert.equal(level.readUInt32LE(4),level.length-8);
    const info=reader(level,8).root();
    assert.equal(info.LevelName,worldName);
    assert.deepEqual([info.SpawnX,info.SpawnY,info.SpawnZ],[-3,-60,27]);
    for(const k of ['spawnradius','commandblockoutput','sendcommandfeedback','domobspawning','dodaylightcycle'])assert.equal(info[k],0,k);
    for(const k of ['commandsEnabled','commandblocksenabled'])assert.equal(info[k],1,k);
    assert.ok(info.maxcommandchainlength>=65536);
    const sections=new Map(),entities=new Map(),terrain=new Map();
    let scoreboard;
    for(const [key,value] of records(files.get('db/000005.ldb'))){
        if(key.toString()==='scoreboard'){scoreboard=reader(value).root();continue;}
        const cx=key.readInt32LE(0),cz=key.readInt32LE(4);
        if(key[8]===0x2b){
            terrain.set([cx,cz].join(),value);
            assert.equal(value.length,540);
            assert.equal(value[512],0);
            assert.equal(value.readInt32LE(513),1);
            assert.ok(value.subarray(517).every(v=>v===0xfe));
        }else if(key[8]===0x2f){
            const sy=key.readInt8(9);
            assert.deepEqual([...value.subarray(0,3)],[9,1,sy&255]);
            const bits=value[3]>>1;
            const nbt=reader(value,4+4096*bits/8);
            const palette=Array.from({length:nbt.int()},nbt.root);
            assert.ok(nbt.done());
            sections.set([cx,sy,cz].join(),(x,y,z)=>{
                const bit=((x&15)*256+(z&15)*16+(y&15))*bits;
                return palette[(value[4+(bit>>3)]>>(bit%8))&((1<<bits)-1)];
            });
        }else if(key[8]===0x31){
            const nbt=reader(value);
            while(!nbt.done()){
                const e=nbt.root();
                assert.deepEqual([e.x>>4,e.z>>4],[cx,cz]);
                entities.set([e.x,e.y,e.z].join(),e);
            }
        }
    }
    assert.equal(scoreboard.Objectives[0].Name,layout.name);
    assert.equal(entities.size,7);
    assert.equal(terrain.size,13);
    assert.equal(terrain.get('-1,1').readUInt16LE(2*(11*16+13)),4);
    assert.equal(terrain.get('2,3').readUInt16LE(2*(9*16+1)),40);
    const block=(x,y,z)=>sections.get([x>>4,y>>4,z>>4].join())(x,y,z);
    for(let cx=0;cx<3;cx++)for(let cz=0;cz<4;cz++)assert.equal(block(cx*16,-64,cz*16).name,'minecraft:bedrock');
    assert.equal(block(-3,-61,27).name,'minecraft:grass_block');
    assert.equal(block(-3,-60,27).name,'minecraft:air');
    checkBlocks(block,(...p)=>entities.get(p.join()),-60);
});


test('单个完整结构还原全部实体、白键双色边框、补光和内部指令',()=>{
    const source=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
    const full=runInNewContext(source('core.js')+'\n'+source('src/piano.js')+`
{
        const notes=Array.from({length:88},(_,i)=>({tick:i,key:i+9,instrument:0,velocity:90}));
        PianoLayout.build({notes,songLength:100,commands:compileScore(notes),signText:'88 keys'});
    }`,{TextEncoder,TextDecoder});
    const raw=api.buildPianoStructure(full);
    const expected=new Map(full.blocks.map(b=>[[b.x,b.y,b.z].join(),b]));
    const names={repeat:'repeating_command_block',chain:'chain_command_block',impulse:'command_block',sign:'wall_sign',lever:'lever',torch:'redstone_torch'};
    let commands=0;
    {
        const nbt=reader(Buffer.from(raw)),root=nbt.root();assert.ok(nbt.done());
        const [sx,sy,sz]=root.size;assert.deepEqual(root.size,[64,150,232]);
        const {block_palette:palette,block_position_data:data}=root.structure.palette.default;
        const indices=root.structure.block_indices[0];
        for(let x=0;x<sx;x++)for(let y=0;y<sy;y++)for(let z=0;z<sz;z++){
            const id=[x,y,z].join(),b=expected.get(id),i=(x*sy+y)*sz+z;
            const block=palette[indices[i]];
            if(!b){assert.equal(block.name,'minecraft:air');continue;}
            assert.equal(block.name,b.block||'minecraft:'+names[b.t],id);
            if(b.block==='minecraft:smooth_quartz')assert.deepEqual(block.states,{pillar_axis:'y'});
            if(b.command){
                const e=data[i].block_entity_data;
                assert.deepEqual([e.x,e.y,e.z],[x,y,z]);assert.equal(e.Command,b.command);
                assert.equal(block.states.facing_direction,b.facing);assert.equal(e.auto,b.auto);
                commands++;
            }
            expected.delete(id);
        }
    }
    assert.equal(expected.size,0);assert.equal(commands,full.commandCount);
});
