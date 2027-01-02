// Mini World 0.44.2. Coordinates in the plan are [forward, height, right, id, data].
// Forward is +Z from the button's supporting stone. One column clock for ALL voices.
var MiniWorldCircuit=(()=>{
    'use strict';
    const core=typeof CBNoteCore!=='undefined'?CBNoteCore:require('../core.js');
    // Player-calibrated 0.44.2 settings in NBS order. Zero means an untouched block.
    const drum=n=>n,electronic=n=>8+n,mixed=n=>16+n;
    const voices=Object.freeze([
        mixed(0),electronic(0),drum(1),'auto',drum(4), // harp, bass, bd, snare, hat
        mixed(1),mixed(5),mixed(6),electronic(5),electronic(2), // guitar, flute, bell, chime, xylophone
        electronic(6),electronic(3),mixed(4),electronic(1),mixed(7),electronic(7) // iron_xylophone, cowbell, didgeridoo, bit, banjo, pling
    ]);
    function fail(code){throw Object.assign(new RangeError(code),{code});}
    function instrument(index,options,pitchCents){
        const ins=options.harp&&!(index>=2&&index<=4)?0:index;
        let n=options.voices?.[ins]??voices[ins]??voices[0];
        // C4 is key 48. Compare before rounding or folding into the block's range.
        if(ins===3&&n==='auto')n=pitchCents>=48*100?drum(4):drum(3);
        if(!Number.isInteger(n)||n<0||n>=24)fail('miniPitchError');
        return [693+Math.floor(n/8),n%8];
    }
    function saveLayout(score,options={}){
        core.validateScore(score);
        const {octave=0}=options;
        if(!Number.isInteger(octave)||Math.abs(octave)>10)fail('miniPitchError');
        const byTime=score.notes.every(n=>Number.isFinite(n.sec)&&n.sec>=0);
        const nbs=options.style==='nbs',groups=new Map(),notes=[];
        let folded=0,detuned=0,maxErrorMs=0,peak=0;
        for(const n of score.notes){
            const ms=byTime?n.sec*1000:n.tick*score.timePerTick,step=Math.round(ms/100);
            if(!Number.isSafeInteger(step)||step<0)fail('miniLengthError');
            maxErrorMs=Math.max(maxErrorMs,Math.abs(step*100-ms));
            const cents=n.pitch??0;if(cents%100)detuned++;
            const shifted=n.key+octave*12;
            const [top,data]=instrument(n.instrument,options,shifted*100+cents);
            let key=shifted+Math.round(cents/100);
            if(key<36||key>=72){key=48+((key%12)+12)%12;folded++;}
            const note={step,key,top,data};
            if(!groups.has(step))groups.set(step,[]);
            const group=groups.get(step);group.push(note);notes.push(note);peak=Math.max(peak,group.length);
        }
        const steps=[...groups.keys()].sort((a,b)=>a-b);
        // A single footprint. Keep the head of every layer directly over the same
        // coordinate, including overflow chords; never mirror an entire song to its side.
        const capacity=nbs?4:8,layers=Math.ceil(peak/capacity);
        const span=nbs?Math.max(2,Math.floor(Number(options.notesPerRow)||20))*3:
            Math.max(16,Math.floor(Number(options.rowSpan)||Math.ceil(Math.sqrt(steps.length*12)/16)*16));
        let total=0,last=-1;
        for(const step of steps){total+=Math.ceil((step-last)/4);last=step;}
        // The packed coordinates and JS array lengths must remain representable. There
        // is no user-facing time, chord or cell cap. Fail before expanding impossible input.
        if(!Number.isSafeInteger(total)||total*layers*2>0xffffffff)fail('miniLengthError');
        const columns=[];last=-1;let row=0,at=0;
        function column(delay,group){
            const width=nbs?2:Math.max(1,Math.ceil(Math.min(group.length,capacity)/2));
            if(at+width+1>span){columns.at(-1).padding=span-at;at=0;row++;}
            columns.push({delay,group,row,at,width,padding:0});at+=width+1;
        }
        for(const step of steps){
            let d=step-last;while(d>4){column(4,[]);d-=4;}
            column(d,groups.get(step));last=step;
        }
        const stride=4,rows=row+1;
        // The input stair climbs to the left. Tap every three levels, with short flat
        // landings and a booster between flights. Each tap returns to X=0 above the
        // previous one. Equalize only the feeder delay, not the musical timeline.
        const taps=[];let left=0,boost=0;
        for(let l=0;l<layers;l++){
            const landing=l>0&&l%2===0;
            if(l)left+=landing?5:3;
            if(landing)boost++;
            taps.push({l,left,landing,extra:boost+Math.floor(left/7)});
        }
        const longest=taps.at(-1).extra,pre=layers>1?Math.max(1,Math.ceil(longest/3)):0;
        const bendIn=pre+3,first=layers>1?bendIn+3:4;
        const cells=[];let minX=0,maxX=0,maxZ=0,maxY=1;
        function add(z,y,x,id,data=0){
            cells.push([z,y,x,id,data]);minX=Math.min(x,minX);maxX=Math.max(x,maxX);maxZ=Math.max(z,maxZ);maxY=Math.max(y,maxY);
        }
        // A charged stone under wire powers the neighboring instrument, not its pitch
        // block. Amplifiers and pitch blocks float without extra stone beneath them.
        function wire(z,y,x){add(z,y-1,x,104);add(z,y,x,706);}
        function repeat(z,y,x,delay,dir){add(z,y,x,702,4*(delay-1)+dir);}
        wire(1,3,0);
        for(const {l,left,landing,extra} of taps){
            const y=3+3*l,x=-left;
            if(l){
                if(landing){repeat(1,y-3,x+4,1,1);wire(1,y-3,x+3);}
                for(let k=2;k>=0;k--)wire(1,y-k,x+k);
            }
            if(layers>1){
                let pad=longest-extra;
                for(let j=0;j<pre;j++){
                    const d=Math.min(3,pad);pad-=d;repeat(2+j,y,x,d+1,2);
                }
                wire(bendIn-1,y,x);wire(bendIn,y,x);
                for(let k=1;k<=left;k++){
                    if((left-k+1)%7===0)repeat(bendIn,y,x+k,1,0);
                    else wire(bendIn,y,x+k);
                }
            }
            wire(first-2,y,0);wire(first-1,y,0);
            const start=l*capacity;
            let clock=0;
            for(let j=0;j<columns.length;j++){
                const col=columns[j],dir=col.row%2?-1:1,axis=col.row*stride;
                const z=first+(dir>0?col.at:span-1-col.at);
                repeat(z,y,axis,col.delay,dir>0?2:3);clock+=col.delay;
                const run=col.width+col.padding;
                for(let k=1;k<=run;k++)wire(z+dir*k,y,axis);
                for(let k=0;k<capacity;k++){
                    const note=col.group[start+k];if(!note)break;
                    const right=axis+(k%2?1:-1),forward=z+dir*(1+Math.floor(k/2));
                    if(clock!==note.step+1)fail('miniLengthError');
                    add(forward,y-2,right,690+Math.floor((note.key-36)/12),note.key%12);
                    add(forward,y-1,right,note.top,note.data);
                }
                if(j+1<columns.length&&columns[j+1].row!==col.row){
                    const bend=z+dir*(run+1);
                    for(let u=0;u<=stride;u++)wire(bend,y,axis+u);
                }
            }
        }
        return {cells,notes,style:nbs?'nbs':'default',layers,banks:1,rows,span,peak,lanes:peak,
            size:[maxZ+1,maxY+1,maxX-minX+1],half:0,count:cells.length,folded,detuned,
            maxErrorMs:Math.round(maxErrorMs*1000)/1000,initialDelay:pre+longest};
    }
    return {plan:saveLayout,saveLayout,voices,instrument};
})();
if(typeof module==='object'&&module&&module.exports)module.exports=MiniWorldCircuit;
