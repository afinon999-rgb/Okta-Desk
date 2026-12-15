import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../src/client/chat.jsx',import.meta.url),'utf8');
const effect=source.match(/const committedTail[^\n]*;\n  useLayoutEffect\(\(\)=>\{([\s\S]*?)\},\[tailSeq,anchor\]\)/)?.[1];
assert.ok(effect,'tail correction runs after the DOM commit');

function fixture(){
  const writes=[];
  const el={scrollHeight:1000,set scrollTop(value){writes.push(value);}};
  const state={tailSeq:0,committedTail:{current:0},sticking:{current:true},anchor:0,feed:{current:el}};
  return {state,el,writes,commit(seq){state.tailSeq=seq;vm.runInNewContext("{\n"+effect+"\n}",state);}};
}

test('new committed tail catches up even when the fetch animation frame used the old height',()=>{
  const f=fixture();
  f.commit(40);assert.deepEqual(f.writes,[1000]);
  // The pending frame has already seen height 1000; React now adds the reply.
  f.el.scrollHeight=1073;f.commit(41);
  assert.deepEqual(f.writes,[1000,1073]);
  // Typing the next draft and changing metadata do not introduce a new tail.
  f.commit(41);assert.equal(f.writes.length,2);
});

test('history, anchor navigation, pagination and removed tails keep their scroll position',()=>{
  const f=fixture();f.commit(40);f.writes.length=0;
  f.state.sticking.current=false;f.commit(41);assert.equal(f.writes.length,0);
  f.state.sticking.current=true;
  // Prepending older rows leaves the tail sequence unchanged.
  f.el.scrollHeight=2000;f.commit(41);assert.equal(f.writes.length,0);
  f.state.anchor=20;f.commit(42);assert.equal(f.writes.length,0);
  f.state.anchor=0;f.commit(42);assert.equal(f.writes.length,0);
  f.commit(41);f.commit(0);assert.equal(f.writes.length,0);
  f.state.feed.current=null;f.commit(43);assert.equal(f.writes.length,0);
});
