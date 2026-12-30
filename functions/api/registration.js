// Public schedule only. Participants apply and pay on the official site.
export async function onRequestGet(){
  try{
    const result=await fetch('https://monthlycoffee.co.kr/api/league/registration',{headers:{Accept:'application/json'},cache:'no-store'});
    if(!result.ok)throw Error('schedule unavailable');
    return Response.json(await result.json(),{headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  }catch{return Response.json({error:'공식 홈페이지에서 접수 일정을 확인해 주세요.'},{status:503,headers:{'Cache-Control':'no-store'}});}
}
