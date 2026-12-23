import {rosterArchive} from './roster-archive.js';
import {compactUnpaidKitchenCode,rosterHistoryDays,unpaidFullCode,unpaidMorningHalfCode} from '../schedule-rules.js';
import {isPublicationCode,isPublicationName,kitchenUnassigned,prepKitchen} from './schedule-projection.js';

const days = ['вс','пн','вт','ср','чт','пт','сб'];
const months = ['январь','февраль','март','апрель','май','июнь','июль','август','сентябрь','октябрь','ноябрь','декабрь'];
const sheetAreas = {'Бар': 'bar', 'Бар Ессы': 'bar', 'Кухня': 'kitchen'};
const black = '#000000';
const barVenues = {[black]:'oktyabrya','#9900FF':'kirova'};
const kitchenVenues = {'#FF0000':'oktyabrya','#9900FF':'kirova','#0000FF':'essentuki','#783F04':prepKitchen,'#FFD700':prepKitchen};
const kinds = {
  bar: {'У':'first','В':'second','УО':'custom','ВО':'custom','Р':'custom','ФО':'custom','ФБ':'custom','У+ВО':'custom','УО+В':'custom'},
  kitchen: {[unpaidFullCode]:'full','1':'full','0.5':'half','0.5У':'half','0.5В':'half',[unpaidMorningHalfCode]:'half','ЗЦ':'custom'}
};
const dayMs = 86400000;

function formatError() {
  throw new Error('Unrecognized schedule layout');
}
function text(xml) {
  return xml.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (_, code) => {
    if (code[0] === '#') return String.fromCodePoint(code[1] === 'x' ? parseInt(code.slice(2),16) : Number(code.slice(1)));
    return {amp:'&', lt:'<', gt:'>', quot:'"', apos:"'"}[code];
  });
}
function attrs(raw) {
  const result = Object.create(null);
  for (const m of raw.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) result[m[1]] = text(m[2] ?? m[3]);
  return result;
}
function elements(xml, tag) {
  return [...xml.matchAll(new RegExp('<'+tag+'(?=\\s|/?>)([^<>]*?)(?:\\s*/>|>([\\s\\S]*?)</'+tag+'>)', 'g'))]
    .map(m => ({attr: attrs(m[1]), content: m[2] || ''}));
}
function texts(xml) {
  return elements(xml, 't').map(e => text(e.content)).join('');
}
function strings(xml) {
  return elements(xml, 'si').map(({content}) => {
    const runs = elements(content, 'r').map(run => ({value: texts(run.content), color: elements(run.content, 'color')[0]?.attr}));
    return {value: runs.length ? runs.map(run => run.value).join('') : texts(content), runs};
  });
}
function fontPalette(styles, theme) {
  const themeKeys = ['lt1','dk1','lt2','dk2','accent1','accent2','accent3','accent4','accent5','accent6','hlink','folHlink'];
  const colors = themeKeys.map(key => {
    const section = theme.match(new RegExp('<(?:\\w+:)?'+key+'>([\\s\\S]*?)</(?:\\w+:)?'+key+'>'));
    const swatch = section?.[1].match(/<(?:\w+:)?(?:srgbClr|sysClr)\b([^>]+)>/);
    if (!swatch) return null;
    const value = attrs(swatch[1]);
    return value.lastClr || value.val;
  });
  function color(spec) {
    if (!spec || Number(spec.tint || 0) !== 0) return null;
    const rgb = spec.rgb?.slice(-6) || colors[Number(spec.theme)];
    return rgb && /^[\da-f]{6}$/i.test(rgb) ? '#'+rgb.toUpperCase() : null;
  }
  const fontGroup = elements(styles, 'fonts')[0];
  const xfGroup = elements(styles, 'cellXfs')[0];
  if (!fontGroup || !xfGroup) formatError();
  const fonts = elements(fontGroup.content,'font').map(f => color(elements(f.content,'color')[0]?.attr));
  const cellFormats = elements(xfGroup.content,'xf').map(f => f.attr);
  const defaultFont = Number(cellFormats[0]?.fontId || 0);
  function cellColor(style, requireExplicitFont) {
    const xf = cellFormats[style];
    if (!xf) return null;
    const font = Number(xf.fontId || 0);
    if (requireExplicitFont && (!style || font===defaultFont || xf.applyFont==='0' || xf.applyFont==='false')) return null;
    return fonts[font] || null;
  }
  return {cellColor,color};
}
function colIndex(letters) {
  let col = 0;
  for (const letter of letters) col = col * 26 + letter.charCodeAt(0) - 64;
  return col;
}
function readRows(xml, shared) {
  const grid = new Map();
  // Blank, styled <c .../> dominate these worksheets. Never materialize those cells.
  const values = /<c(?=\s)([^<>]{1,400}?)(?<!\/)>([\s\S]*?)<\/c>/g;
  let count = 0;
  for (const m of xml.matchAll(values)) {
    if (++count > 150000) formatError();
    if (/<f(?:\s|\/?>)/.test(m[2])) continue;
    const a = attrs(m[1]);
    const coordinate = /^([A-Z]{1,3})([1-9]\d{0,5})$/.exec(a.r);
    if (!coordinate) formatError();
    let part;
    const cached = m[2].match(/<v>([^<>]*)<\/v>/)?.[1];
    if (a.t === 's') {
      if (!/^\d+$/.test(cached) || !shared[Number(cached)]) formatError();
      part = shared[Number(cached)];
    } else if (a.t === 'inlineStr') {
      const inner = elements(m[2], 'is')[0]?.content || '';
      part = strings('<si>'+inner+'</si>')[0];
    } else if ((!a.t || a.t === 'n') && cached !== undefined) {
      const number = Number(cached);
      if (Number.isFinite(number)) part = {value: String(number), runs: []};
    }
    if (!part?.value?.trim()) continue;
    const row = Number(coordinate[2]);
    const col = colIndex(coordinate[1]);
    if (row > 10000 || col > 3000) formatError();
    if (!grid.has(row)) grid.set(row, new Map());
    const line = grid.get(row);
    if (line.has(col)) formatError();
    line.set(col, {part, style: Number(a.s || 0), cell: a.r});
  }
  return grid;
}
const word = cell => cell?.part.value.trim().toLowerCase() || '';
function parseDay(value) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) formatError();
  const stamp = Date.parse(value+'T00:00:00Z');
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0,10) !== value) formatError();
  return stamp;
}

