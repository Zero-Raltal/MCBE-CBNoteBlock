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
// The compact recommendations endpoint sometimes returns only id and name.
async function libraryFileMeta(id,song,signal){
    if(song&&(song.durationSec!=null||song.sourceType||song.licenseType||song.source||song.licenseURL))return song;
    try{
        const detail=await (song?.pendingDetails||apiClient.detail(id,{signal}));
        if(String(detail.id)===String(id))return detail;
    }catch(_){/* Missing details must not prevent opening the song. */}
    return song;
}
// Export metadata is a local draft. Never send edits to the library automatically.
const cbndOptions=document.getElementById('cbndOptions');
cbndOptions.innerHTML=`<small id="cbndNew" data-i18n="cbndNew"></small>
    <details id="cbndCredits"><summary data-i18n="cbndCredits"></summary></details>`;
const cbndFields=new Map();
for(const [key,label,select] of [['songName','cbndTitle'],['songAuthor','cbndAuthor'],['sourceType','10b7','apiUploadSourceType'],['licenseType','38e7','apiUploadLicenseType'],['source','af7b']]){
    const row=document.createElement('label'),span=document.createElement('span');
    span.dataset.i18n=label;
    const input=select?document.getElementById(select).cloneNode(true):document.createElement('input');
    input.id='cbnd_'+key;input.required=false;input.autocomplete='off';
    if(select)input.options[0].dataset.i18n='cbndUnknown';
    else{input.type='text';input.maxLength=4096;}
    row.append(span,input);document.getElementById('cbndCredits').append(row);
    cbndFields.set(key,input);
}
function bindCBNDFile(){
    const score={...scores.current.score,...scores.current.exportRights};
    for(const [key,input] of cbndFields){
        input.value=score[key]??'';
        // HTML text inputs normalize line breaks. Preserve original bytes unless explicitly edited.
        input.dataset.initial=input.value;
    }
    document.getElementById('cbndCredits').open=false;
}
function cbndEdits(){
    const edits={};
    for(const [key,input] of cbndFields){
        if(input.value!==input.dataset.initial)edits[key]=input.tagName==='SELECT'?Number(input.value):input.value;
    }
    if(edits.licenseType!==undefined)edits.licenseURL='';
    return edits;
}
function scoreCBND(metadata){
    if(!scores.current)throw new Error(t("915d"));
    try{return scores.encodeCBND(metadata);}
    catch(error){
        if(error.code==='CBND_ENCODE')throw new Error(t('cbndEncode'),{cause:error});
        throw error;
    }
}
function apiBuildCBNDBytes(metadata){return scoreCBND(metadata);}
async function doExportCBND(){
    try{downloadCBND(scoreCBND(cbndEdits()),scores.current.file.name+'.cbnd');}
    catch(error){showToast(error.message,'error');}
}

// Minecraft Wiki: zh.minecraft.wiki/w/音符盒#乐器 · ja.minecraft.wiki/w/音符ブロック#音色
// Display strings only. Commands, samples and NBS data use the original sound IDs.
const WF_INSTRUMENT_COLORS=['#3C6B9A','#538359','#A06D6E','#ADAD3C','#996B98','#7C5950','#A5A167','#B13CB1','#658F99','#B1B1B1','#3C8CAB','#B14447','#B06847','#3CB13C','#A53C64','#696969'];
const instrumentLabels={
    'zh-CN':['竖琴/钢琴','贝斯','底鼓','小军鼓','踩镲','吉他','长笛','铃铛（钟琴）','管钟','木琴','铁木琴（颤音琴）','牛铃','迪吉里杜管','芯片（方波）','班卓琴','扣弦（电钢琴）'],
    'zh-TW':['豎琴/鋼琴','貝斯','底鼓','小軍鼓','踩鈸','吉他','長笛','鈴鐺（鐘琴）','管鐘','木琴','鐵木琴（顫音琴）','牛鈴','迪吉里杜管','晶片（方波）','班卓琴','扣弦（電鋼琴）'],
    ja:['ハープ','コントラバス','バスドラム（キック）','スネアドラム','スティック（ハイハット）','ギター','フルート','ベル','チャイム','木琴','鉄琴','カウベル','ディジュリドゥ','電子音（矩形波）','バンジョー','電子ピアノ（Pling）'],
    en:['Harp','Bass','Bass Drum','Snare Drum','Hi-hat','Guitar','Flute','Bell','Chime','Xylophone','Iron Xylophone','Cow Bell','Didgeridoo','Bit','Banjo','Pling']
};
function instrumentLabel(id){return instrumentLabels[LANG]?.[id]??INSTRUMENT_SOUND_MAP[id]??String(id);}
function renderInstrumentLegend(instruments){
    const legend=document.getElementById('wfLegend');
    legend.replaceChildren();
    for(const id of instruments){
        const item=document.createElement('span'),dot=document.createElement('span'),name=document.createElement('span');
        item.className='legend-item';dot.className='legend-dot';dot.style.backgroundColor=getInstrumentColor(id);
        name.dataset.instrument=id;name.textContent=instrumentLabel(id);
        item.append(dot,name);legend.append(item);
        if(legend.childElementCount===16)break;
    }
    if(!legend.childElementCount)legend.textContent=t('12bd');
}
function refreshInstrumentLabels(){
    for(const el of document.querySelectorAll('[data-instrument]')){
        const name=instrumentLabel(el.dataset.instrument);
        if(el.id==='homePiano')el.setAttribute('aria-label',name);
        else el.textContent=name;
    }
    for(const el of document.querySelectorAll('[data-harp-only]'))el.textContent=soundModeLabel('harp');
}
function soundModeLabel(mode){
    if(mode==='harp')return LANG==='ja'?'ハープのみ':LANG==='en'?'Harp Only':(LANG==='zh-TW'?'僅':'仅')+instrumentLabel(0);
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
        previewCurrentTick=Math.min(typeof position==='function'?position():position,previewSongLength-1);
        updateProgressVisual(previewCurrentTick);
        if(wasPlaying)startPreview();
        else syncPreviewControls();
    }
    return true;
}

