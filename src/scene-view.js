'use strict';
// Studio 3D 视图：显示选项、镜头和输入、播放跟随、检查与截图。
const layerModes=['cmd:default','cmd:vertical','cmd:horizontal','cmd:piano','rs:default','rs:nbs'];
function initDisplaySettings(){
    const el=id=>document.getElementById(id),menu=el('displayMenu');
    const switches=menu.querySelectorAll('input[type=checkbox]:not(#onlineTextures)');
    const key='cbnote.display.v1',spacing=el('explode');
    let data={};
    try{const saved=JSON.parse(localStorage.getItem(key));if(saved&&typeof saved==='object'&&!Array.isArray(saved))data=saved;}catch(_){}
    for(const box of switches)if(typeof data[box.id]==='boolean')box.checked=data[box.id];
    if(Number.isFinite(data.explode)&&data.explode>=0&&data.explode<=12)spacing.value=data.explode;
    el('explodeValue').value=spacing.value;
    el('axis').hidden=!el('axisToggle').checked;
    function save(){
        for(const box of switches)data[box.id]=box.checked;
        data.explode=spacing.valueAsNumber;
        try{localStorage.setItem(key,JSON.stringify(data));}catch(_){}
    }
    menu.addEventListener('change',e=>{
        if(e.target===spacing||e.target.type==='checkbox')save();
    });
    // Shared layers take effect in this view only; don't replace the recipient's saved layers.
    let sharedLayers=null;
    return {save,
        layers(){
            if(sharedLayers)return {...sharedLayers};
            const layers={};
            for(const mode of layerModes){
                const n=data['layer:'+mode];
                if(Number.isSafeInteger(n)&&n>=0)layers[mode]=n;
            }
            return layers;
        },
        useLayers(layers){sharedLayers=layers;},
        layer(mode,height){
            const n=sharedLayers?sharedLayers[mode]:data['layer:'+mode];
            return Number.isInteger(n)&&n>=0&&n<height-1?String(n):'all';
        },
        setLayer(mode,value){
            const n=value===''||value==='all'?null:Number(value);
            if(sharedLayers){
                if(n===null)delete sharedLayers[mode];else sharedLayers[mode]=n;
            }
            data['layer:'+mode]=n;
            save();
        }
    };
}
function createStructureView(isStale,materials,display,walkPanel){
    const el=id=>document.getElementById(id);
    const wrapper=el('modelView'),stage=el('inputBox'),tip=el('blockTip'),message=el('renderMessage');
    const follow=el('follow'),reduced=matchMedia('(prefers-reduced-motion: reduce)');
    let target=null,followClock=0;
    function endFollow(){
        if(follow.checked){follow.checked=false;display.save();}
        target=null;
    }
    const axis=el('axis').getContext('2d');
    let canvas=el('scene'),render,gl;
    try{
        gl=canvas.getContext('webgl2',{antialias:true,alpha:false,stencil:true});
        if(gl)render=makeGLRenderer(gl);
    }catch(e){
        console.warn(e);
        const copy=canvas.cloneNode(false);
        canvas.replaceWith(copy);
        canvas=copy;gl=null;
    }
    if(!render)render=makeCanvasRenderer(canvas.getContext('2d'));
    const empty={blocks:[],boxes:[],ticks:new Map(),min:[0,0,0],max:[12,3,16]};
    const cam={yaw:0,pitch:0,perspective:false,pivot:null,distance:0,zoom:1,panX:0,panY:0,fit:0};
    let layout=null,geo=empty,frame=null,pendingZoom=null,raf=0,hover=-1,lastTick=null,lastPlaying=false,active=new Set();
    let mode='',prevSize='',noteTimer=0,pickingTimer=0;
    let sounding=null,powered=null;
    let motionTime=0,pressed=false,controlTap=false,buttonUntil=0;
    const walkButton=el('walkToggle'),hud=el('walkHud'),pad=el('walkPad'),knob=el('walkKnob'),cross=el('walkCross');
    const keys=new Set();
    let player=null,clock=0,stick=null,side=0,forward=0,look=null,locked=false;
    let lastJump=-Infinity,touchUp=false,touchDown=false;
    function flightUI(){
        const flying=!!player?.flying;
        hud.classList.toggle('flying',flying);
        el('walkDown').hidden=!flying;
        el('walkJump').setAttribute('aria-pressed',String(flying));
        for(const [id,key] of [['walkJump',flying?'walkUp':'walkJump'],['walkInfo',flying?'flyHelp':'walkHelp'],['walkTouchHelp',flying?'flyTouchHelp':'walkTouchHelp']]){
            el(id).dataset.i18n=key;el(id).textContent=t(key);
        }
        if(player&&hud.classList.contains('touch')){
            for(const hint of el('walkTouchHelp').getAnimations())hint.currentTime=0;
        }
    }
    function jumpPress(){
        const now=performance.now();
        if(now-lastJump<=320){
            lastJump=-Infinity;
            player.fly(!player.flying);flightUI();
        }else{
            lastJump=now;
            player.jump();
        }
        request();
    }
    function resetInput(){
        lastJump=-Infinity;touchUp=touchDown=false;
        keys.clear();stick=null;look=null;side=forward=0;clock=0;
        knob.style.transform='';pad.classList.remove('active');
    }
    function toggleWalk(on,touch=false){
        if(on===!!player||on&&geo===empty)return;
        hideTip();resetInput();held.clear();target=null;pendingZoom=null;
        player=on?createWalker(geo):null;
        flightUI();
        wrapper.classList.toggle('walking',on);hud.hidden=!on;
        hud.classList.toggle('touch',touch);
        walkPanel(on&&touch);
        walkButton.setAttribute('aria-pressed',String(on));
        walkButton.firstElementChild.hidden=on;walkButton.lastElementChild.hidden=!on;
        for(const id of ['camera','followRow','zoomIn','zoomOut'])el(id).hidden=on;
        canvas.setAttribute('aria-describedby',on?touch?'walkTouchHelp':'walkInfo':'gestureHint');
        if(on){
            canvas.focus({preventScroll:true});
            if(!touch&&canvas.requestPointerLock){
                try{canvas.requestPointerLock()?.catch(()=>{});}catch(_){}
            }
        }else{
            if(document.pointerLockElement===canvas)document.exitPointerLock();
            if(follow.checked)frame=null;
        }
        request();
    }
    walkButton.onclick=e=>toggleWalk(!player,e.pointerType==='touch'||!e.pointerType&&navigator.maxTouchPoints>0||matchMedia('(pointer:coarse)').matches);
    document.addEventListener('pointerlockchange',()=>{
        const wasLocked=locked;locked=document.pointerLockElement===canvas;
        if(locked&&!player)document.exitPointerLock();
        else if(wasLocked&&!locked&&player)toggleWalk(false);
    });
    function rotateWalk(dx,dy,sensitivity){
        if(!player||!dx&&!dy)return;
        player.yaw-=dx*sensitivity;player.pitch=clamp(player.pitch+dy*sensitivity,-1.53,1.53);
        if(!pinned)hideTip();
        request();
    }
    document.addEventListener('mousemove',e=>{if(locked)rotateWalk(e.movementX,e.movementY,.0026);});
    function interact(point){
        if(!player)return;
        // 刚进入漫游时首帧可能还在排队，不能丢掉此时按下的交互键。
        if(!frame?.walk){
            if(raf)cancelAnimationFrame(raf);
            draw();
            if(!frame?.walk)return;
        }
        canvas.focus({preventScroll:true});
        const wasPinned=pinned;
        // 转向和交互可能落在同一帧，拾取使用最新视线而不是上次绘制的方向。
        frame=walkFrame(player,frame.width,frame.height,frame.rect,geo);
        hideTip();inspect(point||{x:frame.ox,y:frame.oy},true);
        if(wasPinned&&!pinned)hideTip();
    }
    function advanceWalk(now){
        const dt=clock?Math.min(.06,(now-clock)/1000):1/60;clock=now;
        const axis=(a,b)=>Number(keys.has(a))-Number(keys.has(b));
        const x=side+axis('KeyD','KeyA'),z=forward+axis('KeyW','KeyS');
        const dx=axis('ArrowRight','ArrowLeft'),dy=axis('ArrowDown','ArrowUp');
        if(dx||dy)rotateWalk(dx,dy,dt*1.8);
        const shift=keys.has('ShiftLeft')||keys.has('ShiftRight');
        const vertical=Number(touchUp||keys.has('Space'))-Number(touchDown||shift);
        if(x||z||(player.flying?vertical:!player.grounded)){
            if(!pinned)hideTip();
            player.advance(dt,x,z,shift,vertical);
            request();
        }
    }
    // 斜视和透视共用水平航向；俯仰不改变前进方向和速度。
    const cameraKeys=new Set(['KeyW','KeyS','KeyA','KeyD','Space','ShiftLeft','ShiftRight']);
    const movable=()=>el('camera').value!=='top';
    function canFlyCamera(){
        return movable()&&!player&&!wrapper.hidden&&geo!==empty&&
            document.activeElement===canvas&&
            !document.querySelector('dialog[open],.modal-overlay:not(.hidden)');
    }
    function stopCamera(){if(!player){keys.clear();clock=0;}}
    function advanceCamera(now){
        if(!keys.size||!frame||!cam.fit)return;
        if(!canFlyCamera()){stopCamera();return;}
        const dt=clock?clamp((now-clock)/1000,0,.06):1/60;clock=now;
        const side=Number(keys.has('KeyD'))-Number(keys.has('KeyA'));
        const ahead=Number(keys.has('KeyW'))-Number(keys.has('KeyS'));
        const down=!held.size&&(keys.has('ShiftLeft')||keys.has('ShiftRight'));
        const lift=Number(keys.has('Space'))-Number(down);
        if(!side&&!ahead&&!lift)return;
        const {normal,right}=cameraAxes({yaw:cam.yaw,pitch:0});
        const direction=right.map((v,i)=>i===1?lift:side*v-ahead*normal[i]);
        const range=cam.perspective?cam.distance:frame.rect.h/frame.scale;
        const speed=clamp(range*.65,3,120)*dt/Math.max(1,Math.hypot(...direction));
        cam.pivot=(cam.pivot||frame.center).map((v,i)=>v+direction[i]*speed);
        if(hover!==-1)hideTip();
        request();
    }
    document.addEventListener('keydown',e=>{
        if(!cameraKeys.has(e.code)||e.ctrlKey||e.altKey||e.metaKey||e.isComposing||!canFlyCamera())return;
        e.preventDefault();e.stopPropagation();
        if(e.repeat)return;
        endFollow();hideTip();
        if(!keys.size)clock=0;
        keys.add(e.code);
        // 捕捉短于一帧的轻点；持续按键由动画帧按时间积分。
        if(!clock)advanceCamera(performance.now());
        request();
    },true);
    canvas.addEventListener('blur',stopCamera);
    const walkKeys=new Set(['KeyW','KeyS','KeyA','KeyD','ArrowRight','ArrowLeft','ArrowDown','ArrowUp','ShiftLeft','ShiftRight','KeyE','KeyJ','Space','Escape','KeyR']);
    document.addEventListener('keydown',e=>{
        if(!player||!walkKeys.has(e.code)||e.ctrlKey||e.altKey||e.metaKey||document.querySelector('dialog[open],.modal-overlay:not(.hidden)'))return;
        if(!locked&&e.target.closest('input,select,textarea,[contenteditable],summary,a'))return;
        if(!locked&&e.code==='Space'&&e.target.closest('button')&&e.target!==walkButton&&e.target!==el('fit'))return;
        if(e.code==='Escape'&&el('displayMenu').open)return;
        e.preventDefault();e.stopPropagation();
        if(e.repeat)return;
        if(e.code==='Escape'){if(pinned)hideTip();else toggleWalk(false);return;}
        if(e.code==='KeyE'){interact();return;}
        if(e.code==='KeyJ'){if(pinned)tip.querySelector('.tip-seek')?.click();return;}
        if(e.code==='Space'){keys.add('Space');jumpPress();return;}
        else if(e.code==='KeyR'){resetInput();player.reset();flightUI();hideTip();}
        else keys.add(e.code);
        request();
    },true);
    document.addEventListener('keyup',e=>{
        if(keys.delete(e.code)&&!player){
            if(!keys.size)clock=0;
            else request();
        }
    },true);
    window.addEventListener('blur',resetInput);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)resetInput();});
    function moveStick(e){
        if(!player||e.pointerId!==stick)return;
        const r=pad.getBoundingClientRect(),dx=e.clientX-r.left-r.width/2,dy=e.clientY-r.top-r.height/2;
        const travel=r.width*.28,d=Math.max(travel,Math.hypot(dx,dy));
        side=dx/d;forward=-dy/d;
        if(Math.hypot(side,forward)<.105)side=forward=0;
        knob.style.transform='translate('+side*travel+'px,'+-forward*travel+'px)';
        request();
    }
    pad.onpointerdown=e=>{
        if(stick!==null||!player)return;
        e.preventDefault();stick=e.pointerId;pad.setPointerCapture(stick);pad.classList.add('active');moveStick(e);
    };
    pad.onpointermove=moveStick;
    pad.onpointerup=pad.onpointercancel=pad.onlostpointercapture=e=>{
        if(e.pointerId!==stick)return;
        stick=null;side=forward=0;knob.style.transform='';pad.classList.remove('active');
    };
    // 持续推摇杆时，第二根手指不一定会触发兼容 click。
    function walkAction(id,action,release=()=>{}){
        const button=el(id);
        button.onpointerdown=e=>{
            if(!player||e.button!==0)return;
            e.preventDefault();button.setPointerCapture(e.pointerId);
            button.classList.add('active');action();
        };
        button.onpointerup=button.onlostpointercapture=button.onpointercancel=()=>{
            button.classList.remove('active');release();
        };
        button.onclick=e=>{if(!e.detail&&player&&!e.pointerType){action();release();}};
    }
    walkAction('walkJump',()=>{canvas.focus({preventScroll:true});touchUp=true;jumpPress();},()=>{touchUp=false;});
    walkAction('walkDown',()=>{touchDown=true;request();},()=>{touchDown=false;});
    walkAction('walkUse',()=>interact());
    function animateControls(now){
        if(!geo.moving?.length)return;
        const elapsed=Math.max(0,now-motionTime);
        motionTime=now;
        for(const id of geo.moving){
            const b=geo.boxes[id],handle=b.material===surface.handle;
            const goal=handle?Number(isPlaying):Number(pressed||now<buttonUntil);
            if(goal===b.pose)continue;
            if(handle||reduced.matches){
                const step=reduced.matches?1:elapsed/100;
                setControlPose(b,b.pose+clamp(goal-b.pose,-step,step));
            }else{
                // 石按钮保持贴墙的一面不动，按入一格像素，释放稍慢。
                if(b.target!==goal){b.target=goal;b.from=b.pose;b.since=now-elapsed;}
                const t=clamp((now-b.since)/(goal?90:130),0,1);
                setControlPose(b,t===1?goal:b.from+(goal-b.from)*t*t*(3-2*t));
            }
            if(b.pose!==goal)request();
        }
        if(buttonUntil&&!pressed){
            if(now<buttonUntil)request();else buttonUntil=0;
        }
    }
    function syncControls(tick){
        const next=isPlaying&&redstoneStartPulse&&tick<10;
        if(next===pressed&&lastPlaying===isPlaying&&lastTick!==null)return;
        pressed=next;if(next)buttonUntil=0;motionTime=performance.now();request();
    }
    function notify(key){
        const status=el('renderStatus');
        status.textContent=key?t(key):'';
        if(key)status.dataset.i18n=key;
        else delete status.dataset.i18n;
        el('continueRender').hidden=key!=='previewLimit';
        message.hidden=!key;
    }
    function updateGestureHint(){
        const hint=el('gestureHint');
        hint.dataset.i18n=cam.perspective?'cameraGesture':movable()?'isoGesture':'gesture';
        hint.textContent=t(hint.dataset.i18n);
    }
    function setCamera(reset=true){
        target=null;pendingZoom=null;
        const a=el('camera').value;
        stopCamera();cam.pivot=null;viewKey=null;
        cam.perspective=a==='perspective';
        updateGestureHint();
        if(reset){
            const longX=layout&&layout.size[0]>layout.size[2];
            const world=layout?.blocks.at(-2)?.t==='lever';
            if(layout?.piano){
                // 从西侧略偏南看向键盘，低音（-Z）在画面左侧。
                cam.yaw=a==='top'?-Math.PI*.5:-Math.PI*.43;
                cam.pitch=a==='top'?Math.PI*.5:Math.PI*29/180;
            }else{
                cam.yaw=a==='top'?(longX?0:Math.PI*.5):world?-Math.PI*.65:Math.PI*.25;
                cam.pitch=a==='top'?Math.PI*.5:Math.PI*40/180;
            }
        }
        cam.fit=0;cam.panX=cam.panY=0;cam.zoom=1;
        hideTip();request();
    }
    function setLayout(next,key,force){
        if(next?.piano)key='cmd:piano';
        const size=next?.size.join('x')||'';
        const reset=force||size!==prevSize||key!==mode;
        layout=next;mode=key;prevSize=size;
        el('followRow').hidden=!!player;
        el('follow').disabled=!currentNotes.length||!next;
        el('explode').disabled=!next||next.size[1]<2;
        if(force||!next)target=null;
        // 纵向命令链可能高达数万格，此时用数字输入，避免创建大量选项。
        const layer=el('sliceLayer'),input=el('sliceHeight');
        const height=next?.size[1]||0;
        layer.hidden=height>512;
        input.hidden=!layer.hidden;
        el('sliceLabel').htmlFor=layer.hidden?'sliceHeight':'sliceLayer';
        input.max=String(Math.max(0,height-1));
        const saved=display.layer(mode,height);
        input.value=saved==='all'?'':saved;
        layer.replaceChildren(new Option(t('allLayers'),'all'));
        if(!layer.hidden){
            for(let y=height-2;y>=0;y--)layer.add(new Option(t('through',{n:y}),String(y)));
            layer.value=saved;
        }
        layer.disabled=height<=1;
        if(reset)setCamera();
        rebuild();
    }
    function rebuild(){
        hideTip();
        clearTimeout(noteTimer);
        target=null;frame=null;active=new Set();lastTick=null;sounding=powered=null;
        pressed=false;buttonUntil=0;
        const max=el('sliceHeight').hidden?el('sliceLayer').value:el('sliceHeight').value||'all';
        const g=layout?sceneGeometry(layout,max==='all'?Infinity:Number(max),el('showSupports').checked,el('explode').valueAsNumber):empty;
        geo=g.boxes.length?g:empty;
        el('dimensions').textContent=layout?layout.size.join(' × '):'';
        updateBlockCount();
        el('zoomIn').disabled=el('zoomOut').disabled=geo===empty;
        el('snapshot').disabled=geo===empty||isStale();
        walkButton.disabled=geo===empty;
        if(player){
            if(geo===empty)toggleWalk(false);
            else{resetInput();player=createWalker(geo);flightUI();}
        }
        el('follow').disabled=!currentNotes.length||geo===empty;
        notify(layout?(geo===empty?'noModel':''):wrapper.hidden?'':'previewLimit');
        if(isPlaying||previewPaused||previewCurrentTick)progress(previewCurrentTick);
        request();
    }
    function updateLegend(){
        const legend=el('blockLegend');
        const mask=mode.startsWith('rs:')&&el('noteColors').checked?geo.noteMask:0;
        legend.hidden=!mask;
        if(!mask)return;
        const title=document.createElement('strong');
        title.textContent=t('blockBelow');
        legend.replaceChildren(title);
        RS_INS_BLOCKS.forEach(({java},i)=>{
            if(!(mask&(1<<i)))return;
            const item=document.createElement('span'),dot=document.createElement('span');
            item.className='legend-item';dot.className='legend-dot';
            dot.style.backgroundColor=WF_INSTRUMENT_COLORS[i];
            item.append(dot,t('base_'+java.slice(10)));
            legend.append(item);
        });
    }
    function updateBlockCount(){
        updateLegend();
        el('blockCount').textContent=layout?t(geo.blocks.length===layout.blocks.length?'blocks':'shown',{
            n:geo.blocks.length.toLocaleString(),total:layout.blocks.length.toLocaleString()
        }):'';
    }
    function localize(){
        for(const option of el('sliceLayer').options){
            option.textContent=option.value==='all'?t('allLayers'):t('through',{n:option.value});
        }
        updateBlockCount();
        hideTip();
        request();
    }
    let axisYaw,axisPitch,axisTheme;
    function drawAxis(){
        const theme=document.documentElement.dataset.theme;
        if(axisYaw===cam.yaw&&axisPitch===cam.pitch&&axisTheme===theme)return;
        axisYaw=cam.yaw;axisPitch=cam.pitch;axisTheme=theme;
        const {right,up,normal}=frame;
        axis.clearRect(0,0,152,152);
        axis.lineCap='round';axis.textAlign='center';axis.textBaseline='middle';
        axis.lineWidth=3;axis.font='bold 19px system-ui';
        const colors=document.documentElement.dataset.theme==='light'?['#d14450','#1d905b','#3474d2']:['#fa7788','#55d4a2','#64adff'];
        for(const i of [0,1,2].sort((a,b)=>normal[a]-normal[b])){
            const x=right[i],y=-up[i];
            if(x*x+y*y<.04)continue;
            axis.fillStyle=axis.strokeStyle=colors[i];
            axis.beginPath();axis.moveTo(76,76);axis.lineTo(76+x*43,76+y*43);axis.stroke();
            axis.fillText('XYZ'[i],76+x*63,76+y*63);
        }
        axis.beginPath();axis.arc(76,76,5,0,Math.PI*2);axis.fillStyle='#95a8bf';axis.fill();
    }
    // 播放高亮通常只改变实例属性，不应每一刻都重算相机、视锥和画家排序。
    let viewKey=null;
    function projectView(width,height,rect){
        const key=[cam.yaw,cam.pitch,cam.pivot,cam.distance,cam.zoom,cam.panX,cam.panY,
            width,height,rect.x,rect.y,rect.w,rect.h];
        if(frame&&!frame.walk&&cam.fit&&viewKey&&key.every((v,i)=>v===viewKey[i]))return frame;
        const next=cameraFrame(cam,geo,width,height,rect);
        key[2]=cam.pivot;key[3]=cam.distance;
        viewKey=key;return next;
    }
    let lastDraw=0;
    function scheduledDraw(now){
        if(now-lastDraw<visualQuality.profile.interval-1){raf=requestAnimationFrame(scheduledDraw);return;}
        lastDraw=now;draw();
    }
    function draw(snapshot=false){
        raf=0;
        if(wrapper.hidden||wrapper.closest('.empty')||!canvas.clientWidth||gl?.isContextLost())return;
        const start=performance.now(),bounds=canvas.getBoundingClientRect(),stageRect=stage.getBoundingClientRect();
        const width=bounds.width,height=bounds.height;
        visualQuality.watch();
        const ratio=Math.min(window.devicePixelRatio||1,snapshot?2:visualQuality.profile.dpr,Math.sqrt(5400000/(width*height)));
        const w=Math.round(width*ratio),h=Math.round(height*ratio);
        if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
        const tools=el('cameraTools').getBoundingClientRect();
        const info=el('sceneInfo').getBoundingClientRect();
        const padTop=Math.max(stageRect.top,tools.bottom,info.bottom)+6;
        const padBottom=stageRect.bottom-(el('gestureHint').offsetHeight?27:6);
        const rect={
            x:stageRect.left-bounds.left+stageRect.width/2,
            y:(padTop+padBottom)/2-bounds.top,
            w:Math.max(100,(stageRect.width-(stageRect.width>580?116:70))*.96),
            h:Math.max(60,(padBottom-padTop)*.91)
        };
        if(!player&&keys.size){
            if(frame&&cam.fit)advanceCamera(start);else request();
        }
        if(!player&&follow.checked&&target&&cam.fit){
            if(!pinned)hideTip();else el('hoverFrame').hidden=true;
            // 透视在世界坐标中跟随；正交继续使用像素偏移。
            const from=cam.perspective?cam.pivot:[cam.panX,cam.panY];
            const delta=from.map((v,i)=>v-target[i]);
            const pixels=Math.hypot(...delta)*(cam.perspective?frame.scale/cam.distance:1);
            const lag=reduced.matches?0:Math.min(Math.exp(-(start-followClock)/95),
                Math.min(rect.w,rect.h)*.4/Math.max(1,pixels));
            followClock=start;
            const moving=pixels*lag>.8;
            const next=moving?target.map((v,i)=>v+delta[i]*lag):target;
            if(cam.perspective)cam.pivot=next;
            else [cam.panX,cam.panY]=next;
            if(moving)request();else target=null;
        }
        const firstFrame=!frame;
        if(player){
            advanceWalk(start);
            rect.w=stageRect.width;rect.h=Math.max(90,padBottom-padTop);
            frame=walkFrame(player,width,height,rect,geo);
            if(cross.style.left!==rect.x+'px')cross.style.left=rect.x+'px';
            if(cross.style.top!==rect.y+'px')cross.style.top=rect.y+'px';
        }else frame=projectView(width,height,rect);
        if(!player&&pendingZoom){
            const {factor,x,y}=pendingZoom;
            pendingZoom=null;
            applyZoom(factor,x,y);
            frame=projectView(width,height,rect);
        }
        // 新几何的坐标投影就绪后，再将跟随目标移到这一版的发声方块。
        if(!player&&firstFrame&&follow.checked)focusCurrent();
        animateControls(start);
        frame.skipShadows=!snapshot&&!visualQuality.profile.shadows;
        const ground=!!layout&&el('structureFormat').value==='world'&&el('groundToggle').checked;
        try{
            const floorSide=ground&&frame.eye?.[1]<0?'below':ground;
            render(frame,geo,active,el('softLight').checked,el('gridToggle').checked,ground,materials.forView(geo.blocks,floorSide));
        }catch(error){
            console.warn(error);notify('failed3d');return;
        }
        if(!player)drawAxis();
    }
    function request(){
        if(!wrapper.hidden&&!raf)raf=requestAnimationFrame(scheduledDraw);
    }
    function resize(){cam.fit=0;target=null;hideTip();request();}
    function focusPlaying(ids){
        if(player||!frame||!ids?.length||!cam.fit)return;
        let center=blockPosition(geo.blocks[ids[0]]),scale=Math.min(44,frame.rect.w/10);
        if(geo.keyboard){
            let low=Infinity,high=-Infinity;
            for(const id of ids){
                const key=geo.piano.get(geo.blocks[id].pianoKey);
                low=Math.min(low,key.z0);high=Math.max(high,key.z1);
            }
            const {x,y,depth,height}=geo.keyboard;
            center=[x,y,(low+high)/2];
            // 不因单音和和弦交替反复推拉；遇到大跨度才适当退后。
            scale=Math.min(38,frame.rect.w/Math.max(32,high-low+10),frame.rect.h/(depth+height));
            if(!cam.perspective)scale=Math.max(cam.fit,scale);
        }
        if(!target)followClock=performance.now();
        if(cam.perspective){
            target=center;
            cam.distance=geo.keyboard?frame.scale/scale:Math.min(cam.distance,frame.scale/scale);
            request();return;
        }
        const point=frame.project(...center);
        const zoom=geo.keyboard?scale/cam.fit:Math.max(cam.zoom,scale/cam.fit);
        // 一帧内可能经过多个 Tick；投影对应的是上一帧的比例，而非待绘制的 zoom。
        const ratio=cam.fit*zoom/frame.scale;
        target=[(frame.ox-point[0])*ratio,(frame.oy-point[1])*ratio];
        cam.zoom=zoom;
        request();
    }
    function progress(tick){
        if(!layout||wrapper.hidden||!currentNotes.length)return;
        // 暂停时固定当前刻的高亮，继续播放时重新计时。两次更新可能处于同一刻。
        const playbackChanged=lastPlaying!==isPlaying;
        if(!playbackChanged&&tick===lastTick)return;
        if(geo.moving?.length)syncControls(tick);
        lastTick=tick;
        lastPlaying=isPlaying;
        const playing=geo.ticks.get(tick);
        if(geo.piano){
            // events 已给出该刻的完整键位，不沿用音符盒的 135ms 余辉。暂停和停止均松键。
            sounding=isPlaying?playing:null;
            const previous=active;
            updateActive();
            if(playing&&follow.checked&&(active!==previous||!isPlaying&&!playbackChanged))focusPlaying(playing);
            return;
        }
        // 电路状态按当前刻查表，音符闪烁则可越过空拍；只合并提交同一帧的最终状态。
        if(playing||!isPlaying||isDraggingProgress){
            clearTimeout(noteTimer);
            sounding=playing||null;
            if(playing&&follow.checked)focusPlaying(playing);
            if(playing&&isPlaying)noteTimer=setTimeout(()=>{
                sounding=null;updateActive();
            },135);
        }
        const power=geo.power?.get(tick)||null;
        if(playing||!isPlaying||isDraggingProgress||powered!==power){
            powered=power;updateActive();
        }
    }
    function updateActive(){
        const next=new Set(sounding);
        if(powered)for(const id of powered)next.add(id);
        if(active.size===next.size){
            let same=true;
            for(const id of next)if(!active.has(id)){same=false;break;}
            if(same)return;
        }
        if(geo.piano){
            setPianoKeys(geo,active,next);
            const b=geo.blocks[hover];
            if(b?.pianoKey!=null&&!player&&frame)outlineBlock(b);
        }
        active=next;request();
    }
    function clearHighlight(){
        clearTimeout(noteTimer);
        if(geo.moving?.length){
            pressed=false;buttonUntil=0;motionTime=performance.now();request();
        }
        lastTick=null;sounding=powered=null;
        if(active.size)updateActive();
    }
    function clearSelection(){
        hideTip();
        clearHighlight();
    }
    function focusCurrent(){
        focusPlaying(geo.ticks.get(previewCurrentTick)||geo.ticks.values().next().value);
    }
    follow.addEventListener('change',()=>{
        if(follow.checked)focusCurrent();
        else setCamera(false);
    });
    // 切换视角、窗口缩放后，下一帧才有正确的投影中心和适配比例。
    function zoom(factor,x,y){
        endFollow();hideTip();
        if(frame&&cam.fit)applyZoom(factor,x,y);
        else pendingZoom={factor:(pendingZoom?.factor??1)*factor,x,y};
        request();
    }
    function pan(dx,dy){
        endFollow();
        if(!cam.perspective){cam.panX+=dx;cam.panY+=dy;return;}
        if(!frame?.eye||!cam.pivot)return;
        // 拖动的像素量换算为焦点平面上的世界距离，远近物体因深度不同产生视差。
        const {right,up}=cameraAxes(cam),unit=cam.distance/frame.scale;
        cam.pivot=cam.pivot.map((v,i)=>v+unit*(dy*up[i]-dx*right[i]));
    }
    function applyZoom(factor,x=frame.rect.x,y=frame.rect.y){
        if(cam.perspective){
            // 沿指针射线移动相机，镜头焦距与投影中心保持不变。
            const next=clamp(cam.distance/factor,.35,Math.max(80,cam.maxDistance));
            const k=1-next/cam.distance;
            pan((frame.ox-x)*k,(frame.oy-y)*k);
            cam.distance=next;return;
        }
        const next=clamp(cam.zoom*factor,.15,Math.max(5,280/cam.fit)),k=next/cam.zoom;
        cam.panX+=(x-frame.rect.x-cam.panX)*(1-k);
        cam.panY+=(y-frame.rect.y-cam.panY)*(1-k);
        cam.zoom=next;
    }
    function orbit(x,y){
        endFollow();
        if(!movable()){el('camera').value='iso';updateGestureHint();}
        cam.yaw-=x*.009;cam.pitch=clamp(cam.pitch+y*.009,cam.perspective?-1.54:.13,Math.PI*.5);
        hideTip();request();
    }
    function blockPosition(b){
        const key=geo.piano?.get(b.pianoKey);
        return [b.x+.5,b.y*(1+geo.separation)+.5-(key?.down?1:0),b.z+.5];
    }
    function blockCenter(b){return frame.project(...blockPosition(b));}
    let pinned=false;
    function hideTip(){
        pinned=false;
        tip.classList.remove('pinned');
        el('hoverFrame').hidden=true;
        clearTimeout(pickingTimer);
        hover=-1;tip.hidden=true;
    }
    // 单独绘制选中框，无需为一次悬停重新提交整条电路。
    function outlineBlock(b){
        const box=el('hoverFrame'),points=[];
        const key=geo.piano?.get(b.pianoKey);
        const left=key?.x0??b.x,right=key?.x1??b.x+1;
        const y=blockPosition(b)[1]-.5;
        const bottom=key&&!geo.separation?Math.min(...key.parts.map(p=>p.cy))-.5:y;
        const top=key&&!geo.separation?Math.max(...key.parts.map(p=>p.cy))+.5:y+1;
        for(let i=0;i<8;i++)points.push(frame.project(i&1?right:left,i&2?top:bottom,i&4?(key?.z1??b.z+1):(key?.z0??b.z)));
        if(frame.eye&&points.some(p=>1-p[2]<frame.near)){box.hidden=true;return;}
        const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
        const x0=Math.max(0,Math.floor(Math.min(...xs))-3),y0=Math.max(0,Math.floor(Math.min(...ys))-3);
        const w=Math.min(frame.width,Math.ceil(Math.max(...xs))+3)-x0;
        const h=Math.min(frame.height,Math.ceil(Math.max(...ys))+3)-y0;
        if(w<=0||h<=0){box.hidden=true;return;}
        const scale=Math.min(2,devicePixelRatio||1);
        Object.assign(box.style,{left:x0+'px',top:y0+'px',width:w+'px',height:h+'px'});
        box.width=Math.ceil(w*scale);box.height=Math.ceil(h*scale);
        const ctx=box.getContext('2d');
        ctx.setTransform(scale,0,0,scale,-x0*scale,-y0*scale);
        ctx.beginPath();
        for(let i=0;i<8;i++)for(const axis of [1,2,4]){
            if(i&axis)continue;
            ctx.moveTo(points[i][0],points[i][1]);ctx.lineTo(points[i|axis][0],points[i|axis][1]);
        }
        ctx.strokeStyle='#3727098c';ctx.lineWidth=2.5;ctx.stroke();
        ctx.strokeStyle='#ffe99c';ctx.lineWidth=1.25;ctx.stroke();
        box.hidden=false;
    }
    function blockTick(b){
        if(!currentNotes.length||!b)return;
        if(b.t==='noteblock')return b.rsTick??b.tick;
        if(b.pianoKey!=null)return geo.piano.get(b.pianoKey).tick;
    }
    function showDetails(b,title,tick){
        pinned=true;
        tip.classList.add('pinned');
        tip.replaceChildren();
        const add=(tag,cls,text,parent=tip)=>{
            const node=document.createElement(tag);
            node.className=cls;node.textContent=text;parent.append(node);return node;
        };
        const head=add('div','tip-head','');
        add('strong','',title,head);
        const close=add('button','link',t('cd86'),head);
        close.onclick=()=>{hideTip();canvas.focus({preventScroll:true});};
        if(b.t==='noteblock'){
            add('div','',t('blockSound',{name:instrumentLabel(b.ins)}));
            add('div','',t('blockPitch',{pitch:getNoteName(b.note+RS_KEY_MIN),n:b.note}));
        }
        const seq=b.index!=null?t('blockPosition',{n:b.index+(geo.piano?1:3)})+' · ':'';
        add('div','tip-meta',seq+'X '+b.x+'   Y '+b.y+'   Z '+b.z+(tick==null?'':'   ·   Tick '+tick));
        if(b.command)add('pre','',b.command);
        if(b.t==='sign'&&b.text)add('pre','',b.text.replace(/§./g,''));
        if((b.t==='noteblock'||b.pianoKey!=null)&&tick!=null&&!isStale()){
            const jump=add('button','primary tip-seek',t('blockSeek',{n:tick}));
            if(player&&locked)jump.textContent+=' · J';
            jump.onclick=()=>{
                if(isStale()||wrapper.hidden)return;
                seekToTick(tick);
                if(!tick&&!isPlaying)progress(0);
            };
        }
        tip.hidden=false;tip.scrollTop=0;
    }
    function inspect(p,select=false){
        if(!frame||!geo.blocks.length)return;
        if(frame.eye?.[1]<0&&el('structureFormat').value==='world'&&el('groundToggle').checked){hideTip();return;}
        hover=pickBlock(frame,geo.boxes,p.x,p.y);
        // 全景时拉杆底座只有几像素。只在琴身或空白处吸附，告示牌等精确命中优先。
        const lever=geo.pianoLever,hit=geo.blocks[hover];
        if(lever&&!player&&(!hit||hit.t==='solid'&&hit.pianoKey==null)){
            const [x,y,d]=frame.project(lever.cx,lever.cy,lever.cz);
            if((!frame.eye||1-d>=frame.near)&&Math.hypot(p.x-x,p.y-y)<=12&&
                pickBlock(frame,geo.boxes,x,y)===lever.index)hover=lever.index;
        }
        if(hover<0){hideTip();return;}
        const b=geo.blocks[hover];
        if(select&&(b.t==='lever'||b.t==='button')&&currentNotes.length){
            controlTap=true;hideTip();
            if(b.t==='button'){
                motionTime=performance.now();buttonUntil=motionTime+160;request();
            }
            el('playBtn').click();
            return;
        }
        if(!player)outlineBlock(b);
        const solid=geo.piano?(b.pianoKey!=null?'pianoKey':'pianoCase'):'support';
        let title=t(b.t==='solid'?solid:b.t);
        // 通用音名函数以 C0 为零，MIDI 的 C0 是 12。
        if(b.pianoKey!=null)title+=' · '+getNoteName(b.pianoKey-12)+' (MIDI '+b.pianoKey+')';
        if(!select&&b.t==='noteblock')title+=' · '+instrumentLabel(b.ins)+' / '+getNoteName(b.note+RS_KEY_MIN)+' ('+b.note+')';
        if(b.t==='instrument')title+=' · '+RS_INS_BLOCKS[b.ins].java.replace('minecraft:','');
        if(b.block)title+=' · '+b.block.replace('minecraft:','');
        if(b.delay)title+=' · '+b.delay+' rt';
        if(b.t==='chain')title+=' #'+(b.index+1);
        if(b.t==='repeater')title+=' · '+t('repeaterOutput',{axis:commandAxes[repeaterOutput(b)]});
        else if(b.facing!=null&&commandAxes[commandFacingId(b.facing)])title+=' · '+commandAxes[commandFacingId(b.facing)];
        const tick=blockTick(b);
        if(select&&(b.t==='noteblock'||b.t==='sign'||b.index!=null||b.pianoKey!=null)){
            showDetails(b,title,tick);
            return;
        }
        if(tick!=null)title+=' · Tick '+tick;
        tip.textContent=title+'\nX '+b.x+'   Y '+b.y+'   Z '+b.z;
        tip.hidden=false;
    }
    function pointer(e){
        const r=canvas.getBoundingClientRect();
        return {x:e.clientX-r.left,y:e.clientY-r.top};
    }
    const held=new Map();
    let drag=0;
    document.addEventListener('contextmenu',e=>{
        if(e.target===canvas||player&&(document.pointerLockElement===canvas||wrapper.contains(e.target)))e.preventDefault();
    },true);
    canvas.addEventListener('pointerdown',e=>{
        if(player){
            if(look||e.button!==0&&e.button!==2)return;
            if(e.button===2)e.preventDefault();
            canvas.focus({preventScroll:true});
            if(e.pointerType==='touch')hud.classList.add('touch');
            if(locked){interact();return;}
            look={id:e.pointerId,x:e.clientX,y:e.clientY,travel:0};
            canvas.setPointerCapture(e.pointerId);return;
        }
        if(movable())canvas.focus({preventScroll:true});
        held.set(e.pointerId,pointer(e));canvas.setPointerCapture(e.pointerId);
        controlTap=false;
        drag=held.size>1?10:0;
        hideTip();
    });
    canvas.addEventListener('pointermove',e=>{
        if(player){
            if(look?.id!==e.pointerId||locked)return;
            const x=e.clientX-look.x,y=e.clientY-look.y;
            look.x=e.clientX;look.y=e.clientY;look.travel+=Math.hypot(x,y);
            if(look.travel>3)rotateWalk(x,y,e.pointerType==='touch'?.005:.004);
            return;
        }
        const p=pointer(e),old=held.get(e.pointerId);
        if(!old){
            if(!pinned&&!held.size&&e.pointerType==='mouse'){
                clearTimeout(pickingTimer);pickingTimer=setTimeout(()=>inspect(p),85);
            }
            return;
        }
        const dx=p.x-old.x,dy=p.y-old.y;
        drag+=Math.hypot(dx,dy);
        if(held.size>1){
            const other=[...held.values()].find(v=>v!==old);
            const len=Math.hypot(old.x-other.x,old.y-other.y);
            if(len>5)zoom(Math.hypot(p.x-other.x,p.y-other.y)/len,(old.x+other.x)/2,(old.y+other.y)/2);
            pan(dx*.5,dy*.5);
        }else if((e.buttons&6)||e.shiftKey){
            pan(dx,dy);
        }else if(drag>2)orbit(dx,dy);
        held.set(e.pointerId,p);request();
    });
    canvas.addEventListener('pointerleave',()=>{if(!pinned)hideTip();});
    wrapper.addEventListener('keydown',e=>{
        if(e.key==='Escape'&&pinned){hideTip();canvas.focus({preventScroll:true});}
    });
    canvas.addEventListener('lostpointercapture',e=>{
        if(look?.id===e.pointerId)look=null;
        held.delete(e.pointerId);
    });
    canvas.addEventListener('pointerup',e=>{
        if(player){
            if(look?.id===e.pointerId&&look.travel<6)interact(pointer(e));
            if(look?.id===e.pointerId)look=null;
            return;
        }
        if(held.size===1&&drag<5&&e.button===0){
            inspect(pointer(e),true);
        }
        held.delete(e.pointerId);
    });
    canvas.addEventListener('dblclick',e=>{
        if(player||controlTap)return;
        endFollow();
        const p=pointer(e);inspect(p);
        if(hover===-1){setCamera();return;}
        const b=geo.blocks[hover];
        if(cam.perspective){
            cam.pivot=blockPosition(b);
            cam.distance=clamp(cam.distance/1.5,1.6,Math.max(1.6,frame.scale/50));
            endFollow();hideTip();request();return;
        }
        const q=blockCenter(b);
        const next=clamp(Math.max(cam.zoom*1.5,50/cam.fit),.5,Math.max(5,280/cam.fit));
        cam.panX=(frame.ox-q[0])*next/cam.zoom;cam.panY=(frame.oy-q[1])*next/cam.zoom;
        cam.zoom=next;endFollow();hideTip();request();
    });
    canvas.addEventListener('wheel',e=>{
        e.preventDefault();
        const p=pointer(e);
        if(player)return;
        zoom(Math.exp(-clamp(e.deltaY*(e.deltaMode===1?15:1),-160,160)*.0025),p.x,p.y);
    },{passive:false});
    canvas.addEventListener('keydown',e=>{
        if(player)return;
        const move={ArrowLeft:[-8,0],ArrowRight:[8,0],ArrowUp:[0,-8],ArrowDown:[0,8]}[e.key];
        if(move){
            endFollow();
            if(e.shiftKey){pan(move[0]*3,move[1]*3);request();}
            else orbit(...move);
        }else if(e.key==='+'||e.key==='=')zoom(1.25);
        else if(e.key==='-')zoom(.8);
        else if(e.key.toLowerCase()==='f'||e.key==='Home')el('fit').click();
        else return;
        e.preventDefault();
    });
    el('camera').addEventListener('change',()=>{
        setCamera();
        if(movable())canvas.focus({preventScroll:true});
    });
    el('fit').addEventListener('click',()=>{
        if(player){resetInput();player.reset();flightUI();hideTip();canvas.focus({preventScroll:true});request();return;}
        endFollow();setCamera();
        if(movable())canvas.focus({preventScroll:true});
    });
    el('zoomIn').addEventListener('click',()=>zoom(1.28));
    el('zoomOut').addEventListener('click',()=>zoom(1/1.28));
    for(const id of ['gridToggle','groundToggle','softLight',...overlayControls])el(id).addEventListener('change',request);
    el('noteColors').addEventListener('change',updateLegend);
    el('axisToggle').onchange=function(){el('axis').hidden=!this.checked;request();};
    el('sliceLayer').addEventListener('change',function(){
        display.setLayer(mode,this.value);setCamera(false);rebuild();
    });
    el('sliceHeight').addEventListener('change',function(){
        if(this.value!=='')this.value=Math.round(clamp(this.valueAsNumber,0,Number(this.max)));
        display.setLayer(mode,this.value);
        setCamera(false);rebuild();
    });
    el('showSupports').addEventListener('change',rebuild);
    let explodeRequest=0;
    el('explode').addEventListener('input',function(){
        el('explodeValue').value=this.value;
        if(!explodeRequest)explodeRequest=requestAnimationFrame(()=>{
            explodeRequest=0;setCamera(false);rebuild();
        });
    });
    el('snapshot').addEventListener('click',()=>{
        if(raf)cancelAnimationFrame(raf);
        draw(true);
        if(visualQuality.level)request();
        const r=stage.getBoundingClientRect(),c=canvas.getBoundingClientRect();
        const ratio=canvas.width/c.width,out=document.createElement('canvas');
        out.width=Math.round(r.width*ratio);out.height=Math.round(r.height*ratio);
        out.getContext('2d').drawImage(canvas,(c.left-r.left)*ratio,(c.top-r.top)*ratio);
        out.toBlob(blob=>{
            if(blob)downloadBinary(blob,(originalFileName||'noteblock')+'-3d.png','image/png');
        },'image/png');
    });
    canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();notify('failed3d');});
    canvas.addEventListener('webglcontextrestored',()=>{
        try{render=makeGLRenderer(gl);notify('');request();}
        catch(error){console.warn(error);notify('failed3d');}
    });
    const observer=new ResizeObserver(resize);
    observer.observe(stage);observer.observe(wrapper);
    return {setLayout,resize,progress,clearHighlight,clearSelection,request,notify,localize,exitWalk(){toggleWalk(false);stopCamera();}};
}
