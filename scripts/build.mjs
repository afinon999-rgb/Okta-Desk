import {installerHeads,legacyAndroidId,validAppleRelease} from '../src/mobile-install.js';
import {packageInstaller} from './android-release.mjs';
import {execFileSync} from 'node:child_process';
import * as esbuild from 'esbuild';
import { readFile,writeFile,mkdir,cp,rm } from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildClient} from './build-client.mjs';
import {embeddedAssets} from './web-release.mjs';
import {withWeb175Assets} from './web175-assets.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
process.chdir(root);
await rm('dist',{force:true,recursive:true});
await mkdir('dist/server',{recursive:true});
const site=JSON.parse(await readFile('.openai/hosting.json','utf8'));
if(!site.project_id)throw new Error('Missing Site identity');
const release=JSON.parse(await readFile('android/release.json','utf8'));
const apple=JSON.parse(await readFile('ios/release.json','utf8'));
if(!validAppleRelease(apple.url))throw new Error('Expected an official Apple release URL or null');
const older=JSON.parse(await readFile('android/archive.json','utf8'));
const quarantine=JSON.parse(await readFile('android/quarantine.json','utf8'));
if(!Array.isArray(quarantine)||quarantine.some(digest=>typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)))throw new Error('Invalid Android quarantine list');
const installers={};
const distributable=[];
for(const item of [release,...older]){
  if(!/^Okta-Desk-\d+\.\d+\.\d+\.apk$/.test(item.file)||Object.hasOwn(installers,item.file))throw new Error('Invalid Android release filename');
  // Keep withdrawn routes authenticated, without shipping the binary or its download metadata.
  installers[item.file]=null;
  if(!quarantine.includes(item.sha256))distributable.push(item);
}
if(distributable.length){
  const paths=distributable.map(item=>path.join('android','artifacts',item.file));
  const report=JSON.parse(execFileSync('python3',['scripts/verify-android-release.py',...paths],{encoding:'utf8',stdio:['ignore','pipe','inherit']}));
  if(!Array.isArray(report.artifacts)||report.artifacts.length!==paths.length)throw new Error('Incomplete Android verification report');
  for(const [index,item] of distributable.entries()){
    const inspected=report.artifacts[index];
    if(!inspected.packageName||!inspected.signerSha256)throw new Error('Missing verified Android identity');
    const installer=packageInstaller(item,await readFile(paths[index]),inspected.signerSha256,inspected.packageName);
    if(installer.sha256!==report.artifacts[index].sha256||quarantine.includes(installer.sha256))throw new Error('Android installer differs from verified bytes');
    if(item!==release&&(item.packageName??legacyAndroidId)===(release.packageName??legacyAndroidId)&&!(installer.versionCode<release.versionCode))throw new Error('Current Android versionCode must exceed archived releases in the same package');
    installers[item.file]=installer;
  }
}
const client=await buildClient(root,path.resolve('dist/client'));
const assets=await withWeb175Assets(client);
await esbuild.build({absWorkingDir:root,entryPoints:['src/server/worker.js'],outfile:'dist/server/index.js',bundle:true,minify:true,format:'esm',platform:'browser',charset:'utf8',target:'es2022',legalComments:'none',
 plugins:[{name:'embed-site-assets',setup(build){
  build.onResolve({filter:/^virtual:android-installer$/},()=>({path:'android-installer',namespace:'private-release'}));
  build.onLoad({filter:/.*/,namespace:'private-release'},()=>({loader:'json',contents:JSON.stringify({current:release.file,channels:installerHeads(release,older),installers})}));
  build.onResolve({filter:/^virtual:coffee-assets$/},()=>({path:'coffee-assets',namespace:'embed'}));
  build.onLoad({filter:/.*/,namespace:'embed'},()=>({contents:JSON.stringify(embeddedAssets(assets)),loader:'json'}));
 }}]});
// Standalone VPS tools use Node's APIs. Their dependencies stay outside the browser and Sites Worker.
await esbuild.build({entryPoints:['deploy/reg-ru/s3.mjs','deploy/reg-ru/fresh.mjs'],outdir:'dist/reg-ru',
  outExtension:{'.js':'.mjs'},external:['../../scripts/local-db.mjs'],bundle:true,platform:'node',target:'node24',format:'esm',legalComments:'eof'});
await cp('.openai','dist/.openai',{recursive:true});
await cp('drizzle','dist/drizzle',{recursive:true});
const cfg={name:'smena-coffee-team',main:'index.js',triggers:{crons:['* * * * *']},compatibility_date:'2025-04-01',d1_databases:[{binding:'DB',database_name:'smena',migrations_dir:'../drizzle'}],r2_buckets:[{binding:site.r2,bucket_name:'okta-board-media'}]};
await writeFile('dist/server/wrangler.json',JSON.stringify(cfg,null,2)+'\n');
console.log('Built client, Worker, manifest and D1 migrations.');
