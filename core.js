'use strict';

// 计算层只读参数。开发页直接加载这个脚本，发布页由 npm run build 内联。
class ScoreError extends Error{
    constructor(code,message){
        super(message);
        this.code=code;
    }
}

// 统一导入结果。MIDI 的 tempo 用于对齐，播放仍按游戏的 50 ms/tick。
function parseScore(arrayBuffer,fileType,{enableSnap=true,soundMode='multi'}={}){
    let score;
    switch(fileType){
        case 'midi': score=parseMIDI(arrayBuffer,enableSnap,soundMode);break;
        case 'nbs': score=parseNBS(arrayBuffer);break;
        case 'cbnd': score=parseCBND(arrayBuffer);break;
        default: throw new ScoreError('FILE_TYPE','Unknown file type');
    }
    return {
        ...score,
        songName:score.songName||'',
        songAuthor:score.songAuthor||'',
        timePerTick:fileType==='midi'||!(score.tempo>0)?50:1000/score.tempo,
        loop:score.loop?.enabled?{...score.loop,songLength:score.songLength}:null
    };
}

// 原始解析器仍可返回空谱。提交到页面前要求至少有一个可播放的音符。
function validateScore(score){
    if(!Array.isArray(score?.notes)||!score.notes.length)throw new ScoreError('SCORE_EMPTY','No notes');
    if(!Number.isSafeInteger(score.songLength)||score.songLength<=0||
        !Number.isFinite(score.timePerTick)||score.timePerTick<=0||
        score.notes.some(n=>!n||!Number.isSafeInteger(n.tick)||n.tick<0||n.tick>=score.songLength||
            !Number.isSafeInteger(n.key)||!Number.isSafeInteger(n.instrument)||n.instrument<0||
            (n.pitch!==undefined&&(!Number.isInteger(n.pitch)||n.pitch< -32768||n.pitch>32767))||
            !Number.isInteger(n.velocity)||n.velocity<0||n.velocity>127)){
        throw new ScoreError('INVALID_SCORE','Invalid score');
    }
    return score;
}

