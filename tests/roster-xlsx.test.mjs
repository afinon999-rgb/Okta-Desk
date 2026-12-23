import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRosterProjection} from '../src/server/roster-xlsx.js';
import {makeRosterWorkbook} from './fixtures/roster-xlsx.mjs';

const start = '2031-12-28', end = '2032-01-05';

test('rolling calendar crosses the year, excludes both ends outside its window and keeps author codes', () => {
  const bytes = makeRosterWorkbook(start, {
    bar: {staff:[['Участник А',['У','В','Уо','У+во','ФО','Р','В','У'],[0,1,1,1,0,0,0,0]]]},
    kitchen: {staff:[['Работник А',[1,0.5,'0.5в','0,5у',1,1,'ЗЦ',0.5],[1,1,1,1,1,1,4,1]]]}
  });
  const {assignments,rows,diagnostics} = parseRosterProjection(bytes,'2031-12-30','2032-01-05');
  assert.equal(rows.length,12);
  assert.deepEqual(diagnostics.excluded,[]);
  const get = day => assignments.find(a => a.date === day && a.department === 'kitchen');
  assert.equal(get('2031-12-30').duration,0.5);
  assert.equal(get('2031-12-31').mark,'0,5у');
  assert.equal(get('2032-01-01').shift,'full');
  assert.equal(get('2032-01-03').shift,'custom');
  assert.equal(get('2032-01-04').shift,'half');
  assert.equal(rows.find(a => a.code === 'У+во').branch,'kirova');
  assert.ok(rows.every(a => Object.keys(a).sort().join(',') === 'area,branch,code,day,name'));
  assert.equal(parseRosterProjection(bytes,'2032-01-01','2032-01-02').rows.length,2);
});

test('colors come from marks, multiple rich-text colors quarantine the whole mark and Essentuki is independent of font', () => {
  const mixed = {type:'t="s"',xml:'<v>0</v>'};
  const bytes = makeRosterWorkbook(start,{
    files:{'xl/sharedStrings.xml':'<sst><si><r><t>У+</t></r><r><rPr><color rgb="FF9900FF"/></rPr><t>во</t></r></si></sst>'},
    bar:{staff:[['Участник А',[mixed,'В','У','-'],[0,1,2,0]]]},
    kitchen:{staff:[['Участник Б',['+1ч','Неопл',{xml:'<f>SUM(B1)</f><v>1</v>'}]]]},
    ess:{staff:[['Участник В',['У','ФО'],2]]}
  });
  const {assignments,diagnostics:{excluded}} = parseRosterProjection(bytes,start,end);
  assert.deepEqual(assignments.map(x => x.venue).sort(),['essentuki','essentuki','kirova']);
  assert.deepEqual(excluded.map(x => x.reason).sort(),['mixed_color','unmapped_color','unrecognized_mark','unrecognized_mark']);
  assert.equal(excluded.find(e => e.reason === 'unmapped_color').color,'#0000FF');
  assert.ok(!JSON.stringify(excluded).includes('Неопл'));
});

test('two source rows cannot be silently bound to one employee identity at the same point', () => {
  const books = makeRosterWorkbook(start,{
    bar:{staff:[['Участник А',['У']],['участник а',[null,'В']],['Участник Б',['В']]]}
  });
  const {assignments,diagnostics} = parseRosterProjection(books,start,end);
  assert.equal(assignments.filter(a => a.source.sheet === 'Бар').length,1);
  assert.deepEqual(diagnostics.excluded.map(x => x.reason),['ambiguous_employee','ambiguous_employee']);
});

test('malformed calendar and corrupted zip cannot clear a valid published snapshot', () => {
  assert.throws(() => parseRosterProjection(makeRosterWorkbook(start,{bar:{badHeader:true}}),start,end));
  assert.throws(() => parseRosterProjection(makeRosterWorkbook(start),'2031-02-31',end));
  const bytes = makeRosterWorkbook(start);
  assert.throws(() => parseRosterProjection(bytes.subarray(0,100),start,end));
  const data = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const centralDirectory = data.getUint32(bytes.length-22+16,true);
  // Advertise one output byte for the workbook part. Inflation must stop on actual output.
  data.setUint32(centralDirectory+24,1,true);
  assert.throws(() => parseRosterProjection(bytes,start,end));
});

