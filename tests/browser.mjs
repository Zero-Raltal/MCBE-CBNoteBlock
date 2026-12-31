import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const baseline = process.argv.includes('--baseline');
export const revision = 'cdf6e7704147d18b05465c076bd42a907b87d05f';

export async function startBrowser(useBaseline = baseline) {
    const tmp = resolve('.test-output');
    mkdirSync(tmp, { recursive:true });
    process.env.TMPDIR = tmp;
    const root = useBaseline ? mkdtempSync(tmp + '/baseline-') : resolve('classic');
    if (useBaseline) {
        for (const name of ['dev.html','index.html']) {
            writeFileSync(resolve(root, name), execFileSync('git',['show',revision + ':' + name]));
        }
    }
    const browser = await chromium.launch(process.env.CHROME_PATH ?
        { executablePath:process.env.CHROME_PATH } : { channel:'chrome' });
    console.log(useBaseline ? 'cdf6e77' : '工作区', 'Chrome', browser.version());
    return {
        async page(name,query = '?notice=false&lang=en') {
            const page = await browser.newPage({ offline:true, locale:'en-US' });
            page.setDefaultTimeout(8000);
            const errors = [];
            page.on('pageerror', e => errors.push(e.message));
            await page.addInitScript(() => {
                window.copiedText = '';
                Object.defineProperty(navigator,'clipboard',{value:{
                    async writeText(text) { window.copiedText = text; }
                }});
            });
            await page.goto(pathToFileURL(resolve(root,name)).href + query);
            await page.waitForFunction(() => !document.body.classList.contains('loading'));
            page.errors = errors;
            return page;
        },
        async close() {
            await browser.close();
            if (useBaseline) rmSync(root,{recursive:true,force:true});
        }
    };
}

export async function upload(page, buffer, name = 'pulse.mid') {
    await page.setInputFiles('#fileInput', { name, mimeType:'application/octet-stream', buffer });
    await page.waitForSelector('#cmd-block-0 pre');
}

// Exercise the real Play gesture before synchronous playback-clock checks.
// Browsers can initially suspend Web Audio or resolve resume() on a later task.
export async function enablePlayback(page) {
    await page.waitForFunction(() => getAudioSampleState().status === 'ready');
    await page.click('#playBtn');
    await page.waitForFunction(() => previewContext.state === 'running' && isPlaying);
    await page.click('#stopBtn');
    await page.waitForFunction(() => !isPlaying && previewCurrentTick === 0);
}

export async function rename(page, name) {
    await page.fill('#scoreboardName', name);
    await page.locator('#scoreboardName').blur();
}

// 仅 cdf6e77 的发布页使用顶层混淆名。该版本将布局函数内联在 Aa 中。
export async function probe(page, file) {
    await page.evaluate(isIndex => {
        const minified = isIndex && typeof window.buildJavaCommand === 'undefined';
        window.jump = minified ? Tt : seekToTick;
        window.readState = minified ?
            () => ({ index:A, copied:[...m], tick:vt, timer:s, cmds:se, notes:ue, preview:gt, byTick:Ae }) :
            () => ({ index:importSeq, copied:[...importCopiedSet], tick:previewCurrentTick, timer:previewTimer,
                     cmds:lastChainCmds, notes:currentNotes, preview:previewNotes, byTick:chainCmdByTick });
        window.resetCalls = () => {
            window.calls = { java:0, ticks:0, layout:0, blocks:0, indexes:0, waterfall:0, commands:0 };
        };
        resetCalls();
        function count(name, key) {
            const original = window[name];
            if (typeof original !== 'function') throw Error('Missing probe: ' + name);
            window[name] = function (...args) {
                calls[key]++;
                if (key === 'java') calls.ticks += args[0].length;
                const result = original.apply(this,args);
                if (key === 'layout') calls.blocks += result?.blocks.length || 0;
                return result;
            };
        }
        count(minified ? 'ae' : 'buildJavaCommand', 'java');
        count(minified ? 'Aa' : 'buildRedstoneLayout', 'layout');
        count(minified ? 're' : 'generateJavaCommands', 'commands');
        count(minified ? 'oe' : 'generateCommands', 'commands');
        if (!minified) {
            count('buildPreviewIndexes', 'indexes');
            count('initWaterfall', 'waterfall');
        }
    }, file === 'index.html');
}
