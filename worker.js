import {SignJWT,importPKCS8,createRemoteJWKSet,jwtVerify} from 'jose'
import {PRIMARY_ADMIN} from './core.js'
import {DEFAULT_FIREBASE_CONFIG} from './firebase-config.js'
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
 async fetch(req,env={}){
  const url=new URL(req.url)
  const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}
  const send=(obj,status=200)=>Response.json(obj,{status,headers})
  if(url.pathname!=='/api')return env.ASSETS.fetch(req)
  try{
   const projectId=env.PROJECT||DEFAULT_FIREBASE_CONFIG.projectId
   const appId=env.APP_ID||DEFAULT_FIREBASE_CONFIG.appId
   const webKey=env.WEB_KEY||DEFAULT_FIREBASE_CONFIG.apiKey
   const authDomain=env.AUTH_DOMAIN||DEFAULT_FIREBASE_CONFIG.authDomain||`${projectId}.firebaseapp.com`
   const databaseId=env.DATABASE_ID||DEFAULT_FIREBASE_CONFIG.firestoreDatabaseId||'(default)'
   const siteKey=env.SITE_KEY||''
   const turnstileSecret=env.TURNSTILE_SECRET||''
   const useServiceAccount=Boolean(env.SERVICE_ACCOUNT)

   if(req.method==='GET'){
    if(!req.headers.get('cookie')?.match(/__Host-ballot=[a-f0-9]{32}\b/)){
     headers['Set-Cookie']='__Host-ballot='+crypto.randomUUID().replaceAll('-','')+'; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000'
    }
    return send({
     siteKey:siteKey&&turnstileSecret?siteKey:'',
     project:projectId,
     key:webKey,
     appId,
     authDomain,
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
   const ip=req.headers.get('CF-Connecting-IP')||String(req.headers.get('x-forwarded-for')||'').split(',')[0].trim()
   const device=req.headers.get('cookie')?.match(/(?:^|; *)__Host-ballot=([a-f0-9]{32})\b/)?.[1]||''
   const extraCreators=(env.CREATORS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean)

   // Verify Firebase Google ID token. When SERVICE_ACCOUNT is set, use IAM bearer
   // token for Firestore REST calls; otherwise forward the verified user token so
   // Firestore Security Rules enforce access directly with zero extra secrets.
   const authenticate=async()=>{
    const fail=()=>{throw Object.assign(Error('Use an authorized Google account.'),{status:403})}
    const authHeader=req.headers.get('Authorization')||''
    if(!authHeader.startsWith('Bearer '))fail()
    const idToken=authHeader.slice(7).trim()
    if(!idToken)fail()
    const {payload:p}=await jwtVerify(idToken,keys,{
     algorithms:['RS256'],
     issuer:`https://securetoken.google.com/${projectId}`,
     audience:projectId,
     requiredClaims:['exp','iat','sub']
    }).catch(fail)
    if(!p.email_verified||!p.sub||!p.email||p.firebase?.sign_in_provider!=='google.com')fail()
    return {uid:p.sub,email:p.email,token:useServiceAccount?undefined:idToken}
   }

   const challenge=async()=>{
    if(!turnstileSecret||!siteKey)return
    const r=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
     method:'POST',
     body:new URLSearchParams({secret:turnstileSecret,response:b.token||'',remoteip:ip||''})
    })
    const t=await r.json()
    if(!t.success||t.hostname!==url.hostname||t.action!=='vote'){
     throw Object.assign(Error('Complete the verification again.'),{status:403})
    }
   }

   const store=createFirestoreClient({
    projectId,
    databaseId,
    ...(useServiceAccount?{getServiceToken:()=>bearer(env)}:{})
   })

   return send(await handleQuorumApi(b,{store,authenticate,extraCreators,ip,device,challenge}))
  }catch(e){
   return send({error:e.status?e.message:'Service unavailable. Please try again.'},e.status||503)
  }
 }
}
