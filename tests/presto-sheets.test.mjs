import test from 'node:test';
import assert from 'node:assert/strict';
import {strFromU8,unzipSync} from 'fflate';
import {downloadPrestoDraft,readPrestoSheet} from '../src/client/presto-sheets.js';

test('Presto rejects unsupported, empty and oversized files before reading their contents',async()=>{
  for(const [name,size] of [['table.csv',80],['table.xlsm',80],['table.xlsx',0],['large.xlsx',5*1024*1024+1]]){
    let read=false;
    await assert.rejects(readPrestoSheet({name,size,arrayBuffer(){read=true;}},'purchases'),/\.xlsx.*5 МБ/);
    assert.equal(read,false);
  }
  await assert.rejects(readPrestoSheet(new File(['broken'],'sheet.xlsx'),'recipes'),/Не удалось прочитать XLSX/);
  await assert.rejects(readPrestoSheet(null,'unknown'),/закупки или составы/);
});

test('Presto drafts preserve numbers and store formula-like text only as literal strings',async t=>{
  let blob,download;
  const previous=globalThis.document;
  globalThis.document={createElement(tag){
    assert.equal(tag,'a');
    return {click(){download=this.download;}};
  }};
  t.after(()=>{if(previous===undefined)delete globalThis.document;else globalThis.document=previous;});
  t.mock.method(URL,'createObjectURL',value=>{blob=value;return 'blob:local';});
  t.mock.method(globalThis,'setTimeout',()=>0);
  for(const kind of ['price','recipe']){
    const rows=[['Название','Было','Стало'],['=1+1',20,32.5],['@A1','+1','-2'],['</t><f>1</f><t>','A & B','<имя>']];
    downloadPrestoDraft(kind,rows);
    assert.equal(download,'presto-'+kind+'-draft.xlsx');
    assert.equal(blob.type,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const files=unzipSync(new Uint8Array(await blob.arrayBuffer()));
    const xml=strFromU8(files['xl/worksheets/sheet1.xml']);
    assert.doesNotMatch(xml,/<f\b/);
    assert.match(xml,/<c r="A2" t="inlineStr"><is><t xml:space="preserve">=1\+1<\/t>/);
    assert.match(xml,/<c r="C2"><v>32\.5<\/v><\/c>/);
    assert.match(xml,/A &amp; B/);
    assert.match(xml,/&lt;f&gt;1&lt;\/f&gt;/);
    assert.ok(files['xl/workbook.xml']&&files['xl/_rels/workbook.xml.rels']);
  }
});

test('Presto will not download a draft with an invalid cell',()=>{
  for(const value of [Infinity,NaN,null,undefined,{},'bad\u0000text']){
    assert.throws(()=>downloadPrestoDraft('price',[['Цена'],[value]]),/значение/);
  }
});
