export const emojiGroups = {
  feelings: [
    ['🙂','Улыбка'], ['😊','Радость'], ['😂','До слёз'], ['😅','Смущённый смех'],
    ['😉','Подмигивание'], ['😍','Восторг'], ['😎','В очках'], ['🤔','Раздумье'],
    ['😮','Удивление'], ['👍','Палец вверх'], ['❤️','Сердце'], ['👋','Привет'],
    ['👏','Аплодисменты'], ['🙏','Спасибо'], ['🔥','Огонь'], ['🙌','Поднятые руки'],
    ['🎉','Праздник'], ['🥳','Поздравление'], ['🤝','Договорились'], ['🤩','Восхищение'],
    ['💚','Зелёное сердце'], ['✨','Искры'], ['🥹','Тронут до слёз'], ['🫠','Таю'],
    ['🤭','Хихикаю'], ['🥰','Нежность'], ['🫡','Принято'], ['🫢','Вот это да'],
    ['😮‍💨','Выдох'], ['🤗','Обнимаю'], ['🥺','Прошу'], ['🤯','Потрясение']
  ],
  gestures: [
    ['🫶','Сердце руками'], ['🫰','Маленькое сердце'], ['🤌','Жест рукой'], ['🤞','На удачу'],
    ['👎','Палец вниз'], ['🙅‍♂️','Нет'], ['❌','Отмена'], ['💪','Сила'], ['✌️','Мир'], ['👏🏽','Аплодисменты'], ['👌','Отлично'],
    ['👐','Открытые ладони'], ['🫱🏼‍🫲🏾','Рукопожатие'], ['🙋','Есть вопрос'], ['💯','На все сто']
  ],
  shift: [
    ['💬','Разговор'], ['☕','Кофе'], ['🥐','Круассан'], ['🍳','Кухня'],
    ['✅','Готово'], ['📌','Важное'], ['📣','Объявления'], ['📋','Список'],
    ['📦','Поставки'], ['🧹','Уборка'], ['💡','Идея'], ['🗓️','График'], ['🔄','Передача смены'],
    ['⏰','Время'], ['🌅','Утро'], ['🌙','Вечер'], ['📍','Точка'], ['🛠️','Ремонт']
  ],
  cafe: [
    ['🫖','Чайник'], ['🧋','Холодный напиток'], ['🥛','Молоко'], ['🍵','Чай'], ['🍋','Лимон'],
    ['🧊','Лёд'], ['🍰','Десерт'], ['🥖','Хлеб'], ['🍽️','Посуда'], ['🫘','Зёрна'], ['⚖️','Весы'], ['⏱️','Таймер']
  ]
};

export const reactionNames=new Map(Object.values(emojiGroups).flat());
export const defaultReaction='👍';
export const quickReactions=[defaultReaction,'👎','🙅‍♂️','❌','❤️','😂','🔥','👏','🎉','🙏','🤝','✅','☕','💯','🤔'];

// Match one emoji, including skin tones, joined characters, flags and keycaps.
const emojiGlyph = /(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}[\uFE0E\uFE0F]?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}[\uFE0E\uFE0F]?\p{Emoji_Modifier}?)*(?:[\u{E0020}-\u{E007E}]+\u{E007F})?)/u;
const singleEmoji = new RegExp('^'+emojiGlyph.source+'$','u');
const emojiGroup = new RegExp('^'+emojiGlyph.source+'(?:\\s*'+emojiGlyph.source+'){0,2}$','u');
export function emojiMessageSize(body) {
  if (!body || body.length>192) return '';
  const text=body.trim();
  if (singleEmoji.test(text)) return ' emoji-only emoji-single';
  return emojiGroup.test(text) ? ' emoji-only' : '';
}
export function validTopicEmoji(value) {
  return typeof value === 'string' && value.length <= 64 && singleEmoji.test(value);
}

const areaEmoji = { all: '💬', bar: '☕', kitchen: '🍳', service: '🧹' };
export function topicEmoji(topic) {
  if (topic.emoji) return topic.emoji;
  if (topic.official) return '📣';
  if (topic.id === 'handover') return '🔄';
  return areaEmoji[topic.area] || '💬';
}

export const allTopics = { query: '', area: '*', unreadOnly: false };
function searchText(value) {
  return value.normalize('NFKC').toLocaleLowerCase('ru').replace(/ё/g, 'е').replace(/[\uFE0E\uFE0F]/g, '').trim();
}
export function filterTopics(topics, filters) {
  const query = searchText(filters.query);
  return topics.filter(topic => {
    if (filters.area !== '*' && topic.area !== filters.area) return false;
    if (filters.unreadOnly && !topic.unread) return false;
    return !query || searchText([topic.title, topic.description, topicEmoji(topic)].join(' ')).includes(query);
  });
}

// Use the full room list before search. The parent row adds its own unread separately.
export function groupTopicUnread(rooms) {
  const counts = new Map();
  for (const room of rooms) {
    if (room.kind !== 'group_topic' || !room.parent_id) continue;
    const unread = Number(room.unread);
    if (unread > 0) counts.set(room.parent_id, (counts.get(room.parent_id) || 0) + unread);
  }
  return counts;
}

export function filterDirectChats(rooms, value) {
  const query = searchText(value);
  return rooms.filter(room => ['direct','private_group'].includes(room.kind) && (
    !query || searchText(room.title || '').includes(query) || searchText(room.last_body || '').includes(query)
  ));
}
export const commonChatId='formats-common';

// Two department chats have the same title, city, and access rules. Keep their
// names searchable and use the purpose from each system room's description.
export const roomPurpose=id=>id==='dept:brew:kitchen'?'Рабочая группа кухни':id==='okta-cooks'?'Отдельный чат кухни':'';
export function roomCaption({id,topic_id,title}){
  const purpose=roomPurpose(id??topic_id);
  return purpose?title+' · '+purpose:title;
}


// Only a single-city ordinary topic carries its whole history to another city.
export const movableTopic=topic=>topic.kind==='topic'&&!topic.department_access&&['kmv','domodedovo'].includes(topic.region);
