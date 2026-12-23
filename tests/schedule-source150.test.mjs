import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ExternalLink,MoreHorizontal} from 'lucide-react';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {transform} from 'esbuild';
import {checkedScheduleUrl,scheduleAccessUrl,scheduleAccountChooser} from '../src/client/schedule-source-url.js';
const url='https://docs.google.com/spreadsheets/d/synthetic_fixture_150/edit';
test('account chooser passes only checked document, gid and resourcekey without Google credentials',()=>{
 const raw=url+'?authuser=secret&access_token=secret&resourcekey=synthetic-key#gid=42';
 const safe=scheduleAccessUrl(raw);assert.equal(safe,url+'?gid=42&resourcekey=synthetic-key');assert.equal(new URL(scheduleAccountChooser(raw)).searchParams.get('continue'),safe);
 for(const bad of ['https://docs.google.com.evil.test/spreadsheets/d/id/edit','https://user:pass@docs.google.com/spreadsheets/d/id/edit','http://docs.google.com/spreadsheets/d/id/edit','https://docs.google.com/other'])assert.equal(checkedScheduleUrl(bad),'');
 assert.equal(scheduleAccessUrl(url+'?gid=oops&resourcekey=%3Cbad%3E'),url);
});
test('published single-tab backup links retain only single=true with a valid gid',()=>{
 const published='https://docs.google.com/spreadsheets/d/e/synthetic_fixture_150/pubhtml';
 const raw=published+'?gid=123&single=true&authuser=secret';
 assert.equal(scheduleAccessUrl(raw),published+'?gid=123&single=true');
 assert.equal(new URL(scheduleAccountChooser(raw)).searchParams.get('continue'),published+'?gid=123&single=true');
 for(const query of ['single=true','gid=bad&single=true','gid=123&single=false','gid=123&single=TRUE'])assert.equal(new URL(scheduleAccessUrl(published+'?'+query)).searchParams.has('single'),false);
 assert.equal(scheduleAccessUrl(url+'?gid=123&single=true'),url+'?gid=123');
});
const source=readFileSync(new URL('../src/client/schedule-source-links.jsx',import.meta.url),'utf8');
const code=(await transform(source+'\nexport {Access};',{loader:'jsx',format:'cjs'})).code;
const uiSource=readFileSync(new URL('../src/client/ui.jsx',import.meta.url),'utf8');
const iconSource=uiSource.slice(uiSource.indexOf('export function IconButton('),uiSource.indexOf('export function Empty('));
const iconModule={exports:{}};vm.runInNewContext((await transform(iconSource,{loader:'jsx',format:'cjs'})).code,{React,module:iconModule,exports:iconModule.exports});
function fixture(android=false,copy=async()=>{throw Error('denied');},actual=false,componentCode=code){
 const states=[],refs=[],effects=[],requests=[];let cursor=0,rc=0,ec=0;const module={exports:{}};
 const react={createElement:(type,props,...children)=>({type,props:props||{},children}),useState(value){const i=cursor++;if(!(i in states))states[i]=value;return [states[i],next=>states[i]=typeof next==='function'?next(states[i]):next];},useRef(value){const i=rc++;return refs[i]??={current:value};},useEffect(fn,deps){const i=ec++,prior=effects[i];if(!prior||JSON.stringify(prior.deps)!==JSON.stringify(deps)){prior?.clean?.();effects[i]={deps,clean:fn()};}}};
 if(actual){react.createElement=React.createElement;react.Fragment=React.Fragment;}
 const apiWithTimeout=path=>{assert.equal(path,'schedule/source');let resolve,reject;const result=new Promise((yes,no)=>{resolve=yes;reject=no;});const entry={resolve,reject,aborted:false};requests.push(entry);return {result,abort:()=>entry.aborted=true};};
 const context={module,exports:module.exports,require:name=>name==='react'?react:name.includes('schedule-source-url')?{checkedScheduleUrl,scheduleAccessUrl,scheduleAccountChooser}:name.includes('api.js')?{apiWithTimeout}:name.includes('setup')?{isDeskAndroid:()=>android}:{Dialog:'dialog',IconButton:actual?iconModule.exports.IconButton:'button',ExternalLink:actual?ExternalLink:'svg',MoreHorizontal:actual?MoreHorizontal:'svg'},navigator:{clipboard:{writeText:copy}}};
 vm.runInNewContext(componentCode,context);
 return {requests,render(props){cursor=rc=ec=0;return module.exports.default(props);},access(props){cursor=rc=ec=0;return module.exports.Access(props);}};
}
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
function nodes(node,type){if(!node||typeof node!=='object')return [];return [...(node.type===type?[node]:[]),...(node.children||[]).flat(Infinity).flatMap(n=>nodes(n,type))];}
test('regional source scopes owner calls and late replies by point, revision and permission without fallback',async()=>{
 const f=fixture(),base={account:'owner',branch:'yam',owner:true,allowed:true,staffUrl:url,revision:0};
 assert.equal(nodes(f.render(base),'a').length,0);assert.equal(f.requests.length,1);
 let tree=f.render({...base,branch:'all'});assert.equal(nodes(tree,'a')[0].props.href,url);assert.equal(f.requests[0].aborted,true);
 f.requests[0].resolve({url:url+'?gid=1'});await flush();tree=f.render({...base,branch:'all'});assert.equal(nodes(tree,'a')[0].props.href,url);
 assert.equal(nodes(f.render(base),'a').length,0);f.requests[1].resolve({url:url+'?gid=2'});await flush();assert.equal(nodes(f.render(base),'a')[0].props.href,url+'?gid=2');
 f.render({...base,branch:'all'});assert.equal(nodes(f.render(base),'a').length,0);f.requests.at(-1).resolve({url:url+'?gid=2'});await flush();f.render(base);
 assert.equal(nodes(f.render({...base,revision:1}),'a').length,0);f.requests.at(-1).reject(Error('unavailable'));await flush();assert.equal(nodes(f.render({...base,revision:1}),'a').length,0);
 const count=f.requests.length;assert.equal(nodes(f.render({...base,owner:false}),'a')[0].props.href,url);assert.equal(f.requests.length,count);
 assert.equal(nodes(f.render({...base,allowed:false}),'a').length,0);assert.equal(f.requests.length,count);
});
test('copy rejection offers only a readonly manually selected checked link',async()=>{
 const f=fixture();let tree=f.access({url,close(){}});await nodes(tree,'button')[0].props.onClick();tree=f.access({url,close(){}});
 const field=nodes(tree,'textarea')[0];assert.equal(field.props.readOnly,true);assert.equal(field.props.value,url);assert.match(JSON.stringify(tree),/вручную/);
});

