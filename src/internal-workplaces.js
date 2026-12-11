// These departments serve both formats and have no sales venue or cash register.
export const prepWorkplace={id:'internal:prep-kitchen',name:'ЗЦ'};
export const trainingWorkplace={id:'internal:training-center',name:'Тренинг Центр'};
export const internalWorkplaces=[
  trainingWorkplace,
  prepWorkplace
];

// Keep the primary location readable by older installations.
export function profileWorkplaces(member){
  const {extra_workplaces,...fields}=member;
  if(!Object.hasOwn(fields,'workplace'))return fields;
  const name=fields.workplace===prepWorkplace.id?prepWorkplace.name:fields.workplace_name;
  const primary=fields.workplace?[{id:fields.workplace,name}]:[];
  const extra=JSON.parse(extra_workplaces||'[]').map(place=>place.id===prepWorkplace.id?prepWorkplace:place);
  return {...fields,workplace_name:name,workplaces:[...primary,...extra]};
}

export function workplaceDescription(member){
  if(!member.workplace_name)return 'Основное место работы не указано';
  const internal=internalWorkplaces.some(place=>place.id===member.workplace);
  return (internal?'Внутреннее подразделение':'Основная точка')+' · '+member.workplace_name+(member.workplaces?.length>1?' · Также: '+member.workplaces.slice(1).map(p=>p.name).join(', '):'');
}
