import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../core.js';
import { loop, cbnd, midi, nbs, noteSet, pulses, nbsPulse, twoTracks } from './fixtures.mjs';

function frozen(value) {
    if (value && typeof value === 'object') {
        for (const item of Object.values(value)) frozen(item);
        Object.freeze(value);
    }
    return value;
}

const bufferOf = bytes => Uint8Array.from(bytes).buffer;

test('cdf6e77 的 CBND v1 读取保留分组顺序、末刻和原返回结构', () => {
    const oldBytes = [20,0,0,0,0,0,32,0,127,255,192,0,0,0,0,16,0,3,250,0,2,0,10,255,255,128];
    const notes = [[0,0,0],[0,0,2],[0,0,65533],[0,0,3],[15,116,3],[15,116,20]]
        .map(([instrument,key,tick])=>({instrument,key,tick,velocity:100,channel:0}));
    const expected = {notes,tempo:20,songLength:65534,loop:null};
    assert.deepEqual(core.parseCBND(bufferOf(oldBytes)),expected);
    assert.deepEqual(core.parseCBND(bufferOf([...oldBytes,4,1,128])),
        {...expected,loop:{...loop,songLength:65534}});
});

test('CBND 只读冻结的原谱和元数据，重复导出 v2 保留重复音、微调、循环和播放速度', () => {
    const note = {instrument:0,key:-12,tick:2,velocity:64,pitch:-25};
    const score = frozen({notes:[note,{...note},{instrument:15,key:128,tick:3,velocity:100}],
        songLength:21,loop,tempo:19.75,timePerTick:80});
    const metadata = frozen({songName:'Pulse',songAuthor:'测'});
    const bytes = core.exportToCBND(score,metadata);
    assert.deepEqual([...bytes.slice(0,5)],[67,66,78,68,2]);
    assert.deepEqual(core.exportToCBND(score,metadata),bytes);
    assert.deepEqual(core.parseCBND(bytes.buffer),{notes:score.notes,songLength:21,loop,tempo:12.5,
        ...metadata,cbndVersion:2});
    const {timePerTick,...untimed} = score;
    assert.deepEqual(core.parseCBND(core.exportToCBND(untimed).buffer),{...untimed,cbndVersion:2});
});

test('MIDI 对齐、变速、通道和鼓映射均可脱离浏览器', () => {
    const simple = core.parseScore(bufferOf(pulses(4)),'midi');
    assert.deepEqual(simple.notes.map(n => n.tick),[0,2,4,6]);
    assert.deepEqual([simple.songLength,simple.timePerTick,simple.songName,simple.loop],[26,50,'',null]);
    const track = midi([
        0,192,8,                            // GM 8，使用 bell 与对应八度偏移
        0,144,66,80, 1,66,0,               // running status
        9,255,81,3,15,66,64,                // 1 秒/四分音符
        10,153,36,64, 1,137,36,0           // 打击乐通道
    ]);
    const parsed = core.parseScore(bufferOf(track),'midi',{enableSnap:false});
    assert.deepEqual(parsed.notes.map(n => [n.tick,n.key,n.velocity,n.instrument,n.channel]),
        [[0,30,80,7,0],[30,42,64,2,9]]);
    assert.equal(parsed.tempo,20);
    const offGrid = bufferOf(midi([5,144,66,100, 1,128,66,0],12));
    assert.equal(core.parseMIDI(offGrid,false).notes[0].tick,4);
    assert.notEqual(core.parseMIDI(offGrid,true).tempo,20);
});

test('跨轨速度变化对齐触发点，播放时间仍按每秒 20 个 tick', () => {
    for (const enableSnap of [true,false]) {
        const score=core.parseScore(bufferOf(twoTracks()),'midi',{enableSnap});
        assert.deepEqual(score.notes.map(n=>n.tick),enableSnap?[5,26]:[4,22]);
        assert.deepEqual(score.notes.map(n=>[n.key,n.instrument]),[[30,7],[42,2]]);
        assert.equal(score.timePerTick,50);
    }
});

