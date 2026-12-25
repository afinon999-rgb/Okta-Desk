// One pure structural algorithm shared by local JPEG preparation and the server.
// A local pass is never a server inspection or permission verdict.
const at=(b,pos,text)=>pos>=0&&pos+text.length<=b.length&&[...text].every((c,i)=>b[pos+i]===c.charCodeAt(0));
const u16=(b,p)=>b[p]*256+b[p+1];
function structuralError(){throw Object.assign(Error('Неподдерживаемая структура JPEG.'),{status:415,code:'unsupported_file_structure'});}
export function validateJpegStructure(bytes,invalid=structuralError){
  const b=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
  const requireValid=value=>{if(!value)invalid();};
  const dimensions=(w,h)=>requireValid(w>0&&h>0&&w<=32768&&h<=32768&&w*h<=70000000);
  requireValid(at(b,0,'\xff\xd8'));let p=2,frame=false,scan=false,count=0;
  while(p<b.length){
    requireValid(++count<131072&&b[p++]===255);
    while(b[p]===255)p++;
    const marker=b[p++];
    if(marker===217){requireValid(frame&&scan&&p===b.length);return;}
    requireValid(p+2<=b.length&&marker>=192&&marker<=254&&marker!==216);
    const n=u16(b,p),end=p+n;requireValid(n>=2&&end<=b.length);
    if([192,193,194].includes(marker)){
      requireValid(!frame&&n>=11&&n===8+3*b[p+7]&&[1,3,4].includes(b[p+7]));
      dimensions(u16(b,p+5),u16(b,p+3));frame=true;
    }
    if(marker===218){
      requireValid(frame&&n>=8&&n===6+2*b[p+2]);scan=true;p=end;const entropy=p;
      for(;;){
        p=b.indexOf(255,p);requireValid(p>=0);
        let next=p+1;while(b[next]===255)next++;
        if(b[next]!==0&&!(b[next]>=208&&b[next]<=215))break;
        p=next+1;
      }
      requireValid(p>entropy);
    }else p=end;
  }
  invalid();
}
