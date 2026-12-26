import {test} from 'node:test'
import assert from 'node:assert/strict'
import {api} from './core.js'
const data={title:'Test',action:'create',type:'Miscellaneous',policy:'strict',hours:3,questions:[
 {name:'A',options:['Yes','No'],target:0,quota:70},
 {name:'B',options:['Yes','No'],target:1,quota:70}]}
async function setup(options={}){
 let current=null,clock=0
 const db={
  async get(){return structuredClone(current)},
  async put(id,p,v){if((current?.version??null)!==v)return false;current={data:structuredClone(p),version:(v||0)+1};return true},
  async list(){return [current.data]}
 }
 const ctx={owner:async()=>'owner',device:'dev',ip:'net',challenge:async()=>{},db,now:()=>clock}
 const {id,pin}=await api({...data,...options},ctx)
 const run=(action,extras={},context={})=>api({action,id,...extras},{...ctx,...context})
 const vote=(i=0,answers=[0,0])=>run('cast',{answers},{ip:'ip'+i,device:'d'+i})
 return {run,vote,pin,end:()=>clock=3*3600000,raw:()=>current.data}
}
test('Threshold and target are per question. Anonymous readers see no results.',async()=>{
 const {vote,end,run,pin}=await setup()
 for(let i=0;i<10;i++)await vote(i,[+(i>=7),+(i<6)])
 await assert.rejects(run('details',{pin}),/sealed/)
 end()
 assert.deepEqual(await run('view'),{closed:true})
 const q=(await run('summary')).questions
 assert.deepEqual(q.map(x=>x.result),['Quota reached','Quota unreached'])
 assert(!q[0].counts)
 assert.equal((await run('details',{pin})).total,10)
 await assert.rejects(vote(11),/closed/)
})
test('Simultaneous duplicates count once. Network and browser protections work independently.',async()=>{
 const {vote,run,raw}=await setup()
 const jobs=await Promise.allSettled([vote(),vote()])
 assert.equal(jobs.filter(x=>x.status==='fulfilled').length,1)
 for(const change of [{ip:'ip0'},{device:'d0'}])await assert.rejects(run('cast',{answers:[0,1]},change),/already/)
 assert.equal(raw().total,1)
 assert(!JSON.stringify(raw()).includes('ip0'))
})
test('Shared Wi-Fi and explicit repeat modes',async()=>{
 const a=await setup({policy:'shared'})
 await a.vote();await a.run('cast',{answers:[0,0]},{device:'new',ip:'ip0'})
 await assert.rejects(a.vote(),/already/)
 const b=await setup({policy:'repeat'});await b.vote();await b.vote();assert.equal(b.raw().total,2)
})
test('Sensitive subjects force PIN on both status and early close',async()=>{
 for(const options of [{type:'Director or board'},{type:'Shared account holder'},{type:'Custom',custom:'Private',protect:true}]){
  const {run,pin}=await setup(options)
  await assert.rejects(run('close'),/digits/)
  await run('close',{pin})
  assert.deepEqual(await run('summary'),{closed:true,sensitive:true})
  assert.equal((await run('details',{pin})).questions[0].result,'Quota unreached')
 }
})
test('Access controls and PIN lockout',async()=>{
 const {run,pin,end}=await setup()
 await assert.rejects(run('close',{}, {owner:async()=>'other'}),/creator/)
 end()
 for(const action of ['details','summary','history'])await assert.rejects(run(action,{pin},{owner:async()=>{throw Error('unauthorized')}}),/unauthorized/)
 for(let i=0;i<5;i++)await assert.rejects(run('details',{pin:pin==='1111'?'2222':'1111'}),/Incorrect/)
 await assert.rejects(run('details',{pin}),/15 minutes/)
})
test('Reject malformed input and failed verification without counting',async()=>{
 const {run,raw}=await setup()
 await assert.rejects(run('cast',{answers:[0,0]},{challenge:async()=>{throw Error('blocked')}}))
 await assert.rejects(run('cast',{answers:[1,90]}))
 await assert.rejects(setup({hours:0}))
 assert.equal(raw().total,0)
})

import {handleQuorumApi,decodeDoc,encodeFields} from './firestore-store.js'
import {PRIMARY_ADMIN} from './core.js'