test('NBS 旧式头部与版本 1 至 6，区分力度、声像、微调及循环字段', () => {
    for (const version of ['classic',1,2,3,4,5,6]) {
        const score=core.parseScore(bufferOf(nbsPulse(version)),'nbs');
        const extended=version>=4;
        assert.equal(score.version,version==='classic'?1:version);
        assert.deepEqual(score.notes.map(n=>[n.tick,n.key,n.velocity,n.panning,n.pitch]),
            [extended?[1,54,81,10,12]:[1,54,100,0,0]]);
        assert.deepEqual(score.loop,extended?{enabled:true,startTick:1,totalLoops:3,songLength:2}:null);
        assert.equal(score.timePerTick,80);
    }
});

test('读取旧 NBS v5，保留作者、速度、力度、循环，冻结后可按原字节导出', () => {
    const score = core.parseScore(bufferOf(nbs),'nbs');
    assert.deepEqual([score.version,score.songName,score.songAuthor,score.timePerTick,score.tempo,score.loop],
        [5,'Pulse','测',80,12.5,loop]);
    assert.deepEqual(score.notes.map(({tick,key,velocity,instrument}) => ({tick,key,velocity,instrument})),
        [noteSet[0],noteSet[3],noteSet[1],noteSet[2]]);
    const encode = harp => core.buildNBSFile(frozen(score.notes),score.songLength,score.tempo,
        frozen(score.loop),score.songName,score.songAuthor,harp);
    assert.deepEqual(Buffer.from(encode(false).bytes),nbs);
    assert.deepEqual(core.parseNBS(encode(true).bytes.buffer).notes.map(n => n.instrument),[0,0,0,2]);
    const low = frozen([{...noteSet[0],key:-12}]);
    assert.equal(core.parseNBS(core.buildNBSFile(low,1,20,null).bytes.buffer).notes[0].key,12);
    assert.equal(low[0].key,-12);
});

test('NBS v5 的间隔跨越有符号短整数上限时保持准确刻号和空拍',()=>{
    for(const [ticks,steps] of [
        [[32766],[32767]],
        [[32767],[32767,1]],
        [[40000],[32767,7234]],
        [[0,32767],[1,32767]],
        [[0,32768],[1,32767,1]],
        [[0,40000],[1,32767,7233]],
        [[0,65534],[1,32767,32767]],
        [[0,65535,160000],[1,32767,32767,1,32767,32767,28931]],
        [[0,31999,63998],[1,31999,31999]]
    ]){
        const notes=frozen(ticks.map(tick=>({...noteSet[0],tick})));
        const {bytes,dropped}=core.buildNBSFile(notes,ticks.at(-1)+1,12.5,null,'','');
        assert.equal(dropped,0);
        // 固定 v5 头，四个空字符串、空 MIDI 文件名。独立检查间隔及空层标记。
        const raw=Buffer.from(bytes);
        assert.equal(raw[2],5);
        assert.equal(raw.readInt16LE(4),Math.min(32767,ticks.at(-1)+1));
        assert.equal(raw.readInt16LE(24),1250);
        let offset=57,at=-1;
        const next=()=>{const n=raw.readInt16LE(offset);offset+=2;return n;};
        for(const step of steps){
            assert.equal(next(),step);
            at+=step;
            if(ticks.includes(at)){
                assert.equal(next(),1);
                offset+=6;
            }
            assert.equal(next(),0);
        }
        assert.equal(next(),0);
        assert.deepEqual(core.parseNBS(bytes.buffer).notes.map(n=>n.tick),ticks);
    }
});

