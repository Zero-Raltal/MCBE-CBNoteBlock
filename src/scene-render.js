'use strict';
// 视锥剔除、WebGL 2 与 Canvas 2D 渲染。场景输入由 sceneGeometry 提供。
// 方块按电路顺序生成。保留原顺序和实例编号，分段缓存包围盒，仅提交与视窗相交的连续段。
const pianoKeySurface=11;
const sceneBatchCache=new WeakMap();
function sceneBatches(boxes){
    const existing=sceneBatchCache.get(boxes);
    if(existing)return existing;
    const step=128,batches=[];
    for(let start=0,end;start<boxes.length;start=end){
        end=Math.min(boxes.length,start+step);
        while(end<boxes.length&&boxes[end].index===boxes[end-1].index)end++;
        let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
        for(let i=start;i<end;i++){
            const b=boxes[i];
            // 长排地基换行时切段，避免一个包围盒跨过整张电路。
            if(i>start&&b.index!==boxes[i-1].index&&(b.cx<x0-16||b.cx>x1+16||b.cz<z0-16||b.cz>z1+16)){
                end=i;break;
            }
            if(b.material===surface.handle){
                x0=Math.min(x0,b.pivot[0]-.7);x1=Math.max(x1,b.pivot[0]+.1);
                y0=Math.min(y0,b.pivot[1]-.52);y1=Math.max(y1,b.pivot[1]+.52);
            }
            const hx=b.extents?.[0]??b.w/2,hy=b.extents?.[1]??b.h/2,hz=b.extents?.[2]??b.d/2;
            x0=Math.min(x0,b.cx-hx);x1=Math.max(x1,b.cx+hx);
            // 缓存包围盒覆盖按下和弹起两种位置（首次绘制可能已经在播放）。
            const y=b.restY??b.cy;
            y0=Math.min(y0,y-hy-(b.restY!=null?1:0));y1=Math.max(y1,y+hy);
            z0=Math.min(z0,b.cz-hz);z1=Math.max(z1,b.cz+hz);
        }
        batches.push({start,end,x0,x1,y0,y1,z0,z1});
    }
    sceneBatchCache.set(boxes,batches);
    return batches;
}
function makeViewBatches(boxes,lod){
    const batches=sceneBatches(boxes),last=[{},{}];
    return function visible(f,shadow,draw,margin=0,density=1){
        const cache=last[Number(shadow)];
        if(cache.frame===f&&cache.margin===margin&&cache.revision===lod?.revision&&cache.density===density){
            for(let i=0;i<cache.ranges.length;i+=2)draw(cache.ranges[i],cache.ranges[i+1]);
            return;
        }
        const ranges=cache.ranges=[];
        cache.frame=f;cache.margin=margin;cache.revision=lod?.revision;cache.density=density;
        const {right,up,normal,center,invDistance,scale,ox,oy,width,height,radius}=f;
        const pad=margin+2+1e-6*(radius*scale+Math.abs(ox)+Math.abs(oy));
        // 将四条屏幕边界反变换到世界空间，透视除法前做测试。阴影单独裁剪，保留画外投影。
        function plane(axis,sign,offset){
            const d=offset+pad,k=d*invDistance;
            const x=sign*scale*axis[0]-k*normal[0],y=sign*scale*axis[1]-k*normal[1],z=sign*scale*axis[2]-k*normal[2];
            const w=d-x*center[0]-y*center[1]-z*center[2];
            return shadow?{x,y:.37*x+.28*z,z,w:w-.01*y}:{x,y,z,w};
        }
        const planes=[plane(right,1,ox),plane(right,-1,width-ox),plane(up,-1,oy),plane(up,1,height-oy)];
        if(f.eye){
            const [x,y,z]=normal,d=dot3(f.eye,normal);
            const depth=(k,w)=>shadow?{x:x*k,y:(.37*x+.28*z)*k,z:z*k,w:w-.01*y*k}:{x:x*k,y:y*k,z:z*k,w};
            planes.push(depth(-1,d-f.near),depth(1,f.far-d));
        }
        // 分开收集原始与简化实例，避免远近交替时拆成大量微小的绘制调用。
        const distant=[];
        for(const b of batches){
            let outside=false;
            for(const {x,y,z,w} of planes){
                if(x*(x<0?b.x0:b.x1)+y*(y<0?b.y0:b.y1)+z*(z<0?b.z0:b.z1)+w<0){outside=true;break;}
            }
            if(!outside){
                const range=lod?lod.select(b,f,density):b;
                const list=range===b?ranges:distant;
                if(list.length&&list[list.length-1]===range.start)list[list.length-1]=range.end;
                else list.push(range.start,range.end);
            }
        }
        for(const n of distant)ranges.push(n);
        for(let i=0;i<ranges.length;i+=2)draw(ranges[i],ranges[i+1]);
    };
}
// 阈值按实际光栅像素计。字形本身约占半格，先过滤缩小的笔画，再渐隐。
const noteFade=[2,6],delayFade=[3,8];
// 按点击数复用透明字模，使用与贴图相同的顶面顶点和透视分片。
const noteTiles=[];
function noteTile(clicks){
    if(noteTiles[clicks])return noteTiles[clicks];
    const tile=document.createElement('canvas');
    tile.width=tile.height=80;
    const brush=tile.getContext('2d'),digits=String(clicks);
    for(const shift of [2,0]){
        brush.fillStyle=shift?'#000b':'#fffbea';
        for(let i=0;i<digits.length;i++){
            const mask=noteDigits[digits[i]],left=(digits.length===1?28:12)+32*i;
            for(let j=0;j<15;j++)if(mask&(1<<(14-j)))brush.fillRect(left+j%3*8+shift,20+Math.floor(j/3)*8+shift,8,8);
        }
    }
    return noteTiles[clicks]=tile;
}
const delayTiles=new Map();
function delayTile(value){
    if(!delayTiles.has(value)){
        const tile=document.createElement('canvas');
        tile.width=tile.height=160;
        const ctx=tile.getContext('2d'),mask=noteDigits[(value&3)+1];
        const [dx,,dz]=commandVectors[value>>2];
        ctx.fillStyle='#291714';
        const left=dx?20:65,top=dx?55:100;
        for(let j=0;j<15;j++)if(mask&(1<<(14-j)))ctx.fillRect(left+j%3*10,top+Math.floor(j/3)*10,10,10);
        // 字模整体逆时针旋转 90°，图中横轴对应 -Z，纵轴对应 +X。
        ctx.translate(dx?125:80,dx?80:35);
        ctx.transform(-dz,dx,-dx,-dz,0,0);
        arrowHeights.forEach((h,i)=>ctx.fillRect(i*10-35,-(h+.5)*8,10,(2*h+1)*8));
        delayTiles.set(value,tile);
    }
    return delayTiles.get(value);
}
const markerMips=new WeakMap();
function filteredMarker(tile,size){
    while(tile.width>Math.max(6,size*2)){
        if(!markerMips.has(tile)){
            const next=document.createElement('canvas');
            next.width=next.height=Math.ceil(tile.width/2);
            next.getContext('2d').drawImage(tile,0,0,next.width,next.height);
            markerMips.set(tile,next);
        }
        tile=markerMips.get(tile);
    }
    return tile;
}
function smoothRamp(size,low,high){
    const t=clamp((size-low)/(high-low),0,1);
    return t*t*(3-2*t);
}
function makeGLRenderer(gl){
    const overlays=overlayControls.map(id=>document.getElementById(id));
    const uniforms=`
        uniform vec3 uRight,uUp,uNormal,uCenter;
        uniform vec2 uViewport,uOffset;
        uniform float uScale,uPerspective,uRadius,uNear,uFar,uDensity;
        uniform bool uLight,uGrid,uGround;
    `;
    const shape=`
        const vec2 corners[6]=vec2[6](vec2(0,0),vec2(1,0),vec2(1,1),vec2(0,0),vec2(1,1),vec2(0,1));
    `;
    function shader(type,source){
        const s=gl.createShader(type);
        gl.shaderSource(s,'#version 300 es\nprecision highp float;\nprecision highp int;\n'+uniforms+source);
        gl.compileShader(s);
        if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));
        return s;
    }
    function program(vs,fs){
        const p=gl.createProgram();
        for(const s of [shader(gl.VERTEX_SHADER,vs),shader(gl.FRAGMENT_SHADER,fs)]){
            gl.attachShader(p,s);gl.deleteShader(s);
        }
        gl.linkProgram(p);
        if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));
        const u={};
        for(const name of ['Right','Up','Normal','Center','Viewport','Offset','Scale','Perspective','Radius','Grid','Light','Shadow','Ground','GrassSize','Near','Far','Density']){
            u[name]=gl.getUniformLocation(p,'u'+name);
        }
        return {p,u};
    }
    const floor=program(shape+`
        out vec2 pixel;
        void main(){
            vec2 uv=corners[gl_VertexID];
            pixel=uv*uViewport;
            gl_Position=vec4(uv*2.-1.,0.,1.);
        }`,`
        in vec2 pixel;
        uniform sampler2D uGrass;
        uniform float uGrassSize;
        out vec4 color;
        float grid(vec2 world,float stepSize){
            vec2 uv=world/stepSize,derivative=max(fwidth(uv),vec2(.0001));
            vec2 edge=abs(fract(uv-.5)-.5)/derivative;
            return (1.-smoothstep(.12,1.,min(edge.x,edge.y)))*(1.-smoothstep(.22,.65,max(derivative.x,derivative.y)));
        }
        void main(){
            vec2 pos=pixel-uOffset;
            vec3 plane=(pos.x*uRight+pos.y*uUp)/uScale;
            vec3 ray=uNormal-uPerspective*plane;
            float side=uPerspective>0.&&uCenter.y+uNormal.y<0.?-1.:1.;
            float depth=(-uCenter.y-plane.y)*side/max(ray.y*side,.001);
            vec2 ground=(uCenter+plane+ray*depth).xz;
            vec3 sky=vec3(.718,.808,.863);
            vec3 grass=uGround?texture(uGrass,ground/uGrassSize).rgb:sky;
            float visible=smoothstep(.015,.075,ray.y*side);
            vec3 bg=uGround?mix(sky,grass,visible):sky;
            float cell=exp2(max(0.,ceil(log2(9./uScale))));
            float lines=grid(ground,cell)*.54+grid(ground,cell*4.)*.46;
            if(uGrid)bg=mix(bg,vec3(.12,.16,.19),lines*.64*visible);
            color=vec4(bg,1.);
        }`);
    const model=program(shape+`
        layout(location=0) in vec3 restCenter;
        layout(location=1) in vec3 size;
        layout(location=2) in vec3 tint;
        layout(location=3) in vec2 props;
        layout(location=4) in float highlight;
        layout(location=5) in vec3 facesA;
        layout(location=6) in vec3 facesB;
        uniform bool uShadow;
        flat out vec3 normal,base,origin;
        flat out float material,rotation,lit,layer;
        out vec2 tex,packUV;
        void main(){
            vec3 center=restCenter;
            if(props.x==${pianoKeySurface}.)center.y-=highlight;
            int face=gl_VertexID/6;
            bool tilted=props.x==${surface.handle}.||props.x==${surface.torchXY}.||props.x==${surface.torchZY}.;
            bool tiltZ=props.x==${surface.torchZY}.;
            vec3 eye=uShadow?vec3(-.37,1.,-.28):uNormal+(uCenter-center)*uPerspective;
            mat2 tilt=mat2(1.);
            if(tilted){
                float ca=cos(props.y),sa=sin(props.y);
                tilt=mat2(ca,sa,-sa,ca);
                if(tiltZ)eye.zy=eye.zy*tilt;else eye.xy=eye.xy*tilt;
            }
            face=face*2+(eye[face]<0.?1:0);
            tex=corners[gl_VertexID%6];
            int code=int(face<3?facesA[face]:facesB[face-3]);
            layer=float(code/4-1);
            int turn=code%4;
            vec2 st=vec2(tex.x,1.-tex.y);
            packUV=turn==1?vec2(st.y,1.-st.x):turn==2?1.-st:turn==3?vec2(1.-st.y,st.x):st;
            vec2 uv=tex-.5;
            float s=face%2==0?1.:-1.;
            vec3 v;
            if(face<2){v=vec3(.5*s,uv.y,-uv.x*s);normal=vec3(s,0,0);}
            else if(face<4){v=vec3(uv.x,.5*s,-uv.y*s);normal=vec3(0,s,0);}
            else{v=vec3(uv.x*s,uv.y,.5*s);normal=vec3(0,0,s);}
            vec3 delta=v*size;
            if(tilted){
                if(tiltZ){delta.zy=tilt*delta.zy;normal.zy=tilt*normal.zy;}
                else{delta.xy=tilt*delta.xy;normal.xy=tilt*normal.xy;}
            }
            vec3 point=center+delta;
            if(uShadow){
                point.xz+=point.y*vec2(.37,.28);
                point.y=-.01;
            }
            base=tint;material=props.x;rotation=props.y;lit=highlight;origin=center;
            // 0/1 为普通高亮，2/3 只覆盖火把头的灭/亮颜色。
            if(highlight>1.){
                base=highlight==2.?vec3(.53,.15,.16):vec3(1.,.28,.27);lit=0.;
            }
            vec3 local=point-uCenter;
            float depth=dot(local,uNormal),k=1.-depth*uPerspective;
            vec2 pixel=vec2(dot(local,uRight),dot(local,uUp))*uScale;
            float z=uPerspective>0.?((uFar+uNear)*k-2.*uFar*uNear)/(uFar-uNear):-depth/(2.*uRadius);
            gl_Position=vec4((pixel+uOffset*k)*2./uViewport-k,z,k);
        }`,`
        in vec2 tex,packUV;
        flat in vec3 normal,base,origin;
        flat in float material,rotation,lit,layer;
        uniform bool uShadow;
        uniform highp sampler2DArray uTiles;
        out vec4 color;
        const vec3 directions[6]=vec3[6](${commandVectors.map(v=>'vec3('+v.join(',')+')').join(',')});
        uniform highp sampler2DArray uMarkers;
        uniform bvec3 uOverlays;
        // 斜看顶面时，单个屏幕像素在字模中覆盖的是细长区域。
        // 按短边选择清晰的 mip，沿长边取样，避免用被压缩的高度模糊整个数字。
        vec4 markerInk(vec3 uv,vec2 dx,vec2 dy){
            float x2=dot(dx,dx),y2=dot(dy,dy);
            vec2 axis=x2>y2?dx:dy;
            float major=sqrt(max(max(x2,y2),1e-10));
            float minor=abs(dx.x*dy.y-dx.y*dy.x)/major;
            float texels=float(textureSize(uMarkers,0).x);
            float width=max(1.,minor*texels*.65);
            float span=major*texels;
            float lod=log2(max(width,span*.14));
            if(span<=width*1.8)return textureLod(uMarkers,uv,lod);
            vec3 stepUV=vec3(axis,0.);
            if(span<=width*3.6){
                return .5*(textureLod(uMarkers,uv-stepUV*.21,lod)+textureLod(uMarkers,uv+stepUV*.21,lod));
            }
            return .25*(textureLod(uMarkers,uv-stepUV*.32,lod)+textureLod(uMarkers,uv-stepUV*.105,lod)
                       +textureLod(uMarkers,uv+stepUV*.105,lod)+textureLod(uMarkers,uv+stepUV*.32,lod));
        }
        float noise(vec2 p){
            vec3 v=fract(vec3(p.xyx)*vec3(.1031,.11369,.13787));
            v+=dot(v,v.yzx+19.19);
            return fract((v.x+v.y)*v.z);
        }
        void main(){
            vec2 p=tex-.5;
            float edge=max(abs(p.x),abs(p.y));
            if(uShadow){
                color=vec4(.08,.075,.047,uLight ? .34 : .51);
                return;
            }
            vec2 pixel=floor(tex*16.);
            float grain=noise(pixel+floor(origin.xz)*13.);
            float size=uScale*uDensity/max(.001,1.-uPerspective*dot(origin-uCenter,uNormal));
            float amount=clamp((size-6.)/18.,0.,1.);
            bool top=normal.y>.5;
            vec3 wood=vec3(.588,.337,.192);
            vec3 c=material==1.?wood:base;
            float ambient=mix(.94,1.,clamp(origin.y*.9,0.,1.));
            float sun=top?1.03:(abs(normal.x)>.5 ? .73 : .86);
            if(!uLight)sun=top?1.17:(abs(normal.x)>.5 ? .54 : .76);
            vec2 du=dFdx(packUV),dv=dFdy(packUV);
            vec2 mx=dFdx(tex.yx),my=dFdy(tex.yx);
            bool plain=size<5.5&&material!=4.&&material!=7.&&material!=8.;
            if(plain){
                if(material==3.)sun=1.;
            }else if(layer>=0.){
                vec4 pixelColor=textureGrad(uTiles,vec3(packUV,layer),du,dv);
                if(pixelColor.a<.25)discard;
                c=pixelColor.rgb;
            }else if(material==0.){
                float patchNoise=noise(floor(pixel*.25)+origin.xz);
                c*=.94+(grain-.45)*.16+patchNoise*.11;
                if(edge>.437)c*=.86;
                if(!top)c*=.88+.12*tex.y;
            }else if(material==1.){
                // 音符盒的铜制外框、深色网孔与琴键标记。
                float checker=mod(floor(pixel.x/2.)+floor(pixel.y/2.),2.);
                c*=.82+grain*.27;
                if(edge<.395)c=vec3(.37,.172,.09);
                if(edge<.355)c=vec3(.63,.367,.181);
                if(edge<.3125)c=mix(vec3(.271,.122,.063),vec3(.493,.25,.112),checker)+grain*.036;
                if(top&&edge<.3125){
                    c=mix(vec3(.40,.202,.09),vec3(.79,.432,.187),checker*.73+grain*.2);
                    if(abs(p.x)<.067&&abs(p.y)<.067)c=vec3(.31,.138,.08);
                }
                if(min(abs(p.x),abs(p.y))>.36&&edge<.433)c=vec3(.965,.684,.34);
            }else if(material==2.){
                c*=.95+grain*.1;
                if(edge<.39)c*=.5;
                if(edge<.34)c=mix(base,vec3(1.),.3);
                if(edge<.267){
                    c=base*.35;
                    vec3 dir=directions[int(rotation)];
                    vec3 u=abs(normal.y)>.5?vec3(1.,0.,0.):vec3(normal.z,0.,-normal.x);
                    vec2 along=vec2(dot(dir,u),dot(dir,cross(normal,u)));
                    float side=abs(dot(vec2(along.y,-along.x),p));
                    bool mark=side<.18&&abs(dot(along,p)+.87*side-.12)<.065;
                    float face=dot(normal,dir);
                    if(face>.5)mark=length(p)<.12;
                    if(face<-.5)mark=abs(length(p)-.14)<.036;
                    if(mark)c=vec3(.87,.98,1.);
                }
            }else if(material==3.){
                c=base*vec3(1.,.7,.83)+vec3(0.,.055,.04)*(1.-smoothstep(.18,.46,edge));
                sun=top?1.04:.77;
            }else if(material==4.){
                if(edge<.474&&abs(p.x+p.y-.24)>.02)discard;
                c=base;
            }else if(material==5.){
                c=top?base*1.27:base;
                sun=1.1;
            }else if(material==6.){
                c*=.99+grain*.035;
            }
            if(!plain&&layer<0.&&(material<3.||material==6.)){
                float seam=1.-.23*smoothstep(.45,.49,edge);
                float bevel=top?min(tex.x,1.-tex.y):1.-tex.y;
                c=mix(material==1.?wood:base,c,amount)*seam+amount*.052*(1.-smoothstep(0.,.044,bevel));
            }
            c=c*sun*ambient*vec3(1.,.989,.948)+vec3(.013,.01,.01);
            if(material==1.&&uOverlays.x){
                float relief=.64+.68*dot(c,vec3(.30,.59,.11));
                c=mix(c,base*relief*(top?1.:sun),.84);
            }
            if(lit>0.){
                if(material==3.)c=vec3(1.,.09,.035);
                else if(material==5.)c=vec3(1.,.37,.08);
                else if(material==6.)c=mix(c,vec3(1.,.21,.08),.22);
                else if(material==1.)c=edge>.41?vec3(.54,1.,1.):c*1.24+vec3(.01,.085,.085);
                else if(material!=0.)c=mix(c,vec3(.30,.95,1.),.56)+.18;
            }
            // 琴键沿 X 延伸，只在 Z 边界画缝。远景保留亚像素分隔，近景限制缝宽。
            if(material==${pianoKeySurface}.&&rotation>0.&&abs(normal.z)<.5){
                float z=abs(normal.y)>.5?tex.y:tex.x;
                float pixelWidth=abs(normal.y)>.5?abs(mx.x)+abs(my.x):abs(mx.y)+abs(my.y);
                float seam=max(.026,min(.19,pixelWidth*.55));
                // 低、高 Z 侧分别为 1 和 2。两格宽的白键中间不描缝，后半段按黑键槽收窄。
                float side=abs(normal.y)>.5?normal.y:normal.x;
                float edgeZ=side>0.?1.-z:z;
                float gap=min(rotation==2.?1.:edgeZ,rotation==1.?1.:1.-edgeZ);
                c=mix(vec3(.053,.055,.071),c,smoothstep(.0,seam*1.65,gap));
            }
            bool note=material==1.&&uOverlays.y;
            if(top&&(note||(material==6.&&uOverlays.z))){
                // origin 是实例中心；同一标记的所有片元共享透明度，不沿屏幕扫描线切字。
                vec2 range=note?vec2(${noteFade.join(',')}):vec2(${delayFade.join(',')});
                float opacity=smoothstep(range.x,range.y,size);
                if(opacity>0.){
                    float id=note?rotation:25.+rotation-8.;
                    vec4 ink=markerInk(vec3(tex.yx,id),mx,my);
                    c=c*(1.-ink.a*opacity)+ink.rgb*opacity;
                }
            }
            color=vec4(c,1.);
        }`);
    const shadowStencil=gl.getContextAttributes()?.stencil;
    const faceData=gl.createBuffer();
    let grass,dirt,floorTile;
    model.u.Overlays=gl.getUniformLocation(model.p,'uOverlays');
    gl.useProgram(model.p);gl.uniform1i(gl.getUniformLocation(model.p,'uTiles'),1);
    // 25 种点击数、四个水平方向各四种档位。预乘透明度后生成 mip，防止细笔画缩小后闪烁或出现黑边。
    gl.uniform1i(gl.getUniformLocation(model.p,'uMarkers'),2);
    const markerTexture=gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY,markerTexture);
    const markerSize=80,ink=new Uint8Array(markerSize*markerSize*4*41);
    for(let i=0;i<41;i++){
        const tile=i<25?noteTile(i):filteredMarker(delayTile(i-25+8),40);
        const rgba=tile.getContext('2d').getImageData(0,0,markerSize,markerSize).data;
        const base=i*markerSize*markerSize*4;
        for(let j=0;j<rgba.length;j+=4){
            const a=rgba[j+3]/255;
            for(let k=0;k<3;k++)ink[base+j+k]=rgba[j+k]*a;
            ink[base+j+3]=rgba[j+3];
        }
    }
    gl.texImage3D(gl.TEXTURE_2D_ARRAY,0,gl.RGBA8,markerSize,markerSize,41,0,gl.RGBA,gl.UNSIGNED_BYTE,ink);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    let tiles=null,floorSource,uploaded=false;
    const pixels=new WeakMap();
    function rgba(tile){
        if(!pixels.has(tile))pixels.set(tile,tile.getContext('2d').getImageData(0,0,tile.width,tile.height).data);
        return pixels.get(tile);
    }
    function samplePixels(target,mip){
        if(mip)gl.generateMipmap(target);
        gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,mip?gl.NEAREST_MIPMAP_LINEAR:gl.NEAREST);
        gl.texParameteri(target,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    }
    function uploadGround(pack,below){
        const ground=below?(pack?.dirt||(dirt??=makeDirtTile())):(pack?.grass||(grass??=makeGrassTile()));
        if(floorSource!==ground){
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D,floorTile??=gl.createTexture());
            gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,ground.width,ground.height,0,gl.RGBA,gl.UNSIGNED_BYTE,rgba(ground));
            samplePixels(gl.TEXTURE_2D,true);
            floorSource=ground;
        }
    }
    function uploadTiles(pack){
        // 移动端避免把多个 Canvas 直接拷入不同数组层。按本批面编号打包，整批成功后才切换。
        const target=gl.TEXTURE_2D_ARRAY,depth=pack?.tiles.length||1,size=pack?previewTileSize:1;
        const stride=size*size*4,bytes=new Uint8Array(stride*depth);
        pack?.tiles.forEach((image,i)=>bytes.set(rgba(image),i*stride));
        gl.activeTexture(gl.TEXTURE1);
        for(const mip of [true,false]){
            if(gl.isContextLost())break;
            const next=gl.createTexture();
            if(!next)break;
            gl.bindTexture(target,next);
            gl.texImage3D(target,0,gl.RGBA8,size,size,depth,0,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
            if(gl.getError()!==gl.NO_ERROR){gl.deleteTexture(next);continue;}
            samplePixels(target,mip);
            if(gl.getError()===gl.NO_ERROR){
                if(tiles)gl.deleteTexture(tiles);
                tiles=next;
                return true;
            }
            gl.deleteTexture(next);
        }
        // 两次都失败时禁用本批贴图编号，不让旧图层错配，也不阻断预览。
        gl.bindTexture(target,tiles);
        return false;
    }
    function bindFaces(boxes,blocks,pack,count){
        gl.bindBuffer(gl.ARRAY_BUFFER,faceData);
        if(!pack){
            gl.disableVertexAttribArray(5);gl.disableVertexAttribArray(6);
            gl.bufferData(gl.ARRAY_BUFFER,0,gl.STATIC_DRAW);
            return;
        }
        // 每个实例增加 6 个短整数，整套材质仍在同一次绘制中使用。
        const codes=new Uint16Array(count*6);
        if(pack.ids.size===0&&pack.details){
            for(const i of detailIndices.get(boxes))codes.set(pack.details.get(boxes[i]),i*6);
        }else boxes.forEach((box,i)=>{
            const faces=boxTextureFaces(pack,box,blocks[box.index]);
            if(faces)codes.set(faces,i*6);
        });
        gl.bufferData(gl.ARRAY_BUFFER,codes,gl.STATIC_DRAW);
        gl.enableVertexAttribArray(5);gl.enableVertexAttribArray(6);
    }
    const data=gl.createBuffer(),flags=gl.createBuffer(),stride=11;
    const instances=gl.createVertexArray();
    gl.bindVertexArray(instances);
    for(let i=0;i<7;i++){
        if(i<5)gl.enableVertexAttribArray(i);
        gl.vertexAttribDivisor(i,1);
    }
    // 每面复用四个角点。每个长方体只提交朝向相机（投影时朝向光源）的三面。
    const indices=[];
    for(let face=0;face<3;face++)for(const i of [0,1,2,0,2,5])indices.push(face*6+i);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint8Array(indices),gl.STATIC_DRAW);
    let cached=null,lastActive=null,lit,cachedPack,first,visible,lod,base=-1;
    const motion=new Float32Array(stride),poses=new Map();
    function pointAt(start){
        if(start===base)return;
        base=start;
        const offset=start*stride*4;
        gl.bindBuffer(gl.ARRAY_BUFFER,data);
        gl.vertexAttribPointer(0,3,gl.FLOAT,false,stride*4,offset);
        gl.vertexAttribPointer(1,3,gl.FLOAT,false,stride*4,offset+12);
        gl.vertexAttribPointer(2,3,gl.FLOAT,false,stride*4,offset+24);
        gl.vertexAttribPointer(3,2,gl.FLOAT,false,stride*4,offset+36);
        gl.bindBuffer(gl.ARRAY_BUFFER,flags);
        gl.vertexAttribPointer(4,1,gl.UNSIGNED_BYTE,false,1,start);
        if(cachedPack&&uploaded){
            gl.bindBuffer(gl.ARRAY_BUFFER,faceData);
            gl.vertexAttribPointer(5,3,gl.UNSIGNED_SHORT,false,12,start*12);
            gl.vertexAttribPointer(6,3,gl.UNSIGNED_SHORT,false,12,start*12+6);
        }
    }
    function submit(f,shadow){
        visible(f,shadow,(start,end)=>{
            pointAt(start);
            gl.drawElementsInstanced(gl.TRIANGLES,indices.length,gl.UNSIGNED_BYTE,0,end-start);
        },0,gl.drawingBufferWidth/f.width);
    }
    function use({p,u},f,light,grid,ground){
        gl.useProgram(p);
        gl.uniform2f(u.Viewport,f.width,f.height);
        gl.uniform1f(u.Density,gl.drawingBufferWidth/f.width);
        gl.uniform2f(u.Offset,f.ox,f.height-f.oy);
        gl.uniform3fv(u.Right,f.right);
        gl.uniform3fv(u.Up,f.up);
        gl.uniform3fv(u.Normal,f.normal);
        gl.uniform3fv(u.Center,f.center);
        gl.uniform1f(u.Scale,f.scale);gl.uniform1f(u.Perspective,f.invDistance);
        gl.uniform1f(u.Radius,f.radius);
        gl.uniform1f(u.Near,f.near??0);gl.uniform1f(u.Far,f.far??1);
        gl.uniform1i(u.Light,light);gl.uniform1i(u.Grid,grid);gl.uniform1i(u.Ground,ground);
    }
    return function render(f,{boxes,blocks,moving,piano},active,light,grid,ground,pack=null){
        pack=detailPack(boxes,blocks,pack);
        gl.bindVertexArray(instances);
        if(cachedPack!==pack){uploaded=uploadTiles(pack);base=-1;}
        if(cached!==boxes)lod=createSceneLOD(boxes,blocks);
        const count=lod.instances.length;
        lod.update(active);
        if(cachedPack!==pack||(pack&&cached!==boxes))bindFaces(boxes,blocks,uploaded?pack:null,count);
        cachedPack=pack;
        if(cached!==boxes){
            visible=makeViewBatches(boxes,lod);
            const values=new Float32Array(count*stride);
            // 同一方块的子几何连续排列；以方块编号直接定位待更新的高亮字节。
            first=new Uint32Array(blocks.length+1);
            let j=0,id=0;
            for(const b of lod.instances){
                if(j<boxes.length*stride)while(id<=b.index)first[id++]=j/stride;
                values[j++]=b.cx;values[j++]=b.restY??b.cy;values[j++]=b.cz;
                values[j++]=b.w;values[j++]=b.h;values[j++]=b.d;
                values[j++]=(b.c>>16)/255;values[j++]=((b.c>>8)&255)/255;values[j++]=(b.c&255)/255;
                values[j++]=b.material;values[j++]=b.rotation;
            }
            gl.bindBuffer(gl.ARRAY_BUFFER,data);
            gl.bufferData(gl.ARRAY_BUFFER,values,gl.STATIC_DRAW);
            while(id<first.length)first[id++]=boxes.length;
            lit=new Uint8Array(count);
            for(let i=0;i<count;i++){
                const b=lod.instances[i];
                if(b.material===surface.wire&&blocks[b.index].lit)lit[i]=1;
            }
            gl.bindBuffer(gl.ARRAY_BUFFER,flags);
            gl.bufferData(gl.ARRAY_BUFFER,lit,gl.DYNAMIC_DRAW);
            cached=boxes;lastActive=null;base=-1;
            poses.clear();
            if(moving)for(const i of moving)poses.set(i,boxes[i].pose);
        }else if(moving?.length){
            for(const i of moving){
                const b=boxes[i];
                if(poses.get(i)===b.pose)continue;
                poses.set(i,b.pose);
                motion.set([b.cx,b.cy,b.cz,b.w,b.h,b.d,(b.c>>16)/255,((b.c>>8)&255)/255,(b.c&255)/255,b.material,b.rotation]);
                gl.bindBuffer(gl.ARRAY_BUFFER,data);
                gl.bufferSubData(gl.ARRAY_BUFFER,i*stride*4,motion);
            }
        }
        if(active!==lastActive){
            // 远距离跳转只上传变化的小段，密集和弦仍用一次连续上传。
            let lo=lit.length,hi=0;
            const edits=[];
            function mark(id,value){
                const block=blocks[id],start=first[id];
                if(piano){
                    // 每键只传一段标志位（每方块 1 字节），不更新静态顶点或中间未变化的键。
                    const count=piano.get(block.pianoKey).parts.length;
                    lit.fill(value,start,start+count);
                    gl.bindBuffer(gl.ARRAY_BUFFER,flags);
                    gl.bufferSubData(gl.ARRAY_BUFFER,start,lit,start,count);
                    return;
                }
                const end=first[id+1];
                if(start===end)return;
                if(block.t==='torch')lit[end-1]=value?(block.lit?2:3):0;
                else lit.fill(block.t==='wire'&&block.lit?1-value:value,start,end);
                lo=Math.min(lo,start);hi=Math.max(hi,end);
                if(edits.length<17)edits.push(id);
            }
            if(lastActive)for(const id of lastActive)if(!active.has(id))mark(id,0);
            for(const id of active)if(!lastActive?.has(id))mark(id,1);
            if(lo<hi){
                gl.bindBuffer(gl.ARRAY_BUFFER,flags);
                if(hi-lo>32768&&edits.length<=16){
                    for(const id of edits)gl.bufferSubData(gl.ARRAY_BUFFER,first[id],lit,first[id],first[id+1]-first[id]);
                }else gl.bufferSubData(gl.ARRAY_BUFFER,lo,lit,lo,hi-lo);
            }
            lastActive=active;
        }
        gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight);
        gl.clear(gl.DEPTH_BUFFER_BIT|gl.STENCIL_BUFFER_BIT);
        gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);
        gl.bindVertexArray(null);
        if(ground||grid){
            const below=f.eye?.[1]<0;
            if(ground)uploadGround(pack,below);
            use(floor,f,light,grid,ground);
            gl.uniform1f(floor.u.GrassSize,below||pack?.grass?1:8);
            gl.drawArrays(gl.TRIANGLES,0,6);
            if(ground&&below)return;
        }else{
            gl.clearColor(.718,.808,.863,1);gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.bindVertexArray(instances);
        use(model,f,light,grid,ground);
        gl.uniform3i(model.u.Overlays,overlays[0].checked,overlays[1].checked,overlays[2].checked);
        if(ground&&shadowStencil&&!f.skipShadows){
            // 将方块投到地面。同一像素只混合一次，重叠的影子不会累积成黑块。
            gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
            gl.enable(gl.STENCIL_TEST);gl.stencilFunc(gl.EQUAL,0,255);
            gl.stencilOp(gl.KEEP,gl.KEEP,gl.INCR);
            gl.uniform1i(model.u.Shadow,1);
            submit(f,true);
            gl.disable(gl.STENCIL_TEST);gl.disable(gl.BLEND);
        }
        gl.enable(gl.DEPTH_TEST);gl.enable(gl.CULL_FACE);
        gl.uniform1i(model.u.Shadow,0);
        submit(f,false);
    };
}

