import {SignJWT,importPKCS8,createRemoteJWKSet,jwtVerify} from 'jose'
import {PRIMARY_ADMIN} from './core.js'
import {createFirestoreClient,handleQuorumApi} from './firestore-store.js'

const keys=createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'))
let cache

async function bearer(env){
 if(cache?.until>Date.now())return cache.token
 const {client_email,private_key}=JSON.parse(env.SERVICE_ACCOUNT)
 const endpoint='https://oauth2.googleapis.com/token'
 const assertion=await new SignJWT({scope:'https://www.googleapis.com/auth/datastore'})
  .setProtectedHeader({alg:'RS256'})
  .setIssuer(client_email)
  .setAudience(endpoint)
  .setIssuedAt()
  .setExpirationTime('1h')
  .sign(await importPKCS8(private_key,'RS256'))
 const r=await fetch(endpoint,{method:'POST',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})})
 if(!r.ok)throw Error('Token exchange failed')
 const {access_token}=await r.json()
 cache={token:access_token,until:Date.now()+3300000}
 return access_token
}

export default {
 async fetch(req,env){
  const url=new URL(req.url)
  const headers={'Cache-Control':'no-store'}
  const send=(obj,status=200)=>Response.json(obj,{status,headers})
  if(url.pathname!=='/api')return env.ASSETS.fetch(req)
  try{
   if(!env.APP_ID||!env.PROJECT||!env.PEPPER||env.PEPPER.length<32||!env.SERVICE_ACCOUNT||!env.TURNSTILE_SECRET||!env.SITE_KEY||!env.WEB_KEY){
    return send({error:'Setup incomplete. Contact the poll organiser.'},503)
   }
   const databaseId=env.DATABASE_ID||'(default)'
   if(req.method==='GET'){
    if(!req.headers.get('cookie')?.match(/__Host-ballot=[a-f0-9]{32}\b/)){
     headers['Set-Cookie']='__Host-ballot='+crypto.randomUUID().replaceAll('-','')+'; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000'
    }
    return send({
     siteKey:env.SITE_KEY,
     project:env.PROJECT,
     key:env.WEB_KEY,
     appId:env.APP_ID,
     authDomain:env.AUTH_DOMAIN||`${env.PROJECT}.firebaseapp.com`,
     databaseId,
     primaryAdmin:PRIMARY_ADMIN
    })
   }
   if(req.method!=='POST'||req.headers.get('Origin')!==url.origin||!req.headers.get('Content-Type')?.startsWith('application/json')){
    return send({error:'Invalid request.'},403)
   }
   const raw=await req.text()
   if(raw.length>80000)return send({error:'Please shorten this poll.'},413)
   const b=JSON.parse(raw)
   const ip=req.headers.get('CF-Connecting-IP')
   const device=req.headers.get('cookie')?.match(/(?:^|; *)__Host-ballot=([a-f0-9]{32})\b/)?.[1]||''
   const extraCreators=(env.CREATORS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean)

   // Verify Firebase user token; use IAM service account token for Firestore REST calls.
   const authenticate=async()=>{
    const fail=()=>{throw Object.assign(Error('Use an authorized Google account.'),{status:403})}
    const authHeader=req.headers.get('Authorization')||''
    if(!authHeader.startsWith('Bearer '))fail()
    const {payload:p}=await jwtVerify(authHeader.slice(7).trim(),keys,{
     algorithms:['RS256'],
     issuer:`https://securetoken.google.com/${env.PROJECT}`,
     audience:env.PROJECT,
     requiredClaims:['exp','iat','sub']
    }).catch(fail)
    if(!p.email_verified||!p.sub||!p.email||p.firebase?.sign_in_provider!=='google.com')fail()
    return {uid:p.sub,email:p.email,token:undefined}
   }

   const challenge=async()=>{
    const r=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
     method:'POST',
     body:new URLSearchParams({secret:env.TURNSTILE_SECRET,response:b.token||'',remoteip:ip||''})
    })
    const t=await r.json()
    if(!t.success||t.hostname!==url.hostname||t.action!=='vote'){
     throw Object.assign(Error('Complete the verification again.'),{status:403})
    }
   }

   const store=createFirestoreClient({
    projectId:env.PROJECT,
    databaseId,
    getServiceToken:()=>bearer(env)
   })

   return send(await handleQuorumApi(b,{store,secret:env.PEPPER,authenticate,extraCreators,ip,device,challenge}))
  }catch(e){
   return send({error:e.status?e.message:'Service unavailable. Please try again.'},e.status||503)
  }
 }
}