test('长谱的循环起点 32767 可写，超出 16 位有符号范围时不得静默丢掉循环',()=>{
    const notes=[0,20000,40000,45000].map(tick=>({...noteSet[0],tick}));
    const encode=startTick=>core.buildNBSFile(notes,45001,20,{enabled:true,startTick,totalLoops:3},'','');
    for(const startTick of [0,32766,32767]){
        const result=core.parseScore(encode(startTick).bytes.buffer,'nbs');
        assert.deepEqual(result.loop,{enabled:true,startTick,totalLoops:3,songLength:45001});
    }
    for(const startTick of [32768,40000])assert.throws(()=>encode(startTick),{code:'NBS_LOOP_RANGE'});
    for(const tick of [-1,1.5,NaN,Infinity,2**32]){
        assert.throws(()=>core.buildNBSFile([{...noteSet[0],tick}],1,20,null),{code:'NBS_TICK_RANGE'});
    }
});

test('读取旧 CBND 并保留循环、计时与基岩版乐器编号', () => {
    const score = core.parseScore(bufferOf(cbnd),'cbnd');
    assert.deepEqual([score.songLength,score.timePerTick,score.tempo,score.loop],[21,50,20,loop]);
    assert.deepEqual(score.notes.map(n => [n.instrument,n.tick,n.key]),[[0,0,54],[0,20,54],[13,7,54],[2,7,54]]);
    assert.equal(core.parseCBND(bufferOf(cbnd.subarray(0,-3))).loop,null);
});

test('文件错误由核心报告，翻译留给调用者', () => {
    const empty = new ArrayBuffer(0);
    assert.throws(() => core.parseScore(empty,'unknown'),{code:'FILE_TYPE'});
    assert.throws(() => core.parseMIDI(empty,false),/MThd/);
    assert.throws(() => core.parseNBS(empty),{code:'NBS_PARSE'});
    assert.throws(() => core.parseCBND(empty),{code:'CBND_EOF'});
    assert.throws(() => core.parseCBND(bufferOf([20,1,0])),{code:'CBND_START'});
    assert.throws(() => core.buildNBSFile([],1,20,null),{code:'NBS_EMPTY'});
});

test('共享预处理结果，不改写冻结的音符、分组、选项和循环', () => {
    const notes = frozen([...noteSet,...noteSet]);
    const options = frozen({platform:'bedrock',octaveShift:1,soundMode:'custom',customSoundKey:core.sanitizeCustomSound(' note.!pling '),
        enableVelocity:true,scoreboardName:' score-1! ',loop});
    const prepared = frozen(core.prepareNotes(notes,options));
    const before = structuredClone(prepared);
    const result = core.compilePrepared(prepared,options);
    assert.deepEqual(core.compileScore(notes,options),{...result,prepared});
    assert.deepEqual(prepared,before);
    assert.equal(result.name,'score-1');
    assert.equal(result.resetCmd,'scoreboard players set @a score-1 0');
    assert.equal(result.cycleCmd,'scoreboard players add @a score-1 1');
    assert.deepEqual(result.chainCmds.map(c => [c.seq,c.sound,c.ticks]),
        [[1,'note.pling',[0]],[2,'note.pling',[7,20]],[3,'note.bd',[7]],[4,'',[]]]);
    assert.equal(result.chainCmds[0].cmd,'execute as @a[scores={score-1=1}] at @s run playsound note.pling @s ~ ~ ~ 0.13 2');
    assert.equal(result.chainCmds.at(-1).cmd,'scoreboard players set @a[scores={score-1=22..}] score-1 7');
    const plain = core.compilePrepared(prepared,{soundMode:'harp'});
    assert.deepEqual(plain.chainCmds.map(c => c.sound),['note.harp','note.bd']);
    assert.equal(plain.name,'t');
    assert.deepEqual(core.compilePrepared(prepared,options),result);
});

