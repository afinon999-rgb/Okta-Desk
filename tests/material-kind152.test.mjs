import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';
import {canEditMaterials,isLeader,recipeDepartment} from '../src/roles.js';
import {areas,kinds} from '../src/shared.js';
const read=name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8');
async function load(code,bindings){const built=await transform(code,{loader:'jsx',format:'cjs'}),module={exports:{}};new Function(...Object.keys(bindings),'module','exports',built.code)(...Object.values(bindings),module,module.exports);return module.exports;}
const element=(type,props,...children)=>({type,props:{...props,children:children.flat(Infinity)}});
const nodes=(tree,test)=>!tree||typeof tree!=='object'?[]:[...(test(tree)?[tree]:[]),...(tree.props.children||[]).flatMap(node=>nodes(node,test))];
const viewer=kind=>({role:'custom:synthetic',staff_access:true,active_format:'brew',profile:{lead:true,area:'kitchen',permissions:['kitchen-documents.manage'],material_reads:['training.kitchen'],document_kinds:[kind]}});
for(const kind of ['guide','checklist'])test(`only ${kind}: generic creation chooses the authorized kind, forbidden creation/edit stays explicit`,async()=>{
 const source=read('forms.jsx');let initial;
 const {MaterialForm}=await load(source.slice(source.indexOf('export function MaterialForm'),source.indexOf('export function TaskForm')),{
  useRequestSignal:()=>new AbortController().signal,React:{createElement:element},useState:value=>[typeof value==='function'?value():value,()=>{}],useRef:value=>({current:value}),useEffect(){},useEditor:value=>{initial=value;return [value,()=>({}),()=>{}];},useSubmit:()=>({busy:false,error:'',submit(){}}),uid:()=> 'synthetic',areas,kinds,canEditMaterials,isLeader,options:value=>Object.keys(value),Field:'Field',Select:'Select',FormError:'FormError',SaveButton:'SaveButton',MaterialTextEditor:'Text',Paperclip:'Icon'
 });
 MaterialForm({viewer:{is_owner:true}});assert.equal(initial.kind,'guide');
 const person=viewer(kind),tree=MaterialForm({viewer:person});assert.equal(initial.kind,kind);assert.equal(tree.type,'form');
 const forbidden=kind==='guide'?'checklist':'guide';const blocked=MaterialForm({viewer:person,initialKind:forbidden});assert.equal(initial.kind,forbidden);assert.equal(blocked.type,'FormError');assert.equal(MaterialForm({viewer:person,card:{kind:forbidden,area:'kitchen'}}).type,'FormError');
 const appLine=read('app.jsx').split('\n').find(line=>line.includes(' const mayOpenForm='));const mayOpen=new Function('dialog','viewer','canTopic','canEditMaterials',appLine+'return mayOpenForm;');assert.equal(mayOpen({type:'materialForm',item:{kind:forbidden,area:'kitchen'}},person,true,canEditMaterials),false);assert.equal(mayOpen({type:'materialForm',initialKind:forbidden},person,true,canEditMaterials),false);
});
for(const kind of ['guide','checklist'])for(const filter of ['kitchen','*'])test(`library ${filter} respects ${kind}-only rights for each exact document tab`,async()=>{
 const source=read('views.jsx');let index=0;
 const {Materials}=await load(source.slice(source.indexOf('const staffDocuments='),source.indexOf('export function MaterialDetail')),{React:{createElement:element},useState:value=>[index++%2===1?true:value,()=>{}],canEditMaterials,recipeDepartment,areas,kinds,SearchBox:'SearchBox',Filters:'Filters',Plus:'Icon',gotoMaterialLibrary(){}});
 for(const tab of ['guide','checklist']){index=0;let sent;const tree=Materials({data:{viewer:viewer(kind),materials:[]},filters:{area:filter,query:''},initialKind:tab,setFilters(){},createDocument:(...args)=>{sent=args;}});const buttons=nodes(tree,n=>n.props.className==='text-button staff-document-create');assert.equal(buttons.length,Number(tab===kind));if(buttons.length){buttons[0].props.onClick();assert.deepEqual(sent,[kind,filter]);}}
});
