import {emptyMatrix,matrixFields} from '../payroll-matrix.js';

// Only the editable copy drops stale assignments. Stored versions remain intact.
export function cleanMatrixQualifications(rules,people){
  const eligible=new Set(people.filter(p=>p.role===rules.roles.cook).map(p=>p.id));
  return {...rules,qualifications:Object.fromEntries(Object.entries(rules.qualifications).filter(([id])=>eligible.has(id)))};
}
export function editableMatrix(rules,people){
  return cleanMatrixQualifications(rules?{...rules,amounts:Object.fromEntries(matrixFields.map(([key])=>[key,rules.amounts[key]==null?'':String(rules.amounts[key]/100)]))}:emptyMatrix(),people);
}
const ordered=value=>value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])])):value;
export const sameMatrixDraft=(a,b)=>JSON.stringify(ordered(a))===JSON.stringify(ordered(b));

export function reconcileMatrixDrafts(previous,dirty,value,savedDay){
  const drafts={},remaining=new Set();
  for(const day of [value.day,value.nextDay]){
    const fresh=editableMatrix(value.byDay[day].rules,value.people);
    const keep=day!==savedDay&&dirty.has(day)&&previous[day];
    drafts[day]=keep?cleanMatrixQualifications(previous[day],value.people):fresh;
    if(!sameMatrixDraft(drafts[day],fresh))remaining.add(day);
  }
  return {drafts,dirty:remaining};
}
