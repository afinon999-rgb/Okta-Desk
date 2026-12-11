// Fluent Emoji 3D, Microsoft Corporation, MIT. See FLUENT-LICENSE.txt and FLUENT-ANIMATED-LICENSE.txt in public/stickers/.
export const stickers=[
  {id:'vibe-laugh',label:'Смеюсь',src:'/stickers/fluent-01-laugh.png'},
  {id:'vibe-fire',label:'Огонь',src:'/stickers/fluent-02-fire.png'},
  {id:'vibe-love',label:'Люблю',src:'/stickers/fluent-03-love.png'},
  {id:'vibe-like',label:'Да',src:'/stickers/fluent-04-like.png'},
  {id:'vibe-clap',label:'Браво',src:'/stickers/fluent-05-clap.png'},
  {id:'vibe-party',label:'Ура',src:'/stickers/fluent-06-party.png'},
  {id:'vibe-cool',label:'Круто',src:'/stickers/fluent-07-cool.png'},
  {id:'vibe-thinking',label:'Думаю',src:'/stickers/fluent-08-thinking.png'},
  {id:'vibe-cry',label:'Плачу',src:'/stickers/fluent-09-cry.png'},
  {id:'vibe-angry',label:'Злюсь',src:'/stickers/fluent-10-angry.png'},
  {id:'vibe-eyes',label:'Слежу',src:'/stickers/fluent-11-eyes.png'},
  {id:'vibe-wow',label:'Невероятно',src:'/stickers/fluent-12-wow.png'},
  {id:'vibe-rocket',label:'Вперёд',src:'/stickers/fluent-13-rocket.png'},
  {id:'vibe-hundred',label:'Сто процентов',src:'/stickers/fluent-14-hundred.png'},
  {id:'vibe-deal',label:'Договорились',src:'/stickers/fluent-15-deal.png'},
  {id:'vibe-thanks',label:'Спасибо',src:'/stickers/fluent-16-thanks.png'},
  {id:'vibe-sweet',label:'Милота',src:'/stickers/fluent-17-sweet.png'},
  {id:'vibe-celebrate',label:'Праздник',src:'/stickers/fluent-18-celebrate.png'},
  {id:'vibe-facepalm',label:'Фейспалм',src:'/stickers/fluent-19-facepalm.png'},
  {id:'vibe-coffee',label:'Кофе',src:'/stickers/fluent-20-coffee.png'}
].map(item=>({...item,motion:item.src.replace('.png','.webp')}));
// Old stickers stay renderable in existing messages, but are no longer offered in the palette.
const legacyStickers=[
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
  return match&&[...stickers,...legacyStickers].find(sticker=>sticker.id===match[1])||null;
}
export function isStickerBody(body){return Boolean(stickerMessage(body)||customStickerId(body));}
export function messageLabel(body){return stickerMessage(body)?.label||(customStickerId(body)?'Стикер':body);}
