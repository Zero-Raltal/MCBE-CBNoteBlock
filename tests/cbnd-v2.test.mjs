import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import codec from '../src/cbnd-v2.js';
import * as draft from '../experimental/cbnd-v2.mjs';

const {encodeV2,decodeV2,lz77Decode}=codec;
const single={tempo:20,songLength:1,notes:[{instrument:0,key:60,tick:0,velocity:100}],loop:null};
const hex=s=>Buffer.from(s,'hex');
const minimal=hex('43424e440280d00f010107800000');

test('普通 script 只暴露 CBNDv2，CJS 与实验入口共享实现',()=>{
    const source=readFileSync(new URL('../src/cbnd-v2.js',import.meta.url),'utf8');
    const context=vm.createContext({});
    vm.runInContext('const MAGIC=0,levels=[],Reader=null,Writer=null;',context);
    vm.runInContext(source,context);
    assert.deepEqual(Object.keys(context),['CBNDv2']);
    for(const api of [codec,context.CBNDv2]){
        assert.deepEqual(Object.keys(api).sort(),['decodeV2','encodeV2','levelOf','lz77Decode','stripRights','versionOf']);
        assert.deepEqual(Buffer.from(api.encodeV2(single)),minimal);
        assert.equal(api.decodeV2(minimal).notes[0].key,60);
    }
    for(const key of Object.keys(codec))assert.equal(codec[key],draft[key]);
});

test('冻结草案 0.2 原型向量：最大时间轴、扩展、音分和 LZ77',()=>{
    const raw=hex('43424e440286ffffffff07ffffffff070a0204f09f92a18002010201ffffffe020200fffffffff77dffffdfffe');
    const framed=Buffer.concat([Buffer.of(0),raw,Buffer.of(0)]);
    const s=decodeV2(new DataView(framed.buffer,framed.byteOffset+1,raw.length));
    framed.fill(0); // Unknown fields must not alias a Node Buffer or retain the file.
    assert.deepEqual(s,{tempo:21474836.47,songLength:0x7fffffff,loop:null,songName:'💡',extensions:[[128,Uint8Array.of(1,2)]],notes:[
        {instrument:15,key:-16384,tick:0,pitch:32767,velocity:100},
        {instrument:15,key:-16384,tick:0x7ffffffe,pitch:-32768,velocity:127}
    ]});
    assert.deepEqual(Buffer.from(encodeV2(s)),raw);
    const packed=hex('43424e44028cd00f40380008010787e0000ca65a0c010000045bab938b1b0200000188');
    const notes=Array.from({length:64},(_,tick)=>({instrument:0,key:60,tick,pitch:[0,25,0,-25][tick%4],velocity:[16,80,112,32][tick%4]}));
    assert.deepEqual(Buffer.from(encodeV2({...single,songLength:64,notes})),packed);
    assert.deepEqual(encodeV2(decodeV2(packed),{compress:false}),encodeV2({...single,songLength:64,notes},{compress:false}));
});

test('去许可只移除 TLV 1/4/6，跨长度边界，保留循环、未知扩展及原始压缩方式',()=>{
    const notes=Array.from({length:2048},(_,tick)=>({tick,key:60,instrument:0,pitch:tick%2?12:-37,velocity:tick%2?16:80}));
    const score={...single,notes,songLength:10000,loop:{enabled:true,startTick:200,totalLoops:4},
        songName:'作品',songAuthor:'制谱',originalAuthor:'原作',description:'原备注',extensions:[[233,Uint8Array.of(1,4,6)]]};
    const rights={sourceType:2,licenseType:6,source:'原始出处'.repeat(50),licenseURL:'https://example.org/by'};
    for(const input of [single,score])for(const compress of [false,true]){
        const original=encodeV2(input,{compress});
        if(input===score)assert.equal(!!(original[5]&8),compress);
        const licensed=encodeV2({...input,...rights},{compress}),copy=licensed.slice();
        const raw=codec.stripRights(licensed);
        assert.deepEqual(raw,original);assert.deepEqual(codec.stripRights(raw),raw);
        assert.deepEqual(licensed,copy);assert.notEqual(raw.buffer,licensed.buffer);
    }
    for(const b of [hex('140000'),hex('43424e440282d00f01020101'),hex('43424e440282d00f01030402ff0107800000')])
        assert.throws(()=>codec.stripRights(b));
});

test('拒绝畸形 ULEB、TLV、事件计数、尾部及超大正文',()=>{
    for(const data of [
        '43424e440280d08f00010107800000', // Non-minimal tempo
        '43424e440280ffffffff08010107800000', // > 31 bits
        '43424e440282d00f01030201ff0107800000', // Invalid UTF-8
        '43424e440282d00f0104010123000107800000', // Trailing tag 0
        '43424e440282d00f0104080008000107800000', // Duplicate unknown tag
        '43424e440280d00f010107981087a00800', // 1,000,001 notes
        '43424e440280d00f01010797f087a00801', // 1,000,000 notes, bad padding
        '43424e440280d00f01010797f087a0080000' // 1,000,000 notes, extra byte
    ])assert.throws(()=>decodeV2(hex(data)),data);
    const huge=new Uint8Array(16*1024*1024+10);huge.set(minimal);
    assert.throws(()=>decodeV2(huge));
    assert.throws(()=>encodeV2({...single,extensions:[[8,new Uint8Array(65532)]]}));
    const maxMeta={...single,extensions:[[8,new Uint8Array(65531)]]};
    assert.deepEqual(decodeV2(encodeV2(maxMeta)),maxMeta);
});

test('公共 LZ77 接受 3 字节重叠回引，拒绝越界、截断和长度不符',()=>{
    const packed=Uint8Array.of(0,2,65,66,1,2,0);
    assert.deepEqual(lz77Decode(packed,5),Uint8Array.of(65,66,65,66,65));
    for(const size of [0,-1,1.5,'5',NaN,4,6,16*1024*1024+1])assert.throws(()=>lz77Decode(packed,size));
    for(const bytes of [[0,0,0],[0,5,65],[0,1,65,0],[0,1,65,1,1],[0,1,65,2,2,0],[0,1,65,2,0,0],[0,1,65,3,1,0]]){
        assert.throws(()=>lz77Decode(Uint8Array.from(bytes),5));
    }
});