test('account chooser keeps Android self navigation and copy success reports a status',async()=>{
 let copied;const f=fixture(true,async value=>{copied=value;});let tree=f.access({url,close(){},mainBook:true});
 assert.equal(nodes(tree,'a')[0].props.target,'_self');assert.match(JSON.stringify(tree),/основная книга/);
 await nodes(tree,'button')[0].props.onClick();tree=f.access({url,close(){},mainBook:true});assert.equal(copied,url);assert.match(JSON.stringify(tree),/Ссылка скопирована/);
});
test('access dialog fits 280px and 175% text with 44px actions in Chromium and WebKit',async()=>{
 const {execFileSync}=await import('node:child_process');const f=fixture();let tree=f.access({url,close(){},mainBook:true});await nodes(tree,'button')[0].props.onClick();tree=f.access({url,close(){},mainBook:true});
 const esc=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
 function html(n){if(n==null||n===false)return '';if(Array.isArray(n))return n.map(html).join('');if(typeof n!=='object')return esc(n);if(n.type==='dialog')return '<div class="scrim"><section class="dialog">'+n.children.map(html).join('')+'</section></div>';const attrs=Object.entries(n.props).filter(([k,v])=>['className','role','readOnly','aria-label'].includes(k)&&v!=null).map(([k,v])=>' '+(k==='className'?'class':k)+'="'+esc(v)+'"').join('');return '<'+n.type+attrs+'>'+n.children.map(html).join('')+(n.type==='textarea'?esc(n.props.value):'')+'</'+n.type+'>';}
 const css=['style.css','workspace.css','schedule.css','interactions.css'].map(name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8')).join('\n');
 console.log(execFileSync('python3',[new URL('./schedule-source150-browser.py',import.meta.url).pathname],{input:JSON.stringify({html:html(tree),css,row:'<div class="schedule-source-row">'+renderToStaticMarkup(fixture(false,undefined,true).render({branch:'all',owner:true,allowed:true,staffUrl:url,account:'fixture',revision:0}))+'<button class="icon-button" aria-label="Обновить график смен">↻</button></div>'}),encoding:'utf8'}).trim());
});

test('source link renders with the actual IconButton contract and React; the former children-only call is rejected',async()=>{
 const props={branch:'all',owner:true,allowed:true,staffUrl:url,account:'fixture',revision:0};
 const rendered=renderToStaticMarkup(fixture(false,undefined,true).render(props));
 assert.match(rendered,/aria-label="Другие способы открыть таблицу"/);assert.match(rendered,/lucide-ellipsis|lucide-more-horizontal/);assert.match(rendered,/href="https:\/\/docs.google.com/);
 const broken=(await transform(source.replace('icon={MoreHorizontal}','')+'\nexport {Access};',{loader:'jsx',format:'cjs'})).code;
 assert.throws(()=>renderToStaticMarkup(fixture(false,undefined,true,broken).render(props)),/Element type is invalid/);
});
