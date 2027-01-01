import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../core.js';
import { pulses, midi, cbnd } from './fixtures.mjs';
const bufferOf = bytes => Uint8Array.from(bytes).buffer;

test('CBND v2 接受长谱，拒绝空谱、旧指令数组及越界的音符和循环，原数据不变', () => {
    const songLength=160000;
    const loop={enabled:true,startTick:65535,songLength,totalLoops:2};
    const makeScore=ticks=>({tempo:20,songLength,loop,
        notes:ticks.map(tick=>({instrument:0,key:-12,tick,velocity:100}))});
    const score=makeScore([0,2,2,65533,65534,65535,159999]);
    assert.deepEqual(core.parseCBND(core.exportToCBND(score).buffer),{...score,cbndVersion:2});
    assert.throws(()=>core.exportToCBND(makeScore([])),{code:'SCORE_EMPTY'});
    assert.throws(()=>core.exportToCBND([{instrumentName:'harp',key:48,ticks:[0]}],20));
    for (const tick of [songLength,2**31,-1,NaN,Infinity,0.5]) {
        for (const data of [makeScore([tick]),makeScore([0,2,2,65533,tick]),
            {...score,loop:{...loop,startTick:tick}}]) {
            const copy = structuredClone(data);
            assert.throws(()=>core.exportToCBND(data),{code:'CBND_ENCODE'});
            assert.deepEqual(data,copy);
        }
    }
});

function local(session,buffer,name='Same',more={}){
    return session.prepare({
        load:session.begin(),file:{origin:'local',id:'',name},type:'midi',buffer,options:{platform:'java'},...more
    });
}
test('共用导入事务隔离同名文件、旧读取、失败视图、原始字节和同文件重对齐',()=>{
    const session=core.createScoreSession();
    const stale=local(session,bufferOf(pulses(2)));
    const a=local(session,bufferOf(pulses(4)));
    assert.equal(session.commit(stale,()=>assert.fail('stale view')),false);
    assert.equal(session.current,null);
    session.commit(a,view=>{
        assert.equal(view,session.view);
        assert.equal(session.current,null);
        assert.equal(view.compiled.prepared.sourceNotes,view.score.notes);
    });
    const b=local(session,bufferOf(pulses(16)));
    let rollback=0;
    assert.throws(()=>session.commit(b,()=>{
        assert.equal(session.current,a);
        assert.equal(session.view,b);
        throw new Error('draw');
    },old=>{
        assert.equal(old,a);
        assert.equal(session.view,a);
        rollback++;
    }),/draw/);
    assert.equal(rollback,1);
    assert.equal(session.current.file,a.file);
    assert.equal(session.current.buffer,a.buffer);
    const aligned=local(session,a.buffer,'unused',{realign:true,snap:false});
    session.commit(aligned,()=>{});
    assert.equal(aligned.file,a.file);
    assert.equal(aligned.snap,false);
    const next=local(session,a.buffer);
    session.commit(next,()=>{});
    assert.notEqual(next.file,a.file);
    assert.equal(next.buffer,a.buffer);
});

test('坏 MIDI、非同步视图与过期提交不改写原曲谱',()=>{
    const session=core.createScoreSession();
    const old=local(session,bufferOf(pulses(4)));
    session.commit(old,()=>{});
    const notes=[0,144,60,90,1,128,60,0];
    for (const invalid of [midi(notes,0),midi([0,255,81,3,0,0,0,...notes]),pulses(5).subarray(0,-12)]) {
        assert.throws(()=>local(session,bufferOf(invalid)),{code:'MIDI_INVALID'});
        assert.equal(session.current,old);
    }
    const b=local(session,bufferOf(pulses(8)));
    assert.throws(()=>session.commit(b,async()=>{}),/synchronously/);
    assert.throws(()=>session.commit(b,()=>session.begin()),{code:'STALE_SCORE'});
    assert.equal(session.current,old);
});

