import assert from 'node:assert/strict';
import test from 'node:test';
import {androidInstallEntry,androidNoticeEntry,initialEmailEntry,leavePublicEntry,signInDestination,passwordChangeIssue,takePasswordLink,validPassword} from '../src/client/email-session.js';

test('password links are scrubbed before use, including incomplete links, without changing workspace routes',()=>{
  const token='a'.repeat(43),replaced=[];
  const read=hash=>takePasswordLink({pathname:'/',hash},{replaceState:(_state,_title,url)=>replaced.push(url)});
  for(const purpose of ['activate','reset']){
    assert.deepEqual(read('#'+purpose+'/'+token),{page:purpose,token});
    assert.deepEqual(read('#'+purpose+'/bad?value'),{page:purpose,token:''});
  }
  assert.deepEqual(read('#reset'),{page:'reset',token:''});
  assert.equal(read('#topics/coffee?region=domodedovo'),null);
  assert.deepEqual(replaced,['/','/','/','/','/']);
});

test('registration and recovery use the server password limits measured in Unicode code points',()=>{
  assert.equal(validPassword('☕'.repeat(7)),false);
  assert.equal(validPassword('☕'.repeat(8)),true);
  assert.equal(validPassword('🐙'.repeat(128)),true);
  assert.equal(validPassword('🐙'.repeat(129)),false);
  assert.equal(validPassword('x'.repeat(7)+'\uD800'),false);
});

test('direct registration is explicit, leaves for the canonical root, and respects password links',()=>{
  for(const pathname of ['/register','/register/']){
    const changed=[],history={replaceState:(_state,_title,url)=>changed.push(url)};
    assert.deepEqual(initialEmailEntry({pathname,hash:''},history),{page:'apply',direct:true});
    assert.deepEqual(changed,[]);
    leavePublicEntry({pathname},history);
    const token='b'.repeat(43);
    assert.deepEqual(initialEmailEntry({pathname,hash:'#reset/'+token},history),{page:'reset',token});
    assert.deepEqual(changed,['/','/']);
  }
  const history={replaceState:()=>assert.fail('ordinary workspace URLs must be preserved')};
  for(const pathname of ['/','/register-new','/register/invite']){
    assert.deepEqual(initialEmailEntry({pathname,hash:'#topics'},history),{page:'app'});
    leavePublicEntry({pathname},history);
  }
});

test('new passwords match exactly, preserve Unicode and whitespace and must differ from the original',()=>{
  const current='Моя первая фраза',next='  Новая фраза для входа  ';
  assert.equal(passwordChangeIssue(current,next,next),'');
  assert.match(passwordChangeIssue(current,next,next.trim()),/не совпадают/);
  assert.match(passwordChangeIssue(current,current,current),/отличается/);
  assert.match(passwordChangeIssue(current,'x','x'),/8 до 128/);
  assert.equal(passwordChangeIssue(null,'🐙'.repeat(12),'🐙'.repeat(12)),'');
});

test('a shared recovery link opens a public reset form and returns to the canonical sign-in page',()=>{
  const urls=[],history={replaceState:(_state,_title,url)=>urls.push(url)};
  assert.deepEqual(initialEmailEntry({pathname:'/recover',hash:''},history),{page:'recovery',direct:true});
  assert.deepEqual(initialEmailEntry({pathname:'/recover/',hash:'#code'},history),{page:'backup',direct:true});
  leavePublicEntry({pathname:'/recover/'},history);
  assert.deepEqual(urls,['/']);
});

test('Android download opens before sign-in and ignores external destinations',()=>{
  const history={replaceState:()=>assert.fail('keep the installer link while signing in')};
  const location={pathname:'/',search:'?install=android&return_to=https%3A%2F%2Fexample.test%2F',hash:''};
  assert.deepEqual(initialEmailEntry(location,history),{page:'android-install',direct:true});
  leavePublicEntry(location,history);
  assert.equal(androidInstallEntry(location),true);
  assert.equal(signInDestination(location),'/?install=android');
  for(const other of [{...location,pathname:'/register'},{...location,search:'?return_to=https://example.test'},
    {...location,search:'?install=https://example.test'}]){
    assert.equal(androidInstallEntry(other),false);
    assert.equal(signInDestination(other),'/');
  }
});

test('Android notification enrollment returns to the approved same-origin browser page after sign-in',()=>{
  const here={pathname:'/',search:'?notifications=android&return_to=https://elsewhere.test/',hash:''};
  assert(androidNoticeEntry(here));assert.equal(signInDestination(here),'/?notifications=android');
  assert.equal(signInDestination({...here,search:'?notifications=https://elsewhere.test'}),'/');
  assert.equal(signInDestination({...here,pathname:'/recover'}),'/');
});
