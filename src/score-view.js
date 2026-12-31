'use strict';
// Read-only compatibility bindings for the existing player, visualizations and export UI.
// New interactions use scores.current (never a partially rendered file).
const scores=CBNoteCore.createScoreSession();
const emptyNotes=Object.freeze([]);
function beginFileLoad(){
    cancelPendingPreview();
    return scores.begin();
}
Object.defineProperties(window,{
    activeFileLoad:{get:()=>scores.active},
    currentFile:{get:()=>scores.view?.file??null},
    currentFileArrayBuffer:{get:()=>scores.view?.buffer??null},
    currentFileType:{get:()=>scores.view?.type??null},
    currentFileOrigin:{get:()=>scores.view?.file.origin??''},
    currentSongId:{get:()=>scores.view?.file.id??''},
    originalFileName:{get:()=>scores.view?.file.name??''},
    currentSongName:{get:()=>scores.view?displaySongName(scores.view.type,scores.view.score.songName):''},
    currentSongAuthor:{get:()=>scores.view?.score.songAuthor??''},
    currentLoop:{get:()=>scores.view?.score.loop??null},
    currentNotesMode:{get:()=>scores.view?.options.soundMode??''},
    currentNotes:{get:()=>scores.view?.score.notes??emptyNotes}
});
function stripFileExt(name){
    const s=String(name??'');
    const dot=s.lastIndexOf('.');
    return dot>0&&/^[A-Za-z][A-Za-z0-9]{0,7}$/.test(s.slice(dot+1))?s.slice(0,dot):s;
}
function musicFileType(name){
    const ext=name.toLowerCase().split('.').pop();
    return ext==='mid'||ext==='midi'?'midi':ext==='nbs'||ext==='cbnd'?ext:null;
}
function fileIdentity(path,origin,id,localFile){
    const base=String(path||'').split(/[\\/]/).pop();
    return {name:stripFileExt(base)||'song',origin,id:origin==='online'?String(id||''):'',localFile};
}
function cbndErrorText(err){
    if(err.code!=='CBND_TICK_RANGE')return err.message;
    const first=String(err.tick),limit=CBNoteCore.MAX_CBND_TICK;
    return ({
        'zh-CN':'CBND 仅支持第 0 至 '+limit+' 刻。第 '+first+' 刻超出范围，已停止导出和投稿。请缩短曲谱或选择其他格式。',
        'zh-TW':'CBND 僅支援第 0 至 '+limit+' 刻。第 '+first+' 刻超出範圍，已停止匯出及投稿。請縮短曲譜或選擇其他格式。',
        ja:'CBND で保存できる範囲は 0～'+limit+' ティックです。'+first+' は範囲外のため、出力と投稿を停止しました。曲を短くするか、別の形式を選んでください。'
    })[LANG]||'CBND supports ticks 0 to '+limit+'. Tick '+first+' is out of range. Export and upload stopped. Shorten the score or choose another format.';
}
// Both views supply UI options. The session owns the platform-specific compilation cache.
function matchesCompilation(snapshot,notes,options){
    return snapshot&&snapshot.notes===notes&&
        Object.keys(options).every(key=>snapshot.options[key]===options[key]);
}
function generateChainCmdsForPlatform(targetPlatform,options=readCommandOptions(targetPlatform)){
    return scores.commandsFor(targetPlatform,options);
}
function getScoreboardCommands(){
    return scoreboardCommands(getScoreboardName(),currentCommandPlatform());
}
function getExportData(targetPlatform){
    const options=readCommandOptions(targetPlatform);
    const chainCmds=matchesCompilation(visibleCompilation(),currentNotes,options)
        ?lastChainCmds:generateChainCmdsForPlatform(targetPlatform,options);
    return {...scoreboardCommands(options.scoreboardName,options.platform),chainCmds};
}
function scoreCBND(){
    if(!scores.current)throw new Error(t("915d"));
    try{
        return scores.encodeCBND();
    }catch(error){
        if(error.code==='CBND_TICK_RANGE')throw new Error(cbndErrorText(error),{cause:error});
        throw error;
    }
}
function apiBuildCBNDBytes(){return scoreCBND();}
async function doExportCBND(){
    try{downloadCBND(scoreCBND(),scores.current.file.name+'.cbnd');}
    catch(error){showToast(error.message,'error');}
}

