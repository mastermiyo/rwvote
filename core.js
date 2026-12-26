export const PRIMARY_ADMIN='rebirth.worshippers@gmail.com'
export const types=['Director or board','Shared account holder','Resolution','Team selection','Event','Miscellaneous','Custom']
export const valid=(ok,msg='Check your entries.',status=400)=>{if(!ok)throw Object.assign(Error(msg),{status})}
export const text=(v,n=180)=>{valid(typeof v==='string'&&v.trim()&&v.length<=n);return v.trim()}
export const random=()=>crypto.randomUUID().replaceAll('-','')
export const isPollId=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v)
export const isEmail=v=>typeof v==='string'&&v.trim().length>=5&&v.trim().length<=160&&/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.trim())
export function code(){
 let x
 do{x=crypto.getRandomValues(new Uint16Array(1))[0]}while(x>=60000)
 return String(x%10000).padStart(4,'0')
}
export async function digest(secret,value){
 const enc=new TextEncoder()
 const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
 return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(value)))))
}
export async function digestHex(secret,value){
 const enc=new TextEncoder()
 const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
 return [...new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(value)))].map(b=>b.toString(16).padStart(2,'0')).join('')
}
export async function sha256Hex(value){
 const enc=new TextEncoder()
 const buf=await crypto.subtle.digest('SHA-256',enc.encode(String(value).trim().toLowerCase()))
 return [...new Uint8Array(buf)].map(b=>b.toString(16).padStart(2,'0')).join('')
}
export function outcome(q,total){
 return total>0&&q.count[q.target]*100>=q.quota*total?'Quota reached':'Quota unreached'
}
export function outcomeFromCounts(counts,target,quota,total){
 return total>0&&(counts[target]||0)*100>=quota*total?'Quota reached':'Quota unreached'
}
export function validateCreatePayload(b){
 valid(Number.isInteger(b.hours)&&b.hours>=1&&b.hours<=720,'Duration must be 1 to 720 hours.')
 valid(['strict','shared','repeat'].includes(b.policy),'Choose a valid voting limit.')
 valid(Array.isArray(b.questions)&&b.questions.length>=1&&b.questions.length<=40,'Add 1 to 40 questions.')
 valid(types.includes(b.type),'Choose a valid subject.')
 const category=b.type==='Custom'?text(b.custom,70):b.type
 const sensitive=types.slice(0,2).includes(b.type)||b.protect===true
 const title=text(b.title,120)
 const questions=b.questions.map(q=>{
  valid(Array.isArray(q.options)&&q.options.length>=2&&q.options.length<=12,'Each question needs 2 to 12 options.')
  const options=q.options.map(v=>text(v,90))
  valid(new Set(options.map(o=>o.toLowerCase())).size===options.length,'Each option must be different.')
  valid(Number.isInteger(q.target)&&q.target>=0&&q.target<options.length,'Choose the target answer.')
  valid(Number.isInteger(q.quota)&&q.quota>=1&&q.quota<=100,'Set a quota from 1 to 100.')
  return {name:text(q.name,180),options,target:q.target,quota:q.quota}
 })
 return {title,category,sensitive,policy:b.policy,hours:b.hours,questions}
}
export async function api(b,{db,secret,owner,ip,device,challenge,now=Date.now}){
 const {action,id}=b
 if(action==='history')return {items:(await db.list(await owner())).map(({title,end,id})=>({title,end,id})).sort((a,b)=>b.end-a.end)}
 if(action==='create'){
  const uid=await owner(),key=random(),pin=code()
  const spec=validateCreatePayload(b)
  const questions=spec.questions.map(q=>({...q,count:q.options.map(()=>0)}))
  const poll={category:spec.category,sensitive:spec.sensitive,id:key,title:spec.title,owner:uid,end:now()+spec.hours*3600000,questions,policy:spec.policy,
   pin:await digest(secret,key+':pin:'+pin),guards:[],total:0,attempts:[]}
  valid(await db.put(key,poll,null),'Please retry.',409)
  return {id:key,pin,end:poll.end}
 }
 valid(isPollId(id),'Invalid poll link.',404)
 if(action==='cast')await challenge()
 const uid=['close','summary','details'].includes(action)?await owner():null
 for(let retry=0;retry<7;retry++){
  const record=await db.get(id)
  valid(record,'Poll not found.',404)
  const {data:p,version}=record
  const closed=now()>=p.end
  const base={end:p.end,now:now(),closed}
  if(action==='view')return closed?{closed:true}:{...base,title:p.title,policy:p.policy,questions:p.questions.map(({name,options})=>({name,options}))}
  const admin={...base,sensitive:p.sensitive,title:p.title,category:p.category,mine:p.owner===uid}
  const summary=()=>p.questions.map(q=>({name:q.name,target:q.options[q.target],quota:q.quota,result:outcome(q,p.total)}))
  if(action==='summary')return closed&&p.sensitive?{closed:true,sensitive:true}:{...admin,questions:closed?summary():undefined}
  let reply={ok:true},wrong=false
  if(action==='details'||action==='close'){
   if(action==='close'){
    valid(uid===p.owner,'Only the creator can close this poll.',403)
    if(closed)return reply
   }else valid(closed,'Results are sealed until close.',403)
   if(action==='details'||p.sensitive){
    valid(typeof b.pin==='string'&&/^\d{4}$/.test(b.pin),'Enter four digits.')
    p.attempts=p.attempts.filter(t=>t>now()-900000)
    valid(p.attempts.length<5,'Too many attempts. Try again in 15 minutes.',429)
    wrong=(await digest(secret,id+':pin:'+b.pin))!==p.pin
    if(wrong)p.attempts.push(now())
   }
   if(!wrong){
    if(action==='close')p.end=now()
    else return {...admin,total:p.total,questions:summary().map((q,i)=>({...q,counts:p.questions[i].count,options:p.questions[i].options}))}
   }
  }else if(action==='cast'){
   valid(!closed,'Voting has closed.',409)
   valid(p.total<4000,'Poll capacity reached.',409)
   valid(Array.isArray(b.answers)&&b.answers.length===p.questions.length)
   const tags=[]
   if(p.policy!=='repeat'){
    valid(device,'Enable cookies and reopen the link.')
    tags.push(await digest(secret,id+':device:'+device))
    if(p.policy==='strict'){
     valid(ip,'Unable to verify your network.',403)
     tags.push(await digest(secret,id+':ip:'+ip))
    }
    valid(!tags.some(t=>p.guards.includes(t)),'A ballot was already received from this browser or network.',409)
   }
   p.questions.forEach((q,i)=>{
    const n=b.answers[i]
    valid(Number.isInteger(n)&&n>=0&&n<q.count.length,'Choose one answer for each question.')
    q.count[n]++
   })
   p.total++
   p.guards.push(...tags)
   valid(now()<p.end,'Voting has closed.',409)
  }else valid(false)
  if(await db.put(id,p,version)){
   valid(!wrong,'Incorrect results code.',403)
   return reply
  }
  await new Promise(r=>setTimeout(r,20+Math.random()*100*(retry+1)))
 }
 valid(false,'Busy right now. Please try again.',409)
}
