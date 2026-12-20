import {isoVideoClock,webmVideoClock} from './video-timing.js';
import {ApiError} from './common.js';
import {validateOoxml} from './ooxml.js';
import {Unzlib} from 'fflate';
import {collectionFileLimit} from '../collections.js';

const formats={
  jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',avif:'image/avif',heic:'image/heic',heif:'image/heif',
  mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm',pdf:'application/pdf',txt:'text/plain',csv:'text/csv',
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};
function invalid(){throw new ApiError(415,'Файл повреждён или содержит неподдерживаемые элементы. Сохраните его в обычном формате и попробуйте ещё раз.','unsupported_file_structure');}
function requireValid(value){if(!value)invalid();}
export function validateFileDeclaration(name,mime){
  requireValid(typeof name==='string'&&name.length>0&&name.length<=200&&name.trim()===name&&!/[\\/:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name));
  const ext=/\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
  const type=Object.hasOwn(formats,ext)?formats[ext]:null;
  if(!type)throw new ApiError(415,'Этот формат файла не поддерживается.');
  requireValid(mime==null||typeof mime==='string');
  const declared=(mime||'application/octet-stream').split(';')[0].trim().toLowerCase();
  requireValid(declared===type||declared==='application/octet-stream'||type.startsWith('application/vnd.openxmlformats-officedocument.')&&declared==='application/zip'||declared==='image/jpg'&&type==='image/jpeg'||type==='text/csv'&&['application/csv','text/plain','application/vnd.ms-excel'].includes(declared));
  return type;
}
const ascii=(bytes,pos,end)=>String.fromCharCode(...bytes.subarray(pos,end));
const at=(b,pos,text)=>pos>=0&&pos+text.length<=b.length&&[...text].every((c,i)=>b[pos+i]===c.charCodeAt(0));
const u16=(b,p)=>b[p]*256+b[p+1];
const u32=(b,p)=>u16(b,p)*65536+u16(b,p+2);
const le24=(b,p)=>b[p]+256*b[p+1]+65536*b[p+2];
const le32=(b,p)=>le24(b,p)+16777216*b[p+3];
const dimensions=(w,h)=>requireValid(w>0&&h>0&&w<=32768&&h<=32768&&w*h<=70000000);