function monthLabel(cell) {
  const match = /^([а-яё]+)(?:[ ,]+(20\d\d)(?:\s*г\.?)?)?$/.exec(word(cell));
  const month = match ? months.indexOf(match[1]) : -1;
  return month < 0 ? null : {month, year:match[2] ? Number(match[2]) : null};
}

function calendar(grid, header, from, until) {
  const numbers = grid.get(header-1);
  const weekdays = grid.get(header);
  if (!numbers || !weekdays) formatError();
  const slots = [];
  const weeklySeparators = new Set();
  for (const [column, cell] of [...numbers].sort((a,b) => a[0]-b[0])) {
    if (column === 1) continue;
    const match = /^(\d{1,2})\*?$/.exec(word(cell));
    const heading = word(weekdays.get(column));
    const weekday = days.indexOf(heading);
    if (!match) {
      if (weekday >= 0) formatError();
      continue;
    }
    const day = Number(match[1]);
    if (day < 1 || day > 31 || (heading && weekday < 0)) formatError();
    const preceding = slots.at(-1);
    if (!preceding && weekday < 0) formatError();
    if (preceding && column > preceding.column+1) {
      const headers = [];
      for (let c = preceding.column+1; c < column; c++) headers.push([word(numbers.get(c)), word(weekdays.get(c))]);
      const signature = JSON.stringify(headers);
      // A weekly totals block can precede an unfinished row of weekday labels.
      // Learn its exact two-row pattern only across a labelled Friday/Saturday pair.
      if (preceding.weekday === 5 && weekday === 6 && headers.some(([a,b]) => a || b)) weeklySeparators.add(signature);
      if (weekday < 0 && (preceding.weekday !== 5 || !weeklySeparators.has(signature))) formatError();
    }
    slots.push({column, day, weekday});
  }
  if (slots.length < 3 || slots.length > 1200) formatError();
  const labels = [];
  for (const [column, cell] of grid.get(header-2) || []) {
    const label = monthLabel(cell);
    if (label) labels.push({column, ...label});
  }
  const side = monthLabel(numbers.get(1)) || monthLabel(weekdays.get(1));
  if (side) labels.push({column:slots[0].column, ...side});
  if (!labels.length) formatError();
  for (const label of labels) {
    label.index = slots.findIndex(s => s.column >= label.column);
    if (label.index < 0) formatError();
  }
  const first = slots[0];
  // Only consider plausible calendar years close to the requested rolling period.
  // A month name may label a reporting week that straddles two calendar months.
  const year = new Date(from).getUTCFullYear();
  const possible = [];
  for (let y = year-5; y <= year+2; y++) {
    for (let m = 0; m < 12; m++) {
      const start = Date.UTC(y,m,first.day);
      if (new Date(start).getUTCDate() !== first.day) continue;
      if (!slots.every((s,i) => {
        const d = new Date(start+i*dayMs);
        return s.day === d.getUTCDate() && (s.weekday < 0 || s.weekday === d.getUTCDay());
      })) continue;
      if (!labels.every(l => {
        const d = start+l.index*dayMs;
        return [d,d+6*dayMs].some(stamp => {
          const date = new Date(stamp);
          return date.getUTCMonth() === l.month && (l.year === null || date.getUTCFullYear() === l.year);
        });
      })) continue;
      possible.push(start);
    }
  }
  if (!possible.length) formatError();
  const overlapping = possible.filter(start => start < until && start+slots.length*dayMs > from);
  if (overlapping.length > 1) formatError();
  if (!overlapping.length) return [];
  const start = overlapping[0];
  return slots.flatMap((slot,i) => {
    const stamp = start+i*dayMs;
    return stamp >= from && stamp < until ? [{column:slot.column, date:new Date(stamp).toISOString().slice(0,10)}] : [];
  });
}

