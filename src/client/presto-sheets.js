import {strToU8,zipSync} from 'fflate';
import {rosterArchive} from '../server/roster-archive.js';

const MiB=1024*1024;
const headers={
  purchases:['Дата','Поставщик','Товар','Ед. изм.','Количество','Цена'],
  recipes:['Блюдо','Ингредиент','Количество','Ед. изм.']
};
class SheetError extends Error {}
function check(ok,message){
  if(!ok)throw new SheetError(message||'Не удалось прочитать структуру XLSX. Сохраните таблицу заново.');
}
const key=value=>value.trim().toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ');
const label=value=>key(value).replace(/[.\s]/g,'');
const all=(node,tag)=>node.getElementsByTagNameNS('*',tag);

function parseXml(xml,root){
  check(!/<\?(?!xml\s)/i.test(xml));
  const doc=new DOMParser().parseFromString(xml,'application/xml');
  check(doc.documentElement.localName===root&&!all(doc,'parsererror').length);
  return doc.documentElement;
}

function readBook(bytes){
  const read=rosterArchive(bytes);
  const book=parseXml(read('xl/workbook.xml'),'workbook');
  const sheets=all(book,'sheet');
  check(sheets.length===1&&(!sheets[0].hasAttribute('state')||sheets[0].getAttribute('state')==='visible'),
    'Сохраните один видимый лист с данными одного региона.');
  const id=[...sheets[0].attributes].find(attr=>attr.localName==='id')?.value;
  const rels=parseXml(read('xl/_rels/workbook.xml.rels'),'Relationships');
  const links=[...all(rels,'Relationship')].filter(item=>item.getAttribute('Id')===id);
  check(id&&links.length===1&&(links[0].getAttribute('TargetMode')||'Internal')==='Internal');
  const target=links[0].getAttribute('Target')||'';
  check(/^(?:\/xl\/)?worksheets\/[\w.-]+\.xml$/.test(target));
  const path=target.startsWith('/')?target.slice(1):'xl/'+target;
  const sheet=parseXml(read(path,8*MiB),'worksheet');
  check(!all(sheet,'f').length,'В книге есть формулы. Скопируйте таблицу на новый лист и вставьте только значения.');
  check(!all(sheet,'mergeCell').length,'Разъедините ячейки и заполните каждую строку полностью.');
  const shared=read('xl/sharedStrings.xml',3*MiB,{optional:true});
  const strings=shared?[...all(parseXml(shared,'sst'),'si')].map(item=>textRuns(item).trim()):[];
  const base=all(book,'workbookPr')[0]?.getAttribute('date1904');
  check(!base||['0','1','true','false'].includes(base));
  return {sheet,strings,mac:base==='1'||base==='true'};
}

function textRuns(item){
  check(item);
  return [...all(item,'t')].filter(el=>el.parentElement.localName!=='rPh').map(el=>el.textContent).join('');
}
function cellValue(cell,strings,row){
  const type=cell.getAttribute('t')||'n';
  const values=all(cell,'v'),inline=all(cell,'is');
  check(values.length+inline.length<=1);
  if(!values.length&&!inline.length)return '';
  const value=values[0]?.textContent.trim()||'';
  if(type==='inlineStr')return textRuns(inline[0]).trim();
  check(!inline.length);
  if(type==='s'){
    check(/^\d+$/.test(value)&&Number(value)<strings.length);
    return strings[Number(value)];
  }
  if(type==='n'&&value){
    check(/^[+-]?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?$/.test(value)&&Number.isFinite(Number(value)));
    return Number(value);
  }
  check(['d','str','n'].includes(type),'Строка '+row+'. Исправьте ошибку в ячейке или вставьте текст и числа.');
  return value;
}

