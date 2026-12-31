import test from 'node:test';
import assert from 'node:assert/strict';
import {incomingPurchases} from '../src/server/presto-incoming.js';

const period={from:'2025-01-01',to:'2025-01-31',query:''};
const row='<СведТов НаимТов="Кофе &quot;Зёрна&quot;" КолТов="3" ОКЕИ_Тов="166" ЦенаТов="99.00" СтТовУчНал="350.00"/>';
const title=(rows=row)=>`<?xml version="1.0" encoding="windows-1251"?>
<Файл ВерсФорм="5.03" ИдФайл="ON_NSCHFDOPPR_test">
  <Документ Функция="СЧФДОП" ДатаИнфПр="30.01.2025">
    <СвСчФакт ДатаДок="02.01.2025">
      <СвПрод><ИдСв><СвЮЛУч НаимОрг="Кофе &amp; Ко" ИННЮЛ="private"/></ИдСв></СвПрод>
      <СвПокуп><ИдСв><СвЮЛУч НаимОрг="Покупатель"/></ИдСв></СвПокуп>
      <ДенИзм КодОКВ="643"/>
    </СвСчФакт>
    <ТаблСчФакт>${rows}</ТаблСчФакт>
  </Документ>
</Файл>`;
const file=(id,change={})=>({Тип:'УпдСчфДоп',Направление:'Входящий',Служебный:'Нет',
  Подпись:[{Сертификат:{ФИО:'private'}}],Файл:{Ссылка:'https://example.invalid/'+id},...change});
const entry=(id='a',change={})=>({Идентификатор:id,Дата:'02.01.2025',Тип:'ДокОтгрВх',Направление:'Входящий',
  Удален:'Нет',Состояние:{Код:7},Вложение:[file(id)],...change});
function fixture(docs,xml=()=>title(),read=doc=>doc,more='Нет'){
  const calls=[],downloads=[];
  return {calls,downloads,
    async edo(method,params){
      calls.push([method,params]);
      if(method==='СБИС.СписокДокументов')return {Документ:docs,Навигация:{ЕстьЕще:more}};
      return read(docs.find(d=>d.Идентификатор===params.Документ.Идентификатор));
    },
    async invoiceXml(url){downloads.push(url);return xml(url);}
  };
}

test('list by period, then read the current package and use only a seller UPD with VAT-inclusive totals',async()=>{
  const get=fixture([entry('a',{Вложение:[file('incomplete')]})],()=>title(),()=>({
    Документ:entry('a',{Состояние:{Код:'7'},Вложение:[
      file('notice',{Служебный:'Да',Тип:'Извещение'}),file('customer',{Тип:'УпдСчфДопПокуп'}),
      file('correction',{Тип:'УкдКсчфДис'}),file('a')]})
  }));
  const result=await incomingPurchases(get,{...period,query:'зерна  КОФЕ'});
  assert.deepEqual(get.calls,[
    ['СБИС.СписокДокументов',{Фильтр:{Тип:'ДокОтгрВх',Направление:'Входящий',
      ДатаС:'01.01.2025',ДатаПо:'31.01.2025',Навигация:{РазмерСтраницы:'10'}}}],
    ['СБИС.ПрочитатьДокумент',{Документ:{Идентификатор:'a'}}]
  ]);
  assert.deepEqual(get.downloads,['https://example.invalid/a']);
  assert.deepEqual(result,{items:[{name:'Кофе "Зёрна"',day:'2025-01-02',supplier:'Кофе & Ко',
    quantity:3,unit:'кг',price:350/3}],checked:1,skipped:0,partial:false});
});

test('legacy UPD, supplier labels, fractional quantities, custom units, newest first',async()=>{
  const old=`<Файл ВерсФорм="5.01"><Документ Функция="ДОП"><СвСчФакт ДатаСчФ='14.01.2025' КодОКВ='643'>
    <СвПрод><ИдСв><СвИП><ФИО Фамилия='Тестов' Имя='Лишнее'/></СвИП></ИдСв></СвПрод></СвСчФакт>
    <ТаблСчФакт><СведТов НаимТов='Сироп &#x41; &#38; Б' КолТов='0.25' СтТовУчНал='20.05'>
    <ДопСведТов НаимЕдИзм='бут.' ПрТовРаб='1'/></СведТов></ТаблСчФакт></Документ></Файл>`;
  const get=fixture([entry(),entry('b',{Вложение:[file('b',{Тип:'УпдДоп'})]})],url=>url.endsWith('b')?old:title());
  const result=await incomingPurchases(get,period);
  assert.equal(result.partial,false);
  assert.equal(result.items.length,2);
  assert.deepEqual(result.items[0],{name:'Сироп A & Б',day:'2025-01-14',supplier:'ИП Тестов',
    unit:'бут.',quantity:0.25,price:80.2});
});