// The Domodedovo workbook uses seven date columns and two (kitchen) or three
// (bar) weekly totals. Only columns with both a date and a matching weekday publish.
function domodedovoCalendar(grid,header,from,until,department){
  const numbers=grid.get(header-1),weekdays=grid.get(header);
  if(!numbers||!weekdays)formatError();
  const width=department==='bar'?10:9,slots=[],labels=[];
  for(const [col,cell] of numbers){
    if(col<2)continue;
    const week=Math.floor((col-2)/width),offset=(col-2)%width,day=Number(word(cell));
    if(offset<7&&days.indexOf(word(weekdays.get(col)))===offset&&Number.isInteger(day)&&day>0&&day<=31)
      slots.push({col,delta:week*7+offset,day});
  }
  for(const row of [header-2,header-1,header])for(const [col,cell] of grid.get(row)||[]){
    const label=monthLabel(cell);
    if(label)labels.push({...label,delta:Math.max(0,Math.floor((col-2)/width))*7});
  }
  if(slots.length<3||!labels.length)formatError();
  const anchor=slots[0],years=new Date(from).getUTCFullYear(),possible=[];
  for(let year=years-5;year<=years+2;year++)for(let month=0;month<12;month++){
    const start=Date.UTC(year,month,anchor.day)-anchor.delta*dayMs;
    if(new Date(start).getUTCDay()!==0)continue;
    if(!labels.every(label=>[0,6].some(offset=>{
      const date=new Date(start+(label.delta+offset)*dayMs);
      return date.getUTCMonth()===label.month&&(label.year===null||date.getUTCFullYear()===label.year);
    })))continue;
    const consistent=slots.filter(s=>new Date(start+s.delta*dayMs).getUTCDate()===s.day);
    if(consistent.length<Math.ceil(slots.length*.85))continue;
    const within=consistent.map(s=>({column:s.col,stamp:start+s.delta*dayMs})).filter(s=>s.stamp>=from&&s.stamp<until);
    if(within.length)possible.push(within);
  }
  if(possible.length>1)formatError();
  return (possible[0]||[]).map(s=>({column:s.column,date:new Date(s.stamp).toISOString().slice(0,10)}));
}

