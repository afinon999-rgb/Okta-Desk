const isoPattern=/^(\d{4})-(\d{2})-(\d{2})$/;
export function displayDate(iso){
  const match=isoPattern.exec(iso||'');
  return match?[match[3],match[2],match[1]].join('.'):'';
}

export function editDateText(value,deleting=false){
  const raw=value.trim();
  if(isoPattern.test(raw))return displayDate(raw);
  if(!/^[\d.\s/-]*$/.test(raw))return raw;
  const text=raw.replace(/[/-]/g,'.');
  if(deleting)return text;
  if(/^\d{3,8}$/.test(text))return [text.slice(0,2),text.slice(2,4),text.slice(4)].filter(Boolean).join('.');
  const monthYear=/^(\d{1,2})\.(\d{3,6})$/.exec(text);
  if(monthYear)return monthYear[1]+'.'+monthYear[2].slice(0,2)+'.'+monthYear[2].slice(2);
  return text;
}

export function readDateText(value){
  const match=/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(editDateText(value));
  if(!match||match[3]==='0000')return '';
  const iso=match[3]+'-'+match[2].padStart(2,'0')+'-'+match[1].padStart(2,'0');
  const date=new Date(iso+'T12:00:00Z');
  return Number.isFinite(+date)&&date.toISOString().slice(0,10)===iso?iso:'';
}

export function dateInputError(text,min,max,required){
  if(!text)return required?'Введите дату в формате ДД.ММ.ГГГГ.':'';
  const iso=readDateText(text);
  if(!iso)return 'Проверьте день, месяц и год. Формат ДД.ММ.ГГГГ.';
  if(min&&iso<min)return 'Самая ранняя дата — '+displayDate(min)+'.';
  if(max&&iso>max)return 'Самая поздняя дата — '+displayDate(max)+'.';
  return '';
}