const crcTable=Uint32Array.from({length:256},(_,index)=>{
  let crc=index;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);return crc>>>0;
});
function png(b){
  requireValid(at(b,0,'\x89PNG\r\n\x1a\n'));let p=8,part=0,pixels=false;
  const chunks=new Set('IHDR PLTE IDAT IEND tRNS cHRM gAMA iCCP sBIT sRGB bKGD hIST pHYs sPLT tIME iTXt tEXt zTXt eXIf acTL fcTL fdAT cICP mDCV cLLI'.split(' '));
  while(p+12<=b.length){
    const length=u32(b,p),id=ascii(b,p+4,p+8),start=p+8,end=p+12+length;
    requireValid(++part<65536&&end<=b.length&&chunks.has(id)&&(part===1)===(id==='IHDR'));
    let crc=0xffffffff;for(let i=p+4;i<end-4;i++)crc=crcTable[(crc^b[i])&255]^(crc>>>8);
    requireValid((~crc>>>0)===u32(b,end-4));
    if(id==='IHDR'){
      requireValid(length===13);dimensions(u32(b,start),u32(b,start+4));
      const depth=b[start+8],color=b[start+9];requireValid(({0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]})[color]?.includes(depth)&&!b[start+10]&&!b[start+11]&&b[start+12]<=1);
    }
    if(id==='IDAT'&&length){
      if(!pixels&&length>=2)requireValid((b[start]&15)===8&&u16(b,start)%31===0);
      pixels=true;
    }
    if(id==='IEND'){requireValid(!length&&pixels&&end===b.length);return;}
    p=end;
  }
  invalid();
}
function jpeg(b){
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
function gif(b){
  requireValid(at(b,0,'GIF87a')||at(b,0,'GIF89a'));dimensions(b[6]+256*b[7],b[8]+256*b[9]);
  let p=13+((b[10]&128)?3*(2<<(b[10]&7)):0),frames=0,blocks=0;
  function skip(){let n;do{requireValid(p<b.length&&++blocks<=500000);n=b[p++];p+=n;requireValid(p<=b.length);}while(n);}
  while(p<b.length){
    const tag=b[p++];
    if(tag===59){requireValid(frames>0&&p===b.length);return;}
    if(tag===44){
      requireValid(++frames<=1500&&p+9<=b.length);
      dimensions(b[p+4]+256*b[p+5],b[p+6]+256*b[p+7]);const info=b[p+8];
      p+=9+((info&128)?3*(2<<(info&7)):0);requireValid(b[p]>=2&&b[p]<=8);p++;requireValid(b[p]>0);skip();
    }else{
      requireValid(tag===33);const label=b[p++];
      requireValid([249,254,255].includes(label));
      if(label===255)requireValid(b[p]===11&&(at(b,p+1,'NETSCAPE2.0')||at(b,p+1,'ANIMEXTS1.0')));
      skip();
    }
  }invalid();
}
function webp(b){
  requireValid(at(b,0,'RIFF')&&le32(b,4)+8===b.length&&at(b,8,'WEBP'));
  let count=0,pixels=false;
  function chunks(p,end,frame){
    while(p<end){
      requireValid(++count<32768&&p+8<=end);
      const id=ascii(b,p,p+4),n=le32(b,p+4),s=p+8;p=s+n+(n%2);requireValid(p<=end);
      switch(id){
        case 'VP8 ':requireValid(n>10&&at(b,s+3,'\x9d\x01\x2a'));dimensions((b[s+6]+256*b[s+7])&16383,(b[s+8]+256*b[s+9])&16383);pixels=true;break;
        case 'VP8L':requireValid(n>5&&b[s]===47);{const v=le32(b,s+1);dimensions(1+(v&16383),1+((v>>>14)&16383));pixels=true;}break;
        case 'VP8X':requireValid(!frame&&n===10);dimensions(1+le24(b,s+4),1+le24(b,s+7));break;
        case 'ANMF':requireValid(!frame&&n>16);dimensions(1+le24(b,s+6),1+le24(b,s+9));chunks(s+16,s+n,true);break;
        case 'ANIM':requireValid(!frame&&n===6);break;
        default:requireValid(['ALPH','EXIF','XMP ','ICCP'].includes(id));
      }
    }
  }
  chunks(12,b.length,false);requireValid(pixels);
}
function isoMedia(b,mime,clock){
  let nBoxes=0,brands=[],data=false,track=false,header=false,description=false,meta=false,items=false,offsets=false,primary=false;
  const nested=new Set(['moov','trak','mdia','minf','dinf','stbl','meta']);
  if(clock)for(const id of ['mvex','moof','traf'])nested.add(id);
  function boxes(p,end,parent,depth){
    requireValid(depth<=5);
    while(p<end){
      requireValid(++nBoxes<=65536&&p+8<=end);let n=u32(b,p),head=8;
      const id=ascii(b,p+4,p+8);
      if(n===1){requireValid(p+16<=end&&u32(b,p+8)===0);n=u32(b,p+12);head=16;}
      if(n===0)n=end-p;
      const start=p+head,next=p+n;requireValid(n>=head&&next<=end);
      if(!parent)requireValid(['ftyp','moov','mdat','free','skip','wide','uuid','meta','moof','mfra','sidx','styp','pdin','prft','emsg','pnot'].includes(id));
      if(id==='ftyp'){
        requireValid(!parent&&!brands.length&&next-start>=8&&(next-start)%4===0&&next-start<=1024);
        brands.push(ascii(b,start,start+4));for(let i=start+8;i<next;i+=4)brands.push(ascii(b,i,i+4));
      }
      if(id==='mdat'&&!parent||id==='idat'&&parent==='meta')data ||= next>start;
      if(id==='stsd'&&parent==='stbl'){
        requireValid(next-start>=16&&u32(b,start+4)>0);const size=u32(b,start+8);
        requireValid(size>=8&&start+8+size<=next);
        description ||= ['avc1','avc3','hev1','hvc1','mp4v','vp08','vp09','av01','jpeg','mjpg','apch','apcn','ap4h'].includes(ascii(b,start+12,start+16));
      }
      if(id==='dref'){
        requireValid(parent==='dinf'&&next-start>=8);let item=start+8;
        const count=u32(b,start+4);requireValid(count<=64);
        for(let i=0;i<count;i++){
          requireValid(item+12<=next);const size=u32(b,item);
          // Only self-contained entries: Chromium URL may have one NUL; Apple alias must have no payload.
          requireValid(u32(b,item+8)===1&&(at(b,item+4,'url ')&&(size===12||size===13&&item+13<=next&&b[item+12]===0)||size===12&&at(b,item+4,'alis')));
          item+=size;
        }
        requireValid(item===next);
      }
      if(id==='mvhd'&&parent==='moov'&&next-start>=20)header=true;
      if(id==='hdlr'&&parent==='mdia'&&next-start>=12&&at(b,start+8,'vide'))track=true;
      if(id==='iinf'&&parent==='meta'&&next-start>=6)items=true;
      if(id==='iloc'&&parent==='meta'&&next-start>=8)offsets=true;
      if(id==='pitm'&&parent==='meta'&&next-start>=6)primary=true;
      clock?.observe(id,start,next,parent);
      if(nested.has(id)){if(id==='meta')meta=true;boxes(start+(id==='meta'&&!(mime.startsWith('video/')&&next-start>=8&&at(b,start+4,'hdlr'))?4:0),next,id,depth+1);}
      p=next;
    }
    requireValid(p===end);
  }
  boxes(0,b.length,'',0);clock?.finish();
  if(mime.startsWith('image/')){
    const allowed=mime==='image/avif'?['avif','avis']:['heic','heix','hevc','hevx','mif1','msf1'];
    requireValid(data&&meta&&items&&offsets&&primary&&brands.some(x=>allowed.includes(x)));
  }else{
    requireValid(data&&track&&header&&description&&(mime==='video/quicktime'?(!brands.length||brands.some(x=>['qt  ','isom','mp42'].includes(x))):brands.some(x=>/^(isom|iso[2-9]|mp4[12v]|avc1|M4V |MSNV|dash|qt  |3gp.)$/.test(x))));
  }
}
function webm(b,clock){
  let blocks=0,doc=false,segment=false,video=false,tracks=false,cluster=false,media=false,codec=false;
  function vint(p,identifier){
    const start=b[p];requireValid(start);let n=1,bit=128;
    while(!(start&bit)){bit>>=1;n++;}
    requireValid(n<=(identifier?4:8)&&p+n<=b.length);
    let value=identifier?start:start&(bit-1),unknown=!identifier&&value===bit-1;
    for(let i=1;i<n;i++){value=value*256+b[p+i];unknown=unknown&&b[p+i]===255;}
    requireValid(unknown||Number.isSafeInteger(value));return [unknown?-1:value,p+n];
  }
  function walk(p,end,parent,depth,unknownSize=false){
    requireValid(depth<=5);
    while(p<end){
      requireValid(++blocks<=400000);
      const [id,sizePos]=vint(p,true),[length,start]=vint(sizePos,false);
      // A new segment-level element terminates a streaming, unknown-sized Cluster.
      if(unknownSize&&parent===0x1f43b675&&[0x1f43b675,0x1c53bb6b,0x1254c367,0x114d9b74,0x1549a966,0x1654ae6b].includes(id))return p;
      const next=length===-1?end:start+length;requireValid(length!==-1||[0x18538067,0x1f43b675].includes(id));
      requireValid(next<=end&&(parent!==0||[0x1a45dfa3,0x18538067,0xec].includes(id)));
      requireValid(![0x1941a469,0x61a7,0x4675,0x6d80].includes(id));
      if(id===0x86&&parent===0xae&&length<=12)codec ||= ['V_VP8','V_VP9','V_AV1'].includes(ascii(b,start,next));
      if(id===0x4282&&parent===0x1a45dfa3)doc=length===4&&at(b,start,'webm');
      if(id===0x18538067){requireValid(!parent&&doc&&!segment);segment=true;}
      if(id===0x1654ae6b&&parent===0x18538067)tracks=true;
      if(id===0x83&&parent===0xae&&length===1&&b[start]===1)video=true;
      if(id===0x1f43b675&&parent===0x18538067)cluster=true;
      if((id===0xa3&&parent===0x1f43b675||id===0xa1&&parent===0xa0)&&length>4)media=true;
      clock?.observe(id,start,next,parent);
      if((clock&&id===0x1549a966)||[0x1a45dfa3,0x18538067,0x1654ae6b,0xae,0x1f43b675,0xa0].includes(id))p=walk(start,next,id,depth+1,length===-1);
      else p=next;
    }
    requireValid(p===end);return p;
  }
  walk(0,b.length,0,0);clock?.finish();requireValid(doc&&segment&&tracks&&video&&codec&&cluster&&media);
}

// Accept passive documents with either classic cross-reference tables or bounded
// Flate object/xref streams. Never repair malformed PDFs or interpret chained
// revisions, external resources, forms, actions or attachments.
const pdfKeys=new Set((
  'Type Subtype Version Pages PageLayout PageMode Lang Name Trans Outlines '+
  'Kids Count Parent MediaBox CropBox BleedBox TrimBox ArtBox Rotate UserUnit Resources Contents Group '+
  'ProcSet Font XObject ExtGState ColorSpace Pattern Shading Properties '+
  'Length Length1 Length2 Length3 Filter DecodeParms Predictor Colors BitsPerComponent Columns EarlyChange '+
  'Width Height ColorSpace Decode ImageMask Mask SMask Interpolate Intent Matte SMaskInData '+
  'FormType BBox Matrix I K S CS ca CA BM AIS OP op OPM LW LC LJ ML D FL RI SA '+
  'BaseFont Encoding BaseEncoding Differences FirstChar LastChar Widths FontDescriptor DescendantFonts ToUnicode '+
  'FontName FontFamily FontStretch FontWeight Flags FontBBox ItalicAngle Ascent Descent Leading CapHeight XHeight '+
  'StemV StemH AvgWidth MaxWidth MissingWidth FontFile FontFile2 FontFile3 CharSet CIDSystemInfo Registry Ordering '+
  'Supplement CIDToGIDMap CIDSet DW W DW2 W2 '+
  'Alternate N Range WhitePoint BlackPoint Gamma FunctionType Domain C0 C1 Bounds Encode Size BitsPerSample '+
  'ShadingType Coords Function Extend Background PatternType PaintType TilingType XStep YStep '+
  'Title Author Subject Keywords Creator Producer CreationDate ModDate Trapped Root Info ID First Index'
).split(' '));
const objectTypes=new Set('Catalog Pages Page Font XObject ExtGState FontDescriptor Group Pattern Shading Encoding CMap ObjStm XRef'.split(' '));
const subTypes=new Set('Image Form Type0 Type1 TrueType MMType1 CIDFontType0 CIDFontType2 OpenType Type1C CIDFontType0C'.split(' '));
const pdfFilters=new Set('ASCIIHexDecode ASCII85Decode FlateDecode DCTDecode RunLengthDecode'.split(' '));
const resourceKeys=new Set('Font XObject ExtGState ColorSpace Pattern Shading Properties'.split(' '));
const blockedNames=new Set(('JS JavaScript Action Launch OpenAction AA A URI SubmitForm ImportData GoToR GoToE Next RichMedia '+
  'EmbeddedFile EmbeddedFiles Filespec FileSpec EF AF Collection AcroForm XFA Annots Annot Widget Screen Sound Movie Rendition '+
  'XRefStm Encrypt Crypt Prev F FFilter FDecodeParms Metadata XML Reference Ref JBIG2Decode').split(' '));
const pdfWhite=n=>n===9||n===10||n===12||n===13||n===32;
const pdfDelimiter=n=>pdfWhite(n)||n===undefined||[40,41,60,62,91,93,123,125,47,37].includes(n);
const hex=c=>c>=48&&c<=57?c-48:c>=65&&c<=70?c-55:c>=97&&c<=102?c-87:-1;

function inflatePdf(data,maxSize){
  const parts=[];let size=0,finished=false;
  try{
    const stream=new Unzlib((part,final)=>{
      size+=part.byteLength;requireValid(size<=maxSize);parts.push(part);finished=final;
    });
    stream.push(data,true);
  }catch(error){if(error instanceof ApiError)throw error;invalid();}
  requireValid(finished);
  const result=new Uint8Array(size);let offset=0;
  for(const part of parts){result.set(part,offset);offset+=part.byteLength;}
  return result;
}

function pdf(input){
  requireValid(/^%PDF-(1\.[0-7]|2\.0)[\r\n]/.test(ascii(input,0,9)));
  const tail=/startxref[\x09\x0a\x0c\x0d ]+(\d{1,9})[\x09\x0a\x0c\x0d ]+%%EOF[\x09\x0a\x0c\x0d ]*$/.exec(ascii(input,Math.max(0,input.length-128),input.length));
  requireValid(tail);const xref=Number(tail[1]);
  let b=input,p=xref,limit=b.length,budget=400000,xrefId=null,forwardReferences=false;
  const entries=new Map(),compressed=new Map(),objects=new Map(),summaries=new Map();let inflatedTotal=0;
  function space(){
    while(p<limit){
      if(pdfWhite(b[p])){p++;continue;}
      if(b[p]!==37)break;
      p++;while(p<limit&&b[p]!==10&&b[p]!==13)p++;
    }
  }
  function word(){
    space();const from=p;
    while(p<limit&&!pdfDelimiter(b[p])){requireValid(b[p]>=33&&b[p]<=126&&p-from<128);p++;}
    requireValid(p>from&&--budget>0);return ascii(b,from,p);
  }
  function integer(){const text=word();requireValid(/^\d{1,10}$/.test(text));return Number(text);}
  function name(){
    requireValid(b[p++]===47);let result='';
    while(p<limit&&!pdfDelimiter(b[p])){
      let c=b[p++];if(c===35){const a=hex(b[p++]),d=hex(b[p++]);requireValid(a>=0&&d>=0);c=a*16+d;}
      requireValid(c>=32&&c<=126&&result.length<200);result+=String.fromCharCode(c);
    }
    requireValid(result.length&&!blockedNames.has(result));return result;
  }
  function value(depth=0,resourceGroup=false){
    requireValid(depth<=32&&--budget>0);space();requireValid(p<limit);
    if(at(b,p,'<<')){
      p+=2;const dict=new Map();space();
      while(!at(b,p,'>>')){
        const key=name(),alias=/^(?:F|TT|Im|GS|CS|Sh|GState)\d{1,6}$/.test(key);
        requireValid((resourceGroup||pdfKeys.has(key)||alias)&&!dict.has(key)&&dict.size<4096);
        const val=value(depth+1,resourceKeys.has(key)&&!resourceGroup);
        if(alias&&!resourceGroup)requireValid(val?.ref);
        if(key==='Trans')requireValid(val instanceof Map&&val.size===0);
        if(key==='Type')requireValid(typeof val==='string'&&objectTypes.has(val.slice(1)));
        if(key==='Subtype')requireValid(typeof val==='string'&&subTypes.has(val.slice(1)));
        if(key==='S')requireValid(val==='/Transparency');
        if(key==='Filter'){
          const filters=Array.isArray(val)?val:[val];
          requireValid(filters.length>0&&filters.length<=3&&filters.every(f=>typeof f==='string'&&pdfFilters.has(f.slice(1))));
        }
        dict.set(key,val);space();
      }p+=2;return dict;
    }
    if(b[p]===91){
      p++;const a=[];space();while(b[p]!==93){requireValid(a.length<65536);a.push(value(depth+1));space();}p++;return a;
    }
    if(b[p]===47)return '/'+name();
    if(b[p]===40){
      let n=1;const from=++p;while(n){
        requireValid(p<limit&&p-from<=1048576&&n<=128);
        const c=b[p++];if(c===92){requireValid(p<limit);p++;}else if(c===40)n++;else if(c===41)n--;
      }return '#string';
    }
    if(b[p]===60){
      const from=++p;while(b[p]!==62){requireValid(p<limit&&p-from<=1048576&&(pdfWhite(b[p])||hex(b[p])>=0));p++;}p++;return '#string';
    }
    const atom=word();
    if(['true','false','null'].includes(atom))return atom;
    requireValid(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(atom));
    const num=Number(atom);requireValid(Number.isFinite(num));
    const after=p;
    if(/^\d{1,6}$/.test(atom)){
      space();
      if(b[p]>=48&&b[p]<=57){
        const g=word();space();
        if(/^\d{1,5}$/.test(g)&&b[p]===82&&pdfDelimiter(b[p+1])){
          p++;requireValid(forwardReferences&&Number(g)===0||entries.get(num)?.gen===Number(g));return {ref:num};
        }
      }
    }p=after;return num;
  }
  function addEntry(row){
    requireValid(row.id>0&&row.id<40000&&!entries.has(row.id));entries.set(row.id,row);
    if(row.stream!==undefined){
      const group=compressed.get(row.stream)||[];requireValid(group.length<4096);
      group.push(row);compressed.set(row.stream,group);
    }
  }
  function addDirect(id,offset,gen){
    requireValid(offset>8&&(offset<xref||offset===xref&&id===xrefId));addEntry({id,offset,gen});
  }
  function decodedStream(dict,data,maxSize){
    const filter=dict.get('Filter');requireValid(filter===undefined||filter==='/FlateDecode');
    const bytes=filter?inflatePdf(data,maxSize):data;
    requireValid(bytes.byteLength<=maxSize);return bytes;
  }
  function xrefRows(dict,data){
    const width=dict.get('W'),size=dict.get('Size');
    requireValid(Array.isArray(width)&&width.length===3&&width.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=8)&&width.some(Boolean));
    requireValid(Number.isSafeInteger(size)&&size>0&&size<=40000);
    const columns=width.reduce((sum,n)=>sum+n,0),params=dict.get('DecodeParms');
    requireValid(params===undefined||params instanceof Map);
    const predictor=params?.get('Predictor')??1,colors=params?.get('Colors')??1,bits=params?.get('BitsPerComponent')??8,declaredColumns=params?.get('Columns')??columns;
    requireValid(colors===1&&bits===8&&declaredColumns===columns&&(predictor===1||predictor>=10&&predictor<=15));
    let rows;
    if(predictor===1){requireValid(data.byteLength%columns===0);rows=data;}
    else{
      const stride=columns+1;requireValid(data.byteLength%stride===0);rows=new Uint8Array(data.byteLength/stride*columns);
      for(let row=0,src=0,dst=0;src<data.byteLength;row++){
        const filter=data[src++];requireValid(filter<=4);
        for(let column=0;column<columns;column++,dst++){
          const left=column?rows[dst-1]:0,up=row?rows[dst-columns]:0,upperLeft=row&&column?rows[dst-columns-1]:0;
          let delta=0;
          if(filter===1)delta=left;else if(filter===2)delta=up;else if(filter===3)delta=Math.floor((left+up)/2);
          else if(filter===4){
            const estimate=left+up-upperLeft,a=Math.abs(estimate-left),b=Math.abs(estimate-up),c=Math.abs(estimate-upperLeft);
            delta=a<=b&&a<=c?left:b<=c?up:upperLeft;
          }
          rows[dst]=(data[src++]+delta)&255;
        }
      }
    }
    const index=dict.get('Index')??[0,size];
    requireValid(Array.isArray(index)&&index.length>0&&index.length%2===0&&index.every(n=>Number.isSafeInteger(n)&&n>=0));
    const ranges=[];let expectedRows=0;
    for(let i=0;i<index.length;i+=2){
      const start=index[i],count=index[i+1];requireValid(start+count<=size&&count>0);ranges.push([start,count]);expectedRows+=count;
    }
    requireValid(expectedRows===rows.byteLength/columns&&expectedRows<=40000);
    let cursor=0;
    function field(row){
      let value=0;for(let i=0;i<width[row];i++)value=value*256+rows[cursor++];
      requireValid(Number.isSafeInteger(value));return value;
    }
    for(const [start,count] of ranges)for(let i=0;i<count;i++){
      const id=start+i,type=width[0]?field(0):1,second=field(1),third=field(2);
      if(type===0)continue;
      if(type===1)addDirect(id,second,third);
      else{
        // The second field is the object-stream ID; the third is the object index.
        requireValid(type===2&&second>0&&second!==id&&Number.isSafeInteger(third)&&third>=0);
        addEntry({id,stream:second,position:third,gen:0});
      }
    }
    requireValid(cursor===rows.byteLength);
  }
  let trailer;
  if(at(b,p,'xref')){
    requireValid(word()==='xref');
    while(true){
      space();if(at(b,p,'trailer'))break;
      const start=integer(),count=integer();requireValid(count>0&&start+count<=40000);
      for(let i=0;i<count;i++){
        const offset=integer(),gen=integer(),flag=word();requireValid(flag==='f'||flag==='n');
        if(flag==='n')addDirect(start+i,offset,gen);
      }
    }
    requireValid(word()==='trailer'&&entries.size>0);trailer=value();
    requireValid([...trailer.keys()].every(k=>['Root','Info','Size','ID'].includes(k)));
  }else{
    xrefId=integer();requireValid(xrefId>0&&integer()===0&&word()==='obj');
    forwardReferences=true;trailer=value();forwardReferences=false;
    requireValid(trailer instanceof Map&&trailer.get('Type')==='/XRef');
    requireValid([...trailer.keys()].every(k=>['Root','Info','Size','ID','Type','W','Index','Filter','DecodeParms','Length'].includes(k)));
    const length=trailer.get('Length');requireValid(Number.isSafeInteger(length)&&length>=0);
    space();requireValid(at(b,p,'stream')&&word()==='stream');if(b[p]===13)p++;requireValid(b[p++]===10);
    requireValid(p+length<=b.length);const encoded=b.subarray(p,p+length);p+=length;
    requireValid(word()==='endstream'&&word()==='endobj');
    const bytes=decodedStream(trailer,encoded,8*1024*1024);inflatedTotal+=bytes.byteLength;
    xrefRows(trailer,bytes);
  }
  requireValid(trailer instanceof Map&&trailer.get('Root')?.ref&&Number.isSafeInteger(trailer.get('Size'))&&entries.has(trailer.get('Root').ref));
  requireValid(word()==='startxref'&&integer()===xref);
  while(p<limit&&pdfWhite(b[p]))p++;requireValid(at(b,p,'%%EOF'));p+=5;while(p<limit&&pdfWhite(b[p]))p++;requireValid(p===limit);
  const sorted=[...entries.values()].filter(row=>row.offset!==undefined&&row.offset!==xref).sort((a,d)=>a.offset-d.offset);
  requireValid(sorted.length);p=0;limit=sorted[0].offset;space();requireValid(p===limit);
  function withSource(next,start,end,operation){
    const previous={b,p,limit};b=next;p=start;limit=end;
    try{return operation();}finally{b=previous.b;p=previous.p;limit=previous.limit;}
  }
  function lengthOf(v){
    if(Number.isSafeInteger(v))return v;
    const row=entries.get(v?.ref);requireValid(row?.offset!==undefined&&row.offset!==xref);
    return withSource(b,row.offset,Math.min(xref,row.offset+128),()=>{
      requireValid(integer()===row.id&&integer()===row.gen&&word()==='obj');const n=integer();
      requireValid(word()==='endobj');return n;
    });
  }
  let pages=0;
  function remember(id,obj){
    requireValid(!objects.has(id));objects.set(id,obj);
    if(obj instanceof Map){
      const type=obj.get('Type');if(type==='/Page')pages++;
      if(type==='/Catalog'||type==='/Pages')summaries.set(id,{type,pages:obj.get('Pages')?.ref});
    }
  }
  function objectStream(row,dict,encoded){
    const count=dict.get('N'),first=dict.get('First');
    requireValid(Number.isSafeInteger(count)&&count>0&&count<=4096&&Number.isSafeInteger(first)&&first>0);
    requireValid(dict.get('DecodeParms')===undefined);
    const expected=compressed.get(row.id);requireValid(expected?.length===count);
    const ordered=Array(count);
    for(const entry of expected){
      requireValid(entry.position<count&&!ordered[entry.position]);ordered[entry.position]=entry;
    }
    const bytes=decodedStream(dict,encoded,16*1024*1024);inflatedTotal+=bytes.byteLength;
    requireValid(inflatedTotal<=64*1024*1024&&first<bytes.byteLength);
    const pairs=withSource(bytes,0,first,()=>{
      const result=[];
      for(let i=0;i<count;i++)result.push([integer(),integer()]);
      space();requireValid(p===first);return result;
    });
    for(let i=0;i<count;i++){
      const [id,offset]=pairs[i],entry=ordered[i],start=first+offset,end=i+1<count?first+pairs[i+1][1]:bytes.byteLength;
      requireValid(id===entry.id&&offset>=0&&start>=first&&start<end&&end<=bytes.byteLength);
      withSource(bytes,start,end,()=>{
        const embedded=value();space();requireValid(p===limit);
        requireValid(!(embedded instanceof Map)||!['/ObjStm','/XRef'].includes(embedded.get('Type')));
        remember(id,embedded);
      });
    }
  }
  for(let i=0;i<sorted.length;i++){
    const row=sorted[i];p=row.offset;limit=sorted[i+1]?.offset??xref;
    requireValid(integer()===row.id&&integer()===row.gen&&word()==='obj');
    const obj=value();space();
    if(obj instanceof Map&&obj.get('Subtype')==='/Image'){
      const width=obj.get('Width'),height=obj.get('Height');
      requireValid(Number.isSafeInteger(width)&&Number.isSafeInteger(height));dimensions(width,height);
    }
    let stream=null;
    if(at(b,p,'stream')){
      requireValid(obj instanceof Map&&obj.has('Length')&&word()==='stream');
      if(b[p]===13)p++;requireValid(b[p++]===10);
      const n=lengthOf(obj.get('Length'));requireValid(n>=0&&p+n<=limit);stream=b.subarray(p,p+n);p+=n;
      requireValid(word()==='endstream');
    }
    requireValid(word()==='endobj');space();requireValid(p===limit);
    const type=obj instanceof Map?obj.get('Type'):null;
    requireValid(type!=='/XRef');
    if(type==='/ObjStm'){requireValid(stream);objectStream(row,obj,stream);}else remember(row.id,obj);
  }
  for(const row of entries.values())requireValid(row.stream===undefined||objects.has(row.id));
  const catalog=summaries.get(trailer.get('Root').ref),root=objects.get(trailer.get('Root').ref);
  requireValid(pages>0&&catalog?.type==='/Catalog'&&summaries.get(catalog.pages)?.type==='/Pages');
  if(root?.get('Outlines')){
    const outlines=objects.get(root.get('Outlines').ref);requireValid(outlines instanceof Map&&outlines.size===0);
  }
}

