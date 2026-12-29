// Offline regeneration: node scripts/capture-web170.mjs /path/to/Okta-Desk-REG-RU-web170.tar.gz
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
if(sha256(archive)!=='9fa5f429cb9ebb9a1838f47bd6427813b82a44475916e6cb0657d1bd8f40c927')throw Error('Expected the verified web-v170 release');
const worker=execFileSync('tar',['-xzOf','-','dist/server/index.js'],{input:archive,maxBuffer:40*1024*1024,encoding:'utf8'});
const records=new Map();
const record=/"(\/assets\/[\w-]+-[A-Z0-9]{8}\.(?:js|css))":\{body:"([\w+/=]+)",tag:'"([\w-]+)"'(?:,retry:\{positions:(\[[\d,]+\]),tags:\[([^\]]+)\]\})?\}/g;
for(const [,url,encoded,hash,offsets,tags] of worker.matchAll(record)){
  const source=Buffer.from(encoded,'base64').toString('utf8');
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
const entry=records.get('/assets/okta-desk-AU37P2YU.js').source;
const graph=new Set([...entry.matchAll(/import\("(\/assets\/[\w-]+\.js)"\)|"(\/assets\/[\w-]+\.css)"/g)].map(m=>m[1]||m[2]));
for(const url of graph){
  const {source}=records.get(url);
  for(const [child] of source.matchAll(/\/assets\/[\w-]+-[A-Z0-9]{8}\.(?:js|css)\b/g))graph.add(child);
}
if(graph.size!==64||[...graph].some(url=>url.startsWith('/assets/okta-')))throw Error('Unexpected web-v170 graph');
const snapshot=JSON.stringify(Object.fromEntries([...graph].sort().map(url=>[url,records.get(url)])));
const bytes=brotliCompressSync(snapshot);
console.log(sha256(snapshot),bytes.length);
await writeFile(new URL('./web170-assets.json.br',import.meta.url),bytes);
