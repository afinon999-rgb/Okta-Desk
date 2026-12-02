// Only a row number or a Google heading ID is stored with a dish. Its document
// always comes from the owner's configured source.
export function validRecipeAnchor(slot,anchor){
  if(slot==='kitchen')return Number.isSafeInteger(anchor)&&anchor>=1&&anchor<=10000000;
  return typeof anchor==='string'&&/^[A-Za-z0-9_.-]{1,160}$/.test(anchor);
}
export function recipeSourceUrl(source,card){
  const tab=source.slot==='kitchen'&&source.sheets?.find(sheet=>sheet.id===card.sheetId);
  const anchor=tab?card.row:card.anchor;
  if(!validRecipeAnchor(source.slot,anchor))return null;
  const url=new URL(source.url);
  if(source.slot==='kitchen'){
    const params=new URLSearchParams(url.hash.slice(1));
    if(tab){url.searchParams.set('gid',String(tab.id));params.set('gid',String(tab.id));}
    params.set('range','A'+anchor);
    url.hash=params.toString();
  }else url.hash='heading='+anchor;
  return url.href;
}
