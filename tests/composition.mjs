import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve,relative,dirname} from 'node:path';
import {parse} from 'acorn';

// Ordinary script tags share one global scope. A later function declaration can
// silently replace the implementation tested in core.js or the library client.
const owners = {
    'src/cbnd-v2.js':['CBNDv2'],
    'core.js':['CBNoteCore','midiParser','parseScore','validateScore','parseMIDI','parseNBS','parseCBND',
        'exportToCBND','compileScore','generateCommands','generateJavaCommands','buildCommandLayout',
        'buildRedstoneLayout','buildNBSFile','buildWAVFile','createScoreSession'],
    'src/score-view.js':['scores','getScoreboardCommands','getExportData','apiBuildCBNDBytes','updateScoreOptions'],
    'src/assets.js':['I18N_LZ91','SAMPLE_LZ91'],
    'src/playback.js':['decodeSamples'],
    'src/structure-export.js':['exportMcWorld','doExportRedstone'],
    'src/media-export.js':['doExportNBS','doExportText'],
    'src/library-client.js':['CBNoteLibrary'],
    'src/share.js':['decodeShareParams','buildShareLink','normalizeShareParams','shareCardHtml'],
    'src/submission.js':['apiUploadCurrentSong','bindUploadDraft']
};
for(const file of ['dev.html','classic/dev.html']){
    test(file+' 的核心、曲库与导出入口均来自同一套共享脚本且只定义一次',()=>{
        const html=readFileSync(file,'utf8');
        const names=new Map(),scripts=new Set();
        for(const [,src,body] of html.matchAll(/<script(?: src="([^"]+)")?>([\s\S]*?)<\/script>/g)){
            const owner=src?relative(process.cwd(),resolve(dirname(file),src)).replaceAll('\\','/'):file;
            if(src){
                assert.equal(scripts.has(owner),false,'Repeated script '+owner);
                scripts.add(owner);
            }
            const ast=parse(src?readFileSync(owner,'utf8'):body,{ecmaVersion:'latest'});
            for(const node of ast.body){
                const ids=node.id?[node.id.name]:node.declarations?.map(d=>d.id.name)??[];
                for(const id of ids){
                    if(!id)continue;
                    assert.equal(names.has(id),false,id+' conflicts with '+names.get(id)+' in '+owner);
                    names.set(id,owner);
                }
            }
        }
        for(const [owner,ids] of Object.entries(owners)){
            for(const id of ids)assert.equal(names.get(id),owner,id);
        }
    });
}
