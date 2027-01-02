'use strict';
// 相机、第一人称物理、透视投影与射线拾取。
const dot3=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
function cameraAxes({yaw,pitch}){
    const sa=Math.sin(yaw),ca=Math.cos(yaw),sp=Math.sin(pitch),cp=Math.cos(pitch);
    return {right:[ca,0,-sa],up:[-sa*sp,cp,-ca*sp],normal:[sa*cp,sp,ca*cp]};
}
// 透视和漫游使用同一个针孔投影。眼前一格为成像平面，屏幕中心不随相机移动。
function perspectiveFrame(axes,eye,width,height,rect,scale,far,near){
    const {right,up,normal}=axes,center=eye.map((v,i)=>v-normal[i]);
    const ox=rect.x,oy=rect.y;
    function project(x,y,z){
        const rel=[x-eye[0],y-eye[1],z-eye[2]];
        const k=-dot3(rel,normal),m=scale/(k||1e-9);
        return [ox+dot3(rel,right)*m,oy-dot3(rel,up)*m,1-k];
    }
    return {...axes,eye,center,width,height,scale,invDistance:1,ox,oy,rect,project,radius:far,near,far};
}
function cameraFrame(cam,bounds,width,height,rect){
    const axes=cameraAxes(cam),{right,up,normal}=axes;
    const half=bounds.max.map((v,i)=>(v-bounds.min[i])/2);
    const center=bounds.min.map((v,i)=>v+half[i]);
    const radius=Math.max(1,Math.hypot(...half));
    if(cam.perspective){
        const focal=Math.min(rect.w*1.12,rect.h*1.05);
        if(!cam.pivot){
            // 逐个角点求容纳整个包围盒的最小后退距离，不靠缩放成像平面适配。
            cam.pivot=center;
            cam.distance=Math.max(1.5,focal/150);
            for(let i=0;i<8;i++){
                const p=half.map((v,j)=>i&(1<<j)?v:-v);
                const offset=Math.max(Math.abs(dot3(p,right))/rect.w,Math.abs(dot3(p,up))/rect.h);
                cam.distance=Math.max(cam.distance,dot3(p,normal)+Math.max(.5,2*focal*offset));
            }
        }
        cam.maxDistance=Math.max(80,radius*40);
        const eye=cam.pivot.map((v,i)=>v+normal[i]*cam.distance);
        const depth=dot3(eye,normal)-dot3(center,normal);
        const near=Math.max(.045,(depth-radius)*.4),far=Math.max(96,depth+radius*3+4);
        cam.fit=focal/cam.distance;
        return perspectiveFrame(axes,eye,width,height,rect,focal,far,near);
    }
    if(!cam.fit){
        const extent=axis=>half.reduce((sum,v,i)=>sum+v*Math.abs(axis[i]),0);
        cam.fit=Math.min(rect.w/Math.max(1,2*extent(right)),rect.h/Math.max(1,2*extent(up)),150);
    }
    // 正交相机移动后围绕新观察点转动；放宽深度范围，避免沿法线平移时误裁模型。
    const origin=cam.pivot||center;
    const depthOffset=Math.abs(dot3(origin,normal)-dot3(center,normal));
    const scale=cam.fit*cam.zoom,ox=rect.x+cam.panX,oy=rect.y+cam.panY;
    const project=(x,y,z)=>{
        const rel=[x-origin[0],y-origin[1],z-origin[2]];
        return [ox+dot3(rel,right)*scale,oy-dot3(rel,up)*scale,dot3(rel,normal)];
    };
    return {width,height,right,up,normal,center:origin,invDistance:0,scale,ox,oy,radius:radius+depthOffset,project,rect};
}
// 第一人称共用正交预览的场景和材质，成像平面位于眼前一格。
function createWalker(geo){
    // 空间索引只在进入漫游时创建；移动只检查脚下和周围一圈格子。
    const columns=new Map(),stride=Math.ceil(geo.max[2]-geo.min[2])+64;
    const cell=(x,z)=>x*stride+z;
    let target;
    for(const b of geo.boxes){
        const block=geo.blocks[b.index];
        if(block.t==='button'||block.t==='lever'&&b.material!==surface.handle){target=b;continue;}
        if(b.w<.9||b.d<.9||b.h<.1)continue;
        const key=cell(Math.floor(b.cx),Math.floor(b.cz));
        let col=columns.get(key);
        if(!col)columns.set(key,col=[]);
        col.push(b);
    }
    target??=geo.boxes[0];
    const tx=target.cx,ty=target.cy,tz=target.cz;
    const west=geo.blocks[target.index].t==='lever';
    const nearbyBoxes=geo.boxes.filter(b=>Math.abs(b.cx-tx)<5&&Math.abs(b.cz-tz)<5);
    const radius=.28,height=1.8;
    const player={x:tx,y:0,z:tz,yaw:0,pitch:0,vy:0,grounded:true,flying:false};
    let grace=0,buffer=0;
    function jump(){
        if(player.flying)return;
        if(!player.grounded&&grace<=0){buffer=.14;return;}
        buffer=grace=0;
        player.vy=8.05;player.grounded=false;
    }
    function fly(on){
        player.flying=on;player.vy=0;player.grounded=false;
        buffer=grace=0;
    }
    function nearby(x,z,visit){
        for(let i=Math.floor(x-radius);i<=Math.floor(x+radius);i++){
            for(let j=Math.floor(z-radius);j<=Math.floor(z+radius);j++){
                const col=columns.get(cell(i,j));
                if(col)for(const b of col)visit(b.cy-b.h/2,b.cy+b.h/2);
            }
        }
    }
    function fits(x,y,z){
        let free=true;
        nearby(x,z,(lo,hi)=>{if(y+height>lo+.0001&&y<hi-.0001)free=false;});
        return free;
    }
    function reset(){
        fly(false);
        // 从开关前方进入，若被其他线路占用则换方向寻找能站立的位置。
        let best=Infinity;
        for(let i=0;i<(west?12:36);i++){
            const n=i%12,distance=i<12?3:i<24?2:1.5;
            const a=(west?-.5:-1)*Math.PI+(n%2?-1:1)*Math.ceil(n/2)*Math.PI/6;
            const x=tx+Math.sin(a)*distance,z=tz+Math.cos(a)*distance;
            let y=0;
            nearby(x,z,(_,hi)=>{y=Math.max(y,hi);});
            const pitch=Math.atan2(y+1.62-ty,distance);
            const score=n*.045+Math.abs(ty-y-(west ? .6 : 0))+(3-distance)*.26;
            if(score>=best)continue;
            const candidate={x,y,z,yaw:a,pitch,vy:0,grounded:true};
            const view=walkFrame(candidate,2,2,{x:1,y:1,w:2,h:2},geo);
            const visible=pickBlock(view,nearbyBoxes,1,1)===target.index;
            const rank=score+(visible?0:10);
            if(rank<best){best=rank;Object.assign(player,candidate);}
            if(visible&&west)break;
        }
    }
    function slide(x,z){
        if(x<geo.min[0]-16||x>geo.max[0]+16||z<geo.min[2]-16||z>geo.max[2]+16)return;
        let step=player.y;
        nearby(x,z,(lo,hi)=>{
            if(lo<player.y+height-.0001&&hi>step)step=hi;
        });
        if(step>player.y+.0001&&(!player.grounded||step>player.y+.55||!fits(x,step,z)))return;
        player.x=x;player.z=z;player.y=step;
    }
    function advance(dt,side,forward,run,vertical=0){
        const length=Math.max(1,Math.hypot(side,forward));
        const speed=(player.flying?7:run?6.3:4.3)/length,sa=Math.sin(player.yaw),ca=Math.cos(player.yaw);
        const vx=(ca*side-sa*forward)*speed,vz=(-sa*side-ca*forward)*speed;
        // 整帧均分，避免 60ms 拆分后只余浮点误差，误把高度未变当成撞顶。
        const steps=Math.max(1,Math.ceil(dt/.012)),h=dt/steps;
        for(let i=0;i<steps;i++){
            if(vx)slide(player.x+vx*h,player.z);
            if(vz)slide(player.x,player.z+vz*h);
            buffer=Math.max(0,buffer-h);
            grace=player.grounded ? .085 : Math.max(0,grace-h);
            player.vy=player.flying?vertical*5:Math.max(-30,player.vy-25*h);
            const y=player.y;
            let floor=0,ceiling=geo.max[1]+32;
            nearby(player.x,player.z,(lo,hi)=>{
                if(hi<=y+.0001)floor=Math.max(floor,hi);
                if(lo>=y+height-.0001)ceiling=Math.min(ceiling,lo-height);
            });
            const next=y+player.vy*h;
            player.grounded=!player.flying&&player.vy<0&&next<=floor;
            if(next<=floor||next>=ceiling)player.vy=0;
            player.y=clamp(next,floor,ceiling);
            if(player.grounded&&buffer>0)jump();
        }
    }
    reset();
    return Object.assign(player,{reset,advance,jump,fly});
}
function walkFrame(player,width,height,rect,bounds){
    const eye=[player.x,player.y+1.62,player.z],axes=cameraAxes(player);
    // 用当前视线方向上最远的包围盒角点确定远裁面，避免漫游时切断超过 96 格的结构。
    // 视线改变时只需三次投影，不扫描方块；近裁面和六格交互距离不变。
    let far=96;
    if(bounds){
        let depth=0;
        for(let i=0;i<3;i++){
            const n=axes.normal[i];
            depth+=(eye[i]-(n>=0?bounds.min[i]:bounds.max[i]))*n;
        }
        far=Math.max(far,depth+4);
    }
    const frame=perspectiveFrame(axes,eye,width,height,rect,Math.min(rect.w*.88,rect.h*.73),far,.045);
    frame.walk=true;
    return frame;
}
// 拉杆和墙上火把的局部竖轴在 XY 或 ZY 平面中旋转；拾取时使用逆变换。
function turnSceneVector(b,vector,inverse=false){
    const i=b.tiltZ?2:0,u=vector[i],v=vector[1],sin=inverse?-b.sin:b.sin;
    vector[i]=b.cos*u-sin*v;
    vector[1]=sin*u+b.cos*v;
    return vector;
}
// 反投影到视线，与实际几何包围盒求交。正交和透视共用，鼠标静止时无轮询。
function pickBlock(frame,boxes,x,y){
    const {right,up,normal,center,scale,ox,oy,invDistance}=frame;
    const offset=right.map((v,i)=>(v*(x-ox)+up[i]*(oy-y))/scale);
    const start=center.map((v,i)=>v+offset[i]);
    const inverse=normal.map((v,i)=>1/(v-invDistance*offset[i]||1e-12));
    let id=-1,nearest=frame.walk?1-6/Math.hypot(1,...offset):frame.eye?1-frame.far:-Infinity;
    const near=frame.eye?1-frame.near:Infinity;
    // 先求射线与整段的交点，避免鼠标每次悬停都遍历所有方块。
    for(const batch of sceneBatches(boxes)){
        const ax=(batch.x0-start[0])*inverse[0],bx=(batch.x1-start[0])*inverse[0];
        const ay=(batch.y0-start[1])*inverse[1],by=(batch.y1-start[1])*inverse[1];
        const az=(batch.z0-start[2])*inverse[2],bz=(batch.z1-start[2])*inverse[2];
        const exit=Math.min(Math.max(ax,bx),Math.max(ay,by),Math.max(az,bz),near);
        if(exit<=nearest||exit<Math.max(Math.min(ax,bx),Math.min(ay,by),Math.min(az,bz)))continue;
        for(let i=batch.start;i<batch.end;i++){
            const b=boxes[i];
            let dx=b.cx-start[0],dy=b.cy-start[1],dz=b.cz-start[2];
            let ix=inverse[0],iy=inverse[1],iz=inverse[2];
            if(b.cos!=null){
                [dx,dy,dz]=turnSceneVector(b,[dx,dy,dz],true);
                const dir=turnSceneVector(b,[1/ix,1/iy,1/iz],true);
                ix=1/(dir[0]||1e-12);iy=1/(dir[1]||1e-12);iz=1/(dir[2]||1e-12);
            }
            const a=dx*ix,c=dy*iy,e=dz*iz;
            const w=Math.abs(b.w*ix)*.5,h=Math.abs(b.h*iy)*.5,d=Math.abs(b.d*iz)*.5;
            const hi=Math.min(a+w,c+h,e+d);
            if(hi<=near&&hi>=Math.max(a-w,c-h,e-d)&&hi>nearest){nearest=hi;id=b.index;}
        }
    }
    return id;
}
