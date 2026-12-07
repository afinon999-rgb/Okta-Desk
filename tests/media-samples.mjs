import {readFileSync} from 'node:fs';
import {zipSync,strToU8} from 'fflate';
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