function soundModeLabel(mode){
    if(mode==='harp')return 'Harp Only';
    if(mode==='custom')return t('99eb');
    return t(mode==='similar'?'4446':'3a2e');
}
// 参数调整沿用同一份文件和投稿草稿。失败时恢复已确认的映射和对齐设置。
function updateScoreOptions(options,render,saveView,{resetPlayer=false,position=previewCurrentTick}={}){
    const previous=scores.current;
    if(!previous)return false;
    const snap=document.getElementById('enableSnap');
    const wasPlaying=isPlaying;
    try{
        const candidate=scores.reconfigure(options,snap.checked);
        const reparsed=candidate.score!==previous.score;
        const restore=saveView();
        if(!scores.commit(candidate,()=>render(candidate,reparsed),restore))return false;
    }catch(error){
        const mode=previous.options.soundMode;
        const control=document.querySelector('input[name=soundMode][value="'+mode+'"]');
        if(control)control.checked=true;
        const custom=document.getElementById('customSoundInput');
        custom.disabled=mode!=='custom';
        custom.style.display=custom.disabled?'none':'inline-block';
        snap.checked=previous.snap;
        reportError(t('edaa')+scoreErrorText(error),{el:null});
        return false;
    }
    if(resetPlayer||scores.current.score!==previous.score){
        previewCurrentTick=Math.min(position,previewSongLength-1);
        updateProgressVisual(previewCurrentTick);
        if(wasPlaying)startPreview();
        else syncPreviewControls();
    }
    return true;
}

function scoreErrorText(error){
    const message=error?.message||String(error);
    switch(error?.code){
        case 'CBND_EOF':return t("d5f6");
        case 'CBND_START':return t("4027");
        case 'FILE_TYPE':return t("119c");
        case 'SCORE_EMPTY':return t("08f4");
        case 'INVALID_SCORE':
        case 'MIDI_INVALID':return t("46d5");
        case 'NBS_PARSE':return t("ec58")+message;
        case 'NBS_EMPTY':return t("653a");
        case 'NBS_TICK_RANGE':return ({
            'zh-CN':'音符刻号无效，无法导出 NBS。',
            'zh-TW':'音符刻號無效，無法匯出 NBS。',
            ja:'音符のティック位置が無効なため、NBS を出力できません。'
        })[LANG]||'Cannot export NBS because a note has an invalid tick.';
        case 'NBS_LOOP_RANGE':return ({
            'zh-CN':'NBS 循环起点必须在第 0 至 32767 刻之间。为保留循环，已停止导出。请调整起点或改用其他格式。',
            'zh-TW':'NBS 循環起點必須在第 0 至 32767 刻之間。為保留循環，已停止匯出。請調整起點或改用其他格式。',
            ja:'NBS のループ開始位置は 0～32767 ティックです。ループを保持するため出力を中止しました。開始位置か形式を変更してください。'
        })[LANG]||'NBS loop start must be between ticks 0 and 32767. Export stopped to avoid losing the loop. Adjust the start or choose another format.';
        case 'WAV_NO_SAMPLES':return t("4078");
        case 'WAV_EMPTY':return t("0b94");
        case 'WAV_TOO_LONG':return t("1348");
        default:return message;
    }
}

function escapeHtml(str){return String(str).replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));}
function getScoreboardName(){
    const el=document.getElementById('scoreboardName');
    return sanitizeScoreboardName(el?el.value:'t');
}
let previewNotesByTick=new Map();
let chainCmdByTick=new Map();

