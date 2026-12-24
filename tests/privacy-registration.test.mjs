import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
import {privacySections,privacyDocument,privacyTitle} from '../src/privacy.js';
import {packagedAsset} from '../scripts/web-release.mjs';

test('public privacy document comes from the same notice source, has no form, credentials or implied consent',async()=>{
 const html=privacyDocument();assert.match(html,/<html lang="ru">/);assert.doesNotMatch(html,/<script|<form|<input|регистрируясь.*соглаша|согласие на обработку/i);for(const section of privacySections)assert(html.includes(section.text));
 const assets={'/privacy.html':packagedAsset(html),'/index.html':packagedAsset('synthetic shell')};
 const bundled=await build({entryPoints:['src/server/worker.js'],write:false,bundle:true,format:'esm',platform:'node',plugins:[{name:'synthetic-privacy',setup(p){p.onResolve({filter:/^virtual:/},args=>({path:args.path,namespace:'synthetic'}));p.onLoad({filter:/.*/,namespace:'synthetic'},args=>({contents:JSON.stringify(args.path==='virtual:coffee-assets'?assets:{installers:{},channels:{}}),loader:'json'}));}}]});
 const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));
 for(const method of ['GET','HEAD']){const response=await worker.fetch(new Request('https://desk.test/privacy.html',{method}),{});assert.equal(response.status,200);assert.match(response.headers.get('Content-Type'),/^text\/html/);assert.equal(await response.text(),method==='GET'?html:'');}
 assert.equal((await worker.fetch(new Request('https://desk.test/api/state'),{})).status,401);
});
test('real registration and login forms retain fields and focus around the shared dialog in Chromium and WebKit',async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import {EmailAccess} from './src/client/email-auth.jsx';import {FormatChoice} from './src/client/workspaces.jsx';import {TeamSettings} from './src/client/role-settings.jsx';const mode=location.hash.slice(1);const noop=()=>{};createRoot(document.getElementById('root')).render(mode==='roles'?<TeamSettings data={{viewer:{is_owner:true,staff_access:true,active_format:'fest'},members:[],role_counts:{},role_catalog:{'custom:fixture':{id:'custom:fixture',title:'Тестовая роль кухни',area:'kitchen',lead:true,permissions:[],version:1}}}} refresh={noop} notify={noop}/>:mode==='first'?<FormatChoice first viewer={{name:'',account_email:'synthetic@test.invalid',home_format:'brew',needs_role:true}} onSaved={noop}/>:<EmailAccess entry={{page:mode==='reapply'?'apply':mode,reapply:mode==='reapply',email:mode==='reapply'?'synthetic@test.invalid':'',member:'synthetic'}} onSignedIn={noop} onDismissLink={noop} onNative={noop}/>);`,resolveDir:process.cwd(),loader:'jsx'},write:false,bundle:true,format:'iife',loader:{'.css':'empty'},define:{'process.env.NODE_ENV':'"production"'}});
 const css=['style.css','workspace.css','interactions.css','choice-field.css','board.css','controls.css','email-auth.css','registration.css'].map(name=>readFileSync(new URL('../src/client/'+name,import.meta.url),'utf8')).join('\n');
 console.log(execFileSync('python3',[new URL('./privacy-registration-browser.py',import.meta.url).pathname],{input:JSON.stringify({js:bundle.outputFiles[0].text,css,startup:readFileSync(new URL('../src/index.html',import.meta.url),'utf8'),privacy:privacyDocument()}),encoding:'utf8'}).trim());
});
