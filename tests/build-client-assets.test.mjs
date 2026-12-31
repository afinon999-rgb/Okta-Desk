import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {buildClient} from '../scripts/build-client.mjs';

test('real client build keeps the startup graph small, separates lazy pages and drops redundant CSS companions',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'desk-assets-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const assets=await buildClient(process.cwd(),dir),names=Object.keys(assets);
 for(const prefix of ['chat-','views-','recipe-catalog-','role-settings-','photo-viewer-']){
  assert(names.some(name=>name.startsWith('/assets/'+prefix)&&name.endsWith('.js')),prefix);
  assert.equal(names.filter(name=>name.startsWith('/assets/'+prefix)&&name.endsWith('.css')).length,prefix==='recipe-catalog-'?1:0,prefix);
 }
 const html=await readFile(path.join(dir,'index.html'),'utf8');
 const modules=JSON.parse(html.match(/id="desk-lazy-modules">([^<]+)</)[1]);
 const {styles:lazyStyles,sizes}=JSON.parse(html.match(/id="desk-lazy-bytes">([^<]+)</)[1]);
 assert.equal(modules.length+lazyStyles.length,sizes.length);
 assert(lazyStyles.length>0&&lazyStyles.every(file=>file.endsWith('.css')));
 for(const [index,name] of [...modules,...lazyStyles].entries()){
  assert(assets[name],name);
  assert.equal(Buffer.from(assets[name].body,'base64').length,sizes[index],name);
 }
 const entry=html.match(/<script type="module" src="([^"]+)"/)[1];
 assert(assets[entry]);
 const icons=[...html.matchAll(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g)];
 assert.equal(icons.length,1);
 assert.deepEqual(Buffer.from(icons[0][1],'base64'),await readFile('design/octopus-a-white/A-Ribbon/Icon.svg'));
 assert.equal((html.match(/<img class="launch-icon" width="80" height="80" alt=""/g)||[]).length,2);
 assert.doesNotMatch(html,/__LAUNCH_ICON__|src="\/app-180\.png"/);
 assert.doesNotMatch(html,/rel="modulepreload"/);
 // Count the actual static imports the browser must resolve before /api/state.
 // Keep both budgets so moving a whole lazy section into the shell cannot pass.
 const shell=new Set([entry]);
 let bytes=0;
 for(const file of shell){
  const source=Buffer.from(assets[file].body,'base64');
  bytes+=source.length;
  for(const match of source.toString().matchAll(/(?:from|import)\s*["'](\/assets\/[\w-]+\.js)["']/g))shell.add(match[1]);
 }
 assert(shell.size<=5,`shell uses ${shell.size} JS requests`);
 assert(bytes<=540000,`shell uses ${bytes} JS bytes`);
 const lazy=JSON.parse(html.match(/id="desk-lazy-imports">([^<]+)</)[1]);
 for(const prefix of ['chat-','views-','photo-viewer-']){
  const page=Object.keys(lazy).find(file=>file.startsWith('/assets/'+prefix));
  assert(page&&!shell.has(page),prefix);
  assert(lazy[page].length>0);
  for(const child of lazy[page])assert(!shell.has(child),`must not preload shared module ${child}`);
 }
 const css=html.match(/href="([^"]+\.css)"/)[1];assert(assets[css]);
 const references=new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"#?]+)"/g)].map(m=>m[1]));
 for(const name of names.filter(name=>name.endsWith('.js'))){
  const js=await readFile(path.join(dir,name),'utf8');
  for(const match of js.matchAll(/["'](\/assets\/[^"']+)["']/g))references.add(match[1]);
 }
 for(const reference of references)assert(assets[reference],reference);
 // The route-style namespace emits independent styles as file assets, referenced by lazy pages.
 const styles=names.filter(name=>name.endsWith('.css')&&name!==css);assert(styles.length>0);
 assert.deepEqual(lazyStyles,[...styles].sort());
 for(const style of styles)assert(references.has(style),style);
 assert(assets['/photo-decoder/LICENSE.txt']);
});
