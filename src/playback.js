'use strict';
// 两个播放器共用解码、播放时钟、循环与音源。可视化和按钮状态由各界面更新。
function decodeSamples(){
    const plain=lz77Decode(base91Decode(SAMPLE_LZ91),SAMPLE_RAW_LEN);
    let off=SAMPLE_NAMES.length*2;
    if(plain.length!==SAMPLE_RAW_LEN||off>plain.length)throw Error('Invalid embedded audio table');
    const out=Object.create(null);
    for(let i=0;i<SAMPLE_NAMES.length;i++){
        const len=plain[i*2]|(plain[i*2+1]<<8);
        if(off+len>plain.length)throw Error('Invalid embedded audio length');
        out[SAMPLE_NAMES[i]]=plain.slice(off,off+len);
        off+=len;
    }
    if(off!==plain.length)throw Error('Invalid embedded audio length');
    return out;
}
const sampleBuffers=Object.create(null);
let samplesPreloaded=false,sampleLoadPromise=null,sampleStatus='idle',sampleReason=null;
let audioChainFailure=null,audioResumeAttempt=0;
function getAudioSampleState(){
    const missing=SAMPLE_NAMES.filter(name=>!sampleBuffers[name]);
    return Object.freeze({status:sampleStatus,reason:sampleReason,loaded:SAMPLE_NAMES.length-missing.length,
        total:SAMPLE_NAMES.length,missing:Object.freeze(missing),
        canRetry:sampleStatus==='partial'||sampleStatus==='failed'||sampleStatus==='unsupported'});
}
function publishAudioSampleState(status,reason=null){
    sampleStatus=status;
    sampleReason=reason;
    const state=getAudioSampleState();
    document.dispatchEvent(new CustomEvent('cbnote:audio-samples',{detail:state}));
    return state;
}
async function decodeMissingAudioSamples(ctx,missing){
    let samples;
    try{samples=decodeSamples();}
    catch(error){console.warn(t("071f"),error);return 'bank';}
    // A stalled decoder must not leave preview and WAV export waiting indefinitely.
    const deadline=Date.now()+8000;
    for(const name of missing){
        if(Date.now()>=deadline)break;
        let timer;
        try{
            const bytes=samples[name];
            if(!bytes?.byteLength)throw Error('Empty embedded audio sample');
            // Support both current and callback-based Web Audio decoders.
            const decoded=await new Promise((resolve,reject)=>{
                timer=setTimeout(()=>reject(Error('Audio decode timed out')),Math.min(4000,deadline-Date.now()));
                const result=ctx.decodeAudioData(bytes.buffer,resolve,reject);
                if(result)result.then(resolve,reject);
            });
            if(!decoded?.length||!decoded.numberOfChannels||!Number.isFinite(decoded.sampleRate)||
                decoded.sampleRate<=0)throw Error('Invalid decoded audio sample');
            sampleBuffers[name]=decoded;
        }catch(error){console.warn(t("2763",{name}),error);}
        finally{clearTimeout(timer);}
    }
    return SAMPLE_NAMES.some(name=>!sampleBuffers[name])?'decode':null;
}
function beginAudioSampleLoad(){
    audioChainFailure=null;
    // Install the shared promise before dispatching the loading event.
    sampleLoadPromise=Promise.resolve().then(async()=>{
        const ctx=ensureAudioChain();
        const {missing}=getAudioSampleState();
        const reason=ctx?(missing.length?await decodeMissingAudioSamples(ctx,missing):null):audioChainFailure;
        return audioChainFailure||reason;
    }).then(reason=>{
        sampleLoadPromise=null;
        samplesPreloaded=true;
        const {loaded}=getAudioSampleState();
        const status=reason==='unsupported'?'unsupported':reason==='context'?'failed':
            !reason?'ready':loaded?'partial':'failed';
        return publishAudioSampleState(status,reason);
    });
    publishAudioSampleState('loading');
    return sampleLoadPromise;
}
function preloadAllSamples(){
    return sampleLoadPromise||(samplesPreloaded?Promise.resolve(getAudioSampleState()):beginAudioSampleLoad());
}
function retryAudioSamples(){
    return sampleLoadPromise||(sampleStatus==='ready'?Promise.resolve(getAudioSampleState()):beginAudioSampleLoad());
}
let previewContext=null,previewNotes=[],previewSongLength=0,previewCurrentTick=0,previewHarpOnly=false,previewVolume=1,previewSpeed=1.0,activeSources=[],isPlaying=false,cachedOctaveShift=0;
// A paused first tick still owns its selection, even though its position is zero.
let previewPaused=false;
let masterGain=null,limiterNode=null,softClipper=null;
function reportAudioChainFailure(reason,error){
    if(error)console.warn(error);
    if(audioChainFailure!==reason){
        audioChainFailure=reason;
        if(!sampleLoadPromise)publishAudioSampleState(reason==='unsupported'?'unsupported':'failed',reason);
    }
    return null;
}
function ensureAudioChain(){
    if(audioChainFailure)return null;
    if(previewContext&&previewContext.state!=='closed')return previewContext;
    const AudioContext=window.AudioContext||window.webkitAudioContext;
    if(typeof AudioContext!=='function')return reportAudioChainFailure('unsupported');
    let ctx;
    try{
        ctx=new AudioContext();
        if(typeof ctx.decodeAudioData!=='function'){
            void Promise.resolve(ctx.close?.()).catch(()=>{});
            return reportAudioChainFailure('unsupported');
        }
        connectAudioChain(ctx);
        previewContext=ctx;
        return ctx;
    }catch(error){
        try{void Promise.resolve(ctx?.close?.()).catch(()=>{});}catch(_){}
        return reportAudioChainFailure('context',error);
    }
}
function connectAudioChain(ctx){
    const gain=ctx.createGain();
    gain.gain.value=1.0;
    const limiter=ctx.createDynamicsCompressor();
    limiter.threshold.value=-2;
    limiter.knee.value=3;
    limiter.ratio.value=20;
    limiter.attack.value=0.001;
    limiter.release.value=0.1;
    const clipper=ctx.createWaveShaper();
    const n=8192;
    const curve=new Float32Array(n);
    const threshold=0.85;
    for(let i=0;i<n;i++){
        const x=(i/(n-1))*2-1;
        if(Math.abs(x)<=threshold)curve[i]=x;
        else{
            const sign=Math.sign(x);
            const over=(Math.abs(x)-threshold)/(1-threshold);
            curve[i]=sign*(threshold+(1-threshold)*Math.tanh(over));
        }
    }
    clipper.curve=curve;
    clipper.oversample='4x';
    gain.connect(limiter);
    limiter.connect(clipper);
    clipper.connect(ctx.destination);
    masterGain=gain;
    limiterNode=limiter;
    softClipper=clipper;
}
// Start resume() in the user gesture, independently of decoding. A browser can
// leave its promise pending indefinitely when autoplay permission is denied.
function resumePreviewAudio(ctx){
    if(!ctx||ctx.state==='closed')return Promise.resolve(false);
    if(ctx.state==='running')return Promise.resolve(true);
    if(window.navigator?.userActivation?.hasBeenActive===false)return Promise.resolve(false);
    const attempt=++audioResumeAttempt,notes=currentNotes;
    const current=()=>attempt===audioResumeAttempt&&ctx===previewContext&&notes===currentNotes;
    return new Promise(resolve=>{
        let completed=false;
        const finish=ok=>{
            if(completed)return;
            completed=true;
            clearTimeout(timer);
            ctx.removeEventListener?.('statechange',running);
            resolve(ok&&current());
        };
        const running=()=>{if(ctx.state==='running')finish(true);};
        const failed=error=>{
            if(!completed&&current()&&error?.name!=='NotAllowedError')
                reportAudioChainFailure('context',error);
            finish(false);
        };
        const timer=setTimeout(()=>finish(false),2000);
        ctx.addEventListener?.('statechange',running);
        try{void Promise.resolve(ctx.resume()).then(running,failed);}
        catch(error){failed(error);}
    });
}
function prepareAudioPlayback(){
    const ctx=ensureAudioChain();
    if(ctx?.state==='running')return Object.keys(sampleBuffers).length>0;
    void resumePreviewAudio(ctx);
    return false;
}
function playNoteSynthesizer(note,when){
    const {soundName,playbackRate,gain:noteGain}=previewNoteParams(note,cachedOctaveShift,previewHarpOnly);
    const volume=previewVolume*noteGain;
    const buffer=sampleBuffers[soundName];
    if(!buffer)return;
    const ctx=ensureAudioChain();
    if(!ctx)return;
    const now=ctx.currentTime;
    const source=ctx.createBufferSource();
    source.buffer=buffer;
    source.playbackRate.value=playbackRate;
    const gain=ctx.createGain();
    gain.gain.value=volume;
    source.connect(gain);
    gain.connect(masterGain);
    source.start(when??now);
    if(when>now)pendingAudio.set(source,when);
    activeSources.push(source);
    source.onended=()=>{
        pendingAudio.delete(source);
        const idx=activeSources.indexOf(source);
        if(idx!==-1)activeSources.splice(idx,1);
    };
}
// Studio 提前向音频线程提交一小段音符。显示刻仍由原来的时钟推进，不提前点亮方块。
const pendingAudio=new Map();
let audioThrough=-1,audioOrigin=0;
function cancelScheduledAudio(){
    for(const [source,when] of pendingAudio){
        if(when>previewContext.currentTime)source.stop();
    }
    pendingAudio.clear();audioThrough=-1;
}
function scheduleAudioWindow(tick){
    const ctx=previewContext;
    if(!ctx||ctx.state!=='running')return;
    const duration=previewTimePerTick/previewSpeed;
    if(!(duration>0))return;
    const now=ctx.currentTime;
    if(audioThrough<0){
        audioOrigin=now+(playbackStartTime-performance.now())/1000;
        audioThrough=tick-1;
    }
    for(const [source,when] of pendingAudio)if(when<=now)pendingAudio.delete(source);
    // 返回后台标签时不追播数分钟的过期音符；普通主线程尖峰由已排队的音符覆盖。
    const ahead=visualQuality.level?180:115;
    const end=Math.min(previewSongLength-1,tick+Math.min(128,Math.floor(ahead/duration)));
    const start=Math.max(audioThrough+1,tick-Math.min(32,Math.floor(150/duration)));
    for(let i=start;i<=end;i++){
        const notes=previewNotesByTick.get(i);
        if(!notes)continue;
        const when=Math.max(now,audioOrigin+i*duration/1000);
        for(const note of notes)playNoteSynthesizer(note,when);
    }
    audioThrough=Math.max(audioThrough,end);
}
function playNoteAtTick(tick){
    if(typeof visualQuality!=='undefined')scheduleAudioWindow(tick);
    else{
        const notes=previewNotesByTick.get(tick);
        if(notes)for(const note of notes)playNoteSynthesizer(note);
    }
    highlightPlayingCommand(tick);
}
function highlightPlayingCommand(tick){
    if(window._lastHighlighted){
        for(const idx of window._lastHighlighted){
            const el=document.getElementById(`cmd-block-${idx}`);
            if(el)el.classList.remove('playing');
        }
    }
    if(typeof lowPerformanceMode!=='undefined'&&lowPerformanceMode){window._lastHighlighted=null;return;}
    const idxs=chainCmdByTick.get(tick);
    if(idxs&&idxs.length){
        for(const idx of idxs){
            const el=document.getElementById(`cmd-block-${idx}`);
            if(el)el.classList.add('playing');
        }
        window._lastHighlighted=idxs;
    }else window._lastHighlighted=null;
}
function performTick(){
    if(!isPlaying)return;
    if(previewCurrentTick>=previewSongLength){if(resumePreviewLoopAtEnd())return;stopPreview();document.getElementById('progressFill').style.width='0%';return;}
    const tickDuration=previewTimePerTick/previewSpeed;
    const realTickFloat=(performance.now()-playbackStartTime)/tickDuration;
    const realTickInt=Math.floor(realTickFloat);
    let nextTick=previewCurrentTick+1;
    const studioAudio=typeof visualQuality!=='undefined';
    if(studioAudio&&(realTickFloat-nextTick)*tickDuration>24)visualQuality.audioLate();
    if(realTickInt>nextTick){
        if(!studioAudio&&dropStatEnabled)dropStatAccum+=realTickInt-nextTick;
        nextTick=realTickInt;
    }
    if(nextTick>previewSongLength)nextTick=previewSongLength;
    previewCurrentTick=nextTick;
    if(previewCurrentTick<previewSongLength)playNoteAtTick(previewCurrentTick);
    updateProgressVisual(previewCurrentTick);
    if(!studioAudio&&dropStatEnabled){
        const now=performance.now();
        if(dropStatLastCheck===0)dropStatLastCheck=now;
        else if(now-dropStatLastCheck>=LOW_PERF_CHECK_INTERVAL){
            const ratio=LOW_PERF_CHECK_INTERVAL/(now-dropStatLastCheck);
            const dropPerSec=dropStatAccum*ratio;
            if(dropPerSec>=LOW_PERF_DROP_THRESHOLD)enterLowPerformanceMode();
            dropStatAccum=0;
            dropStatLastCheck=now;
        }
    }
    scheduleNextTick();
}
// 布局试听可指定换算后的循环起点；原谱和导出仍使用源刻号。
let previewLoopStart=null;
function previewLoopActive(){
    const start=previewLoopStart??currentLoop?.startTick;
    return !!(currentLoop?.enabled&&start>=0&&start<previewSongLength);
}
function resumePreviewLoopAtEnd(){
    if(!previewLoopActive())return false;
    const start=previewLoopStart??currentLoop.startTick,tickDuration=previewTimePerTick/previewSpeed;
    cancelScheduledAudio();
    previewCurrentTick=start;
    playbackStartTime=performance.now()-start*tickDuration;
    updateProgressVisual(start);
    playNoteAtTick(start);
    scheduleNextTick();
    return true;
}
function scheduleNextTick(){
    if(!isPlaying)return;
    if(previewCurrentTick>=previewSongLength){if(resumePreviewLoopAtEnd())return;stopPreview();document.getElementById('progressFill').style.width='0%';return;}
    const tickDuration=previewTimePerTick/previewSpeed;
    const nextTickTime=playbackStartTime+(previewCurrentTick+1)*tickDuration;
    const delay=Math.max(0,nextTickTime-performance.now());
    previewTimer=setTimeout(performTick,delay);
}
function pausePreviewClock(){
    cancelPendingPreview();
    if(!isPlaying)return false;
    stopPreviewClean();
    previewPaused=true;
    return true;
}
function stopPreviewClean(){
    cancelScheduledAudio();
    isPlaying=false;
    previewPaused=false;
    if(previewTimer){clearTimeout(previewTimer);previewTimer=null;}
}