test('unlabelled Saturdays after an established weekly totals block keep their dates; unknown blocks cannot shift the roster',()=>{
  const anchor='2032-01-03'; // Saturday.
  function weeklySheet(area,{changed=false,blank=false,skippedDay=false}={}){
    const num=[],week=[],staff=[];
    function literal(col,row,value){
      return value===undefined?'':'<c r="'+col+row+'" t="inlineStr"><is><t>'+value+'</t></is></c>';
    }
    let position=1;
    function add(day,weekday,mark){
      const col=String.fromCharCode(65+position++);
      num.push(literal(col,2,day));week.push(literal(col,3,weekday));staff.push(literal(col,4,mark));
    }
    for(let i=0;i<16;i++){
      if(i===7||i===14){
        const totals=area==='bar'?['Б','О','Ч']:['Кухня','Цех',undefined];
        for(const [k,name] of totals.entries()){
          const label=blank?undefined:changed&&i===14&&k===0?'Другое':name;
          add(area==='bar'?undefined:label,area==='bar'?label:undefined,area==='bar'?'У':'1');
        }
      }
      const weekdays=['Сб','Вс','Пн','Вт','Ср','Чт','Пт'];
      add(String(i+3+(skippedDay&&i===14?1:0)),i<14?weekdays[i%7]:undefined,
        i===14?(area==='bar'?'В':'1'):i===15?(area==='bar'?'У':'0.5'):undefined);
    }
    return '<worksheet><sheetData><row r="1">'+literal('B',1,'Январь 2032')+'</row><row r="2">'+num.join('')+
      '</row><row r="3">'+week.join('')+'</row><row r="4">'+literal('A',4,'Участник')+staff.join('')+'</row></sheetData></worksheet>';
  }
  function parse(options){
    const files={'xl/worksheets/sheet1.xml':weeklySheet('bar',options),'xl/worksheets/sheet3.xml':weeklySheet('kitchen',options)};
    return parseRosterProjection(makeRosterWorkbook(anchor,{files}),'2032-01-17','2032-01-19').rows;
  }
  assert.deepEqual(parse().map(r=>[r.day,r.area,r.code]).sort(),[
    ['2032-01-17','bar','В'],['2032-01-17','kitchen','1'],['2032-01-18','bar','У'],['2032-01-18','kitchen','0.5']
  ]);
  for(const error of [{changed:true},{blank:true},{skippedDay:true}])assert.throws(()=>parse(error),/Unrecognized schedule layout/);
});

test('only the reviewed unpaid morning half is projected from literal kitchen shift cells',()=>{
  const bytes=makeRosterWorkbook(start,{
    bar:{staff:[['Участник Б',['0.5унеопл']]]},
    kitchen:{staff:[['Участник К',['0.5унеопл','0,5УНЕОПЛ','0.5внеопл','0.5у 500','неопл','0.5у','0,5у неопл ','0.5 У\u00a0неопл'],1],['Участник Д',['1 НЕОПЛ '],1]]}
  });
  const {assignments,diagnostics}=parseRosterProjection(bytes,start,end);
  assert.deepEqual(assignments.filter(a=>a.employee==='Участник К').map(a=>[a.mark,a.shift,a.duration]),
    [['0.5унеопл','half',0.5],['0,5УНЕОПЛ','half',0.5],['0.5у','half',0.5],
      ['0,5унеопл','half',0.5],['0.5Унеопл','half',0.5]]);
  const full=assignments.find(a=>a.employee==='Участник Д');
  assert.deepEqual([full.mark,full.shift,full.duration],['1НЕОПЛ','full',1]);
  assert.equal(diagnostics.excluded.filter(e=>e.reason==='unrecognized_mark').length,4);
  assert.ok(!JSON.stringify(diagnostics).includes('500'));
});

test('second dated kitchen block survives unnamed shift and formula rows without assigning them or reading the footer',async()=>{
  const {unzipSync,strFromU8}=await import('fflate');
  const extract=bytes=>strFromU8(unzipSync(bytes)['xl/worksheets/sheet3.xml']).match(/<sheetData>([\s\S]*)<\/sheetData>/)[1];
  const first=extract(makeRosterWorkbook('2031-12-28',{kitchen:{staff:[['Первая группа',[1],3]]}}));
  const following=Array.from({length:9},(_,i)=>['Работник '+String.fromCharCode(1040+i),[i===8?'ЗЦ':1],i===8?4:2]);
  const second=extract(makeRosterWorkbook('2032-01-04',{kitchen:{staff:[
    ['', [1,{xml:'<f>SUM(B4:B5)</f><v>1</v>'},7,'пометка'],3],
    ['', [{xml:'<f>SUM(B4:B5)</f><v>1</v>'}],2],...following,['Итого',[1],3],['После подвала',[1],3]
  ]}})).replace(/r="([A-Z]*)(\d+)"/g,(_m,col,row)=>'r="'+col+(Number(row)+10)+'"');
  const result=parseRosterProjection(makeRosterWorkbook('2031-12-28',{files:{'xl/worksheets/sheet3.xml':'<worksheet><sheetData>'+first+second+'</sheetData></worksheet>'}}),'2031-12-28','2032-01-12');
  const kitchen=result.rows.filter(row=>row.area==='kitchen');
  assert.equal(kitchen.filter(row=>row.day==='2032-01-04').length,9);assert.ok(kitchen.every(row=>row.name));assert.ok(!kitchen.some(row=>row.name==='После подвала'));
  const issue=result.diagnostics.review.find(row=>row.reason==='unsupported_employee');assert.deepEqual(issue,{sheet:'Кухня',cell:'B14',day:'2032-01-04',area:'kitchen',reason:'unsupported_employee'});
  assert.equal(result.diagnostics.review.filter(row=>row.reason==='unsupported_employee').length,1);
});
