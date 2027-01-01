import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../core.js';
import { nbsPulse } from './fixtures.mjs';

const note=(pitch,overrides={})=>Object.freeze({tick:0,instrument:0,key:54,velocity:100,pitch,...overrides});

test('NBS v4+ 的有符号音分进入命令、试听和 NBS v5，保留同刻多层与边界值',()=>{
    const [source]=core.parseNBS(Uint8Array.from(nbsPulse(4)).buffer).notes;
    assert.equal(source.pitch,12);
    assert.equal(core.compileScore([source]).chainCmds[0].pitch,'1.006956');
    assert.equal(core.previewNoteParams(source).playbackRate,2**0.01);
    const cents=[-32768,-50,0,50,32767];
    const notes=Object.freeze(cents.map(c=>note(c)));
    const file=core.buildNBSFile(notes,1,20,null,'','',false,1);
    assert.equal(file.dropped,0);
    const parsed=core.parseNBS(file.bytes.buffer).notes;
    assert.deepEqual(parsed.map(n=>[n.tick,n.key,n.pitch]),cents.map(c=>[0,66,c]));
});

test('微调在力度分桶、竖琴合并与按刻去重后仍区分；等音高只触发一次',()=>{
    const notes=[note(50),note(-50),note(0),note(undefined),note(50),
        note(-50,{key:55,instrument:1}),note(-50,{key:55,instrument:1,tick:2}),
        note(50,{velocity:16})];
    for(const platform of ['bedrock','java']){
        const options={platform,soundMode:'harp'};
        const {chainCmds,prepared}=core.compileScore(notes,options);
        assert.equal(prepared.previewNotes.length,notes.length);
        assert.deepEqual(chainCmds.map(c=>[c.pitch,c.ticks]),[
            ['0.971532',[0]],['1.000000',[0]],['1.029302',[0,2]]
        ]);
        for(const c of chainCmds)assert.equal(Number(c.cmd.split(' ').at(-1)),Number(c.pitch));
        const split=core.compilePrepared(prepared,{...options,enableVelocity:true}).chainCmds;
        assert.deepEqual(split.filter(c=>c.pitch==='1.029302').map(c=>c.ticks),[[0,2],[0]]);
        assert.equal(split.length,4);
    }
});

test('Java 在整数音分上折叠，含两端越界、整八度与超大键位；预处理和旧入口一致',()=>{
    for(const [key,pitch,octaveShift,expected] of [
        [54,50,1,50],[54,-50,-1,-50],[66,-50,0,1150],[42,50,0,-1150],
        [67,-150,0,1150],[41,150,0,-1150],[54,2400,0,1200],[54,-2400,0,-1200],
        [16383,32767,0,67],[-16384,-32768,0,-168]
    ]){
        const notes=[note(pitch,{key})];
        const {chainCmds,prepared}=core.compileScore(notes,{platform:'java',octaveShift});
        const [preview]=prepared.previewNotes;
        assert.ok(Number.isInteger(preview.key)&&preview.key>=42&&preview.key<=66);
        assert.equal(prepared.effectiveOctaveShift,0);
        assert.equal(core.previewNoteParams(preview).playbackRate,2**(expected/1200));
        assert.equal(chainCmds[0].pitch,(2**(expected/1200)).toFixed(6));
        const groups=core.groupNotesByInstrumentAndPitch(notes);
        assert.deepEqual(core.generateJavaCommands(groups,octaveShift,false,false).chainCmds,chainCmds);
    }
});

test('基岩不折叠，移调后试听与 WAV 在同一微调倍率插值，Java 试听按折叠后倍率',async()=>{
    const notes=[note(50)];
    const samples={harp:{data:Float32Array.of(0,.25,.5,.75),sampleRate:8}};
    for(const platform of ['bedrock','java']){
        const {chainCmds,prepared}=core.compileScore(notes,{platform,octaveShift:1});
        const {previewNotes,effectiveOctaveShift:octaveShift}=prepared;
        const rate=2**((platform==='java'?50:1250)/1200);
        assert.equal(core.previewNoteParams(previewNotes[0],octaveShift).playbackRate,rate);
        assert.equal(chainCmds[0].pitch,rate.toFixed(6));
        const wav=await core.buildWAVFile(previewNotes,samples,{sampleRate:8,octaveShift});
        const frames=new Int16Array(wav,44);
        assert.equal(frames.length,Math.ceil(4/rate));
        assert.ok(Math.abs(frames[1]-rate*.25*32767)<1);
    }
});

test('基岩无法输出的极端倍率不得变为零或无穷，红石仍忽略音分',()=>{
    for(const key of [-16384,16383]){
        const n=note(1,{key});
        assert.throws(()=>core.compileScore([n]),{code:'PITCH_RANGE'});
        assert.throws(()=>core.previewNoteParams(n),{code:'PITCH_RANGE'});
    }
    for(const style of ['default','nbs']){
        assert.deepEqual(core.buildRedstonePlayback([note(1234)],{style}),
            core.buildRedstonePlayback([note(0)],{style}));
    }
});
