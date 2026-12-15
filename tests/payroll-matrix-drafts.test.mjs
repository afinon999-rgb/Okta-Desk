import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyMatrix} from '../src/payroll-matrix.js';
import {cleanMatrixQualifications,editableMatrix,reconcileMatrixDrafts} from '../src/client/payroll-matrix-drafts.js';
const current='2026-12-05',future='2026-12-12';
const people=[{id:'cook-a',role:'cook'},{id:'bar-a',role:'barista'}];
function response(rules){return {day:current,nextDay:future,people,byDay:{[current]:{rules},[future]:{rules}}};}

test('editable and previously dirty drafts remove missing and wrong-role qualifications without changing archives',()=>{
  const archived=emptyMatrix();archived.qualifications={'departed':'senior','cook-a':'one','bar-a':'two'};
  const before=structuredClone(archived),draft=editableMatrix(archived,people);
  assert.deepEqual(draft.qualifications,{'cook-a':'one'});assert.deepEqual(archived,before);
  // Refresh after the qualified cook has left Brew, while another date is dirty.
  const value={...response(archived),people:[people[1]]};
  const changed={...draft,amounts:{...draft.amounts,'kmv.barista.bar':'111'}};
  const next=reconcileMatrixDrafts({[current]:draft,[future]:changed},new Set([future]),value,current);
  assert.deepEqual(next.drafts[future].qualifications,{});
  assert.equal(next.drafts[future].amounts['kmv.barista.bar'],'111');
  assert.deepEqual(cleanMatrixQualifications(changed,value.people).qualifications,{});
  assert.deepEqual(archived,before);
});
test('save and undo refresh every untouched date, while retaining only actual edits of another date',()=>{
  const initial=response(null),first=reconcileMatrixDrafts({},new Set(),initial);
  const saved=emptyMatrix();saved.includeYam=true;saved.amounts['kmv.barista.bar']=12345;saved.amounts['moscow.waiter.full']=34567;
  const value=response(saved),refreshed=reconcileMatrixDrafts(first.drafts,first.dirty,value,current);
  assert.equal(refreshed.drafts[future].includeYam,true);
  assert.equal(refreshed.drafts[future].amounts['moscow.waiter.full'],'345.67');
  const changed={...refreshed.drafts[future],amounts:{...refreshed.drafts[future].amounts,'kmv.barista.bar':'222'}};
  const keep=reconcileMatrixDrafts({...refreshed.drafts,[future]:changed},new Set([future]),value,current);
  assert.equal(keep.drafts[future].amounts['kmv.barista.bar'],'222');
  const undone=reconcileMatrixDrafts(refreshed.drafts,new Set(),initial,current);
  assert.deepEqual(undone.drafts[future],emptyMatrix());
});
test('a changed date range drops expired drafts and keeps an edited date still in range',()=>{
  const next='2026-12-19',value={day:future,nextDay:next,people,byDay:{[future]:{rules:null},[next]:{rules:null}}};
  const draft=emptyMatrix();draft.amounts['kmv.barista.bar']='222';
  const updated=reconcileMatrixDrafts({[current]:emptyMatrix(),[future]:draft},new Set([current,future]),value);
  assert.deepEqual(Object.keys(updated.drafts),[future,next]);assert.deepEqual([...updated.dirty],[future]);
  assert.equal(updated.drafts[future].amounts['kmv.barista.bar'],'222');
});

test('equivalent values with different object key order are not treated as an edited draft',()=>{
  const rules=emptyMatrix(),draft=editableMatrix(rules,people);
  const reordered=Object.fromEntries(Object.entries(draft).reverse());
  const result=reconcileMatrixDrafts({[current]:draft,[future]:reordered},new Set([future]),response(rules));
  assert.equal(result.dirty.size,0);
});
