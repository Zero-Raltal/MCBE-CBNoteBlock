'use strict';
// 远景代理只进入绘制缓冲。原始几何仍供拾取、漫游碰撞、分层和播放索引使用。
function createSceneLOD(boxes,blocks){
    const proxies=[],batches=sceneBatches(boxes),ranges=new Map();
    const axes=[['cx','w'],['cy','h'],['cz','d']];
    function mergeRun(b,start){
        const a=proxies.at(-1);
        if(proxies.length<=start||a.material!==b.material||a.c!==b.c)return false;
        // 只沿一条轴合并贴合的完整立方体，不能跨越空格、转角或展开层。
        for(const [axis,size] of axes){
            if(a[axis]===b[axis])continue;
            if(a.w*a.h*a.d!==a[size]||a[size]>=16||Math.abs(a[axis]-b[axis])!==(a[size]+1)/2)return false;
            if(axis!=='cx'&&a.cx!==b.cx||axis!=='cy'&&a.cy!==b.cy||axis!=='cz'&&a.cz!==b.cz)return false;
            const merged=a[size]===1?{...a}:a;
            merged[axis]+=.5*Math.sign(b[axis]-a[axis]);merged[size]++;
            proxies[proxies.length-1]=merged;return true;
        }
        return false;
    }
    function simplify(start,end){
        const offset=proxies.length;
        for(let i=start;i<end;){
            const b=boxes[i],type=blocks[b.index].t;
            let next=i+1;
            while(next<end&&boxes[next].index===b.index)next++;
            // 动态键位必须一直使用可独立位移的原始实例，不能并入远景琴身。
            if(type==='lever'||type==='button'||type==='sign'||b.restY!=null){
                proxies.length=offset;return;
            }
            if(type==='repeater'){
                // 档位、朝向和顶面仍由底座携带，省去亚像素的火把和走线。
                proxies.push(b);
            }else if(type==='wire'){
                // 横、纵分开保留，避免把折角的空白填成一整块。
                let x0=b.cx,x1=b.cx,z0=b.cz,z1=b.cz;
                const center=boxes[next-1];
                for(let j=i;j<next;j++){
                    const part=boxes[j];
                    if(part.h>=1){proxies.push(part);continue;}
                    x0=Math.min(x0,part.cx-part.w/2);x1=Math.max(x1,part.cx+part.w/2);
                    z0=Math.min(z0,part.cz-part.d/2);z1=Math.max(z1,part.cz+part.d/2);
                }
                if(x1-x0>.5)proxies.push({...center,cx:(x0+x1)/2,w:x1-x0});
                if(z1-z0>.5)proxies.push({...center,cz:(z0+z1)/2,d:z1-z0});
                if(x1-x0<=.5&&z1-z0<=.5)proxies.push(center);
            }else if(b.w===1&&b.h===1&&b.d===1&&(b.material===surface.solid||b.material===surface.command)){
                if(!mergeRun(b,offset))proxies.push(b);
            }else for(let j=i;j<next;j++)proxies.push(boxes[j]);
            i=next;
        }
        if(proxies.length-offset>=(end-start)*.9){proxies.length=offset;return;}
        ranges.set(start,{start:boxes.length+offset,end:boxes.length+proxies.length});
    }
    for(const b of batches)simplify(b.start,b.end);
    // 一次上传两套实例。相机移动只选取范围，不重建模型或重新上传材质。
    const instances=proxies.length?boxes.concat(proxies):boxes;
    let hot=new Set();
    let previous=null,revision=0;
    function update(active){
        if(!ranges.size||previous===active)return revision;
        previous=active;
        if(!hot.size&&!active.size)return revision;
        const next=new Set();
        for(const id of active){
            let lo=0,hi=batches.length;
            while(lo<hi){
                const mid=(lo+hi)>>>1;
                if(boxes[batches[mid].end-1].index<id)lo=mid+1;else hi=mid;
            }
            if(lo<batches.length&&ranges.has(batches[lo].start))next.add(batches[lo].start);
        }
        if(hot.size===next.size&&[...next].every(id=>hot.has(id)))return revision;
        hot=next;
        return ++revision;
    }
    function select(batch,f,density){
        const range=ranges.get(batch.start);
        if(!range||hot.has(batch.start))return batch;
        // 以最近角点估算最大投影，视线穿过批次时宁可保留细节。
        let depth=1;
        if(f.eye){
            const [x,y,z]=f.normal;
            depth=dot3(f.eye,f.normal)-x*(x>0?batch.x1:batch.x0)-y*(y>0?batch.y1:batch.y0)-z*(z>0?batch.z1:batch.z0);
        }
        const size=f.scale*density;
        if(size<depth*5.5)range.far=true;
        else if(size>depth*7)range.far=false;
        return range.far?range:batch;
    }
    return {instances,select,update,get revision(){return revision;}};
}