function makeMockFirestoreStore(){
 const docs=new Map()
 const getField=(obj,path)=>{
  const parts=path.split('.')
  let cur=obj
  for(const p of parts){if(cur==null||typeof cur!=='object')return undefined;cur=cur[p]}
  return cur
 }
 const setField=(obj,path,val)=>{
  const parts=path.split('.')
  let cur=obj
  for(let i=0;i<parts.length-1;i++){
   if(!cur[parts[i]]||typeof cur[parts[i]]!=='object')cur[parts[i]]={}
   cur=cur[parts[i]]
  }
  cur[parts.at(-1)]=val
 }
 const rel=name=>name.includes('/documents/')?name.split('/documents/')[1]:name
 return {
  docs,
  docName:path=>`projects/test/databases/db/documents/${path}`,
  async getDoc(path){
   const d=docs.get(path)
   return d?{exists:true,data:structuredClone(d)}:{exists:false,data:null,status:404}
  },
  async runQuery(q,bearer,parentPath=''){
   const col=q.from[0].collectionId
   const prefix=parentPath?`${parentPath}/${col}/`:`${col}/`
   return [...docs.entries()]
    .filter(([k])=>k.startsWith(prefix)&&!k.slice(prefix.length).includes('/'))
    .map(([k,v])=>({id:k.slice(prefix.length),data:structuredClone(v)}))
  },
  async createDoc(path,data,serverTimeFields=[]){
   if(docs.has(path))throw Object.assign(Error('Exists'),{status:409,code:'ALREADY_EXISTS'})
   const decoded=decodeDoc({fields:encodeFields(data)})
   for(const f of serverTimeFields)decoded[f]=new Date().toISOString()
   docs.set(path,decoded)
  },
  async deleteDoc(path){docs.delete(path)},
  async commit(writes){
   // Check preconditions atomically before mutating
   for(const w of writes){
    const target=rel(w.update.name)
    if(w.currentDocument?.exists===false&&docs.has(target))throw Object.assign(Error('ALREADY_EXISTS'),{status:409,code:'ALREADY_EXISTS'})
    if(w.currentDocument?.exists===true&&!docs.has(target))throw Object.assign(Error('NOT_FOUND'),{status:404,code:'NOT_FOUND'})
   }
   for(const w of writes){
    const target=rel(w.update.name)
    const incoming=decodeDoc({fields:w.update.fields||{}})||{}
    let base=docs.has(target)?structuredClone(docs.get(target)):{}
    if(w.updateMask){
     for(const fp of w.updateMask.fieldPaths)setField(base,fp,getField(incoming,fp))
    }else{
     base=incoming
    }
    for(const t of w.updateTransforms||[]){
     if(t.setToServerValue==='REQUEST_TIME')setField(base,t.fieldPath,new Date().toISOString())
     if(t.increment){
      const cur=Number(getField(base,t.fieldPath)||0)
      setField(base,t.fieldPath,cur+Number(t.increment.integerValue||0))
     }
    }
    docs.set(target,base)
   }
  }
 }
}

function makeCtx(store,{user=null,clockRef={t:1000},extraCreators=[],ip='1.2.3.4',device='d1',challenge=async()=>{}}={}){
 return {
  store,
  extraCreators,
  ip,
  device,
  challenge,
  now:()=>clockRef.t,
  authenticate:async()=>{if(!user)throw Object.assign(Error('Unauthenticated'),{status:403});return user}
 }
}

test('Primary admin rebirth.worshippers@gmail.com can manage directors; unauthorized accounts are rejected',async()=>{
 const store=makeMockFirestoreStore()
 const primary={uid:'uid-admin',email:PRIMARY_ADMIN,token:'tok'}
 const director={uid:'uid-dir',email:'director@rebirthworship.org',token:'tok2'}
 const stranger={uid:'uid-str',email:'outsider@example.com',token:'tok3'}

 const s=await handleQuorumApi({action:'session'},makeCtx(store,{user:primary}))
 assert.equal(s.isPrimary,true)
 assert.equal(s.email,PRIMARY_ADMIN)

 await assert.rejects(handleQuorumApi({action:'session'},makeCtx(store,{user:stranger})),/not authorized/)
 await assert.rejects(handleQuorumApi({action:'directors.add',email:director.email},makeCtx(store,{user:stranger})),/not authorized/)

 await handleQuorumApi({action:'directors.add',email:'Director@RebirthWorship.org',name:'Board Member'},makeCtx(store,{user:primary}))
 const list=await handleQuorumApi({action:'directors.list'},makeCtx(store,{user:primary}))
 assert.equal(list.items.length,1)
 assert.equal(list.items[0].email,'director@rebirthworship.org')

 const ds=await handleQuorumApi({action:'session'},makeCtx(store,{user:director}))
 assert.equal(ds.isPrimary,false)
 assert.equal(ds.role,'director')

 await assert.rejects(handleQuorumApi({action:'directors.list'},makeCtx(store,{user:director})),/primary administrator/)
 await assert.rejects(handleQuorumApi({action:'directors.remove',email:PRIMARY_ADMIN},makeCtx(store,{user:primary})),/cannot be removed/)

 await handleQuorumApi({action:'directors.remove',email:director.email},makeCtx(store,{user:primary}))
 await assert.rejects(handleQuorumApi({action:'session'},makeCtx(store,{user:director})),/not authorized/)
})