test('INT-01 同一 MIDI 反复切换映射时只读取原始字节，分层力度和两版命令保持一致',()=>{
    const session=core.createScoreSession();
    const buffer=bufferOf(midi([0,192,11,0,144,60,100,1,128,60,0]));
    const a=local(session,buffer,'Input',{options:{soundMode:'similar',platform:'java'}});
    session.commit(a,()=>{});
    assert.deepEqual(a.score.notes.map(n=>n.layerGain),[1,0.5,0.35,0.25]);
    assert.deepEqual(a.score.notes.map(n=>n.velocity),[100,50,35,25]);
    assert.deepEqual(a.compiled.prepared.previewNotes.map(n=>n.layerGain),[1,0.5,0.35,0.25]);
    for(const platform of ['bedrock','java']){
        const similar=session.reconfigure({soundMode:'similar',platform});
        assert.equal(similar.score,a.score);
        assert.equal(similar.compiled.chainCmds.length,4);
        const normal=session.reconfigure({soundMode:'multi',platform});
        assert.equal(normal.file,a.file);
        assert.equal(normal.score.notes.length,1);
        assert.throws(()=>session.commit(normal,()=>{throw Error('view');}),/view/);
        assert.equal(session.current,a);
    }
    const next=session.reconfigure({soundMode:'multi',platform:'java'});
    session.commit(next,()=>{});
    const again=session.reconfigure({soundMode:'similar',platform:'java'});
    assert.equal(again.file,a.file);
    assert.equal(again.buffer,buffer);
    assert.deepEqual(again.compiled.chainCmds,a.compiled.chainCmds);
    assert.deepEqual(again.score,a.score);
});

test('INT-01 切换 MIDI 映射不重解析 CBND，导入 v1 也只导出 v2',()=>{
    const session=core.createScoreSession();
    const a=local(session,bufferOf(cbnd),'local',{type:'cbnd',options:{soundMode:'multi'}});
    session.commit(a,()=>{});
    const b=session.reconfigure({soundMode:'similar'});
    assert.equal(b.score,a.score);
    assert.deepEqual(b.compiled.chainCmds,a.compiled.chainCmds);
    const metadata={songName:'Pulse',sourceType:2,source:'fixture'};
    const encoded=session.encodeCBND(metadata);
    assert.deepEqual(encoded,core.exportToCBND(a.score,metadata));
    const back=core.parseCBND(encoded.buffer);
    assert.deepEqual([back.cbndVersion,back.loop,back.songName,back.sourceType,back.source],
        [2,a.score.loop,'Pulse',2,'fixture']);
    assert.deepEqual(back.notes.map(n=>[n.instrument,n.tick]),[[0,0],[0,20],[2,7],[13,7]]);
});

test('跨平台编译按确认快照复用，绘制失败不能改变编码来源或污染原来的缓存',()=>{
    const session=core.createScoreSession();
    assert.throws(()=>session.encodeCBND(),{code:'SCORE_EMPTY'});
    const a=local(session,bufferOf(pulses(4)));
    session.commit(a,()=>assert.throws(()=>session.encodeCBND(),{code:'SCORE_EMPTY'}));
    assert.equal(session.commandsFor('java'),a.compiled.chainCmds);
    const bedrock=session.commandsFor('bedrock');
    const encoded=session.encodeCBND();
    assert.deepEqual(encoded,core.exportToCBND(a.score));
    const back=core.parseCBND(encoded.buffer);
    assert.deepEqual([back.cbndVersion,back.tempo,back.songLength],[2,20,a.score.songLength]);
    assert.equal(session.commandsFor('bedrock'),bedrock);
    const b=local(session,bufferOf(pulses(12)));
    assert.throws(()=>session.commit(b,()=>{
        assert.equal(session.commandsFor('java'),b.compiled.chainCmds);
        assert.notEqual(session.commandsFor('bedrock'),bedrock);
        assert.deepEqual(session.encodeCBND(),encoded);
        throw Error('draw failed');
    }),/draw failed/);
    assert.equal(session.commandsFor('bedrock'),bedrock);
    assert.deepEqual(session.encodeCBND(),encoded);
    session.commit(b,()=>{});
    assert.notDeepEqual(session.encodeCBND(),encoded);
    assert.equal(core.parseCBND(session.encodeCBND().buffer).notes.length,12);
});
