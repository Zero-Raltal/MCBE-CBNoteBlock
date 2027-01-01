// 投稿只发到离线页中的 fetch 替身，核对请求次数、查询参数、请求头和原始字节。
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import codec from '../src/cbnd-v2.js';
import { startBrowser, upload } from './browser.mjs';
import { pulses, nbs } from './fixtures.mjs';

let browser;
before(async()=>{browser=await startBrowser();});
after(async()=>{await browser?.close();});

async function setup(page){
    await upload(page,pulses(6),'A.mix.mid');
    await page.evaluate(()=>{
        apiOnline=true;
        apiRightsLoaded=true;
        window.el=id=>document.getElementById(id);
        window.fields=()=>['apiUploadName','apiUploadSourceType','apiUploadLicenseType','apiUploadSource']
            .map(id=>el(id).value);
        window.draft=()=>{
            el('apiUploadSourceType').value='2';
            el('apiUploadSourceType').dispatchEvent(new Event('change'));
            el('apiUploadLicenseType').value='3';
            el('apiUploadSource').value='credit + 原作';
        };
        window.statusText=()=>el('apiUploadStatus').textContent;
        window.busy=()=>el('apiUploadBtn').disabled;
        window.requests=[];
        window.okCheck=()=>Response.json({ok:true,exists:false});
        window.okPost=()=>Response.json({ok:true,status:'pending',name:'A.mix',id:7});
        window.checkResponse=okCheck;
        window.postResponse=okPost;
        window.fetch=async(url,options)=>{
            const u=new URL(url);
            const request={path:u.pathname,params:Object.fromEntries(u.searchParams),
                method:options.method||'GET',headers:options.headers,bytes:options.body?[...options.body]:null};
            requests.push(request);
            if(request.path==='/api/upload/check')return checkResponse(options.signal);
            if(request.path==='/api/upload'&&request.method==='POST')return postResponse(options.signal);
            throw Error('Unexpected request '+u.pathname);
        };
        draft();
    });
}

const original=['Title-A','2','3','credit-A'];
const edited=['Title-A','4','6','credit-B'];

// 真正点击原版按钮。仅挂起网络响应，让测试能在预检或 POST 期间编辑可见控件。
async function startSubmission(page,holdCheck=false){
    await page.evaluate(holdCheck=>{
        apiOnline=true;
        apiRightsLoaded=true;
        apiUpdateUploadBox();
        window.refreshes=[];
        const render=window.apiRenderPage;
        window.apiRenderPage=async n=>{refreshes.push(n);return render(n);};
        if(holdCheck)window.checkResponse=()=>new Promise(resolve=>{window.releaseCheck=()=>resolve(okCheck());});
        window.postResponse=()=>new Promise(resolve=>{window.releasePost=resolve;});
    },holdCheck);
    await page.fill('#apiUploadName',original[0]);
    await page.selectOption('#apiUploadSourceType',original[1]);
    await page.selectOption('#apiUploadLicenseType',original[2]);
    await page.fill('#apiUploadSource',original[3]);
    const bytes=await page.evaluate(()=>[...apiBuildCBNDBytes()]);
    await page.click('#apiUploadBtn');
    await page.waitForFunction(hold=>hold?!!window.releaseCheck:!!window.releasePost,holdCheck);
    assert.equal(await page.isDisabled('#apiUploadBtn'),true);
    for(const id of ['apiUploadName','apiUploadSourceType','apiUploadLicenseType','apiUploadSource']){
        assert.equal(await page.isEditable('#'+id),true,id);
    }
    return bytes;
}

async function editSubmission(page,[name,sourceType,licenseType,source]){
    if(name!==original[0])await page.fill('#apiUploadName',name);
    if(sourceType!==original[1])await page.selectOption('#apiUploadSourceType',sourceType);
    if(licenseType!==original[2])await page.selectOption('#apiUploadLicenseType',licenseType);
    if(source!==original[3])await page.fill('#apiUploadSource',source);
}

