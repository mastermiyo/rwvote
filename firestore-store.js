import {
 PRIMARY_ADMIN,
 valid,
 text,
 random,
 isPollId,
 isEmail,
 code,
 hashPin,
 guardDigest,
 sha256Hex,
 outcomeFromCounts,
 validateCreatePayload
} from './core.js'

const REQUEST_TIME_VALUE={setToServerValue:'REQUEST_TIME'}

export function encodeValue(val){
 if(val===null||val===undefined)return {nullValue:null}
 if(typeof val==='boolean')return {booleanValue:val}
 if(typeof val==='number')return Number.isInteger(val)?{integerValue:String(val)}:{doubleValue:val}
 if(typeof val==='string')return {stringValue:val}
 if(val instanceof Date)return {timestampValue:val.toISOString()}
 if(Array.isArray(val))return {arrayValue:{values:val.map(encodeValue)}}
 if(typeof val==='object'){
  const fields={}
  for(const [k,v] of Object.entries(val))fields[k]=encodeValue(v)
  return {mapValue:{fields}}
 }
 throw Error('Unsupported Firestore value type')
}

export function decodeValue(v){
 if(!v)return null
 if('nullValue' in v)return null
 if('booleanValue' in v)return v.booleanValue
 if('integerValue' in v)return Number(v.integerValue)
 if('doubleValue' in v)return v.doubleValue
 if('stringValue' in v)return v.stringValue
 if('timestampValue' in v)return v.timestampValue
 if('arrayValue' in v)return (v.arrayValue.values||[]).map(decodeValue)
 if('mapValue' in v){
  const out={}
  for(const [k,fv] of Object.entries(v.mapValue.fields||{}))out[k]=decodeValue(fv)
  return out
 }
 return null
}

export function encodeFields(obj){
 const fields={}
 for(const [k,v] of Object.entries(obj))fields[k]=encodeValue(v)
 return fields
}

export function decodeDoc(doc){
 if(!doc||!doc.fields)return null
 const out={}
 for(const [k,v] of Object.entries(doc.fields))out[k]=decodeValue(v)
 return out
}

function docError(status,json,fallback='Database error.'){
 const msg=json?.error?.message||''
 const codeName=json?.error?.status||''
 if(status===429||codeName==='RESOURCE_EXHAUSTED'||msg.includes('Quota exceeded'))return Object.assign(Error('Firestore daily quota exceeded. Please try again after midnight Pacific.'),{status:429,code:codeName})
 if(status===403||codeName==='PERMISSION_DENIED')return Object.assign(Error('Access denied.'),{status:403,code:codeName})
 if(status===409||codeName==='ALREADY_EXISTS'||codeName==='ABORTED'||codeName==='FAILED_PRECONDITION')return Object.assign(Error(fallback),{status:409,code:codeName})
 if(status===404||codeName==='NOT_FOUND')return Object.assign(Error('Not found.'),{status:404,code:codeName})
 return Object.assign(Error(fallback),{status:status||503,code:codeName})
}

export function createFirestoreClient({projectId,databaseId='(default)',getServiceToken}){
 const dbPath=`projects/${projectId}/databases/${databaseId}`
 const root=`https://firestore.googleapis.com/v1/${dbPath}/documents`
 const docName=path=>`${dbPath}/documents/${path}`

 async function authHeaders(bearerOverride){
  const token=bearerOverride??(getServiceToken?await getServiceToken():null)
  const h={'Content-Type':'application/json'}
  if(token)h.Authorization='Bearer '+token
  return h
 }

 async function getDoc(path,bearer){
  const r=await fetch(`${root}/${path}`,{headers:await authHeaders(bearer)})
  if(r.status===404)return {exists:false,data:null,status:404}
  const json=await r.json().catch(()=>({}))
  if(!r.ok)throw docError(r.status,json,'Unable to load record.')
  return {exists:true,data:decodeDoc(json),name:json.name,updateTime:json.updateTime,status:200}
 }

 async function runQuery(structuredQuery,bearer,parentPath=''){
  const url=parentPath?`${root}/${parentPath}:runQuery`:`${root}:runQuery`
  const r=await fetch(url,{method:'POST',headers:await authHeaders(bearer),body:JSON.stringify({structuredQuery})})
  const json=await r.json().catch(()=>[])
  if(!r.ok){
   const errObj=Array.isArray(json)?json[0]:json
   throw docError(r.status,errObj,'Unable to load records.')
  }
  return (Array.isArray(json)?json:[]).filter(row=>row.document).map(row=>({
   id:row.document.name.split('/').pop(),
   data:decodeDoc(row.document)
  }))
 }

 async function commit(writes,bearer){
  const r=await fetch(`${root}:commit`,{method:'POST',headers:await authHeaders(bearer),body:JSON.stringify({writes})})
  const json=await r.json().catch(()=>({}))
  if(!r.ok)throw docError(r.status,json,'Conflict while saving. Please retry.')
  return json
 }

 async function deleteDoc(path,bearer){
  const r=await fetch(`${root}/${path}`,{method:'DELETE',headers:await authHeaders(bearer)})
  if(r.status===404)return
  if(!r.ok){
   const json=await r.json().catch(()=>({}))
   throw docError(r.status,json,'Unable to delete record.')
  }
 }

 async function createDoc(path,data,serverTimeFields=[],bearer){
  const writes=[{
   update:{name:docName(path),fields:encodeFields(data)},
   updateTransforms:serverTimeFields.map(fieldPath=>({fieldPath,...REQUEST_TIME_VALUE})),
   currentDocument:{exists:false}
  }]
  return commit(writes,bearer)
 }

 return {docName,getDoc,runQuery,commit,deleteDoc,createDoc}
}

