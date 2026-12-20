import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';

test('Mobile19 changes only the native pairing card and keeps Mobile18 sources and permissions intact',()=>{
 const result=spawnSync('python3',['-c',String.raw`
import pathlib,runpy,tempfile,xml.etree.ElementTree as ET
mobile=runpy.run_path('android/mobile/build.py')
attr='{http://schemas.android.com/apk/res/android}'
with tempfile.TemporaryDirectory() as work:
 root=pathlib.Path(work)
 old=root/'18';new=root/'19';old.mkdir();new.mkdir()
 mobile['prepare'](old,'2.0.6',18,None)
 mobile['prepare'](new,'2.0.7',19,None)
 package=pathlib.Path('src/ru/oktabrew/desk/mobile')
 assert (old/package/'DeskPushActivity.java').read_bytes()==pathlib.Path('android/mobile/push/DeskPushActivity.java').read_bytes()
 assert (new/package/'DeskPushActivity.java').read_bytes()==pathlib.Path('android/mobile/push19/DeskPushActivity.java').read_bytes()
 before=ET.parse(old/'AndroidManifest.xml');after=ET.parse(new/'AndroidManifest.xml')
 assert after.getroot().get(attr+'versionCode')=='19'
 assert after.getroot().get(attr+'versionName')=='2.0.7'
 after.getroot().set(attr+'versionCode','18');after.getroot().set(attr+'versionName','2.0.6')
 assert ET.tostring(before.getroot())==ET.tostring(after.getroot()), 'permissions or other components changed'
 changed={'AndroidManifest.xml',str(package/'DeskPushActivity.java')}
 for source in old.rglob('*'):
  if source.is_file() and source.relative_to(old).as_posix() not in changed:
   assert source.read_bytes()==(new/source.relative_to(old)).read_bytes(),source
 added={p.relative_to(new).as_posix() for p in new.rglob('*') if p.is_file() and not (old/p.relative_to(new)).exists()}
 assert added=={str(package/'DeskPushDialog.java')},added
`],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
test('native consent and permission callbacks stay unchanged and dismissal only closes the screen',async()=>{
 const old=await readFile('android/mobile/push/DeskPushActivity.java','utf8');
 const current=await readFile('android/mobile/push19/DeskPushActivity.java','utf8');
 const method=(text,start,end)=>text.slice(text.indexOf(start),text.indexOf(end,text.indexOf(start)));
 for(const [start,end] of [['    private void allowNotifications()', '    private void connectDevice()'],['    private static String message(Exception error)', '\n    }']])assert.equal(method(current,start,end),method(old,start,end));
 assert.match(current,/"Подключить", this::allowNotifications, "Отмена", this::finish/);
 assert.match(current,/DeskPermissionSettings\.open\(this, true\); finish\(\);/);
 assert.match(current,/"Готово", this::finish, null, null/);
 assert.match(current,/if \(isFinishing\(\) \|\| isDestroyed\(\)\) return;/);
 const dialog=await readFile('android/mobile/push19/DeskPushDialog.java','utf8');
 assert.match(dialog,/setOnCancelListener\(ignored -> activity\.finish\(\)\)/);
 assert.match(dialog,/setAllCaps\(false\)/);assert.match(dialog,/COMPLEX_UNIT_SP/);
 assert.match(dialog,/extends|new ScrollView/);assert.match(dialog,/View\.MeasureSpec\.AT_MOST/);
 assert.match(dialog,/new LinearLayout\.LayoutParams\(-1, -2\)/);
 assert(!dialog.includes('requestPermissions'));assert(!dialog.includes('allowNotifications'));
});

test('review offers cancellation before consent while active pairing clearly continues after closing',async()=>{
 const old=await readFile('android/mobile/push/DeskPushActivity.java','utf8');
 const current=await readFile('android/mobile/push19/DeskPushActivity.java','utf8');
 const review=current.slice(current.indexOf('public void onCreate('),current.indexOf('private void allowNotifications()'));
 assert.match(review,/loading\("Проверяем подключение телефона…", "Отмена"\)/);
 const connecting=current.slice(current.indexOf('private void connectDevice()'),current.indexOf('private void loading('));
 assert.match(connecting,/loading\("Подключаем уведомления Android… Можно закрыть окно, подключение продолжится\.", "Закрыть"\)/);
 assert(!connecting.includes('"Отмена"'));
 assert.match(current,/card\("Уведомления Okta-Desk", message, action, this::finish, null, null\)/);
 // Closing a screen does not cancel the accepted pending credential or completion.
 // Compare the entire worker through the success callback with the archived path.
 const worker=text=>text.slice(text.lastIndexOf('        DeskPushClient.execute(() -> {'),text.indexOf('                onScreen(() ->',text.lastIndexOf('        DeskPushClient.execute(() -> {')));
 assert.equal(worker(current),worker(old));
 assert.match(worker(current),/putString\("pending", pending\.toString\(\)\)\.commit\(\)/);
 assert.match(worker(current),/DeskPushClient\.complete\(context\)/);
});
