import {spawnSync} from 'node:child_process';
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {installFixtureWorker,bindFixtureEvent,fixtureDevice,fixtureSubscription} from '../scripts/push-preview-fixture.mjs';
import {validPreviewBinding} from '../src/server/push-preview-binding.js';import {sha256} from '../src/server/common.js';
test('isolated fixture injects binding only in its worker env, serves current SW and blocks every provider request',async t=>{
 const original=globalThis.fetch;let relayed=0,local=0,observed;
 globalThis.fetch=async()=>{local++;return new Response('local');};t.after(()=>globalThis.fetch=original);
 const worker={fetch:async(_req,env)=>{relayed++;observed=env;return new Response('fixture');}},input={DB:{fixture:true},BUCKET:{fixture:true}};installFixtureWorker(worker);
 const sw=await worker.fetch(new Request('http://127.0.0.1/sw.js'),input);assert.equal(await sw.text(),readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'));assert.equal(relayed,0);
 await worker.fetch(new Request('http://127.0.0.1/api/activity/notices'),input);assert.equal(relayed,1);assert.equal(input.OKTA_PUSH_PRIVATE_KEY,undefined);assert.equal(observed.DB,input.DB);assert.equal(observed.BUCKET,input.BUCKET);assert.equal(typeof observed.OKTA_PUSH_PRIVATE_KEY,'string');
 await globalThis.fetch('http://127.0.0.1/fixture');assert.equal(local,1);for(const host of ['https://web.push.apple.com','https://fcm.googleapis.com','https://oauth2.googleapis.com'])assert.throws(()=>globalThis.fetch(host),/blocks external/);assert.equal(local,1);
 const event={kind:'message',seq:7,path:'/#topics/test?message=7'};event.previewBinding=await bindFixtureEvent(event);const proof=await sha256(JSON.stringify([fixtureSubscription.endpoint,fixtureSubscription.keys.p256dh,fixtureSubscription.keys.auth]));assert.equal(await validPreviewBinding(observed,fixtureDevice.member_id,proof,event),true);assert.equal(await validPreviewBinding(observed,'different-account',proof,event),false);assert.equal(await validPreviewBinding(observed,fixtureDevice.member_id,proof,{...event,seq:8}),false);
});

test('all three temporary preview imports use portable file URLs with spaces, fragments and Windows drives',()=>{
 const result=spawnSync('python3',['-B','-c',String.raw`
import ast,pathlib,subprocess,tempfile
source=ast.parse(pathlib.Path('scripts/check-workspace-ui.py').read_text(encoding='utf-8'))
preview=next(node for node in source.body if isinstance(node,ast.FunctionDef) and node.name=='staff_preview')
imports=[node.value for node in ast.walk(preview) if isinstance(node,ast.Assign) and any(isinstance(t,ast.Subscript) and isinstance(t.value,ast.Name) and t.value.id=='command' for t in node.targets)]
assert len(imports)==3, 'preload and both clocks must retain their --import checks'
class WindowsModule(pathlib.PureWindowsPath):
 def resolve(self):
  assert self.is_absolute()
  return self
with tempfile.TemporaryDirectory(prefix='portable preview ') as temporary:
 folder=pathlib.Path(temporary)/'space # Unicode каталог';folder.mkdir()
 for index,expression in enumerate(imports):
  module=folder/('fixture '+str(index)+'.mjs')
  module.write_text('globalThis.previewImportFixture='+str(index)+';\n',encoding='utf-8')
  arguments=eval(compile(ast.Expression(expression),'<preview-import>','eval'),{'preload':module,'clock':module})
  assert arguments==['--import',module.resolve().as_uri()], arguments
  assert '%20' in arguments[1] and '%23' in arguments[1]
  subprocess.run(['node',*arguments,'--input-type=module','-e','if(globalThis.previewImportFixture!=='+str(index)+')process.exit(1)'],cwd=folder,check=True,capture_output=True,text=True)
  windows=WindowsModule('C:/Users/Test User/AppData/Local/Temp/space # каталог')/module.name
  arguments=eval(compile(ast.Expression(expression),'<preview-windows-import>','eval'),{'preload':windows,'clock':windows})
  assert arguments==['--import',windows.as_uri()], arguments
  assert arguments[1].startswith('file:///C:/') and '%20' in arguments[1] and '%23' in arguments[1]
print('Three real host Node preloads and three Windows drive URL forms passed')
`],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.stdout||String(result.error));
});
