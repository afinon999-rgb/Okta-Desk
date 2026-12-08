import {readFileSync} from 'node:fs';
import {zipSync,zlibSync,strToU8} from 'fflate';
export const wordType='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const excelType='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export function officeFile(kind='word'){
  const word=kind==='word',main=word?'word/document.xml':'xl/workbook.xml',mime=word?wordType:excelType;
  const parts={
    '[Content_Types].xml':`<Types><Override PartName="/${main}" ContentType="${mime}.main+xml"/>${word?'':'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'}</Types>`,
    '_rels/.rels':`<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${main}"/></Relationships>`,
    [main]:word?'<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>Документ</w:t></w:r></w:p></w:body></w:document>':'<workbook><sheets><sheet name="Лист" sheetId="1"/></sheets></workbook>',
    ...(!word&&{'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c><v>12</v></c></row></sheetData></worksheet>'})
  };
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name,value])=>[name,strToU8(value)])));
}
export const mp4=readFileSync(new URL('./fixtures/blue-frame.mp4',import.meta.url));
export function pdfFile(label='Coffee recipe'){
  const content='BT /F1 18 Tf 40 40 Td ('+label+') Tj ET';
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+content.length+' >>\nstream\n'+content+'\nendstream'];
  return pdfObjects(objects);
}
export function pdfObjects(objects){
  let s='%PDF-1.4\n';const offsets=objects.map((object,i)=>{const offset=s.length;s+=(i+1)+' 0 obj\n'+object+'\nendobj\n';return offset;});
  const xref=s.length;
  return Buffer.from(s+'xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF');
}
export function pdfOutlinedFile(){
  return pdfObjects(['<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R >>','<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] >>','<< >>']);
}
export function pdfObjectStreams({catalog='',corrupt=false,predictor=false}={}){
  const compressed=[
    '<< /Type /Catalog /Pages 2 0 R'+catalog+' >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let position=0;const offsets=compressed.map(object=>{const offset=position;position+=Buffer.byteLength(object)+1;return offset;});
  const header=compressed.map((_,i)=>(i+1)+' '+offsets[i]).join(' ')+'\n',first=Buffer.byteLength(header);
  const objectBytes=zlibSync(strToU8(header+compressed.join('\n')+'\n'));
  const content='BT /F1 18 Tf 40 40 Td (Modern lesson) Tj ET',parts=[];let length=0;
  const directOffsets=new Map();append('%PDF-1.7\n');
  function append(value){const bytes=typeof value==='string'?strToU8(value):value;parts.push(bytes);length+=bytes.byteLength;}
  function direct(id,dict,stream){
    directOffsets.set(id,length);append(id+' 0 obj\n'+dict+'\n');
    if(stream){append('stream\n');append(stream);append('\nendstream\n');}
    append('endobj\n');
  }
  direct(6,'<< /Type /ObjStm /N 4 /First '+first+' /Filter /FlateDecode /Length '+objectBytes.length+' >>',objectBytes);
  direct(5,'<< /Length '+content.length+' >>',strToU8(content));
  const xref=length;directOffsets.set(7,xref);
  const rows=Buffer.alloc(8*7);
  function row(id,type,second,third){const at=id*7;rows[at]=type;rows.writeUInt32BE(second,at+1);rows.writeUInt16BE(third,at+5);}
  row(0,0,0,65535);for(let i=1;i<=4;i++)row(i,2,6,i-1);
  for(const id of [5,6,7])row(id,1,directOffsets.get(id),0);
  if(corrupt)rows[7]=3;
  let encoded=rows,decodeParms='';
  if(predictor){
    encoded=Buffer.alloc(8*8);
    for(let rowIndex=0;rowIndex<8;rowIndex++){
      encoded[rowIndex*8]=2;
      for(let column=0;column<7;column++)encoded[rowIndex*8+1+column]=(rows[rowIndex*7+column]-(rowIndex?rows[(rowIndex-1)*7+column]:0))&255;
    }
    decodeParms=' /DecodeParms << /Columns 7 /Predictor 12 >>';
  }
  const xrefBytes=zlibSync(encoded);
  direct(7,'<< /Type /XRef /Size 8 /Root 1 0 R /W [1 4 2] /Filter /FlateDecode'+decodeParms+' /Length '+xrefBytes.length+' >>',xrefBytes);
  append('startxref\n'+xref+'\n%%EOF\n');
  return Buffer.concat(parts.map(part=>Buffer.from(part)));
}
