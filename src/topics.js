export const emojiGroups = {
  feelings: [
    ['🙂','Улыбка'], ['😊','Радость'], ['😂','До слёз'], ['😅','Смущённый смех'],
    ['😉','Подмигивание'], ['😍','Восторг'], ['😎','В очках'], ['🤔','Раздумье'],
    ['😮','Удивление'], ['👍','Палец вверх'], ['❤️','Сердце'], ['👋','Привет'],
    ['👏','Аплодисменты'], ['🙏','Спасибо'], ['🔥','Огонь'], ['🙌','Поднятые руки'],
    ['🎉','Праздник']
  ],
  shift: [
    ['💬','Разговор'], ['☕','Кофе'], ['🥐','Круассан'], ['🍳','Кухня'],
    ['✅','Готово'], ['📌','Важное'], ['📣','Объявления'], ['📋','Список'],
    ['📦','Поставки'], ['🧹','Уборка'], ['💡','Идея']
  ]
};

// Match one emoji, including skin tones, joined characters, flags and keycaps.
const singleEmoji = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|\p{Extended_Pictographic}[\uFE0E\uFE0F]?\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}[\uFE0E\uFE0F]?\p{Emoji_Modifier}?)*(?:[\u{E0020}-\u{E007E}]+\u{E007F})?)$/u;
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

export function filterDirectChats(rooms, value) {
  const query = searchText(value);
  return rooms.filter(room => room.kind === 'direct' && (
    !query || searchText(room.title || '').includes(query) || searchText(room.last_body || '').includes(query)
  ));
}
