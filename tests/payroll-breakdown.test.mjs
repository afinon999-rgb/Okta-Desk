import test from 'node:test';
import assert from 'node:assert/strict';
import {payrollBreakdown,payrollPlaces} from '../src/client/payroll-breakdown.js';
const line=(branch,area,paid,units=1)=>({branch,area,paid,units,day:'2026-12-12',code:'У',role:'synthetic'});
function report(){return {employees:[{id:'synthetic',name:'Синтетический сотрудник',bar:2,kitchen:1,total:12105,bonuses:101,pending:['Не указана ставка'],lines:[line('oktyabrya','bar',10001),line('kirova','kitchen',null),line('yam','bar',0)],manual:[{id:'manual',action:'manual-shift',status:'ready',...line('internal:prep-kitchen','kitchen',2003,0.5)},{id:'bonus',action:'bonus',status:'ready',paid:101},{id:'cancelled',action:'manual-shift',status:'withdrawn',...line('essentuki','bar',99999)}]}],unmatched:[{branch:'kirova',area:'kitchen',name:'Синтетическая строка'}],review:[{area:'bar',reason:'synthetic'}],comments:[{person:'synthetic',text:'Синтетический комментарий'}]};}
test('payroll view reconciles integer kopecks without counting bonuses or withdrawn entries twice',()=>{
 const source=report(),before=JSON.stringify(source),all=payrollBreakdown(source);
 assert.equal(all.known,12105);assert.equal(all.sourceTotal,12105);assert.equal(all.difference,0);assert.equal(all.unknown,1);assert.equal(all.withdrawn,1);
 assert.equal(all.employees[0],source.employees[0]);assert.equal(JSON.stringify(source),before);
 let sum=0;for(const [id] of payrollPlaces.filter(([id])=>id))sum+=payrollBreakdown(source,id).known;
 assert.equal(sum+payrollBreakdown(source,'@none').known,all.known);
 const bonus=payrollBreakdown(source,'@none','@none');assert.equal(bonus.known,101);assert.equal(bonus.employees[0].manual.length,1);
 const zc=payrollBreakdown(source,'internal:prep-kitchen','kitchen');assert.equal(zc.known,2003);assert.equal(zc.employees[0].kitchen,0.5);
 const unpaid=payrollBreakdown(source,'yam','bar');assert.equal(unpaid.known,0);assert.equal(unpaid.employees[0].unpaid,1);
 const cancelled=payrollBreakdown(source,'essentuki');assert.equal(cancelled.known,0);assert.equal(cancelled.withdrawn,1);assert.equal(cancelled.employees[0].manual[0].status,'withdrawn');
 const pending=payrollBreakdown(source,'kirova','kitchen');assert.equal(pending.unknown,1);assert.equal(pending.employees[0].lines[0].paid,null);assert.equal(pending.unmatched.length,1);
 assert.equal(payrollBreakdown(source,'kirova','bar').employees.length,0);
});
test('unknown amounts and unexplained totals stay visible and are never coerced to money',()=>{
 const source=report();source.employees[0].lines[0].paid='10001';source.employees[0].total=null;
 const result=payrollBreakdown(source);assert.equal(result.sourceTotal,null);assert.equal(result.difference,null);assert.equal(result.unknown,2);assert.equal(result.known,2104);
 const other=report();other.employees[0].total+=123;assert.equal(payrollBreakdown(other).difference,123);
});

test('unlocated pending diagnostics never belong to a selected venue or department',()=>{
 const source=report();source.employees[0].pending.push('Требует уточнения');
 assert.equal(payrollBreakdown(source).unknown,2);
 assert.equal(payrollBreakdown(source,'oktyabrya','bar').unknown,0);
 assert.deepEqual(payrollBreakdown(source,'oktyabrya','bar').employees[0].pending,[]);
 assert.equal(payrollBreakdown(source,'kirova','kitchen').unknown,1);
});