export async function handleQuorumApi(b,{store,authenticate,extraCreators=[],ip,device,challenge,now=Date.now}){
 valid(b&&typeof b==='object','Invalid request.')
 const {action,id}=b

 const allowedList=new Set([PRIMARY_ADMIN,...extraCreators.map(x=>x.trim().toLowerCase()).filter(Boolean)])

 async function requireDirector(){
  const user=await authenticate()
  const email=user.email.toLowerCase()
  const isPrimary=email===PRIMARY_ADMIN
  if(isPrimary||allowedList.has(email))return {...user,email,isPrimary,role:isPrimary?'primary_admin':'director'}
  const dKey=await sha256Hex(email.trim().toLowerCase())
  const doc=await store.getDoc(`directors/${dKey}`,user.token)
  if(doc.exists&&doc.data?.email===email)return {...user,email,isPrimary:false,role:'director'}
  throw Object.assign(Error(`Signed in as ${email}, which is not authorized to manage polls.`),{status:403})
 }

 async function requirePrimaryAdmin(){
  const user=await requireDirector()
  valid(user.isPrimary,'Only the primary administrator can manage directors or delete polls.',403)
  return user
 }

 // Authenticated session metadata & role check
 if(action==='session'){
  const user=await requireDirector()
  return {email:user.email,uid:user.uid,role:user.role,isPrimary:user.isPrimary,primaryAdmin:PRIMARY_ADMIN}
 }

 // Authorized director management (Primary Administrator only)
 if(action==='directors.list'){
  const user=await requirePrimaryAdmin()
  const rows=await store.runQuery({
   from:[{collectionId:'directors'}],
   where:{fieldFilter:{field:{fieldPath:'email'},op:'GREATER_THAN',value:{stringValue:''}}},
   limit:200
  },user.token)
  const items=rows
   .map(r=>({id:r.id,email:r.data.email,name:r.data.name||'',createdAt:r.data.createdAt||null}))
   .sort((a,b)=>a.email.localeCompare(b.email))
  return {primaryAdmin:PRIMARY_ADMIN,envCreators:[...allowedList].filter(e=>e!==PRIMARY_ADMIN),items}
 }

 if(action==='directors.add'){
  const user=await requirePrimaryAdmin()
  valid(isEmail(b.email),'Enter a valid Google email address.')
  const email=b.email.trim().toLowerCase()
  valid(email!==PRIMARY_ADMIN,'rebirth.worshippers@gmail.com is already the primary administrator.',400)
  const name=typeof b.name==='string'?b.name.trim().slice(0,120):''
  const dKey=await sha256Hex(email)
  const existing=await store.getDoc(`directors/${dKey}`,user.token)
  valid(!existing.exists,'That director is already authorized.',409)
  await store.createDoc(`directors/${dKey}`,{email,name,addedBy:user.uid},['createdAt'],user.token)
  return {ok:true,director:{id:dKey,email,name}}
 }

 if(action==='directors.remove'){
  const user=await requirePrimaryAdmin()
  valid(isEmail(b.email),'Enter a valid email address.')
  const email=b.email.trim().toLowerCase()
  valid(email!==PRIMARY_ADMIN,'The primary administrator cannot be removed.',400)
  const dKey=await sha256Hex(email)
  await store.deleteDoc(`directors/${dKey}`,user.token)
  return {ok:true}
 }

 // Poll Archive
 if(action==='history'){
  const user=await requireDirector()
  const rows=await store.runQuery({
   from:[{collectionId:'polls'}],
   where:{fieldFilter:{field:{fieldPath:'ownerId'},op:'GREATER_THAN',value:{stringValue:''}}},
   limit:100
  },user.token)
  const items=rows.map(({id:pid,data:p})=>({
   id:pid,
   title:p.title,
   end:p.end,
   closed:Boolean(p.closed)||now()>=p.end,
   category:p.category||'Miscellaneous',
   sensitive:Boolean(p.sensitive),
   mine:p.ownerId===user.uid
  })).sort((a,b)=>b.end-a.end)
  return {items,role:user.role,isPrimary:user.isPrimary}
 }

 // Create Poll (atomic write across polls, pollStatus, pollConfigs, tallies, pinAttempts)
 if(action==='create'){
  const user=await requireDirector()
  const spec=validateCreatePayload(b)
  const key=random()
  const pin=code()
  const pinSalt=random()
  const end=now()+spec.hours*3600000
  const pinHash=await hashPin(key,pin,pinSalt)
  const publicQuestions=spec.questions.map(({name,options})=>({name,options}))
  const targets=spec.questions.map(q=>q.target)
  const quotas=spec.questions.map(q=>q.quota)
  const counts={}
  spec.questions.forEach((q,i)=>{
   const qMap={}
   q.options.forEach((_,j)=>{qMap['o'+j]=0})
   counts['q'+i]=qMap
  })

  await store.commit([
   {
    update:{
     name:store.docName(`polls/${key}`),
     fields:encodeFields({
      id:key,
      title:spec.title,
      ownerId:user.uid,
      category:spec.category,
      sensitive:spec.sensitive,
      policy:spec.policy,
      end,
      closed:false,
      questionCount:publicQuestions.length,
      questions:publicQuestions
     })
    },
    updateTransforms:[{fieldPath:'createdAt',...REQUEST_TIME_VALUE},{fieldPath:'updatedAt',...REQUEST_TIME_VALUE}],
    currentDocument:{exists:false}
   },
   {
    update:{
     name:store.docName(`pollStatus/${key}`),
     fields:encodeFields({id:key,ownerId:user.uid,end,closed:false})
    },
    updateTransforms:[{fieldPath:'createdAt',...REQUEST_TIME_VALUE},{fieldPath:'updatedAt',...REQUEST_TIME_VALUE}],
    currentDocument:{exists:false}
   },
   {
    update:{
     name:store.docName(`pollConfigs/${key}`),
     fields:encodeFields({pollId:key,ownerId:user.uid,category:spec.category,sensitive:spec.sensitive,targets,quotas,pinSalt,pinHash})
    },
    updateTransforms:[{fieldPath:'createdAt',...REQUEST_TIME_VALUE},{fieldPath:'updatedAt',...REQUEST_TIME_VALUE}],
    currentDocument:{exists:false}
   },
   {
    update:{
     name:store.docName(`tallies/${key}`),
     fields:encodeFields({pollId:key,ownerId:user.uid,total:0,counts})
    },
    updateTransforms:[{fieldPath:'updatedAt',...REQUEST_TIME_VALUE}],
    currentDocument:{exists:false}
   },
   {
    update:{
     name:store.docName(`pinAttempts/${key}`),
     fields:encodeFields({pollId:key,ownerId:user.uid,attempts:[]})
    },
    updateTransforms:[{fieldPath:'updatedAt',...REQUEST_TIME_VALUE}],
    currentDocument:{exists:false}
   }
  ],user.token)

  return {id:key,pin,end}
 }

 valid(isPollId(id),'Invalid poll link.',404)

 // Delete Poll (Primary Admin retention cleanup)
 if(action==='delete'){
  const user=await requirePrimaryAdmin()
  const guardRows=await store.runQuery({
   from:[{collectionId:'entries'}],
   where:{fieldFilter:{field:{fieldPath:'pollId'},op:'EQUAL',value:{stringValue:id}}},
   limit:500
  },user.token,`guards/${id}`).catch(()=>[])
  for(const g of guardRows){
   await store.deleteDoc(`guards/${id}/entries/${g.id}`,user.token)
  }
  await Promise.all([
   store.deleteDoc(`pinAttempts/${id}`,user.token),
   store.deleteDoc(`tallies/${id}`,user.token),
   store.deleteDoc(`pollConfigs/${id}`,user.token),
   store.deleteDoc(`pollStatus/${id}`,user.token),
   store.deleteDoc(`polls/${id}`,user.token)
  ])
  return {ok:true}
 }

 // Anonymous Ballot View (no title/questions/counts returned once closed)
 if(action==='view'){
  const statusDoc=await store.getDoc(`pollStatus/${id}`)
  valid(statusDoc.exists,'Poll not found.',404)
  const st=statusDoc.data
  const current=now()
  if(st.closed||current>=st.end)return {closed:true}
  const pollDoc=await store.getDoc(`polls/${id}`).catch(e=>{
   if(e.status===403)return {exists:false,closed:true}
   throw e
  })
  if(pollDoc.closed)return {closed:true}
  valid(pollDoc.exists,'Poll not found.',404)
  const p=pollDoc.data
  if(p.closed||current>=p.end)return {closed:true}
  return {closed:false,end:p.end,now:current,title:p.title,policy:p.policy,questions:p.questions}
 }

 // Anonymous Ballot Submission (atomic duplicate guards + aggregate increment)
 if(action==='cast'){
  await challenge()
  const statusDoc=await store.getDoc(`pollStatus/${id}`)
  valid(statusDoc.exists,'Poll not found.',404)
  const st=statusDoc.data
  const current=now()
  valid(!st.closed&&current<st.end,'Voting has closed.',409)
  const pollDoc=await store.getDoc(`polls/${id}`).catch(e=>{
   if(e.status===403)throw Object.assign(Error('Voting has closed.'),{status:409})
   throw e
  })
  valid(pollDoc.exists,'Poll not found.',404)
  const p=pollDoc.data
  valid(!p.closed&&current<p.end,'Voting has closed.',409)
  valid(Array.isArray(b.answers)&&b.answers.length===p.questions.length,'Choose one answer for each question.')

  const fieldTransforms=[{fieldPath:'total',increment:{integerValue:'1'}},{fieldPath:'updatedAt',...REQUEST_TIME_VALUE}]
  p.questions.forEach((q,i)=>{
   const n=b.answers[i]
   valid(Number.isInteger(n)&&n>=0&&n<q.options.length,'Choose one answer for each question.')
   fieldTransforms.push({fieldPath:`counts.q${i}.o${n}`,increment:{integerValue:'1'}})
  })

  const writes=[]
  if(p.policy!=='repeat'){
   valid(device,'Enable cookies and reopen the link.')
   const devDigest=await guardDigest(id,'device',device)
   writes.push({
    update:{name:store.docName(`guards/${id}/entries/${devDigest}`),fields:encodeFields({pollId:id,kind:'device'})},
    updateTransforms:[{fieldPath:'createdAt',...REQUEST_TIME_VALUE}],
    currentDocument:{exists:false}
   })
   if(p.policy==='strict'){
    valid(ip,'Unable to verify your network.',403)
    const ipDigest=await guardDigest(id,'ip',ip)
    writes.push({
     update:{name:store.docName(`guards/${id}/entries/${ipDigest}`),fields:encodeFields({pollId:id,kind:'ip'})},
     updateTransforms:[{fieldPath:'createdAt',...REQUEST_TIME_VALUE}],
     currentDocument:{exists:false}
    })
   }
  }
  writes.push({
   update:{name:store.docName(`tallies/${id}`),fields:{}},
   updateMask:{fieldPaths:[]},
   updateTransforms:fieldTransforms,
   currentDocument:{exists:true}
  })

  try{
   await store.commit(writes)
  }catch(e){
   if(e.code==='ALREADY_EXISTS'||e.status===409){
    if(p.policy!=='repeat')throw Object.assign(Error('A ballot was already received from this browser or network.'),{status:409})
    throw Object.assign(Error('Unable to record ballot. Voting may have closed or reached capacity.'),{status:409})
   }
   if(e.status===403)throw Object.assign(Error('Voting has closed or poll capacity was reached.'),{status:409})
   throw e
  }
  return {ok:true}
 }

 // Authenticated Director Actions: summary, details, close
 if(!['summary','details','close'].includes(action))valid(false)
 const user=await requireDirector()
 const [pollDoc,statusDoc,configDoc]=await Promise.all([
  store.getDoc(`polls/${id}`,user.token),
  store.getDoc(`pollStatus/${id}`,user.token),
  store.getDoc(`pollConfigs/${id}`,user.token)
 ])
 valid(pollDoc.exists&&statusDoc.exists&&configDoc.exists,'Poll not found.',404)
 const p=pollDoc.data,st=statusDoc.data,cfg=configDoc.data
 const current=now()
 const closed=Boolean(st.closed)||current>=st.end
 const adminMeta={end:st.end,now:current,closed,sensitive:Boolean(cfg.sensitive),title:p.title,category:cfg.category,mine:p.ownerId===user.uid,isPrimary:user.isPrimary}

 function formatResults(tally,includeCounts){
  const total=tally.total||0
  const questions=p.questions.map((q,i)=>{
   const qMap=tally.counts?.['q'+i]||{}
   const counts=q.options.map((_,j)=>Number(qMap['o'+j]||0))
   const target=cfg.targets[i]
   const quota=cfg.quotas[i]
   const result=outcomeFromCounts(counts,target,quota,total)
   return includeCounts
    ?{name:q.name,target:q.options[target],quota,result,counts,options:q.options}
    :{name:q.name,target:q.options[target],quota,result}
  })
  return includeCounts?{...adminMeta,total,questions}:{...adminMeta,questions}
 }

 if(action==='summary'){
  if(!closed)return adminMeta
  if(cfg.sensitive)return {closed:true,sensitive:true,mine:adminMeta.mine,isPrimary:adminMeta.isPrimary}
  const tallyDoc=await store.getDoc(`tallies/${id}`,user.token)
  valid(tallyDoc.exists,'Results unavailable.',404)
  return formatResults(tallyDoc.data,false)
 }

 async function checkPinWithLockout(pin){
  valid(typeof pin==='string'&&/^\d{4}$/.test(pin),'Enter four digits.')
  const attDoc=await store.getDoc(`pinAttempts/${id}`,user.token)
  const existingAttempts=Array.isArray(attDoc.data?.attempts)?attDoc.data.attempts:[]
  const recent=existingAttempts.filter(t=>typeof t==='number'&&t>current-900000)
  valid(recent.length<5,'Too many attempts. Try again in 15 minutes.',429)
  const expected=await hashPin(id,pin,cfg.pinSalt)
  if(expected!==cfg.pinHash){
   const next=[...recent,current].slice(-20)
   await store.commit([{
    update:{name:store.docName(`pinAttempts/${id}`),fields:encodeFields({attempts:next})},
    updateMask:{fieldPaths:['attempts']},
    updateTransforms:[{fieldPath:'updatedAt',...REQUEST_TIME_VALUE}],
    currentDocument:{exists:true}
   }],user.token)
   throw Object.assign(Error('Incorrect results code.'),{status:403})
  }
 }

 if(action==='close'){
  valid(user.uid===p.ownerId,'Only the creator can close this poll.',403)
  if(closed)return {ok:true}
  if(cfg.sensitive)await checkPinWithLockout(b.pin)
  const closeEnd=Math.min(st.end,current)
  await store.commit([
   {
    update:{name:store.docName(`polls/${id}`),fields:encodeFields({closed:true,end:closeEnd})},
    updateMask:{fieldPaths:['closed','end']},
    updateTransforms:[{fieldPath:'updatedAt',...REQUEST_TIME_VALUE}],
    currentDocument:{exists:true}
   },
   {
    update:{name:store.docName(`pollStatus/${id}`),fields:encodeFields({closed:true,end:closeEnd})},
    updateMask:{fieldPaths:['closed','end']},
    updateTransforms:[{fieldPath:'updatedAt',...REQUEST_TIME_VALUE}],
    currentDocument:{exists:true}
   }
  ],user.token)
  return {ok:true}
 }

 // action === 'details'
 valid(closed,'Results are sealed until close.',403)
 await checkPinWithLockout(b.pin)
 const tallyDoc=await store.getDoc(`tallies/${id}`,user.token)
 valid(tallyDoc.exists,'Results unavailable.',404)
 return formatResults(tallyDoc.data,true)
}
