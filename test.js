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
 const ctx={owner:async()=>'owner',secret:'testing',device:'dev',ip:'net',challenge:async()=>{},db,now:()=>clock}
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
