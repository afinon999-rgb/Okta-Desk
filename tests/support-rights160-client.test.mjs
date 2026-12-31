import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';
import * as roles from '../src/roles.js';
import {runInNewContext} from 'node:vm';

const read=name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8');
function hooks(){
 let active=[],cursor=0;
 const react={createElement:(type,props,...children)=>({type,props:props||{},children}),useEffect(){},useCallback:fn=>fn,
  useState(initial){const i=cursor++;if(!(i in active))active[i]=initial;const storage=active;return [storage[i],value=>storage[i]=typeof value==='function'?value(storage[i]):value];},
  useRef(initial){const i=cursor++;if(!(i in active))active[i]={current:initial};return active[i];}};
 return {react,render(component,props,storage){active=storage;cursor=0;return component(props);}};
}
function nodes(node,predicate){if(!node||typeof node!=='object')return [];return [...(predicate(node)?[node]:[]),...(node.children||[]).flat(Infinity).flatMap(n=>nodes(n,predicate))];}
async function load(name,require){const code=(await transform(read(name),{loader:'jsx',format:'cjs'})).code,module={exports:{}};runInNewContext(code,{module,exports:module.exports,require,URLSearchParams,crypto:{randomUUID:()=> 'synthetic-id'}});return module.exports;}

test('writeoff 409 keeps the entered draft, clears the stale journal on close and reopens its fresh revision',async()=>{
 const h=hooks(),requests=[],reloads=[],entry={id:'synthetic-entry',author:'viewer',branch:'one',item:'Синтетика',quantity:'0.35',unit:'l',revision:'old',files:[]};
 const listing={current:{entries:[entry]},reload(options){reloads.push(options);if(options?.clear)listing.current=null;}};
 const ui={Dialog:'dialog',Field:'field',Select:'select',FormError:'error',api:async(path,body)=>{requests.push({path,body});if(requests.length===1)throw Object.assign(Error('Параллельная правка.'),{status:409});return {};}};
 const module=await load('writeoffs.jsx',name=>name==='react'?h.react:name.endsWith('ui.jsx')?ui:name.endsWith('collections.jsx')?{useCollectionListing:()=>listing}:name.endsWith('collections.js')?{branchLabel:x=>x,invoiceLocationDetail:()=>'',inventoryUnits:{l:'л'}}:name.endsWith('roles.js')?roles:{});
 const archive=[],outer=[],inner=[],props={viewer:{id:'viewer',staff_access:true,role:'barista',active_format:'brew',locations:[{id:'one'}]},route:{id:'one'},notify(){}};
 function render(){
  const page=h.render(module.default,props,archive);
  return h.render(page.type,page.props,outer);
 }
 const row=tree=>nodes(tree,n=>n.props.entry?.id===entry.id&&n.props.edit)[0];
 row(render()).props.edit(entry);let formNode=nodes(render(),n=>n.props.entry?.id===entry.id&&!n.props.edit)[0];
 let form=h.render(formNode.type,formNode.props,inner);
 const amount=nodes(form,n=>n.type==='input'&&n.props.inputMode==='decimal')[0];amount.props.onChange({target:{value:'1,25'}});
 form=h.render(formNode.type,formNode.props,inner);await nodes(form,n=>n.type==='form')[0].props.onSubmit({preventDefault(){}});
 form=h.render(formNode.type,formNode.props,inner);
 assert.equal(nodes(form,n=>n.type==='input'&&n.props.inputMode==='decimal')[0].props.value,'1,25');
 assert.match(nodes(form,n=>n.type==='error')[0].props.message,/Закройте форму и снова выберите списание/);
 assert.match(nodes(form,n=>n.type==='error')[0].props.message,/При закрытии введённые изменения не сохранятся/);
 assert.equal(requests.length,1);assert.equal(requests[0].path,'writeoffs/edit');
 assert.equal(requests[0].body.id,entry.id);assert.equal(requests[0].body.revision,'old');assert.equal(requests[0].body.quantity,'1,25');
 assert.equal(reloads.length,0);
 nodes(form,n=>n.type==='button'&&n.children.includes('Отмена'))[0].props.onClick();
 assert.equal(reloads.length,1);assert.equal(reloads[0].clear,true);assert.equal(row(render()),undefined);
 const fresh={...entry,quantity:'2.75',revision:'fresh'};listing.current={entries:[fresh]};row(render()).props.edit(fresh);
 formNode=nodes(render(),n=>n.props.entry?.id===entry.id&&!n.props.edit)[0];form=h.render(formNode.type,formNode.props,[]);
 assert.equal(nodes(form,n=>n.type==='input'&&n.props.inputMode==='decimal')[0].props.value,'2,75');
 await nodes(form,n=>n.type==='form')[0].props.onSubmit({preventDefault(){}});assert.equal(requests[1].body.revision,'fresh');
 const status=()=>nodes(render(),n=>n.props.role==='status'&&n.props['aria-live']==='polite');
 assert.equal(status().length,1);assert.equal(status()[0].children[0],'Списание сохранено');
 row(render()).props.remove(fresh);assert.equal(status()[0].children[0],'');
 nodes(render(),n=>n.props.onDeleted)[0].props.onDeleted();
 assert.equal(status()[0].children[0],'Списание убрано из списка');
});

