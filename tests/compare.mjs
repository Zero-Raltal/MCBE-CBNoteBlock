// 与本地 Git 中的旧开发页逐项比较，避免只断言自洽的往返结果。
import assert from 'node:assert/strict';
import core from '../core.js';
import { startBrowser } from './browser.mjs';
import { loop, noteSet, nbs, cbnd, nbsPulse, twoTracks, pulses } from './fixtures.mjs';

const notes = [
    ...noteSet, ...noteSet, // 重复、同刻异力度、跨八度、打击乐、未知乐器
    ...[-12,0,42,54,66,78,127,128].flatMap((key,i) => [
        {key,tick:i*2,instrument:i,velocity:(i+1)*14},
        {key,tick:i*2,instrument:15,velocity:127},
        {key,tick:i*2+1,instrument:i,velocity:0}
    ]),
    {tick:2,key:54,instrument:18,velocity:32}
];

const cases = [];
for (const octaveShift of [-4,-1,0,1,4])
for (const soundMode of ['multi','harp','custom'])
for (const enableVelocity of [false,true])
for (const scoreboardName of ['t','abcdefghijklmnop'])
for (const marker of [null,loop]) {
    cases.push({ octaveShift,soundMode,customSoundKey:'note.pling',enableVelocity,scoreboardName,loop:marker });
}

