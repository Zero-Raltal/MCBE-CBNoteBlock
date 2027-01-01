'use strict';
// 两页使用各自的会话快照。只清理旧版 Studio 写入当前服务的持久分页缓存。
function createPageLibraryClient(){
    let storage;
    try{storage=sessionStorage;}catch(_){}
    const client=CBNoteLibrary.createClient({storage,digest:bytes=>apiSha256Hex(bytes)});
    try{localStorage.removeItem('cbnd_api_pages_v2:'+client.baseUrl);}catch(_){}
    return client;
}
// 两种界面共用草稿归属和请求生命周期。只有成功提交曲谱后才能绑定新草稿。
let activeUpload=null,apiDraftFile=null;
function validateFileRights(score,draft){
    if((score.sourceType&&score.sourceType!==Number(draft.sourceType))||
       (score.licenseType&&score.licenseType!==Number(draft.licenseType))||
       (score.source?.trim()&&score.source.trim()!==draft.source.trim()))throw new Error(t('cbndConflict'));
}
function apiSha256Hex(bytes){return CBNoteLibrary.digest(bytes);}
// 先取消失效的预检订阅，避免同摘要的新草稿复用已经放弃的 GET。
// 已发送的 POST 仍可完成，旧回执没有权限写入新的表单。
function discardSubmission(){
    const previous=activeUpload;
    activeUpload=null;
    if(previous&&!previous.posted)previous.controller?.abort();
}
function bindUploadDraft(name){
    discardSubmission();
    apiDraftFile=null;
    const score=scores.current?.score;
    const s=currentFileOrigin==='local'&&(score?.cbndVersion===2||score?.sourceType||score?.licenseType||score?.source)?score:null;
    document.getElementById('apiUploadName').value=s?.songName||name;
    apiResetRights();
    if(s){
        document.getElementById('apiUploadSourceType').value=s.sourceType??'';
        document.getElementById('apiUploadLicenseType').value=s.licenseType??'';
        document.getElementById('apiUploadSource').value=s.source??'';
        apiSyncSourceRow();
    }
    apiClearUploadFeedback();
    apiSyncUploadButton();
    if(currentFileOrigin==='local')apiDraftFile=currentFile;
}
function apiResetRights(){
    for(const id of ['apiUploadSourceType','apiUploadLicenseType','apiUploadSource']){
        document.getElementById(id).value='';
    }
    apiSyncSourceRow();
}
function apiReadUploadDraft(){
    const value=id=>document.getElementById(id).value;
    return {name:value('apiUploadName'),sourceType:value('apiUploadSourceType'),
        licenseType:value('apiUploadLicenseType'),source:value('apiUploadSource')};
}
function apiUploadTitle(value){
    const title=value.trim(),original=originalFileName.trim();
    if(!title)return original||currentSongName.trim()||'upload';
    // 导入时已经去掉一次扩展名，手动输入时只处理支持的文件格式。
    return title!==original&&musicFileType(title)?stripFileExt(title):title;
}
async function apiUploadCurrentSong({signal}={}){
    const button=document.getElementById('apiUploadBtn');
    if(!apiClient||!apiOnline||button.disabled||activeUpload||signal?.aborted)return;
    // Render callbacks must not submit a candidate under the previous file's draft.
    if(scores.view!==scores.current||currentFileOrigin!=='local'||!currentNotes.length||apiDraftFile!==scores.current?.file)return;
    const controller=typeof AbortController==='function'?new AbortController():null;
    const abort=()=>controller?.abort();
    signal?.addEventListener('abort',abort,{once:true});
    const request=activeUpload={file:apiDraftFile,posted:false,edited:false,controller};
    const current=()=>activeUpload===request&&request.file===scores.current?.file&&!request.edited;
    const draft=apiReadUploadDraft();
    apiClearUploadFeedback();
    apiSyncUploadButton();
    try{
        apiUploadStatus(t('6b7b'));
        const name=apiUploadTitle(draft.name);
        let bytes;
        try{
            validateFileRights(scores.current.score,draft);
            // The server stores rights separately and injects them only when downloading.
            // For v2, keep the original title (even if absent) and encoded note stream.
            // The preflight, SHA-256 header and POST must all refer to this one payload.
            const {score,buffer}=scores.current;
            const v2=score.cbndVersion===2?buffer:apiBuildCBNDBytes({songName:name});
            bytes=CBNDv2.stripRights(v2);
        }catch(e){throw new Error(t('43c2')+e.message);}
        if(!apiRightsLoaded)await apiLoadRights();
        if(!current())return;
        apiUploadStatus(t('3324'));
        const result=await apiClient.submit({...draft,name,bytes},{
            rights:apiRights,signal:controller?.signal||signal,isCurrent:current,
            onUploading(){
                request.posted=true;
                apiUploadStatus(t('24c3',{kb:Math.round(bytes.length/1024)}));
            }
        });
        if(!current())return;
        if(result.duplicate){
            apiUploadWarning(apiDuplicateMessage(result));
            return;
        }
        apiUploadSuccess(result);
        const now=apiReadUploadDraft();
        if(Object.keys(draft).every(key=>draft[key]===now[key]))apiResetRights();
    }catch(error){
        if(current())apiUploadFailure(error,request.posted);
    }finally{
        signal?.removeEventListener('abort',abort);
        if(activeUpload===request){
            activeUpload=null;
            apiSyncUploadButton();
        }
    }
}
function interruptedUploadText(){
    return {
        'zh-CN':'上传中断，无法确认服务端是否已收到文件。请先核对投稿状态。',
        'zh-TW':'上傳中斷，無法確認伺服器是否已收到檔案。請先確認投稿狀態。',
        en:'Upload interrupted. The server may have received the file. Check the submission status before retrying.',
        ja:'アップロードが中断されました。ファイルが届いたか確認できません。再試行の前に投稿状況を確認してください。'
    }[LANG];
}

