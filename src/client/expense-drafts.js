const activeDraftStores=new Set();
export function watchExpenseDraftStore(store){activeDraftStores.add(store);return ()=>activeDraftStores.delete(store);}
export const hasExpenseDraft=()=>[...activeDraftStores].some(store=>store.size>0);
export const expenseDraftKey=(viewer,wallet,month)=>JSON.stringify([viewer,wallet,month]);
export function clearSentExpenseDraft(drafts,key,sent){
  if(drafts.get(key)===sent)drafts.delete(key);
}

export function updateExpenseCategory(state,action){
  if(action.type==='description')return {...state,forget:false};
  if(action.type==='choose')return {category:action.category,explicit:true,forget:false};
  if(action.type==='reset')return {category:null,explicit:false,forget:true};
  return state;
}
