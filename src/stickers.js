export const stickers=[
  {id:'hello',label:'Привет',src:'/stickers/okta-hello.svg'},
  {id:'thanks',label:'Спасибо',src:'/stickers/okta-thanks.svg'},
  {id:'done',label:'Сделано',src:'/stickers/okta-done.svg'},
  {id:'coffee',label:'Кофе?',src:'/stickers/okta-coffee.svg'},
  {id:'love',label:'Супер',src:'/stickers/okta-love.svg'},
  {id:'wait',label:'Минутку',src:'/stickers/okta-wait.svg'}
];
export const stickerBody=id=>`[[sticker:${id}]]`;
export function stickerMessage(body){
  const match=/^\[\[sticker:([a-z-]{1,40})\]\]$/.exec(body||'');
  return match&&stickers.find(sticker=>sticker.id===match[1])||null;
}
export function messageLabel(body){return stickerMessage(body)?.label||body;}
