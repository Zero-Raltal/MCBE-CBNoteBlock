'use strict';
// 基岩版立式钢琴。以西侧为正面，面向琴键时 +Z 向右。所有指令均相对自身定位。
const PianoLayout=(()=>{
    const shell='minecraft:black_concrete',trim='minecraft:polished_blackstone',gold='minecraft:gold_block';
    const lift=26,width=232,height=124+lift,depth=64,bed=36+lift;
    const lever={x:5,y:bed-12,z:width/2-1};
    const ivory='minecraft:smooth_quartz',rim='minecraft:white_concrete',ebony='minecraft:black_terracotta';
    const front=5,shoulder=17,end=34,firstZ=12,whiteWidth=4;
    const blackNotes=new Set([1,3,6,8,10]);
    const keys=[];
    let z=firstZ;
    for(let midi=21;midi<=108;midi++){
        const black=blackNotes.has(midi%12);
        // z 是下一枚白键的左边界。黑键跨在接缝上，两边白键的后段各让出一格。
        const right=z+whiteWidth-1;
        const rects=black?[[shoulder,z-1,end,z]]:[
            [front,z,shoulder-1,right],
            [shoulder,z+Number(blackNotes.has((midi-1)%12)),end,right-Number(blackNotes.has((midi+1)%12))]
        ];
        // 材质矩形既用于搭建两个高度的键面，也用于抬键。前沿整排保持石英，侧边沿黑键缺口收窄。
        const faces=[];
        if(black)faces.push([...rects[0],ebony]);
        else for(const [x0,a,x1,b] of rects){
            const start=x0===front?front+1:x0;
            if(x0===front)faces.push([front,a,front,b,ivory]);
            if(b-a===1){faces.push([start,a,x1,b,rim]);continue;}
            faces.push([start,a,x1,a,rim],[start,b,x1,b,rim]);
            if(x1===end)faces.push([end,a+1,end,b-1,rim]);
            faces.push([start,a+1,x1===end?end-1:x1,b-1,ivory]);
        }
        keys.push({midi,black,rects,faces,y:bed+Number(black),block:black?ebony:ivory});
        if(!black)z+=whiteWidth;
    }
    function timeline(notes,octaveShift,songLength){
        const hits=new Map(),events=new Map();
        for(const n of notes){
            if(n.channel===9||PERCUSSION_INSTRUMENTS.includes(n.instrument))continue;
            // 内部 C4=48；MIDI C4=60。音域外仅折回显示的键位，发声指令不变。
            const midi=foldKeyIntoRange(Math.round(n.key+12+octaveShift*12+(n.pitch||0)/100),21,108);
            if(!hits.has(midi))hits.set(midi,new Set());
            hits.get(midi).add(n.tick);
        }
        const moves=[];
        for(const [midi,set] of hits){
            const times=[...set].sort((a,b)=>a-b),down=[],up=[];
            for(let i=0;i<times.length;i++){
                const tick=times[i],next=times[i+1]??Infinity;
                // 连打之间尽量留一刻弹起；每刻都有起音时保持按住，不能让旧的释放覆盖新音。
                const end=Math.min(tick+3,Math.max(tick+1,next-1),songLength);
                if(times[i-1]!==tick-1)down.push(tick+1);
                if(next!==tick+1)up.push(end+1);
                for(let t=tick;t<end;t++){
                    if(!events.has(t))events.set(t,[]);
                    events.get(t).push(midi);
                }
            }
            moves.push({key:keys[midi-21],down,up});
        }
        return {events,moves};
    }
    const rel=n=>n?'~'+n:'~';
    const point=(p,x,y,z)=>[x-p.x,y-p.y,z-p.z].map(rel).join(' ');
    // 单条 Bedrock NBT 字符串不能超过 65535 字节。按相邻区间分段，避免长曲撑爆单块。
    function selectors(name,ticks){
        const parts=[];
        for(let i=0;i<ticks.length;){
            const a=ticks[i++];let b=a;
            while(ticks[i]===b+1)b=ticks[i++];
            parts.push(a===b?String(a):a+'..'+b);
        }
        const out=[];
        for(let i=0;i<parts.length;i+=480){
            const segment=parts.slice(i,i+480);
            out.push(segment.length===1?`execute if entity @a[scores={${name}=${segment[0]}}]`:
                `execute as @a[scores={${name}=-1..}] unless entity @s[scores={${segment.map(v=>name+'=!'+v).join(',')}}]`);
        }
        return out;
    }
    function tooLarge(){throw Object.assign(new RangeError('Piano command capacity exceeded'),{code:'PIANO_LIMIT'});}
    function build({notes=[],octaveShift=0,songLength=1,commands,signText=''}){
        const {name,chainCmds}=commands;
        const {events,moves}=timeline(notes,octaveShift,songLength);
        const steps=[];
        function add(command){steps.push(command);}
        // 键盘中央的暗仓容纳开关、反相器、复位和常规播放链。超长链整体换到琴背，仍从中央开始。
        const rows=32,cols=24;
        let origin;
        const power=(p,on)=>`setblock ${point(p,origin.x,origin.y-1,origin.z)} minecraft:${on?'redstone_block':'air'}`;
        const reset=commands.resetCmd||`scoreboard players set @a ${name} 0`;
        const start=[`scoreboard objectives add ${name} dummy`,reset,p=>power(p,true)];
        const stop=[p=>power(p,false),reset];
        add(commands.cycleCmd||`scoreboard players add @a ${name} 1`);
        // 复用原有指令音乐的 playsound、力度、音高和循环语义。回跳必须放在所有复位指令之后。
        let loop;
        for(const cmd of chainCmds){
            if(cmd.isLoop){loop=cmd;continue;}
            if(cmd.cmd.length>65000)tooLarge();
            add(cmd.cmd);
        }
        // 按下时只清掉顶面，露出同样花纹的键芯；恢复时按材质分区写回，绝不覆盖相邻键槽。
        const fill=(p,[x0,z0,x1,z1,block],y)=>`fill ${point(p,x0,y,z0)} ${point(p,x1,y,z1)} ${block}`;
        for(const {key:k,down,up} of moves){
            for(const prefix of selectors(name,down))for(const rect of k.rects)
                add(p=>`${prefix} run ${fill(p,[...rect,'minecraft:air'],k.y+1)}`);
            for(const face of k.faces)stop.push(p=>fill(p,face,k.y+1));
            for(const prefix of selectors(name,up))for(const face of k.faces)
                add(p=>`${prefix} run ${fill(p,face,k.y+1)}`);
        }
        if(loop)add(loop.cmd);
        else add(p=>`execute if entity @a[scores={${name}=${songLength+1}..}] run ${power(p,false)}`);
        if(steps.length>65536||stop.length>26*18)tooLarge();
        origin=steps.length<=rows*cols*4?{x:9,y:lever.y-5,z:100}:{x:37,y:2,z:100};
        const blocks=[],occupied=new Int32Array(width*height*depth);
        function put(b){
            const key=(b.x*height+b.y)*width+b.z;
            const entry=occupied[key];
            if(entry)blocks[entry-1]=b;
            else occupied[key]=blocks.push(b);
        }
        function fixedBox(x0,y0,z0,x1,y1,z1,block=shell,pianoKey){
            for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++)for(let z=z0;z<=z1;z++)
                put(pianoKey==null?{x,y,z,t:'solid',block}:{x,y,z,t:'solid',block,pianoKey});
        }
        // 在琴腿直段插入高度。跨越直段的琴腿、背板和侧框同步延长，琴顶线脚与脚轮不变形。
        const raised=y=>y>=18?y+lift:y;
        const box=(x0,y0,z0,x1,y1,z1,block)=>fixedBox(x0,raised(y0),z0,x1,raised(y1),z1,block);
        const tile='minecraft:deepslate_tiles',brick='minecraft:polished_blackstone_bricks';
        const inlay='minecraft:gilded_blackstone',carved='minecraft:chiseled_polished_blackstone';
        const back=depth-1,last=width-1;
        function mirror(x0,y0,z0,x1,y1,z1,block=shell){
            box(x0,y0,z0,x1,y1,z1,block);box(x0,y0,last-z1,x1,y1,last-z0,block);
        }
        // 完整背板、内框和侧墙。琴背加纵向肋条和横梁，外板与命令区保持间隙。
        box(35,0,2,61,0,229);box(35,1,2,35,120,229);box(61,1,2,61,120,229);
        mirror(35,0,2,61,120,2);
        for(const y of [4,32,72,115])box(62,y,3,62,y+2,228,brick);
        for(const n of [6,38,70,102,129,161,193,225])box(62,4,n-1,62,117,n+1,trim);
        // 琴顶边沿作三道出挑线脚。顶面用两块下沉的平板和细长铰链分开。
        box(34,120,2,62,120,229,brick);box(32,121,1,62,121,230,trim);
        box(30,122,0,back,122,last);box(30,123,0,back,123,last);
        for(const x of [32,44,61])box(x,123,2,x,123,229,trim);
        mirror(32,123,2,61,123,2,trim);mirror(33,123,4,60,123,4,brick);
        for(const n of [12,56,102])mirror(44,123,n,44,123,n+5,gold);
        box(33,118,3,34,119,228);box(33,117,4,34,117,227,trim);
        // 脚轮、侧柱、渐收的前腿和立体侧颊，金线只用于箍环及转角。
        mirror(3,2,3,38,5,10);mirror(4,0,4,9,1,9,trim);mirror(32,0,4,37,1,9,trim);
        mirror(4,6,3,12,8,10,brick);mirror(5,9,4,11,26,9);mirror(4,27,3,12,29,10,trim);
        mirror(4,30,2,17,32,11);mirror(4,9,3,11,9,10,gold);mirror(4,26,3,11,26,10,inlay);
        mirror(4,11,5,4,24,5,trim);mirror(4,11,8,4,24,8,trim);
        mirror(3,36,2,34,39,11);mirror(8,40,2,34,40,11);mirror(17,41,2,34,41,11,trim);
        mirror(27,42,2,34,43,11);mirror(33,0,1,61,5,9);mirror(33,6,1,37,119,6);
        mirror(32,43,2,34,116,9);mirror(31,46,4,31,113,5,trim);
        for(const y of [44,114]){mirror(31,y,3,31,y+1,8,inlay);mirror(30,y,5,30,y+1,6,gold);}
        // 左右琴壁采用砖面、浅浮雕长框和四角雕纹，远看仍然是黑色钢琴。
        mirror(38,7,2,59,116,2,brick);mirror(39,10,1,58,113,1);
        for(const x of [39,58])mirror(x,10,0,x,113,0,trim);
        for(const y of [10,36,113])mirror(39,y,0,58,y,0,trim);
        for(const x of [41,55])for(const y of [12,39,109])mirror(x,y,0,x+1,y+1,0,carved);
        // 下柜、键盘托梁和红毡。板槽密封，底板和键芯均与上面一层直接接触。
        box(35,2,11,35,28,220,tile);box(34,5,12,34,27,219);
        for(const y of [5,27])box(33,y,12,33,y,219,trim);
        for(const n of [12,93,138,219])box(33,6,n,33,26,n,trim);
        box(3,30,2,35,31,229,trim);box(3,32,2,35,35,229);
        fixedBox(3,bed,firstZ,4,bed,width-firstZ-1,trim);box(3,33,12,3,33,219,brick);
        fixedBox(35,bed+2,firstZ,35,bed+2,width-firstZ-1,'minecraft:red_wool');
        for(const k of keys)for(const [x0,z0,x1,z1,block] of k.faces){
            if(k.black)fixedBox(x0,bed,z0,x1,bed,z1);
            fixedBox(x0,k.y,z0,x1,k.y+1,z1,block,k.midi);
        }
        // 上柜双层嵌板：暗纹砖芯、回纹边、阶梯斜角、鎏金菱花与竖向凹槽。
        box(32,44,9,34,46,222);box(32,47,10,34,47,221,trim);
        for(const n of [16,47,78,105])mirror(31,45,n,31,45,n+5,gold);
        box(34,49,10,34,115,221,brick);box(33,51,12,33,113,219);
        for(const y of [51,113])box(32,y,12,32,y,219,trim);
        mirror(32,52,12,32,112,12,trim);
        mirror(32,55,16,32,109,61,tile);mirror(31,57,18,31,107,59);
        for(const y of [56,108])mirror(30,y,23,31,y,54,trim);
        for(const n of [17,60])mirror(30,62,n,31,102,n,trim);
        for(let i=0;i<=5;i++)for(const y of [56+i,108-i]){
            mirror(30,y,23-i,31,y,23-i,trim);mirror(30,y,54+i,31,y,54+i,trim);
        }
        for(const n of [20,56])for(const y of [59,104])mirror(30,y,n,30,y+1,n+1,carved);
        for(const n of [27,31,46,50])mirror(30,66,n,30,98,n,trim);
        for(let i=-10;i<=10;i++){
            const r=Math.floor((10-Math.abs(i))*.6);
            mirror(30,82+i,38-r,30,82+i,39+r,trim);
            mirror(29,82+i,38-r,29,82+i,38-r,inlay);mirror(29,82+i,39+r,29,82+i,39+r,inlay);
        }
        mirror(29,80,38,29,84,39,gold);
        // 谱架和金色竖琴徽，琴弦、横梁、卷头均由实方块组成。
        box(31,59,67,32,103,164,trim);box(30,61,69,30,101,162);
        box(26,57,64,33,59,167);box(25,59,64,25,60,167,trim);
        for(const n of [73,158])box(29,65,n,29,97,n,brick);
        for(const y of [64,98])box(29,y,76,29,y,155,trim);
        mirror(29,80,79,29,80,97,inlay);mirror(29,79,97,29,81,98,gold);
        for(const n of [109,112,115,118,121])box(29,73,n,29,88,n,gold);
        for(let i=0;i<7;i++){
            mirror(29,72+i,109-i,29,73+i,110-i,gold);
            mirror(29,89+Math.floor(i/2),109-i,29,90+Math.floor(i/2),110-i,gold);
        }
        mirror(29,78,103,29,93,104,gold);mirror(29,92,102,29,94,106,gold);
        box(29,88,111,29,89,120,gold);box(29,72,110,29,73,121,gold);
        box(29,69,106,29,70,125,gold);box(29,71,111,29,71,120,gold);
        // 三踏板和转轴。控制器离开踏板座，改装在键盘正下方。
        box(2,0,99,35,8,132);box(2,9,100,34,9,131,trim);box(2,10,101,34,10,130);
        box(1,3,108,1,5,123,trim);box(1,1,108,1,1,123,trim);
        for(const n of [102,128])box(1,1,n,1,7,n+1,brick);
        for(const n of [108,123])box(1,2,n,1,2,n,gold);
        box(23,11,103,26,12,128,brick);
        for(const n of [105,114,123]){
            box(8,11,n,22,11,n+3,gold);box(7,11,n+1,7,11,n+2,gold);
            box(18,12,n,22,12,n+3,gold);box(22,13,n,24,13,n+3,trim);
        }
        // 控制仓位于托梁之下，前方的小平台让玩家可直接够到开关。装饰和底板不侵入命令区。
        const controlY=lever.y;
        fixedBox(6,controlY-7,96,34,controlY-7,135,trim);
        fixedBox(6,controlY-6,96,6,controlY+5,135);
        for(const n of [96,135])fixedBox(6,controlY-6,n,34,controlY+5,n);
        for(const n of [98,132])fixedBox(5,controlY-5,n,5,controlY+4,n+1,trim);
        fixedBox(5,controlY+1,104,5,controlY+3,132);
        fixedBox(0,controlY-2,106,5,controlY-2,125,trim);
        fixedBox(1,controlY-3,107,5,controlY-3,124);
        for(const n of [106,125])fixedBox(5,controlY-1,n,5,controlY+3,n,inlay);
        for(const n of [5,222])fixedBox(4,26,n,4,27,n+4,trim);
        put({...lever,t:'lever',facing:'west',open:false});
        put({...lever,z:lever.z+2,t:'sign',wallFacing:'west',text:signText});
        put({...lever,x:lever.x+1,y:lever.y+1,t:'torch',att:'top',lit:true});
        const facing=(a,b)=>b.y>a.y?1:b.z>a.z?3:b.z<a.z?2:b.x>a.x?5:4;
        let count=0;
        function chain(list,root,position){
            for(let i=0;i<list.length;i++){
                const p=position(i),entry=list[i];
                put({...p,t:i?'chain':root,index:count++,command:typeof entry==='function'?entry(p):entry,
                    auto:i?1:0,facing:facing(p,position(i+1))});
            }
        }
        chain(start,'impulse',i=>({x:lever.x+2+i,y:lever.y,z:lever.z}));
        chain(stop,'impulse',i=>{const row=Math.floor(i/26);return {x:lever.x+1+(row%2?25-i%26:i%26),y:lever.y+2,z:lever.z+row};});
        function pos(i){
            const layer=Math.floor(i/(cols*rows)),line=Math.floor(i/cols)%rows,col=i%cols;
            return {x:origin.x+(line%2?cols-1-col:col),y:origin.y+layer,z:origin.z+(layer%2?rows-1-line:line)};
        }
        chain(steps,'repeat',pos);
        // 最后才补光。只填尚未放置方块的空位，永久保留红石块插槽、键程和玩家操作区。
        function light(x,y,z){
            if(occupied[(x*height+y)*width+z])return;
            if(x===origin.x&&y===origin.y-1&&z===origin.z)return;
            if(x>=front&&x<=end&&y>=bed&&y<=bed+2)return;
            if(x<=lever.x&&Math.abs(z-lever.z)<=3&&Math.abs(y-controlY)<=2)return;
            put({x,y,z,t:'light',block:'minecraft:light_block_15'});
        }
        for(let n=13;n<224;n+=10){
            for(const x of [8,19,30]){
                light(x,bed-8,n);light(x,bed-17,n);light(x,bed-28,n);
                light(x,bed-39,n);light(x,bed-50,n);light(x,4,n);
            }
            light(3,bed-9,n);
        }
        for(let y=5;y<height-3;y+=10)for(let n=7;n<230;n+=10)
            for(const x of [39,48,57])light(x,y,n);
        for(const x of [10,20,30])for(const n of [100,110,120,130])light(x,controlY+4,n);
        for(const n of [108,123])light(4,controlY+2,n);
        return {piano:true,name,size:[depth,height,width],blocks,keys,events,songLength,spawn:{x:2,y:controlY-1,z:lever.z},commandCount:count};
    }
    return {build,keys};
})();
