// Only a row number or a Google heading ID is stored with a dish. Its document
// always comes from the owner's configured source.
export function validRecipeAnchor(slot,anchor){
  if(slot==='kitchen')return Number.isSafeInteger(anchor)&&anchor>=1&&anchor<=10000000;
  return typeof anchor==='string'&&/^[A-Za-z0-9_.-]{1,160}$/.test(anchor);
}
export function recipeSourceUrl(source,card){
  if(!validRecipeAnchor(source.slot,card.anchor))return null;
  const url=new URL(source.url);
  if(source.slot==='kitchen'){
    const params=new URLSearchParams(url.hash.slice(1));
    params.set('range','A'+card.anchor);
    url.hash=params.toString();
  }else url.hash='heading='+card.anchor;
  return url.href;
}
