'use strict';
// Shared link protocol and card rendering use the normalized Song returned by the client.
// Each page supplies its own platform control and focus management.
function sharedSongId(){
    const m=/[?&]shareid=([^&#]*)/.exec(location.search);
    if(!m)return '';
    let v='';try{v=decodeURIComponent(m[1]);}catch(_){v=m[1];}
    return String(v||'').trim();
}
// O.2.1 公告开关：?notice=false 时不显示公告弹窗，也不请求公告接口
function isCrawlerUA(){
    const ua=(navigator&&navigator.userAgent)||'';
    return /bot|crawler|spider|crawling|bingpreview|slurp|yandex|baiduspider|duckduckbot|applebot|semrush|ahrefs|facebookexternalhit|twitterbot|linkedinbot|embedly|quora link preview|pinterest/i.test(ua);
}
function noticeDisabled(){
    if(isCrawlerUA())return true;
    const m=/[?&]notice=([^&#]*)/.exec(location.search);
    if(!m)return false;
    let v='';try{v=decodeURIComponent(m[1]);}catch(_){v=m[1];}
    v=String(v||'').trim().toLowerCase();
    return v==='false'||v==='0'||v==='off'||v==='no';
}
const SHARE_BASE='https://c.zero0.asia/';
function songIdFromFile(filePath){
    const m=/\/api\/download\/([^/?#]+)/.exec(String(filePath||''));
    if(!m)return '';
    let v='';try{v=decodeURIComponent(m[1]);}catch(_){v=m[1];}
    return /^\d+$/.test(String(v).trim())?String(v).trim():'';
}
function currentShareParams(){
    const modeEl=document.querySelector('input[name="soundMode"]:checked');
    const octEl=document.getElementById('octaveShift');
    const velEl=document.getElementById('enableVelocity');
    const snapEl=document.getElementById('enableSnap');
    const customEl=document.getElementById('customSoundInput');
    const sbEl=document.getElementById('scoreboardName');
    const mode=modeEl?modeEl.value:'multi';
    return {
        oct:octEl?(parseInt(octEl.value)||0):0,
        mode:mode,
        custom:(mode==='custom'&&customEl)?sanitizeCustomSound(customEl.value):'',
        vel:(velEl&&velEl.checked)?1:0,
        plat:currentCommandPlatform(),
        snap:(snapEl&&snapEl.checked)?1:0,
        sb:sbEl?getScoreboardName():'t'
    };
}
function bytesToBase64(bytes){
    let bin='';
    for(let i=0;i<bytes.length;i++)bin+=String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g,'-').split('/').join('_').replace(/=+$/,'');
}
function base64ToBytes(str){
    let v=String(str).replace(/-/g,'+').replace(/_/g,'/');
    while(v.length%4)v+='=';
    const bin=atob(v);
    const out=new Uint8Array(bin.length);
    for(let i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);
    return out;
}
function encodeShareParams(params){
    const json=JSON.stringify(params);
    return bytesToBase64(new TextEncoder().encode(json));
}
function decodeShareParams(str){
    if(!str)return null;
    let bytes;
    try{bytes=base64ToBytes(str);}catch(_){return null;}
    if(!bytes||!bytes.length)return null;
    let text;
    try{text=new TextDecoder('utf-8').decode(bytes);}catch(_){return null;}
    let obj;
    try{obj=JSON.parse(text);}catch(_){return null;}
    if(!obj||typeof obj!=='object'||Array.isArray(obj))return null;
    return obj;
}
// Keep the original pmt keys. A missing field means the factory default, never a recipient's draft.
const shareDefaults={oct:0,mode:'multi',custom:'note.pling',vel:0,plat:'bedrock',snap:1,sb:'t'};
function shareDelta(values,defaults){
    return Object.fromEntries(Object.entries(values).filter(([key,value])=>value!==defaults[key]));
}
function buildShareLink(songId,output={}){
    const p=new URLSearchParams({shareid:String(songId)});
    const common=currentShareParams();
    if(common.mode!=='custom')delete common.custom;
    const changes=shareDelta({...common,...output},shareDefaults);
    if(typeof studio!=='undefined'&&studio)Object.assign(changes,studio.sharedChanges());
    if(Object.keys(changes).length)p.set('pmt',encodeShareParams(changes));
    return SHARE_BASE+'?'+p.toString();
}
// 分享参数只参与候选曲谱的编译，成功后再更新控件。
function normalizeShareParams(v,base){
    if(!v||typeof v!=='object')return null;
    const next={};
    if(Number.isFinite(v.oct))next.oct=Math.max(-4,Math.min(4,Math.round(v.oct)));
    if(v.plat==='java'||v.plat==='bedrock')next.plat=v.plat;
    if(['multi','similar','harp','custom'].includes(v.mode))next.mode=v.mode;
    if(next.mode==='custom')next.custom=typeof v.custom==='string'&&v.custom?sanitizeCustomSound(v.custom):shareDefaults.custom;
    for(const key of ['vel','snap']){
        if([0,1,'0','1'].includes(v[key]))next[key]=Number(v[key]);
    }
    if(typeof v.sb==='string'&&v.sb)next.sb=sanitizeScoreboardName(v.sb);
    if(!Object.keys(next).length)return null;
    const settings={...base,...next};
    if(settings.plat==='java'&&settings.mode==='custom')settings.mode='multi';
    return settings;
}
function resetSongShare(){
    pendingShareSong=null;
    if(shareBtnTimer)clearTimeout(shareBtnTimer);
    shareBtnTimer=null;
    const btn=document.getElementById('shareBtn');
    btn.classList.remove('copied');
    (btn.querySelector('span')||btn).textContent=t("4f85");
    const modal=document.getElementById('shareModal');
    if(!modal.classList.contains('hidden'))closeShareCard(modal);
    document.getElementById('shareCard').replaceChildren();
}
function shareCardHtml(meta,songId){
    if(!meta)meta={};
    const name=String(meta.name||currentSongName||originalFileName||('#'+songId));
    const dur=meta.durationSec!=null?fmtDuration(meta.durationSec):'--:--';
    const group=(meta.instrumentGroups!=null?meta.instrumentGroups:'--');
    const tempo=(meta.tempo!=null?meta.tempo:'--');
    const dl=meta.downloads||0;
    const loopTag=meta.supportsLoop?'<span class="pl-badge">'+t("6095")+'</span>':'';
    const stLabel=plSourceLabel(meta.sourceType),ltLabel=plLicenseLabel(meta.licenseType);
    let rightsHtml='';
    if(stLabel||ltLabel){
        rightsHtml='<div class="pl-card-rights">'
            +(stLabel?'<span class="pl-badge pl-source" title="'+escapeHtml(t("10b7"))+'">'+escapeHtml(stLabel)+'</span>':'')
            +(ltLabel?'<span class="pl-badge pl-license" title="'+escapeHtml(t("38e7"))+'">'+escapeHtml(ltLabel)+'</span>':'')
            +'</div>';
    }
    const srcText=(meta.source!=null)?String(meta.source).trim():'';
    const sourceHtml=srcText?'<div class="pl-card-source">'+escapeHtml(t("61e2"))+': '+escapeHtml(srcText)+'</div>':'';
    const geoText=(meta.geo!=null)?String(meta.geo).trim():'';
    const geoHtml=geoText?'<div class="pl-card-geo">'+escapeHtml(String(t("cab1",{where:geoText})).trim())+'</div>':'';
    return '<div class="playlist-item">'
        +'<div class="pl-card-head"><span>#'+escapeHtml(String(songId))+'</span>'+loopTag+'</div>'
        +'<div class="pl-card-name">'+escapeHtml(name)+'</div>'
        +'<div class="pl-card-meta">'
        +'<span>'+escapeHtml(dur)+'</span>'
        +'<span>'+escapeHtml(String(group))+' CB</span>'
        +'<span>'+escapeHtml(String(tempo))+' t/s</span>'
        +'<span>↓'+escapeHtml(String(dl))+'</span>'
        +'</div>'
        +rightsHtml+sourceHtml+geoHtml
        +'</div>';
}