test('Java 折叠音域、合并分组、保留力度并用原始 tick 建立区间', () => {
    const notes = frozen([30,42,54,66,78].map((key,i) => ({key,tick:i,instrument:2,velocity:64})));
    const {prepared,chainCmds} = core.compileScore(notes,{platform:'java',octaveShift:1,
        scoreboardName:'ABCDEFGHIJKLMNOP1234',enableVelocity:true,soundMode:'harp',
        loop:{enabled:true,startTick:21,songLength:21}});
    assert.deepEqual(prepared.previewNotes.map(n => n.key),[42,54,66,66,66]);
    assert.equal(prepared.effectiveOctaveShift,0);
    assert.deepEqual(chainCmds.map(c => c.ticks),[[0],[1],[2,3,4]]);
    assert.equal(chainCmds[2].cmd,'execute as @a[scores={ABCDEFGHIJKLMNOP=2..4}] at @s run playsound minecraft:block.note_block.basedrum record @s ~ ~ ~ 0.50 2.000000');
    assert.deepEqual(core.generateJavaCommands(prepared.groups,0,true,true,{scoreboardName:'ABCDEFGHIJKLMNOP'}).chainCmds,chainCmds);
    assert.deepEqual(core.compileScore(notes).prepared.previewNotes,notes);
});

test('基岩版连号压缩、同刻去重及启用力度后的分桶', () => {
    const notes = [0,0,1,2,5,8,9].map((tick,i) => ({key:54,tick,instrument:0,velocity:i?127:16}));
    const {chainCmds} = core.compileScore(notes);
    assert.equal(chainCmds.length,1);
    assert.equal(chainCmds[0].cmd,'execute as @a[scores={t=-1..}] at @s unless entity @s[scores={t=!1..3,t=!6,t=!9..10}] run playsound note.harp @s ~ ~ ~ 1 1');
    const split = core.compileScore(notes,{enableVelocity:true});
    assert.deepEqual(split.chainCmds.map(c => c.ticks),[[0],[0,1,2,5,8,9]]);
    assert.equal(core.compileScore([]).chainCmds.length,0);
});

test('Java 恰好达到 31520 字符仍留在本段，下一 tick 开启新段', () => {
    const ticks = Array.from({length:1150},(_,i) => 2*i+1);
    const group = frozen([{ticks,key:54,instrument:0}]);
    const scoreboardName = 'a'.repeat(14);
    const {chainCmds} = core.generateJavaCommands(group,0,false,false,{scoreboardName});
    assert.deepEqual(chainCmds.map(c => [c.tickCount,c.cmd.length]),[[727,31520],[423,18699]]);
    assert.deepEqual(chainCmds.flatMap(c => c.ticks),ticks);
    assert.match(chainCmds[1].cmd,/aaaaaaaaaaaaaa=1455\.\.2299/);
    assert.doesNotMatch(chainCmds[1].cmd,/matches 1454 /);
    assert.ok(core.buildJavaCommand(ticks.slice(0,728),chainCmds[0].sound,'1.000000','1.00',scoreboardName).length>31520);
});

test('连续长序列无间隙且无需展开为函数参数', () => {
    const ticks = Array.from({length:150000},(_,i) => i);
    const {chainCmds} = core.generateJavaCommands([{ticks,key:54,instrument:0}],0,false,false);
    assert.equal(chainCmds.length,1);
    assert.equal(chainCmds[0].cmd,'execute as @a[scores={t=0..149999}] at @s run playsound minecraft:block.note_block.harp record @s ~ ~ ~ 1.00 1.000000');
});

