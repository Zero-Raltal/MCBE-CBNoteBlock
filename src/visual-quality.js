'use strict';
// Studio 的采样器独立于绘制频率：主动限帧不能被误判为页面卡顿。
function createVisualQuality(onChange){
    const profiles=[
        {dpr:2,interval:0,shadows:true},
        {dpr:1.5,interval:1000/40,shadows:true},
        {dpr:1,interval:1000/24,shadows:false}
    ];
    const storageKey='cbnote.autoQuality.v1',toggle=document.getElementById('autoQuality');
    try{toggle.checked=localStorage.getItem(storageKey)!=='off';}catch(_){}
    let level=0,raf=0,until=0,previous=0,start=0,slow=0,late=0,stable=0;
    function change(next){
        if(level===next)return;
        level=next;
        document.documentElement.classList.toggle('reduce-effects',level>0);
        onChange();
    }
    function reset(){
        if(raf)cancelAnimationFrame(raf);
        raf=until=previous=start=slow=late=stable=0;
        change(0);
    }
    function sample(now){
        raf=0;
        if(!toggle.checked||document.hidden)return;
        if(!start)start=now;
        if(previous&&now-previous>38)slow++;
        previous=now;
        if(now-start>=650){
            // 忽略偶发的单帧尖峰。连续四个稳定窗口才逐级恢复，避免反复重分配画布。
            if(slow>=3||late>=2){stable=0;change(Math.min(level+1,profiles.length-1));}
            else if(!slow&&!late){
                if(++stable>=4){stable=0;change(Math.max(0,level-1));}
            }else stable=0;
            start=now;slow=late=0;
        }
        if(level||isPlaying||now<until){if(!raf)raf=requestAnimationFrame(sample);}
        else previous=start=stable=0;
    }
    function watch(){
        if(!toggle.checked||document.hidden)return;
        until=performance.now()+850;
        if(!raf)raf=requestAnimationFrame(sample);
    }
    toggle.addEventListener('change',()=>{
        try{localStorage.setItem(storageKey,toggle.checked?'on':'off');}catch(_){}
        reset();if(toggle.checked)watch();
    });
    document.addEventListener('visibilitychange',()=>{reset();if(!document.hidden)watch();});
    return {watch,get level(){return level;},get profile(){return profiles[level];},
        audioLate(){if(toggle.checked&&!document.hidden){late++;watch();}}};
}
