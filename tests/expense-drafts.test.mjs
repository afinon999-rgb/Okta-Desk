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
