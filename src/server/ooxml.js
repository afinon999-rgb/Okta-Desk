import {Inflate} from 'fflate';

const MiB=1024*1024;
const maxEntries=2048,maxEntry=64*MiB,maxTotal=128*MiB,maxXml=16*MiB,maxXmlTotal=64*MiB;
const crcTable=Uint32Array.from({length:256},(_,index)=>{
  let crc=index;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);return crc>>>0;
});
function invalid(){throw new Error('Unsafe or malformed OOXML package');}
function requireValid(value){if(!value)invalid();}
function decodeEntities(value){
  return value.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|amp|lt|gt|quot|apos);/gi,(match,decimal,hex)=>{
    if(decimal===undefined&&hex===undefined)return ({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'"})[match.toLowerCase()];
    const code=Number.parseInt(decimal??hex,decimal===undefined?16:10);
    return code>=0&&code<=0x10ffff?String.fromCodePoint(code):'\ufffd';
  });
}
function attributes(tag){
  const result={};
  for(const match of tag.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(["'])([\s\S]*?)\2/g))result[match[1].toLowerCase()]=decodeEntities(match[3]);
  return result;
}
function inspectRelationships(xml,root,main){
  for(const match of xml.matchAll(/<Relationship\b[^>]*>/gi)){
    const rel=attributes(match[0]),type=rel.type||'',target=(rel.target||'').trim(),external=(rel.targetmode||'').toLowerCase()==='external';
    if(rel.targetmode)requireValid(external);
    if(external){
      requireValid(/\/hyperlink$/i.test(type)&&/^(?:https?|mailto|tel):/i.test(target));
    }
    if(root&&/\/officeDocument$/i.test(type)){
      requireValid(!external&&target.replace(/^\//,'')===main);
    }
  }
}
function inspectInstructions(xml){
  for(const match of xml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?instrText\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?instrText\s*>/gi)){
    requireValid(!/\b(?:DDE|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE|MACROBUTTON|LINK|HYPERLINK)\b/i.test(decodeEntities(match[1])));
  }
  for(const match of xml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?fldSimple\b[^>]*>/gi)){
    const instruction=attributes(match[0])['w:instr']||attributes(match[0]).instr||'';
    requireValid(!/\b(?:DDE|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE|MACROBUTTON|LINK|HYPERLINK)\b/i.test(instruction));
  }
}
function inspectFormulas(xml){
  for(const match of xml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?f\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?f\s*>/gi)){
    const formula=decodeEntities(match[1]);
    requireValid(!/\b(?:WEBSERVICE|RTD|CALL|EXEC|DDE|DDEAUTO|REGISTER(?:\.ID)?)\s*\(/i.test(formula));
    requireValid(!/\[[^\]]+\.(?:xlsx|xlsm|xlsb|xls)\]/i.test(formula));
  }
}

// Inspect a deliberately passive OOXML subset. Every member is bounded, checked
// against its central-directory CRC and never extracted to disk. Office files are
// subsequently served as attachments, not interpreted by the application origin.
export function validateOoxml(buffer,type){
  const bytes=buffer instanceof Uint8Array?buffer:new Uint8Array(buffer);
  requireValid(bytes.length>=22&&bytes.length<=20*MiB);
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16=offset=>view.getUint16(offset,true),u32=offset=>view.getUint32(offset,true);
  let eocd=bytes.length-22;
  while(eocd>=Math.max(0,bytes.length-65557)&&u32(eocd)!==0x06054b50)eocd--;
  requireValid(eocd>=0&&u32(eocd)===0x06054b50&&eocd+22+u16(eocd+20)===bytes.length);
  requireValid(!u16(eocd+4)&&!u16(eocd+6)&&u16(eocd+8)===u16(eocd+10));
  const count=u16(eocd+10),directory=u32(eocd+16),directorySize=u32(eocd+12);
  requireValid(count>0&&count<=maxEntries&&count!==0xffff&&directory!==0xffffffff&&directorySize!==0xffffffff&&directory+directorySize===eocd);
  const entries=[];let offset=directory;
  for(let index=0;index<count;index++){
    requireValid(offset+46<=eocd&&u32(offset)===0x02014b50);
    const nameLength=u16(offset+28),end=offset+46+nameLength+u16(offset+30)+u16(offset+32);
    requireValid(nameLength>0&&nameLength<=512&&end<=eocd);
    let name;try{name=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(offset+46,offset+46+nameLength));}catch{invalid();}
    requireValid(!/[\\:\u0000-\u001f\u007f]/.test(name)&&!name.startsWith('/')&&!name.split('/').some(part=>!part||part==='.'||part==='..'));
    const flags=u16(offset+8),method=u16(offset+10),compressed=u32(offset+20),size=u32(offset+24),local=u32(offset+42);
    // LibreOffice and some other Office writers use a signed data descriptor
    // (general-purpose bit 3) instead of repeating sizes in the local header.
    // The central directory remains authoritative; the descriptor is checked below.
    requireValid(!(flags&~0x808)&&[0,8].includes(method)&&compressed!==0xffffffff&&size!==0xffffffff&&size<=maxEntry&&local!==0xffffffff);
    const lower=name.toLowerCase();
    requireValid(!/(?:^|\/)(?:activex|embeddings|externallinks|webextensions|customui|ctrlprops)(?:\/|$)/.test(lower));
    requireValid(!/(?:^|\/)(?:vbaproject\.bin|vbadata\.xml|connections\.xml)$/.test(lower));
    requireValid(!/\.(?:exe|dll|js|jse|vbs|vba|com|cmd|bat|ps1|msi|scr|lnk)$/i.test(name));
    entries.push({name,lower,flags,method,checksum:u32(offset+16),compressed,size,local});
    offset=end;
  }
  requireValid(offset===eocd&&new Set(entries.map(entry=>entry.lower)).size===entries.length);
  for(const entry of entries){
    const {local,name,flags,method,compressed}=entry;
    requireValid(local+30<=directory&&u32(local)===0x04034b50&&u16(local+6)===flags&&u16(local+8)===method);
    const nameEnd=local+30+u16(local+26),start=nameEnd+u16(local+28);
    requireValid(nameEnd<=directory&&start+compressed<=directory);
    try{requireValid(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(local+30,nameEnd))===name);}catch{invalid();}
    entry.start=start;entry.end=start+compressed;entry.recordEnd=entry.end;
    requireValid(method!==0||compressed===entry.size);
    if(flags&8){
      // Accept only the unambiguous signed, non-Zip64 descriptor form. Require
      // local values to be empty or identical to the central directory, then
      // bind all three descriptor values to that same directory entry.
      requireValid(entry.end+16<=directory&&u32(entry.end)===0x08074b50);
      requireValid([u32(local+14),u32(local+18),u32(local+22)].every((value,index)=>value===0||value===[entry.checksum,compressed,entry.size][index]));
      requireValid(u32(entry.end+4)===entry.checksum&&u32(entry.end+8)===compressed&&u32(entry.end+12)===entry.size);
      entry.recordEnd=entry.end+16;
    }
  }
  const ordered=[...entries].sort((a,b)=>a.local-b.local);
  requireValid(ordered[0].local===0);
  for(let index=1;index<ordered.length;index++)requireValid(ordered[index-1].recordEnd===ordered[index].local);
  requireValid(ordered.at(-1).recordEnd===directory);

  const xmlParts=new Map();let total=0,xmlTotal=0;
  for(const entry of entries){
    const isXml=/\.(?:xml|rels)$/i.test(entry.name);
    requireValid(!isXml||entry.size<=maxXml);
    total+=entry.size;requireValid(total<=maxTotal);
    if(isXml){xmlTotal+=entry.size;requireValid(xmlTotal<=maxXmlTotal);}
    const compressed=bytes.subarray(entry.start,entry.end),chunks=[];
    const decoder=isXml?new TextDecoder('utf-8',{fatal:true}):null;
    let length=0,crc=0xffffffff;
    const write=chunk=>{
      length+=chunk.length;requireValid(length<=entry.size);
      for(let index=0;index<chunk.length;index++)crc=crcTable[(crc^chunk[index])&255]^(crc>>>8);
      if(decoder)chunks.push(decoder.decode(chunk,{stream:true}));
    };
    if(entry.method===0){for(let pos=0;pos<compressed.length;pos+=32768)write(compressed.subarray(pos,pos+32768));}
    else{
      const stream=new Inflate(write),step=entry.size>entry.compressed*64?1024:16384;
      for(let pos=0;pos<compressed.length;pos+=step)stream.push(compressed.subarray(pos,pos+step),pos+step>=compressed.length);
      requireValid(compressed.length>0);
    }
    requireValid(length===entry.size&&((crc^0xffffffff)>>>0)===entry.checksum);
    if(decoder){
      let xml;try{chunks.push(decoder.decode());xml=chunks.join('');}catch{invalid();}
      requireValid(!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(xml));
      requireValid(!/<(?:[A-Za-z_][\w.-]*:)?(?:oleObject|control|activeX|embeddedPackage|altChunk|externalReference)\b/i.test(xml));
      requireValid(!/(?:macroEnabled|vnd\.ms-office\.vbaProject|activeX|oleObject)/i.test(xml));
      inspectRelationships(xml,entry.name==='_rels/.rels',type.includes('wordprocessingml')?'word/document.xml':'xl/workbook.xml');
      inspectInstructions(xml);inspectFormulas(xml);
      xmlParts.set(entry.name,xml);
    }
  }
  const main=type.includes('wordprocessingml')?'word/document.xml':'xl/workbook.xml';
  const content=xmlParts.get('[Content_Types].xml'),root=xmlParts.get('_rels/.rels'),document=xmlParts.get(main);
  requireValid(content&&root&&document);
  const expected=type+'.main+xml';
  let mainType=false;
  for(const match of content.matchAll(/<Override\b[^>]*>/gi)){
    const item=attributes(match[0]);
    if(item.partname==='/'+main)mainType=item.contenttype===expected;
  }
  requireValid(mainType);
  requireValid(/<Relationship\b[^>]*\/officeDocument[^>]*>/i.test(root));
  if(type.includes('wordprocessingml'))requireValid(/<(?:[A-Za-z_][\w.-]*:)?document\b/.test(document));
  else{
    requireValid(/<(?:[A-Za-z_][\w.-]*:)?workbook\b/.test(document));
    requireValid(entries.some(entry=>/^xl\/worksheets\/[^/]+\.xml$/i.test(entry.name)&&/<(?:[A-Za-z_][\w.-]*:)?worksheet\b/.test(xmlParts.get(entry.name)||'')));
  }
}
