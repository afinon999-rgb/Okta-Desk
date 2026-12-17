import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {readFile} from 'node:fs/promises';
const built=await build({stdin:{contents:`import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';import {MentionPushSetting} from './src/client/mention-push.jsx';export const render=(push,sound)=>renderToStaticMarkup(React.createElement(MentionPushSetting,{push,sound}));`,resolveDir:process.cwd(),loader:'jsx'},bundle:true,write:false,platform:'node',format:'esm',banner:{js:"import {createRequire as nodeRequire} from 'node:module';const require=nodeRequire(process.cwd()+'/package.json');"},loader:{'.css':'empty'}});
let number=0;
async function render(agent,query,push){
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:agent}});
  globalThis.window={location:{search:query,origin:'https://desk.test'},matchMedia:()=>({matches:false})};
  globalThis.sessionStorage={getItem:()=>null,setItem:()=>{}};
  const code=built.outputFiles[0].text+'\n// case '+number++;
  const mod=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
  try{return mod.render({supported:true,available:true,enabled:false,...push},{enabled:true});}catch(error){throw new Error(error.message);}
}
test('support 107 APK and TWA never render Web controls during loading, rejection or unavailable native config',async()=>{
  for(const [agent,query] of [['Android OktaDesk/18 OktaDeskMobile',''],['Android','?desk_android=18&desk_package=mobile']]){
    for(const android of [{available:null},{available:null,error:'Синтетическая ошибка'},{available:false},{available:true,enabled:false},{available:true,enabled:true}]){
      const html=await render(agent,query,{android});
      assert.doesNotMatch(html,/Сообщения и новости|Запасной способ|Web Push|Настроить в браузере/);
      assert.match(html,/Короткий звук в чате/);assert.match(html,/Проверить звук чата/);
      if(android.error){assert.match(html,/Синтетическая ошибка/);assert.match(html,/Проверить настройки/);assert.doesNotMatch(html,/Проверяем настройки Android/);}
    }
  }
});
test('support 107 older APK asks to update while an ordinary Android browser retains Web Push',async()=>{
  for(const [agent,query] of [['Android OktaDesk/13 OktaDeskMobile',''],['Android','?desk_android=13&desk_package=mobile'],['Android OktaDesk/14','']]){
    const html=await render(agent,query,{android:{available:false}});
    assert.match(html,/обновите приложение/);assert.doesNotMatch(html,/Сообщения и новости|Web Push|Настроить в браузере/);
  }
  const html=await render('Android','',{android:{available:null}});
  assert.match(html,/Сообщения и новости/);assert.doesNotMatch(html,/Уведомления Android|обновите приложение/);
});
test('support 106 and 108 current and historical panels preserve mounted draft editors and use collapsed summaries',async()=>{
  const expenses=await readFile('src/client/expenses.jsx','utf8');
  assert.match(expenses,/<details className="expense-balance panel"/);assert.doesNotMatch(expenses,/<details className="expense-balance panel"[^>]*open/);
  assert.match(expenses,/<details className="expense-receipt">/);
  assert.ok(expenses.indexOf('<ExpenseComposer')<expenses.indexOf('<details className="expense-history'));
  assert.ok(expenses.indexOf('(page.closed_months||[])')>expenses.indexOf('className="expense-entries"'));
  const chat=await readFile('src/client/chat.jsx','utf8');assert.doesNotMatch(chat,/Уведомления чата/);
});