function day(value,mac){
  if(typeof value==='number'){
    const serial=Math.floor(value);
    // Excel's 1900 calendar includes the nonexistent 29 February 1900.
    if(serial<(mac?0:1)||(!mac&&serial===60)||serial>(mac?2957003:2958465))return '';
    const base=mac?Date.UTC(1904,0,1):Date.UTC(1899,11,serial<60?31:30);
    return new Date(base+serial*86400000).toISOString().slice(0,10);
  }
  const date=value.replace(/[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?Z?$/,'')
    .replace(/^(\d\d)\.(\d\d)\.(\d{4})$/,'$3-$2-$1');
  return /^(?!0000)\d{4}-\d\d-\d\d$/.test(date)&&Number.isFinite(Date.parse(date))&&
    new Date(date).toISOString().slice(0,10)===date?date:'';
}
function positive(value,field,at){
  // A comma is a decimal separator. Only spaces may separate groups of thousands.
  if(typeof value==='string'&&/^(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d+)?$/.test(value)){
    value=Number(value.replace(/\s/g,'').replace(',','.'));
  }
  check(Number.isFinite(value)&&value>0&&value<=Number.MAX_SAFE_INTEGER,
    at+'В столбце «'+field+'» нужно число больше нуля.');
  return value;
}

function table({sheet,strings,mac},kind){
  const expected=headers[kind],purchases=[],recipes=new Map();
  let columns;
  const rows=all(sheet,'row');
  check(rows.length<=10001,'В таблице больше 10 000 строк данных. Разделите её на несколько файлов.');
  let previous=0;
  for(const row of rows){
    const index=row.hasAttribute('r')?Number(row.getAttribute('r')):previous+1;
    check(Number.isInteger(index)&&index>previous&&index<=1048576);
    previous=index;
    const at='Строка '+index+'. ';
    const cells=new Map(),seen=new Set();
    for(const cell of all(row,'c')){
      const ref=/^([A-Z]{1,3})(\d+)$/.exec(cell.getAttribute('r'));
      check(ref&&Number(ref[2])===index&&!seen.has(ref[1]));
      seen.add(ref[1]);
      const value=cellValue(cell,strings,index);
      if(value!=='')cells.set(ref[1],value);
    }
    if(!cells.size)continue;
    check(!['true','1'].includes(row.getAttribute('hidden')),at+'Покажите скрытые строки или удалите их из копии.');
    if(!columns){
      check(cells.size<=100,'Оставьте в таблице только нужные столбцы.');
      columns=expected.map(name=>{
        const found=[...cells].filter(([,v])=>typeof v==='string'&&label(v)===label(name));
        check(found.length===1,at+(found.length?'Повторяется':'Не найден')+' столбец «'+name+'». Нужны столбцы «'+expected.join('», «')+'».');
        return found[0][0];
      });
      continue;
    }
    const values=columns.map((col,i)=>{
      const value=cells.get(col);
      check(value!==undefined,at+'Заполните столбец «'+expected[i]+'».');
      check(typeof value==='number'||value.length<=300,at+'Слишком длинное значение в столбце «'+expected[i]+'».');
      return value;
    });
    const text=i=>{
      const v=values[i];
      check(typeof v==='string'&&!/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/u.test(v),at+'Проверьте текст в столбце «'+expected[i]+'».');
      return v;
    };
    const number=i=>positive(values[i],expected[i],at);
    const unit=text(3).replace(/\.$/,'').trim();
    check(unit&&unit.length<=30&&!unit.includes('·'),at+'Проверьте единицу измерения.');
    if(kind==='purchases'){
      const date=day(values[0],mac);
      check(date,at+'Укажите дату в формате ДД.ММ.ГГГГ или ГГГГ-ММ-ДД.');
      purchases.push({name:text(2),day:date,supplier:text(1),unit,quantity:number(4),price:number(5)});
    }else{
      const title=text(0),ingredient=text(1);
      const recipe=recipes.get(key(title))||{title,lines:[],ingredients:new Set()};
      check(recipe.title===title&&!ingredient.includes('·'),at+'Проверьте написание блюда и ингредиента.');
      check(!recipe.ingredients.has(key(ingredient)),at+'Ингредиент уже есть в этом блюде. Оставьте одну норму на порцию.');
      recipe.ingredients.add(key(ingredient));
      recipe.lines.push([ingredient,number(2),unit].join(' · '));
      recipes.set(key(title),recipe);
    }
  }
  check(purchases.length||recipes.size,'Нужна таблица с заголовками и хотя бы одной строкой данных.');
  return kind==='purchases'?purchases:[...recipes.values()].map(({title,lines})=>({title,lines}));
}

export async function readPrestoSheet(file,kind){
  check(Object.hasOwn(headers,kind),'Выберите закупки или составы.');
  check(file&&/\.xlsx$/i.test(file.name)&&file.size>0&&file.size<=5*MiB,'Выберите непустой файл .xlsx размером до 5 МБ.');
  try{
    return table(readBook(await file.arrayBuffer()),kind);
  }catch(error){
    if(error instanceof SheetError)throw error;
    throw new SheetError('Не удалось прочитать XLSX. Сохраните один лист без пароля и лишнего оформления.');
  }
}

const spreadsheet='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const office='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pkg='http://schemas.openxmlformats.org/package/2006';
const mime='application/vnd.openxmlformats-officedocument.spreadsheetml';
const styles=`<styleSheet xmlns="${spreadsheet}">
  <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF223963"/></patternFill></fill></fills>
  <borders count="1"><border/></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2"><xf xfId="0"/><xf xfId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"/></cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function draftCell(value,ref,header){
  const tag='<c r="'+ref+'"'+(header?' s="1"':'');
  if(Number.isFinite(value))return tag+'><v>'+value+'</v></c>';
  check(typeof value==='string'&&value.length<=32767&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/u.test(value),
    'В черновике есть значение, которое нельзя записать в Excel.');
  // Even a literal beginning with "=" is an inline string, never a formula.
  const text=value.replace(/_(?=x[\da-f]{4}_)/gi,'_x005F_').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  return tag+' t="inlineStr"><is><t xml:space="preserve">'+text+'</t></is></c>';
}

export function downloadPrestoDraft(kind,rows){
  check(kind==='price'||kind==='recipe','Выберите цену или состав.');
  check(Array.isArray(rows)&&rows.length>1&&rows.length<=10001,'Проверьте количество строк в черновике.');
  const price=kind==='price',widths=[];
  const data=rows.map((row,i)=>{
    check(Array.isArray(row)&&row.length>0&&row.length<=26,'Проверьте столбцы черновика.');
    const cells=row.map((value,j)=>{
      const cell=draftCell(value,String.fromCharCode(65+j)+(i+1),!i);
      widths[j]=Math.min(62,Math.max(widths[j]||12,String(value).length+5));
      return cell;
    });
    return '<row r="'+(i+1)+'">'+cells.join('')+'</row>';
  });
  const cols=widths.map((width,i)=>`<col min="${i+1}" max="${i+1}" width="${width}" customWidth="1"/>`);
  const files={
    '[Content_Types].xml':`<Types xmlns="${pkg}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}.worksheet+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${mime}.styles+xml"/>
    </Types>`,
    '_rels/.rels':`<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml':`<workbook xmlns="${spreadsheet}" xmlns:r="${office}"><sheets><sheet name="${price?'Цены':'Состав'}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':`<Relationships xmlns="${pkg}/relationships">
      <Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${office}/styles" Target="styles.xml"/>
    </Relationships>`,
    'xl/styles.xml':styles,
    'xl/worksheets/sheet1.xml':`<worksheet xmlns="${spreadsheet}">
      <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
      <cols>${cols.join('')}</cols><sheetData>${data.join('')}</sheetData>
    </worksheet>`
  };
  const bytes=zipSync(Object.fromEntries(Object.entries(files).map(([name,xml])=>[name,strToU8(xml)])));
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([bytes],{type:mime+'.sheet'}));
  link.download=price?'presto-price-draft.xlsx':'presto-recipe-draft.xlsx';
  try{link.click();}finally{setTimeout(()=>URL.revokeObjectURL(link.href),30000);}
}
