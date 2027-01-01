// ESM compatibility entry for the original draft tests. The codec lives in src.
import CBNDv2 from '../src/cbnd-v2.js';
export const {encodeV2,decodeV2,stripRights,versionOf,levelOf,lz77Decode}=CBNDv2;

// Prototype command parameter. Fold the combined pitch, not the integral key alone.
function check(ok,message='Invalid CBND v2'){if(!ok)throw new Error(message);}
export function playsoundPitch(note,platform='bedrock',octaveShift=0){
    const cents=note.pitch??0;
    check(Number.isInteger(cents)&&cents>=-32768&&cents<=32767,'Invalid NBS cents');
    let offset=(note.key-54+octaveShift*12)*100+cents;
    check(Number.isSafeInteger(offset));
    if(platform==='java'&&Math.abs(offset)>1200)offset-=Math.sign(offset)*1200*Math.floor((Math.abs(offset)-1)/1200);
    const pitch=2**(offset/1200);
    check(Number.isFinite(pitch)&&pitch>=.0000005&&pitch<1e21,'Pitch outside command range');
    return pitch.toFixed(6);
}
