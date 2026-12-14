// Fast offline source checks. The signed installers and full release suite are
// verified separately by the project's verify-candidate workflow.
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';

const root=process.cwd();
const esbuild=createRequire(resolve(root,'package.json'))('esbuild');
const {buildClient}=await import(pathToFileURL(resolve(root,'scripts/build-client.mjs')));
await buildClient(root,resolve(root,'dist/client'));
await esbuild.build({
  entryPoints:['deploy/reg-ru/s3.mjs','deploy/reg-ru/fresh.mjs'],outdir:'dist/reg-ru',
  outExtension:{'.js':'.mjs'},external:['../../scripts/local-db.mjs'],bundle:true,
  platform:'node',target:'node24',format:'esm',legalComments:'eof'
});
const distributionTests=new Set([
  'android-release','android','collections','email-session-boundary','public-registration-route',
  'reg-ru','reg-storage','scheduled-direct','staff-files','team','web-release'
].map(name=>name+'.test.mjs'));
const files=(await readdir('tests')).filter(name=>name.endsWith('.test.mjs')&&!distributionTests.has(name));
if(!files.includes('staff-desk.test.mjs')||
   (existsSync('src/server/ai-team.js')&&!files.includes('ai-team.test.mjs'))){
  throw Error('Required source tests are missing');
}
const result=spawnSync(process.execPath,['--test','--test-concurrency=2','--test-reporter=spec',
  ...files.map(name=>resolve(root,'tests',name))],{stdio:'inherit'});
if(result.status!==0)process.exit(1);
console.log('OKTA_TEAM_CHECKS_PASSED');