test('红石两种样式只读原始音符和显式选项，保留打击乐与告示牌文本', () => {
    const input = frozen(noteSet);
    for (const style of ['default','nbs']) {
        const options = frozen({style,msPerTick:80,octaveShift:1,soundMode:'harp',supportBlock:'Oak_Planks',signText:'固定'});
        const layout = core.buildRedstoneLayout(input,options);
        assert.deepEqual(core.buildRedstoneLayout(input,options),layout);
        assert.equal(layout.stats.supportBlock,'minecraft:oak_planks');
        assert.equal(layout.blocks.find(b => b.t==='sign').text,'固定');
        const blocks = layout.blocks.filter(b => b.t==='noteblock');
        assert.deepEqual(blocks.map(b => b.ins).sort(),[0,0,0,2]);
        assert.ok(blocks.every(b => b.note===24));
        assert.equal(core.buildRedstoneLayout([],options),null);
    }
    const pulses = Array.from({length:800},(_,i) => ({tick:i*2,key:54,instrument:0}));
    assert.equal(core.buildRedstoneLayout(pulses).blocks.length,6694);
});

test('同刻多个高亮、循环空 tick 及试听索引互不覆盖', () => {
    const notes = frozen(noteSet);
    const {chainCmds} = core.compileScore(notes,{loop});
    const byNote = core.indexNotesByTick(notes);
    const byCommand = core.indexCommandsByTick(frozen(chainCmds));
    assert.deepEqual(byNote.get(7),[notes[1],notes[2]]);
    assert.deepEqual(byCommand.get(7),[1,2]);
    assert.equal(byCommand.has(21),false);
    assert.deepEqual(byCommand.get(0),[0]);
    assert.deepEqual(byCommand.get(20),[0]);
});

test('试听、WAV 和 NBS 使用同一移调和音色，不需要 Web Audio 或页面计时器', async () => {
    const notes=frozen([{key:54,tick:1,instrument:1,velocity:50}]);
    assert.deepEqual(core.previewNoteParams(notes[0],1,true),{soundName:'harp',playbackRate:2,gain:0.5});
    assert.deepEqual(core.previewNoteParams({instrument:2,key:42},0,true),{soundName:'bd',playbackRate:0.5,gain:1});
    const nbsFile=core.buildNBSFile(notes,4,8,null,'','',true,1);
    const [note]=core.parseNBS(nbsFile.bytes.buffer).notes;
    assert.deepEqual([note.instrument,note.key,note.velocity],[0,66,50]);
    const data=Float32Array.of(0.25,0.5,-0.5,0);
    const samples=Object.freeze({harp:Object.freeze({data,sampleRate:8})});
    const progress=[];
    const options=frozen({sampleRate:8,songLength:4,timePerTick:125,octaveShift:1,harpOnly:true});
    const bytes=await core.buildWAVFile(notes,samples,{...options,onProgress:p=>progress.push(p)});
    assert.deepEqual([...new Int16Array(bytes,44)],[0,4096,-8192,0]);
    assert.deepEqual(progress,[0.05,1]);
    assert.deepEqual(await core.buildWAVFile(notes,samples,options),bytes);
    assert.deepEqual([...data],[0.25,0.5,-0.5,0]);
    assert.equal(notes[0].key,54);
    let yields=0;
    const many=Array(128).fill(notes[0]);
    const withYield=await core.buildWAVFile(many,samples,{...options,yieldControl:async()=>{yields++;}});
    assert.equal(yields,2);
    assert.deepEqual(withYield,await core.buildWAVFile(many,samples,options));
    await assert.rejects(core.buildWAVFile(notes,{}),{code:'WAV_NO_SAMPLES'});
    await assert.rejects(core.buildWAVFile(notes,samples),{code:'WAV_EMPTY'});
    await assert.rejects(core.buildWAVFile(notes,samples,{...options,songLength:40000001}),{code:'WAV_TOO_LONG'});
});

