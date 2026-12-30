import {check,str} from './common.js';
import {productMatches} from '../presto-products.js';
import {cafeDay,validDay} from '../shared.js';

const limit=10;
const dateRu=day=>day.split('-').reverse().join('.');
const clean=s=>typeof s==='string'?s.trim().replace(/\s+/gu,' '):'';
const units=new Map([['166','кг'],['163','г'],['112','л'],['111','мл'],['796','шт']]);
const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};

function decode(s){
  return s.replace(/&(?:(amp|lt|gt|quot|apos)|#(\d{1,7})|#x([\da-fA-F]{1,6}));|&/g,(_,name,decimal,hex)=>{
    if(name)return entities[name];
    const n=hex?parseInt(hex,16):Number(decimal);
    if(!(n>=32||[9,10,13].includes(n))||n>=0xd800&&n<=0xdfff)throw Error();
    return String.fromCodePoint(n);
  });
}

// Workers don't expose DOMParser. Walk only elements and their attributes,
// ignoring comments and character data. Do not accept DTDs or custom entities.
function walkXml(xml,visit){
  const token=/<!--([\s\S]*?)-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)([\p{L}_][\p{L}\p{N}:._-]*)|[^<]+/uy;
  const attr=/\s+([\p{L}_][\p{L}\p{N}:._-]*)\s*=\s*("[^"<]*"|'[^'<]*')/uy;
  const end=/\s*(\/?)>/y;
  const stack=[];
  let root=false;
  if(typeof xml!=='string')throw Error();
  while(token.lastIndex<xml.length){
    const part=token.exec(xml);
    if(!part)throw Error();
    const [, ,closing,tag]=part;
    if(!tag){
      if(!stack.length&&part[0].trim()&&!part[0].startsWith('<?')&&!part[0].startsWith('<!--'))throw Error();
      continue;
    }
    const attrs=Object.create(null);
    if(!closing){
      attr.lastIndex=token.lastIndex;
      let a;
      while((a=attr.exec(xml))){
        if(Object.hasOwn(attrs,a[1]))throw Error();
        attrs[a[1]]=decode(a[2].slice(1,-1));
        token.lastIndex=attr.lastIndex;
      }
    }
    end.lastIndex=token.lastIndex;
    const tail=end.exec(xml);
    if(!tail)throw Error();
    token.lastIndex=end.lastIndex;
    if(closing){
      if(tail[1]||stack.pop()!==tag)throw Error();
      continue;
    }
    if(!stack.length){
      if(root||tag!=='Файл')throw Error();
      root=true;
    }
    if(stack.length>=64)throw Error();
    stack.push(tag);
    visit(stack.join('/'),attrs);
    if(tail[1])stack.pop();
  }
  if(!root||stack.length)throw Error();
}

const header='Файл/Документ/СвСчФакт',goods='Файл/Документ/ТаблСчФакт/СведТов';
function invoice(xml,doc,b){
  const rows=[];
  let id,day,currency,supplier,partyCount=0,documentSeen=false;
  walkXml(xml,(path,a)=>{
    if(path==='Файл'){
      id=a.ИдФайл;
      if(id&&/^ON_/i.test(id)&&!/^ON_N?SCHFDOPPR_/i.test(id))throw Error();
    }else if(path==='Файл/Документ'){
      if(documentSeen||!['СЧФДОП','ДОП'].includes(a.Функция))throw Error();
      documentSeen=true;
    }else if(path===header){
      if(day||a.ИмяФайлИспрПрод||a.ИмяФайлИспрПок)throw Error();
      // Format 5.03 moved the currency into ДенИзм and renamed ДатаСчФ.
      day=(a.ДатаДок||a.ДатаСчФ||'').split('.').reverse().join('-');
      if(!validDay(day)||day<b.from||day>b.to)throw Error();
      currency=a.КодОКВ;
    }else if(path===header+'/ДенИзм'){
      if(currency&&currency!==a.КодОКВ)throw Error();
      currency=a.КодОКВ;
    }else if(path===header+'/ИспрДок'||path===header+'/ИспрСчФ')throw Error();
    else if(path===header+'/СвПрод'){
      if(++partyCount>1)throw Error();
      supplier=clean(a.СокрНаим);
    }else if(path===header+'/СвПрод/ИдСв/СвЮЛУч')supplier=supplier||clean(a.НаимОрг);
    else if(path===header+'/СвПрод/ИдСв/СвИП/ФИО'&&clean(a.Фамилия))supplier='ИП '+clean(a.Фамилия);
    else if(path===goods){
      if(rows.length>=5000)throw Error();
      rows.push(a);
    }else if(path===goods+'/ДопСведТов'){
      const row=rows.at(-1);
      row.НаимЕдИзм??=a.НаимЕдИзм;
      row.ПрТовРаб=a.ПрТовРаб;
    }
  });
  const party=doc.Контрагент;
  supplier=supplier||clean(party?.СвЮЛ?.Название);
  if(!supplier&&party?.СвФЛ?.ЧастноеЛицо==='Нет'&&clean(party?.СвФЛ?.Фамилия))supplier='ИП '+clean(party.СвФЛ.Фамилия);
  if(!supplier||!day||currency!=='643'||!rows.length)throw Error();
  return {id,day,supplier:supplier.slice(0,160),rows};
}

