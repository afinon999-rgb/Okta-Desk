// Artwork: Twemoji v15.0.2, Twitter, Inc. and other contributors, CC-BY 4.0.
// https://github.com/jdecked/twemoji · Changes: local names, dimensions and looping CSS motion.
// Full attribution and license: public/stickers/TWEMOJI-LICENSE.txt.
export const stickers=[
  {id:'vibe-laugh',label:'Смеюсь',src:'/stickers/vibe-01-laugh.svg'},
  {id:'vibe-fire',label:'Огонь',src:'/stickers/vibe-02-fire.svg'},
  {id:'vibe-love',label:'Люблю',src:'/stickers/vibe-03-love.svg'},
  {id:'vibe-like',label:'Да',src:'/stickers/vibe-04-like.svg'},
  {id:'vibe-clap',label:'Браво',src:'/stickers/vibe-05-clap.svg'},
  {id:'vibe-party',label:'Ура',src:'/stickers/vibe-06-party.svg'},
  {id:'vibe-cool',label:'Круто',src:'/stickers/vibe-07-cool.svg'},
  {id:'vibe-thinking',label:'Думаю',src:'/stickers/vibe-08-thinking.svg'},
  {id:'vibe-cry',label:'Плачу',src:'/stickers/vibe-09-cry.svg'},
  {id:'vibe-angry',label:'Злюсь',src:'/stickers/vibe-10-angry.svg'},
  {id:'vibe-eyes',label:'Слежу',src:'/stickers/vibe-11-eyes.svg'},
  {id:'vibe-wow',label:'Невероятно',src:'/stickers/vibe-12-wow.svg'},
  {id:'vibe-rocket',label:'Вперёд',src:'/stickers/vibe-13-rocket.svg'},
  {id:'vibe-hundred',label:'Сто процентов',src:'/stickers/vibe-14-hundred.svg'},
  {id:'vibe-deal',label:'Договорились',src:'/stickers/vibe-15-deal.svg'},
  {id:'vibe-thanks',label:'Спасибо',src:'/stickers/vibe-16-thanks.svg'},
  {id:'vibe-sweet',label:'Милота',src:'/stickers/vibe-17-sweet.svg'},
  {id:'vibe-celebrate',label:'Праздник',src:'/stickers/vibe-18-celebrate.svg'},
  {id:'vibe-facepalm',label:'Фейспалм',src:'/stickers/vibe-19-facepalm.svg'},
  {id:'vibe-coffee',label:'Кофе',src:'/stickers/vibe-20-coffee.svg'}
];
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