const base = await startBrowser(true);
try {
    const page = await base.page('dev.html');
    const imports=[
        ...[true,false].flatMap(snap=>[pulses(800),twoTracks()].map(bytes=>['midi',bytes,snap])),
        ...[nbs,...['classic',1,2,3,4,5,6].map(nbsPulse)].map(bytes=>['nbs',bytes]),
        ['cbnd',cbnd],['cbnd',cbnd.subarray(0,-3)]
    ];
    for (const [type,bytes,snap] of imports) {
        const expected=await page.evaluate(({type,bytes,snap})=>{
            const buffer=Uint8Array.from(bytes).buffer;
            if(type==='midi'){
                // 旧版在解析器内翻译默认标题，新版由页面生成。单独排除这个展示字段。
                return {...parseMIDI(buffer,snap),songName:''};
            }
            return type==='nbs'?parseNBS(buffer):parseCBND(buffer);
        },{type,bytes:[...bytes],snap});
        const read={midi:core.parseMIDI,nbs:core.parseNBS,cbnd:core.parseCBND}[type];
        const actual=read(Uint8Array.from(bytes).buffer,snap);
        assert.deepEqual(actual,expected,type);
        if(type==='cbnd'){
            // 旧版只作读取基线。v2 按乐器、键位、刻号排序，不存 v1 固定的 channel。
            const notes=expected.notes.map(({instrument,key,tick,velocity})=>({instrument,key,tick,velocity}))
                .sort((a,b)=>a.instrument-b.instrument||a.key-b.key||a.tick-b.tick);
            assert.deepEqual(core.parseCBND(core.exportToCBND(actual).buffer),
                {...expected,notes,cbndVersion:2},'v1 → v2');
        }
    }
    console.log('三种格式的音符与元数据一致（不含 MIDI 默认标题）',imports.length,'组');

    // 绕开网页输入框，直接对照上游原五参数入口的 ID 和完整指令。
    const ids=['harp','note.pling','my_note','my_pack:instrument.note','my-pack:note_2',
        ' Note_3.a ','x'.repeat(64),'','   '];
    const one=[{instrument:0,tick:0,key:54,velocity:100}];
    const oldCommands=await page.evaluate(({ids,one})=>{
        const groups=groupNotesByInstrumentAndPitch(one);
        return ids.map(id=>generateCommands(groups,0,true,id,false).chainCmds);
    },{ids,one});
    for(const [i,id] of ids.entries()){
        const legacy=core.generateCommands(core.groupNotesByInstrumentAndPitch(one),0,true,id,false);
        const modern=core.compileScore(one,{soundMode:'custom',customSoundKey:id});
        assert.deepEqual(legacy.chainCmds,oldCommands[i],id);
        assert.deepEqual(modern.chainCmds,oldCommands[i],id);
    }
    console.log('五参数音效入口及 compileScore 与上游一致',ids.length,'组');

    const expected = await page.evaluate(({notes,cases}) => {
        currentNotes=notes;
        return cases.map(options => {
            const input = id => document.getElementById(id);
            input('octaveShift').value=String(options.octaveShift);
            document.querySelector('[name="soundMode"][value="'+options.soundMode+'"]').checked=true;
            input('customSoundInput').value=options.customSoundKey;
            input('scoreboardName').value=options.scoreboardName;
            input('enableVelocity').checked=options.enableVelocity;
            currentLoop=options.loop;
            const result={};
            for (const platform of ['bedrock','java']) {
                const chainCmds=generateChainCmdsForPlatform(platform);
                result[platform]={...getScoreboardCommands(),chainCmds};
            }
            return result;
        });
    },{notes,cases});
    for (const [i,options] of cases.entries()) {
        for (const platform of ['bedrock','java']) {
            const {prepared,...actual}=core.compileScore(notes,{...options,platform});
            const reference=expected[i][platform];
            if(platform==='java'){
                // Compare every field. Limit the delta to the three clock values
                // observed in the same NBS clip in Minecraft Java Edition.
                const name=options.scoreboardName;
                assert.equal(reference.resetCmd,'scoreboard players set @a '+name+' 0');
                reference.resetCmd='scoreboard players set @a '+name+' -1';
                if(options.loop){
                    const jump=reference.chainCmds.at(-1);
                    assert.equal(jump.loopThreshold,22);
                    assert.equal(jump.cmd,'scoreboard players set @a[scores={'+name+'=22..}] '+name+' 7');
                    jump.loopThreshold=20;
                    jump.cmd='scoreboard players set @a[scores={'+name+'=20..}] '+name+' 6';
                }
            }
            assert.deepEqual(actual,reference,JSON.stringify({platform,...options}));
        }
    }
    console.log('指令和 tick 对照',cases.length*2,'组（仅 Java 初值和循环边界按实测修正），CBND v1 → v2 谱面一致',imports.filter(([type])=>type==='cbnd').length,'组');

    // 额外覆盖分段边界、多位数间隙、连号与稀疏 tick 混合的情况。
    const series = [
        Array.from({length:800},(_,i) => 2*i),
        Array.from({length:2200},(_,i) => Math.floor(i/4)*13 + [0,1,3,7][i%4] + 98)
    ];
    for (const ticks of series) for (const name of ['t','abcdefghijklmno','abcdefghijklmnop']) {
        const actual = core.compileScore(ticks.map(tick => ({tick,key:54,instrument:0})),
            {platform:'java',scoreboardName:name}).chainCmds;
        const expected = await page.evaluate(({ticks,name}) => {
            document.getElementById('scoreboardName').value=name;
            currentLoop=null;
            return generateJavaCommands([{ticks,key:54,instrument:0}],0,false,false).chainCmds;
        },{ticks,name});
        assert.deepEqual(actual,expected);
    }
    console.log('Java 长指令逐段一致',series.length*3,'组');
    let layoutCount=0;
    for (const style of ['default','nbs']) for (const soundMode of ['multi','harp','custom']) {
        for (const octaveShift of [-2,1]) {
            const options = { style,soundMode,octaveShift,msPerTick:80,rowSpan:32,notesPerRow:12,
                supportBlock:'oak_planks',signText:'Fixed sign' };
            const expected = await page.evaluate(({notes,options}) => {
                // 按旧入口设置页面参数，固定告示牌上的导出时间。
                currentNotes=notes;
                previewTimePerTick=options.msPerTick;
                document.getElementById('rsRowLen').value=options.rowSpan;
                document.getElementById('rsNotesPerRow').value=options.notesPerRow;
                document.getElementById('rsStyle').value=options.style;
                document.getElementById('rsSupportBlock').value=options.supportBlock;
                document.getElementById('octaveShift').value=options.octaveShift;
                document.querySelector('[name="soundMode"][value="'+options.soundMode+'"]').checked=true;
                getRedstoneSignText=()=>options.signText;
                return buildCurrentRedstoneLayout();
            },{notes,options});
            assert.deepEqual(core.buildRedstoneLayout(notes,options),expected,JSON.stringify(options));
            layoutCount++;
        }
    }
    // 多层、连续转弯、长间隔、沙子占用安全槽位，比较坐标覆盖后的顺序和支撑面。
    const dense=Array.from({length:30},(_,i)=>Array.from({length:1+i%14},(_,j)=>({
        tick:4*i+(i>=15?32:0),key:30+j*3,instrument:j%3===0?3:j%16
    }))).flat();
    for (const notesPerRow of [2,20,64]) for (const glass of [false,true]) {
        const options={style:'nbs',notesPerRow,glass,msPerTick:50,signText:'Fixed sign'};
        const expected=await page.evaluate(({dense,options})=>buildRedstoneLayout(dense,options),{dense,options});
        assert.deepEqual(core.buildRedstoneLayout(dense,options),expected,JSON.stringify(options));
        layoutCount++;
    }
    console.log('红石方块、尺寸与统计完全一致',layoutCount,'组');
    assert.deepEqual(page.errors,[]);
} finally {
    await base.close();
}