function line(row,day,supplier){
  const name=clean(row.НаимТов),unit=units.get(row.ОКЕИ_Тов)||clean(row.НаимЕдИзм);
  if(!name||name.length>2000||!unit||unit.length>255||row.ПрТовРаб&&row.ПрТовРаб!=='1')return;
  if(!/^\d{1,15}(?:\.\d{1,11})?$/.test(row.КолТов)||!/^\d{1,14}(?:\.\d{1,2})?$/.test(row.СтТовУчНал))return;
  const quantity=Number(row.КолТов),total=Number(row.СтТовУчНал);
  if(!(quantity>0&&total>0&&Number.isSafeInteger(Math.round(total*100))))return;
  // ЦенаТов can exclude VAT. Retain the full quotient for recipe calculations.
  return {name,day,supplier,unit,quantity,price:total/quantity};
}

// Saby status 7 means signed and transmitted. The package can also contain
// individually unprocessed attachments, so reject mixed/unfinished states.
function signed(doc){
  const s=doc?.Состояние;
  return doc?.Тип==='ДокОтгрВх'&&doc.Направление==='Входящий'&&doc.Удален!=='Да'&&
    String(s?.Код)==='7'&&s.НеполнаяОбработка!=='Да'&&s.Сложное!=='Да';
}

export async function incomingPurchases(get,b){
  const {from,to}=b;
  check(validDay(from)&&validDay(to)&&from<=to&&to<=cafeDay()&&Date.parse(to)-Date.parse(from)<=30*86400000,
    'Выберите период не более 31 дня.');
  const query=str(b.query,160,false);
  // СписокДокументов only includes the first three attachments. Read the
  // current revision of each package before selecting the seller's title.
  const result=await get.edo('СБИС.СписокДокументов',{Фильтр:{
    Тип:'ДокОтгрВх',Направление:'Входящий',ДатаС:dateRu(from),ДатаПо:dateRu(to),
    Навигация:{РазмерСтраницы:String(limit)}
  }});
  const docs=result?.Документ;
  check(Array.isArray(docs),'СБИС не вернул список поступлений.',502);
  const more=result.Навигация?.ЕстьЕще;
  const items=[],packages=new Set(),files=new Set();
  let checked=0,skipped=0,downloads=0;
  for(const entry of docs.slice(0,limit)){
    checked++;
    const id=entry?.Идентификатор;
    if(!signed(entry)||!clean(id)||packages.has(id)){skipped++;continue;}
    packages.add(id);
    let doc;
    try{
      const data=await get.edo('СБИС.ПрочитатьДокумент',{Документ:{Идентификатор:id}});
      doc=data?.Документ??data;
    }catch{skipped++;continue;}
    if(!signed(doc)||doc.Идентификатор!==id||!Array.isArray(doc.Вложение)){skipped++;continue;}
    let missing=false,found=false;
    for(const file of doc.Вложение){
      if(!['УпдДоп','УпдСчфДоп'].includes(file?.Тип))continue;
      const url=file.Файл?.Ссылка;
      if(file.Служебный==='Да'||file.Удален==='Да'||file.Зашифрован==='Да'||
        file.Направление&&file.Направление!=='Входящий'||file.Подпись&&!file.Подпись.length||
        !clean(url)||downloads>=limit){missing=true;continue;}
      let data;
      try{
        downloads++;
        data=invoice(await get.invoiceXml(url),doc,b);
      }catch{missing=true;continue;}
      const key=data.id||file.Идентификатор||url;
      if(files.has(key)){missing=true;continue;}
      files.add(key);
      found=true;
      for(const row of data.rows){
        const item=line(row,data.day,data.supplier);
        if(!item){missing=true;continue;}
        if(productMatches(item.name+' '+item.supplier,query)){
          if(items.length>=5000){missing=true;break;}
          items.push(item);
        }
      }
    }
    if(!found||missing)skipped++;
  }
  const partial=skipped>0||docs.length>limit||(more==null?docs.length===limit:more!=='Нет');
  items.sort((a,b)=>b.day.localeCompare(a.day));
  return {items,partial,checked,skipped};
}
