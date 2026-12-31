import assert from 'node:assert/strict';
import {inflateRawSync} from 'node:zlib';

// 只读测试文件中的未加密 ZIP 本地记录，不依赖系统解压程序。
export function worldFiles(bytes) {
    const files = new Map();
    let pos = 0;
    while (bytes.readUInt32LE(pos) === 0x04034b50) {
        const compression = bytes.readUInt16LE(pos+8);
        const size = bytes.readUInt32LE(pos+18);
        const length = bytes.readUInt16LE(pos+26);
        const start = pos+30+length+bytes.readUInt16LE(pos+28);
        const name = bytes.toString('utf8',pos+30,pos+30+length);
        const entry = bytes.subarray(start,start+size);
        const data = compression === 8 ? inflateRawSync(entry) : entry;
        assert.equal(data.length,bytes.readUInt32LE(pos+22));
        files.set(name,data);
        pos = start+size;
    }
    assert.equal(bytes.readUInt32LE(pos),0x02014b50);
    assert.equal(files.get('db/CURRENT').toString(),'MANIFEST-000004\n');
    assert.ok(files.get('level.dat').includes('LevelName'));
    assert.ok(files.get('world_icon.jpeg').length>100);
    return files;
}

// 本项目写出未压缩的数据块和索引块。按 SSTable 的重启点解出每个子区块，
// 独立核对方块阵列，避免只验证 LDB 中存在命令文本而漏掉坐标错误。
export function commandColumns(bytes){
    const db=worldFiles(bytes).get('db/000005.ldb');
    function readVarint(at){
        let n=0;
        for(let shift=0;shift<49;shift+=7){
            const byte=db.readUInt8(at++);
            n+=(byte&127)*2**shift;
            if(byte<128)return [n,at];
        }
        throw Error('Invalid varint');
    }
    function* entries(at){
        const [start,i]=readVarint(at);
        const [length]=readVarint(i);
        const end=start+length;
        assert.equal(db.readUInt8(end),0);
        const restarts=db.readUInt32LE(end-4);
        for(let k=0;k<restarts;k++){
            const pos=start+db.readUInt32LE(end-4*(1+restarts-k));
            const [shared,a]=readVarint(pos);
            assert.equal(shared,0);
            const [keyLength,b]=readVarint(a);
            const [valueLength,c]=readVarint(b);
            yield [db.subarray(c,c+keyLength),c+keyLength,valueLength];
        }
    }
    const [,meta]=readVarint(db.length-48);
    const [,index]=readVarint(meta);
    const columns=[];
    for(const [,offset] of entries(index))for(const [key,at,size] of entries(offset)){
        // 10 字节子区块键与 8 字节内部序列号。负 X 的拉杆与告示牌不计入命令阵列。
        if(key.length!==18||key[8]!==47||key.readInt32LE(0)!==0)continue;
        const chunk=db.subarray(at,at+size);
        const bits=chunk[3]>>1;
        const zColumn=key.readInt32LE(4);
        const positions=[];
        for(let x=0;x<16;x++)for(let z=0;z<16;z++){
            const bit=(x*256+z*16+4)*bits;
            const slot=(chunk[4+Math.floor(bit/8)]>>(bit%8))&((1<<bits)-1);
            if(slot!==0){
                assert.equal(x,0,'偏离水平命令行');
                positions.push(zColumn*16+z);
            }
        }
        columns.push(positions);
    }
    return columns;
}
