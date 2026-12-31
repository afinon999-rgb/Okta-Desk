// Keep the conversation on the owner's device. Only send a bounded product
// name and explicit selectors to the authenticated report endpoints.
export const keyOf=s=>s.trim().replace(/\s+/g,' ').toLowerCase().replace(/ё/g,'е');
const clean=s=>s.replace(/[«»"?!]/g,'').trim().replace(/^[.:,\s]+|[.,:\s]+$/g,'');
const units='кг|г|гр|л|мл|шт';
const measure=new RegExp('^(.+?)(?:\\s*[:·—–-]\\s*|\\s+)(\\d+(?:[.,]\\d{1,6})?)\\s*·?\\s*('+units+')\\.?$','iu');
export function ingredient(text){
  if(/(?:\d\s*[-–—/]\s*\d|[+-]\s*\d|\d\s*[,./]\s+\d)/u.test(text))return null;
  const m=text.trim().match(measure);
  if(!m||!m[1].trim()||/\d\s*(?:г|кг|л|мл|шт)\s*[+/,]/iu.test(m[1]))return null;
  const quantity=Number(m[2].replace(',','.'));
  if(!(quantity>0&&quantity<=1e6))return null;
  return {name:m[1].trim(),quantity,unit:keyOf(m[3]).replace(/^гр$/,'г')};
}
export function productIntent(text,selected,previous){
  let s=keyOf(text);
  const city=/(?:^|\s)(?:(?:в|по|для|из)\s+)?(москв[аыуе]|мск|кмв|пкмв)(?=$|[\s,.:?!])/giu;
  const regions=new Set();
  s=clean(s.replace(city,(_,name)=>{regions.add(name.startsWith('м')?'msk':'kmv');return ' ';})).replace(/\s+/g,' ');
  if(regions.size>1)throw Error('Для одного запроса выберите один регион.');
  const region=[...regions][0]||selected;
  const last=previous?.region===region?previous:null;
  const command=(kind,query,extra={})=>{
    const term=clean(query).replace(/^(?:на|у|в|для|по|из|за)\s+/,'');
    if(!term||term.length>120||!/[а-яa-z0-9]/iu.test(term)||/https?:|@|[a-z\d]{20,}/iu.test(term))
      throw Error('Уточните название товара или блюда.');
    return {region,kind,query:term,...extra};
  };
  s=s.replace(/^(?:(?:покажи|скажи|найди|узнай|проверь|дай|мне|пожалуйста|какая|какие|какой|сейчас|текущая|нынешняя|розничная|история)\s+)+/,'');
  const change=s.match(/^(?:замени|поменяй|заменить)\s+(?:ингредиент\s+)?(.+?)\s+на\s+(.+)$/);
  if(change&&!/цен[ау]|стоимость|розничн/.test(change[1])){
    let before=change[1],after=change[2],dish='';
    const tail=after.match(/^(.+?)\s+в\s+(.+)$/);
    if(tail){after=tail[1];dish=tail[2];}
    else if(before.includes(' в ')){
      const separator=before.lastIndexOf(' в ');
      dish=before.slice(separator+3);before=before.slice(0,separator);
    }else if(before.startsWith('в ')){
      const split=before.slice(2).match(/^(.+?)\s+(?:ингредиент\s+|[—:]\s*)?([^ ]+)$/);
      if(split){dish=split[1];before=split[2];}
    }else if(last?.kind==='recipe')dish=last.query;
    if(!dish||!clean(before)||!clean(after))throw Error('Напишите «Замени молоко на овсяное молоко 200 мл в латте».');
    return command('recipe',dish,{replace:{before:clean(before),after:clean(after)}});
  }
  const amount=s.match(/^сколько (.+?) в (.+)$/);
  if(amount&&!/стоит|стоят|купил|заплатил|закуп/.test(amount[1]))return command('recipe',amount[2]);
  if(/закуп|поставщи|приход|поступления|поставк|покупал|покупаем|входн/.test(s)){
    const when=s.match(/(?:^|\s)(?:за )?(сегодня|вчера|неделю|последние \d{1,3} (?:дня|дней)|\d{1,3} (?:дня|дней))(?=$|\s)/);
    const span=when?{period:when[1]}:{};
    if(when)s=clean(s.replace(when[0],' ')).replace(/\s+/g,' ');
    if(/(?:^|\s)(?:месяц[а-я]*|год[а-я]*|недел[а-я]*|\d{1,2}\.\d{1,2}\.\d{2,4})(?=$|\s)/u.test(s))throw Error('Выберите нужные даты в разделе «Закупки» и укажите товар.');
    if(/^(?:все )?(?:закупки|поставки|поступления)(?: (?:всех товаров|за период|по всем товарам))?$/.test(s)||/каждый продукт|все продукты|всем товарам/.test(s))
      return {region,kind:'purchases',query:'',...span};
    const query=s.replace(/(?:^|\s)(?:закуп[а-я]*|цен[аыуе]|стоимост[ьи]|поставщи[а-я]*|поставк[а-я]*|приход[а-я]*|входн[а-я]*|покупал[аи]?|покупаем|дат(?:а|ы|ой|ам|ами|у|е|ах)|сколько|за|и|по|с|у|кто|кого)(?=\s|$)/g,' ');
    return command('purchases',clean(query).replace(/\s+/g,' ')||last?.query||'',span);
  }
  if(/состав|себестоимост|техкарт|ингредиент|закладк|рецепт/.test(s)){
    const query=s.replace(/(?:^|\s)(?:состав[а-я]*|себестоимост[а-я]*|техкарт[а-я]*|ингредиент[а-я]*|закладк[а-я]*|рецепт[а-я]*|количество|и|сколько|входит|нормы)(?=\s|$)/g,' ');
    return command('recipe',clean(query).replace(/\s+/g,' ')||last?.query||'');
  }
  const editing=/^(измени(?:ть)?|поменяй|исправь|поставь|установи|сделай|обнови|подними|снизь|поменять)(?:\s|$)/.test(s);
  if(editing||/цен[ауы]|стоит|розниц|стоимость/.test(s)){
    let newPrice;
    if(editing){
      const m=s.match(/\s+(?:до|на|за|по)\s+(\d{1,7}(?:[.,]\d{1,2})?)\s*(?:₽|р|руб|рублей|рубля)?$/);
      if(!m||/^(подними|снизь).* на /.test(s))throw Error('Укажите итоговую цену, например «Измени цену латте на 320 ₽».');
      newPrice=Math.round(Number(m[1].replace(',','.'))*100);
      if(newPrice<=0)throw Error('Новая цена должна быть больше нуля.');
      s=s.slice(0,m.index).replace(/^[^\s]+\s*/,'');
    }
    const query=clean(s.replace(/(?:^|\s)(?:цен[ауы]|сколько|стоит|стоят|розниц[аеу]|розничн[а-я]*|сейчас|сегодня|стоимость|текущ[а-я]*|для клиентов|для гостей|на|у|за|в)(?=\s|$)/g,' ')).replace(/\s+/g,' ');
    return command('price',query||(last?.kind==='price'?last.query:''),{newPrice});
  }
  throw Error('Начните с «Цена», «Закупки», «Состав», «Измени цену» или «Замени».');
}

// A short stem is useful to find «молоко» from «закупки молока».
// Never use a partial or inflected match for cost attribution or editing.
export function productMatches(name,query){
  const target=keyOf(name);
  return keyOf(query).split(' ').every(word=>target.includes(word.length>4?word.replace(/(?:ого|ой|ая|а|у|ы|и|е)$/,''):word));
}
const scale={'кг':['mass',1000],'г':['mass',1],'гр':['mass',1],'л':['volume',1000],'мл':['volume',1],'шт':['piece',1]};
const factor=unit=>scale[keyOf(unit).replace(/\.$/,'')];
export function costCard(lines,items,incomplete=false){
  const latest=new Map();
  for(const row of items){
    const key=keyOf(row.name),same=latest.get(key);
    if(!same||row.day>same[0].day)latest.set(key,[row]);
    else if(row.day===same[0].day)same.push(row);
  }
  let sum=0,complete=lines.length>0&&!incomplete;
  const rows=lines.map(line=>{
    const part=ingredient(line);
    if(!part){complete=false;return {line,reason:'Проверьте норму по карте'};}
    const prices=latest.get(keyOf(part.name))||[];
    const fail=reason=>{complete=false;return {line,part,reason};};
    if(!prices.length)return fail('Нет закупки с таким названием');
    const [type,mult]=factor(part.unit);
    const values=prices.map(p=>{
      const f=factor(p.unit);
      return f?.[0]===type&&Number.isFinite(p.price)&&p.price>=0?p.price*mult/f[1]:NaN;
    });
    if(!values.every(Number.isFinite))return fail('Не совпадают единицы');
    if(values.some(v=>Math.abs(v-values[0])>1e-9))return fail('Несколько цен за последний день');
    const value=part.quantity*values[0];
    if(!Number.isSafeInteger(Math.round(value*100)))return fail('Проверьте цену');
    sum+=value;
    return {line,part,value,day:prices[0].day};
  });
  const cents=Math.round((sum+Number.EPSILON*Math.abs(sum))*100);
  return {rows,total:complete&&Number.isSafeInteger(cents)?cents:null};
}
export function replacement(lines,change){
  const indices=lines.flatMap((line,i)=>{
    const part=ingredient(line);
    return part&&keyOf(part.name)===keyOf(change.before)?[i]:[];
  });
  if(indices.length!==1)throw Error('Выберите один ингредиент из карты и укажите точное название.');
  const index=indices[0],old=ingredient(lines[index]);
  if(!change.after.trim()||change.after.length>160)throw Error('Введите название нового ингредиента.');
  const next=ingredient(change.after);
  if(!next&&/\d/u.test(change.after))throw Error('Уточните норму и единицу нового ингредиента.');
  const after=next||{...old,name:change.after.trim()};
  if(lines.some((line,i)=>i!==index&&keyOf(ingredient(line)?.name||'')===keyOf(after.name)))
    throw Error('Такой ингредиент уже есть. Сверьте обе нормы в техкарте.');
  const label=after.name+' · '+after.quantity+' '+after.unit;
  if(keyOf(after.name)===keyOf(old.name)&&after.quantity===old.quantity&&after.unit===old.unit)throw Error('Состав не изменился.');
  return {before:lines[index],after:label,kept:!next,lines:lines.map((l,i)=>i===index?label:l)};
}