function textContent(b){
  requireValid(b.length<=2*1024*1024);
  try{return new TextDecoder('utf-8',{fatal:true}).decode(b);}catch{invalid();}
}
function csv(b){
  const s=textContent(b);
  requireValid(s.trim().length&&!/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/u.test(s));
  let inQuotes=false,separator=null;
  for(let i=0;i<s.length;i++){
    if(s[i]==='"')inQuotes=!inQuotes;
    if(!inQuotes&&(s[i]===','||s[i]===';')){separator=s[i];break;}
    requireValid(s[i]!=='\n'&&s[i]!=='\r'&&i<16384);
  }
  requireValid(separator);
  let pos=0,columns=0,rowWidth=0,rows=0;
  for(;;){
    let from=pos,field;
    if(s[pos]==='"'){
      from=++pos;
      for(;;){
        const close=s.indexOf('"',pos);
        requireValid(close>=0&&close-from<=16384);pos=close+1;
        if(s[pos]!=='"'){field=s.slice(from,close).replaceAll('""','"');break;}
        pos++;
      }
    }else{
      while(pos<s.length&&s[pos]!==separator&&s[pos]!=='\n'&&s[pos]!=='\r'){requireValid(s[pos]!=='"'&&pos-from<16384);pos++;}
      field=s.slice(from,pos);
    }
    requireValid(!/[\r\n<>]/u.test(field));
    // Some spreadsheet readers choose the separator from the current locale.
    // Inspect both interpretations after unquoting and Unicode normalization.
    for(const fragment of field.normalize('NFKC').split(/[;,]/)){
      const cell=fragment.trimStart();
      requireValid(!/^(?:sep\s*=|#!)/i.test(cell));
      if(/^['"\x60\s]*[=+@-]/.test(cell))requireValid(/^-\d{1,16}(?:\.\d{1,12})?$/.test(cell));
    }
    requireValid(++rowWidth<=128);
    if(s[pos]===separator){pos++;continue;}
    if(!columns)columns=rowWidth;
    requireValid(columns>=2&&columns===rowWidth&&++rows<=20000);
    if(pos===s.length)break;
    if(s[pos]==='\r')pos++;
    requireValid(s[pos++]==='\n');if(pos===s.length)break;
    rowWidth=0;
  }
}
function plainText(b){
  const s=textContent(b);
  // A TXT upload is a note. Permit prose and simple lists; decline markup, shell
  // notation and program syntax. It is downloaded as inert bytes in the chat.
  requireValid(s.trim().length&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f<>$`{}|\\=]/u.test(s));
  requireValid(!/^\s*(?:#!|@echo\b|(?:import|export|function|class|const|var|eval|exec|echo|powershell|cmd|curl)\s)/im.test(s));
}
export function validateStoredFile(name,mime,bytes,kind){
  const type=validateFileDeclaration(name,mime);
  const b=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
  requireValid(b.length&&b.length<=collectionFileLimit(kind,type));
  switch(type){
    case 'application/pdf':pdf(b);break;
    case 'image/jpeg':jpeg(b);break;
    case 'image/png':png(b);break;
    case 'image/gif':gif(b);break;
    case 'image/webp':webp(b);break;
    case 'video/webm':webm(b,kind==='direct-video'?webmVideoClock(b):null);break;
    case 'text/plain':plainText(b);break;
    case 'text/csv':csv(b);break;
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      try{validateOoxml(b,type);}catch{invalid();}break;
    default:isoMedia(b,type,kind==='direct-video'?isoVideoClock(b):null);
  }return type;
}
