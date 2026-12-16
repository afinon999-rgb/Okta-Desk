export function registrationDetails(email,format='brew'){
  return {email,phone:'+79990000000',full_name:'Иванова Мария Сергеевна',birth_date:'1996-02-29',gender:'female',
    workplace:format==='fest'?'Тестовая точка Окта-Фест':'kirova'};
}

export async function approveFixture(db,id){
  const {email,full_name,birth_date,gender}=registrationDetails(id+'@test.invalid');
  await db.prepare(`INSERT INTO staff_registration(member_id,email,full_name,birth_date,gender,approval_status)
    VALUES(?,?,?,?,?,'approved') ON CONFLICT(member_id) DO UPDATE SET approval_status='approved'`).bind(id,email,full_name,birth_date,gender).run();
}
