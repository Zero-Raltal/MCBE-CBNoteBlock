'use strict';
// 结构和存档的文件写入器。方块位置、朝向和指令由 core.js 计算。
// 页面只需提供导出选项、预览数据、翻译与下载方法。
// Q NBT结构导出
let javaNbtPreviewName='';
function javaNbtFileName(){
    if(!javaNbtPreviewName)javaNbtPreviewName=randomName()+'.nbt';
    return javaNbtPreviewName;
}
function randomName(){
    const chars='abcdefghijklmnopqrstuvwxyz0123456789';
    let s='';
    for(let i=0;i<4;i++)s+=chars[Math.floor(Math.random()*chars.length)];
    return s;
}
const NBT_TYPE={End:0,Byte:1,Short:2,Int:3,Long:4,Float:5,Double:6,ByteArray:7,String:8,List:9,Compound:10,IntArray:11};
function nbPutByte(a,v){a.push(v&0xFF);}
function nbPutShort(a,v){a.push((v>>8)&0xFF,v&0xFF);}
function nbPutInt(a,v){a.push((v>>>24)&0xFF,(v>>>16)&0xFF,(v>>>8)&0xFF,v&0xFF);}
const NBT_ENCODER=new TextEncoder();
const NBT_SCRATCH=new DataView(new ArrayBuffer(8));
const NBT_SCRATCH_U8=new Uint8Array(NBT_SCRATCH.buffer);
function nbPutString(a,s){const b=NBT_ENCODER.encode(s);nbPutShort(a,b.length);for(let i=0;i<b.length;i++)a.push(b[i]);}
function nbPutTag(a,type,name,value){a.push(type);if(type===NBT_TYPE.End)return;nbPutString(a,name);nbPutValue(a,type,value);}
function nbPutValue(a,type,value){
    switch(type){
        case NBT_TYPE.Byte:nbPutByte(a,value);break;
        case NBT_TYPE.Short:nbPutShort(a,value);break;
        case NBT_TYPE.Int:nbPutInt(a,value);break;
        case NBT_TYPE.Long:{NBT_SCRATCH.setBigInt64(0,BigInt(value),false);for(let i=0;i<8;i++)a.push(NBT_SCRATCH_U8[i]);break;}
        case NBT_TYPE.Float:{NBT_SCRATCH.setFloat32(0,value,false);for(let i=0;i<4;i++)a.push(NBT_SCRATCH_U8[i]);break;}
        case NBT_TYPE.Double:{NBT_SCRATCH.setFloat64(0,value,false);for(let i=0;i<8;i++)a.push(NBT_SCRATCH_U8[i]);break;}
        case NBT_TYPE.ByteArray:nbPutInt(a,value.length);for(let i=0;i<value.length;i++)a.push(value[i]&0xFF);break;
        case NBT_TYPE.String:nbPutString(a,value);break;
        case NBT_TYPE.List:a.push(value.itemType);nbPutInt(a,value.items.length);for(const it of value.items)nbPutValue(a,value.itemType,it);break;
        case NBT_TYPE.Compound:for(const t of value)nbPutTag(a,t.type,t.name,t.value);a.push(NBT_TYPE.End);break;
        case NBT_TYPE.IntArray:nbPutInt(a,value.length);for(const v of value)nbPutInt(a,v);break;
    }
}
function serializeNBTCompound(tags){const a=[];nbPutTag(a,NBT_TYPE.Compound,'',tags);return new Uint8Array(a);}
async function gzipBytes(u8){
    if(typeof CompressionStream==='undefined')throw new Error(t("5a62"));
    const cs=new CompressionStream('gzip');const w=cs.writable.getWriter();w.write(u8);w.close();
    const ab=await new Response(cs.readable).arrayBuffer();return new Uint8Array(ab);
}
function buildStructureNBT(size,palette,blocks){
    const root=[];
    root.push({name:'DataVersion',type:NBT_TYPE.Int,value:3120});
    root.push({name:'author',type:NBT_TYPE.String,value:'CBND Converter'});
    root.push({name:'size',type:NBT_TYPE.List,value:{itemType:NBT_TYPE.Int,items:size}});
    const paletteItems=palette.map(e=>{
        const c=[];
        c.push({name:'Name',type:NBT_TYPE.String,value:e.Name});
        if(e.Properties){
            const props=[];
            for(const[k,v]of Object.entries(e.Properties))props.push({name:k,type:NBT_TYPE.String,value:v});
            c.push({name:'Properties',type:NBT_TYPE.Compound,value:props});
        }
        return c;
    });
    root.push({name:'palette',type:NBT_TYPE.List,value:{itemType:NBT_TYPE.Compound,items:paletteItems}});
    const blockItems=blocks.map(b=>{
        const c=[];
        c.push({name:'pos',type:NBT_TYPE.List,value:{itemType:NBT_TYPE.Int,items:b.pos}});
        c.push({name:'state',type:NBT_TYPE.Int,value:b.state});
        const nbt=[];
        for(const[k,v]of Object.entries(b.nbt)){
            let type,val;
            if(typeof v==='string'){type=NBT_TYPE.String;val=v;}
            else{type=NBT_TYPE.Byte;val=v;}
            nbt.push({name:k,type,value:val});
        }
        c.push({name:'nbt',type:NBT_TYPE.Compound,value:nbt});
        return c;
    });
    root.push({name:'blocks',type:NBT_TYPE.List,value:{itemType:NBT_TYPE.Compound,items:blockItems}});
    root.push({name:'entities',type:NBT_TYPE.List,value:{itemType:NBT_TYPE.Compound,items:[]}});
    return root;
}
function buildScoreboardDat(objectiveName){
    const name=String(objectiveName||'t');
    const out=[],
        le16=v=>{out.push(v&0xFF,(v>>8)&0xFF);},
        le32=v=>{out.push(v&0xFF,(v>>>8)&0xFF,(v>>>16)&0xFF,(v>>>24)&0xFF);},
        putStr=s=>{const b=NBT_ENCODER.encode(s);le16(b.length);for(let i=0;i<b.length;i++)out.push(b[i]);},
        tag=(type,tagName)=>{out.push(type);putStr(tagName);};
    out.push(NBT_TYPE.Compound);putStr('');
    tag(NBT_TYPE.List,'Criteria');out.push(NBT_TYPE.End);le32(0);
    tag(NBT_TYPE.List,'DisplayObjectives');out.push(NBT_TYPE.End);le32(0);
    tag(NBT_TYPE.List,'Entries');out.push(NBT_TYPE.End);le32(0);
    tag(NBT_TYPE.Long,'LastUniqueID');for(let i=0;i<8;i++)out.push(0);
    tag(NBT_TYPE.List,'Objectives');out.push(NBT_TYPE.Compound);le32(1);
        tag(NBT_TYPE.String,'Criteria');putStr('dummy');
        tag(NBT_TYPE.String,'DisplayName');putStr(name);
        tag(NBT_TYPE.String,'Name');putStr(name);
        tag(NBT_TYPE.List,'Scores');out.push(NBT_TYPE.End);le32(0);
        out.push(NBT_TYPE.End);
    out.push(NBT_TYPE.End);
    return new Uint8Array(out);
}