function outcome(cell, color, sheet, department,branch) {
  const value=cell.part.value.trim();
  const mark=department==='kitchen'?compactUnpaidKitchenCode(value):value;
  const code = mark.toUpperCase().replace(/ *\+ */g,'+').replace(',','.');
  if (/^(?:-|0(?:\.0)?|✖️?)$/.test(code)) return {};
  const shift = kinds[department][code === '1.0' ? '1' : code];
  if (!shift || !isPublicationCode(department,mark)) return {reason:'unrecognized_mark'};
  if(branch==='yam')return {venue:branch,shift,mark};
  if (sheet === 'Бар Ессы') return {venue:'essentuki', shift, mark};
  const kitchen = department==='kitchen';
  const base = color.cellColor(cell.style,kitchen);
  const colors = new Set(cell.part.runs.filter(r => r.value.trim()).map(r => r.color ? color.color(r.color) : base));
  if (!colors.size) colors.add(base);
  if (!kitchen && colors.size > 1) return {reason:'mixed_color'};
  const ink = colors.size===1 ? [...colors][0] : null;
  if (kitchen) {
    const venue=kitchenVenues[ink];
    const conflict=code==='ЗЦ'&&venue&&venue!==prepKitchen;
    if(venue&&!conflict)return {venue,shift,mark};
    const reviewReason=conflict?'conflicting_location':colors.size>1?'mixed_color':!ink||ink===black?'missing_color':'unmapped_color';
    return {venue:kitchenUnassigned,shift,mark,reviewReason};
  }
  return barVenues[ink] ? {venue:barVenues[ink],shift,mark} : {reason:'unmapped_color',color:ink || null};
}

function flagReview(diagnostics,source,day,reason,name,mark){
  const area=sheetAreas[source.sheet];
  diagnostics.review.push({sheet:source.sheet,cell:source.cell,day,area,reason,...source.branch&&{branch:source.branch},
    ...(isPublicationName(name)&&{name}),...(isPublicationCode(area,mark)&&{code:mark})});
}

function parseSheet(grid, sheet, palette, from, until, diagnostics,branch) {
  const department = sheetAreas[sheet];
  const headers = [...grid].filter(([,cells]) => [...cells.values()].filter(c => days.includes(word(c))).length >= 3).map(([row]) => row).sort((a,b) => a-b);
  if (!headers.length) formatError();
  const result = [];
  const lastRow=Math.max(...grid.keys());
  for (const [index,header] of headers.entries()) {
    const current = branch==='yam'?domodedovoCalendar(grid,header,from,until,department):calendar(grid,header,from,until);
    if (!current.length) continue;
    const identities = new Map();
    const section = [];
    let started = false;
    const nextHeader=headers[index+1];
    const nextMonthRow=nextHeader!==undefined&&[...(grid.get(nextHeader-2)?.values()||[])].some(cell=>monthLabel(cell));
    const endRow=nextHeader===undefined?lastRow:nextHeader-(nextMonthRow?3:2);
    for (let row = header+1; row <= endRow; row++) {
      const cells = grid.get(row);
      const employee = cells?.get(1)?.part.value.trim().replace(/\s+/g,' ');
      // Main kitchen teams may have unnamed spacer and summary rows inside a
      // dated block. Named footers and the next calendar still bound the team.
      if (!employee) {
        if(branch!=='yam'&&department==='kitchen'){
          // Unnamed spacer/summary rows do not end a dated kitchen block.
          // Only a literal, recognized location-coloured shift needs review.
          // Formula cells were excluded when reading the grid. Never assign a name.
          for(const {column,date} of current){
            const cell=cells?.get(column);if(!cell)continue;
            const item=outcome(cell,palette,sheet,department,branch);
            if(item.venue&&item.venue!==kitchenUnassigned)flagReview(diagnostics,{sheet,cell:cell.cell},date,'unsupported_employee',null,null);
          }
          continue;
        }
        if(branch==='yam')continue;
        if (started || row > header+1) break;
        continue;
      }
      if (employee.length === 1 || /^(?:итог|всего|зарплат|оклад|выручк|ставк|доплат|надбавк|начислен|выплаты|аванс(?:ы|$)|за смен|утро$|вечер$|кухня$|сотрудник$|фот$)/iu.test(employee)) break;
      started = true;
      const usableName = isPublicationName(employee);
      for (const {column,date} of current) {
        const cell = cells.get(column);
        if (!cell) continue;
        const item = outcome(cell,palette,sheet,department,branch);
        const source = {sheet,cell:cell.cell,...branch&&{branch}};
        if (item.reason) {
          diagnostics.excluded.push({source,...item});
          flagReview(diagnostics,source,date,item.reason,employee,cell.part.value.trim());
        } else if (item.venue && !usableName) {
          diagnostics.excluded.push({source,reason:'unsupported_employee'});
          flagReview(diagnostics,source,date,'unsupported_employee',null,item.mark);
        } else if (item.venue) {
          if(item.reviewReason)flagReview(diagnostics,source,date,item.reviewReason,employee,item.mark);
          const key = [item.venue,employee.toLowerCase().replaceAll('ё','е')].join('|');
          if (!identities.has(key)) identities.set(key,new Set());
          identities.get(key).add(row);
          section.push({key,row,data:{date, employee, venue:item.venue, department, shift:item.shift, mark:item.mark,
            duration:item.shift === 'full' ? 1 : item.shift === 'half' ? 0.5 : null, source,...(item.venue===kitchenUnassigned&&{line:row}),confidence:item.venue===kitchenUnassigned?'unassigned_location':'confirmed'}});
        }
      }
    }
    for (const {key,row,data} of section) {
      const duplicate=identities.get(key).size>1;
      if(duplicate&&department!=='kitchen'){
        diagnostics.excluded.push({source:data.source,reason:'ambiguous_employee'});
        flagReview(diagnostics,data.source,data.date,'ambiguous_employee',data.employee,data.mark);
      }
      else result.push(duplicate?{...data,line:row}:data);
    }
  }
  return result;
}

