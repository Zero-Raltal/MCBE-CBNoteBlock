// 两个独立离线页面使用同一个 Chrome。先测未缓存的布局，再选导出格式。
// 两轮交换一次先后顺序，最后才安装探针，避免预热不均和探针对耗时的干扰。
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { startBrowser, probe, upload } from './browser.mjs';
import { pulses } from './fixtures.mjs';

const warmup=30, repetitions=60;

function summarize(samples) {
    samples.sort((a,b)=>a-b);
    const m=samples.length/2;
    return {
        median:+((samples[m-1]+samples[m])/2).toFixed(2),
        p95:+samples[Math.ceil(samples.length*0.95)-1].toFixed(2)
    };
}

async function prepare(page,size) {
    await page.check('[name=targetPlatform][value=java]');
    await upload(page,pulses(size));
    await page.evaluate(()=>{
        window.changeControl=(id,value)=>{
            const input=document.getElementById(id);
            input.value=value;
            const event=new Event('change',{bubbles:true});
            const start=performance.now();
            input.dispatchEvent(event);
            return performance.now()-start;
        };
    });
}

async function samplePair(pages,action) {
    const samples=[[],[]];
    for(let i=0;i<warmup+repetitions;i++){
        for(const side of (i%4<2?[0,1]:[1,0])){
            const elapsed=await pages[side].evaluate(async ({action,second})=>{
                await new Promise(requestAnimationFrame);
                if(action==='lang')return changeControl('langSelect',second?'en':'zh-CN');
                if(action==='name')return changeControl('scoreboardName',second?'abcdefghijklmnop':'abcdefghijklmno');
                const style=action==='layout-nbs'?'nbs':'default';
                const options={style,msPerTick:50,rowSpan:64,notesPerRow:20,signText:'Fixed sign'};
                const start=performance.now();
                const layout=buildRedstoneLayout(currentNotes,options);
                const elapsed=performance.now()-start;
                if(layout.blocks.length!==(style==='nbs'?(second?14964:14972):6694))throw Error('布局方块数不符');
                return elapsed;
            },{action,second:i%2===1});
            if(i>=warmup)samples[side].push(elapsed);
        }
    }
    return samples.map(summarize);
}

async function countCalls(page,file) {
    await page.evaluate(()=>changeControl('scoreboardName','t'));
    await probe(page,file);
    return page.evaluate(()=>{
        resetCalls();
        changeControl('langSelect','zh-CN');
        const lang={...calls};
        changeControl('scoreboardName','abcdefghijklmnop');
        resetCalls();
        changeControl('scoreboardName','abcdefghijklmno');
        return {lang,name:calls};
    });
}

async function measure(session,file,size) {
    // 历史页使用原版控件。当前工作区的同类入口位于 classic/。
    const pages=[await session.page(file),await session.page(resolve('classic',file))];
    try {
        for(const page of pages)await prepare(page,size);
        const results={};
        if(file==='dev.html'&&size===800){
            // 旧发布页内联了布局函数，只在两个开发页独立测它。
            for(const action of ['layout-default','layout-nbs'])results[action]=await samplePair(pages,action);
        }
        for(const page of pages){
            await page.click('[data-wiz=rs]');
            await page.click('#wizL2 [data-wiz=java]');
            await page.click('#wizL3Java [data-wiz=structure]');
        }
        for(const action of ['lang','name'])results[action]=await samplePair(pages,action);
        for(const [side,page] of pages.entries()){
            const counts=await countCalls(page,file);
            assert.deepEqual(page.errors,[]);
            for(const [action,pair] of Object.entries(results)){
                const row={revision:side===0?'cdf6e77':'工作区',file,size,action,...pair[side],...counts[action]};
                // 旧发布页已将两个函数内联，不把缺失的测量报成 0。
                if(side===0&&file==='index.html'){delete row.indexes;delete row.waterfall;}
                console.log(JSON.stringify(row));
            }
        }
    } finally {
        for(const page of pages)await page.close();
    }
}

console.log('同步 change 事件或单次布局计算耗时（ms），每页预热',warmup,'次，采样',repetitions,'次。计数为单次操作。');
const session=await startBrowser(true);
try {
    for(const file of ['dev.html','index.html'])for(const size of [400,800])await measure(session,file,size);
} finally {
    await session.close();
}
