import test from 'node:test';
import assert from 'node:assert/strict';
import {refreshRequests,shareSnapshot,mergeMessages,mergeThreadRanges,threadPageBounds,pollWhileVisible} from '../src/client/refresh.js';

test('passive reads share the current request, post-write refresh and background privacy lock supersede prior reads',async()=>{
  const group=refreshRequests(),holds=[],received=[];
  const read=async current=>{const value=await new Promise(resolve=>holds.push(resolve));if(current())received.push(value);return value;};
  const first=group.run(read);assert.equal(group.run(read,true),first);
  await Promise.resolve();
  const second=group.run(read);assert.equal(group.run(read,true),second);
  await Promise.resolve();holds[0]('stale');await first;assert.equal(group.run(read,true),second);
  group.invalidate();const afterResume=group.run(read,true);await Promise.resolve();holds[1]('before lock');holds[2]('current');
  await Promise.all([second,afterResume]);assert.deepEqual(received,['current']);
});

test('unchanged snapshots reuse references, while changing authorization and edited records still reach the UI',()=>{
  const prev={viewer:{staff_access:true},topics:[{id:'bar',unread:0}],permissionToRemove:true};
  assert.equal(shareSnapshot(prev,structuredClone(prev)),prev);
  const next=structuredClone(prev);next.viewer.staff_access=false;delete next.permissionToRemove;
  const updated=shareSnapshot(prev,next);assert.notEqual(updated,prev);assert.equal(updated.topics,prev.topics);assert.equal(updated.viewer.staff_access,false);assert(!Object.hasOwn(updated,'permissionToRemove'));
  const page=[{seq:2,body:'two'},{seq:3,as_news:0}];const older=mergeMessages(page,[{seq:1,body:'one'}]);
  assert.deepEqual(older.map(m=>m.seq),[1,2,3]);assert.equal(mergeMessages(older,structuredClone(page)),older);
  const edited=mergeMessages(older,[{seq:3,as_news:1},{seq:4,body:'four'}]);assert.deepEqual(edited.map(m=>m.seq),[1,2,3,4]);assert.equal(edited[0],older[0]);assert.equal(edited[2].as_news,1);
});

test('a long pause exposes missing chat history page by page, including sparse message IDs',()=>{
  const page=(ids,more)=>({messages:ids.map(seq=>({seq})),more});
  const first=mergeThreadRanges([],page([2,8,12],false));
  let ranges=mergeThreadRanges(first,page([46,48,50],true));
  assert.deepEqual(ranges,[{from:0,to:12},{from:46,to:50}]);
  const latest=mergeThreadRanges(ranges,page([61,65,70],true));
  assert.deepEqual(latest,[...ranges,{from:61,to:70}]);
  // The user loads the more recent gap first, then drills back through the older gap.
  ranges=mergeThreadRanges(latest,page([48,50,58],true),61);
  assert.deepEqual(ranges,[{from:0,to:12},{from:46,to:70}]);
  ranges=mergeThreadRanges(ranges,page([32,35,40],true),46);
  assert.deepEqual(ranges,[{from:0,to:12},{from:32,to:70}]);
  ranges=mergeThreadRanges(ranges,page([8,12,22],true),32);
  assert.deepEqual(ranges,[{from:0,to:70}]);
  assert.equal(mergeThreadRanges(ranges,page([8,12,22],true),32),ranges);
  assert.deepEqual(mergeThreadRanges([{from:6,to:8}],page([],false),6),[{from:0,to:8}]);
  assert.deepEqual(mergeThreadRanges(first,page([13,15,19],true)),[{from:0,to:19}]);
});

test('interleaved thread pages retain edits and identity outside the changed section',()=>{
  const old=[1,3,5,7,9].map(seq=>({seq,body:String(seq)}));
  assert.equal(mergeMessages(old,[{...old[1]},{...old[2]}]),old);
  const merged=mergeMessages(old,[{seq:2,body:'two'},{...old[2],body:'edited'},{seq:6,body:'six'}]);
  assert.deepEqual(merged.map(row=>row.seq),[1,2,3,5,6,7,9]);
  assert.equal(merged[3].body,'edited');
  assert.equal(merged[0],old[0]);
  assert.equal(merged[2],old[1]);
  assert.equal(merged.at(-1),old.at(-1));
});

test('bounded thread pages remove deleted messages, including an empty latest page',()=>{
  const old=[1,2,3,4].map(seq=>({seq,body:String(seq)}));
  const latest=mergeMessages(old,[old[0],old[2],old[3]],0,Number.MAX_SAFE_INTEGER);
  assert.deepEqual(latest.map(row=>row.seq),[1,3,4]);assert.equal(latest[0],old[0]);assert.equal(latest[1],old[2]);
  assert.deepEqual(mergeMessages(old,[],0,Number.MAX_SAFE_INTEGER),[]);
  const tail=mergeMessages(old,[old[2],{seq:5,body:'five'}],3,Number.MAX_SAFE_INTEGER);
  assert.deepEqual(tail.map(row=>row.seq),[1,2,3,5]);assert.equal(tail[0],old[0]);assert.equal(tail[1],old[1]);
  assert.equal(mergeMessages(latest,structuredClone(latest),0,Number.MAX_SAFE_INTEGER),latest);
  const olderPage={messages:[old[1],old[2]],more:false},olderBounds=threadPageBounds(olderPage,4,false);
  assert.deepEqual(olderBounds,{from:0,to:3});
  const older=mergeMessages(old,olderPage.messages,olderBounds.from,olderBounds.to);
  assert.deepEqual(older.map(row=>row.seq),[2,3,4]);
  const emptyBounds=threadPageBounds({messages:[],more:false},4,false);
  assert.deepEqual(mergeMessages(old,[],emptyBounds.from,emptyBounds.to).map(row=>row.seq),[4]);
  assert.deepEqual(threadPageBounds({messages:[old[2],old[3]],more:true},5,false),{from:3,to:4});
  assert.deepEqual(threadPageBounds({messages:[old[1],old[2]],more:true},0,2),{from:2,to:3});
});

test('visible polling pauses timers while hidden, resumes immediately and cleans up listeners',t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const doc=new EventTarget();doc.hidden=false;let calls=0,locks=0;
  const stop=pollWhileVisible(6000,()=>calls++,()=>locks++,doc);
  assert.equal(calls,1);t.mock.timers.tick(6000);assert.equal(calls,2);
  doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));assert.equal(locks,1);t.mock.timers.tick(60000);assert.equal(calls,2);
  doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'));assert.equal(calls,3);t.mock.timers.tick(6000);assert.equal(calls,4);
  stop();doc.dispatchEvent(new Event('visibilitychange'));t.mock.timers.tick(6000);assert.equal(calls,4);
});
