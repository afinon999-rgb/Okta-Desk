import test from 'node:test';
import assert from 'node:assert/strict';
import {validateFileDeclaration,validateStoredFile} from '../src/server/file-safety.js';
import {zipSync,strToU8} from 'fflate';
import {mp4,pdfObjects,pdfFile,pdfObjectStreams,pdfOutlinedFile,officeFile} from './media-samples.mjs';

const rejected=fn=>assert.throws(fn,e=>e.status===415);
test('upload declarations require a known extension, a compatible MIME and a plain filename',()=>{
  assert.equal(validateFileDeclaration('Сентябрь.Отчёт.PDF','application/octet-stream'),'application/pdf');
  assert.equal(validateFileDeclaration('Напоминания.txt','text/plain; charset=UTF-8'),'text/plain');
  assert.equal(validateFileDeclaration('Таблица.xlsx','application/zip'),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  for(const [name,type] of [['file.jpg','text/html'],['icons.svg','image/svg+xml'],['book.xls','application/octet-stream'],
    ['file.pdf.exe','application/pdf'],['nested/file.pdf','application/pdf'],['file.pdf ','application/pdf'],['unsafe\u202ename.jpg','image/jpeg']])
    rejected(()=>validateFileDeclaration(name,type));
});

test('readable Russian UTF-8 notes pass; binary data, markup and damaged text do not pass as notes',()=>{
  const scan=text=>validateStoredFile('Памятка.txt','text/plain',Buffer.from(text));
  assert.equal(scan('До 9:00 приготовить молоко.\n1. Заказать 2 л.\n'),'text/plain');
  for(const body of ['<section>Памятка</section>','#! sample','first\0line',Buffer.from([0xff,0xfe,0x23])])rejected(()=>scan(body));
});

test('valid static classic-xref PDF passes; ambiguous revisions and non-passive document features fail closed',()=>{
  assert.equal(validateStoredFile('меню.pdf','application/pdf',pdfFile('Coffee menu')),'application/pdf');
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count 1 /Kids [3 0 R] >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>'];
  const scan=b=>validateStoredFile('menu.pdf','application/pdf',b);
  for(const safeMarker of ['/AA null','/Open#41ction null','/AcroForm null','/Names null','/XFA null','/Unexpected null','/Encrypt null','/Metadata null'])
    rejected(()=>scan(pdfObjects([objects[0].replace('>>',safeMarker+' >>'),...objects.slice(1)])));
  for(const safeMarker of ['EmbeddedFile','ObjStm','Obj#53tm','Filespec','Action','XRef'])
    rejected(()=>scan(pdfObjects([...objects,'<< /Type /'+safeMarker+' >>'])));
  rejected(()=>scan(pdfObjects([...objects,'<< /Filter /Crypt /Length 0 >>\nstream\n\nendstream'])));
  rejected(()=>scan(pdfObjects([...objects,'<< /Length 35 >>\nstream\na\nendstream'])));
  const sample=pdfFile();
  rejected(()=>scan(sample.subarray(0,sample.length-12)));
  rejected(()=>scan(Buffer.concat([sample,Buffer.from('trailing bytes')])));
  rejected(()=>scan(Buffer.from(sample.toString().replace(/startxref\n\d+/,'startxref\n13'))));
  rejected(()=>scan(Buffer.from('%PDF-1.7\nNotes\n%%EOF')));
});

test('passive object/xref streams and an empty outline pass; malformed indexes and active compressed objects do not',()=>{
  assert.equal(validateStoredFile('modern.pdf','application/pdf',pdfObjectStreams(),'training'),'application/pdf');
  assert.equal(validateStoredFile('predictor.pdf','application/pdf',pdfObjectStreams({predictor:true}),'training'),'application/pdf');
  assert.equal(validateStoredFile('outline.pdf','application/pdf',pdfOutlinedFile(),'training'),'application/pdf');
  rejected(()=>validateStoredFile('bad-xref.pdf','application/pdf',pdfObjectStreams({corrupt:true}),'training'));
  rejected(()=>validateStoredFile('active.pdf','application/pdf',pdfObjectStreams({catalog:' /OpenAction 5 0 R'}),'training'));
  const trailing=Buffer.concat([pdfObjectStreams(),Buffer.from('trailing')]);
  rejected(()=>validateStoredFile('trailing.pdf','application/pdf',trailing,'training'));
});

const wordType='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const excelType='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
function officePackage(kind,changes={}){
  const word=kind==='word',main=word?'word/document.xml':'xl/workbook.xml',mime=word?wordType:excelType;
  const parts={
    '[Content_Types].xml':`<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/${main}" ContentType="${mime}.main+xml"/>${word?'':'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'}</Types>`,
    '_rels/.rels':`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${main}"/></Relationships>`,
    [main]:word?'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Инструкция</w:t></w:r></w:p></w:body></w:document>':
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Остатки" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ...(!word&&{'xl/worksheets/sheet1.xml':'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Молоко</t></is></c><c r="B1"><v>12</v></c></row></sheetData></worksheet>'})
  };
  for(const [name,value] of Object.entries(changes)){
    if(value===null)delete parts[name];else parts[name]=value;
  }
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name,value])=>[name,typeof value==='string'?strToU8(value):value])),{level:6});
}
test('DOCX and XLSX pass as bounded passive OOXML, including generic browser MIME declarations',()=>{
  for(const [kind,name,mime] of [['word','Инструкция.docx',wordType],['excel','Остатки.xlsx',excelType]]){
    const sample=officePackage(kind);
    assert.equal(validateStoredFile(name,mime,sample,'training'),mime);
    assert.equal(validateStoredFile(name,'application/octet-stream',sample,'invoices'),mime);
    assert.equal(validateStoredFile(name,'application/zip',sample,'training'),mime);
    rejected(()=>validateStoredFile(name,mime,sample.subarray(0,sample.length-10),'training'));
    rejected(()=>validateStoredFile(name,mime,Buffer.concat([sample,Buffer.from('tail')]),'training'));
  }
});
test('signed ZIP data descriptors from common Office writers pass with independent CRC and size checks',()=>{
  for(const [kind,name,mime] of [['word','Инструкция.docx',wordType],['excel','Остатки.xlsx',excelType]]){
    const sample=officeFile(kind,true);
    assert.equal(validateStoredFile(name,mime,sample,'training'),mime);
    const descriptor=sample.indexOf(Buffer.from([0x50,0x4b,0x07,0x08]));assert(descriptor>0);
    for(const offset of [4,8,12]){
      const damaged=Buffer.from(sample);damaged.writeUInt32LE((damaged.readUInt32LE(descriptor+offset)^1)>>>0,descriptor+offset);
      rejected(()=>validateStoredFile(name,mime,damaged,'training'));
    }
    const localSize=Buffer.from(sample);localSize.writeUInt32LE(1,22);
    rejected(()=>validateStoredFile(name,mime,localSize,'training'));
  }
});
test('OOXML rejects active content, dangerous links, external formulas, traversal and checksum damage',()=>{
  rejected(()=>validateStoredFile('bad.docx',wordType,officePackage('word',{'word/vbaProject.bin':Buffer.from('macro')}),'training'));
  rejected(()=>validateStoredFile('bad.docx',wordType,officePackage('word',{'word/document.xml':'<!DOCTYPE w:document [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document xmlns:w="urn:w"><w:body>&xxe;</w:body></w:document>'}),'training'));
  rejected(()=>validateStoredFile('bad.docx',wordType,officePackage('word',{'word/document.xml':'<w:document xmlns:w="urn:w"><w:body><w:fldSimple w:instr=" DDEAUTO cmd /c calc "/></w:body></w:document>'}),'training'));
  rejected(()=>validateStoredFile('bad.docx',wordType,officePackage('word',{'word/_rels/document.xml.rels':'<Relationships><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://evil.test/x" TargetMode="Extern&#97;l"/></Relationships>'}),'training'));
  rejected(()=>validateStoredFile('bad.docx',wordType,officePackage('word',{'word/_rels/document.xml.rels':'<Relationships><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/></Relationships>'}),'training'));
  rejected(()=>validateStoredFile('bad.docx',wordType,officePackage('word',{'../outside.xml':'<x/>'}),'training'));
  rejected(()=>validateStoredFile('bad.xlsx',excelType,officePackage('excel',{'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c><f>WEBSERVICE("https://evil.test")</f></c></row></sheetData></worksheet>'}),'training'));
  rejected(()=>validateStoredFile('bad.xlsx',excelType,officePackage('excel',{'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row><c><f>[other.xlsx]Sheet1!A1</f></c></row></sheetData></worksheet>'}),'training'));
  const damaged=Buffer.from(officePackage('word')),central=damaged.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));
  assert(central>0);damaged.writeUInt32LE((damaged.readUInt32LE(central+16)^1)>>>0,central+16);
  rejected(()=>validateStoredFile('bad.docx',wordType,damaged,'training'));
});

