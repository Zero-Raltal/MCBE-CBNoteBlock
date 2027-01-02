'use strict';
function doExportNBS(){
    if(!currentNotes||currentNotes.length===0){showToast(t("3ce0"),'warn');return;}
    const notes=previewNotes.length?previewNotes:currentNotes;
    const tempoValue=previewTimePerTick>0?1000/previewTimePerTick:20;
    const built=buildNBSFile(notes,Math.max(1,previewSongLength),tempoValue,currentLoop,
        currentSongName,currentSongAuthor,previewHarpOnly,cachedOctaveShift,
        {...scores.current.score,...scores.current.exportRights});
    downloadBinary(built.bytes,`${originalFileName||'song'}.nbs`,'application/octet-stream');
    if(built.lengthLimited)showToast(({
        'zh-CN':'已按原刻号导出音符。NBS 文件头的长度上限为 32767 刻，部分播放器可能显示较短的时长。',
        'zh-TW':'已依原刻號匯出音符。NBS 檔頭的長度上限為 32767 刻，部分播放器可能顯示較短的時長。',
        ja:'音符のティック位置は保持されます。NBS ヘッダーの長さは最大 32767 ティックのため、短く表示するプレーヤーがあります。'
    })[LANG]||'Note positions were preserved. Some players may show a shorter duration because the NBS header is limited to 32767 ticks.','warn');
}
// T.3.2 导出为 WAV（离线渲染，用内置音源）
function getWavSampleRate(){
    const el=document.getElementById('wavSampleRate');
    const rate=normalizeWavSampleRate(el?.value);
    if(el&&el.value!==String(rate))el.value=String(rate);
    return rate;
}
async function renderWAVBytes(){
    // 在第一次异步等待前固定曲谱和参数。更换文件不改变正在导出的声音。
    const notes=previewNotes.length?previewNotes:currentNotes;
    const options={
        sampleRate:getWavSampleRate(),songLength:previewSongLength,timePerTick:previewTimePerTick,
        octaveShift:cachedOctaveShift,harpOnly:previewHarpOnly,
        onProgress:wavProgress,yieldControl:()=>new Promise(resolve=>setTimeout(resolve,0))
    };
    // A concurrent preview load is shared. Available instruments still render
    // if part of the embedded bank could not be decoded.
    await preloadAllSamples();
    const samples=Object.create(null);
    for(const name of SAMPLE_NAMES){
        const buf=sampleBuffers[name];
        if(buf)samples[name]={data:buf.getChannelData(0),sampleRate:buf.sampleRate};
    }
    return buildWAVFile(notes,samples,options);
}

function downloadBinary(binaryData,filename,mime){
    const blob=new Blob([binaryData],{type:mime||'application/octet-stream'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url;
    a.download=filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}
function downloadCBND(binaryData,filename='song.cbnd'){
    downloadBinary(binaryData,filename,'application/octet-stream');
}
function downloadBlobBytes(bytes,filename,mime){
    var blob=new Blob([bytes],{type:mime||'application/octet-stream'});
    var url=URL.createObjectURL(blob);
    var a=document.createElement('a');
    a.href=url;a.download=filename;
    document.body.appendChild(a);a.click();document.body.removeChild(a);
    URL.revokeObjectURL(url);
}
function doExportText(){
    const platform=currentCommandPlatform();
    const exportModeLabel=soundModeLabel(document.querySelector('input[name="soundMode"]:checked').value);
    const {name:sbName,resetCmd,cycleCmd,chainCmds}=getExportData(platform);
    if(!chainCmds.length){showToast(t("f295"),'warn');return;}
    // 旧语言包把指令写死在多行标题内。保留各语言的说明和聊天栏斜杠，
    // 从编译结果取两处重置命令及计时命令，与复制内容和结构文件保持一致。
    let content=t(platform==='java'?'de4b':'57ce',{
        time:new Date().toLocaleString(I18N_LOCALE[LANG]),mode:exportModeLabel,sb:sbName
    }).replace(/^([/]?)scoreboard players set @a .*$/gm,'$1'+resetCmd)
      .replace(/^scoreboard players add @a .*$/gm,cycleCmd);
    for(let i=0;i<chainCmds.length;i++){
        const c=chainCmds[i];
        if(c.isLoop)content+=t("cae2",{start:c.loopStart,end:c.loopEnd});
        content+=`${c.cmd}\n\n`;
    }
    const blob=new Blob([content],{type:'text/plain'});
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);
    a.download=`${originalFileName||'commandblock_export'}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
}
function wavProgressReset(){
    const f=document.getElementById('wavProgressFill'),txt=document.getElementById('wavProgressText');
    if(f)f.style.width='0%';
    if(txt)txt.textContent='0%';
}
function wavProgress(p){
    const f=document.getElementById('wavProgressFill'),txt=document.getElementById('wavProgressText');
    const pct=Math.max(0,Math.min(100,Math.round(p*100)));
    if(f)f.style.width=pct+'%';
    if(txt)txt.textContent=pct+'%';
}
function exportFileNameFor(type){
    const raw=originalFileName||'';
    switch(type){
        case 'cbnd':return raw+'.cbnd';
        case 'nbs':return raw+'.nbs';
        case 'wav':return raw+'.wav';
        case 'text':return (raw||'commandblock_export')+'.txt';
        case 'structure_be':return (raw||'structure')+'.mcstructure';
        case 'structure_java':return javaNbtFileName();
        case 'schem_java':
        case 'rs_schem_java':{
            const stem=raw.trim().replace(/[\x00-\x1f<>:"/\\|?*\s]+/g,'_').replace(/^\.+|\.+$/g,'')||'music';
            return stem+(type==='rs_schem_java'?'_redstone':'')+'.schem';
        }
        case 'mcworld':return ((raw||currentSongName||'CommandBlockMusic').trim()||'CommandBlockMusic')+'.mcworld';
        case 'rs_structure_be':return ((raw||currentSongName||'redstone').trim()||'redstone')+'_redstone.mcstructure';
        case 'rs_structure_java':return javaNbtFileName();
        case 'rs_mcworld':return ((raw||currentSongName||'redstone').trim()||'redstone')+'_redstone.mcworld';
    }
    return '';
}