test('writeoff 206 allows clearing both fields and shows each partial measurement consistently',async()=>{
 const h=hooks(),requests=[],ui={Dialog:'dialog',Field:'field',Select:'select',api:async(path,body)=>requests.push([path,body.quantity,body.unit])};
 const entry={id:'a',kind:'writeoff',branch:'one',author:'viewer',item:'Учебный продукт',quantity:'0.125',unit:'kg',revision:'r1'};
 const listing={current:{entries:[entry]},reload(){}};
 const imports=name=>name==='react'?h.react:name.endsWith('ui.jsx')?ui:name.endsWith('roles.js')?roles:
   {branchLabel:x=>x,titleDay:()=>'',invoiceLocationDetail:()=>'',inventoryUnits:{kg:'кг'}};
 const collection=await load('collections.jsx',imports);
 const module=await load('writeoffs.jsx',name=>name.endsWith('collections.jsx')?{...collection,useCollectionListing:()=>listing}:imports(name));
 const viewer={id:'viewer',staff_access:true,role:'barista',locations:[{id:'one'}]},outer=[],inner=[];
 const page=h.render(module.default,{viewer,route:{id:'one'}},[]);
 const render=()=>h.render(page.type,page.props,outer);
 const row=nodes(render(),n=>n.props.edit)[0];
 for(const [quantity,unit,label] of [['','','Количество не указано'],['2','','2 без единицы'],['','kg','Единица — кг'],['0.125','kg','0,125 кг']]){
  const record={...entry,quantity,unit};
  const line=h.render(row.type,{...row.props,entry:record},[]);
  assert.equal(nodes(line,n=>n.type==='b')[0].children[0],label);
  const confirm=h.render(collection.DeleteEntryDialog,{entry:record},[]);
  assert.ok(nodes(confirm,n=>n.props.className==='entry-removal-description')[0].children[0].includes(' · '+label+' · '));
 }
 row.props.edit(entry);
 const edit=nodes(render(),n=>n.props.saved)[0],form=()=>h.render(edit.type,edit.props,inner);
 const amount=nodes(form(),n=>n.props.inputMode==='decimal')[0],unit=nodes(form(),n=>n.props['aria-label']==='Единица')[0];
 for(const field of [amount,unit]){assert.ok(!field.props.required);field.props.onChange({target:{value:''}});}
 await nodes(form(),n=>n.type==='form')[0].props.onSubmit({preventDefault(){}});
 assert.deepEqual(requests,[['writeoffs/edit','','']]);
});

test('the actual listing reload clears stale entries immediately when requested after conflict',async()=>{
 let finishMore;const h=hooks(),module=await load('collections.jsx',name=>name==='react'?h.react:name.endsWith('ui.jsx')?{api:()=>new Promise(resolve=>{finishMore=resolve;})}:{}),state=[0,{path:'writeoffs?branch=one',entries:[{id:'old'}],cursor:'older'},'',false];
 let listing=h.render(module.useCollectionListing,'writeoffs?branch=one',state);assert.equal(listing.current.entries[0].id,'old');
 const pending=listing.more();listing.reload({clear:true});finishMore({entries:[{id:'late-old'}],cursor:null});await pending;listing=h.render(module.useCollectionListing,'writeoffs?branch=one',state);assert.equal(listing.current,null);
});

