import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../core.js';
import {encodeV2,decodeV2,versionOf,levelOf,playsoundPitch} from './cbnd-v2.mjs';
const single={tempo:20,songLength:1,loop:null,notes:[{tick:0,instrument:0,key:60,velocity:100}]};
const canonical=s=>({...s,notes:s.notes.map(({pitch,velocity,...n})=>({
    ...n,velocity:[16,32,48,64,80,100,112,127][levelOf(velocity)-1],...(pitch?{pitch}:{})
})).sort((a,b)=>a.instrument-b.instrument||a.key-b.key||a.tick-b.tick)});
function round(s){
    const bytes=encodeV2(s),back=decodeV2(bytes);
    assert.deepEqual(back,canonical(s));assert.deepEqual(encodeV2(back),bytes);
    return bytes;
}
const rights={sourceType:2,licenseType:3,source:'合成测试数据',songName:'位流测试',songAuthor:'Test'};
const rich={...rights,originalAuthor:'作者🎹',licenseURL:'https://example.org/terms',description:'A\0B',extensions:[[128,Uint8Array.of(9,4,0)]]};
test('版本辨认：v1 的首字节可以恰好是 C，未知版本不可回退',()=>{
    const legacy=Uint8Array.of(67,0,0,7,128,0,63,255,224);
    assert.equal(versionOf(legacy),1);assert.equal(versionOf(legacy.buffer),1);
    assert.deepEqual(core.parseCBND(legacy.buffer),{...single,tempo:67,notes:[{...single.notes[0],channel:0}]});
    const b=round(single);assert.equal(versionOf(b),2);
    assert.deepEqual(core.exportToCBND(single),b);
    assert.deepEqual(core.parseCBND(b.buffer),{...single,cbndVersion:2});
    assert.throws(()=>versionOf([67,66,78,68,3]),/Unsupported/);
    assert.throws(()=>core.parseCBND(Uint8Array.of(67,66,78,68,3,128).buffer),{code:'CBND_VERSION'});
    assert.throws(()=>versionOf([20,0,1]));
    console.log('single:',Buffer.from(b).toString('hex'));
});
test('同刻同键力度 0、100、127 和重复事件、长时间轴、尾部留白、可跳过的未知字段',()=>{
    const songLength=0x7fffffff;
    const score={...rich,tempo:12.25,songLength,loop:{enabled:true,startTick:70000,totalLoops:0,songLength},notes:[0,100,127,127].map(velocity=>({tick:65534,key:127,instrument:15,velocity}))};
    for(const key of [-16384,-5,0,126,16383])for(const tick of [0,1,songLength-2])score.notes.push({tick,key,instrument:12,velocity:0});
    const bytes=round(score);console.log('metadata + long:',bytes.length);
    for(let i=0;i<bytes.length;i++)assert.throws(()=>decodeV2(bytes.subarray(0,i)));
    assert.throws(()=>decodeV2(Uint8Array.of(...bytes,0)));
    const pad=encodeV2(single);pad[pad.length-1]|=1;assert.throws(()=>decodeV2(pad));
    for(const x of [{sourceType:5},{licenseType:9},{tempo:1.234},{songLength:0},{notes:[{...single.notes[0],velocity:128}]},{source:'测'.repeat(25000)}])assert.throws(()=>encodeV2({...single,...x}));
});
function random(seed){return limit=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return Math.floor(seed/2**32*limit);};}
test('128 种原始力度与实际 Java / 基岩版命令的八个音量档一致',()=>{
    const notes=Array.from({length:128},(_,v)=>({...single.notes[0],tick:v,velocity:v}));
    const score=decodeV2(round({...single,notes,songLength:128}));
    for(const platform of ['java','bedrock']){
        const compile=events=>core.compileScore(events,{platform,enableVelocity:true}).chainCmds;
        const commands=compile(notes);assert.equal(commands.length,8);
        assert.deepEqual(compile(score.notes),commands);
        for(const cmd of commands)for(const v of cmd.ticks)assert.equal(+cmd.cmd.split(' ').at(-2),+(levelOf(v)/8).toFixed(2));
    }
});
test('音分：恒定、稀疏、逐项、同刻异音高、NBS 有符号边界与 Java 折返',()=>{
    const score={...single,notes:[]};
    for(const [key,values] of [[54,[-50,0,50]],[55,[24,24]],[56,[0,0,0,-1,0,0,0,120,0,0]],[57,[-32768,32767,0]],[58,[0]]]){
        for(const pitch of values)score.notes.push({...single.notes[0],key,pitch});
    }
    const bytes=round(score);assert.ok(bytes[5]&4);assert.ok(!(round(single)[5]&4));
    const notes=decodeV2(bytes).notes;
    assert.deepEqual(notes.slice(0,3).map(n=>playsoundPitch(n)),['0.971532','1.000000','1.029302']);
    assert.equal(playsoundPitch({key:66,pitch:50},'java'),'1.029302');
    assert.equal(playsoundPitch({key:42,pitch:-50},'java'),'0.971532');
    assert.equal(playsoundPitch({key:66},'java'),'2.000000');
    for(const pitch of [32768,-32769,1.5])assert.throws(()=>encodeV2({...single,notes:[{...single.notes[0],pitch}]}));
});
test('LZ77：压缩必须净省空间，重叠回引、损坏和过大声明',()=>{
    const notes=Array.from({length:8192},(_,tick)=>({...single.notes[0],tick,pitch:[0,25,0,-25][tick%4],velocity:[16,80,112,32][tick%4]}));
    const s={...single,songLength:notes.length,notes},raw=encodeV2(s,{compress:false}),b=round(s);
    assert.ok(b[5]&8);assert.ok(!(raw[5]&8));assert.ok(b.length<raw.length);
    assert.deepEqual(decodeV2(b),decodeV2(raw));assert.equal(round(single)[5]&8,0);
    console.log('repeated tuning',raw.length,b.length);
    const header=Uint8Array.from(round(single).slice(0,9));header[5]|=8;
    for(const payload of [[5,0,0],[5,0,5,1],[5,3,1,0],[5,3,0,0],[5,3,1],[3,0,4,0,0,0,0],[128,128,128,9,0,1,0]]){
        assert.throws(()=>decodeV2(Uint8Array.of(...header,...payload)));
    }
    assert.throws(()=>decodeV2(b.slice(0,-1)));
    const v01=round(single);v01[5]=0;assert.throws(()=>decodeV2(v01),/profile/);
});
test('位流边界：256 组合成输入八档量化后往返',()=>{
    const rand=random(4711);
    for(let i=0;i<256;i++){
        const notes=[];
        for(let j=0,n=1+rand(160);j<n;j++)notes.push({tick:rand(i%3?500:1),key:rand(4)-1,instrument:rand(3),velocity:rand(1+i%128),pitch:rand(3)?0:rand(65536)-32768});
        round({...single,notes,tempo:(1+rand(25000))/100,songLength:500});
    }
});
test('比较 v1 位数基准与 v2：使用合成整数序列，每组内 Tick 唯一，不丢事件',()=>{
    const results=[];
    for(const [label,groups,n] of [['单事件',1,1],['等距恒力度',16,256],['疏密混合四力度',16,256],['随机间距与力度',16,256],['稀疏随机',16,32]]){
        const rand=random(123),notes=[];
        for(let g=0;g<groups;g++){
            const key=48+g;let tick=g;
            for(let j=0;j<n;j++){
                const velocity=label==='疏密混合四力度'?[32,68,97,127][rand(4)]:label.includes('随机')?rand(128):100;
                notes.push({tick,key,instrument:0,velocity});
                tick+=label==='等距恒力度'?8:label==='稀疏随机'?1+rand(1900):label==='疏密混合四力度'?1+rand(j%12?12:160):1+rand(128);
            }
        }
        const s={tempo:20,notes,loop:null,songLength:1+Math.max(...notes.map(n=>n.tick))};
        // 无循环 v1：24 位头，每组 4 位乐器、7 位键、16 位分隔或结束符，每刻 16 位。
        assert.ok(s.songLength<=65534);
        const v1Bytes=Math.ceil((24+groups*(4+7+16)+16*notes.length)/8);
        const bare=round(s).length,annotated=round({...s,...rights}).length,raw=encodeV2({...s,...rights},{compress:false}).length;
        assert.ok(annotated<=raw);if(n===256)assert.ok(annotated<v1Bytes);
        results.push([label,notes.length,v1Bytes,bare,raw,annotated,((1-annotated/v1Bytes)*100).toFixed(1)+'%']);
    }
    console.table(results);
});