test('预处理复用由核心决定，调用者可传入上次只读结果，无跨文件或平台串用', () => {
    const notes=frozen(noteSet);
    const first=frozen(core.compileScore(notes).prepared);
    const changed=core.compileScore(notes,{scoreboardName:'new',enableVelocity:true},first);
    assert.equal(changed.prepared,first);
    const shifted=core.compileScore(notes,{octaveShift:1},first);
    assert.equal(shifted.prepared.groups,first.groups);
    assert.equal(shifted.prepared.previewNotes,notes);
    assert.equal(shifted.chainCmds[0].pitch,'2.000000');
    assert.deepEqual(shifted,core.compileScore(notes,{octaveShift:1}));
    const java=core.compileScore(notes,{platform:'java',octaveShift:1},shifted.prepared);
    assert.notEqual(java.prepared.groups,first.groups);
    assert.equal(java.prepared.previewNotes[0].key,66);
    assert.deepEqual(java,core.compileScore(notes,{platform:'java',octaveShift:1}));
    const down=core.compileScore(notes,{platform:'java',octaveShift:-1},java.prepared);
    assert.notEqual(down.prepared.previewNotes,java.prepared.previewNotes);
    assert.equal(down.prepared.previewNotes[0].key,42);
    assert.equal(core.compileScore(notes,{platform:'java',octaveShift:-1,loop},down.prepared).prepared,down.prepared);
    assert.notEqual(core.compileScore([...notes],{},first).prepared.groups,first.groups);
    assert.throws(()=>core.compilePrepared(first,{platform:'java'}),/compileScore/);
    assert.throws(()=>core.compilePrepared(first,{octaveShift:1}),/compileScore/);
});

test('双平台结构及存档的坐标、朝向、分层边界与前两条指令', () => {
    const commands=total=>frozen({resetCmd:'reset',cycleCmd:'cycle',
        chainCmds:Array.from({length:total-2},(_,i)=>({cmd:'chain-'+i}))});
    const directions=['down','up','north','south','west','east'];
    const deltas=[[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]];
    for(const format of ['structure','mcworld']){
        const width=format==='structure'?8:16,layer=width*width;
        const full=core.buildCommandLayout(commands(layer),{format});
        assert.deepEqual(full.size,[width,1,width]);
        assert.equal(full.blockAt(layer-1).facing,format==='structure'?'up':'west');
        for(const layout of ['default','horizontal','vertical']){
            const data=commands(2*layer+1);
            const {size,total,blockAt}=core.buildCommandLayout(data,{format,layout});
            assert.equal(total,2*layer+1);
            assert.deepEqual(size,layout==='default'?[width,3,width]:layout==='vertical'?[1,total,1]:[1,1,total]);
            assert.throws(()=>blockAt(-1),RangeError);
            assert.throws(()=>blockAt(total),RangeError);
            const unique=new Set();
            for(let i=0;i<total;i++){
                const {x,y,z,cmd,blockName,auto,facing,facingDirection}=blockAt(i);
                unique.add([x,y,z].join(','));
                assert.ok([x,y,z].every((v,j)=>v>=0&&v<size[j]));
                assert.equal(cmd,i<2?['reset','cycle'][i]:'chain-'+(i-2));
                assert.equal(auto,i<2?0:1);
                assert.equal(blockName,'minecraft:'+['','repeating_','chain_'][Math.min(2,i)]+'command_block');
                assert.equal(facing,directions[facingDirection]);
                if(i+1===total)continue;
                const next=blockAt(i+1);
                assert.deepEqual([next.x-x,next.y-y,next.z-z],deltas[facingDirection]);
            }
            assert.equal(unique.size,total);
        }
    }
});

test('提交曲谱前验证音符和时长，允许原解析器返回空谱以及旧 CBND 默认速度',()=>{
    const score=frozen(core.parseScore(bufferOf(pulses(4)),'midi'));
    assert.equal(core.validateScore(score),score);
    assert.throws(()=>core.validateScore(core.parseScore(bufferOf(midi([])),'midi')),{code:'SCORE_EMPTY'});
    for(const field of [{tick:-1},{tick:score.songLength},{tick:0.1},{key:NaN},{velocity:-1},
        {instrument:-1},{velocity:128}]){
        assert.throws(()=>core.validateScore({...score,notes:[{...score.notes[0],...field}]}),{code:'INVALID_SCORE'});
    }
    for(const field of [{timePerTick:0},{songLength:Infinity}]){
        assert.throws(()=>core.validateScore({...score,...field}),{code:'INVALID_SCORE'});
    }
    const legacy=bufferOf([0,...cbnd.subarray(1)]);
    assert.equal(core.validateScore(core.parseScore(legacy,'cbnd')).timePerTick,50);
});

