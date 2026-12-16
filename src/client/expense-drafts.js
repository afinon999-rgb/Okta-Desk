export const expenseDraftKey=(viewer,wallet,month)=>JSON.stringify([viewer,wallet,month]);
export function clearSentExpenseDraft(drafts,key,sent){
  if(drafts.get(key)===sent)drafts.delete(key);
}
