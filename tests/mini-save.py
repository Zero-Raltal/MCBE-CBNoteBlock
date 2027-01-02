"""Independent file-level verification for Mini World 0.44.2 ZIP exports.

Usage: python tests/mini-save.py MySong.mini-world.zip [expected-score.json]
The optional JSON is {step:ms_per_tick, notes:[[tick,key,cents],...]}, before
pitch folding, no UI octave shift. This checks encoded data, NOT game playback.
"""
from collections import defaultdict
from pathlib import Path
import hashlib
import json
import lzma
import math
import re
import struct
import sys
import zipfile


def word(b, p):
    return struct.unpack_from('<I', b, p)[0]


def fields(b, obj):
    t = obj - struct.unpack_from('<i', b, obj)[0]
    assert 0 <= t <= len(b)-4
    width, length = struct.unpack_from('<HH', b, t)
    assert width % 2 == 0 and 4 <= width <= 200 and obj+length <= len(b)
    slots = struct.unpack_from('<'+'H'*((width-4)//2), b, t+4)
    assert all(n == 0 or 4 <= n < length for n in slots)
    return [obj+n if n else None for n in slots]


def vector(b, pos):
    start = pos + word(b, pos)
    return start+4, word(b, start)


def parse_region(buf, rx, rz, cells):
    assert len(buf) % 4096 == 0
    used = {0, 1}
    for slot in range(1024):
        address = word(buf, slot*4)
        if not address:
            continue
        start, size = address & 0xffffff, address >> 24
        pages = set(range(start, start+size))
        assert pages and not used.intersection(pages) and (start+size)*4096 <= len(buf)
        used.update(pages)
        p = start * 4096
        length, tag = struct.unpack_from('<II', buf, p)
        assert length+8 <= 4096*size and tag >> 28 == 2 and 12688 <= (tag & 0xfffffff) <= 1048576
        assert buf[p+8:p+13] == bytes.fromhex('5d00400000')
        lz = lzma.LZMADecompressor(format=lzma.FORMAT_RAW, filters=[dict(id=lzma.FILTER_LZMA1, dict_size=16384, lc=3, lp=0, pb=2)])
        chunk = lz.decompress(buf[p+13:p+8+length], max_length=tag & 0xfffffff)
        assert len(chunk) == tag & 0xfffffff
        root = fields(chunk, word(chunk, 0))
        vec, n = vector(chunk, root[1])
        assert 1<=n<=256 and vector(chunk, root[0])[1]==256
        for level in range(n):
            q=vec+4*level;section=fields(chunk,q+word(chunk,q))
            assert (chunk[section[0]] if section[0] else 0)==level
            pos,length=vector(chunk,section[1]);light,count=vector(chunk,section[2]);assert length==count==4096
            ids=struct.unpack_from('<4096H',chunk,pos)
            if not level:assert ids[:256]==(1,)*256
            for k,code in enumerate(ids):
                if not code or (not level and k<7*256):continue
                bid=code&4095
                assert chunk[light+k]==(14 if bid==706 else 15 if bid in (702,716) else 0)
                if not level and k//256==7:assert ids[k-256]==(101 if bid in (690,691,692) else 100)
                x=rx*512+slot%32*16+k%16;z=rz*512+slot//32*16+k//16%16
                key=(x,level*16+k//256,z);assert key not in cells
                cells[key]=(bid,code>>12)
    assert used == set(range(len(buf)//4096))


def verify(archive, expected=None):
    cells = {}
    with zipfile.ZipFile(archive) as z:
        assert z.testzip() is None
        names = z.namelist()
        assert len(names)==len(set(names)) and all('..' not in n and '\\' not in n for n in names)
        folders = {name.split('/')[0] for name in names}
        assert len(folders)==1
        folder = folders.pop()
        assert re.fullmatch(r'w\d+', folder)
        assert not any(n.endswith(('.cbnd', '.mid')) for n in names)
        assert not any(n.endswith(('.p','.lua','.csv')) for n in names)
        assert folder+'/thumb.png' not in names and folder+'/thumb.webp' not in names
        digest=hashlib.md5(z.read(folder+'/thumb.png_')).hexdigest()
        size=0;factor=10613
        for c in digest[3:12]:
            size=size%47737*factor+ord(c);factor=factor*1997%49891
        assert word(z.read(folder+'/wsize.fb'),0)==size
        assert struct.unpack_from('>IIBB',z.read(folder+'/thumb.png_'),16)==(256,144,8,3)
        if folder+'/thumb.webp_' in names:
            webp=z.read(folder+'/thumb.webp_');assert webp[8:16]==b'WEBPVP8 '
        ox,oz=0,0
        assert len(z.read(folder+'/objlibs/livingtool.fb'))==36
        assert z.read(folder+'/thumb.png_')[:8]==bytes.fromhex('89504e470d0a1a0a')
        assert json.loads(z.read(folder+'/mods/allocatedidid.json'))['blockids']==[]
        manifest,=[n for n in names if n.endswith('/pack_manifest.json')]
        pack=json.loads(z.read(manifest));assert pack['uuid'] in manifest
        d = z.read(folder+'/wdesc.fb')
        t = fields(d, word(d, 0))
        assert struct.unpack_from('<Q',d,t[0])[0]==int(folder[1:])
        loc, n = vector(d,t[2]); title=d[loc:loc+n].decode('utf-8')
        loc,n=vector(d,t[6]);description=d[loc:loc+n].decode('utf-8');assert n and '@ZeroRaltal' not in description and '\n' not in description
        assert re.fullmatch(r'.+ [0-9]{2,}:[0-5][0-9] [0-9]+ticks [0-9]+notes',description)
        loc,n=vector(d,t[13]);assert d[loc:loc+n]==b'CBNote By ZeroRaltal'
        loc,n=vector(d,t[29]);assert re.fullmatch(rb'[0-9a-f]{32}',d[loc:loc+n])
        assert d[t[1]]==4
        loc, n = vector(d,t[16]); assert d[loc:loc+n]==b'0.44.2'
        a = z.read(folder+'/wglobal.fb'); f = fields(a, word(a,0))
        assert struct.unpack_from('<iii',a,f[6])==(0,6,0)
        opts=fields(a, f[11]+word(a, f[11]))
        assert word(a,f[5])==1 and word(a,f[12])==6000
        start,n=vector(a,opts[1]);assert n==3
        rules={}
        for offset in range(start,start+4*n,4):
            r=fields(a,offset+word(a,offset))
            key=struct.unpack_from('<H',a,r[0])[0]
            rules[key]=struct.unpack_from('<f',a,r[2])[0] if r[2] else 0
        assert rules=={1:12,2:1,26:0},rules
        start,n=vector(a,opts[10]);assert n==70
        camera=(0,17,0)
        assert all(all(abs(x-y)<.001 for x,y in zip(struct.unpack_from('<fff',a,start+12*i),camera)) for i in range(n))
        assert z.read(folder+'/wsize.fb') == a[f[22]:f[22]+4]
        assert z.read(folder+'/wterrtype.fb') == bytes(4)
        for name in names:
            m = re.fullmatch(folder+r'/m0/x(-?\d+)z(-?\d+)\.r', name)
            if m:
                parse_region(z.read(name), int(m[1]), int(m[2]), cells)
    # Face the stone from -Z: the button is two cells from the saved player position.
    assert cells[(ox,9,oz+2)]==(716,3) and cells[(ox,9,oz+3)]==(104,0)
    assert (ox,7,oz) not in cells and all(block!=360 for block,_ in cells.values())
    cells={(z-oz-3,y,x-ox):v for (x,y,z),v in cells.items()}
    assert cells[(1,9,0)]==(706,0)
    # Traverse the exported conductor graph. Ignore cross-feed through instruments and
    # count time only when a repeater accepts the signal on its input face.
    from heapq import heappush,heappop
    start=(1,9,0);times={start:0};todo=[(0,start)];out=[];voices=[]
    delta=[(0,1),(0,-1),(1,0),(-1,0)]
    while todo:
        t,point=heappop(todo)
        if t!=times[point]:continue
        z,y,x=point;block,val=cells[point]
        for face,(dz,dx) in enumerate(delta):
            if block==702 and val%4!=face:continue
            for dy in (0,-1,1):
                nxt=(z+dz,y+dy,x+dx);bid,data=cells.get(nxt,(0,0))
                if bid not in (706,702):continue
                if dy and (block!=706 or bid!=706):continue
                if dy and (z if dy==1 else z+dz, y+1 if dy==1 else y, x if dy==1 else x+dx) in cells:continue
                if bid==702 and data%4!=face:continue
                new=t+(1+data//4 if bid==702 else 0)
                if new<times.get(nxt,math.inf):
                    times[nxt]=new;heappush(todo,(new,nxt))
    for (z,y,x),(bid,data) in cells.items():
        if bid in (706,702):assert (z,y,x) in times,('unreachable',z,y,x,bid,data)
        if bid==706:assert cells[z,y-1,x]==(104,0)
        if bid==104 and (z,y,x)!=(0,9,0):assert cells[z,y+1,x][0]==706
        if bid in (702,690,691,692):assert (z,y-1,x) not in cells
        if bid in (690,691,692):assert (y-7)%3==0
        if not 690<=bid<=692:continue
        top,slot=cells[z,y+1,x];assert 693<=top<=695 and slot<8
        sides=[times[z,y+2,x+dx] for dx in (-1,1) if (z,y+2,x+dx) in times
               and cells[z,y+2,x+dx][0]==706 and cells[z,y+1,x+dx]==(104,0)]
        assert len(sides)==1,(z,y,x,sides)
        out.append((sides[0],36+(bid-690)*12+data));voices.append((top-693)*8+slot)
    assert out and len(out)==sum(1 for b,_ in cells.values() if 693<=b<=695)
    if expected:
        src=json.loads(Path(expected).read_text(encoding='utf-8'))
        if src.get('title'):assert title==src['title'][:12]
        want=[];wanted_voices=[];mapping=src.get('mapping',[16,8,1,'auto',4,17,21,22,13,10,14,11,20,9,23,15])
        for tick,k,pitch,*ins in src['notes']:
            if ins:
                voice=mapping[ins[0]]
                if ins[0]==3 and voice=='auto':voice=3 if k*100+pitch<4800 else 4
                wanted_voices.append(voice)
            k+=math.floor(pitch/100+.5)
            if not 36<=k<72:k=48+k%12
            want.append((math.floor(tick*src['step']/100+.5),k))
        delay=min(out)[0]-min(want)[0];assert delay>=1
        out=[(tick-delay,key) for tick,key in out]
        assert sorted(out)==sorted(want), 'decoded circuit differs from the source score'
        if wanted_voices:assert sorted(zip(out,voices))==sorted(zip(want,wanted_voices)), 'instrument differs'
    fingerprint=hashlib.sha256(repr(sorted(out)).encode('ascii')).hexdigest()[:12]
    print(folder,title, 'notes',len(out),'conductors',len(times),'blocks above ground',len(cells),'score digest',fingerprint)
    return sorted(out)

if __name__=='__main__':
    verify(*sys.argv[1:])
