export const matrixRoles={waiter:'Официант',barista:'Бариста',senior:'Старший бариста',barTrainee:'Стажёр бара',kitchenTrainee:'Стажёр кухни',cook:'Повар',prepCook:'Заготовщик'};
export const qualifications={one:'1 станция',two:'2 станции',senior:'2 станции, стаж от 5 месяцев'};
export const matrixFields=[
  ...['waiter','barista','senior','barTrainee'].flatMap(role=>[['bar','У / В'],['waiter','УО / ВО'],['full','ФО — полный день']].map(([period,label])=>['kmv.'+role+'.'+period,'КМВ · '+matrixRoles[role]+' · '+label])),
  ['moscow.waiter.waiter','Москва · Официант · обычная смена'],['moscow.waiter.full','Москва · Официант · полный день'],['moscow.barista.bar','Москва · Бариста · У / В'],
  ...['kmv','moscow'].flatMap(region=>['trainee','one','two',...(region==='kmv'?['senior']:[])].map(q=>[region+'.kitchen.'+q,(region==='kmv'?'КМВ':'Москва')+' · Кухня · '+(qualifications[q]||'Стажёр')])),
  ['prep.trainee','ЗЦ · Стажёр кухни'],['prep.cook','ЗЦ · Заготовщик']
];
export const emptyMatrix=()=>({includeYam:false,roles:Object.fromEntries(Object.keys(matrixRoles).map(k=>[k,k==='senior'?'':k])),amounts:Object.fromEntries(matrixFields.map(([key])=>[key,''])),qualifications:{},codes:{ФО:'clarify',ФБ:'clarify',Р:'clarify'}});
export function matrixLegs(row,person,rules){
  const mark=String(row.code||'').toUpperCase().replaceAll(',','.').replace(/\s/g,'');
  const region=row.branch==='yam'||row.city==='moscow'?'moscow':['pyatigorsk','essentuki'].includes(row.city)?'kmv':null;
  const role=Object.keys(matrixRoles).find(key=>rules.roles[key]===person.role);
  if(!row.branch||row.branch==='kitchen_unassigned'||row.branch==='yam'&&!rules.includeYam)return [];
  if(row.area==='kitchen'&&['1НЕОПЛ','0.5УНЕОПЛ'].includes(mark))return [{key:null,role:person.role,period:'base',halfUnits:mark.startsWith('0.5')?1:2,unpaid:true}];
  if(!role)return [];
  if(row.area==='bar'){
    const marks={У:['bar'],В:['bar'],УО:['waiter'],ВО:['waiter'],'У+ВО':['bar','waiter'],'УО+В':['waiter','bar']};
    const parts=marks[mark]||(['ФО','ФБ','Р'].includes(mark)&&rules.codes[mark]!=='clarify'?[rules.codes[mark]]:null);
    if(!region||!parts||!['waiter','barista','senior','barTrainee'].includes(role))return [];
    return parts.map(period=>({key:region+'.'+role+'.'+period,role:person.role,period,halfUnits:2}));
  }
  if(row.area!=='kitchen'||!['1','1.0','ЗЦ','0.5','0.5У','0.5В','1НЕОПЛ','0.5УНЕОПЛ'].includes(mark))return [];
  const prep=row.branch==='internal:prep-kitchen'||mark==='ЗЦ';
  const q=rules.qualifications[person.id];
  const key=prep?(role==='kitchenTrainee'?'prep.trainee':['prepCook','cook'].includes(role)?'prep.cook':null):
    region&&(role==='kitchenTrainee'?region+'.kitchen.trainee':role==='cook'&&q?region+'.kitchen.'+(region==='moscow'&&q==='senior'?'two':q):null);
  if(!key)return [];
  return [{key,role:person.role,period:'base',halfUnits:mark.startsWith('0.5')?1:2,unpaid:mark.endsWith('НЕОПЛ')}];
}
