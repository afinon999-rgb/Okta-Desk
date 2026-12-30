import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import vm from 'node:vm';
import {build} from 'esbuild';

function python(code,input){
 const result=spawnSync('python3',['-c',code],{encoding:'utf8',input});
 assert.equal(result.status,0,result.stderr||result.stdout);
 return result.stdout;
}

test('real fixture page and POST handler retain reports for 12–22, including two reads of 20, and reject 23',async()=>{
 const page=python("import runpy;print(runpy.run_path('tests/android/mobile_fixture.py')['PAGE'].decode())");
 const module=page.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
 // Only imported storage boundaries are substituted; execute the complete real page body.
 const script=new vm.Script(module.replace(/^import .*?;\n/gm,''));
 const storage=new Map(),scopes=new Map(),files=new Map(),reports=[];
 let initializations=0;
 const shared={Blob,Uint8Array,crypto,
  initializeMobileSettings:async()=>{initializations++;},mobileSaveState:()=> 'ready',
  rememberPushScope:async(account,scope)=>{scopes.set(account,scope);return true;},
  savedPushScope:account=>scopes.get(account)??null,
  saveLocalFile:async(account,file,blob,hash)=>files.set(account+'/'+file+'/'+hash,blob),
  readLocalFile:async(account,file,hash)=>files.get(account+'/'+file+'/'+hash)??null,
  localStorage:{setItem:(key,value)=>storage.set(key,value),getItem:key=>storage.get(key)??null},
  fetch:async(path,options)=>{assert.equal(path,'/proof');assert.equal(options.method,'POST');reports.push(JSON.parse(options.body));return {ok:true};},
 };
 for(const build of [12,13,14,15,16,17,18,19,20,20,21,22,23]){
  const result={textContent:'Checking synthetic data'},before=reports.length,initialized=initializations;
  const context=vm.createContext({...shared,navigator:{userAgent:'Synthetic OktaDesk/'+build},window:{},document:{querySelector:selector=>{assert.equal(selector,'#result');return result;}}});
  await script.runInContext(context);
  assert.equal(result.textContent,build===23?'Failed':'Recorded');
  assert.equal(reports.length,before+(build===23?0:1));
  assert.equal(initializations,initialized+(build===23?0:1));
 }
 assert.deepEqual(reports.map(r=>r.build),[12,13,14,15,16,17,18,19,20,20,21,22]);
 for(const report of reports)assert.deepEqual(report,{build:report.build,preference:true,attachment:true,rawLocalStorage:true});
 const recorded=JSON.parse(python(String.raw`
import io,json,runpy,sys,tempfile,threading
from pathlib import Path
from types import SimpleNamespace
Fixture=runpy.run_path('tests/android/mobile_fixture.py')['Fixture']
reports=json.load(sys.stdin)
with tempfile.TemporaryDirectory() as work:
 receipts=Path(work)/'receipts.jsonl';receipts.touch()
 server=SimpleNamespace(receipts=receipts,lock=threading.Lock())
 def post(data,origin='https://localhost:8443'):
  raw=json.dumps(data).encode()
  handler=object.__new__(Fixture)
  handler.path='/proof';handler.headers={'Origin':origin,'Content-Length':str(len(raw))}
  handler.rfile=io.BytesIO(raw);handler.wfile=io.BytesIO();handler.server=server
  handler.send_response=lambda status:setattr(handler,'status',status)
  handler.send_header=lambda *args:None
  handler.end_headers=lambda:None
  handler.do_POST()
  return handler.status
 for report in reports:assert post(report)==200
 before=receipts.read_bytes()
 assert post({**reports[-1],'build':23})==400
 assert post(reports[-1],origin='https://other.invalid')==403
 assert receipts.read_bytes()==before
 stored=[json.loads(line) for line in receipts.read_text().splitlines()]
 assert sum(row['build']==20 for row in stored)==2
 assert stored==reports
 print(json.dumps(stored))
`,JSON.stringify(reports)));
 assert.deepEqual(recorded,reports);
});

