import {SignJWT,importPKCS8,createRemoteJWKSet,jwtVerify} from 'jose'
import {api} from './core.js'
const keys=createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'))
let cache
async function bearer(env){
 if(cache?.until>Date.now())return cache.token
 const {client_email,private_key}=JSON.parse(env.SERVICE_ACCOUNT)
 const endpoint='https://oauth2.googleapis.com/token'
 const assertion=await new SignJWT({scope:'https://www.googleapis.com/auth/datastore'})
 .setProtectedHeader({alg:'RS256'}).setIssuer(client_email).setAudience(endpoint).setIssuedAt().setExpirationTime('1h')
 .sign(await importPKCS8(private_key,'RS256'))
 const r=await fetch(endpoint,{method:'POST',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})})
 if(!r.ok)throw Error()
 const {access_token}=await r.json()
 cache={token:access_token,until:Date.now()+3300000}
 return access_token
}
function store(env){
 const base='https://firestore.googleapis.com/v1/projects/'+env.PROJECT+'/databases/(default)/documents'
 async function call(path,opts={}){
  const r=await fetch(base+path,{...opts,headers:{Authorization:'Bearer '+await bearer(env),'Content-Type':'application/json'}})
  if(r.status===404&&opts.method===undefined)return null
  const json=await r.json()
  if(['FAILED_PRECONDITION','ALREADY_EXISTS','ABORTED'].includes(json.error?.status)&&opts.method==='PATCH')return false
  if(!r.ok)throw Error()
  return json
 }
 return {
  async get(id){
   const d=await call('/polls/'+id)
   return d&&{version:d.updateTime,data:JSON.parse(d.fields.body.stringValue)}
  },
  async put(id,p,v){
   const condition=v?'updateTime='+encodeURIComponent(v):'exists=false'
   const fields={owner:{stringValue:p.owner},body:{stringValue:JSON.stringify(p)},title:{stringValue:p.title},end:{integerValue:String(p.end)}}
   return !!await call('/polls/'+id+'?currentDocument.'+condition,{method:'PATCH',body:JSON.stringify({fields})})
  },
  async list(uid){
   if(!uid)throw Error()
   const structuredQuery={from:[{collectionId:'polls'}],select:{fields:[{fieldPath:'title'},{fieldPath:'end'}]}}
   const rows=await call(':runQuery',{method:'POST',body:JSON.stringify({structuredQuery})})
   return rows.filter(x=>x.document).map(({document:d})=>({id:d.name.split('/').pop(),title:d.fields.title.stringValue,end:Number(d.fields.end.integerValue)}))
  }
 }
}
export default {async fetch(req,env){
 const url=new URL(req.url)
 const headers={'Cache-Control':'no-store'}
 const send=(obj,status=200)=>Response.json(obj,{status,headers})
 if(url.pathname!='/api')return env.ASSETS.fetch(req)
 try{
  if(!env.APP_ID||!env.PROJECT||!env.PEPPER||env.PEPPER.length<32||!env.SERVICE_ACCOUNT||!env.TURNSTILE_SECRET||!env.SITE_KEY||!env.CREATORS||!env.WEB_KEY)return send({error:'Setup incomplete. Contact the poll organiser.'},503)
  if(req.method==='GET'){
   if(!req.headers.get('cookie')?.match(/__Host-ballot=[a-f0-9]{32}\b/))headers['Set-Cookie']='__Host-ballot='+crypto.randomUUID().replaceAll('-','')+'; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000'
   return send({siteKey:env.SITE_KEY,project:env.PROJECT,key:env.WEB_KEY,appId:env.APP_ID})
  }
  if(req.method!=='POST'||req.headers.get('Origin')!==url.origin||!req.headers.get('Content-Type')?.startsWith('application/json'))return send({error:'Invalid request.'},403)
  const raw=await req.text()
  if(raw.length>80000)return send({error:'Please shorten this poll.'},413)
  const b=JSON.parse(raw),ip=req.headers.get('CF-Connecting-IP')
  const owner=async()=>{
   const fail=()=>{throw Object.assign(Error('Use an authorized Google account.'),{status:403})}
   const {payload:p}=await jwtVerify((req.headers.get('Authorization')||'').slice(7),keys,{algorithms:['RS256'],issuer:'https://securetoken.google.com/'+env.PROJECT,audience:env.PROJECT,requiredClaims:['exp','iat','sub']}).catch(fail)
   if(!p.email_verified||!p.sub||p.firebase?.sign_in_provider!=='google.com'||!env.CREATORS.split(',').map(x=>x.trim().toLowerCase()).includes(p.email?.toLowerCase()))fail()
   return p.sub
  }
  const challenge=async()=>{
   const r=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body:new URLSearchParams({secret:env.TURNSTILE_SECRET,response:b.token||'',remoteip:ip||''})})
   const t=await r.json()
   if(!t.success||t.hostname!==url.hostname||t.action!=='vote')throw Object.assign(Error('Complete the verification again.'),{status:403})
  }
  return send(await api(b,{db:store(env),secret:env.PEPPER,owner,ip,device:req.headers.get('cookie')?.match(/(?:^|; *)__Host-ballot=([a-f0-9]{32})\b/)?.[1],challenge}))
 }catch(e){return send({error:e.status?e.message:'Service unavailable. Please try again.'},e.status||503)}
}}