test('photos and videos have matching headers and framed content, not just an extension or leading magic',()=>{
  const samples=[['photo.jpg','image/jpeg',jpeg],['photo.png','image/png',png],['photo.gif','image/gif',gif],['photo.webp','image/webp',webp],
    ['photo.avif','image/avif',avif],['clip.webm','video/webm',webm],['clip.mp4','video/mp4',mp4]];
  for(const [name,type,data] of samples){
    assert.equal(validateStoredFile(name,type,data),type,name);
    rejected(()=>validateStoredFile(name,type,data.subarray(0,12)));
    rejected(()=>validateStoredFile(name,type,Buffer.concat([data,Buffer.from('extra')])));
    rejected(()=>validateStoredFile(name,type,Buffer.from('Just a note')));
  }
  const crc=Buffer.from(png);crc[30]^=1;rejected(()=>validateStoredFile('broken.png','image/png',crc));
  rejected(()=>validateStoredFile('report.pdf','application/pdf',png));
});

// Single-frame blue images and a VP8 WebM produced with Pillow and FFmpeg.
const jpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCOALiMf//Z','base64');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFUlEQVR42mNkYPjPwMDAwMDAxAADABErAQNsUymkAAAAAElFTkSuQmCC','base64');
const gif=Buffer.from('R0lGODdhAwACAIEAAAAA/wAAAAAAAAAAACwAAAAAAwACAAAIBgABCBwYEAA7','base64');
const webp=Buffer.from('UklGRjoAAABXRUJQVlA4IC4AAACQAQCdASoDAAIAAUAmJaACdLoAA5gA/vtV4/+lwf/S4P/pcH/pcH8bss4bpAAA','base64');
const avif=Buffer.from('AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAKgAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAwAAAAIAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAMm1kYXQSAAoIGAQrRAQ0GhAyHBTHh4ZlAgggnlAAAABIWtlc1i/6xF+Eq3Q20IA=','base64');
const webm=Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAH/EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggHp7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhARAAAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIGuIyeof3DS2cgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QCYloA4JCwgRC6gRCagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYxLjcuMTAzc3PWY8CLY8WIGuIyeof3DS1nyKFFo4dFTkNPREVSRIeUTGF2YzYxLjE5LjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAwLjA0MDAwMDAwMAAfQ7Z1weeBAKO8gQAAgLACAJ0BKhAAEAAARwiFhYiFhIgCAgJ1qgP4Agz9KAD+/00S//xYV/FhX8WFf/FhX/z8zu3F/OYAHFO7a5G7j7OBALeK94EB8YIBo/CBAw==','base64');

test('CSV accepts bounded UTF-8 inventory rows with either separator and rejects spreadsheet instructions',()=>{
  const scan=s=>validateStoredFile('Остатки.csv','text/csv',Buffer.from(s));
  assert.equal(scan('Точка;Наименование;Количество\r\nКМВ;"Сироп ""Орех""";18\r\nДомодедово;Термометр;-2\r\n'),'text/csv');
  assert.equal(scan('Точка,Товар\nКМВ,"Сыр, мягкий"\n'),'text/csv');
  assert.equal(scan('Товар,Остаток\nЗерно,0'),'text/csv');
  for(const field of ['=маркер','  +маркер','@метка','-метка','＝метка','обычно;=маркер',"''=маркер",'\tметка','\u200bметка','строка\nметка'])
    rejected(()=>scan('Точка,Остаток\nКМВ,"'+field+'"'));
  for(const bad of ['sep=;\n','Точка;Товар\nКМВ;Сыр;5','Точка,Остаток\nКМВ,"сыр','Заголовок;Данные\nX;"ok"бок','Точка;Товар\rX;Y',Buffer.from([0xff,0xe2])])
    rejected(()=>scan(bad));
});
