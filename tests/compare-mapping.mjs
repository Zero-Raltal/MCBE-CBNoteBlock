// Optional comparison against a pinned local object. No checkout, fetch or external requests.
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import core from '../core.js';
import {midi,twoTracks} from './fixtures.mjs';

const upstream='f53325138474ee8dda9ed09443e1979c0400edf8';
const repo=process.argv[2]||process.cwd();
const html=execFileSync('git',['-C',repo,'show',upstream+':dev.html']);
const root=mkdtempSync(resolve(tmpdir(),'cbnote-mapping-'));
const source=resolve(root,'dev.html');
const inputs=[
    midi(Array.from({length:128},(_,id)=>[0,192,id,0,144,60,95,2,128,60,0]).flat()),
    midi(Array.from({length:128},(_,key)=>[0,153,key,89,2,137,key,0]).flat()),
    midi([0,192,11,0,144,60,90,1,128,60,0]),
    twoTracks()
];
const browser=await chromium.launch(process.env.CHROME_PATH?
    {executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
try{
    writeFileSync(source,html);
    const page=await browser.newPage({offline:true,serviceWorkers:'block'});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(pathToFileURL(source).href+'?notice=false&lang=zh-CN');
    let parsed=0,commands=0,encoded=0;
    for(const [i,input] of inputs.entries()) for(const soundMode of ['multi','similar']) for(const enableSnap of [true,false]){
        const score=core.validateScore(core.parseScore(Uint8Array.from(input).buffer,'midi',{soundMode,enableSnap}));
        const expected=await page.evaluate(({input,soundMode,enableSnap})=>{
            document.querySelector('[name="soundMode"][value="'+soundMode+'"]').checked=true;
            const result=parseMIDI(Uint8Array.from(input).buffer,enableSnap);
            currentNotes=result.notes;
            return {notes:result.notes,tempo:result.tempo,songLength:result.songLength};
        },{input:[...input],soundMode,enableSnap});
        const label=JSON.stringify({i,soundMode,enableSnap});
        const {notes,tempo,songLength}=score;
        assert.deepEqual({notes,tempo,songLength},expected,label);
        parsed++;
        for(const octaveShift of [-2,0,2]) for(const enableVelocity of [false,true]){
            const options={soundMode,octaveShift,enableVelocity,scoreboardName:'long.board-12345'};
            const reference=await page.evaluate(o=>{
                document.getElementById('octaveShift').value=String(o.octaveShift);
                document.getElementById('enableVelocity').checked=o.enableVelocity;
                document.getElementById('scoreboardName').value=o.scoreboardName;
                const bedrock=generateChainCmdsForPlatform('bedrock');
                const java=generateChainCmdsForPlatform('java');
                return {java,bedrock,bytes:[...exportToCBND(structuredClone(bedrock),20)]};
            },options);
            for(const platform of ['bedrock','java']){
                const actual=core.compileScore(notes,{...options,platform});
                const config=JSON.stringify({i,platform,enableSnap,...options});
                assert.deepEqual(actual.chainCmds,reference[platform],config);
                commands++;
                if(platform==='bedrock'){
                    assert.deepEqual([...core.exportToCBND(actual.chainCmds,20)],reference.bytes,config);
                    encoded++;
                }
            }
        }
    }
    assert.deepEqual(errors,[]);
    console.log('f533251 mapping comparison passed',JSON.stringify({parsed,commands,encoded,programs:128,drumKeys:128}));
}finally{
    await browser.close();
    rmSync(root,{recursive:true,force:true});
}