test('截断轨道和事件、非法变长数或零分辨率不能导入部分 MIDI',()=>{
    const good=pulses(4);
    const cutEvent=good.subarray(0,-5);
    cutEvent.writeUInt32BE(cutEvent.length-22,18);
    const partial=Array.from(pulses(1).subarray(22,-4));
    for(const file of [pulses(4).subarray(0,-4),cutEvent,midi(partial,0),
        midi([...partial,0,255,1,127]),midi([...partial,0,240,7]),
        midi([...partial,0,144,200,23]),midi([...partial,128,128,128,128,0,144,66,100])]){
        assert.throws(()=>core.parseScore(bufferOf(file),'midi'),{code:'MIDI_INVALID'});
    }
});

test('五参数生成器与 compileScore 保留自定义音效的标识符，空值保持竖琴',()=>{
    const notes=frozen([{instrument:0,tick:0,key:54,velocity:100}]);
    const groups=frozen(core.groupNotesByInstrumentAndPitch(notes));
    for(const id of ['harp','note.pling','my_note','my_pack:instrument.note','my-pack:note_2',
        ' Note_3.a ','x'.repeat(64),'','   ',null,undefined]){
        const expected=id?.trim()||'note.harp';
        assert.equal(core.validateCustomSound(id),id?.trim()||'');
        const legacy=core.generateCommands(groups,0,true,id,false);
        const modern=core.compileScore(notes,{soundMode:'custom',customSoundKey:id});
        assert.deepEqual(modern.chainCmds,legacy.chainCmds);
        assert.equal(legacy.chainCmds[0].sound,expected);
        assert.equal(legacy.chainCmds[0].cmd,
            'execute as @a[scores={t=1}] at @s run playsound '+expected+' @s ~ ~ ~ 1 1');
    }
    const opts={soundMode:'custom',customSoundKey:'my_pack:instrument.note'};
    const drums=core.compileScore([{...notes[0],instrument:2}],opts);
    assert.equal(drums.chainCmds[0].sound,'note.bd');
    const java=core.compileScore(notes,{...opts,platform:'java'});
    assert.deepEqual(java.chainCmds,core.compileScore(notes,{platform:'java',soundMode:'harp'}).chainCmds);
});

test('无效的自定义音效不会被删除字符、截断或拼入命令，网页过滤仍可显式调用',()=>{
    const notes=frozen([{instrument:0,tick:0,key:54,velocity:100}]);
    const prepared=frozen(core.prepareNotes(notes));
    assert.equal(core.sanitizeCustomSound(' note.!pling '),'note.pling');
    assert.equal(core.sanitizeCustomSound('my_pack:instrument.note'),'mypackinstrument.note');
    assert.equal(core.sanitizeCustomSound('x'.repeat(65)),'x'.repeat(64));
    for(const id of [' note.!pling ','note @a','x\nsay hi','x\n','x\t','\0a','a/b','é',
        'ns:','a:b:c',':name','"name"','a[0]','a;b','x'.repeat(65),42,{},false]){
        const options=frozen({soundMode:'custom',customSoundKey:id});
        const error={code:'INVALID_SOUND_ID'};
        assert.throws(()=>core.validateCustomSound(id),error);
        assert.throws(()=>core.generateCommands(prepared.groups,0,true,id,false),error);
        assert.throws(()=>core.compilePrepared(prepared,options),error);
        assert.throws(()=>core.compileScore(notes,options),error);
    }
});
