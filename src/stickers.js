export const stickers=[
  {id:'hello',label:'Привет',src:'/stickers/okta-hello.svg'},
  {id:'thanks',label:'Спасибо',src:'/stickers/okta-thanks.svg'},
  {id:'done',label:'Сделано',src:'/stickers/okta-done.svg'},
  {id:'coffee',label:'Кофе?',src:'/stickers/okta-coffee.svg'},
  {id:'love',label:'Супер',src:'/stickers/okta-love.svg'},
  {id:'wait',label:'Минутку',src:'/stickers/okta-wait.svg'}
];
export const stickerBody=id=>`[[sticker:${id}]]`;
export function customStickerId(body){
  const match=/^\[\[sticker:custom:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\]\]$/i.exec(body||'');
  return match?.[1].toLowerCase()||null;
}
export function stickerMessage(body){
  const match=/^\[\[sticker:([a-z-]{1,40})\]\]$/.exec(body||'');
  return match&&stickers.find(sticker=>sticker.id===match[1])||null;
}
export function isStickerBody(body){return Boolean(stickerMessage(body)||customStickerId(body));}
export function messageLabel(body){return stickerMessage(body)?.label||(customStickerId(body)?'Стикер':body);}
