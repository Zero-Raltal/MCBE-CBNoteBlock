// 固定测试信号，不使用外部曲谱。PPQ=10、120 BPM，每个 MIDI tick 正好 50 ms。
export function midi(track, division = 10) {
    return Buffer.from([
        77,84,104,100, 0,0,0,6, 0,0, 0,1, division >> 8,division,
        77,84,114,107, (track.length+4)>>>24,(track.length+4)>>>16,(track.length+4)>>>8,track.length+4,
        ...track, 0,255,47,0
    ]);
}

export function pulses(count, key = 66) {
    const track = [];
    for (let i = 0; i < count; i++) {
        track.push(i ? 1 : 0, 144,key,100, 1,128,key,0);
    }
    return midi(track);
}

// 四种力度，同音高。打开力度后可在手动输入中前进多条。
export const manual = midi([16,48,80,112].flatMap(v => [1,144,66,v, 1,128,66,0]));

// cdf6e77 的 buildNBSFile 和 exportToCBND 产生的同音高脉冲，保留原始文件字节。
export const noteSet = [
    {instrument:0, tick:0, key:54, velocity:20},
    {instrument:2, tick:7, key:54, velocity:64},
    {instrument:13,tick:7, key:54, velocity:100},
    {instrument:0, tick:20,key:54, velocity:100}
];
export const loop = { enabled:true, startTick:7, totalLoops:3, songLength:21 };
export const nbs = Buffer.from('AAAFEBUAAwAFAAAAUHVsc2UDAAAA5rWLAAAAAAAAAADiBAAKBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEDBwABAAEAAC0UZAAAAAAHAAIAAi1AZAAAAQANLWRkAAAAAA0AAQAALWRkAAAAAAAABAAAAGhhcnAAZGQCAAAAYmQAZGQDAAAAYml0AGRkAA==','base64');
export const cbnd = Buffer.from('FAAABsAAIAAA2ABUAANbAAQAABNgAI//8ACAMA==','base64');

// 双轨 MIDI，第一轨改变速度，第二轨有乐器切换、running status 和打击乐。
export function twoTracks() {
    const tempo=midi([0,255,81,3,7,161,32, 12,255,81,3,15,66,64],12);
    const notes=midi([0,192,8, 5,144,66,80, 1,66,0, 13,153,36,64, 1,137,36,0],12);
    const file=Buffer.concat([tempo,notes.subarray(14)]);
    file.writeUInt16BE(1,8);
    file.writeUInt16BE(2,10);
    return file;
}

// 一个音符的旧式头部以及带版本号的头部。每条都直接写字节，不借助本分支的编码器。
export function nbsPulse(version) {
    const v=version==='classic'?1:version;
    const zeros=n=>Array(n).fill(0);
    return Buffer.from([
        ...(version==='classic'?[2,0]:[0,0,v,16,...(v>=3?[2,0]:[])]),
        1,0, ...zeros(16), 226,4, 0,10,4, ...zeros(24),
        ...(v>=4?[1,3,1,0]:[]),
        2,0, 1,0, 0,45, ...(v>=4?[81,110,12,0]:[]), 0,0,0,0,
        ...zeros(4), ...(v>=4?[0]:[]), 100, ...(v>=2?[100]:[]), 0
    ]);
}
