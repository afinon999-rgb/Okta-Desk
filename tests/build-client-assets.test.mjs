import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {buildClient} from '../scripts/build-client.mjs';

test('real client build omits redundant lazy CSS companions and keeps shell and independent styles',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'desk-assets-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const assets=await buildClient(process.cwd(),dir),names=Object.keys(assets);
 for(const prefix of ['chat-','views-','recipe-catalog-','role-settings-']){
  assert(names.some(name=>name.startsWith('/assets/'+prefix)&&name.endsWith('.js')),prefix);
  assert.equal(names.filter(name=>name.startsWith('/assets/'+prefix)&&name.endsWith('.css')).length,prefix==='recipe-catalog-'?1:0,prefix);
 }
 const html=await readFile(path.join(dir,'index.html'),'utf8');
 const entry=html.match(/<script type="module" src="([^"]+)"/)[1];
 assert(assets[entry]);
 assert.doesNotMatch(html,/rel="modulepreload"/);
 const css=html.match(/href="([^"]+\.css)"/)[1];assert(assets[css]);
 const references=new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"#?]+)"/g)].map(m=>m[1]));
 for(const name of names.filter(name=>name.endsWith('.js'))){
  const js=await readFile(path.join(dir,name),'utf8');
  for(const match of js.matchAll(/["'](\/assets\/[^"']+)["']/g))references.add(match[1]);
 }
 for(const reference of references)assert(assets[reference],reference);
 // The route-style namespace emits independent styles as file assets, referenced by lazy pages.
 const styles=names.filter(name=>name.endsWith('.css')&&name!==css);assert(styles.length>0);
 for(const style of styles)assert(references.has(style),style);
 assert(assets['/photo-decoder/LICENSE.txt']);
});
