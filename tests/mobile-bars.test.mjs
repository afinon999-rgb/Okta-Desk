import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
const read=file=>readFile(new URL('../'+file,import.meta.url),'utf8');

test('phone bars keep format switching, three action targets and system safe areas',async()=>{
  const [css,jsx,app]=await Promise.all([read('src/client/workspace.css'),read('src/client/workspaces.jsx'),read('src/client/app.jsx')]);
  const phone=css.slice(css.indexOf('/* Compact phone bars'),css.indexOf('/* Extra narrow screens'));
  assert.match(phone, /@media \(max-width:760px\)/);
  assert.match(phone, /min-height:44px;gap:6px/);
  assert.match(phone, /pointer:coarse\) and \(orientation:landscape\) and \(max-width:1000px\) and \(max-height:550px/);
  assert.match(phone, /@media \(max-width:340px\)/);
  assert.match(phone, /@media \(min-width:366px\) and \(max-width:760px\)/);
  assert.match(phone, /board-identity:has\(\.format-switch\) \{gap:10px/);
  for(const side of ['left','right'])assert.ok(phone.includes(`max(var(--gutter),env(safe-area-inset-${side},0px))`));
  for(const side of ['left','right'])assert.ok(phone.includes(`max(5px,env(safe-area-inset-${side},0px))`));
  assert.match(phone, /\.board-identity \{flex-direction:row;align-items:center/);
  assert.match(phone, /font-size:clamp\(1rem,calc\(10vw - 1rem\),1.62rem\)/);
  assert.match(phone, /brand-format \{display:inline-flex;margin:0;font-size:12px;line-height:1.2;flex:none/);
  assert.match(phone, /format-switch svg \{flex:none/);
  assert.match(phone, /\.board-actions \.icon-button,\.board-actions \.account-button \{width:44px;height:44px;flex:none/);
  assert.match(jsx, /onClick=\{open\}>\{label\}<ChevronDown size=\{14\}/);
  for(const feature of ['icon={Wallet}','mailButton','className="account-button"'])assert.ok(app.includes(feature));
  assert.doesNotMatch(phone, /display:none|overflow:hidden|transform:scale|font-size:0/);
});

test('compact navigation retains safe bottom and active capsule colors',async()=>{
  const css=await read('src/client/workspace.css');
  const phone=css.slice(css.indexOf('/* Compact phone bars'),css.indexOf('/* Extra narrow screens'));
  assert.match(phone,/padding:1px max\(4px,env\(safe-area-inset-right,0px\)\) max\(2px,env\(safe-area-inset-bottom,0px\)\)/);
  assert.match(phone,/min-height:44px;padding-block:0;gap:2px/);
  assert.match(phone,/width:38px;height:25px/);
  assert.match(css,/\.mobile-nav button.active \.mobile-nav-icon \{background:var\(--brand\);color:var\(--on-brand\)\}/);
  assert.match(css,/\.mobile-nav button.active \.mobile-nav-icon svg \{color:var\(--on-brand\)\}/);
  assert.doesNotMatch(phone, /\.thread|\.composer|\.main-content|position:relative|top:2px/);
});

test('short personal search hint keeps its accessible name and workspace check',async()=>{
  const [direct,search,check]=await Promise.all([read('src/client/direct-chats.jsx'),read('src/client/search-box.jsx'),read('scripts/check-workspace-ui.py')]);
  assert.match(direct,/placeholder="Имя или сообщение"/);
  assert.match(search,/aria-label=\{placeholder\}/);
  assert.match(check,/get_by_placeholder\("Тема или сообщение", exact=True\)/);
  assert.doesNotMatch(direct+check,/Имя или последнее сообщение/);
});

test('below 320px the short mark preserves the home accessible name and targets',async()=>{
  const [css,app]=await Promise.all([read('src/client/workspace.css'),read('src/client/app.jsx')]);
  const micro=css.slice(css.indexOf('/* Extra narrow screens'));
  assert.match(micro, /@media \(max-width:365px\)/);
  assert.match(micro, /width:44px;min-width:44px;height:44px;min-height:44px/);
  assert.equal((micro.match(/content:'O-D';font-size:20px/g)||[]).length,3);
  assert.doesNotMatch(micro,/content:'OD'/);
  assert.match(micro,/margin-inline-end:auto/);
  assert.match(micro,/\.board-actions \.icon-button>svg \{width:17px;height:17px\}/);
  assert.match(app, /aria-label="Okta-Desk · Главная"/);
  assert.match(micro, /\.mobile-nav \{gap:2px\}/);
  assert.match(micro, /\.mobile-nav button \{font-size:10px\}/);
  assert.doesNotMatch(micro, /display:none|visibility:hidden|\.board-actions [^{]+\{(?:width|height):(?:3|4)\dpx/);
});

test('support 95 installed Apple bars separate system fill without changing Android geometry',async()=>{
  const css=await read('src/client/workspace.css');
  const apple=css.slice(css.indexOf('@supports (-webkit-touch-callout:none)'));
  assert.match(apple,/@media \(display-mode:standalone\) and \(max-width:760px\)/);
  assert.match(apple,/\.board-header \{background:var\(--canvas\)\}/);
  assert.match(apple,/\.board-header-inner \{background:var\(--masthead\)\}/);
  assert.match(apple,/\.mobile-nav \{[^}]*background:var\(--canvas\);border-top:0;padding-top:0;\s*padding-bottom:max\(2px,calc\(min\(44px,env\(safe-area-inset-bottom,0px\)\) - var\(--covered-bottom,0px\)\)\);/);
  assert.match(apple,/justify-content:flex-end;padding-bottom:1px;gap:1px/);
  assert.match(apple,/height:24px;min-height:24px/);
  assert.doesNotMatch(apple,/safe-area-inset-(?:top|right|left)|height:4[0-3]px|min-height:4[0-3]px/);
});

test('both navigation menus count one state snapshot, excluding the retired room, keeping silent chats and only one news mirror',async()=>{
  const {chatUnread}=await import('../src/client/chat-unread.js');
  const topic={id:'bar',unread:7,muted:true},broadcast={kind:'lead',id:'lead:brew:news',unread:2};
  const data={topics:[topic,{id:'announcements',unread:4}],rooms:[broadcast,{kind:'direct',unread:5}],chat_archive:{unread:3}};
  assert.equal(chatUnread(null),0);
  assert.equal(chatUnread(data),16);
  assert.equal(chatUnread({...data,topics:[topic]}),14);
  const app=await read('src/client/app.jsx');
  assert.match(app,/const unread=chatUnread\(data\)/);
  assert.equal((app.match(/Непрочитанных сообщений с учётом чатов без звука/g)||[]).length,2);
});
