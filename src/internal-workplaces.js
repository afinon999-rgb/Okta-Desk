// These departments serve both formats and have no sales venue or cash register.
export const internalWorkplaces=[
  {id:'internal:training-center',name:'Тренинг Центр'},
  {id:'internal:prep-kitchen',name:'Заготовочный Цех'}
];

// Keep the primary location readable by older installations.
export function profileWorkplaces(member){
  const {extra_workplaces,...fields}=member;
  if(!Object.hasOwn(fields,'workplace'))return fields;
  const primary=fields.workplace?[{id:fields.workplace,name:fields.workplace_name}]:[];
  return {...fields,workplaces:[...primary,...JSON.parse(extra_workplaces||'[]')]};
}

export function workplaceDescription(member){
  if(!member.workplace_name)return 'Основное место работы не указано';
  const internal=internalWorkplaces.some(place=>place.id===member.workplace);
  return (internal?'Внутреннее подразделение':'Основная точка')+' · '+member.workplace_name+(member.workplaces?.length>1?' · Также: '+member.workplaces.slice(1).map(p=>p.name).join(', '):'');
}