// Sponge Schematic v2: https://github.com/SpongePowered/Schematic-Specification/blob/master/versions/schematic-2.md
// Use 1.19.2 for both layouts: note-block states and the pre-1.20 Text1..4 sign schema.
function spongeSchematic(size,placeBlocks){
    const [width,height,length]=size,volume=width*height*length;
    // BlockData is dense even for sparse builds. Bound the browser's working set before allocation.
    const limit=()=>new RangeError(t('schemLimit'));
    if(size.some(n=>!Number.isInteger(n)||n<1||n>65535)||volume>64*1024*1024)throw limit();
    const states=new Uint16Array(volume),palette=new Map([['minecraft:air',0]]);
    const parts=[];
    let entities=[],count=0,byteCount=volume;
    function flush(){parts.push(Uint8Array.from(entities));entities=[];}
    function place({x,y,z},name,props,nbt){
        if(!(x>=0&&x<width&&y>=0&&y<height&&z>=0&&z<length))throw limit();
        const keys=Object.keys(props).sort();
        const state=keys.length?name+'['+keys.map(k=>k+'='+props[k]).join(',')+']':name;
        if(!palette.has(state))palette.set(state,palette.size);
        const index=palette.get(state),pos=x+width*(z+length*y);
        // The available command and redstone states fit in a 16-bit index.
        if(index>65535)throw limit();
        const extra=n=>(n>=128?1:0)+(n>=16384?1:0);
        byteCount+=extra(index)-extra(states[pos]);
        states[pos]=index;
        if(!nbt?.length)return;
        // Sponge v2 puts the payload beside Pos and Id, not in a nested Data compound.
        nbPutTag(entities,NBT_TYPE.IntArray,'Pos',[x,y,z]);
        for(const tag of nbt){
            let value=tag.value;
            // Preserve supplementary characters in JSON sign text for Java's modified UTF-8 reader.
            if(tag.type===NBT_TYPE.String&&tag.name.startsWith('Text')){
                value=value.replace(/[\ud800-\udfff]/g,c=>'\\u'+c.charCodeAt(0).toString(16));
            }
            if(tag.type===NBT_TYPE.String&&NBT_ENCODER.encode(value).length>65535)throw limit();
            nbPutTag(entities,tag.type,tag.name==='id'?'Id':tag.name,value);
        }
        entities.push(NBT_TYPE.End);count++;
        if(entities.length>=262144)flush();
    }
    placeBlocks(place);
    if(entities.length)flush();
    const data=new Uint8Array(byteCount);
    let p=0;
    for(let n of states){
        while(n>=128){data[p++]=(n&127)|128;n>>>=7;}
        data[p++]=n;
    }
    const header=[NBT_TYPE.Compound];nbPutString(header,'Schematic');
    nbPutTag(header,NBT_TYPE.Int,'Version',2);
    nbPutTag(header,NBT_TYPE.Int,'DataVersion',3120);
    nbPutTag(header,NBT_TYPE.Short,'Width',width);
    nbPutTag(header,NBT_TYPE.Short,'Height',height);
    nbPutTag(header,NBT_TYPE.Short,'Length',length);
    nbPutTag(header,NBT_TYPE.IntArray,'Offset',[0,0,0]);
    nbPutTag(header,NBT_TYPE.Int,'PaletteMax',palette.size);
    nbPutTag(header,NBT_TYPE.Compound,'Palette',Array.from(palette,([name,value])=>({name,type:NBT_TYPE.Int,value})));
    header.push(NBT_TYPE.ByteArray);nbPutString(header,'BlockData');nbPutInt(header,data.length);
    const list=[NBT_TYPE.List];nbPutString(list,'BlockEntities');list.push(NBT_TYPE.Compound);nbPutInt(list,count);
    // Keep the dense byte array and command batches out of the JS number array used for the header.
    return new Blob([Uint8Array.from(header),data,Uint8Array.from(list),...parts,Uint8Array.of(NBT_TYPE.End)]);
}
async function downloadSchematic(type,size,placeBlocks){
    if(typeof CompressionStream==='undefined')throw new Error(t('5a62'));
    const filename=exportFileNameFor(type),nbt=spongeSchematic(size,placeBlocks);
    const compressed=nbt.stream().pipeThrough(new CompressionStream('gzip'));
    downloadBlobBytes(await new Response(compressed).blob(),filename);
}
// Java / Bedrock 结构
async function exportJavaNBTStructure(schematic=false){
    const data=getExportData('java');
    if(!data.chainCmds.length){showToast(t("5a0f"),'warn');return;}
    const {size,total,blockAt}=buildCommandLayout(data,{layout:currentBlockLayout()});
    if(schematic)return downloadSchematic('schem_java',size,place=>{
        for(let i=0;i<total;i++){
            const b=blockAt(i);
            place(b,b.blockName,{facing:b.facing,conditional:'false'},[
                {name:'Id',type:NBT_TYPE.String,value:'minecraft:command_block'},
                {name:'Command',type:NBT_TYPE.String,value:b.cmd},
                {name:'auto',type:NBT_TYPE.Byte,value:b.auto},
                {name:'conditionMet',type:NBT_TYPE.Byte,value:0},
                {name:'powered',type:NBT_TYPE.Byte,value:0}
            ]);
        }
    });
    const paletteMap=new Map();
    const palette=[{Name:'minecraft:air'}];
    function getStateIdx(name,props){
        const k=name+'|'+JSON.stringify(props);
        if(paletteMap.has(k))return paletteMap.get(k);
        palette.push({Name:name,Properties:props});
        const i=palette.length-1;
        paletteMap.set(k,i);
        return i;
    }
    const blocks=[];
    for(let i=0;i<total;i++){
        const {x,y,z,blockName,cmd,auto,facing}=blockAt(i);
        const state=getStateIdx(blockName,{facing,conditional:'false'});
        blocks.push({
            pos:[x,y,z],state,
            nbt:{Command:cmd,auto,conditionMet:0,Powered:0}
        });
    }
    const root=buildStructureNBT(size,palette,blocks);
    const nbtBytes=serializeNBTCompound(root);
    const gz=await gzipBytes(nbtBytes);
    const blob=new Blob([gz],{type:'application/octet-stream'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url;
    a.download=javaNbtFileName();
    document.body.appendChild(a);a.click();document.body.removeChild(a);
    URL.revokeObjectURL(url);
}
// Q.2 基岩版NBT写入器
function bPutU16(a,v){a.push(v&0xFF,(v>>8)&0xFF);}
function bPutI32(a,v){a.push(v&0xFF,(v>>>8)&0xFF,(v>>>16)&0xFF,(v>>>24)&0xFF);}
const BE_SCRATCH=new DataView(new ArrayBuffer(8));
const BE_SCRATCH_U8=new Uint8Array(BE_SCRATCH.buffer);
function bPutStr(a,s){const b=NBT_ENCODER.encode(s);bPutU16(a,b.length);for(let i=0;i<b.length;i++)a.push(b[i]);}
function bPutTag(a,type,name,val){
    a.push(type);
    if(type===0)return;
    bPutStr(a,name);
    bPutVal(a,type,val);
}
function bPutVal(a,type,val){
    switch(type){
        case 1:a.push(val&0xFF);break;
        case 2:bPutU16(a,val);break;
        case 3:bPutI32(a,val);break;
        case 4:{BE_SCRATCH.setBigInt64(0,BigInt(val),true);for(let i=0;i<8;i++)a.push(BE_SCRATCH_U8[i]);break;}
        case 5:{BE_SCRATCH.setFloat32(0,val,true);for(let i=0;i<4;i++)a.push(BE_SCRATCH_U8[i]);break;}
        case 6:{BE_SCRATCH.setFloat64(0,val,true);for(let i=0;i<8;i++)a.push(BE_SCRATCH_U8[i]);break;}
        case 7:bPutI32(a,val.length);for(let i=0;i<val.length;i++)a.push(val[i]&0xFF);break;
        case 8:bPutStr(a,val);break;
        case 9:
            a.push(val.itemType);bPutI32(a,val.items.length);
            if(val.itemType===3&&a.ints&&val.items instanceof Int32Array)a.ints(val.items);
            else for(const it of val.items)bPutVal(a,val.itemType,it);
            break;
        case 10:for(const t of val)bPutTag(a,t.type,t.name,t.value);a.push(0);break;
        case 11:bPutI32(a,val.length);for(const v of val)bPutI32(a,v);break;
    }
}
function bSerializeBE(root){const a=[];bPutTag(a,10,'',root);return new Uint8Array(a);}
// Q.3 基岩版结构生成
async function exportBedrockNBTStructure(){
    const data=getExportData('bedrock');
    if(!data.chainCmds.length){showToast(t("5a0f"),'warn');return;}
    const {size,total,blockAt}=buildCommandLayout(data,{layout:currentBlockLayout()});
    const palette=[];
    const paletteMap=new Map();
    function getPaletteIdx(name,states){
        const key=name+'|'+JSON.stringify(states);
        if(paletteMap.has(key))return paletteMap.get(key);
        palette.push({name,states,version:17959425});
        const i=palette.length-1;
        paletteMap.set(key,i);
        return i;
    }
    getPaletteIdx('minecraft:air',{});
    const [sizeX,sizeY,sizeZ]=size;
    const totalBlocks=sizeX*sizeY*sizeZ;
    const blockIndices=new Array(totalBlocks).fill(0);
    const blockPositionData=new Map();
    for(let i=0;i<total;i++){
        const {x,y,z,blockName,cmd,auto,facingDirection}=blockAt(i);
        const stateIdx=getPaletteIdx(blockName,{facing_direction:facingDirection,conditional_bit:0});
        const flatIdx=x*sizeY*sizeZ+y*sizeZ+z;
        blockIndices[flatIdx]=stateIdx;
        blockPositionData.set(String(flatIdx),[
            {name:'block_entity_data',type:10,value:[
                {name:'id',type:8,value:'CommandBlock'},
                {name:'Command',type:8,value:cmd},
                {name:'CustomName',type:8,value:''},
                {name:'ExecuteOnFirstTick',type:1,value:0},
                {name:'LPCommandMode',type:3,value:0},
                {name:'LPCondionalMode',type:1,value:0},
                {name:'LPRedstoneMode',type:1,value:0},
                {name:'LastExecution',type:4,value:-1},
                {name:'LastOutput',type:8,value:''},
                {name:'LastOutputParams',type:9,value:{itemType:8,items:[]}},
                {name:'SuccessCount',type:3,value:0},
                {name:'TickDelay',type:3,value:0},
                {name:'TrackOutput',type:1,value:1},
                {name:'Version',type:3,value:34},
                {name:'auto',type:1,value:auto},
                {name:'conditionalMode',type:1,value:0},
                {name:'conditionMet',type:1,value:0},
                {name:'powered',type:1,value:0}
            ]}
        ]);
    }
    const paletteEntries=palette.map(e=>[
        {name:'name',type:8,value:e.name},
        {name:'states',type:10,value:Object.entries(e.states).map(([k,v])=>({name:k,type:Number.isInteger(v)?3:5,value:v}))},
        {name:'version',type:3,value:e.version}
    ]);
    const bpEntries=[];
    for(const[k,v]of blockPositionData)bpEntries.push({name:k,type:10,value:v});
    const structureTag=[
        {name:'block_indices',type:9,value:{itemType:9,items:[
            {itemType:3,items:blockIndices},
            {itemType:3,items:new Array(totalBlocks).fill(-1)}
        ]}},
        {name:'entities',type:9,value:{itemType:10,items:[]}},
        {name:'palette',type:10,value:[
            {name:'default',type:10,value:[
                {name:'block_palette',type:9,value:{itemType:10,items:paletteEntries}},
                {name:'block_position_data',type:10,value:bpEntries}
            ]}
        ]}
    ];
    const root=[];
    root.push({name:'format_version',type:3,value:1});
    root.push({name:'size',type:9,value:{itemType:3,items:[sizeX,sizeY,sizeZ]}});
    root.push({name:'structure',type:10,value:structureTag});
    root.push({name:'structure_world_origin',type:9,value:{itemType:3,items:[0,0,0]}});
    const bytes=bSerializeBE(root);
    const blob=new Blob([bytes],{type:'application/octet-stream'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url;
    a.download=(originalFileName||'structure')+'.mcstructure';
    document.body.appendChild(a);a.click();document.body.removeChild(a);
    URL.revokeObjectURL(url);
}
// R 导出为基岩版存档
// R.1 deflate-raw 压缩
async function deflateRaw(data){
    if(typeof CompressionStream==='undefined')return null;
    try{
        const cs=new CompressionStream('deflate-raw');
        const writer=cs.writable.getWriter();
        writer.write(data);
        writer.close();
        const ab=await new Response(cs.readable).arrayBuffer();
        return new Uint8Array(ab);
    }catch(e){return null;}
}
// R.2 ZIP 构建器
function zipCRC32(data){
    let crc=0xFFFFFFFF;
    for(let i=0;i<data.length;i++){crc^=data[i];for(let j=0;j<8;j++)crc=(crc>>>1)^(0xEDB88320&-(crc&1));}
    return (crc^0xFFFFFFFF)>>>0;
}
class McwZipBuilder{
    constructor(){this.files=[];this.centralDir=[];this.offset=0;}
    async addFile(name,data,compress=false){
        const nameBytes=NBT_ENCODER.encode(name);
        const crc=zipCRC32(data);
        const uncompSize=data.length;
        let storedData=data;
        let method=0;
        if(compress){
            const compressed=await deflateRaw(data);
            if(compressed&&compressed.length<data.length){storedData=compressed;method=8;}
        }
        const compSize=storedData.length;
        const local=new Uint8Array(30+nameBytes.length);
        const lv=new DataView(local.buffer);
        lv.setUint32(0,0x04034b50,true);
        lv.setUint16(4,20,true);
        lv.setUint16(6,0,true);
        lv.setUint16(8,method,true);
        lv.setUint16(10,0,true);
        lv.setUint16(12,0,true);
        lv.setUint32(14,crc,true);
        lv.setUint32(18,compSize,true);
        lv.setUint32(22,uncompSize,true);
        lv.setUint16(26,nameBytes.length,true);
        lv.setUint16(28,0,true);
        local.set(nameBytes,30);
        const localHeaderOffset=this.offset;
        this.files.push(local,storedData);
        this.offset+=local.length+compSize;
        const central=new Uint8Array(46+nameBytes.length);
        const cv=new DataView(central.buffer);
        cv.setUint32(0,0x02014b50,true);
        cv.setUint16(4,20,true);
        cv.setUint16(6,20,true);
        cv.setUint16(8,0,true);
        cv.setUint16(10,method,true);
        cv.setUint16(12,0,true);
        cv.setUint16(14,0,true);
        cv.setUint32(16,crc,true);
        cv.setUint32(20,compSize,true);
        cv.setUint32(24,uncompSize,true);
        cv.setUint16(28,nameBytes.length,true);
        cv.setUint16(30,0,true);
        cv.setUint16(32,0,true);
        cv.setUint16(34,0,true);
        cv.setUint16(36,0,true);
        cv.setUint32(38,0,true);
        cv.setUint32(42,localHeaderOffset,true);
        central.set(nameBytes,46);
        this.centralDir.push(central);
    }
    build(){
        const centralOffset=this.offset;
        let centralSize=0;
        for(const c of this.centralDir)centralSize+=c.length;
        const end=new Uint8Array(22);
        const ev=new DataView(end.buffer);
        ev.setUint32(0,0x06054b50,true);
        ev.setUint16(4,0,true);
        ev.setUint16(6,0,true);
        ev.setUint16(8,this.centralDir.length,true);
        ev.setUint16(10,this.centralDir.length,true);
        ev.setUint32(12,centralSize,true);
        ev.setUint32(16,centralOffset,true);
        ev.setUint16(20,0,true);
        const parts=[...this.files,...this.centralDir,end];
        let total=0;
        for(const p of parts)total+=p.length;
        const out=new Uint8Array(total);
        let pos=0;
        for(const p of parts){out.set(p,pos);pos+=p.length;}
        return out;
    }
}
// R.3 CRC32C
const MCW_CRC32C_TABLE=(()=>{
    const t=new Int32Array(256);
    for(let i=0;i<256;i++){let c=i;for(let j=0;j<8;j++)c=(c&1)?(0x82F63B78^(c>>>1)):(c>>>1);t[i]=c;}
    return t;
})();
function mcwCrc32c(data){
    let crc=0xFFFFFFFF;
    for(let i=0;i<data.length;i++)crc=MCW_CRC32C_TABLE[(crc^data[i])&0xFF]^(crc>>>8);
    return (crc^0xFFFFFFFF)>>>0;
}
function mcwMaskedCRC32C(data){
    const crc=mcwCrc32c(data);
    return (((crc>>>15)|(crc<<17))+0xa282ead8)>>>0;
}
// R.4 VarInt
function mcwWriteVarInt(buf,value){
    while(value>=0x80){buf.push((value&0x7F)|0x80);value>>>=7;}
    buf.push(value&0x7F);
}
// R.5 位打包
function mcwPackBits(buf,index,value,bits){
    const totalBit=index*bits;
    let byteIdx=totalBit>>3;
    let bitOff=totalBit&7;
    let remaining=bits;
    let v=value;
    while(remaining>0){
        const bitsAvailable=8-bitOff;
        const bitsToWrite=Math.min(bitsAvailable,remaining);
        const mask=((1<<bitsToWrite)-1)<<bitOff;
        const bitsValue=(v&((1<<bitsToWrite)-1))<<bitOff;
        buf[byteIdx]=(buf[byteIdx]&~mask)|bitsValue;
        v>>>=bitsToWrite;
        remaining-=bitsToWrite;
        byteIdx++;
        bitOff=0;
    }
}
// R.6 level.dat
function mcwBuildLevelDat(worldName,spawn){
    const flatLayersJson=JSON.stringify({
        biome_id:1,
        block_layers:[
            {block_name:"minecraft:bedrock",count:1},
            {block_name:"minecraft:dirt",count:2},
            {block_name:"minecraft:grass_block",count:1}
        ],
        encoding_version:6,
        preset_id:"ClassicFlat",
        world_version:"version.post_1_18"
    })+"\n";
    function intList(values){return {itemType:3,items:values};}
    const root=[
        {name:'LevelName',type:8,value:worldName||'Command Block Music'},
        {name:'GameType',type:3,value:1},
        {name:'Difficulty',type:3,value:0},
        {name:'RandomSeed',type:4,value:12345},
        {name:'SpawnX',type:3,value:spawn?spawn.x:-4},
        {name:'SpawnY',type:3,value:spawn?RS_WORLD_BASE_Y+spawn.y:-60},
        {name:'SpawnZ',type:3,value:spawn?spawn.z:0},
        {name:'Generator',type:3,value:2},
        {name:'FlatWorldLayers',type:8,value:flatLayersJson},
        {name:'StorageVersion',type:3,value:10},
        {name:'baseGameVersion',type:8,value:'*'},
        {name:'WorldVersion',type:3,value:1},
        {name:'NetworkVersion',type:3,value:2168},
        {name:'InventoryVersion',type:8,value:'1.19.10'},
        {name:'BiomeOverride',type:8,value:'minecraft:minecraft:'},
        {name:'lastOpenedWithVersion',type:9,value:intList([1,19,10,3,0])},
        {name:'MinimumCompatibleClientVersion',type:9,value:intList([1,19,10,0,0])},
        {name:'Time',type:4,value:6000},
        {name:'currentTick',type:4,value:6000},
        {name:'dodaylightcycle',type:1,value:0},
        {name:'domobspawning',type:1,value:0},
        {name:'spawnMobs',type:1,value:0},
        {name:'commandblockoutput',type:1,value:0},
        {name:'sendcommandfeedback',type:1,value:0},
        {name:'showcoordinates',type:1,value:1},
        {name:'commandsEnabled',type:1,value:1},
        {name:'hasBeenLoadedInCreative',type:1,value:1}
    ];
    if(spawn)root.push(
        {name:'spawnradius',type:3,value:0},
        {name:'commandblocksenabled',type:1,value:1},
        {name:'maxcommandchainlength',type:3,value:65536},
        {name:'doweathercycle',type:1,value:0},
        {name:'serverChunkTickRange',type:3,value:12}
    );
    const nbtBytes=bSerializeBE(root);
    const header=new Uint8Array(8);
    const dv=new DataView(header.buffer);
    dv.setUint32(0,10,true);
    dv.setUint32(4,nbtBytes.length,true);
    const result=new Uint8Array(8+nbtBytes.length);
    result.set(header);
    result.set(nbtBytes,8);
    return result;
}
// R.7 子区块 Version 9
function mcwBuildSubChunk(paletteEntries,subChunkBlocks,subY){
    const pc=paletteEntries.length;
    let BITS;
    if(pc<=4)BITS=2;
    else if(pc<=16)BITS=4;
    else if(pc<=256)BITS=8;
    else throw new Error(t("ee0a")+pc+t("c28a"));
    const indexByteCount=(4096*BITS)>>3;
    const indexBytes=new Uint8Array(indexByteCount);
    for(const b of subChunkBlocks){
        const idx=b.x*256+b.z*16+b.y;
        mcwPackBits(indexBytes,idx,b.paletteIdx,BITS);
    }
    const buf=[];
    buf.push(9);
    buf.push(1);
    buf.push(subY&0xFF);
    buf.push((BITS<<1)|0);
    for(let i=0;i<indexBytes.length;i++)buf.push(indexBytes[i]);
    buf.push(pc&0xFF,(pc>>8)&0xFF,(pc>>16)&0xFF,(pc>>24)&0xFF);
    for(const entry of paletteEntries){for(let i=0;i<entry.length;i++)buf.push(entry[i]);}
    return {bytes:new Uint8Array(buf),bits:BITS,paletteSize:pc,indexBytes:indexByteCount};
}
// R.8 命令方块 NBT
function mcwBuildCommandBlockNbt(cmd,x,y,z,auto){
    return bSerializeBE(mcwCommandBlockTags(cmd,x,y,z,auto));
}
function mcwCommandBlockTags(cmd,x,y,z,auto){
    return [
        {name:'BlockEntityVersion',type:3,value:0},
        {name:'Command',type:8,value:cmd},
        {name:'CustomName',type:8,value:''},
        {name:'ExecuteOnFirstTick',type:1,value:0},
        {name:'LPCommandMode',type:3,value:0},
        {name:'LPCondionalMode',type:1,value:0},
        {name:'LPRedstoneMode',type:1,value:0},
        {name:'LastExecution',type:4,value:0},
        {name:'LastOutput',type:8,value:''},
        {name:'LastOutputParams',type:9,value:{itemType:0,items:[]}},
        {name:'SuccessCount',type:3,value:0},
        {name:'TickDelay',type:3,value:0},
        {name:'TrackOutput',type:1,value:1},
        {name:'Version',type:3,value:50},
        {name:'auto',type:1,value:auto?1:0},
        {name:'conditionMet',type:1,value:0},
        {name:'id',type:8,value:'CommandBlock'},
        {name:'powered',type:1,value:0},
        {name:'x',type:3,value:x},
        {name:'y',type:3,value:y},
        {name:'z',type:3,value:z},
    ];
}
// R.9 告示牌 BlockEntity NBT
function mcwSignBlockEntityTags(frontText,x,y,z){
    const makeTextBlock=(text,ignoreLighting)=>[
        {name:'FilteredText',type:8,value:''},
        {name:'HideGlowOutline',type:1,value:0},
        {name:'IgnoreLighting',type:1,value:ignoreLighting?1:0},
        {name:'PersistFormatting',type:1,value:1},
        {name:'SignTextColor',type:3,value:-16777216},
        {name:'Text',type:8,value:text},
        {name:'TextOwner',type:8,value:''}
    ];
    return[
        {name:'BackText',type:10,value:makeTextBlock('',false)},
        {name:'BlockEntityVersion',type:3,value:0},
        {name:'FrontText',type:10,value:makeTextBlock(frontText,true)},
        {name:'IsWaxed',type:1,value:1},
        {name:'id',type:8,value:'Sign'},
        {name:'x',type:3,value:x},
        {name:'y',type:3,value:y},
        {name:'z',type:3,value:z}
    ];
}
function mcwBuildSignBlockEntityNbt(frontText,x,y,z){
    return bSerializeBE(mcwSignBlockEntityTags(frontText,x,y,z));
}
// R.10 world_icon.jpeg
function generateWorldIcon(songName,durationStr,instrumentCount){
    const canvas=document.createElement('canvas');
    canvas.width=800;
    canvas.height=450;
    const ctx=canvas.getContext('2d');
    const cs=getComputedStyle(document.documentElement);
    const read=function(n,fallback){const v=cs.getPropertyValue(n).trim();return v||fallback;};
    const paper=read('--paper','#0f0f0e');
    const ink=read('--ink','#edeade');
    const muted=read('--muted','#8b8674');
    const accent=read('--accent','#ff6a45');
    const mono=read('--font-mono','ui-monospace,monospace');
    ctx.fillStyle=paper;
    ctx.fillRect(0,0,800,450);
    ctx.strokeStyle=ink;
    ctx.lineWidth=1;
    ctx.globalAlpha=.35;
    ctx.strokeRect(22.5,22.5,755,405);
    ctx.globalAlpha=1;
    ctx.fillStyle=accent;
    ctx.fillRect(56,72,34,4);
    ctx.textAlign='left';
    ctx.textBaseline='middle';
    ctx.font='600 16px '+mono;
    ctx.fillStyle=muted;
    ctx.fillText(t("873c").toUpperCase(),104,74);
    let fontSize=58;
    ctx.font='700 '+fontSize+'px '+mono;
    while(ctx.measureText(songName).width>688&&fontSize>22){
        fontSize-=2;
        ctx.font='700 '+fontSize+'px '+mono;
    }
    ctx.fillStyle=ink;
    ctx.fillText(songName,56,190);
    ctx.fillStyle=ink;
    ctx.globalAlpha=.25;
    ctx.fillRect(56,262,688,1);
    ctx.globalAlpha=1;
    ctx.font='16px '+mono;
    ctx.fillStyle=muted;
    ctx.fillText(t("7273",{d:durationStr}),56,300);
    ctx.fillText(t("002b",{n:instrumentCount}),56,330);
    ctx.textAlign='right';
    ctx.fillStyle=ink;
    ctx.font='600 15px '+mono;
    ctx.fillText('@ZeroRaltal',744,392);
    ctx.fillStyle=accent;
    ctx.fillRect(744-34,410,34,4);
    const dataUrl=canvas.toDataURL('image/jpeg',0.9);
    const base64=dataUrl.split(',')[1];
    const binary=atob(base64);
    const bytes=new Uint8Array(binary.length);
    for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
    return bytes;
}
// R.11 LevelDB 日志记录
function mcwBuildLogRecord(data,type){
    if(type===undefined)type=1;
    const header=new Uint8Array(7);
    const dv=new DataView(header.buffer);
    dv.setUint16(4,data.length,true);
    header[6]=type;
    const crcRange=new Uint8Array(1+data.length);
    crcRange[0]=type;
    crcRange.set(data,1);
    dv.setUint32(0,mcwMaskedCRC32C(crcRange),true);
    const result=new Uint8Array(7+data.length);
    result.set(header);
    result.set(data,7);
    return result;
}
// R.12 SSTable 构建
function mcwInternalKey(userKey){
    const ik=new Uint8Array(userKey.length+8);
    ik.set(userKey,0);
    ik[userKey.length]=1;
    return ik;
}
function mcwBuildSSTable(entries){
    const sorted=[...entries].sort((a,b)=>{
        const n=Math.min(a.key.length,b.key.length);
        for(let i=0;i<n;i++)if(a.key[i]!==b.key[i])return a.key[i]-b.key[i];
        return a.key.length-b.key.length;
    });
    function blockWithTrailer(blockBytes){
        const crcInput=new Uint8Array(blockBytes.length+1);
        crcInput.set(blockBytes,0);
        crcInput[blockBytes.length]=0;
        const crc=mcwMaskedCRC32C(crcInput);
        const result=new Uint8Array(blockBytes.length+5);
        result.set(blockBytes,0);
        result[blockBytes.length]=0;
        result[blockBytes.length+1]=crc&0xFF;
        result[blockBytes.length+2]=(crc>>>8)&0xFF;
        result[blockBytes.length+3]=(crc>>>16)&0xFF;
        result[blockBytes.length+4]=(crc>>>24)&0xFF;
        return result;
    }
    function encodeHandle(offset,size){
        const buf=[];
        mcwWriteVarInt(buf,offset);
        mcwWriteVarInt(buf,size);
        return new Uint8Array(buf);
    }
    function buildBlock(blockEntries){
        const blockData=[];
        const restarts=[];
        for(const{key,value}of blockEntries){
            restarts.push(blockData.length);
            mcwWriteVarInt(blockData,0);
            mcwWriteVarInt(blockData,key.length);
            mcwWriteVarInt(blockData,value.length);
            for(let i=0;i<key.length;i++)blockData.push(key[i]);
            for(let i=0;i<value.length;i++)blockData.push(value[i]);
        }
        for(const r of restarts){blockData.push(r&0xFF,(r>>>8)&0xFF,(r>>>16)&0xFF,(r>>>24)&0xFF);}
        blockData.push(restarts.length&0xFF,(restarts.length>>>8)&0xFF,(restarts.length>>>16)&0xFF,(restarts.length>>>24)&0xFF);
        return new Uint8Array(blockData);
    }
    const BLOCK_TARGET=4096;
    const groups=[];
    let current=[];
    let currentSize=0;
    for(const entry of sorted){
        const ik=mcwInternalKey(entry.key);
        const est=15+ik.length+entry.value.length;
        if(currentSize+est>BLOCK_TARGET&&current.length>0){groups.push(current);current=[];currentSize=0;}
        current.push({key:ik,value:entry.value});
        currentSize+=est;
    }
    if(current.length>0)groups.push(current);
    const dataBlocks=[];
    for(const group of groups){dataBlocks.push({bytes:buildBlock(group),lastKey:group[group.length-1].key});}
    const dataBlockOffsets=[];
    let offset=0;
    for(const b of dataBlocks){dataBlockOffsets.push(offset);offset+=b.bytes.length+5;}
    const metaIndexBlockBytes=buildBlock([]);
    const metaIndexBlockWithTrailer=blockWithTrailer(metaIndexBlockBytes);
    const indexEntries=[];
    for(let i=0;i<dataBlocks.length;i++){
        const handle=encodeHandle(dataBlockOffsets[i],dataBlocks[i].bytes.length);
        indexEntries.push({key:dataBlocks[i].lastKey,value:handle});
    }
    const indexBlockBytes=buildBlock(indexEntries);
    const indexBlockWithTrailer=blockWithTrailer(indexBlockBytes);
    const metaIndexBlockOffset=offset;
    const indexBlockOffset=metaIndexBlockOffset+metaIndexBlockWithTrailer.length;
    const footerBuf=[];
    mcwWriteVarInt(footerBuf,metaIndexBlockOffset);
    mcwWriteVarInt(footerBuf,metaIndexBlockBytes.length);
    mcwWriteVarInt(footerBuf,indexBlockOffset);
    mcwWriteVarInt(footerBuf,indexBlockBytes.length);
    while(footerBuf.length<40)footerBuf.push(0);
    footerBuf.push(0x57,0xfb,0x80,0x8b,0x24,0x75,0x47,0xdb);
    const pieces=[];
    for(const b of dataBlocks)pieces.push(blockWithTrailer(b.bytes));
    pieces.push(metaIndexBlockWithTrailer);
    pieces.push(indexBlockWithTrailer);
    pieces.push(new Uint8Array(footerBuf));
    let total=0;
    for(const p of pieces)total+=p.length;
    const result=new Uint8Array(total);
    let off=0;
    for(const p of pieces){result.set(p,off);off+=p.length;}
    return result;
}
// R.13 MANIFEST
function mcwBuildManifestWithLdb(logNumber,fileNumber,fileSize,smallestKey,largestKey){
    const m=[];
    mcwWriteVarInt(m,1);
    const cmp='leveldb.BytewiseComparator';
    mcwWriteVarInt(m,cmp.length);
    for(let i=0;i<cmp.length;i++)m.push(cmp.charCodeAt(i));
    mcwWriteVarInt(m,2);
    mcwWriteVarInt(m,logNumber);
    mcwWriteVarInt(m,7);
    mcwWriteVarInt(m,0);
    mcwWriteVarInt(m,fileNumber);
    mcwWriteVarInt(m,fileSize);
    mcwWriteVarInt(m,smallestKey.length);
    for(let i=0;i<smallestKey.length;i++)m.push(smallestKey[i]);
    mcwWriteVarInt(m,largestKey.length);
    for(let i=0;i<largestKey.length;i++)m.push(largestKey[i]);
    mcwWriteVarInt(m,6);
    mcwWriteVarInt(m,2);
    mcwWriteVarInt(m,3);
    mcwWriteVarInt(m,fileNumber+1);
    return mcwBuildLogRecord(new Uint8Array(m),1);
}
// R.14 主流程
async function exportMcWorld(){
    const data=getExportData('bedrock');
    const {name:sbName,chainCmds}=data;
    if(!chainCmds.length){showToast(t("5a0f"),'warn');return;}
    const worldName=(originalFileName||currentSongName||'CommandBlockMusic').trim()||'CommandBlockMusic';
    const now=new Date();
    const pad=(n)=>String(n).padStart(2,'0');
    const dateStr=`${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}`;
    const timeStr=`${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const signText=getRedstoneSignText();
    let maxTick=0;
    for(const c of chainCmds){for(const t of c.ticks)if(t>maxTick)maxTick=t;}
    const durationSec=Math.round(maxTick/20);
    const durationStr=`${Math.floor(durationSec/60)}:${pad(durationSec%60)}`;
    const instrumentCount=new Set(chainCmds.filter(c=>!c.isLoop).map(c=>c.instrument)).size;
    const {size,total,blockAt}=buildCommandLayout(data,{layout:currentBlockLayout(),format:'mcworld'});
    const layers=size[1];
    const START_Y=-60;
    const MAX_WORLD_Y=319;
    const maxWorldY=START_Y+layers-1;
    if(maxWorldY>MAX_WORLD_Y){
        showToast(t("7203",{total:total,layers:layers,maxWorldY:maxWorldY,maxHeight:MAX_WORLD_Y}),'error',15000);
        return;
    }
    // 水平方块可能跨多个 Z 区块。实体坐标保留世界坐标，写入子区块前才转换为局部坐标。
    const chunkColumns=new Map();
    for(let i=0;i<total;i++){
        const {x,y,z,blockName,cmd,auto,facingDirection}=blockAt(i);
        const b={worldX:x,worldY:START_Y+y,worldZ:z,blockName,cmd,auto,facing:facingDirection};
        const cz=Math.floor(b.worldZ/16),subY=Math.floor(b.worldY/16);
        if(!chunkColumns.has(cz))chunkColumns.set(cz,new Map());
        const column=chunkColumns.get(cz);
        if(!column.has(subY))column.set(subY,[]);
        column.get(subY).push(b);
    }
    function makeCommandSection(cz,subY,blocksInSubChunk){
        const palette=[];
        const paletteKeys=new Map();
        function addLocal(name,states,version){
            const v=version||17825808;
            const key=name+'|'+JSON.stringify(states)+'|'+v;
            if(paletteKeys.has(key))return paletteKeys.get(key);
            palette.push(bSerializeBE([
                {name:'name',type:8,value:name},
                {name:'states',type:10,value:states},
                {name:'version',type:3,value:v}
            ]));
            const idx=palette.length-1;
            paletteKeys.set(key,idx);
            return idx;
        }
        addLocal('minecraft:air',[]);
        const blocks=[];
        const includeGround=(subY===Math.floor(START_Y/16));
        if(includeGround){
            const BEDROCK_IDX=addLocal('minecraft:bedrock',[{name:'infiniburn_bit',type:3,value:0}]);
            const DIRT_IDX=addLocal('minecraft:dirt',[]);
            const GRASS_IDX=addLocal('minecraft:grass_block',[]);
            for(let x=0;x<16;x++){for(let z=0;z<16;z++){
                blocks.push({x,y:0,z,paletteIdx:BEDROCK_IDX});
                blocks.push({x,y:1,z,paletteIdx:DIRT_IDX});
                blocks.push({x,y:2,z,paletteIdx:DIRT_IDX});
                blocks.push({x,y:3,z,paletteIdx:GRASS_IDX});
            }}
        }
        for(const b of blocksInSubChunk){
            const idx=addLocal(b.blockName,[
                {name:'facing_direction',type:3,value:b.facing},
                {name:'conditional_bit',type:1,value:0}
            ]);
            const localY=b.worldY-subY*16;
            blocks.push({x:b.worldX,y:localY,z:b.worldZ-cz*16,paletteIdx:idx});
        }
        const subChunkBytes=mcwBuildSubChunk(palette,blocks,subY);
        const nbtList=[];
        for(const b of blocksInSubChunk){nbtList.push(mcwBuildCommandBlockNbt(b.cmd,b.worldX,b.worldY,b.worldZ,b.auto));}
        let totalNbtLen=0;
        for(const n of nbtList)totalNbtLen+=n.length;
        const combinedNbt=new Uint8Array(totalNbtLen);
        let nbtOff=0;
        for(const n of nbtList){combinedNbt.set(n,nbtOff);nbtOff+=n.length;}
        return {subY,bytes:subChunkBytes.bytes,nbt:combinedNbt};
    }
    const m1_0_palette=[];
    const m1_0_paletteKeys=new Map();
    function addM10(name,states,version){
        const v=version||17825808;
        const key=name+'|'+JSON.stringify(states)+'|'+v;
        if(m1_0_paletteKeys.has(key))return m1_0_paletteKeys.get(key);
        m1_0_palette.push(bSerializeBE([
            {name:'name',type:8,value:name},
            {name:'states',type:10,value:states},
            {name:'version',type:3,value:v}
        ]));
        const idx=m1_0_palette.length-1;
        m1_0_paletteKeys.set(key,idx);
        return idx;
    }
    addM10('minecraft:air',[]);
    const BEDROCK_IDX_M10=addM10('minecraft:bedrock',[{name:'infiniburn_bit',type:3,value:0}]);
    const DIRT_IDX_M10=addM10('minecraft:dirt',[]);
    const GRASS_IDX_M10=addM10('minecraft:grass_block',[]);
    const m1_0_blocks=[];
    for(let x=0;x<16;x++){for(let z=0;z<16;z++){
        m1_0_blocks.push({x,y:0,z,paletteIdx:BEDROCK_IDX_M10});
        m1_0_blocks.push({x,y:1,z,paletteIdx:DIRT_IDX_M10});
        m1_0_blocks.push({x,y:2,z,paletteIdx:DIRT_IDX_M10});
        m1_0_blocks.push({x,y:3,z,paletteIdx:GRASS_IDX_M10});
    }}
    const LEVER_IDX=addM10('minecraft:lever',[
        {name:'facing_direction',type:3,value:4},
        {name:'open_bit',type:1,value:0},
        {name:'lever_direction',type:8,value:'west'}
    ]);
    m1_0_blocks.push({x:15,y:4,z:0,paletteIdx:LEVER_IDX});
    const SIGN_IDX=addM10('minecraft:standing_sign',[{name:'ground_sign_direction',type:3,value:4}],18168865);
    m1_0_blocks.push({x:15,y:4,z:1,paletteIdx:SIGN_IDX});
    const m1_0_subChunk=mcwBuildSubChunk(m1_0_palette,m1_0_blocks,-4);
    const m1_0_nbt=mcwBuildSignBlockEntityNbt(signText,-1,-60,1);
    function makeKey(chunkX,chunkZ,tag,subY){
        const len=subY!==undefined?10:9;
        const k=new Uint8Array(len);
        const dv=new DataView(k.buffer);
        dv.setInt32(0,chunkX,true);
        dv.setInt32(4,chunkZ,true);
        k[8]=tag;
        if(subY!==undefined)k[9]=subY&0xFF;
        return k;
    }
    const entries=[];
    const v2b=new Uint8Array(540);
    for(let i=0;i<270;i++)v2b[i*2]=0x04;
    const tag2c=new Uint8Array([0x2a]);
    const tag36=new Uint8Array([2,0,0,0]);
    const tag3f=new Uint8Array([0xb5,0x60,0x75,0xfd,0x69,0x2a,0x3c,0x93]);
    const tag40=new Uint8Array([0x00,0x0a]);
    const tag41=new Uint8Array([0x00]);
    const tag77=new Uint8Array(0);
    function addColumn(cx,cz,sections){
        const key=(tag,y)=>makeKey(cx,cz,tag,y);
        const data=new Uint8Array(sections.reduce((len,s)=>len+s.nbt.length,0));
        let offset=0;
        entries.push({key:key(0x2b),value:v2b},{key:key(0x2c),value:tag2c});
        for(const section of sections){
            entries.push({key:key(0x2f,section.subY),value:section.bytes});
            data.set(section.nbt,offset);
            offset+=section.nbt.length;
        }
        entries.push({key:key(0x31),value:data},{key:key(0x36),value:tag36},
            {key:key(0x3f),value:tag3f},{key:key(0x40),value:tag40},
            {key:key(0x41),value:tag41},{key:key(0x77),value:tag77});
    }
    for(const [cz,column] of chunkColumns){
        addColumn(0,cz,Array.from(column,([subY,blocks])=>makeCommandSection(cz,subY,blocks)));
    }
    addColumn(-1,0,[{subY:-4,bytes:m1_0_subChunk.bytes,nbt:m1_0_nbt}]);
    const scoreboardBytes=buildScoreboardDat(sbName);
    entries.push({key:NBT_ENCODER.encode('scoreboard'),value:scoreboardBytes});
    const LDB_FILE_NUMBER=5;
    const ldbBytes=mcwBuildSSTable(entries);
    const sortedKeys=entries.map(e=>e.key).sort((a,b)=>{
        const n=Math.min(a.length,b.length);
        for(let i=0;i<n;i++)if(a[i]!==b[i])return a[i]-b[i];
        return a.length-b.length;
    });
    const smallestKey=sortedKeys[0];
    const largestKey=sortedKeys[sortedKeys.length-1];
    const manifestBytes=mcwBuildManifestWithLdb(0,LDB_FILE_NUMBER,ldbBytes.length,smallestKey,largestKey);
    const currentBytes=NBT_ENCODER.encode('MANIFEST-000004\n');
    const iconBytes=generateWorldIcon(worldName,durationStr,instrumentCount);
    const zip=new McwZipBuilder();
    await zip.addFile('level.dat',mcwBuildLevelDat(worldName),true);
    await zip.addFile(`db/00000${LDB_FILE_NUMBER}.ldb`,ldbBytes,true);
    await zip.addFile('db/CURRENT',currentBytes,true);
    await zip.addFile('db/MANIFEST-000004',manifestBytes,true);
    await zip.addFile('levelname.txt',NBT_ENCODER.encode(worldName),true);
    await zip.addFile('world_behavior_packs.json',NBT_ENCODER.encode('[]'),true);
    await zip.addFile('world_resource_packs.json',NBT_ENCODER.encode('[]'),true);
    await zip.addFile('world_icon.jpeg',iconBytes,false);
    const zipBytes=zip.build();
    const blob=new Blob([zipBytes],{type:'application/octet-stream'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url;
    a.download=`${worldName}.mcworld`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

// V 红石音乐导出
// V.1 乐器映射到音符盒下方方块
const RS_INS_BLOCKS=[
    {java:'minecraft:dirt',         be:'minecraft:dirt'},
    {java:'minecraft:oak_planks',   be:'minecraft:oak_planks'},
    {java:'minecraft:cobblestone',  be:'minecraft:cobblestone'},
    {java:'minecraft:sand',         be:'minecraft:sand'},
    {java:'minecraft:glass',        be:'minecraft:glass'},
    {java:'minecraft:white_wool',   be:'minecraft:white_wool'},
    {java:'minecraft:clay',         be:'minecraft:clay'},
    {java:'minecraft:gold_block',   be:'minecraft:gold_block'},
    {java:'minecraft:packed_ice',   be:'minecraft:packed_ice'},
    {java:'minecraft:bone_block',   be:'minecraft:bone_block'},
    {java:'minecraft:iron_block',   be:'minecraft:iron_block'},
    {java:'minecraft:soul_sand',    be:'minecraft:soul_sand'},
    {java:'minecraft:pumpkin',      be:'minecraft:pumpkin'},
    {java:'minecraft:emerald_block',be:'minecraft:emerald_block'},
    {java:'minecraft:hay_block',    be:'minecraft:hay_block'},
    {java:'minecraft:glowstone',    be:'minecraft:glowstone'}
];
// NBS 的 att 指向附着面。Java 的 facing 从附着方块朝外，方向相反。
const JAVA_TORCH_FACING={north:'south',south:'north',east:'west',west:'east'};
const RS_FD_NUM={north:2,south:3,west:4,east:5};
// V.3 逻辑方块 -> Java 方块状态
function rsJavaBlock(b){
    switch(b.t){
        case 'support':  return{name:b.block||RS_DEFAULT_SUPPORT_BLOCK,props:{}};
        case 'wire':     return{name:'minecraft:redstone_wire',props:{north:'side',south:'side',east:'side',west:'side',power:'0'}};
        case 'repeater': return{name:'minecraft:repeater',props:{facing:b.facing,delay:String(b.delay),locked:'false',powered:'false'}};
        case 'noteblock':return{name:'minecraft:note_block',props:{instrument:RS_INS_JAVA_NAMES[b.ins]||'harp',note:String(b.note),powered:'false'}};
        case 'instrument':return{name:RS_INS_BLOCKS[b.ins].java,props:{}};
        case 'sign':     return b.wallFacing
                            ?{name:'minecraft:oak_wall_sign',props:{facing:b.wallFacing,waterlogged:'false'}}
                            :{name:'minecraft:oak_sign',props:{rotation:String(b.rot||0),waterlogged:'false'}};
        case 'glass':    return{name:'minecraft:glass',props:{}};
        case 'wool':     return{name:'minecraft:'+(b.color||'white')+'_wool',props:{}};
        case 'torch':    return (b.att==='top'||!b.att)
                            ?{name:'minecraft:redstone_torch',props:{lit:String(b.lit!==false)}}
                            :{name:'minecraft:redstone_wall_torch',
                              props:{facing:JAVA_TORCH_FACING[b.att],lit:String(b.lit!==false)}};
        case 'ladder':   return{name:'minecraft:ladder',props:{facing:b.facing||'west',waterlogged:'false'}};
        case 'button':   return{name:'minecraft:stone_button',props:{
                            face:b.face||'floor',facing:b.facing||'north',powered:'false'}};
        case 'solid':    return{name:b.block||'minecraft:stone',props:{}};
        default:         return{name:'minecraft:air',props:{}};
    }
}
// V.4 Java 版红石结构导出 (.nbt)
function rsJavaPaletteEntry(block){
    const j=rsJavaBlock(block);
    const props=Object.entries(j.props);
    return props.length?{Name:j.name,Properties:props}:{Name:j.name};
}
function rsJavaStructureNBT(size,blocks){
    const palette=[];
    const palMap=new Map();
    function palIdx(block){
        const j=rsJavaBlock(block);
        const key=j.name+'|'+JSON.stringify(j.props);
        if(palMap.has(key))return palMap.get(key);
        palette.push(rsJavaPaletteEntry(block));
        const i=palette.length-1;
        palMap.set(key,i);
        return i;
    }
    for(const b of blocks)palIdx(b);
    const blockItems=blocks.map(b=>{
        const c=[];
        c.push({name:'pos',type:NBT_TYPE.List,value:{itemType:NBT_TYPE.Int,items:[b.x,b.y,b.z]}});
        c.push({name:'state',type:NBT_TYPE.Int,value:palIdx(b)});
        c.push({name:'nbt',type:NBT_TYPE.Compound,value:rsJavaBlockNbt(b)});
        return c;
    });
    const root=[];
    root.push({name:'DataVersion',type:NBT_TYPE.Int,value:1519});
    root.push({name:'author',type:NBT_TYPE.String,value:'CBND Redstone Exporter'});
    root.push({name:'size',type:NBT_TYPE.List,value:{itemType:NBT_TYPE.Int,items:size}});
    root.push({name:'palette',type:NBT_TYPE.List,value:{itemType:NBT_TYPE.Compound,items:palette.map(e=>{
        const c=[{name:'Name',type:NBT_TYPE.String,value:e.Name}];
        if(e.Properties)c.push({name:'Properties',type:NBT_TYPE.Compound,value:e.Properties.map(([k,v])=>({name:k,type:NBT_TYPE.String,value:v}))});
        return c;
    })}});
    root.push({name:'blocks',type:NBT_TYPE.List,value:{itemType:NBT_TYPE.Compound,items:blockItems}});
    root.push({name:'entities',type:NBT_TYPE.List,value:{itemType:NBT_TYPE.Compound,items:[]}});
    return root;
}
function rsJavaSignLineJson(lineText){
    const segs=rsSignLegacyToSegments(lineText);
    const real=segs.filter(s=>s&&s.text!=null&&String(s.text).length>0);
    const segToJson=(s)=>{
        const o={text:String(s.text==null?'':s.text)};
        if(s.color)o.color=s.color;
        if(s.bold)o.bold=true;
        if(s.italic)o.italic=true;
        if(s.underlined)o.underlined=true;
        if(s.struckthrough)o.strikethrough=true;
        if(s.obfuscated)o.obfuscated=true;
        return o;
    };
    if(real.length===0)return JSON.stringify({text:''});
    if(real.length===1)return JSON.stringify(segToJson(real[0]));
    const root=segToJson(real[0]);
    root.extra=real.slice(1).map(segToJson);
    return JSON.stringify(root);
}
function rsJavaBlockNbt(b){
    if(b.t!=='sign')return[];
    const lines=rsSignTextToBedrockLines(b.text);
    const out=[
        {name:'id',type:NBT_TYPE.String,value:'minecraft:sign'},
        {name:'Color',type:NBT_TYPE.String,value:'black'}
    ];
    for(let i=0;i<4;i++)out.push({name:'Text'+(i+1),type:NBT_TYPE.String,value:rsJavaSignLineJson(lines[i])});
    return out;
}
// V.5 基岩版导出
const RS_BE_BLOCK_VERSION=17825808;
function rsBedrockPaletteInfo(b){
    switch(b.t){
        case 'support':  return{name:b.block||RS_DEFAULT_SUPPORT_BLOCK,states:[]};
        case 'wire':     return{name:'minecraft:redstone_wire',states:[{name:'redstone_signal',type:3,value:0}]};
        case 'repeater': return{name:'minecraft:unpowered_repeater',states:[
                            {name:'minecraft:cardinal_direction',type:8,value:b.facing},
                            {name:'repeater_delay',type:3,value:Math.max(0,Math.min(3,b.delay-1))}]};
        case 'noteblock':return{name:'minecraft:noteblock',states:[],be:{id:'Music',note:b.note}};
        case 'instrument':return{name:RS_INS_BLOCKS[b.ins].be,states:RS_INS_BLOCKS[b.ins].beStates?Object.entries(RS_INS_BLOCKS[b.ins].beStates).map(([k,v])=>({name:k,type:8,value:v})):[]};
        case 'sign':     return b.wallFacing
                            ?{name:'minecraft:wall_sign',states:[
                                {name:'facing_direction',type:3,value:(RS_FD_NUM[b.wallFacing]||5)}],
                              sign:rsSignTextToBedrockLines(b.text)}
                            :{name:'minecraft:standing_sign',states:[
                                {name:'ground_sign_direction',type:3,value:b.rot||0}],
                              sign:rsSignTextToBedrockLines(b.text)};
        case 'glass':    return{name:'minecraft:glass',states:[]};
        case 'wool':     return{name:'minecraft:'+(b.color||'white')+'_wool',states:[]};
        case 'torch':    return{name:(b.lit===false?'minecraft:unlit_redstone_torch'
                                                  :'minecraft:redstone_torch'),states:[
                            {name:'torch_facing_direction',type:8,
                             value:(b.att==='top'||!b.att)?'top':b.att}]};
        case 'ladder':   return{name:'minecraft:ladder',states:[
                            {name:'facing_direction',type:3,value:(RS_FD_NUM[b.facing||'west']||4)}]};
        case 'button':   return{name:'minecraft:stone_button',states:[
                            {name:'button_pressed_bit',type:1,value:0},
                            {name:'facing_direction',type:3,
                             value:((!b.face||b.face==='floor')?1:(RS_FD_NUM[b.facing||'north']||2))}]};
        case 'solid':    return{name:b.block||'minecraft:stone',states:[]};
        default:         return{name:'minecraft:air',states:[]};
    }
}
// 钢琴使用 1.21.60 的独立混凝土、羊毛和石英方块 ID，不改变旧红石导出的版本。
const PIANO_BE_BLOCK_VERSION=18168865;
const PIANO_COMMAND_BLOCKS={repeat:'minecraft:repeating_command_block',chain:'minecraft:chain_command_block',impulse:'minecraft:command_block'};
function pianoBedrockPaletteInfo(b){
    const name=PIANO_COMMAND_BLOCKS[b.t];
    if(name)return {name,states:[
        {name:'conditional_bit',type:1,value:0},
        {name:'facing_direction',type:3,value:b.facing}
    ]};
    if(b.t==='lever')return {name:'minecraft:lever',states:[
        {name:'lever_direction',type:8,value:b.facing},
        {name:'open_bit',type:1,value:b.open?1:0}
    ]};
    if(b.t==='light')return {name:'minecraft:light_block_15',states:[]};
    if(b.t==='solid'&&(b.block==='minecraft:quartz_block'||b.block==='minecraft:smooth_quartz'))return {name:b.block,states:[
        {name:'pillar_axis',type:8,value:'y'}
    ]};
    return rsBedrockPaletteInfo(b);
}
function rsBedrockEntityTags(b,y){
    if(b.t==='sign')return mcwSignBlockEntityTags(String(b.text||''),b.x,y,b.z);
    if(b.t==='noteblock')return [
        {name:'id',type:8,value:'Music'},
        {name:'note',type:1,value:Math.max(0,Math.min(24,b.note))},
        {name:'x',type:3,value:b.x},
        {name:'y',type:3,value:y},
        {name:'z',type:3,value:b.z}
    ];
    if(PIANO_COMMAND_BLOCKS[b.t])return mcwCommandBlockTags(b.command,b.x,y,b.z,b.auto);
}
const RS_BEDROCK={paletteInfo:rsBedrockPaletteInfo,version:RS_BE_BLOCK_VERSION,clearAir:false};
const PIANO_BEDROCK={paletteInfo:pianoBedrockPaletteInfo,version:PIANO_BE_BLOCK_VERSION,clearAir:true};
function buildPianoStructure(layout){
    return rsBuildBedrockStructure(layout,PIANO_BEDROCK).bytes;
}
// 整琴含两张各两百多万项的索引表，直接按小端字节写入，避免普通 JS 数组按字节扩容。
function pianoStructureBytes(root,total){
    let bytes=new Uint8Array(total*8+65536),offset=0;
    function reserve(n){
        if(offset+n<=bytes.length)return;
        const next=new Uint8Array(Math.max(bytes.length+1048576,offset+n));next.set(bytes);bytes=next;
    }
    const writer={
        push(...values){reserve(values.length);for(const v of values)bytes[offset++]=v;},
        ints(array){
            reserve(array.byteLength);
            const view=new DataView(bytes.buffer,offset,array.byteLength);
            for(let i=0;i<array.length;i++)view.setInt32(4*i,array[i],true);
            offset+=array.byteLength;
        }
    };
    bPutTag(writer,10,'',root);
    return bytes.subarray(0,offset);
}
function rsBuildBedrockStructure(layout,format=RS_BEDROCK){
    const [sx,sy,sz]=layout.size;
    const total=sx*sy*sz;
    const palette=[];
    const palMap=new Map();
    function palIdx(b){
        const info=format.paletteInfo(b);
        const key=info.name+'|'+JSON.stringify(info.states);
        if(palMap.has(key))return palMap.get(key);
        palette.push({name:info.name,states:info.states,version:format.version});
        const i=palette.length-1;
        palMap.set(key,i);
        return i;
    }
    // -1 会在放置时保留目标方块；琴键活动空间必须显式写入空气。
    const indices=new Int32Array(total).fill(format.clearAir?palIdx({t:'solid',block:'minecraft:air'}):-1);
    const bpData=new Map();
    for(const b of layout.blocks){
        if(b.x<0||b.y<0||b.z<0||b.x>=sx||b.y>=sy||b.z>=sz)continue;
        const idx=palIdx(b);
        const flat=b.x*(sy*sz)+b.y*sz+b.z;
        indices[flat]=idx;
        const entity=rsBedrockEntityTags(b,b.y);
        if(entity)bpData.set(String(flat),[{name:'block_entity_data',type:10,value:entity}]);
    }
    const paletteEntries=palette.map(e=>[
        {name:'name',type:8,value:e.name},
        {name:'states',type:10,value:e.states},
        {name:'version',type:3,value:e.version}
    ]);    const bpEntries=[];
    for(const[k,v]of bpData)bpEntries.push({name:k,type:10,value:v});
    const root=[
        {name:'format_version',type:3,value:1},
        {name:'size',type:9,value:{itemType:3,items:[sx,sy,sz]}},
        {name:'structure',type:10,value:[
            {name:'block_indices',type:9,value:{itemType:9,items:[
                {itemType:3,items:indices},
                {itemType:3,items:new Int32Array(total).fill(-1)}
            ]}},
            {name:'entities',type:9,value:{itemType:10,items:[]}},
            {name:'palette',type:10,value:[
                {name:'default',type:10,value:[
                    {name:'block_palette',type:9,value:{itemType:10,items:paletteEntries}},
                    {name:'block_position_data',type:10,value:bpEntries}
                ]}
            ]}
        ]},
        {name:'structure_world_origin',type:9,value:{itemType:3,items:[0,0,0]}}
    ];
    return{bytes:format===PIANO_BEDROCK?pianoStructureBytes(root,total):bSerializeBE(root),paletteSize:palette.length,noteEntities:bpData.size,total};
}
// V.6 基岩版存档导出
const RS_WORLD_BASE_Y=-60;
function rsChunkKey(cx,cz,tag,subY){
    const len=subY!==undefined?10:9;
    const k=new Uint8Array(len);
    const dv=new DataView(k.buffer);
    dv.setInt32(0,cx,true);
    dv.setInt32(4,cz,true);
    k[8]=tag;
    if(subY!==undefined)k[9]=subY&0xFF;
    return k;
}
function rsBuildRedstoneWorldEntries(layout,format=RS_BEDROCK,spawn){
    const chunks=new Map();
    {
        const [sx,,sz]=layout.size;
        const groundSubY=Math.floor((RS_WORLD_BASE_Y-4)/16);
        const maxCX=Math.floor((sx-1)/16),maxCZ=Math.floor((sz-1)/16);
        function addGround(cx,cz){
            const ck=cx+','+cz;
            if(chunks.has(ck))return;
            const sub={palette:[],palKeys:new Map(),blocks:[],entities:[]};
            const ch={cx,cz,subs:new Map([[groundSubY,sub]])};
            chunks.set(ck,ch);
            if(spawn){
                // Data3D: 16×16 个相对 -64 的小端高度，随后是平原单值调色板和 23 个复用标记。
                ch.data3d=new Uint8Array(540);
                ch.heights=new DataView(ch.data3d.buffer,0,512);
                for(let i=0;i<512;i+=2)ch.heights.setUint16(i,4,true);
                ch.data3d[513]=1;
                ch.data3d.fill(0xfe,517);
            }
            const layers=[
                {y:0,name:'minecraft:bedrock',states:[{name:'infiniburn_bit',type:1,value:0}]},
                {y:1,name:'minecraft:dirt',states:[]},
                {y:2,name:'minecraft:dirt',states:[]},
                {y:3,name:'minecraft:grass_block',states:[]}
            ];
            const idxs=[];
            for(const lay of layers){
                const pk=lay.name+'|'+JSON.stringify(lay.states);
                let pi;
                if(sub.palKeys.has(pk))pi=sub.palKeys.get(pk);
                else{
                    sub.palette.push({name:lay.name,states:lay.states,version:format.version});
                    pi=sub.palette.length-1;
                    sub.palKeys.set(pk,pi);
                }
                idxs.push(pi);
            }
            for(let lx=0;lx<16;lx++)for(let lz=0;lz<16;lz++){
                for(let li=0;li<layers.length;li++){
                    sub.blocks.push({x:lx,y:layers[li].y,z:lz,paletteIdx:idxs[li]});
                }
            }
        }
        for(let cx=0;cx<=maxCX;cx++)for(let cz=0;cz<=maxCZ;cz++)addGround(cx,cz);
        // 钢琴出生点可在模型以西，不能只生成结构包围盒内的地面。
        if(spawn)addGround(Math.floor(spawn.x/16),Math.floor(spawn.z/16));
    }
    for(const b of layout.blocks){
        const wx=b.x, wy=RS_WORLD_BASE_Y+b.y, wz=b.z;
        if(wy<-64||wy>319)continue;
        const cx=Math.floor(wx/16), cz=Math.floor(wz/16);
        const ck=cx+','+cz;
        if(!chunks.has(ck))chunks.set(ck,{cx,cz,subs:new Map()});
        const ch=chunks.get(ck);
        const subY=Math.floor(wy/16);
        if(!ch.subs.has(subY))ch.subs.set(subY,{palette:[],palKeys:new Map(),blocks:[],entities:[]});
        const sub=ch.subs.get(subY);
        const info=format.paletteInfo(b);
        const pk=info.name+'|'+JSON.stringify(info.states);
        let pi;
        if(sub.palKeys.has(pk))pi=sub.palKeys.get(pk);
        else{
            sub.palette.push({name:info.name,states:info.states,version:format.version});
            pi=sub.palette.length-1;
            sub.palKeys.set(pk,pi);
        }
        const lx=((wx%16)+16)%16, ly=((wy%16)+16)%16, lz=((wz%16)+16)%16;
        sub.blocks.push({x:lx,y:ly,z:lz,paletteIdx:pi});
        if(ch.heights&&b.t!=='light'&&info.name!=='minecraft:air'){
            const offset=2*(lz*16+lx),height=wy+1-(-64);
            ch.heights.setUint16(offset,Math.max(height,ch.heights.getUint16(offset,true)),true);
        }
        const entity=rsBedrockEntityTags(b,wy);
        if(entity)sub.entities.push(bSerializeBE(entity));
    }
    const v2b=new Uint8Array(540);
    for(let i=0;i<270;i++)v2b[i*2]=0x04;
    const tag2c=new Uint8Array([0x2a]);
    const tag36=new Uint8Array([2,0,0,0]);
    const tag3f=new Uint8Array([0xb5,0x60,0x75,0xfd,0x69,0x2a,0x3c,0x93]);
    const tag40=new Uint8Array([0x00,0x0a]);
    const tag41=new Uint8Array([0x00]);
    const tag77=new Uint8Array(0);
    const entries=[];
    for(const ch of chunks.values()){
        const beBytes=[];
        for(const[subY,sub]of ch.subs){
            const AIRKEY='minecraft:air|[]';
            if(!sub.palKeys.has(AIRKEY)){
                sub.palette.unshift({name:'minecraft:air',states:[],version:format.version});
                for(const k of [...sub.palKeys.keys()])sub.palKeys.set(k,sub.palKeys.get(k)+1);
                sub.palKeys.set(AIRKEY,0);
                for(const bb of sub.blocks)bb.paletteIdx+=1;
            }
            const palBytes=sub.palette.map(e=>bSerializeBE([
                {name:'name',type:8,value:e.name},
                {name:'states',type:10,value:e.states},
                {name:'version',type:3,value:e.version}
            ]));
            const sc=mcwBuildSubChunk(palBytes,sub.blocks,subY);
            entries.push({key:rsChunkKey(ch.cx,ch.cz,0x2f,subY&0xFF),value:sc.bytes});
            for(const entity of sub.entities)beBytes.push(entity);
        }
        entries.push({key:rsChunkKey(ch.cx,ch.cz,0x2b),value:ch.data3d||v2b});
        entries.push({key:rsChunkKey(ch.cx,ch.cz,0x2c),value:tag2c});
        if(beBytes.length){
            let total=0;
            for(const n of beBytes)total+=n.length;
            const combined=new Uint8Array(total);
            let off=0;
            for(const n of beBytes){combined.set(n,off);off+=n.length;}
            entries.push({key:rsChunkKey(ch.cx,ch.cz,0x31),value:combined});
        }
        entries.push({key:rsChunkKey(ch.cx,ch.cz,0x36),value:tag36});
        entries.push({key:rsChunkKey(ch.cx,ch.cz,0x3f),value:tag3f});
        entries.push({key:rsChunkKey(ch.cx,ch.cz,0x40),value:tag40});
        entries.push({key:rsChunkKey(ch.cx,ch.cz,0x41),value:tag41});
        entries.push({key:rsChunkKey(ch.cx,ch.cz,0x77),value:tag77});
    }
    return{entries,chunkCount:chunks.size};
}
async function buildPianoWorld(layout,worldName,meta){
    const world=rsBuildRedstoneWorldEntries(layout,PIANO_BEDROCK,layout.spawn);
    world.entries.push({key:NBT_ENCODER.encode('scoreboard'),value:buildScoreboardDat(layout.name)});
    return (await rsPackMcWorld(world,worldName,meta,layout.spawn)).bytes;
}
async function rsBuildRedstoneMcWorld(layout,worldName,meta){
    return rsPackMcWorld(rsBuildRedstoneWorldEntries(layout),worldName,meta);
}
async function rsPackMcWorld({entries,chunkCount},worldName,meta,spawn){
    const LDB_FILE_NUMBER=5;
    const ldbBytes=mcwBuildSSTable(entries);
    const sortedKeys=entries.map(e=>e.key).sort((a,b)=>{
        const n=Math.min(a.length,b.length);
        for(let i=0;i<n;i++)if(a[i]!==b[i])return a[i]-b[i];
        return a.length-b.length;
    });
    // 新存档的 MANIFEST 边界与 SSTable 一样包含 8 字节内部序列号；保留 Classic 原字节。
    const boundary=key=>spawn?mcwInternalKey(key):key;
    const manifestBytes=mcwBuildManifestWithLdb(0,LDB_FILE_NUMBER,ldbBytes.length,boundary(sortedKeys[0]),boundary(sortedKeys[sortedKeys.length-1]));
    const currentBytes=NBT_ENCODER.encode('MANIFEST-000004\n');
    const iconBytes=generateWorldIcon(worldName,meta.durationStr,meta.instrumentCount);
    const zip=new McwZipBuilder();
    await zip.addFile('level.dat',mcwBuildLevelDat(worldName,spawn),true);
    await zip.addFile(`db/00000${LDB_FILE_NUMBER}.ldb`,ldbBytes,true);
    await zip.addFile('db/CURRENT',currentBytes,true);
    await zip.addFile('db/MANIFEST-000004',manifestBytes,true);
    await zip.addFile('levelname.txt',NBT_ENCODER.encode(worldName),true);
    await zip.addFile('world_behavior_packs.json',NBT_ENCODER.encode('[]'),true);
    await zip.addFile('world_resource_packs.json',NBT_ENCODER.encode('[]'),true);
    await zip.addFile('world_icon.jpeg',iconBytes,false);
    return{bytes:zip.build(),chunkCount,entryCount:entries.length};
}
function getRedstoneSignText(){
    var now=new Date();
    var pad=function(n){return String(n).padStart(2,'0');};
    var dateStr=now.getFullYear()+'-'+pad(now.getMonth()+1)+'-'+pad(now.getDate());
    var timeStr=pad(now.getHours())+':'+pad(now.getMinutes())+':'+pad(now.getSeconds());
    return t("3117")+dateStr+'\n'+timeStr;
}
var RS_SIGN_COLOR_CODE={black:'0',dark_blue:'1',dark_green:'2',dark_aqua:'3',dark_red:'4',
    dark_purple:'5',gold:'6',gray:'7',dark_gray:'8',blue:'9',green:'a',aqua:'b',red:'c',
    light_purple:'d',yellow:'e',white:'f'};
var RS_SIGN_CODE_COLOR=(function(){var m={};for(var k in RS_SIGN_COLOR_CODE)m[RS_SIGN_COLOR_CODE[k]]=k;return m;})();
function rsSignLegacyToSegments(line){
    var segs=[],buf='',color=null,bold=false,italic=false,underlined=false,struck=false,obf=false;
    function flush(){
        if(!buf)return;
        var s={text:buf};
        if(color)s.color=color;
        if(bold)s.bold=true;
        if(italic)s.italic=true;
        if(underlined)s.underlined=true;
        if(struck)s.struckthrough=true;
        if(obf)s.obfuscated=true;
        segs.push(s);buf='';
    }
    line=String(line==null?'':line);
    for(var i=0;i<line.length;i++){
        var ch=line[i];
        if(ch==='§'&&i+1<line.length){
            var code=line[i+1].toLowerCase();i++;
            flush();
            if(code==='r'){color=null;bold=italic=underlined=struck=obf=false;}
            else if(code==='l')bold=true;
            else if(code==='o')italic=true;
            else if(code==='n')underlined=true;
            else if(code==='m')struck=true;
            else if(code==='k')obf=true;
            else if(RS_SIGN_CODE_COLOR[code])color=RS_SIGN_CODE_COLOR[code];
            continue;
        }
        buf+=ch;
    }
    flush();
    return segs;
}
function rsSignTextToBedrockLines(text){
    var parts=String(text==null?'':text).split('\n');
    var out=[];
    for(var i=0;i<4;i++)out.push(parts[i]||'');
    return out;
}
function checkRedstoneFeasibility(L){
    if(!L)return null;
    var s=L.stats;
    if(!s.nbsClassic&&s.dropped>0){
        return t("6dec",{n:s.dropped,slots:s.slotsPerStep,max:s.maxSim});
    }
    if(!s.nbsClassic&&s.rowPadShort>0){
        return t("d3f4",{n:s.rowPadShort,span:s.rowSpan});
    }
    if(s.skipped>0){
        return t("bb97",{n:s.skipped});
    }
    return null;
}
async function doExportRedstone(kind){
    var L=buildCurrentRedstoneLayout();
    if(!L){showToast(t("d9c9"),'warn');return;}
    var base=(originalFileName||currentSongName||'redstone').trim()||'redstone';
    var s=L.stats;
    var warn=checkRedstoneFeasibility(L);
    if(warn&&!confirm(warn+'\n\n'+t("97f1")))return;
    if(kind==='java_schem'){
        return downloadSchematic('rs_schem_java',L.size,place=>{
            for(const b of L.blocks){
                const {name,props}=rsJavaBlock(b);
                place(b,name,props,rsJavaBlockNbt(b));
            }
        });
    }else if(kind==='java_structure'){
        var root=rsJavaStructureNBT(L.size,L.blocks);
        var gz=await gzipBytes(serializeNBTCompound(root));
        downloadBlobBytes(gz,javaNbtFileName());
    }else if(kind==='bedrock_structure'){
        var r=rsBuildBedrockStructure(L);
        downloadBlobBytes(r.bytes,base+'_redstone.mcstructure');
    }else{
        var w=await rsBuildRedstoneMcWorld(L,base,{
            durationStr:Math.floor((s.redstoneTicks/10)/60)+':'+String(Math.floor(s.redstoneTicks/10)%60).padStart(2,'0'),
            instrumentCount:new Set(L.blocks.filter(function(b){return b.t==='noteblock';}).map(function(b){return b.ins;})).size
        });
        downloadBlobBytes(w.bytes,base+'_redstone.mcworld');
    }
}