test('Firestore atomic poll lifecycle, duplicate safeguards, protected director votes, PIN lockout, and deletion',async()=>{
 const store=makeMockFirestoreStore()
 const clockRef={t:100000}
 const primary={uid:'uid-admin',email:PRIMARY_ADMIN,token:'tok'}
 const director={uid:'uid-dir',email:'board@rebirthworship.org',token:'tok2'}
 await handleQuorumApi({action:'directors.add',email:director.email,name:'Board'},makeCtx(store,{user:primary,clockRef}))

 // Create a protected director vote
 const created=await handleQuorumApi({
  action:'create',
  title:'Board Appointment',
  type:'Director or board',
  policy:'strict',
  hours:2,
  questions:[{name:'Approve nominee?',options:['Yes','No'],target:0,quota:70}]
 },makeCtx(store,{user:primary,clockRef}))
 assert.match(created.id,/^[a-f0-9]{32}$/)
 assert.match(created.pin,/^\d{4}$/)

 // All 5 docs exist atomically with per-poll salt and zero JSON.stringify blobs or raw IPs
 assert.equal(store.docs.has(`polls/${created.id}`),true)
 assert.equal(store.docs.has(`pollStatus/${created.id}`),true)
 assert.equal(store.docs.has(`pollConfigs/${created.id}`),true)
 assert.match(store.docs.get(`pollConfigs/${created.id}`).pinSalt,/^[a-f0-9]{32}$/)
 assert.equal(store.docs.has(`tallies/${created.id}`),true)
 assert.equal(store.docs.has(`pinAttempts/${created.id}`),true)

 // Anonymous view reveals only ballot questions (no target, quota, counts, pinHash)
 const view=await handleQuorumApi({action:'view',id:created.id},makeCtx(store,{clockRef}))
 assert.equal(view.closed,false)
 assert.equal(view.title,'Board Appointment')
 assert.equal(view.questions[0].target,undefined)
 assert.equal(view.questions[0].quota,undefined)

 // First vote succeeds; simultaneous duplicate fails atomically
 const cast1=handleQuorumApi({action:'cast',id:created.id,answers:[0]},makeCtx(store,{clockRef,ip:'10.0.0.1',device:'devA'}))
 const castDup=handleQuorumApi({action:'cast',id:created.id,answers:[0]},makeCtx(store,{clockRef,ip:'10.0.0.1',device:'devA'}))
 const settled=await Promise.allSettled([cast1,castDup])
 assert.equal(settled.filter(x=>x.status==='fulfilled').length,1)
 assert.equal(store.docs.get(`tallies/${created.id}`).total,1)

 // Same IP different cookie rejected in strict mode; same cookie different IP rejected
 await assert.rejects(handleQuorumApi({action:'cast',id:created.id,answers:[1]},makeCtx(store,{clockRef,ip:'10.0.0.1',device:'devB'})),/already received/)
 await assert.rejects(handleQuorumApi({action:'cast',id:created.id,answers:[1]},makeCtx(store,{clockRef,ip:'10.0.0.2',device:'devA'})),/already received/)

 // Second distinct voter counts
 await handleQuorumApi({action:'cast',id:created.id,answers:[1]},makeCtx(store,{clockRef,ip:'10.0.0.2',device:'devB'}))
 assert.equal(store.docs.get(`tallies/${created.id}`).total,2)
 assert.equal(JSON.stringify([...store.docs.entries()]).includes('10.0.0.1'),false)

 // Results sealed before close
 await assert.rejects(handleQuorumApi({action:'details',id:created.id,pin:created.pin},makeCtx(store,{user:primary,clockRef})),/sealed/)

 // Non-creator cannot close early
 await assert.rejects(handleQuorumApi({action:'close',id:created.id,pin:created.pin},makeCtx(store,{user:director,clockRef})),/creator/)

 // Protected early close requires PIN
 await assert.rejects(handleQuorumApi({action:'close',id:created.id},makeCtx(store,{user:primary,clockRef})),/four digits/)
 await handleQuorumApi({action:'close',id:created.id,pin:created.pin},makeCtx(store,{user:primary,clockRef}))

 // After close: public view and protected summary conceal title and counts
 assert.deepEqual(await handleQuorumApi({action:'view',id:created.id},makeCtx(store,{clockRef})),{closed:true})
 const pSum=await handleQuorumApi({action:'summary',id:created.id},makeCtx(store,{user:director,clockRef}))
 assert.equal(pSum.closed,true)
 assert.equal(pSum.sensitive,true)
 assert.equal(pSum.questions,undefined)

 // Unlocking with right PIN reveals totals (1 Yes, 1 No -> 50% < 70% quota)
 const unlocked=await handleQuorumApi({action:'details',id:created.id,pin:created.pin},makeCtx(store,{user:director,clockRef}))
 assert.equal(unlocked.total,2)
 assert.deepEqual(unlocked.questions[0].counts,[1,1])
 assert.equal(unlocked.questions[0].result,'Quota unreached')

 // PIN lockout after 5 wrong guesses
 const wrongPin=created.pin==='0000'?'1111':'0000'
 for(let i=0;i<5;i++){
  await assert.rejects(handleQuorumApi({action:'details',id:created.id,pin:wrongPin},makeCtx(store,{user:director,clockRef})),/Incorrect/)
 }
 await assert.rejects(handleQuorumApi({action:'details',id:created.id,pin:created.pin},makeCtx(store,{user:director,clockRef})),/15 minutes/)

 // Director cannot delete poll; primary admin can delete cleanly
 await assert.rejects(handleQuorumApi({action:'delete',id:created.id},makeCtx(store,{user:director,clockRef})),/primary administrator/)
 await handleQuorumApi({action:'delete',id:created.id},makeCtx(store,{user:primary,clockRef}))
 assert.equal(store.docs.has(`polls/${created.id}`),false)
 assert.equal(store.docs.has(`tallies/${created.id}`),false)
 assert.equal(store.docs.has(`pollConfigs/${created.id}`),false)
 assert.equal(store.docs.has(`pollStatus/${created.id}`),false)
 assert.equal(store.docs.has(`pinAttempts/${created.id}`),false)
})

