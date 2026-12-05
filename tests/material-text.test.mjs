import test from 'node:test';
import assert from 'node:assert/strict';
import {baseStyle,plainMaterialText,readMaterialText,runSlice,validMaterialText,writeMaterialText} from '../src/material-text.js';

test('legacy numbering, selected-word formatting and table cells round-trip as text',()=>{
  const text='1. Первая строка\nТекст автора';
  assert.equal(writeMaterialText(readMaterialText(text).runs),text);
  const runs=readMaterialText(text).runs;
  const formatted=[...runSlice(runs,0,3),...runSlice(runs,3,9).map(r=>({...r,bold:true,color:'green',size:'large'})),...runSlice(runs,9,Infinity)];
  const table=[['Товар','Количество'],['Чашка','2']];
  const url='https://drive.google.com/file/d/synthetic/view';
  const stored=writeMaterialText(formatted,table,url);
  assert(validMaterialText(stored,16000,true));assert(!validMaterialText(stored,16000,false));
  assert.deepEqual(readMaterialText(stored).table,table);assert.equal(readMaterialText(stored).runs[1].text,'Первая');
  assert.equal(plainMaterialText(stored),text+'\nТовар · Количество\nЧашка · 2\n'+url);
  assert.equal(plainMaterialText(writeMaterialText([{...baseStyle,text:'2. Авторский номер'}])),'2. Авторский номер');
});
