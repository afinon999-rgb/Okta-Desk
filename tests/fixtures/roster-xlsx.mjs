import {zipSync,strToU8} from 'fflate';

const dayMs = 86400000;
const weekdays = ['Вс','Пн','Вт','Ср','Чт','Пт','Сб'];
const months = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];

function cell(ref,value,style=0) {
  if (value === null) return '';
  if (typeof value === 'number') return '<c r="'+ref+'" s="'+style+'"><v>'+value+'</v></c>';
  if (typeof value === 'object') return '<c r="'+ref+'" s="'+style+'" '+(value.type || '')+'>'+value.xml+'</c>';
  return '<c r="'+ref+'" s="'+style+'" t="inlineStr"><is><t>'+value+'</t></is></c>';
}
function row(n, cells) {
  return '<row r="'+n+'">'+cells.join('')+'</row>';
}
function sheet(day, dept, config) {
  const start = new Date(day+'T00:00:00Z');
  const dates = Array.from({length:8}, (_,i) => new Date(+start+i*dayMs));
  const col = i => String.fromCharCode(66+i);
  const staff = config.staff || [['Участник А', [dept === 'bar' ? 'У' : 1], dept==='bar'?0:1]];
  const contents = [
    row(1,[cell('B1',months[start.getUTCMonth()])]),
    row(2,dates.map((d,i) => cell(col(i)+'2',config.badHeader && i === 4 ? 91 : i === 2 ? d.getUTCDate()+'*' : d.getUTCDate()))),
    row(3,dates.map((d,i) => cell(col(i)+'3',i < 7 ? weekdays[d.getUTCDay()] : null))),
    ...staff.map(([name,marks,style],index) => row(4+index,[cell('A'+(4+index),name),
      ...marks.map((value,i) => cell(col(i)+(4+index),value,Array.isArray(style) ? style[i] || 0 : style))]))
  ].join('');
  return '<worksheet><sheetData>'+contents+'</sheetData></worksheet>';
}

// Human identities and marks are synthetic. No workbook-specific identifier or address is embedded.
export function makeRosterWorkbook(day, {bar={}, ess={}, kitchen={}, files={}}={}) {
  const tabs = ['Бар','Бар Ессы','Кухня'];
  const data = {
    'xl/workbook.xml':'<workbook><sheets>'+tabs.map((name,i) => '<sheet name="'+name+'" r:id="r'+i+'"/>').join('')+'</sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships>'+tabs.map((_,i) => '<Relationship Id="r'+i+'" Target="worksheets/sheet'+(i+1)+'.xml"/>').join('')+'</Relationships>',
    'xl/theme/theme1.xml':'<a:theme><a:clrScheme><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk1><a:srgbClr val="000000"/></a:dk1></a:clrScheme></a:theme>',
    'xl/styles.xml':'<styleSheet><fonts><font><color theme="1"/></font><font><color rgb="FF9900FF"/></font><font><color rgb="FF0000FF"/></font><font><color rgb="FFFF0000"/></font><font><color rgb="FF783F04"/></font><font><color rgb="FF22AA33"/></font></fonts><cellXfs><xf fontId="0"/><xf fontId="1"/><xf fontId="2"/><xf fontId="3"/><xf fontId="4"/><xf fontId="5"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml':sheet(day,'bar',bar),
    'xl/worksheets/sheet2.xml':sheet(day,'bar',ess),
    'xl/worksheets/sheet3.xml':sheet(day,'kitchen',kitchen),
    ...files
  };
  return zipSync(Object.fromEntries(Object.entries(data).map(([k,v]) => [k,strToU8(v)])));
}
