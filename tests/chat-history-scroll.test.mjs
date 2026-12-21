import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../src/client/chat.jsx',import.meta.url),'utf8');
// Bound each candidate by the next effect before selecting its exact dependencies.
// A different layout effect must never be swallowed into this isolated VM body.
const hooks=[...source.matchAll(/\buse(?:Layout)?Effect\(/g)];
const effects=hooks.map((hook,index)=>source.slice(hook.index,hooks[index+1]?.index??source.length)
  .match(/^useLayoutEffect\(\(\)=>\{([\s\S]*?)\},\[messages,historyPlace,anchor\]\);/)).filter(Boolean);
assert.equal(effects.length,1,'expected exactly one isolated history restoration layout effect');
const effect=effects[0][1];
function fixture(){
  const rows=new Map();
  const el={scrollTop:400,scrollHeight:1200,clientHeight:300,getBoundingClientRect:()=>({top:50}),
    querySelector:selector=>rows.get(Number(selector.match(/"(\d+)"/)[1]))};
  const state={feed:{current:el},historyPlace:null,restoredPlace:{current:null},anchor:0,focused:{current:false}};
  return {el,state,rows,commit(){vm.runInNewContext('(()=>{'+effect+'})()',state);}};
}
test('anchor focuses the rendered target once within this feed, including 14 and 39',()=>{
  for(const anchor of [14,39]){
    const f=fixture();f.state.anchor=anchor;f.commit();assert.equal(f.state.focused.current,false);
    f.rows.set(anchor,{getBoundingClientRect:()=>({top:650,height:60})});
    f.commit();assert.equal(f.el.scrollTop,880);assert.equal(f.state.focused.current,true);
    f.el.scrollTop=100;f.commit();assert.equal(f.el.scrollTop,100,'poll must not refocus');
  }
});
test('prepend corrects residual visible-row drift with and without native anchoring',()=>{
  for(const native of [0,73,200]){
    const f=fixture();f.state.historyPlace={feed:f.el,seq:39,offset:-10,top:400,height:1200};
    f.el.scrollTop+=native;f.el.scrollHeight+=200;
    f.rows.set(39,{getBoundingClientRect:()=>({top:40+200-native,height:50})});
    f.commit();assert.equal(f.el.scrollTop,600);
    f.el.scrollTop=620;f.commit();assert.equal(f.el.scrollTop,620,'restore only once');
  }
});
test('fallback uses absolute post-commit height; an old feed and incoming messages cannot restore history',()=>{
  const f=fixture();f.state.historyPlace={feed:f.el,seq:39,offset:0,top:400,height:1200};
  f.el.scrollTop=600;f.el.scrollHeight=1400;f.commit();assert.equal(f.el.scrollTop,600);
  f.state.historyPlace={...f.state.historyPlace,feed:{}};f.el.scrollHeight=1500;f.commit();assert.equal(f.el.scrollTop,600);
  f.state.historyPlace=null;f.commit();assert.equal(f.el.scrollTop,600);
  const fetch=source.slice(source.indexOf('const fetchPage='),source.indexOf('const load=useCallback'));
  assert.doesNotMatch(fetch,/requestAnimationFrame|document\.getElementById/);
});
