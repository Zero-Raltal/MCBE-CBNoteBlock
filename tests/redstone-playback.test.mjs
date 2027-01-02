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
    assert.equal(layout.blocks.filter(b=>b.t==='wire'&&b.rsStart===4).length,2);
    assert.ok(layout.blocks.filter(b=>b.t==='wire'&&b.rsStart===8).length>2);
});

test('NBS 安全槽全占用时，保持原导出的跨列同层互换顺序',()=>{
    const notes=[0,1,2,4,5,6,3,3].map((instrument,i)=>({tick:i>>2,key:60,instrument,velocity:50+i}));
    const {playback}=compareLayout(notes,{style:'nbs',msPerTick:100});
    assert.deepEqual(playback.notes.map(n=>n.velocity),[56,57,52,53,54,55,50,51]);
});

test('NBS 同步区按实际层数增长，每条支路的火把和中继器总延时相等',()=>{
    // 从实际方块反查主线入口，不依赖生成器的宽度公式。
    for(const [layers,extra,relays] of [[1,0,0],[2,0,0],[3,0,0],[4,0,0],[5,0,0],[6,0,0],[8,0,0],[9,0,0],[10,1,0],[11,1,0],[12,2,0],
        [25,8,0],[26,10,1],[53,23,1],[54,25,2],[80,38,2]]){
        const notes=Array.from({length:layers*4},()=>({tick:0,key:54,instrument:0}));
        const layout=core.buildRedstoneLayout(notes,{style:'nbs',msPerTick:100,notesPerRow:8,includeTicks:true});
        assert.equal(layout.stats.layers,layers);
        assert.equal(layout.size[0],19+extra,`${layers} layers`);
        assert.equal(layout.stats.width,layout.size[0]);
        const cells=new Map(layout.blocks.map(b=>[[b.x,b.y,b.z].join(),b]));
        assert.equal(cells.size,layout.blocks.length);
        const first=layout.blocks.filter(b=>b.t==='repeater'&&b.rsStart===1);
        assert.equal(first.length,layers);
        for(const input of first){
            const a=(input.y-2)/3,fromTop=layers-1-a,start=2-fromTop%2;
            assert.equal(input.x,layers===1?3:layers<=5?5:7+extra);
            assert.equal(input.z,1);
            let ticks=2*fromTop,run=0;
            for(let x=start;x<input.x;x++){
                const b=cells.get([x,input.y,1].join());
                assert.equal(cells.get([x,input.y-1,1].join())?.t,'solid');
                assert.equal(b.rsStart,0);
                if(b.t==='repeater'){
                    assert.equal(b.facing,'west');assert.ok(b.delay>=1&&b.delay<=4);
                    ticks+=b.delay;run=0;
                }else{
                    assert.equal(b.t,'wire');assert.ok(++run<=14,'dust must reach the next repeater');
                }
            }
            assert.equal(cells.get([start,input.y,1].join()).t,'wire');
            assert.equal(ticks,2*(layers-1)+relays,`layer ${a+1} of ${layers}`);
        }
    }
});

test('NBS 加宽仅平移主线，不吞掉回折、改变每行容量或打乱音符时间',()=>{
    for(const notesPerRow of [2,8,20,64]){
        const make=count=>{
            const notes=Array.from({length:count},()=>({tick:0,key:54,instrument:0}));
            for(let i=1;i<=notesPerRow*3+1;i++)notes.push({tick:i*2,key:60,instrument:0});
            return core.buildRedstoneLayout(notes,{style:'nbs',notesPerRow,msPerTick:100,includeTicks:true});
        };
        const low=make(36),high=make(40);
        assert.equal(high.size[0],low.size[0]+1);
        assert.equal(high.size[2],low.size[2]);
        assert.equal(high.stats.noteCount,low.stats.noteCount+4);
        const main=(layout,shift)=>layout.blocks.filter(b=>b.y<27&&(b.rsStart>0||b.t==='noteblock'))
            .map(b=>[b.x-shift,b.y,b.z,b.t,b.facing,b.delay,b.rsStart,b.rsTick]);
        assert.deepEqual(main(high,1),main(low,0));
    }
});

test('NBS 按沙音安全槽分层扩容，极端和弦在分配同步区前报错',()=>{
    const chord=n=>Array.from({length:n},()=>({tick:0,key:54,instrument:3}));
    const options={style:'nbs',notesPerRow:8};
    const layout=core.buildRedstoneLayout(chord(20),options);
    assert.equal(layout.stats.layers,10);assert.equal(layout.size[0],20);
    assert.throws(()=>core.buildRedstoneLayout(chord(6000),options),{code:'RS_TOO_LONG'});
});

test('NBS 入口脉冲经附着方块反相，恢复波沿火把塔下传，音符与主线同步',()=>{
    for(const layers of [1,2,3,10,26,54]){
        const notes=Array.from({length:layers*4},()=>({tick:0,key:54,instrument:0}));
        const options={style:'nbs',simulateStart:true,includeTicks:true,msPerTick:100,notesPerRow:8};
        const {blocks,size}=core.buildRedstoneLayout(notes,options);
        const audio=core.buildRedstonePlayback(notes,options);
        const at=(x,y,z)=>blocks.find(b=>b.x===x&&b.y===y&&b.z===z);
        const pulse=(b,t)=>!!b.lit!==(t>=b.rsStart&&t<b.rsEnd);
        const input=at(0,size[1]-2,2),upper=at(0,size[1]-1,3);
        assert.equal(input.rsStart,0);assert.equal(upper.rsEnd,10);
        const torches=blocks.filter(b=>b.t==='torch').sort((a,b)=>a.rsStart-b.rsStart);
        assert.equal(torches.length,layers*2);
        for(const [i,torch] of torches.entries()){
            const [dx,dz]={south:[0,1],west:[-1,0],east:[1,0]}[torch.att];
            const support=at(torch.x+dx,torch.y,torch.z+dz);
            assert.equal(support.t,'solid');
            const source=at(support.x,support.y+1,support.z);
            assert.equal(source.t,'wire');
            assert.equal(torch.rsStart,i+1);
            for(const t of [0,1,2,9,10,11,i+1,i+10,i+11])assert.equal(pulse(torch,t),!pulse(source,t-1));
        }
        assert.equal(audio.startup,layers*2+Math.floor((layers+2)/28));
        assert.ok(blocks.filter(b=>b.t==='noteblock').every(b=>b.rsTick===audio.startup+1));
        assert.ok(audio.notes.every(n=>n.tick===audio.startup+1));
    }
});
