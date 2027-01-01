// CBND v2, profile 0.2. Shared by classic scripts and Node (CommonJS).
var CBNDv2=(function(){
'use strict';
const MAGIC=[0x43,0x42,0x4e,0x44], MAX=0x7fffffff, LIMIT=1_000_000;
const MAX_BODY=16*1024*1024, MAX_META=65535;
const textTags=['','songName','songAuthor','source','originalAuthor','licenseURL','description'];
function check(ok,message='Invalid CBND v2'){if(!ok)throw new Error(message);}
function uint(n,max=MAX){check(Number.isSafeInteger(n)&&n>=0&&n<=max,'CBND value out of range');return n;}
const width=n=>32-Math.clz32(n);
// MSB-first, including unaligned varints. Only the last byte has padding.
class Writer{
    constructor(limit=MAX_BODY){this.limit=limit;this.data=new Uint8Array(64);this.bits=0;}
    get length(){return Math.ceil(this.bits/8);}
    get bytes(){return this.data.subarray(0,this.length);}
    reserve(n){
        if(n<=this.data.length)return;
        check(n<=this.limit,'CBND block too large');
        const next=new Uint8Array(Math.min(this.limit,Math.max(n,this.data.length*2)));
        next.set(this.data);this.data=next;
    }
    put(n,k){
        this.reserve(Math.ceil((this.bits+k)/8));
        while(k){
            const free=8-this.bits%8,take=Math.min(k,free);
            k-=take;
            this.data[this.bits>>>3]|=((n>>>k)&((1<<take)-1))<<(free-take);
            this.bits+=take;
        }
    }
    v(n){uint(n);while(n>=128){this.put(128+n%128,8);n>>>=7;}this.put(n,8);}
    write(bytes){
        check(!(this.bits%8));this.reserve(this.length+bytes.length);
        this.data.set(bytes,this.length);this.bits+=bytes.length*8;
    }
}
class Reader{
    constructor(bytes){this.bytes=bytes;this.bits=0;}
    get left(){return this.bytes.length*8-this.bits;}
    get(k){
        check(k<=this.left,'Truncated CBND v2');let n=0;
        while(k){
            const left=8-this.bits%8,take=Math.min(k,left);
            n=(n<<take)|((this.bytes[this.bits>>>3]>>>(left-take))&((1<<take)-1));
            k-=take;this.bits+=take;
        }
        return n;
    }
    v(){
        for(let n=0,i=0;i<5;i++){
            const b=this.get(8);n+=(b&127)*2**(7*i);
            if(b<128){check(i===0||b!==0,'Nonminimal ULEB128');return uint(n);}
        }
        throw Error('Invalid ULEB128');
    }
    take(n){check(!(this.bits%8)&&n*8<=this.left);const at=this.bits/8;this.bits+=n*8;return this.bytes.subarray(at,at+n);}
}
function asBytes(input){
    if(ArrayBuffer.isView(input))return new Uint8Array(input.buffer,input.byteOffset,input.byteLength);
    if(Array.isArray(input)){
        check(input.length<=MAX_BODY+MAX_META+34);
        return Uint8Array.from(input,n=>uint(n,255));
    }
    check(Object.prototype.toString.call(input)==='[object ArrayBuffer]','Expected CBND bytes');
    return new Uint8Array(input);
}
function versionOf(input){
    const b=asBytes(input);
    if(b.length>=3&&!b[1]&&!b[2])return 1;
    check(b.length>=5&&MAGIC.every((x,i)=>x===b[i]),'Unknown CBND header');
    check(b[4]===2,'Unsupported CBND version: '+b[4]);return 2;
}
function metadata(s){
    const fields=new Map(),out=new Writer(MAX_META);
    const st=uint(s.sourceType??0,4),lt=uint(s.licenseType??0,8);
    if(st||lt)fields.set(1,Uint8Array.of(st*16+lt));
    for(let i=1;i<textTags.length;i++){
        const v=s[textTags[i]]??'';check(typeof v==='string'&&v.length<=MAX_META);
        if(v)fields.set(i+1,new TextEncoder().encode(v));
    }
    for(const [tag,bytes] of s.extensions??[]){
        check(tag>textTags.length&&!fields.has(tag)&&bytes instanceof Uint8Array);fields.set(uint(tag,255),bytes);
    }
    for(const tag of [...fields.keys()].sort((a,b)=>a-b)){
        const b=fields.get(tag);out.put(tag,8);out.v(b.length);out.write(b);
    }
    return out.bytes;
}
function readMeta(s,b,keep){
    const r=new Reader(b);let last=0;
    while(r.left){
        const start=r.bits/8;
        const tag=r.get(8);check(tag>last);last=tag;
        const v=r.take(r.v());
        if(keep&&tag!==1&&tag!==4&&tag!==6)keep.write(b.subarray(start,r.bits/8));
        if(tag===1){
            check(v.length===1&&v[0]);
            if(v[0]>>4)s.sourceType=uint(v[0]>>4,4);
            if(v[0]&15)s.licenseType=uint(v[0]&15,8);
        }else if(tag<=textTags.length){
            check(v.length);s[textTags[tag-1]]=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(v);
        }else (s.extensions??=[]).push([tag,v.slice()]);
    }
}
// For each instrument/key group choose the cheapest exact representation, no quantization.
function writeTimes(w,notes,start,end){
    w.v(notes[start].tick);if(end===start+1)return;
    let max=0,gamma=0,same=true;
    for(let i=start+1;i<end;i++){
        const d=notes[i].tick-notes[i-1].tick;
        if(i>start+1&&max!==d)same=false;
        max=Math.max(max,d);gamma+=2*width(d+1)-1;
    }
    const k=width(max),fixed=5+k*(end-start-1);
    if(same&&8*Math.max(1,Math.ceil(k/7))<=Math.min(gamma,fixed)){w.put(0,2);w.v(max);return;}
    if(fixed<=gamma){w.put(1,2);w.put(k,5);}else w.put(2,2);
    for(let i=start+1;i<end;i++){
        const d=notes[i].tick-notes[i-1].tick;
        if(fixed<=gamma)w.put(d,k);
        else{const n=width(d+1);w.put(0,n-1);w.put(d+1,n);}
    }
}
// Match splitGroupByVelocity, including its historical zero-as-default rule.
const levels=[16,32,48,64,80,100,112,127];
function levelOf(v=100){return Math.max(1,Math.min(8,Math.round((uint(v,127)||100)/16)));}
function writeDynamics(w,notes,start,end){
    let mask=0;
    for(let i=start;i<end;i++)mask|=1<<(levelOf(notes[i].velocity??100)-1);
    if(!(mask&(mask-1))){
        const v=width(mask)-1;w.put(v===5?0:1,2);if(v!==5)w.put(v,3);return;
    }
    const dict=[];
    for(let i=0;i<8;i++)if(mask&(1<<i))dict.push(i);
    const k=width(dict.length-1),useDict=8+k*(end-start)<3*(end-start);
    if(useDict){w.put(2,2);w.put(mask,8);}else w.put(3,2);
    for(let i=start;i<end;i++){
        const v=levelOf(notes[i].velocity??100)-1;
        if(useDict)w.put(dict.indexOf(v),k);else w.put(v,3);
    }
}
function cents(n){const c=n.pitch??0;check(Number.isInteger(c)&&c>=-32768&&c<=32767,'Invalid NBS cents');return c;}
const zig=c=>c<0?-2*c-1:2*c;
const unzig=z=>z%2?-(z+1)/2:z/2;
function writePitch(w,notes,start,end){
    const first=zig(cents(notes[start]));
    let max=0,nonzero=0,same=true;
    for(let i=start;i<end;i++){
        const z=zig(cents(notes[i]));
        if(z!==first)same=false;
        max=Math.max(max,z);if(z)nonzero++;
    }
    if(same){w.put(first?1:0,2);if(first)w.v(first);return;}
    const k=width(max),sparse=end-start+nonzero*k<(end-start)*k;
    w.put(sparse?3:2,2);w.put(k-1,4);
    for(let i=start;i<end;i++){
        const z=zig(cents(notes[i]));
        if(sparse)w.put(z?1:0,1);if(!sparse||z)w.put(z,k);
    }
}
// Same tokens as the site's embedded LZ77 assets. Stop as soon as a net win is impossible.
function packLZ(src,limit){
    const heads=new Int32Array(65536).fill(-1),prev=new Int32Array(Math.min(src.length,65536));
    const out=new Uint8Array(limit);
    let at=0;
    const hash=i=>((src[i]*251+src[i+1])*251+src[i+2])&65535;
    function remember(i){
        if(i+2>=src.length)return;
        const h=hash(i);prev[i&65535]=heads[h];heads[h]=i;
    }
    let start=0,i=0;
    function flush(){
        while(start<i){
            const len=Math.min(255,i-start);
            if(at+2+len>limit)return false;
            out[at++]=0;out[at++]=len;out.set(src.subarray(start,start+len),at);
            at+=len;start+=len;
        }
        return true;
    }
    while(i<src.length){
        const end=Math.min(257,src.length-i);
        let best=3,dist=0;
        if(end>=4){
            let j=heads[hash(i)];
            for(let probe=0;probe<24&&j>=0&&i-j<=65535;probe++,j=prev[j&65535]){
                let n=0;while(n<end&&src[j+n]===src[i+n])n++;
                if(n>best){best=n;dist=i-j;if(n===end)break;}
            }
        }
        if(!dist){remember(i++);continue;}
        if(!flush()||at+3>limit)return null;
        out[at++]=best-2;out[at++]=dist&255;out[at++]=dist>>>8;
        for(let j=0;j<best;j++)remember(i++);
        start=i;
    }
    return flush()?out.subarray(0,at):null;
}
// Validate the complete stream before allocating the declared output size.
function lz77Decode(src,total){
    src=asBytes(src);uint(total,MAX_BODY);
    check(src.length<=MAX_BODY&&total>0&&total<=Math.floor(src.length/3)*257,'Invalid LZ77 size');
    function walk(out){
        let i=0,o=0;
        while(i<src.length){
            const code=src[i++];
            if(code===0){
                const n=src[i++];check(n>0&&i+n<=src.length&&o+n<=total,'Invalid literal');
                if(out)out.set(src.subarray(i,i+n),o);
                i+=n;o+=n;
            }else{
                const end=o+code+2;
                check(i+2<=src.length&&end<=total,'Invalid match');
                const d=src[i++]|(src[i++]<<8);check(d>0&&d<=o,'Invalid LZ77 distance');
                if(out)for(let p=o;p<end;p++)out[p]=out[p-d]; // Overlap is intentional.
                o=end;
            }
        }
        check(o===total,'Truncated LZ77 stream');
    }
    walk(null);
    const result=new Uint8Array(total);walk(result);return result;
}
function encodeV2(s,{compress=true}={}){
    const length=uint(s.songLength),tempo=Math.round(s.tempo*100),loop=s.loop?.enabled?s.loop:null;
    check(length>0&&tempo>0&&Math.abs(tempo/100-s.tempo)<1e-9,'Expected positive TPS in steps of 0.01');
    check(Array.isArray(s.notes)&&s.notes.length&&s.notes.length<=LIMIT);
    let tuned=false;
    for(const note of s.notes){
        const {instrument,key,tick}=note;
        uint(instrument,15);uint(tick,length-1);
        check(Number.isSafeInteger(key)&&key>=-16384&&key<=16383);
        if(cents(note))tuned=true;
    }
    // Stable sort a shallow copy; do not allocate one array per (instrument,key).
    const notes=s.notes.slice().sort((a,b)=>a.instrument-b.instrument||a.key-b.key||a.tick-b.tick);
    const sameGroup=(a,b)=>a.instrument===b.instrument&&a.key===b.key;
    let groups=1;
    for(let i=1;i<notes.length;i++)if(!sameGroup(notes[i-1],notes[i]))groups++;
    const meta=metadata(s),header=new Writer(),w=new Writer();
    header.write([...MAGIC,2,128|(loop?1:0)|(meta.length?2:0)|(tuned?4:0)]);
    header.v(tempo);header.v(length);
    if(loop){header.v(uint(loop.startTick,length-1));header.v(uint(loop.totalLoops));}
    if(meta.length){header.v(meta.length);header.write(meta);}
    w.v(groups);
    for(let start=0;start<notes.length;){
        let end=start+1;
        while(end<notes.length&&sameGroup(notes[start],notes[end]))end++;
        const {instrument,key}=notes[start];
        w.put(instrument,4);
        if(key>=0&&key<127)w.put(key,7);
        else{w.put(127,7);w.v(zig(key));}
        w.v(end-start-1);writeTimes(w,notes,start,end);writeDynamics(w,notes,start,end);
        if(tuned)writePitch(w,notes,start,end);
        start=end;
    }
    let body=w.bytes;
    if(compress&&body.length>=16){
        const packed=packLZ(body,body.length-Math.ceil(width(body.length)/7)-1);
        if(packed){header.data[5]|=8;header.v(body.length);body=packed;}
    }
    const result=new Uint8Array(header.length+body.length);
    result.set(header.bytes);result.set(body,header.length);return result;
}
function readTimes(r,notes,start,end,length,instrument,key){
    let tick=uint(r.v(),length-1);
    if(notes)notes[start]={instrument,key,tick,velocity:100};
    if(end===start+1)return;
    const mode=r.get(2);check(mode<3);
    const param=mode===0?r.v():mode===1?r.get(5):0;
    if(!notes&&(mode===0||(mode===1&&!param))){
        uint(tick+(end-start-1)*param,length-1);return;
    }
    for(let i=start+1;i<end;i++){
        let delta;
        if(mode===2){let k=0;while(!r.get(1))check(++k<=30);delta=2**k-1+r.get(k);}
        else delta=mode===0?param:r.get(param);
        tick=uint(tick+delta,length-1);
        if(notes)notes[i]={instrument,key,tick,velocity:100};
    }
}
function readDynamics(r,notes,start,end){
    const mode=r.get(2);
    if(mode===0)return;
    if(mode===1){
        const v=levels[r.get(3)];
        if(notes)for(let i=start;i<end;i++)notes[i].velocity=v;
        return;
    }
    const mask=mode===2?r.get(8):255,dict=mode===2?levels.filter((_,i)=>mask&(1<<i)):levels;
    check(dict.length>=2);const bits=width(dict.length-1);
    for(let i=start;i<end;i++){
        const v=dict[uint(r.get(bits),dict.length-1)];
        if(notes)notes[i].velocity=v;
    }
}
function readPitch(r,notes,start,end){
    const mode=r.get(2);
    if(mode===0)return;
    if(mode===1){
        const c=unzig(uint(r.v(),65535));check(c!==0);
        if(notes)for(let i=start;i<end;i++)notes[i].pitch=c;
        return;
    }
    const k=r.get(4)+1;
    for(let i=start;i<end;i++){
        if(mode===3&&!r.get(1))continue;
        const v=r.get(k);if(mode===3)check(v);
        if(notes&&v)notes[i].pitch=unzig(v);
    }
}
// A few bytes can describe a million simultaneous notes. Validate the entire
// body, including the padding, before allocating any event objects.
function readBody(r,length,tuned,notes){
    const groups=uint(r.v(),16*32768);
    check(groups&&groups*(tuned?31:29)<=r.left);
    let prev=-1,start=0;
    for(let g=0;g<groups;g++){
        const instrument=r.get(4);let key=r.get(7);
        if(key===127){key=unzig(uint(r.v(),32767));check(key<0||key>=127);}
        const id=instrument*32768+key+16384;check(id>prev);prev=id;
        const end=start+r.v()+1;check(end<=LIMIT);
        readTimes(r,notes,start,end,length,instrument,key);
        readDynamics(r,notes,start,end);
        if(tuned)readPitch(r,notes,start,end);
        start=end;
    }
    check(r.left<8&&r.get(r.left)===0,'Trailing data or nonzero padding');
    return start;
}
function readHeader(bytes,keep){
    check(versionOf(bytes)===2);
    const r=new Reader(bytes);r.take(5);const flags=r.get(8);check((flags&240)===128,'Unsupported v2 profile');
    const tempo=r.v()/100,songLength=r.v();check(tempo>0&&songLength>0);
    const s={tempo,songLength,notes:[],loop:null};
    if(flags&1)s.loop={enabled:true,startTick:uint(r.v(),songLength-1),totalLoops:r.v(),songLength};
    const metaStart=r.bits/8;
    if(flags&2){const n=uint(r.v(),MAX_META);check(n);readMeta(s,r.take(n),keep);}
    return {r,flags,s,metaStart};
}
// For a previously validated v2 import, reverse the server's download-time TLV injection.
// Never re-encode the body: valid writers can choose different delta modes or LZ77 tokens.
function stripRights(input){
    const bytes=asBytes(input),keep=new Writer(MAX_META);
    const {r,metaStart}=readHeader(bytes,keep);
    check(r.left>0&&r.left/8<=MAX_BODY+5);
    const header=new Writer(MAX_META+32);
    header.write(bytes.subarray(0,metaStart));
    if(keep.length){header.v(keep.length);header.write(keep.bytes);}
    else header.data[5]&=~2;
    const body=bytes.subarray(r.bits/8),out=new Uint8Array(header.length+body.length);
    out.set(header.bytes);out.set(body,header.length);
    return out;
}
function decodeV2(input){
    let {r,flags,s}=readHeader(asBytes(input));
    const {songLength}=s;
    if(flags&8){
        const size=r.v();r=new Reader(lz77Decode(r.take(r.left/8),size));
    }else check(r.left/8<=MAX_BODY);
    const start=r.bits;
    s.notes=new Array(readBody(r,songLength,flags&4,null));
    r.bits=start;
    readBody(r,songLength,flags&4,s.notes);
    return s;
}
return {encodeV2,decodeV2,stripRights,versionOf,levelOf,lz77Decode};
})();
if(typeof module==='object'&&module&&module.exports)module.exports=CBNDv2;
