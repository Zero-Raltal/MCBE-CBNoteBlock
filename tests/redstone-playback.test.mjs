import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../core.js';

function compareLayout(notes, options) {
    const layout=core.buildRedstoneLayout(notes,{...options,includeTicks:true});
    const playback=core.buildRedstonePlayback(notes,options);
    const boxes=layout.blocks.filter(b=>b.t==='noteblock');
    assert.deepEqual(playback,{msPerTick:100,notes:boxes.map(b=>({
        tick:b.rsTick,sourceTick:b.tick,key:42+b.note,instrument:b.ins,velocity:b.velocity
    }))});
    for(const b of layout.blocks){
        if(b.t!=='wire'&&b.t!=='repeater')continue;
        assert.ok(Number.isInteger(b.rsStart)&&b.rsStart>=0);
        assert.equal(b.rsEnd,b.rsStart+10);
    }
    const plain=core.buildRedstoneLayout(notes,options);
    const stripped=layout.blocks.map(({tick,velocity,rsTick,rsStart,rsEnd,...block})=>block);
    assert.deepEqual({...layout,blocks:stripped},plain);
    return {layout,playback};
}

for(const style of ['default','nbs']){
    test(`${style} 试听按实际点击数、音色、力度和 100 ms 时钟，保留原刻`,()=>{
        const input=Object.freeze([
            {tick:2,key:94,instrument:4,velocity:0},
            {tick:0,key:5,instrument:8,velocity:59},
            {tick:1,key:54,instrument:5}
        ].map(Object.freeze));
        const options=Object.freeze({style,octaveShift:1,soundMode:'harp',msPerTick:50});
        const {playback}=compareLayout(input,options);
        assert.deepEqual(playback.notes,[
            {tick:1,sourceTick:0,key:53,instrument:0,velocity:59},
            {tick:2,sourceTick:2,key:58,instrument:4,velocity:0},
            {tick:2,sourceTick:1,key:66,instrument:0,velocity:100}
        ]);
        assert.deepEqual(core.buildRedstonePlayback([],options),{notes:[],msPerTick:100});
    });
    test(`${style} 大间隔仅处理有音的列，不生成数百万空列和方块`,()=>{
        const input=[0,1,3].map(instrument=>({tick:100000000,key:54,instrument}));
        const {notes}=core.buildRedstonePlayback(input,{style});
        assert.deepEqual(notes.map(n=>n.tick),style==='nbs'?[4,50000001,50000001]:[50000001,50000001,50000001]);
    });
}

test('默认布局保留量化后前 22 音，分行、转角及尾部补齐按实际中继器延时激活',()=>{
    const notes=Array.from({length:31},(_,i)=>({tick:1+i%2,key:54,instrument:8,velocity:i}));
    for(let i=3;i<100;i+=3)notes.push({tick:i,key:30,instrument:4});
    const {layout,playback}=compareLayout(notes,{rowSpan:16,msPerTick:50});
    assert.equal(layout.stats.dropped,9);
    assert.deepEqual(playback.notes.filter(n=>n.tick===2).map(n=>n.velocity),Array.from({length:22},(_,i)=>i));
    assert.ok(layout.blocks.some(b=>b.part==='corner'&&b.t==='wire'));
    let tick=0;
    for(const b of layout.blocks){
        if(b.t==='repeater')tick+=b.delay;
        if(b.t==='repeater'||b.t==='wire')assert.equal(b.rsStart,tick);
        if(b.t==='noteblock')assert.equal(b.rsTick,tick);
    }
    assert.equal(tick,layout.stats.redstoneTicks);
});

test('NBS 空延时列接收沙音，发声刻与原刻分离；多层、转弯不增加主线延时',()=>{
    const notes=[0,1,3,4,5,6,3].map(instrument=>({tick:11,key:60,instrument}));
    const {layout,playback}=compareLayout(notes,{style:'nbs',notesPerRow:4,msPerTick:100});
    assert.equal(layout.stats.layers,2);
    assert.deepEqual(playback.notes.map(n=>n.tick),[4,4,12,12,12,12,12]);
    assert.ok(playback.notes.slice(0,2).every(n=>n.sourceTick===11&&n.instrument===3));
    const main=layout.blocks.filter(b=>b.t==='repeater'&&b.rsStart>0);
    assert.deepEqual(main.map(b=>[b.delay,b.rsStart]),[[4,4],[4,4],[4,8],[4,8],[4,12],[4,12]]);
    assert.ok(layout.blocks.filter(b=>b.t==='wire'&&b.rsStart===4).length>2);
});

test('NBS 安全槽全占用时，保持原导出的跨列同层互换顺序',()=>{
    const notes=[0,1,2,4,5,6,3,3].map((instrument,i)=>({tick:i>>2,key:60,instrument,velocity:50+i}));
    const {playback}=compareLayout(notes,{style:'nbs',msPerTick:100});
    assert.deepEqual(playback.notes.map(n=>n.velocity),[56,57,52,53,54,55,50,51]);
});
