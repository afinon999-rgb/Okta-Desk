import {ApiError,check,sha256} from './common.js';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const uncertain='Результат изменения не подтверждён. Откройте заказ в Saby и сверьте данные перед новой правкой.';
const validCount=n=>Number.isSafeInteger(n)&&n>=0&&n<=999;
const validComment=s=>typeof s==='string'&&s.length<=500&&!/[\u0000-\u0008\u000b-\u001f]/.test(s);
const locked=new Set();

async function snapshot(get,pointId,id,revision){
  const meta={};
  const order=await get('order/'+id,undefined,meta);
  check(order.externalId?.toLowerCase?.()===id&&order.pointId===pointId,'Заказ не найден в выбранной точке.',422);
  const number=order.number,persons=order.delivery?.persons??null,comment=order.comment??'';
  check(typeof number==='string'&&number.length>0&&number.length<=80&&validComment(comment)&&
    (persons===null||validCount(persons))&&typeof order.delivery?.isPickup==='boolean'&&
    typeof order.datetime==='string'&&order.datetime.length<=40&&Number.isFinite(order.totalPrice)&&
    order.customer&&Array.isArray(order.nomenclatures)&&order.nomenclatures.length>0,
    'Заказ получен не полностью. Проверьте его в Saby.',422);
  const status=await get('order/'+id+'/state');
  check(Number.isInteger(status.state)&&Number.isInteger(status.payState),'Не удалось проверить статус заказа.',422);
  const version=await sha256(JSON.stringify([revision,order,status,meta.etag]));
  // Only service fields are returned. Customer, address, payment and line items
  // are kept on this server for the full-body Saby update.
  const view={number,persons,comment,datetime:order.datetime,version,editable:Boolean(meta.etag)};
  return {order,view,status,etag:meta.etag};
}
export async function deliveryOrder(get,b,current){
  check(typeof b.externalId==='string'&&uuid.test(b.externalId),'Укажите UUID заказа доставки.');
  const id=b.externalId.toLowerCase(),read=()=>snapshot(get,b.pointId,id,b.revision);
  if(b.action==='order')return (await read()).view;
  check(b.action==='updateOrder'&&b.confirm===true,'Подтвердите изменения в заказе.');
  check(validComment(b.comment)&&(b.persons===null||validCount(b.persons)),'Проверьте примечание и количество приборов.');
  const lock=b.revision+'/'+id;
  check(!locked.has(lock),'Заказ уже сохраняется. Откройте его заново.',409);
  locked.add(lock);
  try{
    const {order,view,status,etag}=await read();
    check(etag,'Saby не передал версию для безопасной записи. Измените заказ в Presto.',422);
    check(view.version===b.version,'Заказ изменился. Откройте его заново.',409);
    check((view.persons===null)===(b.persons===null),'Поле приборов недоступно.');
    check(view.comment!==b.comment||view.persons!==b.persons,'Ничего не изменилось.');
    const updated={...order,comment:b.comment};
    if(view.persons!==null)updated.delivery={...order.delivery,persons:b.persons};
    await current();
    // Saby requires the entire order. Never merge caller-supplied objects or
    // retry PUT, even on an expired session or an ambiguous network failure.
    try{
      await get.updateDelivery(id,updated,etag);
      const after=await read();
      check(JSON.stringify(updated)===JSON.stringify(after.order)&&
        JSON.stringify(status)===JSON.stringify(after.status),uncertain,502);
      return {...after.view,verified:true};
    }catch{throw new ApiError(502,uncertain);}
  }finally{locked.delete(lock);}
}