function scoreErrorText(error){
    const message=error?.message||String(error);
    switch(error?.code){
        case 'RS_TOO_LONG':return t('rsTooLong');
        case 'CBND_VERSION':return t('cbndVersionError');
        case 'CBND_INVALID':return t('cbndInvalid');
        case 'PITCH_RANGE':return t('pitchRange');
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
    schemLimit:['Structure too large for .schem. Try a compact layout or a shorter score.','结构超出 .schem 导出限制，请改用紧凑布局或缩短曲谱。','結構超出 .schem 匯出限制，請改用緊湊佈局或縮短曲譜。','構造が .schem の出力上限を超えています。配置を小さくするか、曲を短くしてください。'],
    schemHint:['WorldEdit: put the file in schematics, run //schem load <name>, then //paste -a in a clear area.','将文件放入 WorldEdit 的 schematics 目录，在空地执行 //schem load 文件名，再执行 //paste -a。','將檔案放入 WorldEdit 的 schematics 目錄，在空地執行 //schem load 檔名，再執行 //paste -a。','WorldEdit の schematics に保存し、空き地で //schem load ファイル名、続いて //paste -a を実行します。'],
    rsTooLong:['This circuit needs too many repeaters. Shorten long rests.','电路需要的中继器过多，请缩短长休止段。','電路需要的中繼器過多，請縮短長休止段。','リピーターが多すぎます。長い休符を短くしてください。'],
    cbndNew:['CBND v2 keeps fine pitch and credits, with 8 velocity levels. Compression is automatic.','导出为 CBND v2。保留微调音高与署名许可，力度分为 8 档，自动按需压缩。','匯出為 CBND v2。保留微調音高和署名授權，力度分為 8 級，自動按需壓縮。','CBND v2 で出力します。音高の微調整とクレジットを保持し、強さは8段階。必要に応じて圧縮します。'],
    cbndCredits:['Credits & license (optional)','署名与许可（选填）','署名與授權（選填）','クレジットとライセンス（任意）'],
    cbndTitle:['Title','曲名','曲名','曲名'],cbndAuthor:['Arranger','制谱者','製譜者','採譜者'],
    cbndUnknown:['Unspecified','未声明','未聲明','未指定'],
    cbndVersionError:['Unsupported CBND version.','暂不支持此 CBND 版本。','暫不支援此 CBND 版本。','未対応の CBND バージョンです。'],
    cbndInvalid:['CBND v2 data is invalid or incomplete.','CBND v2 数据不完整或格式有误。','CBND v2 資料不完整或格式有誤。','CBND v2 データが不完全または不正です。'],
    cbndEncode:['Check instrument IDs (0–15), tempo and metadata size.','请检查乐器编号（0–15）、速度及署名信息长度。','請檢查樂器編號（0–15）、速度及署名資訊長度。','楽器番号（0～15）、速度、クレジットの長さを確認してください。'],
    pitchRange:['Pitch outside the supported range.','音高超出可用范围，请调整移调或切换到 Java 版。','音高超出可用範圍，請調整移調或切換到 Java 版。','音高が範囲外です。移調を調整するか Java 版を選択してください。'],
    cbndRedstone:['Redstone note blocks ignore fine pitch.','红石音符盒不支持微调音高。','紅石音符盒不支援微調音高。','レッドストーンでは音高の微調整は反映されません。'],
    cbndConflict:['Match the source and license to the imported file before submitting.','投稿来源和许可与文件声明不一致，请核对后再投稿。','投稿來源與授權和檔案聲明不一致，請核對後再投稿。','投稿内容とファイルの出典・ライセンスが一致しません。確認してください。'],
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