function verifySubmission(requests,[title,sourceType,licenseType,source],bytes){
    assert.deepEqual(requests.map(r=>[r.method,r.path]),[['GET','/api/upload/check'],['POST','/api/upload']]);
    assert.deepEqual(requests[1].params,{name:title+'.cbnd',sourceType,licenseType,source});
    const local=codec.decodeV2(bytes);
    assert.deepEqual(local,{tempo:20,songLength:30,loop:null,
        notes:[0,2,4,6,8,10].map(tick=>({instrument:0,key:54,tick,velocity:100}))});
    const expected=codec.encodeV2({...local,songName:title});
    assert.equal(codec.versionOf(requests[1].bytes),2);
    assert.deepEqual(requests[1].bytes,[...expected]);
    assert.equal(requests[0].params.sha256,createHash('sha256').update(expected).digest('hex'));
    assert.equal(requests[1].headers['X-Content-Sha256'],requests[0].params.sha256);
}

for(const fileName of ['dev.html','index.html']){
    function check(label,body){
        test(fileName+' · '+label,{timeout:30000},async t=>{
            const page=await browser.page(fileName);
            t.after(()=>page.close());
            await setup(page);
            await body(page);
            assert.deepEqual(page.errors,[]);
        });
    }

    for(const status of ['pending','published']){
        for(const [label,values,holdCheck] of [
            ['同曲更改来源、许可及说明',edited],
            ['未编辑时正常重置并显示额度',original],
            ['只改标题',['Title-B','2','3','credit-A']],
            ['只改来源类型',['Title-A','4','3','credit-A']],
            ['只改许可',['Title-A','2','6','credit-A']],
            ['只改来源说明',['Title-A','2','3','credit-B']],
            ['正在清空必填说明',['Title-A','2','3','']],
            ['仅修改首尾空格',['Title-A','2','3',' credit-A ']],
            ['预检期间修改全部字段',['Title-B','4','6','credit-B'],true]
        ]){
            check('投稿草稿 · '+status+' · '+label,async page=>{
                const bytes=await startSubmission(page,holdCheck);
                await editSubmission(page,values);
                if(holdCheck){
                    assert.deepEqual(await page.evaluate(()=>requests.map(r=>r.method)),['GET']);
                    await page.evaluate(()=>releaseCheck());
                    await page.waitForFunction(()=>!!window.releasePost);
                }
                const before=await page.evaluate(()=>({form:fields(),requests}));
                assert.deepEqual(before.form,values);
                verifySubmission(before.requests,original,bytes);

                const response=status==='pending'?{ok:true,status,id:9876}:{ok:true,status};
                if(values===original)response.quota={remaining:7,maxPerHour:15};
                await page.evaluate(data=>releasePost(Response.json(data)),response);
                await page.waitForFunction(()=>!busy());
                const after=await page.evaluate(()=>({form:fields(),status:statusText(),refreshes,requests,
                    sourceDisabled:el('apiUploadSource').disabled}));
                assert.deepEqual(after.requests,before.requests);
                assert.deepEqual(after.refreshes,status==='published'?[1]:[]);
                assert.ok(after.status.includes('Title-A'));
                if(status==='pending')assert.ok(after.status.includes('9876'));
                if(values===original)assert.ok(after.status.includes('7/15'));
                assert.deepEqual(after.form,values===original?['Title-A','','','']:before.form);
                assert.equal(after.sourceDisabled,values===original);
            });
        }
    }

    for(const outcome of ['pending','published','failed','timeout']){
        check('投稿草稿 · '+outcome+' 后由用户手动再次提交新值',async page=>{
            if(outcome==='timeout')await page.evaluate(()=>{
                // 放行计时器的时机由测试控制，避免编辑速度影响超时场景。
                const schedule=window.setTimeout;
                window.setTimeout=(fn,ms,...args)=>{
                    if(ms===30000)window.expirePost=fn;
                    return schedule(fn,ms,...args);
                };
            });
            const bytes=await startSubmission(page);
            const next=['Title-B','4','6','credit-B'];
            await editSubmission(page,next);
            await page.evaluate(outcome=>{
                el('apiUploadBtn').click(); // 忙碌期间再次点击
                if(outcome==='timeout')expirePost();
                else if(outcome==='failed')releasePost(Response.json({ok:false},{status:503}));
                else releasePost(Response.json({ok:true,status:outcome,id:9876}));
            },outcome);
            await page.waitForFunction(()=>!busy());
            const first=await page.evaluate(()=>({form:fields(),requests,refreshes,status:statusText()}));
            verifySubmission(first.requests,original,bytes);
            assert.deepEqual(first.form,next);
            assert.deepEqual(first.refreshes,outcome==='published'?[1]:[]);
            if(outcome==='timeout')assert.ok(first.status.includes(await page.evaluate(()=>t('d40b'))));

            await page.evaluate(()=>{
                window.postResponse=()=>Response.json({ok:true,status:'pending',id:1234});
            });
            await page.click('#apiUploadBtn');
            await page.waitForFunction(()=>!busy()&&requests.length>=4);
            const second=await page.evaluate(()=>({form:fields(),requests,status:statusText()}));
            assert.deepEqual(second.requests.slice(0,2),first.requests);
            verifySubmission(second.requests.slice(2),next,bytes);
            assert.deepEqual(second.form,['Title-B','','','']);
            assert.ok(second.status.includes('Title-B')&&second.status.includes('1234'));
        });
    }

    check('HTTP 409 或正文已明确重复、待审时阻止投稿并保留草稿',async page=>{
        const results=await page.evaluate(async()=>{
            const rows=[];
            const cases=[
                [409,{ok:false,error:{code:'DUPLICATE_IN_REVIEW'}},'0288'],
                [409,{ok:false,error:{code:'DUPLICATE_IN_LIBRARY'}},'0fd0'],
                [409,{ok:false,error:{code:409,message:'DUPLICATE_IN_REVIEW'}},'0288'],
                [409,{error:'DUPLICATE'},'af82'],
                [409,{code:'DUPLICATE_IN_LIBRARY'},'0fd0'],
                [200,{ok:true,exists:1,where:'review'},'0288'],
                [200,{ok:true,exists:true,where:'library'},'0fd0'],
                [200,{ok:false,error:{message:'DUPLICATE'}},'af82'],
                [200,{ok:true,exists:false,message:'DUPLICATE_IN_REVIEW'},'0288']
            ];
            for(const [status,data,message] of cases){
                draft();
                requests.length=0;
                window.checkResponse=()=>Response.json(data,{status});
                await apiUploadCurrentSong();
                rows.push([requests.map(r=>r.method),statusText()===t(message),fields(),busy()]);
            }
            return rows;
        });
        for(const row of results)assert.deepEqual(row,[['GET'],true,['A.mix','2','3','credit + 原作'],false]);
    });

    check('通过、暂不可用和超时均最多提交一次，按带标题的 v2 投稿字节计算摘要',async page=>{
        const results=await page.evaluate(async()=>{
            const rows=[];
            const bytes=[...apiBuildCBNDBytes({songName:'A.mix'})];
            const hash=await apiSha256Hex(Uint8Array.from(bytes));
            const nativeTimeout=window.setTimeout;
            window.setTimeout=(fn,ms,...args)=>nativeTimeout(fn,ms===8000?20:ms,...args);
            const cases=[
                [okCheck,true],
                [()=>Response.json({ok:true,exists:0,message:'NOT_DUPLICATE'}),true],
                [()=>Response.json({ok:false,error:{code:'UNAVAILABLE'}},{status:503}),true],
                [()=>new Response('<html>unavailable</html>',{status:503}),true],
                [()=>{throw new TypeError('Failed to fetch');},false],
                [()=>{throw new DOMException('timeout','TimeoutError');},false],
                [()=>({ok:true,json:()=>new Promise(()=>{})}),false],
                [signal=>new Promise((_,reject)=>signal.addEventListener('abort',
                    ()=>reject(new DOMException('timer','AbortError')))),false]
            ];
            for(const [respond,hasDigest] of cases){
                draft();
                requests.length=0;
                window.checkResponse=respond;
                await apiUploadCurrentSong();
                const [pre,post]=requests;
                rows.push([requests.map(r=>r.method),pre?.params.sha256===hash,
                    post?.headers?.['X-Content-Sha256']===(hasDigest?hash:undefined),
                    post?.headers?.['Content-Type'],post?.params,JSON.stringify(post?.bytes)===JSON.stringify(bytes),
                    fields(),busy()]);
            }
            return rows;
        });
        for(const row of results)assert.deepEqual(row,[['GET','POST'],true,true,'application/octet-stream',
            {name:'A.mix.cbnd',sourceType:'2',licenseType:'3',source:'credit + 原作'},true,['A.mix','','',''],false]);
    });

    check('用户取消、服务端 CLIENT_ABORTED 和中止异常均不降级为 POST',async page=>{
        const rows=await page.evaluate(async()=>{
            const rows=[];
            const controller=new AbortController();
            controller.abort();
            await apiUploadCurrentSong({signal:controller.signal});
            rows.push(requests.length);
            for(const respond of [
                ()=>{throw new DOMException('cancelled','AbortError');},
                ()=>Response.json({ok:false,error:{code:'CLIENT_ABORTED'}},{status:400}),
                ()=>({ok:true,json:async()=>{throw new DOMException('cancelled','AbortError');}})
            ]){
                draft();
                requests.length=0;
                window.checkResponse=respond;
                await apiUploadCurrentSong();
                rows.push([requests.map(r=>r.method),statusText()==='The submission check was cancelled. No file was sent. Please try again.',busy(),fields()]);
            }
            return rows;
        });
        assert.equal(rows[0],0);
        for(const row of rows.slice(1))assert.deepEqual(row,[['GET'],true,false,['A.mix','2','3','credit + 原作']]);
        await page.evaluate(()=>{
            window.control=new AbortController();
            window.checkResponse=()=>new Promise(resolve=>{window.respond=resolve;});
            window.pending=apiUploadCurrentSong({signal:control.signal});
        });
        await page.waitForFunction(()=>window.respond);
        assert.deepEqual(await page.evaluate(async()=>{
            control.abort();
            respond(okCheck());
            await pending;
            return [requests.filter(r=>r.method==='POST').length,statusText()==='The submission check was cancelled. No file was sent. Please try again.',busy()];
        }),[0,true,false]);
    });

    check('摘要、预检或响应读取期间切换文件，迟到的结果不会上传或覆盖新草稿',async page=>{
        for(const delay of ['hash','check','json','post','post-json']){
            await page.evaluate(delay=>{
                window.phase=delay;
                window.respond=null;
                requests.length=0;
                draft();
                const wait=value=>new Promise(resolve=>{window.respond=()=>resolve(value);});
                window.apiSha256Hex=async()=>phase==='hash'?wait('0'.repeat(64)):'0'.repeat(64);
                window.checkResponse=()=>{
                    if(phase==='check')return wait(okCheck());
                    if(phase==='json')return {ok:true,json:()=>wait({ok:true,exists:false})};
                    return okCheck();
                };
                window.postResponse=()=>phase==='post-json'?
                    {ok:true,json:()=>wait({ok:true,status:'pending',id:45})}:wait(okPost());
                window.pending=apiUploadCurrentSong();
            },delay);
            await page.waitForFunction(()=>window.respond);
            assert.equal(await page.evaluate(()=>busy()),true);
            const result=await page.evaluate(async()=>{
                // 同一 ArrayBuffer 也可能代表用户的另一次选择。
                handleFile(currentFileArrayBuffer,'midi','B.mid');
                draft();
                el('apiUploadStatus').textContent='B status';
                respond();
                await pending;
                return [requests.map(r=>r.method),statusText(),busy(),fields()];
            });
            const methods=delay==='hash'?[]:delay.startsWith('post')?['GET','POST']:['GET'];
            assert.deepEqual(result,[methods,'B status',false,['B','2','3','credit + 原作']],delay);
        }
    });

    check('换曲后可立即投稿，旧预检的完成回调不能释放新请求的按钮',async page=>{
        await page.evaluate(()=>{
            window.waiting=[];
            window.checkResponse=()=>new Promise(resolve=>waiting.push(resolve));
            window.first=apiUploadCurrentSong();
        });
        await page.waitForFunction(()=>waiting.length===1);
        await page.evaluate(data=>{
            handleFile(Uint8Array.from(data).buffer,'nbs','B.nbs');
            draft();
            window.second=apiUploadCurrentSong();
        },[...nbs]);
        await page.waitForFunction(()=>waiting.length===2);
        const row=await page.evaluate(async()=>{
            waiting[0](okCheck());
            await first;
            const stillBusy=busy();
            const bytes=[...apiBuildCBNDBytes({songName:'B'})];
            waiting[1](okCheck());
            await second;
            const posts=requests.filter(r=>r.method==='POST');
            return [stillBusy,busy(),posts.map(p=>p.params.name),JSON.stringify(posts[0]?.bytes)===JSON.stringify(bytes)];
        });
        assert.deepEqual(row,[true,false,['B.cbnd'],true]);
    });

    check('POST 已发出但响应正文超时，不重试、不清除草稿',async page=>{
        const row=await page.evaluate(async()=>{
            const nativeTimeout=window.setTimeout;
            window.setTimeout=(fn,ms,...args)=>nativeTimeout(fn,ms===30000?20:ms,...args);
            window.postResponse=()=>({ok:true,json:()=>new Promise(()=>{})});
            await apiUploadCurrentSong();
            return [requests.map(r=>r.method),busy(),statusText().includes(t('d40b')),fields()];
        });
        assert.deepEqual(row,[['GET','POST'],false,true,['A.mix','2','3','credit + 原作']]);
    });

    check('失败的换曲不取消原投稿，连点不会并发上传，POST 失败不重试',async page=>{
        await page.evaluate(()=>{
            window.checkResponse=()=>new Promise(resolve=>{window.respond=resolve;});
            window.postResponse=()=>{throw TypeError('Failed to fetch');};
            window.pending=apiUploadCurrentSong();
        });
        await page.waitForFunction(()=>window.respond);
        const result=await page.evaluate(async()=>{
            const bytes=[...apiBuildCBNDBytes({songName:'A.mix'})];
            const success=handleFile(new ArrayBuffer(0),'midi','Bad.mid');
            const again=apiUploadCurrentSong();
            respond(okCheck());
            await Promise.all([pending,again]);
            return [success,requests.map(r=>r.method),requests[1]?.params.name,
                JSON.stringify(requests[1]?.bytes)===JSON.stringify(bytes),busy(),fields()];
        });
        assert.deepEqual(result,[false,['GET','POST'],'A.mix.cbnd',true,false,['A.mix','2','3','credit + 原作']]);
        await page.evaluate(data=>loadAndParseBuffer(Uint8Array.from(data).buffer,'nbs','Library','online',false,
            {songId:'9'}),[...nbs]);
        assert.deepEqual(await page.evaluate(async()=>{
            draft();
            requests.length=0;
            await apiUploadCurrentSong();
            return requests.map(r=>r.method);
        }),[]);
    });
}
