import assert from 'node:assert/strict';
import test from 'node:test';
import {dateInputError,displayDate,editDateText,readDateText} from '../src/client/date-value.js';

test('eight taps on a numeric keyboard and pasted Russian or ISO dates produce the same date',()=>{
  let value='';
  for(const digit of '29022000')value=editDateText(value+digit);
  assert.equal(value,'29.02.2000');
  for(const text of [value,'29022000','29/02/2000','29-02-2000','2000-02-29',' 29.02.2000 '])assert.equal(readDateText(text),'2000-02-29');
  assert.equal(readDateText('1.9.1990'),'1990-09-01');
  assert.equal(displayDate('1990-09-01'),'01.09.1990');
  assert.equal(readDateText('01.01.0001'),'0001-01-01');
});

test('deletion keeps partial edits, and incomplete or impossible dates cannot become valid payloads',()=>{
  assert.equal(editDateText('29.0',true),'29.0');assert.equal(editDateText('29',true),'29');
  for(const text of ['','29.02.1900','31.04.2004','00.01.2000','01.13.2000','15.06.199','01.01.0000','01.01.20004','a12.01.2000']){
    assert.equal(readDateText(text),'');assert(dateInputError(text,undefined,undefined,true));
  }
  assert.equal(dateInputError('',undefined,undefined,false),'');
});

test('birthday, shift and range limits use calendar dates and show Russian limits',()=>{
  const min='2000-01-01',max='2026-11-27';
  assert.equal(dateInputError('27.11.2026',min,max,true),'');assert.equal(dateInputError('01.01.2000',min,max,true),'');
  assert.match(dateInputError('31.12.1999',min,max,true),/01\.01\.2000/);
  assert.match(dateInputError('28.11.2026',min,max,true),/27\.11\.2026/);
});