let uploadToast=null;
function apiUploadStatus(text,color='var(--text-muted)'){
    const status=document.getElementById('apiUploadStatus');
    status.style.color=color;
    status.textContent=text;
}
function apiUploadWarning(text){
    apiUploadStatus(text,'var(--text-warning,#e0a80d)');
    uploadToast=showToast(text,'warn');
}
function apiUploadSuccess(result){
    const {quota,name}=result;
    const remaining=quota?t('7188',{remaining:quota.remaining,max:quota.maxPerHour}):'';
    if(result.pending){
        apiUploadStatus(t('0499',{name})+remaining,'var(--text-warning,#e0a80d)');
        const note=document.createElement('small');
        note.style.color='var(--text-muted)';
        note.textContent=t('ba38',{id:result.id||'-'});
        document.getElementById('apiUploadStatus').append(document.createElement('br'),note);
        uploadToast=showToast(t('82c9',{name}),'ok');
    }else{
        apiUploadStatus(t('ff50',{name})+remaining,'var(--text-success)');
        uploadToast=showToast(t('ff50',{name}),'ok');
        apiRenderPage(1);
    }
}
function apiUploadFailure(error,posted){
    if(error.kind==='cancelled'){
        apiUploadWarning(posted?interruptedUploadText():preflightCancelledText());
        return;
    }
    const reason=posted&&error.kind==='timeout'?t('d40b'):apiErrorMessage(error);
    const shown=error.kind==='validation'?reason:t('e9f8',{reason});
    apiUploadStatus(shown,'var(--text-error)');
    if(error.kind==='validation'){
        document.getElementById('apiUploadStatus').scrollIntoView({block:'nearest'});
    }else uploadToast=showToast(shown,'error');
}

function apiQuotaResetMs(){
    const now=new Date();
    const next=new Date(now.getFullYear(),now.getMonth(),now.getDate(),now.getHours()+1,0,0,0);
    return Math.max(0,next.getTime()-now.getTime());
}
function apiFormatCountdown(ms){
    const total=Math.floor(ms/1000);
    const mm=Math.floor(total/60);
    const ss=total%60;
    return (mm<10?'0':'')+mm+':'+(ss<10?'0':'')+ss;
}
function apiRenderQuotaCountdown(){
    const el=document.getElementById('apiQuotaCountdown');
    if(!el)return;
    const left=apiQuotaResetMs();
    el.textContent=apiFormatCountdown(left);
    el.title=t("0cae",{t:apiFormatCountdown(left)});
}
function apiStartQuotaCountdown(){
    apiRenderQuotaCountdown();
    if(apiQuotaTimer!==null)return;
    apiQuotaTimer=setInterval(apiRenderQuotaCountdown,1000);
}
function apiStopQuotaCountdown(){
    if(apiQuotaTimer!==null){
        clearInterval(apiQuotaTimer);
        apiQuotaTimer=null;
    }
}