export function parseRosterProjection(buffer, fromDay, toExclusive,branch=null) {
  const from = parseDay(fromDay), until = parseDay(toExclusive);
  if (until <= from || until-from > (94+rosterHistoryDays)*dayMs) formatError();
  const read = rosterArchive(buffer);
  const rels = elements(read('xl/_rels/workbook.xml.rels'),'Relationship');
  const book = elements(read('xl/workbook.xml'),'sheet');
  const shared = strings(read('xl/sharedStrings.xml',2*1024*1024,{optional:true}));
  const palette = fontPalette(read('xl/styles.xml'),read('xl/theme/theme1.xml',1024*1024,{optional:true}));
  const diagnostics = {excluded:[],review:[]};
  const candidates = [];
  for (const sheet of branch==='yam'?['Бар','Кухня']:Object.keys(sheetAreas)) {
    const matching = book.filter(item => item.attr.name === sheet);
    if (matching.length !== 1) formatError();
    const matches = rels.filter(rel => rel.attr.Id === matching[0].attr['r:id']);
    if (matches.length !== 1 || matches[0].attr.TargetMode === 'External') formatError();
    const path = matches[0].attr.Target || '';
    if (!/^(?:\/xl\/)?worksheets\/sheet\d+\.xml$/.test(path)) formatError();
    const file = path.startsWith('/') ? path.slice(1) : 'xl/'+path;
    const grid = readRows(read(file,18*1024*1024,{worksheet:true}),shared);
    candidates.push(...parseSheet(grid,sheet,palette,from,until,diagnostics,branch));
  }
  const keyOf = a => [a.date,a.venue,a.department,a.employee.toLowerCase().replaceAll('ё','е'),a.line||''].join('|');
  const counts = new Map();
  for (const a of candidates) counts.set(keyOf(a),(counts.get(keyOf(a)) || 0)+1);
  const assignments = candidates.filter(a => {
    if (counts.get(keyOf(a)) === 1) return true;
    diagnostics.excluded.push({source:a.source,reason:'duplicate_slot'});
    flagReview(diagnostics,a.source,a.date,'duplicate_slot',a.employee,a.mark);
    return false;
  }).sort((a,b) => keyOf(a) < keyOf(b) ? -1 : 1);
  const rows = assignments.map(a => ({day:a.date,branch:a.venue,area:a.department,code:a.mark,name:a.employee,...(a.line&&{line:a.line})}));
  return {assignments,rows,diagnostics};
}
