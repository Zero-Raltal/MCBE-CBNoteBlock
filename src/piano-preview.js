'use strict';
// 琴身、命令方块和控制件沿用 Studio 几何；琴键仍逐格拾取、碰撞和贴图。
const pianoColors={
    black_concrete:0x17191f,polished_blackstone:0x393541,smooth_quartz:0xfffaf2,white_concrete:0xcfd4da,
    deepslate_tiles:0x242731,polished_blackstone_bricks:0x2d2b35,
    gilded_blackstone:0x84603a,chiseled_polished_blackstone:0x494451,
    black_terracotta:0x251813,gold_block:0xf6c549,red_wool:0xb42331
};
function pianoSceneGeometry(layout,maxY,supports,separation=0){
    // 仅重排预览副本，让每个键对应连续的实例段。隐藏支撑不应隐藏键盘。
    const blocks=[],groups=new Map(),directions=['down','up','north','south','west','east'];
    // 不提交完全包裹的静态实心块；切层重新计算可见面，爆炸图仍保留原始方块。
    const [,sy,sz]=layout.size,stride=(sy+2)*(sz+2),row=sz+2;
    const cell=b=>(b.x+1)*stride+(b.y+1)*row+b.z+1;
    const solid=supports&&!separation?new Uint8Array((layout.size[0]+2)*stride):null;
    if(solid)for(const b of layout.blocks)if(b.y<=maxY&&b.t==='solid'&&b.pianoKey==null)solid[cell(b)]=1;
    for(const b of layout.blocks){
        if(b.y>maxY||b.t==='light')continue;
        if(solid){
            const i=cell(b);
            if(solid[i]&&solid[i-1]&&solid[i+1]&&solid[i-row]&&solid[i+row]&&solid[i-stride]&&solid[i+stride])continue;
        }
        if(b.pianoKey==null){
            if(!supports&&b.t==='solid')continue;
            // 导出布局使用基岩方向编号，通用场景需要方向名称。
            blocks.push(typeof b.facing==='number'?{...b,facing:directions[b.facing]}:b);
        }else{
            if(!groups.has(b.pianoKey))groups.set(b.pianoKey,[]);
            groups.get(b.pianoKey).push(b);
        }
    }
    const edges=new Map();
    for(const parts of groups.values()){
        const cells=new Set(parts.map(b=>(b.x*layout.size[1]+b.y)*layout.size[2]+b.z));
        for(const b of parts){
            const id=(b.x*layout.size[1]+b.y)*layout.size[2]+b.z;
            edges.set(b,(cells.has(id-1)?0:1)|(cells.has(id+1)?0:2));
            blocks.push(b);
        }
    }
    const geo=sceneGeometry({blocks,size:layout.size},maxY,true,separation);
    const piano=geo.piano=new Map();
    for(const box of geo.boxes){
        const b=geo.blocks[box.index];
        if(b.t==='lever'&&box.material!==surface.handle)geo.pianoLever=box;
        if(b.t!=='solid')continue;
        box.c=pianoColors[b.block?.replace(/^minecraft:/,'')]??box.c;
        if(b.pianoKey==null)continue;
        let key=piano.get(b.pianoKey);
        if(!key){
            key={first:box.index,parts:[],down:false,x0:b.x,x1:b.x+1,y:box.cy,z0:b.z,z1:b.z+1};
            piano.set(b.pianoKey,key);
        }
        key.parts.push(box);
        key.x0=Math.min(key.x0,b.x);key.x1=Math.max(key.x1,b.x+1);
        key.z0=Math.min(key.z0,b.z);key.z1=Math.max(key.z1,b.z+1);
        key.y=Math.max(key.y,box.cy);
        box.restY=box.cy;
        box.material=pianoKeySurface;box.rotation=edges.get(b);
    }
    // 同一组白键和黑键共用固定的前后、上下取景中心，避免每次切换黑白键都跳动。
    const keys=[...piano.values()];
    if(keys.length){
        const x0=Math.min(...keys.map(k=>k.x0)),x1=Math.max(...keys.map(k=>k.x1));
        const y0=Math.min(...keys.map(k=>k.y)),y1=Math.max(...keys.map(k=>k.y));
        geo.keyboard={x:(x0+x1)/2,y:(y0+y1)/2,depth:x1-x0,height:y1-y0+3};
    }
    for(const [tick,notes] of layout.events){
        const ids=[];
        for(const midi of notes){
            const key=piano.get(midi);
            if(key){
                ids.push(key.first);
                if(key.tick==null||tick<key.tick)key.tick=tick;
            }
        }
        if(ids.length)geo.ticks.set(tick,ids);
    }
    return geo;
}
// active 只含每键首方块的编号。拾取与 Canvas 用实际坐标，WebGL 从静态原位按高亮字节位移。
function setPianoKeys(geo,previous,next){
    function move(id,down){
        const key=geo.piano.get(geo.blocks[id].pianoKey);
        key.down=down;
        for(const box of key.parts)box.cy=box.restY-Number(down);
    }
    for(const id of previous)if(!next.has(id))move(id,false);
    for(const id of next)if(!previous.has(id))move(id,true);
}
