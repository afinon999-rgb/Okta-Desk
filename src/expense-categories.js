export const expenseCategories = Object.freeze({
  pharmacy: 'Врачи и аптека', cafe: 'Кафе', groceries: 'Продукты', shops: 'Магазины',
  car: 'Авто', transport: 'Транспорт', home: 'Дом', leisure: 'Досуг', casino: 'Казино', other: 'Другое'
});

export const maxExpenseKopecks = 99999999999;
// Conservative, explicit spelling variants avoid assigning unrelated unknown purchases.
const spellingVariants = Object.freeze({апетка:'аптека',аптка:'аптека',апткеа:'аптека',аптэка:'аптека',кофэ:'кофе',коффе:'кофе',каппучино:'капучино',капучинно:'капучино',пятёрочка:'пятерочка',пятерка:'пятерочка',пяторочка:'пятерочка',перекрёсток:'перекресток',перекрестк:'перекресток',бенизн:'бензин',бензн:'бензин',такс:'такси',яндексго:'яндекс go',вайлдберис:'wildberries',вайлдберриз:'wildberries'});
const descriptions = [
  ['transport', /(?:^| )(?:такси(?: |$)|метро(?: |$)|проезд|автобус|маршрутк|троллейбус|трамва|электричк|транспорт|билет на поезд|яндекс (?:go|го)(?: |$)|yandex go(?: |$))/u],
  ['pharmacy', /(?:^| )(?:аптек|фарма|лекарств|таблетк|витамин|здравсити|врач|доктор|клиник|поликлиник|больниц|стоматолог|медицин|анализ крови|озерки|ригла|горздрав|асна(?: |$)|инвитро|гемотест)/u],
  ['cafe', /(?:^| )(?:кафе(?: |$)|кофе(?: |$)|латте|капучино|ресторан|бар(?: |$)|обед|завтрак|ужин|пицц|суши|шаурм|бургер|додо(?: |$)|вкусно и точка|kfc(?: |$)|ростикс|шоколадниц|кофейн[яеию](?: |$)|кофемани)/u],
  ['car', /(?:^| )(?:авто|машин|бензин|дизел|газ(?: |$)|азс|заправк|парковк|шиномонтаж|шин[аыу]|лукойл|роснефть|газпромнефть|осаго|каско|тюнинг(?:а|у|ом|е)?(?: |$)|(?:ремонт|замена) двигател(?:я|ей)(?: |$))/u],
  ['groceries', /(?:^| )(?:продукт|еда(?: |$)|еду(?: |$)|супермаркет|гипермаркет|пятерочк|перекресток|магнит|ашан|вкусвилл|лента(?: |$)|хлеб|молок|фрукт|овощ|мясо|яйц|круп|кефир|творог|сметан|йогурт|макарон|картош|помидор|огурц|банан|яблок|сахар|соль(?: |$)|сыр(?: |$)|колбас|печень[ея]|пятерочка|дикси|самокат|светофор(?: |$)|верный(?: |$))/u],
  ['home', /(?:^| )(?:квартплат|коммунал|жкх|аренд|электричеств|интернет|мебел|ремонт квартир|водоснабжен|отоплен|квартир|домофон)/u],
  ['leisure', /(?:^| )(?:кино|театр|концерт|развлеч|отдых|спортзал|боулинг|музей|фитнес|бассейн|подписка на кино|стриминг)/u],
  ['casino', /(?:^| )(?:казино|casino(?: |$)|покер(?:а|у|ом|е)?(?: |$))/u],
  ['shops', /(?:^| )(?:магазин|маркетплейс|одежд|обув|озон|ozon|wildberries|вайлдберриз|вайлдберис|wb(?: |$)|ламода|lamoda(?: |$)|вб(?: |$))/u]
];

