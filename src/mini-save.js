// Mini World PC 0.44.2. Standalone worlds only; no player, template or script input.
// Standard little-endian FlatBuffers; region records use raw LZMA1 with a declared decoded length.
// Section axis reference: https://github.com/FeiCat-Henry/Mini2Mc-Legend/blob/91f63509e2544275d546e3ba1d9d9e127b6ba8d4/tools/r_reader.py
var MiniWorldSave=(()=>{
    'use strict';
    const circuit=typeof MiniWorldCircuit!=='undefined'?MiniWorldCircuit:require('./mini-circuit.js');
    const enc=new TextEncoder();
    function fail(code){throw Object.assign(new RangeError(code),{code});}
    const view=a=>new DataView(a.buffer,a.byteOffset,a.byteLength);
    const put32=(a,p,n)=>view(a).setUint32(p,n,true);
    const put16=(a,p,n)=>view(a).setUint16(p,n,true);
    const put64=(a,p,n)=>view(a).setBigUint64(p,BigInt(n),true);
    function table(a,pos,vt,width,fields){
        put32(a,pos,pos-vt);put16(a,vt,fields.length*2+4);put16(a,vt+2,width);
        fields.forEach((off,i)=>put16(a,vt+4+i*2,off));
    }
    // LZMA1, lc=3, lp=0, pb=2, 16 KiB dictionary, known size and no end marker.
    // Bound match distances to the declared 16 KiB dictionary, also for multi-section chunks.
    function compress(input){
        const prob=new Uint16Array(8192).fill(1024),out=[0x5d,0,64,0,0];
        let range=0xffffffff,low=0,cache=0,pending=1;
        function shift(){
            const carry=low>=4294967296?1:0,lo=low>>>0;
            if(lo<0xff000000||carry){
                out.push((cache+carry)&255);
                while(--pending)out.push((255+carry)&255);
                cache=lo>>>24;
            }
            pending++;low=(lo&0xffffff)*256;
        }
        function bit(i,one){
            const p=prob[i],bound=(range>>>11)*p;
            if(one){low+=bound;range-=bound;prob[i]=p-(p>>>5);}
            else{range=bound;prob[i]=p+((2048-p)>>>5);}
            if(range<0x1000000){range*=256;shift();}
        }
        function tree(base,n,val,reverse=false){
            let node=1;
            for(let j=0;j<n;j++){
                const one=(val>>>(reverse?j:n-1-j))&1;
                bit(base+node,one);node=node*2+one;
            }
        }
        function length(base,n,ps){
            n-=2;bit(base,n>=8);
            if(n<8)return tree(base+2+ps*8,3,n);
            bit(base+1,n>=16);
            if(n<16)tree(base+34+ps*8,3,n-8);else tree(base+66,8,n-16);
        }
        function distance(d,n){
            const k=31-Math.clz32(d),slot=d<4?d:k*2+((d>>>(k-1))&1);
            tree(1024+Math.min(n-2,3)*64,6,slot);
            if(slot<4)return;
            const extra=(slot>>>1)-1,base=(2+(slot&1))<<extra,rest=d-base;
            if(slot<14)tree(1280+base-slot-1,extra,rest,true);
            else{
                for(let j=extra-1;j>=4;j--){
                    range>>>=1;if((rest>>>j)&1)low+=range;
                    if(range<0x1000000){range*=256;shift();}
                }
                tree(1410,4,rest,true);
            }
        }
        const last=new Int32Array(3*65536).fill(-1),chain=new Int32Array(3*input.length).fill(-1);
        for(let j=0;j+1<input.length;j++){
            let h=input[j];
            for(let k=0;k<3&&j+k+1<input.length;k++){
                h=(h*257+input[j+k+1])&65535;
                const slot=k*65536+h;chain[3*j+k]=last[slot];last[slot]=j;
            }
        }
        const rep=[1,1,1,1];let state=0;
        function match(i){
            const cap=Math.min(273,input.length-i);
            let rn=0,r=0,len=0,dist=0;
            for(let j=0;j<4;j++){
                const p=i-rep[j];if(p<0)continue;
                let k=0;while(k<cap&&input[i+k]===input[p+k])k++;
                if(k>rn){rn=k;r=j;}if(k>=128)break;
            }
            if(rn<128&&cap>=4){
                for(let h=0;h<3&&len<128&&len<cap;h++){
                    for(let p=chain[i*3+h],depth=h===2?8:1;p>=0&&i-p<=16384&&depth-->0;p=chain[p*3+h]){
                        let k=0;while(k<cap&&input[i+k]===input[p+k])k++;
                        if(k>len&&k>=2){len=k;dist=i-p;}if(k>=128||k===cap)break;
                    }
                }
            }
            if(rn>=2&&(rn+1>=len||(rn+2>=len&&dist>512)||(rn+3>=len&&dist>32768)))return [rn,r,rep[r]];
            if(len>=3||(len===2&&dist<=128))return [len,-1,dist];
            return [1,-1,0]; // Fast encoder uses literals for isolated bytes.
        }
        for(let i=0;i<input.length;){
            const ps=i&3,s=state*4+ps;
            let [n,r,d]=match(i);
            if(r<0&&n>=2&&n<128&&i+n<input.length){
                const [nn,rr,dd]=match(i+1);
                if(nn>n+1||(nn===n+1&&dd<=d*128)||(nn>=n&&dd*128<d)||(rr>=0&&nn>=2&&nn+1>=n)){
                    n=1;r=-1;
                }
            }
            if(n===1&&r<0){
                bit(s,0);
                const base=1536+((input[i-1]||0)>>>5)*768;
                let node=1,same=state>=7;
                for(let k=7;k>=0;k--){
                    const v=(input[i]>>>k)&1,m=(input[i-rep[0]]>>>k)&1;
                    bit(base+node+(same?(m+1)*256:0),v);node=node*2+v;same=same&&m===v;
                }
                state=state<4?0:state<10?state-3:state-6;
            }else{
                bit(s,1);bit(48+state,r>=0);
                if(r>=0){
                    bit(60+state,r!==0);
                    if(!r)bit(96+s,n!==1);
                    else{
                        bit(72+state,r!==1);if(r>=2)bit(84+state,r===3);
                        rep.unshift(rep.splice(r,1)[0]);
                    }
                    if(n>1)length(512,n,ps);
                    state=state<7?(n===1?9:8):11;
                }else{
                    length(160,n,ps);distance(d-1,n);rep.pop();rep.unshift(d);state=state<7?7:10;
                }
            }
            i+=n;
        }
        for(let i=0;i<5;i++)shift();
        return Uint8Array.from(out);
    }
    function flatChunk(){
        const b=new Uint8Array(12688);
        put32(b,0,36);table(b,36,6,44,[8,12,16,20,24,28,0,7,0,0,0,40,0]);
        b[43]=1;put32(b,44,12428-44);put32(b,48,92-48);put32(b,52,88-52);
        put32(b,56,84-56);put32(b,60,80-60);put32(b,68,-1);put32(b,76,11266);
        put32(b,92,1);put32(b,96,24);table(b,120,102,12,[0,4,8,0,0,0,0]);
        put32(b,124,4232-124);put32(b,128,4);put32(b,132,4096);put32(b,4232,4096);
        put32(b,12428,256);b.fill(1,12432);b.fill(15,136+7*256,136+4096);
        const levels=[1,104,104,104,101,101,100],v=view(b);
        for(let i=0;i<7*256;i++)v.setUint16(4236+i*2,levels[i>>>8],true);
        return b;
    }
    // Match native section tables: index byte (omitted for section zero), 4096
    // lights and 4096 uint16 block states. This is still a single terrain chunk.
    function packChunk(cells,flat){
        const top=cells.reduce((h,c)=>Math.max(h,c[1]>>>4),0);
        if(top>255)fail('miniLengthError');
        const b=top?new Uint8Array(12688+top*12336):flat.slice();
        const offsets=[];
        if(top){
            b.set(flat.subarray(0,96));put32(b,92,top+1);
            let p=100+4*top;
            for(let i=top;i>0;i--){
                const q=p+20;put32(b,96+4*i,q-96-4*i);table(b,q,q-18,16,[7,8,12,0,0,0,0]);b[q+7]=i;
                put32(b,q+8,4108);put32(b,q+12,4);put32(b,q+16,4096);put32(b,q+4116,4096);
                b.fill(15,q+20,q+4116);offsets[i]=q+20;p+=12332;
            }
            const shift=p-100;
            b.set(flat.subarray(100),p);put32(b,44,12428+shift-44);put32(b,96,24+shift);offsets[0]=136+shift;
        }else offsets[0]=136;
        const v=view(b);
        for(const [x,y,z,id,data] of cells){
            const pos=offsets[y>>>4],i=((y&15)<<8)|((z&15)<<4)|(x&15),address=pos+4100+i*2;
            if(y>=7&&v.getUint16(address,true))fail('miniLengthError');
            v.setUint16(address,id|(data<<12),true);b[pos+i]=id===706?14:id===716||id===702?15:0;
        }
        return b;
    }
    function clean(value){return String(value??'').replace(/[\s\x00-\x1f\x7f-\x9f\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/gu,' ').trim();}
    function clip(value,n){return Array.from(value).slice(0,n).join('');}
    const mapName=title=>clip(clean(title)||'Music',12);
    function mapInfo(score,title,options){
        const name=clean(score.songName)||clean(title)||'Music';
        const rights=options.exportRights||{},licenseType=score.licenseType||rights.licenseType;
        const zh=String(options.lang||'zh-CN').startsWith('zh');
        const license=['','CC0','CC BY','CC BY-SA','CC BY-ND','CC BY-NC','CC BY-NC-SA','CC BY-NC-ND',zh?'仅限个人学习':'Personal study only'][licenseType];
        const link=clean(score.licenseURL||rights.licenseURL);
        const terms=license||(link?(zh?'自定义许可':'Custom license'):(zh?'许可未注明':'Unspecified'));
        const time=Math.max(0,Math.round(score.songLength*score.timePerTick/1000));
        const duration=Math.floor(time/60)+':'+String(time%60).padStart(2,'0');
        const description=`${terms} ${duration.padStart(5,'0')} ${score.songLength}ticks ${score.notes.length}notes`;
        return {title:mapName(name),description,duration};
    }
    function descriptor(id,title,seconds,description){
        const d=new Uint8Array(352+enc.encode(description).length);put32(d,0,96);
        table(d,96,6,68,[56,5,8,12,16,0,20,0,0,0,0,0,24,28,6,0,32,0,36,0,0,0,0,40,0,0,0,0,0,44,48,0,0,7,0,0,0,0,52,0,0,0,0]);
        d[101]=4;d[102]=2;put32(d,108,seconds);put32(d,112,seconds);put32(d,120,1);
        put32(d,136,0x8000ff);put64(d,152,id);
        let end=164;
        function string(slot,value){
            const b=enc.encode(value);put32(d,slot,end-slot);put32(d,end,b.length);d.set(b,end+4);
            end+=(b.length+8)&~3;
        }
        const uid=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
        string(104,title);string(116,description);
        string(124,'CBNote By ZeroRaltal');string(128,'0.44.2');string(132,'');
        string(140,uid);string(148,'');
        return d.slice(0,(end+7)&~7);
    }
    function globals(){
        // PC 0.44.2: wglobal[11] -> settings[1] -> vector of game-rule tables.
        // These are direct numeric values, not indices into the settings menu.
        const hour=12,rules=[[1,hour],[2,1],[26,0]]; // CURTIME, TIMELOCKED, MOBGEN
        const ruleStart=1424;
        const a=new Uint8Array(ruleStart+4+rules.length*(4+24));put32(a,0,64);
        table(a,64,4,112,[4,96,0,0,0,8,12,24,0,36,48,52,56,60,104,64,68,72,0,76,80,84,88,92,0,0,0,0]);
        for(const [p,q] of [[68,220],[112,228],[116,364],[128,260],[132,232],[136,176],[140,180],[144,236],[148,244],[156,240],[224,1392]])put32(a,p,q-p);
        // New-world time, origin on the flat surface, default dimension and empty player lists.
        put32(a,72,1);put32(a,80,6);put32(a,92,-1);put32(a,104,-1);
        // The sky clock starts at 06:00. Leave the simulation counter at 72 running.
        put32(a,120,(hour-6)*1000);put32(a,124,11266);put32(a,160,3);put32(a,164,1);
        put32(a,168,0x942de6ba);put32(a,172,64);put32(a,180,3);
        for(const p of [188,200,212])put32(a,p,-1);
        put32(a,220,1);table(a,260,248,36,[4,8,20,32]);put32(a,264,32);
        const v=view(a);v.setFloat32(292,75,true);put32(a,296,16);a[307]=1;
        table(a,364,318,92,[0,4,8,0,0,12,16,28,40,44,48,52,56,60,64,68,72,76,80,84,88]);
        put32(a,384,-1);put32(a,396,-1);
        for(const [p,q] of [[368,ruleStart],[372,456],[376,1328],[404,1332],[408,1336],[412,460],[416,1304],[420,1344],[424,1308],[428,1348],[432,1312],[436,1352],[440,1316],[444,1356],[448,1360],[452,1320]])put32(a,p,q-p);
        put32(a,460,70);
        for(let i=0;i<70;i++)v.setFloat32(468+i*12,17,true);
        table(a,1392,1366,28,[0,4,0,0,16,20,0,0,24,0,0]);
        put32(a,1400,-1);put32(a,1408,150000);put32(a,1412,150000);put32(a,1416,4);
        put32(a,ruleStart,rules.length);
        rules.forEach(([id,value],i)=>{
            const ref=ruleStart+4+i*4,pos=ruleStart+4+rules.length*4+i*24+12;
            put32(a,ref,pos-ref);
            table(a,pos,pos-10,12,[4,0,8]); // ushort id, no preset, float value
            put16(a,pos+4,id);v.setFloat32(pos+8,value,true);
        });
        return a;
    }
    function defaultFiles(){
        const files=new Map(),size=new Uint8Array(4);
        files.set('wsize.fb',size);files.set('wterrtype.fb',new Uint8Array(4));files.set('wglobal.fb',globals());
        const tool=new Uint8Array(36);put32(tool,0,16);table(tool,16,4,16,[4,8,0,12]);
        put32(tool,20,1);put32(tool,24,8);put32(tool,28,2);files.set('objlibs/livingtool.fb',tool);
        for(const custom of [true,false]){
            const a=new Uint8Array(custom?24:104);put32(a,0,12);table(a,12,6,8,[4]);put32(a,16,4);
            if(!custom){
                put32(a,20,1);put32(a,24,20);table(a,44,28,28,[4,8,12,16,20,24]);
                put32(a,48,44);for(let j=52;j<=68;j+=4)put32(a,j,20);
                put32(a,92,7);a.set(enc.encode('default'),96);
            }
            files.set('custommodel/'+(custom?'customitems':'manifest')+'.mf',a);
        }
        const alloc={};for(const k of ['actor','biome','block','crafting','furnace','item','npcplot','npctask','status']){
            alloc[k+'id_allocated']=0;alloc[k+'ids']=[];
        }
        const uuid='2b96d66d-509b-475b-96fe-7fc131bc2b90';
        files.set('mods/allocatedidid.json',enc.encode(JSON.stringify(alloc)));
        files.set(`mods/mapdefault_0.1_${uuid}/pack_manifest.json`,enc.encode(JSON.stringify({api_version:'0.14.0',author:'miniworld',authoruin:1,description:'Default',name:'Default',open_edit:true,pack_version:'0.1',restart_required:false,standalone:false,uuid})));
        return files;
    }
    function world(score,title,options={}){
        const layout=circuit.saveLayout(score,options),seconds=Math.floor(Date.now()/1000);
        const files=defaultFiles(),changes=new Map(),flat=flatChunk(),compressedFlat=compress(flat);
        function sector(cx,cz){
            const path=`m0/x${cx>>5}z${cz>>5}.r`,slot=(cx&31)+32*(cz&31);
            if(!changes.has(path))changes.set(path,new Map());
            const region=changes.get(path);if(!region.has(slot))region.set(slot,[]);
            return region.get(slot);
        }
        for(let cx=-5;cx<5;cx++)for(let cz=-4;cz<=4;cz++)sector(cx,cz);
        function cell(x,y,z,id,data=0){sector(x>>4,z>>4).push([x,y,z,id,data]);}
        cell(0,9,2,716,3);cell(0,9,3,104);
        for(const [advance,height,x,id,data] of layout.cells){
            const z=advance+3;
            if(height===1&&id>=690&&id<=692)cell(x,6,z,101);
            cell(x,6+height,z,id,data);
        }
        for(const [path,slots] of changes){
            const records=[];let length=8192;
            for(const [slot,cells] of slots){
                const chunk=cells.length?packChunk(cells,flat):flat;
                const payload=chunk===flat?compressedFlat:compress(chunk),pages=Math.ceil((payload.length+8)/4096);
                if(pages>255||length/4096>0xffffff)fail('miniLengthError');
                records.push({slot,payload,off:length,pages,rawSize:chunk.length});length+=4096*pages;
            }
            const b=new Uint8Array(length);
            for(const {slot,payload,off,pages,rawSize} of records){
                put32(b,slot*4,pages*0x1000000+off/4096);put32(b,4096+slot*4,seconds);
                put32(b,off,payload.length);put32(b,off+4,0x20000000+rawSize);b.set(payload,off+8);
            }
            files.set(path,b);
        }
        const id=(BigInt(16384+crypto.getRandomValues(new Uint16Array(1))[0]%16384)<<32n)|1n;
        const info=mapInfo(score,title,options);
        files.set('wdesc.fb',descriptor(id,info.title,seconds,info.description));
        return {root:'w'+id,files,layout,x:0,z:0,standalone:true,info};
    }
    // RFC 1321 MD5 of the exact encoded PNG. Used only for the legacy thumbnail
    // cache key, not authentication. Web Crypto does not expose this file checksum.
    function pngDigest(bytes){
        const padded=new Uint8Array(Math.ceil((bytes.length+9)/64)*64),words=view(padded);
        padded.set(bytes);padded[bytes.length]=128;put64(padded,padded.length-8,8*bytes.length);
        const h=new Uint32Array([0x67452301,0xefcdab89,0x98badcfe,0x10325476]);
        const shift=[7,12,17,22,5,9,14,20,4,11,16,23,6,10,15,21];
        const constants=Uint32Array.from({length:64},(_,i)=>Math.abs(Math.sin(i+1))*4294967296);
        for(let p=0;p<padded.length;p+=64){
            let [a,b,c,d]=h;
            for(let i=0;i<64;i++){
                const round=i>>>4,r=shift[4*round+(i&3)];
                const f=round===0?(b&c)|(~b&d):round===1?(b&d)|(c&~d):round===2?b^c^d:c^(b|~d);
                const k=(round===0?i:round===1?5*i+1:round===2?3*i+5:7*i)&15;
                const v=(a+f+constants[i]+words.getUint32(p+4*k,true))|0;
                const next=(b+((v<<r)|(v>>>(32-r))))|0;
                a=d;d=c;c=b;b=next;
            }
            h[0]+=a;h[1]+=b;h[2]+=c;h[3]+=d;
        }
        const out=new Uint8Array(16);h.forEach((n,i)=>put32(out,i*4,n));
        return Array.from(out,n=>n.toString(16).padStart(2,'0')).join('');
    }
    function coverIndex(png){
        const digest=pngDigest(png);let factor=10613,acc=0,value=0;
        for(let i=3;i<12;i++){
            value=acc*factor+digest.charCodeAt(i);
            acc=value%47737;factor=factor*1997%49891;
        }
        return value;
    }
    async function drawCover(files,layout,info){
        const count=new Set(layout.notes.map(n=>n.top*16+n.data)).size;
        // The same paper/ink theme, title rule and credits as the MC world icon,
        // with larger labels so they remain legible after the 256 px downsample.
        const canvas=document.createElement('canvas');canvas.width=768;canvas.height=432;
        const c=canvas.getContext('2d',{alpha:false}),css=getComputedStyle(document.documentElement);
        const ink=css.getPropertyValue('--ink').trim()||'#263747',accent=css.getPropertyValue('--accent').trim()||'#0081ab';
        const mono=css.getPropertyValue('--font-mono').trim()||'monospace';
        c.scale(3,3);c.fillStyle=css.getPropertyValue('--paper').trim()||'#f2f6f9';c.fillRect(0,0,256,144);
        c.strokeStyle=ink;c.globalAlpha=.32;c.lineWidth=.65;c.strokeRect(7.5,7.5,241,129);c.globalAlpha=1;
        c.fillStyle=accent;c.fillRect(18,22,12,1.6);c.fillRect(226,129,12,1.6);
        c.fillStyle=ink;c.textBaseline='middle';c.font='600 7px '+mono;
        c.fillText('MINI WORLD  /  CB NOTEBLOCK',35,23);
        let size=20;c.font='700 '+size+'px '+mono;
        while(size>11&&c.measureText(info.title).width>220)c.font='700 '+(--size)+'px '+mono;
        c.fillText(info.title,18,59,220);c.globalAlpha=.23;c.fillRect(18,82,220,.7);c.globalAlpha=1;
        c.font='8px '+mono;c.fillText(t('7273',{d:info.duration}),18,95,140);c.fillText(t('002b',{n:count}),18,108,140);
        c.textAlign='right';c.font='600 7px '+mono;c.fillText('@ZeroRaltal',238,122);
        const small=document.createElement('canvas');small.width=256;small.height=144;
        const ctx=small.getContext('2d',{alpha:false});ctx.imageSmoothingQuality='high';ctx.drawImage(canvas,0,0,256,144);
        try{await encodeMiniCover(files,small);}catch{fail('miniCoverError');}
        const number=coverIndex(files.get('thumb.png_'));
        put32(files.get('wsize.fb'),0,number);put32(files.get('wglobal.fb'),152,number);
    }
    async function encodeMiniCover(files,small){
        const {width:w,height:h}=small,rgba=small.getContext('2d').getImageData(0,0,w,h).data;
        // The cover is opaque. Keep exact colors when possible; otherwise split the
        // highest-error box at its weighted mean along the widest variance axis.
        const colors=new Map(),pixels=new Uint32Array(w*h);
        for(let i=0;i<pixels.length;i++){
            const p=i*4,r=rgba[p],g=rgba[p+1],b=rgba[p+2],key=(r<<16)|(g<<8)|b;
            pixels[i]=key;
            let c=colors.get(key);
            if(!c){c={rgb:[r,g,b],count:0,index:0};colors.set(key,c);}
            c.count++;
        }
        const weights=[3,6,2];
        function box(list){
            const mean=[0,0,0],variance=[0,0,0];let n=0;
            for(const c of list){
                n+=c.count;
                for(let k=0;k<3;k++)mean[k]+=c.rgb[k]*c.count;
            }
            for(let k=0;k<3;k++)mean[k]/=n;
            for(const c of list)for(let k=0;k<3;k++)variance[k]+=weights[k]*c.count*(c.rgb[k]-mean[k])**2;
            const error=Math.max(...variance);
            return {list,mean,error,axis:variance.indexOf(error)};
        }
        const all=[...colors.values()];let palette;
        if(all.length<=48){
            palette=all.map((c,i)=>{c.index=i;return c.rgb;});
        }else{
            const boxes=[box(all)];
            while(boxes.length<48){
                let best=0;
                for(let i=1;i<boxes.length;i++)if(boxes[i].error>boxes[best].error)best=i;
                const {list,mean,axis}=boxes[best],lo=[],hi=[];
                for(const c of list)(c.rgb[axis]<mean[axis]?lo:hi).push(c);
                boxes[best]=box(lo);boxes.push(box(hi));
            }
            palette=boxes.map(b=>b.mean.map(Math.round));
            // Reassign by nearest palette entry, not by the hard box boundaries.
            for(const c of all){
                const [r,g,b]=c.rgb;let best=Infinity;
                for(let i=0;i<palette.length;i++){
                    const q=palette[i],d=3*(r-q[0])**2+6*(g-q[1])**2+2*(b-q[2])**2;
                    if(d<best){best=d;c.index=i;if(!d)break;}
                }
            }
        }
        const rows=new Uint8Array((w+1)*h); // filter byte 0 before each row
        for(let y=0;y<h;y++)for(let x=0;x<w;x++)rows[y*(w+1)+1+x]=colors.get(pixels[y*w+x]).index;
        const stream=new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate'));
        const compressed=new Uint8Array(await new Response(stream).arrayBuffer());
        const text=new TextEncoder();
        function chunk(name,data){
            const bytes=new Uint8Array(data.length+12),v=new DataView(bytes.buffer);
            v.setUint32(0,data.length);bytes.set(text.encode(name),4);bytes.set(data,8);
            let crc=0xffffffff;
            for(let i=4;i<bytes.length-4;i++){
                crc^=bytes[i];
                for(let j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
            }
            v.setUint32(bytes.length-4,~crc);return bytes;
        }
        const header=new Uint8Array(13),ihdr=new DataView(header.buffer);
        ihdr.setUint32(0,w);ihdr.setUint32(4,h);header[8]=8;header[9]=3;
        const png=new Blob([Uint8Array.of(137,80,78,71,13,10,26,10),chunk('IHDR',header),
            chunk('PLTE',Uint8Array.from(palette.flat())),chunk('IDAT',compressed),chunk('IEND',new Uint8Array())]);
        files.set('thumb.png_',new Uint8Array(await png.arrayBuffer()));

        // Canvas may return PNG, null or throw if WebP encoding isn't supported.
        // Only wrap a real lossy key frame; do not relabel VP8L or retain metadata.
        let src;
        try{
            const blob=await new Promise(resolve=>small.toBlob(resolve,'image/webp',.76));
            if(blob?.type!=='image/webp')return;
            src=new Uint8Array(await blob.arrayBuffer());
        }catch{return;}
        const riff=new DataView(src.buffer),tag=p=>String.fromCharCode(...src.subarray(p,p+4));
        if(src.length<12||tag(0)!=='RIFF'||tag(8)!=='WEBP')return;
        const end=8+riff.getUint32(4,true);
        if(end>src.length)return;
        for(let p=12;p+8<=end;){
            const size=riff.getUint32(p+4,true),start=p+8,next=start+size+(size&1);
            if(next>end)return;
            if(tag(p)==='VP8 '){
                if(size<10||(src[start]&1)||src[start+3]!==0x9d||src[start+4]!==1||src[start+5]!==0x2a||
                    (riff.getUint16(start+6,true)&0x3fff)!==w||(riff.getUint16(start+8,true)&0x3fff)!==h)return;
                const out=new Uint8Array(12+next-p);
                out.set(src.subarray(0,12));new DataView(out.buffer).setUint32(4,out.length-8,true);
                out.set(src.subarray(p,next),12);files.set('thumb.webp_',out);return;
            }
            p=next;
        }
    }

    async function build(score,title,options={}){
        const {root,files,layout,info}=world(score,title,options);
        await drawCover(files,layout,info);
        const zip=new McwZipBuilder(),pack=[...files.keys()].find(p=>p.endsWith('/pack_manifest.json')).split('/')[1];
        const dirs=new Set(['','m0/','m1/','roles/','ss/','mods/','objlibs/','custommodel/','custommodel/actormodelmf/',
            'custommodel/fully/','custommodel/fully/packing/','transfer/','cspermit/']);
        for(const sub of ['','behavior/','resource/',...['actor','biome','block','crafting','furnace','item','ore','plot','receipe','shop','task'].map(s=>'behavior/'+s+'/'),
            ...['models','shader','sounds','textures','textures/block','textures/entity'].map(s=>'resource/'+s+'/')])dirs.add(`mods/${pack}/${sub}`);
        for(const dir of ['ss/trigger/','ss/trigger/game_type_1/','ss/trigger/game_type_2/','ss/vardata/'])dirs.add(dir);
        for(const dir of dirs)await zip.addFile(root+'/'+dir,new Uint8Array(0));
        for(const [path,data] of files)await zip.addFile(root+'/'+path,data,true);
        return {body:zip.build(),mime:'application/zip',root};
    }
    return {world,build,plan:circuit.saveLayout};
})();
if(typeof module==='object'&&module&&module.exports)module.exports=MiniWorldSave;