// 关闭硬件加速时使用同一份三维模型和相机，在 Canvas 上绘制可见面。
function makeCanvasRenderer(ctx){
    const [noteColors,noteClicks,repeaterDelay]=overlayControls.map(id=>document.getElementById(id));
    const rgb=(c,v)=>'rgb('+[c>>16,(c>>8)&255,c&255].map(n=>Math.round(n*v)).join(',')+')';
    // 透视坐标保留齐次分量 k，裁剪后才除；插值同时带上贴图 UV。
    function cameraPoint(f,x,y,z){
        const p=[x-f.eye[0],y-f.eye[1],z-f.eye[2]],k=-dot3(p,f.normal);
        return [f.ox*k+f.scale*dot3(p,f.right),f.oy*k-f.scale*dot3(p,f.up),k];
    }
    function clipped(f,pts){
        // 大多数面完全在视锥内。按顶点计算裁剪码，按需处理真正相交的平面。
        let any=0,all=63;
        for(const [x,y,k] of pts){
            const flags=(k<f.near?1:0)|(k>f.far?2:0)|(x<0?4:0)|(x>f.width*k?8:0)|
                (y<0?16:0)|(y>f.height*k?32:0);
            any|=flags;all&=flags;
        }
        if(all)return [];
        for(let i=0;any&&i<6&&pts.length;i++){
            if(!(any&(1<<i)))continue;
            const distance=p=>i===0?p[2]-f.near:i===1?f.far-p[2]:i===2?p[0]:i===3?f.width*p[2]-p[0]:i===4?p[1]:f.height*p[2]-p[1];
            let a=pts[pts.length-1],da=distance(a);
            const out=[];
            for(const b of pts){
                const db=distance(b);
                if((da<0)!==(db<0))out.push(a.map((v,j)=>v+(b[j]-v)*da/(da-db)));
                if(db>=0)out.push(b);
                a=b;da=db;
            }
            pts=out;
        }
        return pts.map(([x,y,k,u,v])=>[x/k,y/k,k,u,v]);
    }
    function polygon(points,fill,stroke){
        ctx.beginPath();
        for(const p of points)ctx.lineTo(p[0],p[1]);
        ctx.closePath();
        if(fill){ctx.fillStyle=fill;ctx.fill();}
        if(stroke){ctx.strokeStyle=stroke;ctx.stroke();}
    }
    const shades=new WeakMap();
    let defaultGrass,defaultDirt;
    let groundTile,grass,cachedBoxes,visible,lod,cachedFrame,cachedList,cachedRevision,cachedRatio;
    // 与 WebGL 一样只描键间长边，避免整键变成棋盘格；贴图模式也保留分界。
    function keyFace(f,plane,quad,axis,color,pixelSize,edges){
        if(color)polygon(quad,color);
        if(axis===2)return;
        ctx.save();
        ctx.strokeStyle='#12141cea';ctx.lineWidth=clamp(pixelSize*.055,.65,2.5);
        for(const [a,b,mask] of axis===0?[[0,1,1],[2,3,2]]:[[0,3,1],[1,2,2]]){
            if(!(edges&mask))continue;
            const edge=[plane[a],plane[b]],line=f.eye?clipped(f,edge):edge;
            if(line.length<2)continue;
            ctx.beginPath();for(const p of line)ctx.lineTo(p[0],p[1]);ctx.stroke();
        }
        ctx.restore();
    }
    // 角点按屏幕上的左上、右上、右下、左下排列，方向与着色器一致。
    const imageCorners=[[7,3,1,5],[2,6,4,0],[2,3,7,6],[4,5,1,0],[6,7,5,4],[3,2,0,1]];
    function shaded(tile,light,active){
        if(!shades.has(tile))shades.set(tile,new Map());
        const cache=shades.get(tile),key=active?'active':light;
        if(!cache.has(key)){
            const out=document.createElement('canvas');
            out.width=out.height=tile.width;
            const c=out.getContext('2d');
            c.drawImage(tile,0,0);
            c.globalCompositeOperation='source-atop';
            c.fillStyle=active?'#50ffffab':light<1?'rgba(0,0,0,'+(1-light)+')':'rgba(255,255,255,'+(light-1)+')';
            c.fillRect(0,0,out.width,out.height);
            cache.set(key,out);
        }
        return cache.get(key);
    }
    function texturedFace(f,corners,face,code,pack,light,active){
        const tile=shaded(pack.tiles[(code>>2)-1],light,active);
        drawTile(f,corners,face,code%4,tile);
    }
    function drawTile(f,corners,face,code,tile,marker=false){
        const ids=imageCorners[face];
        const [a,b,c,d]=ids.map((_,i)=>corners[ids[(i+code)%4]]);
        if(f.eye){
            const pts=clipped(f,[[...a,0,0],[...b,1,0],[...c,1,1],[...d,0,1]]);
            // 裁剪后不再是完整矩形，按三角形解出 UV 到屏幕的仿射变换。
            for(let i=2;i<pts.length;i++){
                const o=pts[0],p=pts[i-1],q=pts[i];
                const u=p[3]-o[3],v=p[4]-o[4],s=q[3]-o[3],t=q[4]-o[4],det=u*t-v*s;
                if(Math.abs(det)<1e-12)continue;
                const dx=j=>((p[j]-o[j])*t-(q[j]-o[j])*v)/det;
                const dy=j=>((q[j]-o[j])*u-(p[j]-o[j])*s)/det;
                ctx.save();polygon([o,p,q]);ctx.clip();ctx.imageSmoothingEnabled=marker||f.scale/o[2]<12;
                ctx.transform(dx(0),dx(1),dy(0),dy(1),o[0],o[1]);ctx.drawImage(tile,-o[3],-o[4],1,1);
                ctx.restore();
            }
            return;
        }
        // 正交投影只需一次仿射变换。
        ctx.save();ctx.imageSmoothingEnabled=marker||f.scale<12;
        ctx.transform(b[0]-a[0],b[1]-a[1],d[0]-a[0],d[1]-a[1],a[0],a[1]);
        ctx.drawImage(tile,0,0,1,1);ctx.restore();
    }
    function noteFace(f,b,face,corners,quad,lit,lightness,pixelSize){
        if(noteColors.checked){
            ctx.globalAlpha=lit ? .64 : .81;
            polygon(quad,rgb(b.c,lightness*.88));
            ctx.globalAlpha=1;
        }
        if(face===2&&noteClicks.checked&&pixelSize>noteFade[0]){
            ctx.globalAlpha=smoothRamp(pixelSize,...noteFade);
            drawTile(f,corners,2,3,filteredMarker(noteTile(b.rotation),pixelSize),true);
            ctx.globalAlpha=1;
        }
    }
    function delayFace(f,b,corners,pixelSize){
        if(!repeaterDelay.checked||pixelSize<=delayFade[0])return;
        ctx.globalAlpha=smoothRamp(pixelSize,...delayFade);
        drawTile(f,corners,2,3,filteredMarker(delayTile(b.rotation),pixelSize),true);
        ctx.globalAlpha=1;
    }
    function drawFloor(f,grid,ground){
        const r=Math.max(f.width,f.height)*.65;
        ctx.fillStyle='#b7cedc';ctx.fillRect(0,0,f.width,f.height);
        if(!ground&&!grid)return;
        if(f.eye){
            // 无侧倾时同一屏幕行上的射线与地面相交于同一深度，沿行可精确平铺纹理。
            const {eye,right,up,normal,scale,ox,oy}=f;
            if(ground&&eye[1]!==0){
                const step=groundTile===defaultGrass?16:groundTile.width;
                ctx.save();ctx.fillStyle=grass;
                for(let y=0;y<f.height;y++){
                    const v=(oy-y-.5)/scale;
                    // 沿地平线淡出，与 WebGL 同向；不使用结构专用的深度范围。
                    const slope=normal[1]-v*up[1];
                    if(slope*Math.sign(eye[1])<=.015)continue;
                    const k=eye[1]/slope;
                    ctx.globalAlpha=smoothRamp(Math.abs(slope),.015,.075);
                    const x=eye[0]+k*(v*up[0]-normal[0]),z=eye[2]+k*(v*up[2]-normal[2]);
                    const a=right[0]*scale/(step*k),b=right[2]*scale/(step*k);
                    grass.setTransform(new DOMMatrix([a,-b,b,a,ox-step*(a*x+b*z),y+.5+step*(b*x-a*z)]));
                    ctx.imageSmoothingEnabled=k*step>scale;
                    ctx.fillRect(0,y,f.width,1);
                }
                ctx.restore();
            }
            if(grid&&eye[1]!==0){
                const floorFrame={...f,near:.0001,far:Infinity};
                const x=Math.floor(eye[0]),z=Math.floor(eye[2]);
                function line(a,b,n){
                    const pts=clipped(floorFrame,[a,b]);
                    if(pts.length<2)return;
                    ctx.strokeStyle=n%4?'#15212d55':'#17231d99';
                    ctx.beginPath();for(const p of pts)ctx.lineTo(p[0],p[1]);ctx.stroke();
                }
                ctx.lineWidth=.8;
                for(let i=-48;i<=48;i++){
                    line(cameraPoint(f,x+i,0,z-48),cameraPoint(f,x+i,0,z+48),x+i);
                    line(cameraPoint(f,x-48,0,z+i),cameraPoint(f,x+48,0,z+i),z+i);
                }
            }
            return;
        }
        if(ground){
            const [x,y,z]=f.center,a=f.project(x,0,z),b=f.project(x+1,0,z),c=f.project(x,0,z+1);
            const step=groundTile===defaultGrass?16:groundTile.width;
            const map=new DOMMatrix([(b[0]-a[0])/step,(b[1]-a[1])/step,(c[0]-a[0])/step,(c[1]-a[1])/step,a[0],a[1]]);
            grass.setTransform(map.translate(-x*step,-z*step));
            ctx.fillStyle=grass;
            ctx.save();ctx.imageSmoothingEnabled=f.scale<14;
            ctx.fillRect(0,0,f.width,f.height);
            ctx.restore();
        }
        if(!grid)return;
        const step=Math.pow(2,Math.max(0,Math.ceil(Math.log2(14/f.scale))));
        const size=Math.min(180*step,Math.ceil(3*r/f.scale/step)*step);
        const [x,,z]=f.center.map(c=>Math.round(c/step)*step);
        function line(a,b,strong){
            ctx.strokeStyle=strong?'#17231d99':'#15212d55';
            ctx.beginPath();ctx.moveTo(...f.project(...a).slice(0,2));ctx.lineTo(...f.project(...b).slice(0,2));ctx.stroke();
        }
        ctx.lineWidth=.8;
        for(let i=-size;i<=size;i+=step){
            line([x+i,0,z-size],[x+i,0,z+size],(x+i)%(step*4)===0);
            line([x-size,0,z+i],[x+size,0,z+i],(z+i)%(step*4)===0);
        }
    }
    return function render(f,{boxes,blocks},active,light,grid,ground,pack=null){
        pack=detailPack(boxes,blocks,pack);
        if(ground){
            const next=f.eye?.[1]<0?(pack?.dirt||(defaultDirt??=makeDirtTile())):(pack?.grass||(defaultGrass??=makeGrassTile()));
            if(groundTile!==next){groundTile=next;grass=ctx.createPattern(next,'repeat');}
        }
        const ratio=ctx.canvas.width/f.width;
        ctx.setTransform(ratio,0,0,ratio,0,0);
        drawFloor(f,grid,ground);
        if(ground&&f.eye?.[1]<0)return;
        if(cachedBoxes!==boxes){
            cachedBoxes=boxes;lod=createSceneLOD(boxes,blocks);
            visible=makeViewBatches(boxes,lod);cachedFrame=null;
        }
        const revision=lod.update(active);
        const reuse=cachedFrame===f&&revision===cachedRevision&&ratio===cachedRatio;
        const list=reuse?cachedList:[],pad=f.eye?0:f.scale*1.8;
        const project=f.eye?(x,y,z)=>cameraPoint(f,x,y,z):f.project;
        if(!reuse){
            visible(f,false,(start,end)=>{
                for(let i=start;i<end;i++){
                    const b=lod.instances[i];
                    // 两种琴键姿态各排序一次，绘制时选实际姿态，按键不触发全琴重排。
                    if(b.restY!=null){
                        for(const cy of [b.restY,b.restY-1]){
                            const depth=f.eye?-((b.cx-f.eye[0])**2+(cy-f.eye[1])**2+(b.cz-f.eye[2])**2):f.project(b.cx,cy,b.cz)[2];
                            list.push([b,depth,cy]);
                        }
                        continue;
                    }
                    if(f.eye){
                        const [x,y,k]=project(b.cx,b.cy,b.cz),r=.5*Math.hypot(b.w,b.h,b.d);
                        const margin=r*(f.scale+Math.max(f.ox,f.width-f.ox,f.oy,f.height-f.oy));
                        if(k+r<f.near||k-r>f.far||x<-margin||x>f.width*k+margin||y<-margin||y>f.height*k+margin)continue;
                        list.push([b,-((b.cx-f.eye[0])**2+(b.cy-f.eye[1])**2+(b.cz-f.eye[2])**2)]);
                        continue;
                    }
                    const [x,y,d]=f.project(b.cx,b.cy,b.cz);
                    if(x<-pad||x>f.width+pad||y<-pad||y>f.height+pad)continue;
                    list.push([b,d]);
                }
            },pad,ratio);
            list.sort((a,b)=>a[1]-b[1]);
            cachedFrame=f;cachedList=list;cachedRevision=revision;cachedRatio=ratio;
        }
        if(ground&&f.scale>3&&!f.skipShadows){
            ctx.beginPath();
            for(const [b,,poseY] of list){
                if(b.h<.9||poseY!=null&&poseY!==b.cy)continue;
                const halfX=b.w/2,halfZ=b.d/2,cx=b.cx+.37*b.cy,cz=b.cz+.28*b.cy;
                const pts=[[cx-halfX,cz-halfZ],[cx+halfX,cz-halfZ],[cx+halfX,cz+halfZ],[cx-halfX,cz+halfZ]];
                const shadow=pts.map(([x,z])=>project(x,0,z));
                const outline=f.eye?clipped(f,shadow):shadow;
                if(!outline.length)continue;
                ctx.moveTo(outline[0][0],outline[0][1]);
                for(let j=1;j<outline.length;j++)ctx.lineTo(outline[j][0],outline[j][1]);
                ctx.closePath();
            }
            ctx.fillStyle=light?'#15130c55':'#15130c80';ctx.fill();
        }
        ctx.lineWidth=Math.min(.8,f.scale*.04);
        const faces=[[0,2,6,4],[1,3,7,5],[0,4,5,1],[2,6,7,3],[0,1,3,2],[4,5,7,6]];
        const eyeDepth=f.eye?dot3(f.eye,f.normal):0;
        for(const [b,,poseY] of list){
            if(poseY!=null&&poseY!==b.cy)continue;
            const depth=eyeDepth-b.cx*f.normal[0]-b.cy*f.normal[1]-b.cz*f.normal[2];
            const pixelSize=f.eye?f.scale/Math.max(f.near,depth):f.scale;
            // 不到一个物理像素的远景实例，用一个色样代替三面多边形；放大即恢复。
            if(pixelSize*ratio*Math.max(b.w,b.d,b.h)<1&&b.material!==surface.glass){
                const [x,y]=f.project(b.cx,b.cy,b.cz);
                const size=Math.max(.65/ratio,pixelSize*Math.max(b.w,b.h,b.d));
                const color=b.material===surface.note&&!noteColors.checked?blockPalette.noteblock:b.c;
                const changed=b.restY!=null?b.cy!==b.restY:active.has(b.index);
                if(b.material===surface.wire)ctx.fillStyle=changed!==!!blocks[b.index].lit?'#ff1709':rgb(color,.9);
                else if(b.torchHead!=null)ctx.fillStyle=changed&&b.torchHead?(blocks[b.index].lit?'#872728':'#ff4846'):rgb(color,.9);
                else ctx.fillStyle=changed?'#57f7ff':rgb(color,.9);
                ctx.fillRect(x-size/2,y-size/2,size,size);continue;
            }
            const center=[b.cx,b.cy,b.cz],s=[b.w,b.h,b.d];
            const mapped=pixelSize*ratio>=5.5&&pack&&boxTextureFaces(pack,b,blocks[b.index]);
            const corners=[];
            const tilted=b.cos!=null;
            let localEye;
            if(tilted)localEye=turnSceneVector(b,f.normal.map((a,j)=>a+(f.center[j]-center[j])*f.invDistance),true);
            for(let i=0;i<8;i++){
                const x=b.w*(i&1 ? .5 : -.5),y=b.h*(i&2 ? .5 : -.5),z=b.d*(i&4 ? .5 : -.5);
                if(tilted){
                    const [u,v,w]=turnSceneVector(b,[x,y,z]);
                    corners.push(project(b.cx+u,b.cy+v,b.cz+w));
                }else corners.push(project(b.cx+x,b.cy+y,b.cz+z));
            }
            for(let axis=0;axis<3;axis++){
                const eye=tilted?localEye[axis]:f.normal[axis]+(f.center[axis]-center[axis])*f.invDistance;
                if(Math.abs(eye)<=.5*s[axis]*f.invDistance+1e-8)continue;
                const key=b.material===pianoKeySurface;
                const changed=key?b.cy!==b.restY:active.has(b.index),note=b.material===surface.note;
                const lit=b.torchHead!=null?false:changed!==(b.material===surface.wire&&!!blocks[b.index].lit);
                const powered=lit&&(b.material===surface.wire||b.material===surface.light);
                const lightness=powered?1:(light?[.72,1.03,.86]:[.54,1.17,.76])[axis];
                const torchColor=b.torchHead&&changed?(blocks[b.index].lit?0x872728:0xff4846):b.c;
                const c=!lit||b.material===surface.solid?(note&&!noteColors.checked?blockPalette.noteblock:torchColor):powered?(b.material===surface.light?0xff5e14:0xff1709):b.material===surface.slab?0xe5a199:0x57f7ff;
                const face=axis*2+(eye<0?1:0);
                const plane=faces[axis*2+(eye>0?1:0)].map(j=>corners[j]);
                const quad=f.eye?clipped(f,plane):plane;
                if(quad.length<3)continue;
                if(key){
                    if(mapped?.[face])texturedFace(f,corners,face,mapped[face],pack,lightness,lit);
                    keyFace(f,plane,quad,axis,mapped?.[face]?null:rgb(c,lightness),pixelSize,b.rotation);
                    continue;
                }
                if(mapped?.[face]){
                    texturedFace(f,corners,face,mapped[face],pack,lightness,lit&&b.material!==surface.slab);
                    if(note)noteFace(f,b,face,corners,quad,lit,lightness,pixelSize*ratio);
                    else if(b.material===surface.slab){
                        if(lit)polygon(quad,'#ff351438');
                        if(face===2)delayFace(f,b,corners,pixelSize*ratio);
                    }
                    continue;
                }
                const glass=b.material===surface.glass;
                polygon(quad,glass?null:rgb(c,lightness),glass?'#95c8e5':'#0a102845');
                if(b.material===surface.slab&&face===2)delayFace(f,b,corners,pixelSize*ratio);
                if(pixelSize<10){
                    if(note&&face===2)noteFace(f,b,face,corners,quad,lit,lightness,pixelSize*ratio);
                    continue;
                }
                const local=(u,v)=>plane[0].map((n,i)=>n+(plane[1][i]-n)*u+(plane[3][i]-n)*v);
                const detail=(pts,fill,stroke)=>polygon(f.eye?clipped(f,pts):pts,fill,stroke);
                function inset(x,y,w,h,color){
                    detail([local(x,y),local(x+w,y),local(x+w,y+h),local(x,y+h)],color);
                }
                if(b.material===surface.note){
                    inset(.1,.1,.8,.8,'#5a2b1b');inset(.15,.15,.7,.7,rgb(c,lightness));
                    for(let y=0;y<5;y++)for(let x=0;x<5;x++){
                        if((x+y)%2===0)inset(.19+x*.124,.19+y*.124,.124,.124,'#431c15b0');
                    }
                    noteFace(f,b,face,corners,quad,lit,lightness,pixelSize*ratio);
                }else if(b.material===surface.command){
                    inset(.12,.12,.76,.76,'#0e12377a');inset(.18,.18,.64,.64,rgb(c,lightness*1.2));
                    inset(.27,.27,.46,.46,'#10243b90');
                    const dir=commandVectors[b.rotation],color='#e2f4ff';
                    if(dir[axis]){
                        const face=dir[axis]*eye>0;
                        const ring=Array.from({length:14},(_,i)=>{
                            const angle=i*Math.PI/7;
                            return local(.5+.13*Math.cos(angle),.5+.13*Math.sin(angle));
                        });
                        detail(ring,face?color:null,color);
                    }else{
                        const [u,v]=dir.filter((_,i)=>i!==axis);
                        const arrow=(a,b)=>local(.5+u*a-v*b,.5+v*a+u*b);
                        detail([arrow(.18,0),arrow(-.1,.19),arrow(-.1,-.19)],color);
                    }
                }
            }
        }
    };
}