test('real upgrade CLI accepts every prior target and 22, reports 12→22, and rejects 12/23 before adb',()=>{
 const result=JSON.parse(python(String.raw`
import contextlib,io,json,runpy,sys,tempfile
from pathlib import Path
from unittest.mock import patch
# The real main/parser/file checks run. Only the device transport is synthetic.
upgrade=runpy.run_path('tests/android/mobile_upgrade.py')
with tempfile.TemporaryDirectory() as work:
 root=Path(work);receipts=root/'receipts.jsonl';reports=[]
 official=Path('android/artifacts/Okta-Desk-1.8.0.apk').resolve()
 for code in range(13,23):
  receipts.write_text('');calls=[];state={'version':12}
  def transport(command,**kwargs):
   args=command[5:];calls.append(args)
   if args[:2]==['shell','getprop']:
    return {'ro.kernel.qemu':'1','sys.boot_completed':'1','ro.build.version.sdk':'35','ro.build.version.release':'15'}[args[2]]
   if args[:4]==['shell','pm','list','packages']:return ''
   if args[:4]==['shell','service','check','phone']:return 'Service phone: not found'
   if args[0]=='install':
    if '-r' in args:state['version']=code
    return 'Success'
   if args[:3]==['shell','dumpsys','package']:
    old=args[3]=='ru.oktabrew.desk'
    return 'versionCode='+str(11 if old else state['version'])+'\nuserId='+('10001' if old else '10002')+'\nfirstInstallTime=2026-01-01\nandroid.permission.RECORD_AUDIO: granted=true'
   if args[:3]==['shell','am','start']:
    with receipts.open('a') as file:file.write(json.dumps({'build':state['version'],'preference':True,'attachment':True})+'\n')
   return ''
  argv=['mobile_upgrade.py','--adb','synthetic-adb','--serial','emulator-5554','--official',str(official),
        '--first',str(root/'first.apk'),'--next',str(root/'next.apk'),'--next-code',str(code),'--receipts',str(receipts)]
  output=io.StringIO()
  with patch.object(sys,'argv',argv),patch('subprocess.check_output',side_effect=transport),contextlib.redirect_stdout(output):upgrade['main']()
  report=json.loads(output.getvalue());assert report['mobileVersions']==[12,code]
  assert all(report[k] is True for k in ['legacyRetained','inPlaceMobileUpdate','committedPreferenceRetained','indexedDbRetained'])
  assert sum(call[:3]==['shell','am','start'] for call in calls)==2
  reports.append(report)
 for code in (12,23):
  argv[argv.index('--next-code')+1]=str(code)
  with patch.object(sys,'argv',argv),patch('subprocess.check_output') as adb,contextlib.redirect_stderr(io.StringIO()) as error:
   try:upgrade['main']()
   except SystemExit as rejected:assert rejected.code==2
   else:raise AssertionError('Unknown target admitted')
   assert 'invalid choice' in error.getvalue()
   adb.assert_not_called()
 print(json.dumps(reports))
`));
 assert.deepEqual(result.map(r=>r.mobileVersions),[13,14,15,16,17,18,19,20,21,22].map(code=>[12,code]));
});

test('Android fixture serves the complete real static import graph of every allowed module',async()=>{
 const fixture=JSON.parse(python(String.raw`
import io,json,runpy
fixture=runpy.run_path('tests/android/mobile_fixture.py')
modules={}
for url,path in fixture['MODULES'].items():
 handler=object.__new__(fixture['Fixture']);handler.path=url;handler.wfile=io.BytesIO()
 handler.send_response=lambda status:setattr(handler,'status',status)
 handler.send_header=lambda *args:None
 handler.end_headers=lambda:None
 handler.do_GET()
 assert handler.status==200 and handler.wfile.getvalue()==path.read_bytes(),url
 modules[url]=handler.wfile.getvalue().decode()
print(json.dumps({'page':fixture['PAGE'].decode(),'modules':modules}))
`));
 const page=fixture.page.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
 const compile=modules=>build({entryPoints:['/fixture-page.js',...Object.keys(modules)],bundle:true,write:false,outdir:'unused',logLevel:'silent',
  plugins:[{name:'fixture-allowlist',setup(builder){
   builder.onResolve({filter:/.*/},args=>{
    const url=new URL(args.path,'https://fixture.invalid'+(args.importer||'/'));
    if(url.origin!=='https://fixture.invalid')throw Error('External fixture import: '+url.href);
    return {path:url.pathname+url.search,namespace:'fixture'};
   });
   builder.onLoad({filter:/.*/,namespace:'fixture'},args=>{
    const contents=args.path==='/fixture-page.js'?page:modules[args.path];
    if(contents===undefined)throw Error('Module not served by fixture: '+args.path);
    return {contents,loader:'js'};
   });
  }}]});
 await compile(fixture.modules);
 // The old allowlist must fail even though the page body itself has no such import.
 const missing={...fixture.modules};delete missing['/read-recovery.js'];
 await assert.rejects(compile(missing),/Module not served by fixture: \/read-recovery\.js/);
});