test('only signed complete incoming shipments, including after a change of state',async()=>{
  const docs=[entry('a',{Удален:'Да'}),entry('b',{Направление:'Исходящий'}),entry('c',{Тип:'CorrIn'}),
    entry('d',{Состояние:{Код:22}}),entry('e',{Состояние:{Код:7,НеполнаяОбработка:'Да'}}),
    entry('f',{Вложение:[file('f',{Подпись:[]})]}),entry('g'),entry('h',{Состояние:{Код:1}})];
  const get=fixture(docs,undefined,d=>d.Идентификатор==='g'?{...d,Состояние:{Код:'9'}}:d);
  assert.deepEqual(await incomingPurchases(get,period),{items:[],partial:true,checked:8,skipped:8});
  assert.equal(get.downloads.length,0);
  assert.equal(get.calls.length,3);
});

test('do not use corrections, non-ruble totals, inapplicable dates, malformed or truncated files',async()=>{
  const xml=title();
  for(const sample of [xml.replace('643','978'),xml.replace('СЧФДОП','СЧФ'),xml.replace('СЧФДОП','КСЧФДИС'),
    xml.replace('02.01','02.02'),xml.replace('ДенИзм','Валюта'),xml.replace('<СвПрод>','<ИспрДок НомИспр="1"/><СвПрод>'),
    xml.replace('ON_NSCHFDOPPR','ON_NSCHFDOPPOK'),xml.replace('ДатаДок=','ИмяФайлИспрПрод="other" ДатаДок='),
    xml.slice(0,-5),xml.replace('Кофе &amp;','Кофе &unknown;'),title('<!--'+row+'--><![CDATA['+row+']]>')]){
    const result=await incomingPurchases(fixture([entry()],()=>sample),period);
    assert.deepEqual(result,{items:[],checked:1,skipped:1,partial:true});
  }
});

test('valid siblings survive bad quantities, totals, services and absent units with a visible partial result',async()=>{
  const valid=['166','163','112','111','796'].map(code=>row.replace('166',code));
  const bad=[row.replace('КолТов="3"','КолТов="0"'),row.replace('350.00','-10'),row.replace('350.00','1e2'),
    row.replace('СтТовУчНал','СтТовБезНДС'),row.replace('ОКЕИ_Тов','КодТов'),
    row.replace('/>','><ДопСведТов ПрТовРаб="3"/></СведТов>')];
  const result=await incomingPurchases(fixture([entry()],()=>title([...valid,...bad].join(''))),period);
  assert.deepEqual(result.items.map(x=>x.unit),['кг','г','л','мл','шт']);
  assert.equal(result.partial,true);
  assert.equal(result.skipped,1);
});

test('ten packages maximum, duplicates excluded and missing pages reported',async()=>{
  const docs=Array.from({length:11},(_,i)=>entry(String(i)));
  const get=fixture(docs);
  const result=await incomingPurchases(get,period);
  assert.equal(result.checked,10);
  assert.equal(get.downloads.length,10);
  assert.equal(result.items.length,1);
  assert.equal(result.skipped,9);
  assert.equal(result.partial,true);
  const page=fixture([entry()],undefined,undefined,'Да');
  assert.equal((await incomingPurchases(page,period)).partial,true);
  const repeated=fixture([entry(),entry()]);
  assert.equal((await incomingPurchases(repeated,period)).items.length,1);
  assert.equal(repeated.downloads.length,1);
});

test('read and download failures stay local, failed list never becomes an empty success',async()=>{
  const get=fixture([entry('a'),entry('b'),entry('c')],url=>{
    if(url.endsWith('a'))throw Error('download failed');
    return title();
  },d=>{
    if(d.Идентификатор==='b')throw Error('missing');
    return d;
  });
  const result=await incomingPurchases(get,period);
  assert.equal(result.items.length,1);
  assert.equal(result.skipped,2);
  assert.equal(result.partial,true);
  await assert.rejects(incomingPurchases({edo:async()=>({})},period),{status:502});
  await assert.rejects(incomingPurchases({edo:async()=>{throw Error('no access');}},period),/no access/);
  assert.deepEqual(await incomingPurchases(fixture([]),period),{items:[],partial:false,checked:0,skipped:0});
  assert.deepEqual(await incomingPurchases(fixture([entry()]),{...period,query:'чай'}),{items:[],partial:false,checked:1,skipped:0});
});

test('calendar errors and periods exceeding 31 inclusive days fail before any calls',async()=>{
  const get=fixture([]);
  for(const bad of [{to:'2025-02-01'},{from:'2025-02-01'},{from:'2025-01-32'},{query:7}]){
    await assert.rejects(incomingPurchases(get,{...period,...bad}),{status:400});
  }
  assert.equal(get.calls.length,0);
});
