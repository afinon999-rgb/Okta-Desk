// Offline regeneration: node scripts/capture-web173.mjs /path/to/Okta-Desk-REG-RU-web173.tar.gz
// Read only the pinned release's embedded asset records. Never import or run
// the old Worker, and never extract archive paths to the filesystem.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {brotliCompressSync} from 'node:zlib';
import {packagedAsset} from './web-release.mjs';
import {retryModule} from '../src/module-retry.js';

const sha256=data=>createHash('sha256').update(data).digest('hex');
const archive=await readFile(process.argv[2]);
if(sha256(archive)!=='b8afe0b3b78bffbc2ae1eb30a821127921a6ed3b3d875f47aaf40af9694d3663')throw Error('Expected the verified web-v173 release');
const worker=execFileSync('tar',['-xzOf','-','dist/server/index.js'],{input:archive,maxBuffer:40*1024*1024,encoding:'utf8'});
const records=new Map();
const record=/"(\/assets\/[\w-]+-[A-Z0-9]{8}\.(?:js|css))":\{tag:'"([\w-]+)"'(?:,retry:\{positions:(\[[\d,]+\]),tags:\[([^\]]+)\]\})?,text:(['`])/g;
for(const match of worker.matchAll(record)){
  const [,url,hash,offsets,tags,quote]=match;
  // This release embeds JS and CSS as text. Decode only the literal forms
  // used by its minifier, then validate the exact bytes against each ETag.
  const text=quote==='`'?/(?:[^`\\]+|\\.)*/y:/(?:[^'\\]+|\\.)*/y;
  text.lastIndex=match.index+match[0].length;
  const [raw]=text.exec(worker);
  if(worker.slice(text.lastIndex,text.lastIndex+2)!==quote+'}')throw Error('Invalid text '+url);
  const source=raw.replace(/\\([\\'`$n])/g,(_,c)=>c==='n'?'\n':c);
  if(records.has(url)||packagedAsset(source).tag!=='"'+hash+'"')throw Error('Invalid asset '+url);
  const positions=offsets?JSON.parse(offsets):undefined;
  if(positions){
    const expected=[1,2,3].map(n=>"'"+packagedAsset(retryModule(source,positions,n)).tag+"'").join(',');
    if(expected!==tags)throw Error('Invalid retry tags for '+url);
  }
  records.set(url,{source,positions});
}

// Seed only dynamic imports and independent route styles. Include their
// dependencies, even if a chunk was also used by the original shell.
const entry=records.get('/assets/okta-desk-7TJUXHXC.js').source;
const graph=new Set([...entry.matchAll(/import\("(\/assets\/[\w-]+\.js)"\)|"(\/assets\/[\w-]+\.css)"/g)].map(m=>m[1]||m[2]));
for(const url of graph){
  const {source}=records.get(url);
  for(const [child] of source.matchAll(/\/assets\/[\w-]+-[A-Z0-9]{8}\.(?:js|css)\b/g))graph.add(child);
}
if(graph.size!==59||[...graph].some(url=>url.startsWith('/assets/okta-')))throw Error('Unexpected web-v173 graph');
const snapshot=JSON.stringify(Object.fromEntries([...graph].sort().map(url=>[url,records.get(url)])));
const bytes=brotliCompressSync(snapshot);
console.log(sha256(snapshot),bytes.length);
await writeFile(new URL('./web173-assets.json.br',import.meta.url),bytes);
