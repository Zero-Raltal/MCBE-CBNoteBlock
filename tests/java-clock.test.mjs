import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../core.js';
import {nbs} from './fixtures.mjs';

// One repeating block, its unconditional sound chain, then the optional jump.
// Derive the timeline from the commands, never from their UI indices.
function runClock(cmds,steps){
    assert.equal(cmds.cycleCmd,'scoreboard players add @a qa.pulse 1');
    let score=Number(cmds.resetCmd.split(' ').at(-1));
    const events=[];
    for(let elapsed=0;elapsed<steps;elapsed++){
        ++score;
        for(const {cmd} of cmds.chainCmds){
            const jump=/^scoreboard players set @a\[scores=\{qa\.pulse=(\d+)\.\.\}\] qa\.pulse (-?\d+)$/.exec(cmd);
            if(jump){
                if(score>=+jump[1])score=+jump[2];
                continue;
            }
            const play=/^execute as @a\[scores=\{qa\.pulse=(\d+)(?:\.\.(\d+))?\}\] at @s(.*) run playsound minecraft:block\.note_block\.(\w+) record @s /.exec(cmd);
            assert.ok(play,cmd);
            if(score<+play[1]||score>+(play[2]??play[1]))continue;
            const excluded=[...play[3].matchAll(/ unless score @s qa\.pulse matches (\d+)(?:\.\.(\d+))?/g)];
            assert.equal(excluded.map(m=>m[0]).join(''),play[3]);
            if(!excluded.some(m=>score>=+m[1]&&score<=+(m[2]??m[1])))events.push([elapsed,play[4]]);
        }
    }
    return events;
}
const opts={platform:'java',scoreboardName:'qa.pulse'};
const note=tick=>({tick,instrument:0,key:54,velocity:100});
test('Java resets before the first playable tick, including after a silent lead-in',()=>{
    assert.equal(core.scoreboardCommands('qa.pulse').resetCmd,'scoreboard players set @a qa.pulse 0');
    assert.deepEqual(core.scoreboardCommands('qa.pulse','bedrock'),core.scoreboardCommands('qa.pulse'));
    for(const ticks of [[0],[0,4,8,16],[2,3,6,12]]){
        const compiled=core.compileScore(ticks.map(note),opts);
        const commands=core.buildCommandLayout(compiled);
        assert.equal(compiled.resetCmd,'scoreboard players set @a qa.pulse -1');
        assert.equal(commands.blockAt(0).cmd,compiled.resetCmd);
        assert.equal(commands.blockAt(1).cmd,compiled.cycleCmd);
        assert.deepEqual(compiled.chainCmds[0].ticks,ticks);
        assert.deepEqual(runClock(compiled,19),ticks.map(t=>[t,'harp']));
    }
});
test('Java plays the last tick before looping, then both notes at the loop start',()=>{
    const song=core.parseScore(Uint8Array.from(nbs).buffer,'nbs');
    const c=core.compileScore(song.notes,{...opts,loop:song.loop});
    const jump=c.chainCmds.at(-1);
    assert.equal(jump.cmd,'scoreboard players set @a[scores={qa.pulse=20..}] qa.pulse 6');
    assert.deepEqual([jump.loopStart,jump.loopEnd,jump.loopThreshold],[7,20,20]);
    assert.deepEqual(runClock(c,50),[[0,'harp'],[7,'bit'],[7,'basedrum'],[20,'harp'],
        [21,'bit'],[21,'basedrum'],[34,'harp'],[35,'bit'],[35,'basedrum'],
        [48,'harp'],[49,'bit'],[49,'basedrum']]);
});
test('Java loops of one tick, zero start, trailing rests and last-tick start',()=>{
    for(const [songLength,startTick,ticks,expected] of [
        [1,0,[0],[0,1,2,3,4,5,6,7,8,9]],
        [3,0,[0,2],[0,2,3,5,6,8,9]],
        [4,1,[1],[1,4,7]],
        [4,3,[0,3],[0,3,4,5,6,7,8,9]]
    ]){
        const c=core.compileScore(ticks.map(note),{...opts,loop:{enabled:true,songLength,startTick}});
        assert.deepEqual(runClock(c,10),expected.map(t=>[t,'harp']));
    }
});