// B MIDI 解析器
// B.1 MIDI 二进制解析
class midiParser{
    static parse(buffer){
        const u8=new Uint8Array(buffer);
        const dv=new DataView(u8.buffer,u8.byteOffset,u8.byteLength);
        if(u8[0]!==0x4D||u8[1]!==0x54||u8[2]!==0x68||u8[3]!==0x64)throw new Error('Missing MThd');
        if(u8.length<14||dv.getUint32(4,false)<6)throw new ScoreError('MIDI_INVALID','Invalid MIDI header');
        const trackCount=dv.getUint16(10,false);
        const timeDivision=dv.getUint16(12,false);
        let tracks=[];
        let tempoEvents=[];
        let offset=8+dv.getUint32(4,false);
        if(!timeDivision||offset>u8.length)throw new ScoreError('MIDI_INVALID','Invalid MIDI header');
        for(let t=0;t<trackCount;t++){
            if(u8[offset]!==0x4D||u8[offset+1]!==0x54||u8[offset+2]!==0x72||u8[offset+3]!==0x6B)throw new Error(`MTrk missing at track ${t}`);
            if(offset+8>u8.length)throw new ScoreError('MIDI_INVALID','Truncated track header');
            const trackLen=dv.getUint32(offset+4,false);
            const start=offset+8;
            const end=start+trackLen;
            if(end>u8.length)throw new ScoreError('MIDI_INVALID','Truncated MIDI track');
            let ptr=start;
            let events=[];
            let absTick=0;
            let runningStatus=null;
            while(ptr<end){
                const delta=this._readVarInt(u8,ptr,end);
                ptr+=delta.len;
                absTick+=delta.value;
                if(ptr>=end)throw new ScoreError('MIDI_INVALID','Missing MIDI event');
                let status=u8[ptr];
                if(status<0x80){
                    if(runningStatus===null)throw new Error('Running status without previous');
                    status=runningStatus;
                }else{ptr++;runningStatus=status;}
                if(status===0xFF||status===0xF0||status===0xF7){
                    const metaType=status===0xFF?u8[ptr++]:null;
                    const len=this._readVarInt(u8,ptr,end);
                    ptr+=len.len+len.value;
                    if(ptr>end)throw new ScoreError('MIDI_INVALID','Truncated MIDI event');
                    if(metaType===0x51){
                        if(len.value!==3)throw new ScoreError('MIDI_INVALID','Invalid tempo length');
                        const dataPtr=ptr-len.value;
                        let tempo=0;
                        for(let i=0;i<3;i++)tempo=(tempo<<8)|u8[dataPtr+i];
                        if(!tempo)throw new ScoreError('MIDI_INVALID','Invalid tempo');
                        tempoEvents.push({tick:absTick,tempo});
                    }
                    continue;
                }
                if(status>=0x80&&status<0xF0){
                    const type=status>>4;
                    const size=type===0xC||type===0xD?1:2;
                    if(ptr+size>end||u8[ptr]>=128||(size===2&&u8[ptr+1]>=128))
                        throw new ScoreError('MIDI_INVALID','Invalid MIDI channel event');
                    const channel=status&0x0F;
                    if(type===0x8||type===0x9){
                        const note=u8[ptr++];
                        const vel=u8[ptr++];
                        if(type===0x9&&vel>0)events.push({tick:absTick,type:'noteOn',noteNumber:note,velocity:vel,channel});
                        else events.push({tick:absTick,type:'noteOff',noteNumber:note,velocity:vel,channel});
                    }else if(type===0xC){
                        const program=u8[ptr++];
                        events.push({tick:absTick,type:'programChange',channel:channel,program:program});
                    }else ptr+=size;
                }else throw new ScoreError('MIDI_INVALID','Invalid MIDI status');
            }
            tracks.push(events);
            offset=end;
        }
        tempoEvents.sort((a,b)=>a.tick-b.tick);
        return{trackCount,timeDivision,tracks,tempoEvents};
    }
    static _readVarInt(u8,offset,end){
        let value=0;
        for(let len=1;len<=4&&offset<end;len++){
            const b=u8[offset++];
            value=(value<<7)|(b&0x7F);
            if(!(b&0x80))return{value,len};
        }
        throw new ScoreError('MIDI_INVALID','Invalid MIDI variable-length value');
    }
}
function makeTickToSeconds(division,tempoEvents){
    const segTicks=[0],segTimes=[0],segTempos=[500000];
    let acc=0;
    for(const te of tempoEvents){
        const last=segTicks[segTicks.length-1];
        acc+=(te.tick-last)*(segTempos[segTempos.length-1]/1000000/division);
        segTicks.push(te.tick);
        segTimes.push(acc);
        segTempos.push(te.tempo);
    }
    return function(tick){
        let lo=0,hi=segTicks.length-1;
        while(lo<hi){
            const mid=(lo+hi+1)>>1;
            if(segTicks[mid]<=tick)lo=mid;else hi=mid-1;
        }
        return segTimes[lo]+(tick-segTicks[lo])*(segTempos[lo]/1000000/division);
    };
}
// B.2 计算最佳 tempo
function computeBestTempo(secondsArray){
    if(!secondsArray||secondsArray.length===0)return 20;
    var minTempo=15,maxTempo=25,step=0.05;
    var bestTempo=20,bestError=Infinity;
    for(var v=minTempo;v<=maxTempo;v+=step){
        var error=0;
        for(var i=0;i<secondsArray.length;i++){
            var tick=secondsArray[i]*v;
            var rounded=Math.round(tick);
            var diff=tick-rounded;
            error+=diff*diff;
        }
        if(error<bestError){bestError=error;bestTempo=v;}
    }
    return bestTempo;
}
// B.5 MIDI 解析并提取音符
// 上游 f28fa5e 的 MIDI 相似映射表。解析只读显式传入的模式，每个原始起音只参与一次对齐。
const GM_LAYERS_SIM=[[[0,0]],[[15,0]],[[15,0]],[[15,0],[7,-24]],[[0,0],[15,0]],[[0,0],[15,0]],[[5,12]],[[14,0]],[[7,-24],[0,0]],[[7,-24]],[[7,-24],[0,0]],[[10,0],[7,-24],[0,0],[15,0]],[[10,0]],[[9,-24]],[[7,-24],[10,0]],[[5,12],[0,0],[14,0]],[[6,-12],[12,24]],[[10,0],[6,-12]],[[6,-12]],[[6,-12],[12,24],[1,24]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[5,12],[0,0]],[[5,12],[0,0]],[[0,0],[5,12],[15,0]],[[5,12],[0,0],[15,0]],[[1,24]],[[12,24],[6,-12],[5,12]],[[5,12],[12,24]],[[5,36]],[[1,24]],[[1,24]],[[1,24]],[[1,24]],[[5,12],[1,24]],[[5,12],[1,24]],[[1,24]],[[15,0]],[[6,-12]],[[6,-12]],[[6,-12],[12,24]],[[12,24],[6,-12]],[[6,-12]],[[1,24],[0,0]],[[0,0]],[[3,0]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12],[11,-12]],[[6,-12]],[[3,0]],[[6,-12],[12,24]],[[12,24],[6,-12]],[[12,24],[6,-12]],[[12,24],[6,-12]],[[6,-12],[12,24]],[[6,-12],[12,24]],[[6,-12],[12,24]],[[6,-12],[1,24],[12,24]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[13,0],[6,-12]],[[6,-12],[12,24]],[[6,-12]],[[6,-12]],[[5,12],[6,-12]],[[6,-12]],[[6,-12],[12,24]],[[1,24],[15,0],[12,24],[13,0]],[[7,-24]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[6,-12]],[[8,-24],[6,-12]],[[8,-24],[5,12],[15,0],[6,-12]],[[6,-12]],[[8,-24]],[[5,12],[6,-12],[15,0]],[[15,0],[5,12]],[[6,-12]],[[6,-12]],[[5,12],[15,0],[6,-12]],[[14,0]],[[14,0]],[[14,0]],[[5,12],[14,0]],[[10,0]],[[6,-12],[12,24]],[[6,-12]],[[6,-12],[12,24]],[[8,-24],[7,-24]],[[11,-12]],[[10,0],[15,0]],[[9,-24],[4,0]],[[2,0]],[[2,0]],[[2,0]],[[3,0],[8,-24]],[[4,12],[9,12]],[[6,-12]],[[8,-24],[4,0]],[[6,12]],[[7,24]],[[2,0]],[[3,0],[4,0]],[[3,0],[4,0]]];
const DRUM_LAYERS_SIM={24:[[3,42]],25:[[3,34]],26:[[4,46]],27:[[3,29]],28:[[3,35]],29:[[4,31]],30:[[4,26]],31:[[4,36]],32:[[4,31],[2,24]],33:[[4,36]],34:[[8,38],[4,35]],35:[[2,23]],36:[[2,26]],37:[[4,25]],38:[[3,31]],39:[[3,34]],40:[[3,30]],41:[[2,19]],42:[[4,33]],43:[[2,20]],44:[[4,33]],45:[[2,23]],46:[[3,30]],47:[[2,24]],48:[[2,26]],49:[[3,25]],50:[[2,27]],51:[[3,20]],52:[[3,16]],53:[[7,18]],54:[[3,23]],55:[[3,17]],56:[[11,4],[4,3]],57:[[3,18]],58:[[4,13]],59:[[3,19]],60:[[11,10]],61:[[11,2]],62:[[4,-11]],63:[[11,-10],[11,2]],64:[[11,-19],[11,-7]],65:[[11,-6],[11,2]],66:[[11,-16],[11,-7]],67:[[9,-1],[9,-7]],68:[[9,-9],[9,-13]],69:[[4,20]],70:[[4,16]],71:[[6,17],[6,5]],72:[[6,15],[6,3]],73:[[4,0]],74:[[4,0]],75:[[9,-2]],76:[[9,-15],[4,-12]],77:[[9,-22],[4,-18]],78:[[12,-2]],79:[[12,-12]],80:[[7,-7]],81:[[8,-8]],82:[[4,8]],83:[[7,-8],[4,-11]],84:[[8,-13]],85:[[9,-16]],86:[[2,-20]],87:[[2,-26]],88:[[3,-24]]};
const SIM_LAYER_GAINS=[1,0.5,0.35,0.25];
function parseMIDI(arrayBuffer,enableSnap,soundMode='multi'){
    var parsed=midiParser.parse(arrayBuffer);
    var timeDivision=parsed.timeDivision;
    var tempoEvents=parsed.tempoEvents;
    var tracks=parsed.tracks;
    var allNotes=[];
    var allEvents=[];
    var tickToSec=makeTickToSeconds(timeDivision,tempoEvents);
    for(var ti=0;ti<tracks.length;ti++){
        var track=tracks[ti];
        for(var e=0;e<track.length;e++)allEvents.push(track[e]);
    }
    allEvents.sort(function(a,b){if(a.tick===b.tick)return 0;return a.tick-b.tick;});
    var activeNotes=new Map();
    var channelInstruments=new Array(16).fill(0);
    var noteStartSeconds=[];
    function closeNote(key){
        var noteOn=activeNotes.get(key);
        if(!noteOn)return;
        var startSec=tickToSec(noteOn.tick);
        if(soundMode==='similar'){
            const drum=noteOn.channel===9;
            const mapped=drum?DRUM_LAYERS_SIM[noteOn.noteNumber]:GM_LAYERS_SIM[noteOn.instrument];
            const layers=mapped?.length?mapped:[[drum?4:0,0]];
            layers.forEach(([instrument,offset],index)=>{
                const layerGain=SIM_LAYER_GAINS[Math.min(index,SIM_LAYER_GAINS.length-1)];
                const velocity=Math.max(1,Math.min(127,Math.round(noteOn.velocity*layerGain)));
                allNotes.push({tick:0,key:noteOn.noteNumber-12+offset,velocity,instrument,
                    channel:noteOn.channel,sec:startSec,layerGain});
            });
            noteStartSeconds.push(startSec);
            activeNotes.delete(key);
            return;
        }
        var instrument;
        if(noteOn.channel===9)instrument=DRUM_TO_MINECRAFT[noteOn.noteNumber]||4;
        else instrument=GM_TO_MINECRAFT[noteOn.instrument]||0;
        var noteKey=noteOn.noteNumber-12;
        if(noteOn.channel===9){
            var pitchOffset=DRUM_PITCH_OFFSET[noteOn.noteNumber]||0;
            noteKey+=pitchOffset;
        }else{
            var octaveOffset=GM_OCTAVE_OFFSET[noteOn.instrument]||0;
            noteKey+=octaveOffset;
        }
        allNotes.push({tick:0,key:noteKey,velocity:noteOn.velocity,instrument:instrument,channel:noteOn.channel,sec:startSec});
        noteStartSeconds.push(startSec);
        activeNotes.delete(key);
    }
    for(var idx=0;idx<allEvents.length;idx++){
        var event=allEvents[idx];
        if(event.type==='programChange'){channelInstruments[event.channel]=event.program;continue;}
        if(event.type==='noteOn'){
            var key=event.channel+'_'+event.noteNumber;
            if(activeNotes.has(key))closeNote(key);
            activeNotes.set(key,{tick:event.tick,velocity:event.velocity,channel:event.channel,noteNumber:event.noteNumber,instrument:channelInstruments[event.channel]});
        }else if(event.type==='noteOff'){
            var key2=event.channel+'_'+event.noteNumber;
            closeNote(key2);
        }
    }
    for(var key3 of activeNotes.keys())closeNote(key3);
    var bestTempo=20;
    if(enableSnap!==false)bestTempo=computeBestTempo(noteStartSeconds);
    for(var n=0;n<allNotes.length;n++)allNotes[n].tick=Math.round(allNotes[n].sec*bestTempo);
    allNotes.sort(function(a,b){if(a.tick===b.tick)return 0;return a.tick-b.tick;});
    var maxTick=0;
    if(allNotes.length>0)maxTick=allNotes[allNotes.length-1].tick+20;
    for(var nn=0;nn<allNotes.length;nn++){
        if(allNotes[nn].channel===9){
            var k=allNotes[nn].key;
            while(k<42)k+=12;
            while(k>65)k-=12;
            allNotes[nn].key=k;
        }
    }
    return{notes:allNotes,songLength:maxTick,songName:'',tempo:bestTempo};
}
// C NBS 解析器
// C.1 NBS 文件解析
// NBS v5 has no license fields. A single readable suffix in the description
// survives other editors; only consume our own well-formed record on re-import.
const NBS_RIGHTS_MARK='[CBND rights] ';
const CBND_LICENSES=['','CC0','CC BY','CC BY-SA','CC BY-ND','CC BY-NC','CC BY-NC-SA','CC BY-NC-ND','Personal study only'];
function nbsDescription(meta){
    const {description='',sourceType,licenseType,source,licenseURL}=meta;
    if(!(sourceType||licenseType||source||licenseURL))return description;
    const record={sourceType,licenseType,license:CBND_LICENSES[licenseType]||undefined,source,licenseURL};
    return (description?description+'\n\n':'')+NBS_RIGHTS_MARK+JSON.stringify(record);
}
function nbsCredits(song){
    const out={};
    if(song.originalAuthor)out.originalAuthor=song.originalAuthor;
    const text=song.description;
    if(!text)return out;
    out.description=text;
    const at=text.lastIndexOf(NBS_RIGHTS_MARK);
    if(at<0||(at>0&&text.slice(at-2,at)!=='\n\n'))return out;
    try{
        const record=JSON.parse(text.slice(at+NBS_RIGHTS_MARK.length));
        const {sourceType,licenseType,source,licenseURL}=record;
        if(sourceType!==undefined&&(!Number.isInteger(sourceType)||sourceType<0||sourceType>4))return out;
        if(licenseType!==undefined&&(!Number.isInteger(licenseType)||licenseType<0||licenseType>8))return out;
        if([source,licenseURL].some(s=>s!==undefined&&typeof s!=='string'))return out;
        if(!(sourceType||licenseType||source||licenseURL))return out;
        for(const key of ['sourceType','licenseType','source','licenseURL'])if(record[key])out[key]=record[key];
        if(at>2)out.description=text.slice(0,at-2);else delete out.description;
    }catch(_){/* Treat edited or invalid records as the user's original description. */}
    return out;
}
function parseNBS(arrayBuffer){
    class BufferWrapper{
        buffer;viewer;nextByte=0;
        constructor(e){this.buffer=e;this.viewer=new DataView(e);}
    }
    class BufferReader extends BufferWrapper{
        readByte(){let e=this.viewer.getInt8(this.nextByte);this.nextByte+=1;return e;}
        readUnsignedByte(){let e=this.viewer.getUint8(this.nextByte);this.nextByte+=1;return e;}
        readShort(){let e=this.viewer.getInt16(this.nextByte,true);this.nextByte+=2;return e;}
        readInt(){let e=this.viewer.getInt32(this.nextByte,true);this.nextByte+=4;return e;}
        readString(){const len=this.readInt();const bytes=new Uint8Array(this.buffer,this.nextByte,len);this.nextByte+=len;return new TextDecoder('utf-8').decode(bytes);}
    }
    const builtInBuilder={
        0:{name:"Harp"},1:{name:"Double Bass"},2:{name:"Bass Drum"},3:{name:"Snare Drum"},4:{name:"Click"},5:{name:"Guitar"},6:{name:"Flute"},7:{name:"Bell"},8:{name:"Chime"},9:{name:"Xylophone"},10:{name:"Iron Xylophone"},11:{name:"Cow Bell"},12:{name:"Didgeridoo"},13:{name:"Bit"},14:{name:"Banjo"},15:{name:"Pling"},16:{name:"Trumpet"},17:{name:"Exposed Trumpet"},18:{name:"Weathered Trumpet"},19:{name:"Oxidized Trumpet"}
    };
    const defaultInstrumentOptions={name:"",soundFile:"",key:45,pressKey:false};
    class Instrument{
        name;soundFile;key;pressKey;
        constructor(e=defaultInstrumentOptions){
            let t={...defaultInstrumentOptions,...e};
            this.name=t.name??"";
            this.soundFile=t.soundFile??"";
            this.pressKey=t.pressKey??false;
            this.key=t.key??45;
        }
    }
    const builtInInstruments=Object.fromEntries(Object.entries(builtInBuilder).map(([e,t])=>{let r=new Instrument(t);if(t.name==="Harp")r.pressKey=true;return[e,r];}));
    class SongInstruments{
        all={...builtInInstruments};
        firstCustomIndex=+(Object.keys(builtInInstruments).at(-1)??0)+1;
        set(e,t){this.all[e]=t;return t;}
        *[Symbol.iterator](){for(let[e,t]of Object.entries(this.all))yield[+e,t];}
    }
    const defaultNoteOptions={key:45,velocity:100,panning:0,pitch:0};
    class Note{
        instrument=0;key;velocity;panning;pitch;
        constructor(e,t=defaultNoteOptions){
            let r={...defaultNoteOptions,...t};
            this.instrument=e;
            this.key=r.key;
            this.velocity=r.velocity;
            this.panning=r.panning;
            this.pitch=r.pitch;
        }
    }
    class LayerNotes{
        all={};
        getTicks(){return Object.keys(this.all).map(e=>+e);}
        set(e,t){this.all[e]=t;return t;}
        add(e,t){return this.set(e,t);}
        create(e,t,r=defaultNoteOptions){return this.add(e,new Note(t,r));}
        *[Symbol.iterator](){for(let[e,t]of Object.entries(this.all))yield[+e,t];}
    }
    const defaultLayerOptions={name:undefined,isLocked:false,isSolo:false,volume:100,stereo:0};
    class Layer{
        notes=new LayerNotes();name;isLocked;isSolo;volume;stereo;
        constructor(e=defaultLayerOptions){
            let t={...defaultLayerOptions,...e};
            this.name=t.name;
            this.isLocked=t.isLocked;
            this.isSolo=t.isSolo;
            this.volume=t.volume;
            this.stereo=t.stereo;
        }
    }
    class SongLayers{
        all=[];
        create(){let e=new Layer();this.all[this.all.length]=e;return e;}
        *[Symbol.iterator](){for(let e of this.all)yield e;}
    }
    class Song{
        #tempo=10;
        version=6;name;author;originalAuthor;description;importName;
        loop={enabled:false,startTick:0,totalLoops:0};
        autoSave={enabled:false,interval:10};
        minutesSpent=0;leftClicks=0;rightClicks=0;blocksAdded=0;blocksRemoved=0;timeSignature=4;
        getTempo(){return this.#tempo;}
        setTempo(e){this.#tempo=e;}
        instruments=new SongInstruments();
        layers=new SongLayers();
    }
    function fromArrayBuffer(arrayBuffer){
        const song=new Song();
        const reader=new BufferReader(arrayBuffer);
        let initialLength=reader.readShort();
        if(initialLength===0){
            song.version=reader.readByte();
            reader.readByte();
            if(song.version>=3)initialLength=reader.readShort();
        }else song.version=1;
        if(song.version>6)throw new Error("This library does not support Note Block Songs created with versions greater than 6.");
        const layerCount=reader.readShort();
        song.name=reader.readString()||undefined;
        song.author=reader.readString()||undefined;
        song.originalAuthor=reader.readString()||undefined;
        song.description=reader.readString()||undefined;
        song.setTempo(reader.readShort()/100);
        song.autoSave.enabled=!!reader.readByte();
        song.autoSave.interval=reader.readByte();
        song.timeSignature=reader.readByte();
        song.minutesSpent=reader.readInt();
        song.leftClicks=reader.readInt();
        song.rightClicks=reader.readInt();
        song.blocksAdded=reader.readInt();
        song.blocksRemoved=reader.readInt();
        song.importName=reader.readString()||undefined;
        if(song.version>=4){
            song.loop.enabled=!!reader.readByte();
            song.loop.totalLoops=reader.readByte();
            song.loop.startTick=reader.readShort();
        }
        const rawNotes=[];
        let tick=-1;
        for(;;){
            const jump=reader.readShort();
            if(jump===0)break;
            tick+=jump;
            let layer=-1;
            for(;;){
                const layerJump=reader.readShort();
                if(layerJump===0)break;
                layer+=layerJump;
                const instrument=reader.readByte();
                const key=reader.readByte();
                let velocity=100,panning=0,pitch=0;
                if(song.version>=4){
                    velocity=reader.readByte();
                    panning=reader.readUnsignedByte()-100;
                    pitch=reader.readShort();
                }
                rawNotes.push({instrument,key:key+9,velocity,panning,pitch,layer,tick});
            }
        }
        if(song.version>0){
            for(let i=0;i<layerCount;i++){
                const layer=song.layers.create();
                const name=reader.readString();
                layer.name=name||undefined;
                if(song.version>=4){
                    const flags=reader.readByte();
                    if(flags===1)layer.isLocked=true;
                    if(flags===2)layer.isSolo=true;
                }
                layer.volume=reader.readByte();
                if(song.version>=2)layer.stereo=reader.readUnsignedByte()-100;
            }
        }
        const customInstrumentCount=reader.readByte();
        for(let i=0;i<customInstrumentCount;i++){
            const name=reader.readString();
            const soundFile=reader.readString();
            const key=reader.readByte();
            const pressKey=!!reader.readByte();
            song.instruments.set(song.instruments.firstCustomIndex+i,new Instrument({name:name||undefined,soundFile,key,pressKey}));
        }
        for(const noteData of rawNotes){
            let layer=song.layers.all[noteData.layer];
            if(!layer){
                while(song.layers.all.length<=noteData.layer)song.layers.create();
                layer=song.layers.all[noteData.layer];
            }
            layer.notes.create(noteData.tick,noteData.instrument,{key:noteData.key,velocity:noteData.velocity,panning:noteData.panning,pitch:noteData.pitch});
        }
        return song;
    }
    try{
        const song=fromArrayBuffer(arrayBuffer);
        const notes=[];
        for(const layer of song.layers){
            for(const[tick,note]of layer.notes){
                if(note.key>=9&&note.key<=96){
                    notes.push({tick:tick,layer:0,instrument:note.instrument,key:note.key,velocity:note.velocity,panning:note.panning||0,pitch:note.pitch||0});
                }
            }
        }
        let songLength=0;
        for(const layer of song.layers){
            let maxTick=0;
            for(const t of layer.notes.getTicks()){if(t>maxTick)maxTick=t;}
            if(maxTick>songLength)songLength=maxTick;
        }
        if(notes.length===0)return{notes:[],songLength:0,tempo:10,songName:"",songAuthor:"",version:0,loop:{enabled:false,startTick:0,totalLoops:0}};
        return{notes,songLength:songLength+1,tempo:song.getTempo(),timePerTick:20/song.getTempo()*50,songName:song.name||"",songAuthor:song.author||"",...nbsCredits(song),version:song.version,loop:{enabled:!!song.loop.enabled,startTick:song.loop.startTick|0,totalLoops:song.loop.totalLoops|0}};
    }catch(e){
        throw new ScoreError('NBS_PARSE',e.message);
    }
}
// D 乐器映射常量
// D.1 GM 到 MC 映射
const GM_TO_MINECRAFT=Object.freeze([0,15,15,15,0,0,5,14,7,7,7,10,10,9,7,5,6,10,6,6,6,6,6,6,5,5,0,5,1,12,12,5,1,1,1,1,5,5,1,15,6,6,6,6,6,1,0,3,6,6,6,6,6,6,6,3,6,6,6,12,6,12,12,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,13,6,6,6,5,6,6,1,7,6,6,6,6,6,6,8,8,6,8,5,15,6,6,5,14,14,14,5,10,6,6,6,8,11,10,9,2,3,3,8,4,6,8,6,7,2,3,3]);
const GM_OCTAVE_OFFSET=Object.freeze([0,0,0,0,0,0,12,0,-24,-24,-24,0,0,-24,-24,12,-12,0,-12,-12,-12,-12,-12,-12,12,12,0,12,24,24,24,36,24,24,24,24,12,12,24,0,-12,-12,-12,-12,-12,24,0,0,-12,-12,-12,-12,-12,-12,-12,-12,-12,-12,-12,24,-12,24,24,-12,-12,-12,-12,-12,-12,-12,-12,-12,-12,-12,-12,-12,-12,-12,-12,-12,0,-12,-12,-12,12,-12,-12,24,-24,-12,-12,-12,-12,-12,-12,-24,-24,-12,-24,12,0,-12,-12,12,0,0,0,12,0,-12,-12,-12,-24,-12,0,-24,0,0,0,-24,12,-12,-24,12,24,0,0,0]);
const DRUM_TO_MINECRAFT=Object.freeze({24:13,25:3,26:4,27:3,28:3,29:4,30:4,31:4,32:4,33:4,34:8,35:2,36:2,37:4,38:3,39:4,40:3,41:2,42:3,43:2,44:3,45:2,46:3,47:2,48:2,49:3,50:2,51:3,52:3,53:3,54:4,55:3,56:11,57:3,58:4,59:3,60:4,61:4,62:4,63:2,64:2,65:3,66:3,67:9,68:9,69:4,70:4,71:6,72:6,73:4,74:4,75:4,76:4,77:4,78:12,79:12,80:4,81:8,82:3,83:8,84:8,85:4,86:2,87:2});
const DRUM_PITCH_OFFSET=Object.freeze({24:39,25:8,26:25,27:18,28:27,29:16,30:13,31:9,32:6,33:2,34:17,35:10,36:6,37:6,38:8,39:6,40:4,41:6,42:22,43:13,44:22,45:15,46:18,47:20,48:23,49:17,50:23,51:24,52:8,53:13,54:18,55:18,56:5,57:13,58:2,59:13,60:9,61:2,62:8,63:22,64:15,65:13,66:8,67:12,68:5,69:20,70:23,71:34,72:33,73:17,74:11,75:18,76:10,77:5,78:25,79:26,80:16,81:19,82:22,83:6,84:15,85:21,86:14,87:7});
const INSTRUMENT_SOUND_MAP=Object.freeze({0:"harp",1:"bass",2:"bd",3:"snare",4:"hat",5:"guitar",6:"flute",7:"bell",8:"chime",9:"xylophone",10:"iron_xylophone",11:"cow_bell",12:"didgeridoo",13:"bit",14:"banjo",15:"pling"});
const PERCUSSION_INSTRUMENTS=Object.freeze([2,3,4]);
const JAVA_SOUND_MAP=Object.freeze({0:"harp",1:"bass",2:"basedrum",3:"snare",4:"hat",5:"guitar",6:"flute",7:"bell",8:"chime",9:"xylophone",10:"iron_xylophone",11:"cow_bell",12:"didgeridoo",13:"bit",14:"banjo",15:"pling"});
const JAVA_KEY_MIN=42;
const JAVA_KEY_MAX=66;
function getSoundFileName(instrumentId,harpOnly){return INSTRUMENT_SOUND_MAP[effectiveInstrument(instrumentId,harpOnly)]||"harp";}

// G.1 音高与音符名
// 以整数音分折叠，越过上下界才移八度。保留整数键位供瀑布图和 NBS 使用。
function javaNotePitch(key,octaveShift,pitch=0){
    let total=(key+octaveShift*12)*100+pitch;
    if(total>JAVA_KEY_MAX*100)total-=1200*Math.ceil((total-JAVA_KEY_MAX*100)/1200);
    if(total<JAVA_KEY_MIN*100)total+=1200*Math.ceil((JAVA_KEY_MIN*100-total)/1200);
    const cents=pitch%100;
    return {key:(total-cents)/100,pitch:cents||0};
}
function notePlaybackRate(key,octaveShift,pitch=0){
    const offset=(key+octaveShift*12-54)*100+pitch;
    const rate=Math.pow(2,offset/1200);
    // 六位小数的命令参数不得舍入到零或变为科学记数法。
    if(!(rate>=0.0000005&&rate<1e21))throw new ScoreError('PITCH_RANGE','Pitch outside command range');
    return rate;
}
function keyToPitch(key,octaveShift,cents){return notePlaybackRate(key,octaveShift,cents).toFixed(6);}
function previewNoteParams(note,octaveShift=0,harpOnly=false){
    return {
        soundName:getSoundFileName(note.instrument,harpOnly),
        playbackRate:notePlaybackRate(note.key,octaveShift,note.pitch),
        gain:Math.max(0,(note.velocity===undefined?100:note.velocity)/100)
    };
}
function getNoteName(key){
    const names=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
    if(key<0){const noteIndex=((key%12)+12)%12;return names[noteIndex];}
    return names[key%12]+Math.floor(key/12);
}
function getShiftedNoteName(key,octaveShift){return getNoteName(key+octaveShift*12);}
// G.2 按乐器与音高分组
function groupNotesByInstrumentAndPitch(notes){
    const map=new Map();
    for(const note of notes){
        const pitch=note.pitch??0;
        const key=`${note.instrument}_${note.key}_${pitch}`;
        if(!map.has(key))map.set(key,{instrument:note.instrument,key:note.key,pitch,entries:[]});
        const entry={tick:note.tick,velocity:note.velocity||100};
        if(note.layerGain!==undefined)entry.layerGain=note.layerGain;
        map.get(key).entries.push(entry);
    }
    const result=[];
    for(const data of map.values()){
        const seen=new Set(),uniqEntries=[];
        for(const e of data.entries){const k=`${e.tick}_${e.velocity}`;if(!seen.has(k)){seen.add(k);uniqEntries.push(e);}}
        uniqEntries.sort((a,b)=>a.tick-b.tick);
        const uniqueTicks=[...new Set(uniqEntries.map(e=>e.tick))];
        result.push({...data,entries:uniqEntries,ticks:uniqueTicks,noteName:getNoteName(data.key),tickCount:uniqueTicks.length});
    }
    return result.sort((a,b)=>a.instrument-b.instrument||a.key-b.key||a.pitch-b.pitch);
}
function splitGroupByVelocity(group,enableVelocity){
    if(!enableVelocity){
        if(!group.entries?.some(e=>e.layerGain!==undefined&&e.layerGain!==1)){
            return [{instrument:group.instrument,key:group.key,ticks:group.ticks,volumeScale:1}];
        }
        const byGain=new Map();
        for(const e of group.entries){
            const gain=Math.max(0,Math.min(1,Math.round((e.layerGain??1)*1000)/1000));
            if(!byGain.has(gain))byGain.set(gain,new Set());
            byGain.get(gain).add(e.tick);
        }
        return Array.from(byGain,([volumeScale,ticks])=>({
            instrument:group.instrument,key:group.key,ticks:[...ticks].sort((a,b)=>a-b),volumeScale
        }));
    }
    const buckets=new Map();
    for(const e of group.entries){
        const v=Math.max(1,Math.min(127,e.velocity||100)),bucket=Math.max(1,Math.min(8,Math.round(v/16)));
        if(!buckets.has(bucket))buckets.set(bucket,{ticks:[],scale:bucket/8,seen:new Set()});
        const b=buckets.get(bucket);
        if(!b.seen.has(e.tick)){b.seen.add(e.tick);b.ticks.push(e.tick);}
    }
    const out=[];
    for(const data of buckets.values()){data.ticks.sort((a,b)=>a-b);out.push({instrument:group.instrument,key:group.key,ticks:data.ticks,volumeScale:data.scale});}
    return out;
}
function sanitizeScoreboardName(value){
    const v=String(value==null?'':value).trim().replace(/[^A-Za-z0-9_.+-]/g,'').substring(0,16);
    return v||'t';
}
// 原版输入框的过滤规则。核心调用者传入的是完整 ID，不能靠删字符来修复。
function sanitizeCustomSound(value){return String(value??'').replace(/[^a-zA-Z0-9.]/g,'').substring(0,64);}
function validateCustomSound(value){
    if(value==null)return '';
    if(typeof value==='string'&&!/[^\x20-\x7e]/.test(value)){
        const id=value.trim();
        if(!id||(id.length<=64&&/^[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)?$/.test(id)))return id;
    }
    throw new ScoreError('INVALID_SOUND_ID','Invalid custom sound ID');
}
// 循环方块先加一，连锁方块随后匹配。Java 的命令选择器保留零基 tick，
// 因此首次供电前要停在 -1。基岩版选择器本身已加一，仍从 0 起步。
function scoreboardCommands(value,platform='bedrock'){
    const name=sanitizeScoreboardName(value);
    return {
        name,
        resetCmd:'scoreboard players set @a '+name+' '+(platform==='java'?-1:0),
        cycleCmd:'scoreboard players add @a '+name+' 1'
    };
}
function buildLoopEntry(name,loop,platform){
    if(!loop||!loop.enabled)return null;
    const songLength=loop.songLength|0,start=loop.startTick|0;
    if(!(songLength>0)||start<0||start>=songLength)return null;
    // 回跳位于所有发声命令之后。Java 在末音所在刻回到循环起点的前一刻，
    // 下一次累加恰好命中起点，同刻和弦与末音都只执行一次。
    const java=platform==='java';
    const threshold=java?songLength-1:songLength+1;
    const resetTo=java?start-1:start;
    return{
        seq:0,
        noteName:'Loop',
        shiftedNoteName:'Loop',
        instrument:-1,
        instrumentName:'NBS loop',
        key:-1,
        pitch:'-',
        sound:'',
        ticks:[],
        tickCount:0,
        cmd:'scoreboard players set @a[scores={'+name+'='+threshold+'..}] '+name+' '+resetTo,
        isLoop:true,
        loopStart:start,
        loopEnd:songLength-1,
        loopThreshold:threshold,
        totalLoops:loop.totalLoops|0
    };
}

// 匹配音色与力度后，同一乐器、音高、音量的触发点只发声一次。
// Java 旧入口也接受未移调的分组，故保留 javaShift 参数。
function effectiveInstrument(instrument,harpOnly){
    return harpOnly&&!PERCUSSION_INSTRUMENTS.includes(instrument)?0:instrument;
}
function commandGroups(groups,harpOnly,enableVelocity,javaShift=null){
    const merged=new Map();
    for(const group of groups){
        const instrument=effectiveInstrument(group.instrument,harpOnly);
        const {key,pitch=0}=javaShift===null?group:javaNotePitch(group.key,javaShift,group.pitch);
        // 相同的实际音高可由不同键位和微调组成；不使用舍入后的倍率去重。
        const totalCents=key*100+pitch;
        for(const part of splitGroupByVelocity(group,enableVelocity)){
            const id=instrument+'_'+totalCents+'_'+part.volumeScale;
            if(!merged.has(id))merged.set(id,{instrument,key,pitch,volumeScale:part.volumeScale,ticks:new Set()});
            const ticks=merged.get(id).ticks;
            for(const tick of part.ticks)ticks.add(tick);
        }
    }
    return Array.from(merged.values(),g=>({...g,ticks:[...g.ticks].sort((a,b)=>a-b)}));
}

function finishCommands(chainCmds,scoreboard,loop,platform='bedrock'){
    chainCmds.sort((a,b)=>{
        if(a.instrument===b.instrument)return a.key-b.key;
        const aP=PERCUSSION_INSTRUMENTS.includes(a.instrument),bP=PERCUSSION_INSTRUMENTS.includes(b.instrument);
        if(aP&&!bP)return 1;
        if(!aP&&bP)return -1;
        return a.instrument-b.instrument;
    });
    chainCmds.forEach((cmd,i)=>cmd.seq=i+1);
    const loopEntry=buildLoopEntry(scoreboard.name,loop,platform);
    if(loopEntry){loopEntry.seq=chainCmds.length+1;chainCmds.push(loopEntry);}
    return{...scoreboard,chainCmds};
}
// H.1 生成循环与连锁指令
function generateCommands(groups,octaveShift,harpOnly,customSoundKey,enableVelocity,options={}){
    const scoreboard=scoreboardCommands(options.scoreboardName);
    const sbName=scoreboard.name;
    const sbTargets=v=>'@a[scores={'+sbName+'='+v+'}]';
    const chainCmds=[];
    const custom=harpOnly?validateCustomSound(customSoundKey):'';
    for(const sg of commandGroups(groups,harpOnly,enableVelocity)){
        const isCustomSound=custom&&!PERCUSSION_INSTRUMENTS.includes(sg.instrument);
        const sound=isCustomSound?custom:'note.'+getSoundFileName(sg.instrument,false);
        const pitch=keyToPitch(sg.key,octaveShift,sg.pitch);
        const volume=parseFloat(sg.volumeScale.toFixed(2)).toString(),pitchStr=parseFloat(pitch).toString();
        const instrName=isCustomSound?sound:getSoundFileName(sg.instrument,false);
        const shifted=sg.ticks.map(t=>t+1);
        let cmd;
        if(shifted.length===1)cmd=`execute as ${sbTargets(shifted[0])} at @s run playsound ${sound} @s ~ ~ ~ ${volume} ${pitchStr}`;
        else{
            const ranges=[];
            for(let i=0;i<shifted.length;){
                const start=shifted[i++];
                let end=start;
                while(i<shifted.length&&shifted[i]===end+1)end=shifted[i++];
                ranges.push(`${sbName}=!${start}`+(start===end?'':'..'+end));
            }
            cmd=`execute as ${sbTargets('-1..')} at @s unless entity @s[scores={${ranges.join(',')}}] run playsound ${sound} @s ~ ~ ~ ${volume} ${pitchStr}`;
        }
        chainCmds.push({seq:0,noteName:getNoteName(sg.key),shiftedNoteName:getShiftedNoteName(sg.key,octaveShift),instrument:sg.instrument,instrumentName:instrName,key:sg.key,pitch:pitch,sound:sound,ticks:sg.ticks,tickCount:sg.ticks.length,cmd:cmd});
    }
    return finishCommands(chainCmds,scoreboard,options.loop);
}
// 长度检查和最终拼接共用同一套文本片段，包含前导空格与十进制位数。
const JAVA_COMMAND_LIMIT=31520;
function javaHead(first,last,sbName){
    const range=last===undefined?first:first+'..'+last;
    return `execute as @a[scores={${sbName}=${range}}] at @s`;
}
function javaGap(previous,next,sbName){
    const start=previous+1,end=next-1;
    if(start>end)return '';
    return ` unless score @s ${sbName} matches ${start===end?start:start+'..'+end}`;
}
function javaTail(sound,pitch,volume){
    return ` run playsound ${sound} record @s ~ ~ ~ ${volume} ${pitch}`;
}
function buildJavaCommand(ticks,sound,pitch,volume,sbName){
    const parts=[javaHead(ticks[0],ticks.length>1?ticks[ticks.length-1]:undefined,sbName)];
    for(let i=1;i<ticks.length;i++){
        const gap=javaGap(ticks[i-1],ticks[i],sbName);
        if(gap)parts.push(gap);
    }
    parts.push(javaTail(sound,pitch,volume));
    return parts.join('');
}
function generateJavaCommands(groups,octaveShift,harpOnly,enableVelocity,options={}){
    const scoreboard=scoreboardCommands(options.scoreboardName,'java');
    const sbName=scoreboard.name;
    const chainCmds=[];
    for(const data of commandGroups(groups,harpOnly,enableVelocity,octaveShift)){
        const {instrument,key,ticks}=data;
        const instrumentName=JAVA_SOUND_MAP[instrument]||'harp';
        const sound='minecraft:block.note_block.'+instrumentName;
        const pitch=keyToPitch(key,0,data.pitch),volume=data.volumeScale.toFixed(2);
        const tailLength=javaTail(sound,pitch,volume).length;
        // 每段至少包含一个 tick。只累计新增的间隙，换段后丢弃跨段间隙。
        for(let i=0;i<ticks.length;){
            let end=i+1,gapLength=0;
            while(end<ticks.length){
                gapLength+=javaGap(ticks[end-1],ticks[end],sbName).length;
                if(javaHead(ticks[i],ticks[end],sbName).length+gapLength+tailLength>JAVA_COMMAND_LIMIT)break;
                end++;
            }
            const segment=ticks.slice(i,end);
            chainCmds.push({
                seq:0,noteName:getNoteName(key),shiftedNoteName:getNoteName(key),
                instrument,instrumentName,key,pitch,sound,ticks:segment,tickCount:segment.length,
                cmd:buildJavaCommand(segment,sound,pitch,volume,sbName)
            });
            i=end;
        }
    }
    return finishCommands(chainCmds,scoreboard,options.loop,'java');
}

// 同一份预处理结果可以直接用于试听、瀑布图和多次指令生成。
// 基岩版保留音高，移调通过 pitch 体现。Java 版先折入音域，再按折叠后的音高分组。
function prepareNotes(notes,{platform='bedrock',octaveShift=0}={},previous){
    const java=platform==='java';
    // 可选的上次结果由调用方持有。只读源数组相同才可复用，核心不留跨曲谱缓存。
    if(previous&&previous.sourceNotes===notes&&previous.platform===platform){
        if(previous.octaveShift===octaveShift)return previous;
        if(!java)return {...previous,octaveShift,effectiveOctaveShift:octaveShift};
    }
    const previewNotes=java?notes.map(n=>({
        tick:n.tick,instrument:n.instrument,
        ...javaNotePitch(n.key,octaveShift,n.pitch),
        velocity:n.velocity,panning:n.panning,
        ...(n.layerGain===undefined?{}:{layerGain:n.layerGain})
    })):notes;
    return {
        sourceNotes:notes,platform,octaveShift,previewNotes,effectiveOctaveShift:java?0:octaveShift,
        groups:groupNotesByInstrumentAndPitch(previewNotes)
    };
}
// 已预处理的分组固定了平台和移调。改变这两项时，请将上次结果交给 compileScore。
function compilePrepared(prepared,options={}){
    const {platform,groups,effectiveOctaveShift}=prepared;
    if((options.platform!==undefined&&options.platform!==platform)||
       (options.octaveShift!==undefined&&options.octaveShift!==prepared.octaveShift)){
        throw new TypeError('Platform or octave changed. Use compileScore with the original notes.');
    }
    const {soundMode='multi',customSoundKey,enableVelocity=false}=options;
    const harpOnly=soundMode==='harp'||soundMode==='custom';
    if(platform==='java')return generateJavaCommands(groups,effectiveOctaveShift,harpOnly,enableVelocity,options);
    return generateCommands(groups,effectiveOctaveShift,harpOnly,soundMode==='custom'?customSoundKey:null,enableVelocity,options);
}
function compileScore(notes,options={},previous){
    const prepared=prepareNotes(notes,options,previous);
    return {prepared,...compilePrepared(prepared,options)};
}

// 试听和瀑布图共用音符索引。指令重新分段时只需要替换第二个索引。
function indexNotesByTick(notes){
    const index=new Map();
    for(const note of notes){
        if(!index.has(note.tick))index.set(note.tick,[]);
        index.get(note.tick).push(note);
    }
    return index;
}
function indexCommandsByTick(chainCmds){
    const index=new Map();
    chainCmds.forEach((command,i)=>{
        for(const tick of command.ticks){
            if(!index.has(tick))index.set(tick,[]);
            index.get(tick).push(i);
        }
    });
    return index;
}

function foldKeyIntoRange(key,lo,hi){
    let k=key|0;
    if(!(hi>lo))return k;
    let guard=200;
    while(k<lo&&guard-->0)k+=12;
    while(k>hi&&guard-->0)k-=12;
    return k;
}
// CBND writes always use v2. Input is a score, never a folded or deduplicated command list.
function exportToCBND(score,metadata={}){
    if(!score?.notes?.length)throw new ScoreError('SCORE_EMPTY','No CBND notes');
    const data={...score};
    if(score.timePerTick!=null)data.tempo=1000/score.timePerTick;
    for(const field of ['songName','songAuthor','sourceType','licenseType','source','licenseURL']){
        if(metadata[field]!==undefined)data[field]=metadata[field];
    }
    if(data.licenseType!==score.licenseType&&metadata.licenseURL===undefined)delete data.licenseURL;
    try{return cbndCodec().encodeV2(data);}
    catch(error){throw new ScoreError('CBND_ENCODE',error.message);}
}
// Read-only support for historical CBND files.
class BitReader{
    constructor(bytes){this.bytes=bytes;this.bitIndex=0;this.length=bytes.length*8;}
    readBits(bitLength){
        if(this.bitIndex+bitLength>this.length)throw new ScoreError('CBND_EOF','BitReader read out of range');
        let value=0;
        for(let i=0;i<bitLength;i++){
            const byteIndex=Math.floor(this.bitIndex/8);
            const bitOffset=7-(this.bitIndex%8);
            const bit=(this.bytes[byteIndex]>>bitOffset)&1;
            value=(value<<1)|bit;
            this.bitIndex++;
        }
        return value;
    }
}
function cbndCodec(){
    return typeof CBNDv2!=='undefined'?CBNDv2:require('./src/cbnd-v2.js');
}
function parseCBND(arrayBuffer){
    const bytes=new Uint8Array(arrayBuffer);
    if(bytes[0]===67&&bytes[1]===66&&bytes[2]===78&&bytes[3]===68){
        if(bytes.length<6)throw new ScoreError('CBND_EOF','Truncated CBND header');
        if(bytes[4]!==2||(bytes[5]&240)!==128)throw new ScoreError('CBND_VERSION','Unsupported CBND version');
        try{
            const score=cbndCodec().decodeV2(bytes);
            return {...score,cbndVersion:2};
        }catch(error){throw new ScoreError('CBND_INVALID',error.message);}
    }
    const reader=new BitReader(bytes);
    const tempo=reader.readBits(8);
    const startMarker=reader.readBits(16);
    if(startMarker!==0)throw new ScoreError('CBND_START','Bad CBND start marker');
    const allNotes=[];
    let maxTick=0;
    let isEnd=false;
    while(!isEnd){
        const instrId=reader.readBits(4);
        const key=reader.readBits(7);
        let tVal;
        while(true){
            tVal=reader.readBits(16);
            if(tVal===0)break;
            else if(tVal===0xFFFF){isEnd=true;break;}
            else{
                const tick=tVal-1;
                if(tick>maxTick)maxTick=tick;
                allNotes.push({tick:tick,key:key,velocity:100,instrument:instrId,channel:0});
            }
        }
    }
    const songLength=maxTick+1;
    // N.4.1 循环标记
    let loop=null;
    if(reader.length-reader.bitIndex>=24){
        const loopRaw=reader.readBits(16);
        const loopCnt=reader.readBits(8);
        if(loopRaw>=1&&loopRaw<=0xFFFE&&(loopRaw-1)<songLength){
            loop={enabled:true,startTick:loopRaw-1,totalLoops:loopCnt,songLength:songLength};
        }
    }
    return{notes:allNotes,songLength,tempo,loop};
}

// Q 命令方块几何。按需计算相对坐标，导出器可以先检查高度，无需复制整条指令链。
const BE_FACING=Object.freeze({down:0,up:1,north:2,south:3,west:4,east:5});
function commandGeometry(count,{layout='default',format='structure'}={}){
    const world=format==='mcworld';
    const width=world?16:8,perLayer=width*width;
    const total=2+count;
    const size=layout==='vertical'?[1,total,1]:layout==='horizontal'?[1,1,total]:
        [width,Math.ceil(total/perLayer),width];
    function position(i){
        if(layout==='vertical')return {x:0,y:i,z:0};
        if(layout==='horizontal')return {x:0,y:0,z:i};
        const y=Math.floor(i/perLayer),row=Math.floor(i%perLayer/width),col=i%width;
        return {x:row%2?width-1-col:col,y,z:y%2?width-1-row:row};
    }
    function direction(a,b){
        if(b.y!==a.y)return b.y>a.y?'up':'down';
        if(b.x!==a.x)return b.x>a.x?'east':'west';
        return b.z>a.z?'south':'north';
    }
    function facingAt(i,p){
        if(layout==='vertical')return 'up';
        if(layout==='horizontal')return 'south';
        // 恰好占满最后一层时，原版结构朝上，世界存档沿用上一块的朝向。
        const last=i===total-1;
        if((i+1)%perLayer===0&&(!last||!world))return 'up';
        return last?direction(position(i-1),p):direction(p,position(i+1));
    }
    return {size,total,layout,layers:layout==='default'?size[1]:total,posOf:position,
        facingAt:(i,p=position(i))=>facingAt(i,p)};
}
function buildCommandLayout({resetCmd,cycleCmd,chainCmds},options){
    const {size,total,posOf:position,facingAt}=commandGeometry(chainCmds.length,options);
    function blockAt(i){
        if(!Number.isInteger(i)||i<0||i>=total)throw new RangeError('Command block index out of range');
        const p=position(i),facing=facingAt(i,p);
        const blockName=i===0?'minecraft:command_block':
            i===1?'minecraft:repeating_command_block':'minecraft:chain_command_block';
        const cmd=i===0?resetCmd:i===1?cycleCmd:chainCmds[i-2].cmd;
        return {...p,blockName,cmd,auto:i>=2?1:0,facing,facingDirection:BE_FACING[facing]};
    }
    return {size,total,blockAt};
}

// T.3.1 NBS 编码
const NBS_SHORT_MAX=0x7fff;
const NBS_SOUND_TO_INSTRUMENT=(function(){
    const m={};
    for(const[id,name]of Object.entries(INSTRUMENT_SOUND_MAP))m[name]=+id;
    return Object.freeze(m);
})();
function buildNBSFile(notes,songLength,tempoValue,loopInfo,songName,songAuthor,harpOnly=false,octaveShift=0,metadata={}){
    const bytes=[];
    const u8=v=>{bytes.push(v&0xFF);};
    const i16=v=>{v=Math.max(-32768,Math.min(32767,v|0));bytes.push(v&0xFF,(v>>8)&0xFF);};
    const i32=v=>{v=v|0;bytes.push(v&0xFF,(v>>8)&0xFF,(v>>16)&0xFF,(v>>24)&0xFF);};
    const str=s=>{const b=new TextEncoder().encode(s||'');i32(b.length);for(let i=0;i<b.length;i++)bytes.push(b[i]);};
    const byTick=new Map();
    let dropped=0;
    for(const n of notes){
        const key=foldKeyIntoRange(n.key+octaveShift*12,9,97);
        if(key<9||key>97){dropped++;continue;}
        const instr=NBS_SOUND_TO_INSTRUMENT[getSoundFileName(n.instrument,harpOnly)];
        if(instr===undefined){dropped++;continue;}
        let vel=Math.round(n.velocity===undefined?100:n.velocity);
        vel=Math.max(0,Math.min(100,vel));
        const t=n.tick;
        if(!Number.isInteger(t)||t<0||t>0x7fffffff)
            throw new ScoreError('NBS_TICK_RANGE','Invalid NBS tick');
        let arr=byTick.get(t);
        if(!arr){arr=[];byTick.set(t,arr);}
        arr.push({instr:instr,keyByte:key-9,vel:vel,pitch:n.pitch??0});
    }
    if(byTick.size===0)throw new ScoreError('NBS_EMPTY','No notes to write to NBS');
    const ticks=[...byTick.keys()].sort((a,b)=>a-b);
    const instrSet=new Set();
    for(const arr of byTick.values())for(const x of arr)instrSet.add(x.instr);
    const instrOrder=[...instrSet].sort((a,b)=>a-b);
    const maxPoly=new Map();
    for(const id of instrOrder)maxPoly.set(id,1);
    for(const arr of byTick.values()){
        const per=new Map();
        for(const x of arr)per.set(x.instr,(per.get(x.instr)||0)+1);
        for(const[id,c]of per)if(c>maxPoly.get(id))maxPoly.set(id,c);
    }
    const layerStart=new Map();
    let layerCount=0;
    for(const id of instrOrder){layerStart.set(id,layerCount);layerCount+=maxPoly.get(id);}
    // The v5 header has a signed short for length. Readers derive the timeline from note jumps.
    const fullLength=Math.max(ticks[ticks.length-1]+1,Math.round(songLength||1));
    const songLen=Math.min(NBS_SHORT_MAX,fullLength);
    const tempoField=Math.max(1,Math.min(NBS_SHORT_MAX,Math.round((tempoValue||20)*100)));
    const lp=loopInfo&&loopInfo.enabled?loopInfo:null;
    if(lp&&(!Number.isInteger(lp.startTick)||lp.startTick<0||lp.startTick>NBS_SHORT_MAX))
        throw new ScoreError('NBS_LOOP_RANGE','NBS loop start must be between 0 and 32767');
    const loopOn=!!lp&&lp.startTick<fullLength;
    i16(0);
    u8(5);
    u8(16);
    i16(songLen);
    i16(layerCount);
    str(songName||'');
    str(songAuthor||'');
    str(metadata.originalAuthor||'');
    str(nbsDescription(metadata));
    i16(tempoField);
    u8(0);u8(10);u8(4);
    i32(0);i32(0);i32(0);i32(0);i32(0);
    str('');
    u8(loopOn?1:0);
    u8(loopOn?Math.max(0,Math.min(255,lp.totalLoops|0)):0);
    i16(loopOn?lp.startTick:0);
    let prevTick=-1;
    for(const t of ticks){
        // A zero layer jump closes this column without adding a note. Advance across
        // long rests in positive signed-short steps, including the jump from -1.
        let gap=t-prevTick;
        while(gap>NBS_SHORT_MAX){
            i16(NBS_SHORT_MAX);
            i16(0);
            gap-=NBS_SHORT_MAX;
        }
        i16(gap);
        prevTick=t;
        const arr=byTick.get(t);
        const byInstr=new Map();
        for(const x of arr){
            let a=byInstr.get(x.instr);
            if(!a){a=[];byInstr.set(x.instr,a);}
            a.push(x);
        }
        const slots=[];
        for(const id of instrOrder){
            const list=byInstr.get(id);
            if(!list)continue;
            list.sort((a,b)=>b.keyByte-a.keyByte);
            const base=layerStart.get(id);
            for(let i=0;i<list.length;i++)slots.push({layer:base+i,note:list[i]});
        }
        slots.sort((a,b)=>a.layer-b.layer);
        let prevLayer=-1;
        for(const s of slots){
            i16(s.layer-prevLayer);
            prevLayer=s.layer;
            u8(s.note.instr);
            u8(s.note.keyByte);
            u8(s.note.vel);
            u8(100);
            i16(s.note.pitch);
        }
        i16(0);
    }
    i16(0);
    for(const id of instrOrder){
        const cnt=maxPoly.get(id);
        const nm=INSTRUMENT_SOUND_MAP[id]||('inst'+id);
        for(let i=0;i<cnt;i++){
            str(cnt>1?(nm+' '+(i+1)):nm);
            u8(0);
            u8(100);
            u8(100);
        }
    }
    u8(0);
    return{dropped,bytes:new Uint8Array(bytes),lengthLimited:fullLength>songLen};
}

// T.3.2 单声道 WAV。音源是 {音色名: {data: Float32Array, sampleRate}}，无需 Web Audio。
// 调用者可以传入进度和让出执行权的回调。二者都不参与采样与编码。
function normalizeWavSampleRate(value){
    const rate=parseInt(value,10);
    return Number.isFinite(rate)?Math.max(1,Math.min(768000,rate)):48000;
}
async function buildWAVFile(notes,samples,options={}){
    const {songLength=1,timePerTick=50,octaveShift=0,harpOnly=false,onProgress:report,yieldControl}=options;
    const sampleRate=normalizeWavSampleRate(options.sampleRate);
    if(!Object.keys(samples).length)throw new ScoreError('WAV_NO_SAMPLES','No audio samples available');
    const secPerTick=(timePerTick>0?timePerTick:50)/1000;
    const items=[];
    let endSec=Math.max(1,songLength)*secPerTick;
    for(const note of notes){
        const {soundName,playbackRate,gain}=previewNoteParams(note,octaveShift,harpOnly);
        const sample=samples[soundName];
        if(!sample?.data?.length||!(sample.sampleRate>0))continue;
        const startSec=(note.tick|0)*secPerTick;
        const step=playbackRate*sample.sampleRate/sampleRate;
        const durSec=sample.data.length/sample.sampleRate/playbackRate;
        items.push({data:sample.data,step,gain,startSec});
        if(startSec+durSec>endSec)endSec=startSec+durSec;
    }
    if(!items.length)throw new ScoreError('WAV_EMPTY','No notes with matching audio samples');
    const frames=Math.max(1,Math.ceil(endSec*sampleRate));
    if(frames>40000000)throw new ScoreError('WAV_TOO_LONG','Too many audio frames');
    const mix=new Float32Array(frames);
    if(report)report(0.05);
    for(let k=0;k<items.length;k++){
        const it=items[k],srcBuf=it.data,n=srcBuf.length;
        const start=Math.round(it.startSec*sampleRate);
        const end=Math.min(frames,start+Math.ceil(n/it.step));
        let pos=0;
        for(let o=start;o<end;o++){
            const ip=pos|0;
            if(ip>=n)break;
            const frac=pos-ip;
            const s0=srcBuf[ip];
            const s1=(ip+1<n)?srcBuf[ip+1]:0;
            mix[o]+=(s0+(s1-s0)*frac)*it.gain;
            pos+=it.step;
        }
        if(report&&(k&7)===7)report(0.05+0.65*(k+1)/items.length);
        if(yieldControl&&(k&63)===63)await yieldControl();
    }
    let peak=0;
    for(let i=0;i<frames;i++){const a=mix[i]<0?-mix[i]:mix[i];if(a>peak)peak=a;}
    const norm=peak>1?(1/peak):1;
    const dataLen=frames*2;
    const ab=new ArrayBuffer(44+dataLen);
    const dv=new DataView(ab);
    const ws=(off,s)=>{for(let i=0;i<s.length;i++)dv.setUint8(off+i,s.charCodeAt(i));};
    ws(0,'RIFF');dv.setUint32(4,36+dataLen,true);ws(8,'WAVE');
    ws(12,'fmt ');dv.setUint32(16,16,true);dv.setUint16(20,1,true);dv.setUint16(22,1,true);
    dv.setUint32(24,sampleRate,true);dv.setUint32(28,sampleRate*2,true);dv.setUint16(32,2,true);dv.setUint16(34,16,true);
    ws(36,'data');dv.setUint32(40,dataLen,true);
    const out=new Int16Array(ab,44,frames);
    for(let i=0;i<frames;i++){
        let x=mix[i]*norm;
        if(x>0.85)x=0.85+0.15*Math.tanh((x-0.85)/0.15);
        else if(x<-0.85)x=-0.85-0.15*Math.tanh((-x-0.85)/0.15);
        let v=Math.round(x*32767);
        if(v>32767)v=32767;else if(v<-32768)v=-32768;
        out[i]=v;
        if(report&&(i&65535)===65535)report(0.7+0.28*(i+1)/frames);
    }
    if(report)report(1);
    return ab;
}

// V 红石布局。几何计算仅依赖原始音符与显式配置。
const RS_INS_JAVA_NAMES=Object.freeze(Object.values(JAVA_SOUND_MAP));
const RS_KEY_MIN=42,RS_KEY_MAX=66;
const RS_MAX_DELAY=4,RS_MS_PER_TICK=100;
const RS_ROW_STRIDE=3;
const RS_BASE_Y=0,RS_POWER_Y=1,RS_CIRCUIT_Y=2;
const RS_MAX_CHAIN=11,RS_SLOTS_PER_STEP=2*RS_MAX_CHAIN;
const RS_ROW_SPAN_MIN=16,RS_ROW_SPAN_MAX=256,RS_ROW_SPAN_STEP=16;
const RS_SIGN_ROTATION=4;
const RS_CHAIN_MAX_MID=15;
const RS_CHAIN_MAX_TAIL=15-1-RS_ROW_STRIDE;
const RS_DEFAULT_SUPPORT_BLOCK='minecraft:stone';
function rsNormalizeBlockId(raw){
    var s=String(raw==null?'':raw).trim().toLowerCase();
    if(!s)return RS_DEFAULT_SUPPORT_BLOCK;
    var br=s.indexOf('[');
    if(br!==-1)s=s.slice(0,br);
    s=s.replace(/[^a-z0-9_:./-]/g,'');
    if(!s)return RS_DEFAULT_SUPPORT_BLOCK;
    if(s.indexOf(':')===-1)s='minecraft:'+s;
    var parts=s.split(':');
    if(parts.length!==2||!parts[0]||!parts[1])return RS_DEFAULT_SUPPORT_BLOCK;
    return s;
}
function rsNormalizeRowSpan(v){
    var n=parseInt(v,10);
    if(!isFinite(n)||n<=0)n=RS_ROW_SPAN_MIN;
    n=Math.round(n/RS_ROW_SPAN_STEP)*RS_ROW_SPAN_STEP;
    if(n<RS_ROW_SPAN_MIN)n=RS_ROW_SPAN_MIN;
    if(n>RS_ROW_SPAN_MAX)n=RS_ROW_SPAN_MAX;
    return n;
}
const RS_NBS_NOTES_PER_ROW_MIN=2,RS_NBS_NOTES_PER_ROW_MAX=64,RS_NBS_NOTES_PER_ROW_DEFAULT=20;
function rsNormalizeNotesPerRow(v){
    var n=parseInt(v,10);
    if(!isFinite(n)||n<=0)n=RS_NBS_NOTES_PER_ROW_DEFAULT;
    n=Math.round(n/2)*2;
    if(n<RS_NBS_NOTES_PER_ROW_MIN)n=RS_NBS_NOTES_PER_ROW_MIN;
    if(n>RS_NBS_NOTES_PER_ROW_MAX)n=RS_NBS_NOTES_PER_ROW_MAX;
    return n;
}
const RS_STYLE_DEFAULT='default',RS_STYLE_NBS='nbs';
function rsNormalizeStyle(v){
    return String(v)==='nbs'?RS_STYLE_NBS:RS_STYLE_DEFAULT;
}
const RS_NBS_LAYER_H=3;
const RS_NBS_BASE_H=4;
const RS_NBS_REPEATER_DIR=Object.freeze(['south','west','north','east']);
// 两种样式按相同规则移调、选择乐器并合并红石 tick。
function groupRedstoneNotes(notes,opt){
    const shift=(opt.octaveShift||0)*12;
    const rsPerTick=opt.msPerTick/RS_MS_PER_TICK;
    const byTick=new Map();
    let noteCount=0;
    for(const n of notes){
        const key=foldKeyIntoRange(n.key+shift,RS_KEY_MIN,RS_KEY_MAX);
        if(key<RS_KEY_MIN||key>RS_KEY_MAX)continue;
        const ins=effectiveInstrument(n.instrument,opt.soundMode==='harp');
        // 按钮为 0，首个中继器至少延时 1 tick。这里直接用输出端的累计时间分组。
        const tick=1+Math.max(0,Math.round((n.tick|0)*rsPerTick));
        if(!byTick.has(tick))byTick.set(tick,[]);
        const note={ins:Math.max(0,Math.min(15,ins|0)),note:key-RS_KEY_MIN};
        if(opt.includeTicks){note.tick=n.tick;note.velocity=n.velocity??100;}
        byTick.get(tick).push(note);
        noteCount++;
    }
    const targets=[...byTick.keys()].sort((a,b)=>a-b);
    let maxSim=1,droppedNotes=0;
    const nbs=rsNormalizeStyle(opt.style)===RS_STYLE_NBS;
    for(const list of byTick.values()){
        maxSim=Math.max(maxSim,list.length);
        if(!nbs&&list.length>RS_SLOTS_PER_STEP){
            droppedNotes+=list.length-RS_SLOTS_PER_STEP;
            list.length=RS_SLOTS_PER_STEP;
        }
    }
    return {byTick,targets,noteCount,maxSim,droppedNotes};
}
const RS_NBS_SLOTS_PER_LAYER=4;
// 插入的延时列也可以接收沙音。按需遍历，试听不必铺开长休止符。
function* redstoneColumns(targets,expand=false){
    // Only bound physical circuits. Sparse playback stops when it has enough slots.
    if(expand&&targets.at(-1)>RS_MAX_DELAY*250000)throw new ScoreError('RS_TOO_LONG','Redstone circuit exceeds the delay limit');
    let previous=0;
    for(const tick of targets){
        while(tick-previous>RS_MAX_DELAY){previous+=RS_MAX_DELAY;yield previous;}
        yield tick;
        previous=tick;
    }
}
function arrangeNbsSlots(plan){
    const {byTick,targets,maxSim}=plan;
    const isSand=n=>RS_INS_JAVA_NAMES[n.ins]==='snare';
    const bad=[];
    let layers=Math.ceil(maxSim/RS_NBS_SLOTS_PER_LAYER);
    for(const tick of targets){
        const list=byTick.get(tick);
        let sandCount=0;
        for(let i=0;i<list.length;i++){
            if(!isSand(list[i]))continue;
            sandCount++;
            if(i%RS_NBS_SLOTS_PER_LAYER>=2)bad.push({list,i});
        }
        layers=Math.max(layers,Math.ceil(sandCount/2));
    }
    if(!bad.length)return layers;
    // 旧布局按全谱列序优先填空槽，再换同层、其他层的非沙音。仅保存占用的槽。
    const free=[],byLayer=[];
    let next=0;
    for(const tick of redstoneColumns(targets)){
        if(!byTick.has(tick))byTick.set(tick,[]);
        const list=byTick.get(tick);
        for(let layer=0;layer<layers;layer++)for(let k=0;k<2;k++){
            const i=layer*RS_NBS_SLOTS_PER_LAYER+k;
            if(list[i]){
                if(!isSand(list[i])){
                    const slot={list,i};
                    free.push(slot);
                    (byLayer[layer]??=[]).push(slot);
                }
                continue;
            }
            const src=bad[next++];
            list[i]=src.list[src.i];src.list[src.i]=null;
            if(next===bad.length)return layers;
        }
    }
    // 两个候选表共享槽对象，已换入沙音的槽不再可用。
    const take=slots=>{
        while(slots?.length){
            const slot=slots.pop();
            if(!isSand(slot.list[slot.i]))return slot;
        }
    };
    free.reverse();
    for(const slots of byLayer)slots?.reverse();
    for(;next<bad.length;next++){
        const {list,i}=bad[next];
        const dst=take(byLayer[Math.floor(i/RS_NBS_SLOTS_PER_LAYER)])||take(free);
        const tmp=dst.list[dst.i];dst.list[dst.i]=list[i];list[i]=tmp;
    }
    return layers;
}
// 与布局共用折叠、量化、容量限制及换槽，不创建方块，也不展开无音符的长延时。
function buildRedstonePlayback(notes,options){
    const opt={msPerTick:50,...options,includeTicks:true};
    const plan=groupRedstoneNotes(notes,opt);
    const layers=rsNormalizeStyle(opt.style)===RS_STYLE_NBS?arrangeNbsSlots(plan):0;
    const startup=layers&&opt.simulateStart?nbsStartupTicks(layers):0;
    const result=[];
    const ticks=plan.byTick.size===plan.targets.length?plan.targets:[...plan.byTick.keys()].sort((a,b)=>a-b);
    for(const tick of ticks)for(const n of plan.byTick.get(tick)){
        if(n)result.push({tick:tick+startup,sourceTick:n.tick,key:RS_KEY_MIN+n.note,instrument:n.ins,velocity:n.velocity});
    }
    return {notes:result,msPerTick:RS_MS_PER_TICK,...(opt.simulateStart?{startup}:{})};
}
// 导出用石质按钮，输出持续 1 秒；中继器在延时结束后才与下游导线一起通电。
// 预览才附加这些字段，避免改变普通布局的序列化和导出。
function markRedstoneTime(block,tick){
    if(block.t==='noteblock')block.rsTick=tick;
    else if(block.t==='wire'||block.t==='repeater'||block.t==='torch'){
        block.rsStart=tick;
        block.rsEnd=tick+1000/RS_MS_PER_TICK;
    }
}
// 同步支路从 X=1 或 2 的红石粉开始，原终点为 X=6。每下降一层多经过两支火把，
// 所以第 a 层（底层为 0）要补 2a 刻。顶层起点为 X=2，可用位置最少。
const NBS_SYNC_BASE=6,NBS_SYNC_STRIDE=15;
function nbsSyncEnd(layers){
    const slots=Math.ceil(2*(layers-1)/RS_MAX_DELAY);
    // 首行向入口回收完整的两格音符单元，保持后面折返的奇偶性和每行容量。
    const end=2+(slots<4?Math.ceil(slots/2)*2:slots);
    // 每 14 个普通位置后预留一个公共续信位，不占用顶层的补偿容量。
    return end+Math.floor((end-1)/(NBS_SYNC_STRIDE-1));
}
// 每层一对反相火把，最下层的输入端再加上公共续信器延时。
function nbsStartupTicks(layers){
    return layers*2+Math.floor(nbsSyncEnd(layers)/NBS_SYNC_STRIDE);
}
// 额外的每一列包括各层电路和支撑，以及贯穿歌曲的顶板和底板。
function nbsSyncOverhead(layers,length){
    return 2*Math.max(0,nbsSyncEnd(layers)-NBS_SYNC_BASE)*(layers+length);
}
function buildNbsClassicLayout(notes,opt){
    const supportBlock=rsNormalizeBlockId(opt.supportBlock);
    const notesPerRow=rsNormalizeNotesPerRow(opt.notesPerRow);
    const plan=groupRedstoneNotes(notes,opt);
    const {byTick,targets,noteCount:inputCount,maxSim}=plan;
    if(!inputCount)return null;
    const SLOTS_PER_LAYER=RS_NBS_SLOTS_PER_LAYER;
    const layers=arrangeNbsSlots(plan);
    const perCol=[];
    let previous=0;
    for(const tick of redstoneColumns(targets,true)){
        perCol.push({list:byTick.get(tick)||[],rep:tick-previous,tick});
        previous=tick;
    }
    // V.1.6 增长的是同步区，不是每行容量。保持主线所有折返点相对原点不变。
    const syncEnd=nbsSyncEnd(layers),extra=syncEnd-NBS_SYNC_BASE;
    const rowWidth=notesPerRow*2+3,wid=rowWidth+Math.max(0,extra);
    const hei=RS_NBS_BASE_H+layers*RS_NBS_LAYER_H;
    const reclaimed=Math.max(0,-extra)/2;
    const firstRow=Math.max(1,notesPerRow-3+reclaimed);
    const rows=1+Math.ceil(Math.max(0,perCol.length-firstRow)/notesPerRow);
    const len=Math.max(6,rows*RS_NBS_LAYER_H+1);
    // 极端密集的单和弦也可让同步区按层数平方增长，先拒绝超大分配。
    if(nbsSyncOverhead(layers,len)>4000000)throw new ScoreError('RS_TOO_LONG','Redstone synchronization area exceeds the block limit');
    // V.1.7 铺设
    const blocks=[];
    // Studio 从按钮脉冲开始计时；常规谱面 API 继续从主线输入计时。
    const simulate=opt.includeTicks&&opt.simulateStart;
    const startup=simulate?nbsStartupTicks(layers):0;
    let outputTick=0;
    const put=(x,y,z,t,extra)=>{
        const block=Object.assign({x,y,z,t,row:0,part:'body'},extra||{});
        if(opt.includeTicks&&(simulate||t!=='torch'))markRedstoneTime(block,outputTick);
        blocks.push(block);
    };
    const nb=(a,b,c,t,extra)=>put(wid-1-b,c,a,t,extra);
    const walk=(a,b,c)=>nb(a,b,c,'solid',{block:supportBlock});
    const circ=(a,b,c)=>walk(a,b,c);
    const glass=(opt.glass!==false);
    for(let a=0;a<len;a++){
        for(let b=0;b<wid-1;b++){
            if(a>0&&b>0&&a<len-1&&b<wid-2&&glass)nb(a,b,hei-3,'glass');
            else walk(a,b,hei-3);
        }
    }
    walk(2,wid-2,hei-2); walk(3,wid-2,hei-2);
    nb(2,wid-2,hei-1,'wool',{color:'red'});
    nb(3,wid-2,hei-1,'wool',{color:'red'});
    nb(2,wid-3,hei-1,'sign',{text:String(opt.signText||''),wallFacing:'east'});
    nb(3,wid-3,hei-1,'button');
    nb(3,wid-1,hei-1,'wire');
    circ(3,wid-1,hei-2);
    nb(2,wid-1,hei-2,'wire');
    circ(2,wid-1,hei-3);
    if(simulate)outputTick=1;
    nb(1,wid-1,hei-3,'torch',{att:'south',lit:true});
    let c1=1;
    for(let a=layers-1;a>=0;a--){
        // 入口粉给首支火把的附着方块充能。每支火把延迟 1 刻反相，
        // 常亮粉线跟随上一支火把，各层输出再经过各自的补偿中继器。
        const branchTick=2*(layers-a);
        if(simulate)outputTick=branchTick;
        let remaining=a*2;
        const start=1+c1;
        for(let x=start;x<=syncEnd;x++){
            const b=wid-1-x;
            circ(1,b,a*RS_NBS_LAYER_H+1);
            // 保留入口粉。续信器在各层同一列、同为 1 刻，只增加公共启动时间。
            const relay=x%NBS_SYNC_STRIDE===0;
            const delay=relay?1:x===start?0:Math.min(RS_MAX_DELAY,remaining);
            if(delay){
                if(simulate)outputTick+=delay;
                nb(1,b,a*RS_NBS_LAYER_H+2,'repeater',{facing:'west',delay});
                if(!relay)remaining-=delay;
            }else nb(1,b,a*RS_NBS_LAYER_H+2,'wire');
        }
        if(simulate)outputTick=branchTick+1;
        if(a>0)nb(1,wid-1-c1,a*RS_NBS_LAYER_H+1,'torch',{att:'east',lit:true});
        circ(1,wid-1,a*RS_NBS_LAYER_H+3-c1);
        if(simulate)outputTick=branchTick-1;
        nb(1,wid-1,a*RS_NBS_LAYER_H+4-c1,'wire',simulate?{lit:true}:null);
        if(simulate)outputTick=branchTick;
        nb(1,wid-2,a*RS_NBS_LAYER_H+3-c1,'torch',{att:'west',lit:false});
        c1=c1?0:1;
    }
    for(let cc=1;cc<hei-2;cc++){
        walk(0,wid-2,cc);
        nb(0,wid-1,cc,'ladder',{facing:'west'});
    }
    // V.1.8 主循环（照搬源码 layout>=2 分支）
    let xx=1, yy=wid-1-syncEnd, dir=-1;
    const stepTime=[];
    for(let a=0;a<perCol.length;a++){
        const col=perCol[a];
        outputTick=startup+col.tick;
        const list=col.list;
        const y1=yy+dir;
        const dirData=3*(dir===1?1:0)+(dir===-1?1:0);
        const rf=RS_NBS_REPEATER_DIR[dirData&3];
        for(let b=0;b<layers;b++){
            const L0=b*RS_NBS_LAYER_H;
            nb(xx,y1,L0+2,'repeater',{facing:rf,delay:Math.max(1,Math.min(4,col.rep||1))});
            circ(xx,y1,L0+1);
            circ(xx,y1+dir,L0+2);
            if(b>0){circ(xx,y1,L0);circ(xx,y1+dir,L0);}
            circ(xx,y1+dir*2,L0+1);
            nb(xx,y1+dir,L0+1,'wire');
            const pos=[
                {a:xx-1,b:y1+dir*2,c:L0+1},
                {a:xx+1,b:y1+dir*2,c:L0+1},
                {a:xx-1,b:y1+dir,  c:L0+2},
                {a:xx+1,b:y1+dir,  c:L0+2}
            ];
            for(let k=0;k<SLOTS_PER_LAYER;k++){
                const n=list[b*SLOTS_PER_LAYER+k];
                if(!n)continue;
                const p=pos[k];
                nb(p.a,p.b,p.c,'noteblock',{...n,step:a});
                nb(p.a,p.b,p.c-1,'instrument',{ins:n.ins,step:a});
            }
        }
        stepTime.push(a);
        yy+=2*dir;
        let turn=0;
        if(dir===1)turn=(yy>=rowWidth-4)?1:0;
        if(dir===-1)turn=(yy<=2)?1:0;
        if(a===perCol.length-1)turn=0;
        if(turn){
            for(let b=0;b<layers;b++){
                nb(xx,yy,b*RS_NBS_LAYER_H+1,'wire');
                if(b>0)circ(xx,yy,b*RS_NBS_LAYER_H+3);
                nb(xx,yy+dir,b*RS_NBS_LAYER_H+2,'wire');
                circ(xx,yy+dir,b*RS_NBS_LAYER_H+1);
                for(let cc2=0;cc2<4;cc2++){
                    nb(xx+cc2,yy+dir*2,b*RS_NBS_LAYER_H+2,'wire');
                    circ(xx+cc2,yy+dir*2,b*RS_NBS_LAYER_H+1);
                }
            }
            yy+=dir*2;
            dir=-dir;
            xx+=RS_NBS_LAYER_H;
        }
    }
    // V.1.9 按钮、支撑与底层共用一份坐标表。坐标冲突时后写覆盖，保留首次插入顺序。
    const cells=new Map(),buttons=[];
    const coord=(x,y,z)=>x+','+y+','+z;
    let floorX=0,floorZ=0;
    for(const b of blocks){
        cells.set(coord(b.x,b.y,b.z),b);
        if(b.t==='button')buttons.push(b);
        floorX=Math.max(floorX,b.x);
        floorZ=Math.max(floorZ,b.z);
    }
    function attachButtons(){
        const solidAt=(x,y,z)=>{
            const t=cells.get(coord(x,y,z))?.t;
            return t==='solid'||t==='noteblock'||t==='instrument'||t==='glass'||t==='wool';
        };
        const walls=[['east',-1,0],['west',1,0],['south',0,-1],['north',0,1]];
        for(const b of buttons){
            if(b.face)continue;
            for(const [f,dx,dz] of walls){
                if(solidAt(b.x+dx,b.y,b.z+dz)){b.face='wall';b.facing=f;break;}
            }
            if(!b.face&&solidAt(b.x,b.y-1,b.z)){b.face='floor';b.facing='north';}
            if(!b.face&&solidAt(b.x,b.y+1,b.z)){b.face='ceiling';b.facing='north';}
        }
    }
    function fillSupport(x,y,z){
        const key=coord(x,y,z);
        if(!cells.has(key))cells.set(key,{x,y,z,t:'solid',row:0,part:'body',block:supportBlock});
    }
    // 沿用原来的附着优先级，补支撑后只复检还没有附着面的按钮。
    attachButtons();
    for(const b of blocks)if(b.t==='wire'&&b.y>0)fillSupport(b.x,b.y-1,b.z);
    attachButtons();
    for(let x=0;x<=floorX;x++)for(let z=0;z<=floorZ;z++)fillSupport(x,0,z);

    // V.1.10 按去重后的方块计算范围和实际数量。
    blocks.length=0;
    let noteCount=0,dustCells=0,repeaters=0;
    let minX=1e9,minY=1e9,minZ=1e9,maxX=-1e9,maxY=-1e9,maxZ=-1e9;
    for(const b of cells.values()){
        blocks.push(b);
        if(b.x<minX)minX=b.x;if(b.x>maxX)maxX=b.x;
        if(b.y<minY)minY=b.y;if(b.y>maxY)maxY=b.y;
        if(b.z<minZ)minZ=b.z;if(b.z>maxZ)maxZ=b.z;
        if(b.t==='noteblock')noteCount++;
        else if(b.t==='wire')dustCells++;
        else if(b.t==='repeater')repeaters++;
    }
    for(const b of blocks){b.x-=minX;b.y-=minY;b.z-=minZ;}
    const size=[maxX-minX+1,maxY-minY+1,maxZ-minZ+1];
    const btnPos={x:2-minX,y:(hei-1)-minY,z:3-minZ};
    return{
        blocks,size,button:btnPos,style:RS_STYLE_NBS,
        stats:{supportBlock,maxChain:RS_MAX_CHAIN,slotsPerStep:layers*SLOTS_PER_LAYER,
               maxSim,rows:1,steps:perCol.length,redstoneTicks:perCol.length,
               noteCount,dropped:0,skipped:notes.length-inputCount,
               rowSpan:notesPerRow,dustCells,repeaters,
               rowPadded:0,rowPadShort:0,rowSplitAdded:0,rowWidthExact:true,
               rowWidths:[],rowWidthsOk:true,stepTime,
               nbsClassic:true,notesPerRow,layers,length:len,width:wid,height:hei}
    };
}
// V.2 主入口
function buildRedstoneLayout(notes,options){
    const opt=Object.assign({msPerTick:50,rowSpan:64},options||{});
    if(rsNormalizeStyle(opt.style)===RS_STYLE_NBS)return buildNbsClassicLayout(notes,opt);
    const rowSpanTarget=rsNormalizeRowSpan(opt.rowSpan);
    const supportBlock=rsNormalizeBlockId(opt.supportBlock);
    const {byTick,targets,noteCount:inputCount,maxSim,droppedNotes}=groupRedstoneNotes(notes,opt);
    if(!inputCount)return null;
    // V.2.3 时间轴。分行时只拆分等长延时，补齐的空列仅追加在谱尾。
    const slotsPerStep=RS_SLOTS_PER_STEP;
    const steps=[];
    let cursor=0;
    for(const tick of redstoneColumns(targets,true)){
        const group=byTick.get(tick)||null;
        steps.push({delay:tick-cursor,notes:group,cl:group?Math.ceil(group.length/2):0});
        cursor=tick;
    }
    // V.2.4 分行
    const stepRow=[];
    let rowPadShort=0;
    {
        const rowsIdx=[];
        {
            let r=0,used=0;
            for(let i=0;i<steps.length;i++){
                const mn=steps[i].cl+1+(steps[i].cl===0?1:0);
                if(used>0&&used+mn>rowSpanTarget){r++;used=0;}
                if(!rowsIdx[r])rowsIdx[r]=[];
                rowsIdx[r].push(i);
                used+=mn;
            }
        }
        const outSteps=[];
        for(let ri=0;ri<rowsIdx.length;ri++){
            const mine=rowsIdx[ri].map(i=>({delay:steps[i].delay,notes:steps[i].notes,cl:steps[i].cl}));
            const rowLen=()=>{
                let len=0;
                for(const s of mine)len+=s.cl+1;
                if(mine[mine.length-1].cl===0)len+=1;
                return len;
            };
            const short=()=>rowSpanTarget-rowLen();
            const grow=(k)=>{
                const lim=(k===mine.length-1)?RS_CHAIN_MAX_TAIL:RS_CHAIN_MAX_MID;
                while(mine[k].cl<lim&&short()>0)mine[k].cl++;
            };
            const growAll=()=>{
                for(let k=0;k<mine.length;k++)if(mine[k].cl>0)grow(k);
                for(let k=0;k<mine.length;k++)if(mine[k].cl===0)grow(k);
            };
            growAll();
            let guard=0;
            while(short()>0&&guard++<1024){
                const room=short();
                let best=-1,bestAdd=0;
                for(let k=0;k<mine.length;k++){
                    const d=mine[k].delay;
                    if(d<=1)continue;
                    const add=d-1;
                    if(add<=room&&add>bestAdd){best=k;bestAdd=add;}
                }
                if(best<0)break;
                const s=mine[best],d=s.delay;
                const subs=[];
                for(let q=0;q<d;q++){
                    const isLast=(q===d-1);
                    subs.push({delay:1,notes:isLast?s.notes:null,cl:isLast?s.cl:0});
                }
                mine.splice(best,1,...subs);
                growAll();
            }
            const isLastRow=(ri===rowsIdx.length-1);
            if(isLastRow){
                let guard2=0;
                while(short()>0&&guard2++<4096){
                    const room=short();
                    const add=Math.min(room-1,RS_CHAIN_MAX_MID);
                    if(add<0)break;
                    mine.push({delay:1,notes:null,cl:add});
                }
            }
            const pad=short();
            if(pad>0)rowPadShort+=pad;
            for(const s of mine){stepRow.push(ri);outSteps.push(s);}
        }
        steps.length=0;
        for(const s of outSteps)steps.push(s);
        cursor=0;
        for(const s of steps)cursor+=s.delay;
    }
    // V.2.5 铺设几何
    const blocks=[];
    let rowOfPut=0, partOfPut='body';
    let outputTick=0;
    const put=(x,y,z,t,extra)=>{
        const block=Object.assign({x,y,z,t,row:rowOfPut,part:partOfPut},extra||{});
        if(opt.includeTicks)markRedstoneTime(block,outputTick);
        blocks.push(block);
    };
    const solidAt=(x,z)=>{
        put(x,RS_POWER_Y,z,'support',{block:supportBlock});
        put(x,RS_BASE_Y,z,'support',{block:supportBlock});
    };
    let row=0,X0=1,dir=1,zR=1;
    let lastRep=null;
    let zChainEnd=null;
    let curRowIdx=-1;
    for(let si=0;si<steps.length;si++){
        const st=steps[si];
        const span=st.cl+1;
        if(stepRow[si]!==curRowIdx&&curRowIdx!==-1){
            const zConn=(zChainEnd!==null)?zChainEnd:(lastRep!==null?lastRep+dir:zR);
            if(zChainEnd===null){
                put(X0,RS_CIRCUIT_Y,zConn,'wire');
                solidAt(X0,zConn);
            }
            const zCorner=zConn+dir;
            partOfPut='corner';
            for(let c=0;c<=RS_ROW_STRIDE;c++){
                put(X0+c,RS_CIRCUIT_Y,zCorner,'wire');
                solidAt(X0+c,zCorner);
            }
            partOfPut='body';
            dir=-dir;
            X0=X0+RS_ROW_STRIDE;
            zR=zConn;
            row++;
            lastRep=null;
            zChainEnd=null;
        }
        if(stepRow[si]!==curRowIdx){curRowIdx=stepRow[si];rowOfPut=curRowIdx;}
        // 转角仍接在上一行末端；到本步中继器才增加延时。
        outputTick+=st.delay;
        put(X0,RS_CIRCUIT_Y,zR,'repeater',{facing:dir>0?'north':'south',delay:st.delay});
        solidAt(X0,zR);
        lastRep=zR;
        zChainEnd=null;
        if(st.cl>0){
            const zStart=zR+dir;
            for(let c=0;c<st.cl;c++){
                const zd=zStart+dir*c;
                put(X0,RS_CIRCUIT_Y,zd,'wire');
                solidAt(X0,zd);
                zChainEnd=zd;
            }
            if(st.notes){
                for(let k=0;k<st.notes.length;k++){
                    const n=st.notes[k];
                    const cell=k>>1;
                    const zd=zStart+dir*cell;
                    const nx=X0+((k&1)?1:-1);
                    put(nx,RS_POWER_Y,zd,'noteblock',{...n});
                    put(nx,RS_BASE_Y,zd,'instrument',{ins:n.ins});
                }
            }
        }
        zR=zR+dir*span;
    }
    // V.2.6 按钮与告示牌
    partOfPut='aux';
    const firstRep=blocks.find(b=>b.t==='repeater');
    if(firstRep){
        const zIn=firstRep.z+(firstRep.facing==='north'?-1:1);
        put(firstRep.x,RS_CIRCUIT_Y,zIn,'button');
        solidAt(firstRep.x,zIn);
        const sx=firstRep.x+1;
        put(sx,RS_CIRCUIT_Y,zIn,'sign',{text:String(opt.signText||''),rot:RS_SIGN_ROTATION});
        solidAt(sx,zIn);
    }
    // V.2.7 尺寸与平移
    let minX=1e9,minY=1e9,minZ=1e9,maxX=-1e9,maxY=-1e9,maxZ=-1e9;
    for(const b of blocks){
        if(b.x<minX)minX=b.x;if(b.x>maxX)maxX=b.x;
        if(b.y<minY)minY=b.y;if(b.y>maxY)maxY=b.y;
        if(b.z<minZ)minZ=b.z;if(b.z>maxZ)maxZ=b.z;
    }
    for(const b of blocks){b.x-=minX;b.y-=minY;b.z-=minZ;}
    const size=[maxX-minX+1,maxY-minY+1,maxZ-minZ+1];
    let dustCells=0;
    for(const b of blocks)if(b.t==='wire')dustCells++;
    let rowWidthsOk=true;
    {
        const m=new Map();
        for(const b of blocks){
            if(b.part!=='body')continue;
            if(b.t!=='wire'&&b.t!=='repeater')continue;
            if(!m.has(b.row))m.set(b.row,{lo:1e9,hi:-1e9});
            const e=m.get(b.row);
            if(b.z<e.lo)e.lo=b.z;
            if(b.z>e.hi)e.hi=b.z;
        }
        for(const e of m.values())if(e.hi-e.lo+1!==rowSpanTarget)rowWidthsOk=false;
    }
    return{
        blocks,size,
        stats:{supportBlock,slotsPerStep,maxSim,rows:row+1,steps:steps.length,
               redstoneTicks:cursor,noteCount:inputCount,dropped:droppedNotes,
               skipped:notes.length-inputCount,rowSpan:rowSpanTarget,
               dustCells,rowPadShort,rowWidthsOk}
    };
}

// A load token represents the user's most recent selection. File identity is only replaced
// after validation, compilation and a synchronous view transaction have all succeeded.
function createScoreSession(){
    let active=null,confirmed=null,staged=null;
    function begin(){
        const previous=active;
        active=typeof AbortController==='undefined'?{}:new AbortController();
        previous?.abort?.();
        return active;
    }
    function prepare({load,buffer,type,file,snap=true,options={},realign=false,libraryMeta}){
        if(!load||active!==load)return null;
        if(realign&&(!confirmed||confirmed.buffer!==buffer||confirmed.type!==type)){
            throw new ScoreError('STALE_SCORE','The active score has changed');
        }
        const score=validateScore(parseScore(buffer,type,{enableSnap:snap,soundMode:options.soundMode}));
        // API responses are authoritative for online views. Keep embedded declarations
        // separately for saving a copy when the library returns no license information.
        let exportRights=null;
        if(type==='cbnd'&&file?.origin==='online'){
            const embedded={};
            for(const field of ['sourceType','licenseType','source','licenseURL']){
                if(score[field])embedded[field]=score[field];
                delete score[field];
            }
            for(const [field,max] of [['sourceType',4],['licenseType',8]]){
                const value=Number(libraryMeta?.[field]);
                if(Number.isInteger(value)&&value>0&&value<=max)score[field]=value;
            }
            if(libraryMeta?.source)score.source=String(libraryMeta.source);
            if(libraryMeta?.licenseURL)score.licenseURL=String(libraryMeta.licenseURL);
            exportRights={};
            if(!score.licenseType&&!score.licenseURL){
                if(embedded.licenseType)exportRights.licenseType=embedded.licenseType;
                if(embedded.licenseURL)exportRights.licenseURL=embedded.licenseURL;
            }else if(!score.licenseURL&&score.licenseType===embedded.licenseType&&embedded.licenseURL){
                exportRights.licenseURL=embedded.licenseURL;
            }
            if(!score.sourceType&&!score.source&&!score.licenseType){
                if(embedded.sourceType)exportRights.sourceType=embedded.sourceType;
                if(embedded.source)exportRights.source=embedded.source;
            }
        }
        const settings={...options,loop:score.loop};
        const compiled=compileScore(score.notes,settings);
        const identity=realign?confirmed.file:Object.freeze({...file});
        return Object.freeze({load,buffer,type,file:identity,score,exportRights,snap,options:settings,compiled});
    }
    // 只有源 MIDI 的分层策略或对齐发生变化时才重读原字节。切平台不能重复折叠音高。
    function reconfigure(options,snap=confirmed?.snap){
        if(!confirmed)return null;
        const {type,buffer,score,compiled,options:old}=confirmed;
        const remap=(old.soundMode==='similar')!==(options.soundMode==='similar');
        if(type==='midi'&&(remap||snap!==confirmed.snap)){
            return prepare({load:active,buffer,type,snap,options,realign:true});
        }
        const settings={...options,loop:score.loop};
        return Object.freeze({...confirmed,load:active,options:settings,
            compiled:compileScore(score.notes,settings,compiled.prepared)});
    }
    // A view may inspect the candidate during a synchronous render. Encoders always
    // use the last confirmed snapshot, even if a render callback reads them early.
    const alternate=new WeakMap();
    function resolveCommands(snapshot,platform,overrides){
        if(!snapshot)return [];
        const {options,compiled,score}=snapshot;
        const settings={...options,...overrides,platform:platform||options.platform,loop:score.loop};
        const same=other=>Object.keys(settings).every(key=>other[key]===settings[key]);
        if(same(options))return compiled.chainCmds;
        const cached=alternate.get(snapshot);
        if(cached&&same(cached.settings))return cached.commands;
        const commands=compileScore(score.notes,settings,compiled.prepared).chainCmds;
        alternate.set(snapshot,{settings,commands});
        return commands;
    }
    function commandsFor(platform,overrides){
        return resolveCommands(staged||confirmed,platform,overrides);
    }
    function encodeCBND(metadata={}){
        return exportToCBND(confirmed?.score,{...confirmed?.exportRights,...metadata});
    }
    function commit(candidate,render,rollback){
        if(!candidate||candidate.load!==active)return false;
        if(staged)throw new Error('Nested score commit');
        staged=candidate;
        try{
            const view=render(candidate,confirmed);
            if(view&&typeof view.then==='function')throw new TypeError('Score views must commit synchronously');
            if(active!==candidate.load)throw new ScoreError('STALE_SCORE','The active score has changed');
            confirmed=candidate;
            return true;
        }catch(error){
            staged=null;
            rollback?.(confirmed,error);
            throw error;
        }finally{
            staged=null;
        }
    }
    return Object.freeze({
        begin,prepare,reconfigure,commit,commandsFor,encodeCBND,
        get active(){return active;},
        get current(){return confirmed;},
        get view(){return staged||confirmed;}
    });
}

var CBNoteCore=Object.freeze({
    createScoreSession,
    parseScore,validateScore,parseMIDI,parseNBS,parseCBND,exportToCBND,buildNBSFile,
    prepareNotes,compilePrepared,compileScore,scoreboardCommands,sanitizeScoreboardName,sanitizeCustomSound,validateCustomSound,
    groupNotesByInstrumentAndPitch,generateCommands,generateJavaCommands,buildJavaCommand,
    indexNotesByTick,indexCommandsByTick,commandGeometry,buildCommandLayout,buildRedstoneLayout,buildRedstonePlayback,
    previewNoteParams,buildWAVFile
});
if(typeof module!=='undefined'&&module.exports)module.exports=CBNoteCore;