export function suggestExpenseCategory(description) {
  const normalized = String(description ?? '').toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}0-9]+/gu, ' ').trim().split(/ +/).map(word=>spellingVariants[word]||word).join(' ');
  // A ride keeps its purpose separate from the destination (e.g. taxi to an ultrasound).
  if(descriptions[0][1].test(normalized))return 'transport';
  // Exact household/medical/pet context precedes broader legacy prefixes.
  if(/^(?:оплата )?газ(?:а)?(?: за (?:дом|квартиру|месяц))?$|(?:^| )(?:коммунал(?:ка|ку|ьные(?: услуги| платежи)?)|жкх|газоснабжение|газ за квартиру)(?: |$)/u.test(normalized))return 'home';
  if(/^(?:медицинские )?анализ(?:ы|ов)?$|(?:^| )(?:узи|мрт|магнитно резонансная томография|ультразвуковое исследование|анализ(?:ы|ов)? (?:крови|мочи|на гормоны|в клинике)|лабораторные анализы)(?: |$)/u.test(normalized))return 'pharmacy';
  if(/(?:^| )(?:корм(?:а)? (?:для )?(?:кош(?:ки|ек|ке)|кот(?:а|ов|у)|собак(?:и|е)?|щенк(?:а|ов)|питомц(?:а|ев)|котик(?:а|ов|у)|кошечк(?:и|е)|рыб(?:ок)?|попуга(?:я|ев))|(?:кошачий|собачий) корм)(?: |$)/u.test(normalized))return 'groceries';
  return descriptions.find(([,pattern]) => pattern.test(normalized))?.[0] || 'other';
}

// Look for one price, or one explicitly labelled rouble amount in a description that contains quantities.
export function parseExpenseMessage(text) {
  if (typeof text !== 'string' || text.length > 280) return null;
  const line = text.replace(/[\s\u202f]+/gu, ' ').trim();
  if (/[$€£¥₸]|(?:^|[^\p{L}])(?:usd|eur|доллар\p{L}*|евро|коп(?:\.|ейк\p{L}*|еек)?)(?!\p{L})/iu.test(line)) return null;
  const prices = [];
  const pattern = /((?:\d{1,3}(?: \d{3})+|\d+)(?:[,.]\d{1,2})?)(?: *(₽|руб(?:\.|л(?:ь|я|ей))?|р\.?)(?!\p{L}))?/giu;
  for (const price of line.matchAll(pattern)) {
    const before = line.slice(0,price.index), after = line.slice(price.index+price[0].length);
    if (/[\p{L}\d]$|\d[.,]$/u.test(before) || /^[\p{L}\d]|^[.,]\d/u.test(after)) continue;
    if (/^ *(?:тыс|млн|млрд|тысяч|миллион)/iu.test(after)) return null;
    if (!price[2] && (/^ *(?:%|(?:шт(?:ук\p{L}*)?|кг|килограмм\p{L}*|литр\p{L}*|л|грамм\p{L}*)(?!\p{L}))/iu.test(after) || /[№#] *$/u.test(before))) continue;
    // The pharmacy chain includes a decimal number in its official name.
    if (!price[2] && price[1]==='36,6' && /аптек[аи] *$/iu.test(before) && /\d/u.test(after)) continue;
    prices.push(price);
  }
  const chosen = prices.length===1 ? prices[0] : null;
  if (!chosen) return null;
  const prefix = line.slice(0,chosen.index);
  if (/[-−] *$/u.test(prefix) && !/\S +- $/u.test(prefix)) return null;
  const [whole, cents = ''] = chosen[1].replaceAll(' ','').split(/[,.]/);
  const amount_kopecks = Number(whole) * 100 + Number(cents.padEnd(2,'0'));
  if (!Number.isSafeInteger(amount_kopecks) || amount_kopecks <= 0 || amount_kopecks > maxExpenseKopecks) return null;
  const description = (line.slice(0,chosen.index) + ' ' + line.slice(chosen.index + chosen[0].length))
    .trim().replace(/^[—–:,-]+\s*|\s*[—–:,-]+$/gu,'').replace(/\s+/gu,' ').trim();
  if (!/[\p{L}]/u.test(description) || description.length > 240) return null;
  return {description,amount_kopecks,category:suggestExpenseCategory(description)};
}
