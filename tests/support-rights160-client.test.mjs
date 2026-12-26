import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';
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
 const h=hooks(),requests=[],reloads=[],entry={id:'synthetic-entry',branch:'one',item:'Синтетика',quantity:'0.35',unit:'l',revision:'old',files:[]};
 const listing={current:{entries:[entry]},reload(options){reloads.push(options);if(options?.clear)listing.current=null;}};
 const ui={Dialog:'dialog',Field:'field',Select:'select',FormError:'error',api:async(path,body)=>{requests.push({path,body});if(requests.length===1)throw Object.assign(Error('Параллельная правка.'),{status:409});return {};}};
 const module=await load('writeoffs.jsx',name=>name==='react'?h.react:name.endsWith('ui.jsx')?ui:name.endsWith('collections.jsx')?{useCollectionListing:()=>listing}:name.endsWith('collections.js')?{branchLabel:x=>x,invoiceLocationDetail:()=>'',inventoryUnits:{l:'л'}}:name.includes('roles.js')?{canManageFormatRecords:()=>true,canParticipate:()=>false}:{});
 const outer=[],inner=[],props={viewer:{id:'viewer',active_format:'brew',locations:[{id:'one'}]},route:{id:'one'},notify(){}};
 const render=()=>h.render(module.default,props,outer),row=tree=>nodes(tree,n=>n.props.entry?.id===entry.id&&n.props.edit)[0];
 row(render()).props.edit(entry);let formNode=nodes(render(),n=>n.props.entry?.id===entry.id&&!n.props.edit)[0];
 let form=h.render(formNode.type,formNode.props,inner);
 const amount=nodes(form,n=>n.type==='input'&&n.props.inputMode==='decimal')[0];amount.props.onChange({target:{value:'1,25'}});
 form=h.render(formNode.type,formNode.props,inner);await nodes(form,n=>n.type==='form')[0].props.onSubmit({preventDefault(){}});
 form=h.render(formNode.type,formNode.props,inner);
 assert.equal(nodes(form,n=>n.type==='input'&&n.props.inputMode==='decimal')[0].props.value,'1,25');
 assert.match(nodes(form,n=>n.type==='error')[0].props.message,/Закройте форму и снова выберите списание/);
 assert.match(nodes(form,n=>n.type==='error')[0].props.message,/При закрытии введённые изменения не сохранятся/);
 assert.equal(reloads.length,0);
 nodes(form,n=>n.type==='button'&&n.children.includes('Отмена'))[0].props.onClick();
 assert.equal(reloads.length,1);assert.equal(reloads[0].clear,true);assert.equal(row(render()),undefined);
 const fresh={...entry,quantity:'2.75',revision:'fresh'};listing.current={entries:[fresh]};row(render()).props.edit(fresh);
 formNode=nodes(render(),n=>n.props.entry?.id===entry.id&&!n.props.edit)[0];form=h.render(formNode.type,formNode.props,[]);
 assert.equal(nodes(form,n=>n.type==='input'&&n.props.inputMode==='decimal')[0].props.value,'2,75');
 await nodes(form,n=>n.type==='form')[0].props.onSubmit({preventDefault(){}});assert.equal(requests[1].body.revision,'fresh');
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
 const collection=await load('collections.jsx',name=>name==='react'?h.react:name.endsWith('ui.jsx')?{Dialog:'dialog',FormError:'error'}:{branchLabel:()=>'Точка',titleDay:()=>'День'});
 const title='Синтетическая накладная '+ 'длинное-название'.repeat(30),dialog=h.render(collection.DeleteEntryDialog,{entry:{kind:'invoices',title},close(){},onDeleted(){}},[]);
 const description=nodes(dialog,n=>n.props.className==='entry-removal-description')[0];assert(description.children[0].includes(title));assert.match(description.children[0],/исчезнет из журнала у всех сотрудников.*файлы сохранятся в архиве/);
 assert.match(read('workspace.css'),/\.entry-removal-description\s*\{[^}]*overflow-wrap:anywhere/);
 assert.match(read('staff-contact.jsx'),/await onSaved\?\.\(\);await chat\?\.refresh\?\.\(\)/);
});