// Shared recovery messages for the two layouts. Keep audio diagnostics separate from texture requests.
const RECOVERY_WORDS={
    downloadInterrupted:['Download interrupted. Please try again.','下载中断，请重试。','下載中斷，請重試。','ダウンロードが中断されました。もう一度お試しください。'],
    cachedList:['Could not refresh the list. Showing the cached page.','列表更新失败，正在显示上次缓存的这一页。','清單更新失敗，正在顯示上次快取的這一頁。','一覧を更新できないため、保存したページを表示しています。'],
    previewBlocked:['Audio did not start. Click Play to try again.','未能启动音频，请再次点击播放。','未能啟動音訊，請再次點擊播放。','音声を再生できませんでした。再生ボタンでもう一度お試しください。'],
    samplesLoading:['Preparing preview. Press Stop to cancel.','正在准备试听，点击停止可取消。','正在準備試聽，點擊停止可取消。','試聴を準備しています。停止ボタンでキャンセルできます。'],
    retrySamples:['Retry','重试','重試','再試行'],
    dismissSamples:['Dismiss','关闭提示','關閉提示','閉じる'],
    samplesPartial:['Loaded {loaded}/{total} built-in sounds. Some notes may be silent. Structure generation still works.','内置音色已加载 {loaded}/{total}，部分音符可能无声。仍可生成结构。','內建音色已載入 {loaded}/{total}，部分音符可能無聲。仍可產生結構。','内蔵音色のうち {loaded}/{total} を読み込みました。一部の音が鳴りません。構造物は生成できます。'],
    samplesBank:['Could not read the built-in sounds. Reload the page. Structure generation still works.','无法读取内置音色，请刷新页面。仍可生成结构。','無法讀取內建音色，請重新整理頁面。仍可產生結構。','内蔵音色を読み取れません。ページを再読み込みしてください。構造物は生成できます。'],
    samplesDecode:['The browser could not decode the built-in sounds. Structure generation still works.','浏览器无法解码内置音色，当前无法试听。仍可生成结构。','瀏覽器無法解碼內建音色，目前無法試聽。仍可產生結構。','ブラウザーが内蔵音色をデコードできないため試聴できません。構造物は生成できます。'],
    samplesContext:['Audio playback is unavailable. Structure generation still works.','浏览器音频播放不可用。仍可生成结构。','瀏覽器音訊播放無法使用。仍可產生結構。','ブラウザーで音声を再生できません。構造物は生成できます。']
};
// Call only for the current, non-aborted selection. A transport can abort independently.
function downloadErrorText(error){
    return error?.kind==='cancelled'?t('downloadInterrupted'):apiErrorMessage(error);
}
function renderAudioSampleStatus(){
    const state=getAudioSampleState();
    const panel=document.getElementById('audioWarning');
    const waiting=pendingPreview&&!state.canRetry;
    panel.hidden=!waiting&&!state.canRetry;
    if(panel.hidden)return;
    const key=waiting?'samplesLoading':state.status==='partial'?'samplesPartial':state.reason==='bank'?'samplesBank':
        state.reason==='decode'?'samplesDecode':'samplesContext';
    document.getElementById('audioWarningText').textContent=t(key,{loaded:state.loaded,total:state.total});
    document.getElementById('retrySamples').hidden=!state.canRetry;
}
document.addEventListener('cbnote:audio-samples',renderAudioSampleStatus);
document.getElementById('retrySamples').onclick=()=>retryAudioSamples();
document.getElementById('dismissSamples').onclick=()=>{document.getElementById('audioWarning').hidden=true;};

// Share one pending play intent across the local button and the catalog. A
// stopped request must never start later, even after reimporting the same name.
let pendingPreview=null;
function syncPreviewControls(){
    const play=document.getElementById('playBtn');
    play.disabled=!!pendingPreview||!previewNotes.length;
    if(pendingPreview)play.setAttribute('aria-busy','true');
    else play.removeAttribute('aria-busy');
    document.getElementById('stopBtn').disabled=!(pendingPreview||isPlaying||previewPaused||previewCurrentTick);
}
function cancelPendingPreview(){
    if(!pendingPreview)return;
    pendingPreview=null;
    syncPreviewControls();
    renderAudioSampleStatus();
}
async function playPreviewOnClick(onBlocked){
    if(isPlaying||pendingPreview||!previewNotes.length)return;
    const ctx=ensureAudioChain();
    if(ctx?.state==='running'&&samplesPreloaded&&!sampleLoadPromise){
        if(!startPreview()){renderAudioSampleStatus();onBlocked?.();}
        return;
    }
    if(!ctx){renderAudioSampleStatus();onBlocked?.();return;}
    const request=pendingPreview={load:activeFileLoad,file:currentFile};
    syncPreviewControls();
    renderAudioSampleStatus();
    const [running,state]=await Promise.all([resumePreviewAudio(ctx),preloadAllSamples()]);
    if(pendingPreview!==request)return;
    cancelPendingPreview();
    if(request.load!==activeFileLoad||request.file!==currentFile||isPlaying)return;
    if(!running||!state.loaded||ctx.state!=='running'||!startPreview()){
        if(onBlocked)onBlocked();
        else if(!state.canRetry)showToast(t('previewBlocked'),'warn');
    }
}