test('staff directory reloads after the real contact save callback and invoice confirmation names its target',async()=>{
 const h=hooks(),directory=await load('staff-directory.jsx',name=>name==='react'?h.react:name.endsWith('staff-contact.jsx')?{StaffContact:'contact'}:name.endsWith('chat-search.js')?{normalizeChatSearch:x=>x}:name.endsWith('internal-workplaces.js')?{workplaceDescription:()=>''}:{});
 const state=[[{id:'employee',name:'Синтетика'}],'','employee','',0],tree=h.render(directory.StaffDirectory,{viewer:{id:'viewer',active_format:'brew'}},state);
 nodes(tree,n=>n.type==='contact')[0].props.onSaved();assert.equal(state[4],1);
 const requests=[],ui={Dialog:'dialog',FormError:'error',api:async(path,body)=>requests.push([path,body.id,body.revision])};
 const collection=await load('collections.jsx',name=>name==='react'?h.react:name.endsWith('ui.jsx')?ui:{branchLabel:id=>'Точка '+id,titleDay:day=>day});
 const title='Синтетическая накладная '+ 'длинное-название'.repeat(30);
 const entry={id:'invoice-id',kind:'invoices',title,revision:'reviewed',branch:'one',day:'2026-12-28'};
 const dialog=h.render(collection.DeleteEntryDialog,{entry,close(){},onDeleted(){}},[]);
 const description=nodes(dialog,n=>n.props.className==='entry-removal-description')[0];
 assert.equal(description.children[0],'Накладная «'+title+'» · Точка one · 2026-12-28 — запись исчезнет из журнала у всех сотрудников. История и файлы сохранятся.');
 assert.equal(requests.length,0);
 await nodes(dialog,n=>n.type==='button'&&n.children.includes('Убрать'))[0].props.onClick();
 assert.deepEqual(requests,[['entry/remove',entry.id,entry.revision]]);
 assert.match(read('workspace.css'),/\.entry-removal-description\s*\{[^}]*overflow-wrap:anywhere/);
 assert.match(read('staff-contact.jsx'),/await onSaved\?\.\(\);await chat\?\.refresh\?\.\(\)/);
});

test('journal receipts follow the saved destination only and clear on a new action or different filters',async()=>{
 const h=hooks(),archive=[],folders=[],journal=[],entry={id:'entry',branch:'one',author:'viewer',files:[]};
 const viewer={id:'viewer',staff_access:true,role:'barista',active_format:'brew',locations:[{id:'one'},{id:'two'}]};
 let route={id:''};
 const listing={current:{entries:[entry]},reload(){}};
 const writeoffs=await load('writeoffs.jsx',name=>name==='react'?h.react:name.endsWith('roles.js')?roles:
  name.endsWith('navigation.js')?{goto(section,id){assert.equal(section,'writeoffs');route={id};}}:
  name.endsWith('collections.jsx')?{useCollectionListing:()=>listing}:
  name.endsWith('collections.js')?{branchLabel:x=>x,invoiceLocationDetail:()=>''}:{});
 function render(){
  const page=h.render(writeoffs.default,{viewer,route},archive);
  assert.equal(page.props.key,route.id);
  return h.render(page.type,page.props,route.id?journal:folders);
 }
 const add=()=>nodes(render(),n=>n.type==='button'&&n.children.includes('Добавить списание'))[0].props.onClick();
 add();nodes(render(),n=>n.props.saved)[0].props.saved('one');
 const status=()=>nodes(render(),n=>n.props.role==='status'&&n.props['aria-live']==='polite')[0].children[0];
 assert.equal(route.id,'one');assert.equal(status(),'Списание сохранено');
 route={id:'two'};assert.equal(status(),'');
 route={id:'one'};add();assert.equal(status(),'');
 const invoices=await load('invoices.jsx',name=>name==='react'?h.react:{});
 const page=[],filters={period:'range',from:'2026-12-28',to:'2026-12-28'};
 const invoice=(id='one',selection=filters)=>h.render(invoices.InvoiceArchive,{viewer,route:{id,day:filters.from,filters:selection}},page).props;
 invoice().setReceipt({branch:'one',day:filters.from,message:'Накладная сохранена'});
 assert.equal(invoice().message,'Накладная сохранена');
 invoice().setReceipt({branch:'one',filters,message:'Накладная убрана из списка'});
 assert.equal(invoice().message,'Накладная убрана из списка');
 assert.equal(invoice('two').message,'');assert.equal(invoice('one',{...filters,q:'другой'}).message,'');
});
