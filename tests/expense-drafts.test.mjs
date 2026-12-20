import test from 'node:test';
import assert from 'node:assert/strict';
import {expenseDraftKey,clearSentExpenseDraft} from '../src/client/expense-drafts.js';
test('expense draft identity separates people sharing a wallet and each month',()=>{
 const drafts=new Map(),mine=expenseDraftKey('alice','shared','2026-12'),peer=expenseDraftKey('ben','shared','2026-12'),past=expenseDraftKey('alice','shared','2026-11');
 drafts.set(mine,'Аптека 850');drafts.set(peer,'Кофе 90');drafts.set(past,'Хлеб 50');
 clearSentExpenseDraft(drafts,mine,'Аптека 850');
 assert.equal(drafts.has(mine),false);assert.equal(drafts.get(peer),'Кофе 90');assert.equal(drafts.get(past),'Хлеб 50');
 drafts.set(mine,'Молоко 100');clearSentExpenseDraft(drafts,mine,'Аптека 850');assert.equal(drafts.get(mine),'Молоко 100');
});

test('category reset stays in its description and manual choice persists until an explicit reset',async()=>{
 const {updateExpenseCategory:change}=await import('../src/client/expense-drafts.js');
 let state={category:'home',explicit:false,forget:false};
 state=change(state,{type:'description'});
 assert.equal(state.category,'home');assert.equal(state.explicit,false);
 state=change(state,{type:'choose',category:'cafe'});
 state=change(state,{type:'description'});
 assert.equal(state.category,'cafe');assert.equal(state.explicit,true);
 state=change(state,{type:'reset'});
 assert.deepEqual(state,{category:null,explicit:false,forget:true});
 state=change(state,{type:'description'});
 assert.deepEqual(state,{category:null,explicit:false,forget:false});
 state=change(state,{type:'choose',category:'shops'});
 assert.deepEqual(state,{category:'shops',explicit:true,forget:false});
});