test('Firestore shared Wi-Fi and repeat voting modes work with atomic tallies',async()=>{
 const store=makeMockFirestoreStore()
 const clockRef={t:1000}
 const primary={uid:'uid-admin',email:PRIMARY_ADMIN,token:'tok'}

 const shared=await handleQuorumApi({
  action:'create',title:'Shared Wi-Fi',type:'Event',policy:'shared',hours:1,
  questions:[{name:'Attending?',options:['Yes','No'],target:0,quota:50}]
 },makeCtx(store,{user:primary,clockRef}))
 await handleQuorumApi({action:'cast',id:shared.id,answers:[0]},makeCtx(store,{clockRef,ip:'1.1.1.1',device:'a'}))
 await handleQuorumApi({action:'cast',id:shared.id,answers:[0]},makeCtx(store,{clockRef,ip:'1.1.1.1',device:'b'}))
 await assert.rejects(handleQuorumApi({action:'cast',id:shared.id,answers:[0]},makeCtx(store,{clockRef,ip:'2.2.2.2',device:'a'})),/already received/)
 assert.equal(store.docs.get(`tallies/${shared.id}`).total,2)

 const repeat=await handleQuorumApi({
  action:'create',title:'Repeat Poll',type:'Miscellaneous',policy:'repeat',hours:1,
  questions:[{name:'Idea?',options:['A','B'],target:0,quota:50}]
 },makeCtx(store,{user:primary,clockRef}))
 await handleQuorumApi({action:'cast',id:repeat.id,answers:[0]},makeCtx(store,{clockRef,ip:'1.1.1.1',device:'a'}))
 await handleQuorumApi({action:'cast',id:repeat.id,answers:[1]},makeCtx(store,{clockRef,ip:'1.1.1.1',device:'a'}))
 assert.equal(store.docs.get(`tallies/${repeat.id}`).total,2)
})
