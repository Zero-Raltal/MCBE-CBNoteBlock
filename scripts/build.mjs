// The editable HTML and its local script tags are the complete build manifest.
import {readFile,writeFile} from 'node:fs/promises';
import {resolve,dirname,relative} from 'node:path';
import {minify as minifyJS} from 'terser';
import {minify as minifyHTML} from 'html-minifier-terser';
import {transform as minifyCSS} from 'lightningcss';
import zopfli from '@gfx/zopfli';
import inflate from 'tiny-inflate';
const flags=new Set(process.argv.slice(2));
if([...flags].some(f=>!['--check','--classic','--studio','--plain'].includes(f))||
    (flags.has('--studio')&&flags.has('--classic'))){
    throw Error('Usage: node scripts/build.mjs [--check] [--plain] [--classic | --studio]');
}
const checking=flags.has('--check');
const sourceCache=new Map();
async function inline(code){
    if(!sourceCache.has(code)){
        // Classic scripts share globals across tags. Only shorten local identifiers.
        const {code:js}=await minifyJS(code,{
            ecma:2020,toplevel:false,mangle:true,
            compress:{passes:5},
            format:{comments:false,inline_script:true}
        });
        if(!js||/<\/script/i.test(js))throw Error('Invalid inline script');
        sourceCache.set(code,'<script>'+js+'</script>');
    }
    return sourceCache.get(code);
}
// 13 or 14 bits per pair. Exclude <, apostrophe and backslash so the bytes
// can be embedded verbatim inside a single-quoted inline script string.
const alphabet=Array.from({length:94},(_,i)=>String.fromCharCode(33+i))
    .filter(c=>!"<'\\".includes(c)).join('');
function encode91(bytes){
    let bits=0,n=0,out='';
    for(const byte of bytes){
        bits|=byte<<n;n+=8;
        if(n>13){
            const width=(bits&8191)>88?13:14;
            const pair=bits&((1<<width)-1);
            out+=alphabet[pair%91]+alphabet[Math.floor(pair/91)];
            bits>>>=width;n-=width;
        }
    }
    if(n)out+=alphabet[bits%91];
    if(n>7||bits>90)out+=alphabet[Math.floor(bits/91)];
    return out;
}
function decode91(text,alphabet){
    const values=new Uint8Array(128),out=new Uint8Array(text.length);
    for(let i=0;i<91;i++)values[alphabet.charCodeAt(i)]=i;
    let bits=0,n=0,pos=0;
    for(let i=0;i<text.length;i+=2){
        const low=values[text.charCodeAt(i)];
        if(i+1===text.length){out[pos++]=bits|(low<<n);break;}
        const pair=low+91*values[text.charCodeAt(i+1)];
        bits|=pair<<n;n+=(pair&8191)>88?13:14;
        while(n>=8){out[pos++]=bits&255;bits>>>=8;n-=8;}
    }
    return out.subarray(0,pos);
}
async function pack(text){
    const raw=Buffer.from(text);
    const bytes=await zopfli.deflateAsync(raw,{numiterations:20,blocksplittingmax:0});
    const encoded=encode91(bytes);
    const restored=inflate(decode91(encoded,alphabet),new Uint8Array(raw.length));
    if(!raw.equals(restored))throw Error('DEFLATE round-trip failed');
    return `'${encoded}',${raw.length}`;
}
// Restore CSS before the first paint; run adjacent scripts synchronously and
// separately at their original location, preserving global scope and strict mode.
async function packPage(html){
    const style=html.match(/<style>([\s\S]*?)<\/style>/);
    const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const group=scripts.map(m=>m[0]).join('');
    if(!style||!group||!html.includes(group)||style.index>scripts[0].index||group.includes('\0')){
        throw Error('Expected a stylesheet followed by adjacent application scripts');
    }
    const entry=import.meta.resolve('tiny-inflate');
    const decoder=await readFile(new URL(entry),'utf8');
    const license=(await readFile(new URL('LICENSE',entry),'utf8')).trim().replace(/\s+/g,' ');
    const css=await pack(style[1]);
    const js=await pack(scripts.map(m=>m[1]).join('\0'));
    const loader=await inline(`const unpackCBNote=(()=>{
        const module={};
        ${decoder}
        const decode=${decode91};
        return (data,length,tag)=>{
            const bytes=module.exports(decode(data,'${alphabet}'),new Uint8Array(length));
            for(const text of new TextDecoder().decode(bytes).split('\\0')){
                const node=document.createElement(tag);
                node.textContent=text;
                document.currentScript.before(node);
            }
        };
    })();unpackCBNote(${css},'style');`);
    return html.replace(style[0],()=>`<!-- tiny-inflate: ${license} -->${loader}`)
        .replace(group,()=>`<script>unpackCBNote(${js},'script')</script>`);
}
async function build(folder){
    const dev=resolve(folder,'dev.html'),release=resolve(folder,'index.html');
    const source=await readFile(dev,'utf8');
    // Preserve the original ASCII signature, including leading/trailing spaces and CRLF.
    const signature=source.match(/^\uFEFF?<!--[\s\S]*?-->\r?\n/)?.[0];
    if(!signature?.includes('@Zero Raltal'))throw Error(`Missing signature in ${dev}`);
    const html=source.slice(signature.length);
    const scripts=/<script(?: src="([^"]+)")?>([\s\S]*?)<\/script>/g;
    const parts=[],sources=new Set();
    let position=0;
    for(const match of html.matchAll(scripts)){
        parts.push(html.slice(position,match.index));
        let code=match[2];
        if(match[1]){
            const path=resolve(dirname(dev),match[1]);
            if(relative(process.cwd(),path).startsWith('..')||!path.endsWith('.js')||code.trim()){
                throw Error('Invalid script source '+match[1]);
            }
            if(sources.has(path))throw Error('Repeated script source '+match[1]);
            sources.add(path);
            code=await readFile(path,'utf8');
        }
        parts.push(await inline(code));
        position=match.index+match[0].length;
    }
    const inlined=parts.join('')+html.slice(position);
    const compact=await minifyHTML(inlined,{
        collapseWhitespace:true,collapseBooleanAttributes:true,
        removeAttributeQuotes:true,removeRedundantAttributes:true,
        removeComments:true,removeOptionalTags:true,useShortDoctype:true,
        caseSensitive:true,keepClosingSlash:true,
        minifyJS:false,
        minifyCSS:async(css,type)=>{
            if(type==='inline'||type==='media')return css;
            const result=minifyCSS({filename:dev,code:Buffer.from(css),minify:true});
            if(result.warnings.length)throw Error(result.warnings[0].message);
            return result.code.toString();
        }
    });
    if(!position||/<script\b[^>]+\bsrc\s*=/i.test(compact))throw Error('Expected self-contained scripts');
    const out=Buffer.from(signature+(flags.has('--plain')?compact:await packPage(compact)));
    if(!checking)await writeFile(release,out);
    const saved=await readFile(release);
    if(!saved.subarray(0,Buffer.byteLength(signature)).equals(Buffer.from(signature))){
        throw Error(`Signature differs from ${dev}`);
    }
    if(!saved.equals(out))throw Error(relative(process.cwd(),release)+' is out of date');
    console.log(`${relative(process.cwd(),release)}: ${out.length} bytes`);
}
if(!flags.has('--classic'))await build('.');
if(!flags.has('--studio'))await build('classic');
