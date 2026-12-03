import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(new URL('../scripts/staff-sheet-output.py',import.meta.url));
const today=new Date(Date.now()+3*3600000).toISOString().slice(0,10);
const [y,m,d]=today.split('-').map(Number);
const end=new Date(Date.UTC(y,m+3,0));
end.setUTCDate(Math.min(d,end.getUTCDate()));
const until=end.toISOString().slice(0,10);
const order=['day','branch','source','area','code','name'];
const config={destinationSpreadsheetId:'syntheticStaff',sourceSpreadsheetId:'syntheticArchive',managedSheetIds:{kirova:14,oktyabrya:16,essentuki:19}};
const blankProps={sheetId:14,title:'Sheet1',sheetType:'GRID',gridProperties:{columnCount:26,rowCount:1000}};
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'okta-staff-sheet-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const put=(file,value)=>writeFileSync(join(dir,file+'.json'),JSON.stringify(value));
  const read=file=>JSON.parse(readFileSync(join(dir,file+'.json'),'utf8'));
  const run=(...extra)=>spawnSync('python3',[script,'--input','input.json','--config','config.json','--metadata','tabs.json',...extra],{cwd:dir,encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  const build=(...args)=>run('--output','batch.json','--latest-meta','latest.json',...args);
  const metadata={spreadsheetId:config.destinationSpreadsheetId,sheets:[{properties:blankProps,data:[{}]}]};
  const blank={spreadsheetId:config.destinationSpreadsheetId,valueRanges:[{range:"'Sheet1'!A1:Z1000"}]};
  function setRows(fields){
    const rows=fields.map(([branch,source,area,code,name,day=today],i)=>({row_no:i+1,day,branch,source,area,code,name}));
    const digest=createHash('sha256').update(JSON.stringify([today,until,rows.map(r=>order.map(k=>r[k]))])).digest('hex');
    const meta={revision:3,row_count:rows.length,first_day:today,end_day:until,digest};
    put('input',{rows,meta,metaAfterRead:meta});put('latest',meta);
  }
  put('config',config);put('tabs',metadata);put('blank',blank);
  return {put,read,build,run,setRows,metadata,blank};
}
function snapshot(requests,baseline){
  const sheets=structuredClone(baseline?.tabs.sheets||[]),valueRanges=structuredClone(baseline?.current.valueRanges||[]),namedRanges=structuredClone(baseline?.tabs.namedRanges||[]);
  const ids=Object.fromEntries(sheets.map(s=>[s.properties.sheetId,s.properties]));
  for(const req of requests){
    if(req.deleteNamedRange&&baseline){
      const index=namedRanges.findIndex(r=>r.namedRangeId===req.deleteNamedRange.namedRangeId);
      assert(index>=0,'stale revision token');namedRanges.splice(index,1);
    }
    if(req.addNamedRange)namedRanges.push(req.addNamedRange.namedRange);
    const props=(req.updateSheetProperties||req.addSheet)?.properties;
    if(props){
      const existing=sheets.find(s=>s.properties.sheetId===props.sheetId);
      if(existing){
        assert(!req.addSheet);
        const oldTitle=existing.properties.title;
        if(oldTitle!==props.title){
          const entry=valueRanges.find(v=>v.range.startsWith("'"+oldTitle+"'!"));
          if(entry)entry.range="'"+props.title+"'!"+entry.range.split('!')[1];
        }
        existing.properties={...existing.properties,...props};
      }
      else sheets.push({properties:props,data:[{}]});
      ids[props.sheetId]=existing?.properties||props;
    }
    if(req.updateCells?.start){
      const sheet=sheets.find(s=>s.properties.sheetId===req.updateCells.start.sheetId);
      sheet.data[0].rowData[0].values[0].note=req.updateCells.rows[0].values[0].note;
    }
    if(req.updateCells?.range){
      const {rows,range}=req.updateCells;
      const {title,gridProperties}=ids[range.sheetId];
      const vals=rows.map(row=>row.values.map(cell=>cell.userEnteredValue?Object.values(cell.userEnteredValue)[0]:''));
      const saved=sheets.find(sheet=>sheet.properties.sheetId===range.sheetId);
      const data=rows.map(row=>({values:row.values.map(cell=>typeof cell.userEnteredValue?.numberValue==='number'
        ?{...cell,userEnteredFormat:{numberFormat:{type:'DATE',pattern:'ddd dd.MM'}}}:cell)}));
      data[1].values[0].userEnteredFormat={backgroundColor:props?.tabColorStyle?.rgbColor||saved.properties.tabColorStyle.rgbColor};
      saved.data=[{rowData:data}];
      const col=String.fromCharCode(64+gridProperties.columnCount);
      const updated={range:"'"+title+"'!A1:"+col+gridProperties.rowCount,values:vals};
      const current=valueRanges.findIndex(entry=>entry.range.split('!')[0]==="'"+title+"'");
      if(current>=0)valueRanges[current]=updated;
      else valueRanges.push(updated);
    }
  }
  return {tabs:{spreadsheetId:config.destinationSpreadsheetId,sheets,namedRanges},current:{spreadsheetId:config.destinationSpreadsheetId,valueRanges}};
}
test('clean staff workbook verifies its actual saved grid, preserves source and equal-name local shifts, and skips unchanged writes',t=>{
  const f=fixture(t);
  f.setRows([['kirova','google','bar','У','Одинаковое Имя'],['kirova','desk','bar','В','Одинаковое Имя'],['kirova','desk','bar','В','Одинаковое Имя'],
    ['essentuki','desk','kitchen','1','Проверка Цеха'],['essentuki','desk','kitchen','0.5','Проверка Цеха']]);
  const initial=f.build('--initialize','blank.json');assert.equal(initial.status,0,initial.stderr);
  const {requests}=f.read('batch'),{tabs,current}=snapshot(requests);
  assert.equal(requests.filter(r=>r.addSheet).length,2);
  const serialized=JSON.stringify(requests);
  assert(!/(?:syntheticArchive|row_no|formulaValue|memberId|leaseId)/.test(serialized));
  assert.equal((serialized.match(/15:00–23:00/g)||[]).length,2);
  assert(serialized.includes('То же имя, другая отметка')&&serialized.includes('Полный день')&&serialized.includes('Половина дня'));
  f.put('tabs',tabs);f.put('existing',current);
  assert.equal(f.run('--readback','existing.json','--expected-batch','batch.json').status,0);
  const same=f.build('--current-values','existing.json');assert.equal(same.status,0,same.stderr);assert.deepEqual(f.read('batch').requests,[]);
  const newRows=[['kirova','desk','bar','У','Новый Сотрудник']];f.setRows(newRows);
  const refresh=f.build('--current-values','existing.json');assert.equal(refresh.status,0,refresh.stderr);
  const changes=f.read('batch').requests;
  assert(changes.every(r=>!r.addSheet&&!r.deleteSheet));
  assert.equal(changes.filter(r=>r.updateSheetProperties).length,3);
  assert(!JSON.stringify(changes).includes('Одинаковое Имя'));
  assert.notEqual(f.run('--readback','existing.json','--expected-batch','batch.json').status,0);
  const next=snapshot(changes);next.tabs.sheets[0].data=[{rowData:[{values:[{note:'extra note'}]}]}];
  f.put('tabs',next.tabs);f.put('existing',next.current);assert.notEqual(f.run('--readback','existing.json','--expected-batch','batch.json').status,0);
});
test('wrong workbook or tabs, stale revisions, and incomplete exports cannot produce a staff batch',t=>{
  const f=fixture(t);f.setRows([['kirova','google','bar','У','Тест Роли']]);
  f.put('blank',{...f.blank,valueRanges:[{range:"'Sheet1'!A1:A1"}]});
  assert.notEqual(f.build('--initialize','blank.json').status,0);f.put('blank',f.blank);
  f.put('tabs',{...f.metadata,sheets:[{properties:blankProps,data:[{rowData:[{values:[{note:'existing content'}]}]}]}]});
  assert.notEqual(f.build('--initialize','blank.json').status,0);f.put('tabs',f.metadata);
  f.put('config',{...config,sourceSpreadsheetId:config.destinationSpreadsheetId});assert.notEqual(f.build('--initialize','blank.json').status,0);f.put('config',config);
  f.put('latest',{...f.read('latest'),revision:9});assert.notEqual(f.build('--initialize','blank.json').status,0);f.put('latest',f.read('input').meta);
  const original=f.read('input');
  f.put('input',{...original,metaAfterRead:{...original.meta,revision:8}});assert.notEqual(f.build('--initialize','blank.json').status,0);
  f.put('input',{...original,rows:[{...original.rows[0],name:'Иной Сотрудник'}]});assert.notEqual(f.build('--initialize','blank.json').status,0);
  f.put('input',{...original,rows:[]});assert.notEqual(f.build('--initialize','blank.json').status,0);
});
test('one named revision guards each atomic batch, including two writers and bootstrap of an already matching destination',t=>{
  const f=fixture(t);
  f.setRows([['kirova','desk','bar','У','Работник Смены 1'],['kirova','google','bar','В','Работник Смены 9']]);
  assert.equal(f.build('--initialize','blank.json').status,0);
  const initial=f.read('batch').requests;
  const {current,tabs}=snapshot(initial);f.put('existing',current);
  const unmarked=structuredClone(tabs);unmarked.namedRanges=[];delete unmarked.sheets[0].data[0].rowData[0].values[0].note;
  f.put('tabs',unmarked);
  assert.equal(f.build('--current-values','existing.json').status,0);
  const seed=f.read('batch').requests;assert.equal(seed.length,2);assert.deepEqual(seed[0],initial[0]);assert.deepEqual(seed[1],initial.at(-1));
  f.put('tabs',tabs);f.setRows([['essentuki','desk','kitchen','0.5','Другая Смена']]);
  assert.equal(f.build('--current-values','existing.json').status,0);const first=f.read('batch');
  assert.equal(f.build('--current-values','existing.json').status,0);const second=f.read('batch');
  function compareAndSwap(currentId,batch){
    assert.equal(batch.requests[0].deleteNamedRange.namedRangeId,currentId);
    assert.equal(batch.requests[1].addNamedRange.namedRange.name,'OKTA_SYNC_REVISION');
    return batch.requests[1].addNamedRange.namedRange.namedRangeId;
  }
  const id=compareAndSwap(tabs.namedRanges[0].namedRangeId,first);
  assert.throws(()=>compareAndSwap(id,second));
  const committed=snapshot(first.requests);f.put('tabs',committed.tabs);f.put('existing',committed.current);
  f.put('sent',second);assert.notEqual(f.run('--readback','existing.json','--expected-batch','sent.json').status,0);
  f.put('sent',first);assert.equal(f.run('--readback','existing.json','--expected-batch','sent.json').status,0);
  const connectorNulls=structuredClone(committed.current);
  for(const tab of connectorNulls.valueRanges){
    tab.values=tab.values.map(row=>row.map(cell=>cell===''?null:cell));
    // Native Sheets readback may retain nulls in blank rows between sections.
    for(const row of tab.values)if(row.length===0)row.push(null,null);
  }
  f.put('existing',connectorNulls);assert.equal(f.run('--readback','existing.json','--expected-batch','sent.json').status,0);
  const native=structuredClone(committed.tabs);delete native.namedRanges;
  for(const sheet of native.sheets)delete sheet.properties.tabColorStyle;
  f.put('tabs',native);assert.equal(f.run('--readback','existing.json','--expected-batch','sent.json').status,0);
  assert.equal(f.build('--current-values','existing.json').status,0);assert.deepEqual(f.read('batch').requests,[]);
  native.sheets[1].data[0].rowData[1].values[0].userEnteredFormat.backgroundColor={};
  f.put('tabs',native);assert.notEqual(f.run('--readback','existing.json','--expected-batch','sent.json').status,0);
  assert.equal(f.build('--current-values','existing.json').status,0);
  assert.equal(f.read('batch').requests[0].deleteNamedRange.namedRangeId,id);
  const secondNote=structuredClone(committed.tabs);
  secondNote.sheets[2].data[0].rowData[0].values[0].note='Okta-Desk sync: '+id;
  f.put('tabs',secondNote);assert.notEqual(f.run('--readback','existing.json','--expected-batch','sent.json').status,0);
  for(const malformed of [{...committed.tabs,namedRanges:[...committed.tabs.namedRanges,{name:'Unmanaged'}]},
    {...committed.tabs,sheets:[...committed.tabs.sheets,{properties:{title:'Unmanaged',sheetId:999}}]},
    {...committed.tabs,namedRanges:committed.tabs.namedRanges.map(r=>({...r,range:{...r.range,endRowIndex:2}}))}]){
    f.put('tabs',malformed);
    assert.notEqual(f.run('--readback','existing.json','--expected-batch','sent.json').status,0);
    assert.notEqual(f.build('--current-values','existing.json').status,0);
  }
  f.put('tabs',committed.tabs);
  for(const invalid of ['0','Работник 0','Работник 10','Работник 2 Смены','Работник2','Р  7','Имена Имя Имя Имя Имя Имя 9']){
    f.setRows([['kirova','google','bar','У',invalid]]);
    assert.notEqual(f.build('--current-values','existing.json').status,0);
  }
});
test('Google roster validates like the site while preserving the original mark in both display and digest',async t=>{
  const {isPublicationCode}=await import('../src/server/schedule-projection.js');
  const f=fixture(t);
  for(const [area,mark] of [['bar','во'],['bar','У+во'],['bar','уо + В'],['kitchen','0,5в'],['kitchen','1.0'],
    ['bar',' у'],['bar','У\t+ВО'],['bar','У +ВО '],['bar','1234567890123'],['kitchen','черновик']]){
    f.setRows([['kirova','google',area,mark,'Сотрудник Теста']]);
    const build=f.build('--initialize','blank.json');assert.equal(build.status===0,isPublicationCode(area,mark),mark+build.stderr);
    if(build.status===0){
      const grid=f.read('batch').requests.find(r=>r.updateCells?.range).updateCells.rows;
      assert.equal(grid[2].values[2].userEnteredValue.stringValue,mark);
    }
  }
});

test('native nulls inside an otherwise populated roster row match blank cells',t=>{
  const f=fixture(t);
  const tomorrow=new Date(Date.parse(today+'T00:00:00Z')+86400000).toISOString().slice(0,10);
  f.setRows([['kirova','google','bar','во','Первый Работник'],['kirova','google','bar','у','Второй Работник',tomorrow]]);
  assert.equal(f.build('--initialize','blank.json').status,0);
  const {tabs,current}=snapshot(f.read('batch').requests);
  const member=current.valueRanges[0].values.find(row=>row[1]==='Второй Работник');
  assert.deepEqual(member.slice(2),['','у']);member[2]=null;
  f.put('tabs',tabs);f.put('existing',current);
  assert.equal(f.run('--readback','existing.json','--expected-batch','batch.json').status,0);
  assert.equal(f.build('--current-values','existing.json').status,0);assert.equal(f.read('batch').requests.length,0);
});
const workshop='internal:prep-kitchen';
const fourTabs={...config,managedSheetIds:{...config.managedSheetIds,[workshop]:21}};

test('only a marked three-tab staff workbook may add its preassigned workshop, keeping unchanged grids and their IDs',t=>{
  const f=fixture(t);
  const existing=[['kirova','google','bar','У+во','Сотрудник Бара'],['essentuki','google','kitchen','0,5у','Проверка Кухни']];
  f.setRows(existing);assert.equal(f.build('--initialize','blank.json').status,0);
  const base=snapshot(f.read('batch').requests);
  f.put('tabs',base.tabs);f.put('current',base.current);
  f.setRows([...existing,[workshop,'google','kitchen','0,5','Общее Имя (строка 4)'],[workshop,'google','kitchen','1','Общее Имя (строка 5)']]);
  assert.notEqual(f.build('--current-values','current.json').status,0);
  f.put('config',fourTabs);
  const result=f.build('--current-values','current.json');assert.equal(result.status,0,result.stderr);
  const sent=f.read('batch');
  assert.equal(sent.requests[0].deleteNamedRange.namedRangeId,base.tabs.namedRanges[0].namedRangeId);
  const adds=sent.requests.filter(r=>r.addSheet);
  assert.equal(adds.length,1);assert.equal(adds[0].addSheet.properties.sheetId,21);
  assert.equal(adds[0].addSheet.properties.title,'ЗЦ');
  assert(sent.requests.every(r=>!r.updateSheetProperties&&!r.deleteSheet));
  const migrated=snapshot(sent.requests,base);
  const saved=migrated.current.valueRanges.find(r=>r.range.startsWith("'ЗЦ'!"));
  assert.deepEqual(saved.values.slice(2),[['Кухня','Общее Имя (строка 4)','0,5'],['Кухня','Общее Имя (строка 5)','1']]);
  assert.deepEqual(migrated.current.valueRanges.slice(0,3),base.current.valueRanges);
  assert.throws(()=>snapshot(sent.requests,migrated),/stale revision/);
  f.put('tabs',migrated.tabs);f.put('current',migrated.current);f.put('sent',sent);
  assert.equal(f.run('--readback','current.json','--expected-batch','sent.json').status,0);
  assert.equal(f.build('--current-values','current.json').status,0);assert.deepEqual(f.read('batch').requests,[]);

  const tampered=structuredClone(migrated.tabs);
  tampered.sheets[3].properties.sheetId=39;f.put('tabs',tampered);
  assert.notEqual(f.build('--current-values','current.json').status,0);
  f.put('config',config);f.setRows(existing);f.put('tabs',migrated.tabs);
  assert.notEqual(f.build('--current-values','current.json').status,0);
  f.put('config',fourTabs);f.put('current',base.current);
  const unmarked=structuredClone(base.tabs);unmarked.namedRanges=[];delete unmarked.sheets[0].data[0].rowData[0].values[0].note;
  f.put('tabs',unmarked);assert.notEqual(f.build('--current-values','current.json').status,0);
  f.put('tabs',base.tabs);f.put('config',{...fourTabs,sourceSpreadsheetId:fourTabs.destinationSpreadsheetId});
  assert.notEqual(f.build('--current-values','current.json').status,0);
  // Only the two cafes with an actual roster change should receive grid updates.
  f.put('config',fourTabs);f.setRows([existing[0],['essentuki','google','kitchen','0,5в','Проверка Кухни'],
    ['oktyabrya','google','kitchen','0,5у','Другая Смена'],[workshop,'google','kitchen','ЗЦ','Полная Смена']]);
  assert.equal(f.build('--current-values','current.json').status,0);
  const changed=f.read('batch');
  assert.deepEqual(changed.requests.filter(r=>r.updateSheetProperties).map(r=>r.updateSheetProperties.properties.title).sort(),
    ['40 лет Октября','Ессентуки']);
  const applied=snapshot(changed.requests,base);
  f.put('tabs',applied.tabs);f.put('current',applied.current);f.put('sent',changed);
  assert.equal(f.run('--readback','current.json','--expected-batch','sent.json').status,0);
});

test('a pinned staff sheet with the former workshop title is renamed in place once',t=>{
  const f=fixture(t);
  f.put('config',fourTabs);
  f.setRows([[workshop,'google','kitchen','ЗЦ','Тестовый сотрудник']]);
  assert.equal(f.build('--initialize','blank.json').status,0);
  const current=snapshot(f.read('batch').requests);
  const rename=title=>({updateSheetProperties:{properties:{sheetId:fourTabs.managedSheetIds[workshop],title},fields:'title'}});
  const old=snapshot([rename('Заготовочный цех')],current);
  f.put('tabs',old.tabs);f.put('existing',old.current);
  assert.notEqual(f.run('--readback','existing.json','--expected-batch','batch.json').status,0);
  const update=f.build('--current-values','existing.json');
  assert.equal(update.status,0,update.stderr);
  const batch=f.read('batch').requests;
  assert.deepEqual(batch.filter(op=>op.updateSheetProperties),[rename('ЗЦ')]);
  assert.ok(!batch.some(op=>op.addSheet||op.deleteSheet||op.updateCells?.range));
  const after=snapshot(batch,old);
  f.put('tabs',after.tabs);f.put('existing',after.current);
  assert.equal(f.run('--readback','existing.json','--expected-batch','batch.json').status,0);
  assert.equal(f.build('--current-values','existing.json').status,0);
  assert.deepEqual(f.read('batch').requests,[]);
});

test('four-tab bootstrap pins each location; workshop accepts only Google kitchen rows and valid disambiguation',t=>{
  const f=fixture(t);f.put('config',fourTabs);f.setRows([['oktyabrya','google','kitchen','0,5в','Имя (строка 10000)']]);
  const initial=f.build('--initialize','blank.json');assert.equal(initial.status,0,initial.stderr);
  const ready=snapshot(f.read('batch').requests);
  assert.equal(ready.tabs.sheets.length,4);assert.equal(ready.tabs.sheets[3].properties.sheetId,21);
  assert(ready.current.valueRanges[1].values.some(row=>row.includes('0,5в')));
  f.put('tabs',ready.tabs);f.put('current',ready.current);
  for(const invalid of [[workshop,'desk','kitchen','1','Имя'],[workshop,'google','bar','В','Имя'],
    ['kirova','google','bar','В','Имя (строка 5)'],[workshop,'google','kitchen','1','Имя (строка 10001)'],
    [workshop,'google','kitchen','1','Имя (строка 0)'],[workshop,'google','kitchen','1','Имя (строка 04)']]){
    f.setRows([invalid]);assert.notEqual(f.build('--current-values','current.json').status,0);
  }
  f.setRows([[workshop,'google','kitchen','1','Имя'],[workshop,'google','kitchen','1','Имя']]);
  assert.notEqual(f.build('--current-values','current.json').status,0);
});

test('the employee workbook spells out the approved unpaid shift without importing payroll notes',t=>{
  const f=fixture(t);
  f.setRows([['kirova','google','kitchen','0,5УНЕОПЛ','Сотрудник']]);
  const built=f.build('--initialize','blank.json');assert.equal(built.status,0,built.stderr);
  const {requests}=f.read('batch');
  const cells=requests.flatMap(r=>r.updateCells?.rows||[]).flatMap(row=>row.values).map(c=>c.userEnteredValue?.stringValue);
  assert.equal(cells.filter(c=>c==='0.5у · Не оплачивается').length,1);
  assert(!cells.includes('0,5УНЕОПЛ'));
  const {tabs,current}=snapshot(requests);
  f.put('tabs',tabs);f.put('existing',current);
  assert.equal(f.run('--readback','existing.json','--expected-batch','batch.json').status,0);
  for(const code of ['0.5у 500','0.5внеопл','неопл']){
    f.setRows([['kirova','google','kitchen',code,'Сотрудник']]);
    assert.notEqual(f.build('--current-values','existing.json').status,0);
  }
});
