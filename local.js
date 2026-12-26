import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {randomBytes} from 'node:crypto'
import {createRemoteJWKSet,jwtVerify} from 'jose'
import {PRIMARY_ADMIN} from './core.js'
import {createFirestoreClient,handleQuorumApi} from './firestore-store.js'

const firebaseConfig=JSON.parse(await readFile(new URL('./firebase-applet-config.json',import.meta.url),'utf8'))
const PROJECT_ID=process.env.PROJECT||firebaseConfig.projectId
const APP_ID=process.env.APP_ID||firebaseConfig.appId
const WEB_KEY=process.env.WEB_KEY||firebaseConfig.apiKey
const AUTH_DOMAIN=process.env.AUTH_DOMAIN||firebaseConfig.authDomain||`${PROJECT_ID}.firebaseapp.com`
const DATABASE_ID=process.env.DATABASE_ID||firebaseConfig.firestoreDatabaseId||'(default)'
const SITE_KEY=process.env.SITE_KEY||''
const TURNSTILE_SECRET=process.env.TURNSTILE_SECRET||''
const EXTRA_CREATORS=(process.env.CREATORS||'').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean)

// Use configured PEPPER; fall back to an ephemeral runtime secret only if unset locally.
const PEPPER=process.env.PEPPER||randomBytes(32).toString('hex')
if(!process.env.PEPPER){
 console.warn('[Quorum] PEPPER is not set in environment; generated a temporary runtime secret. Set PEPPER in Secrets/env so four-digit results codes persist across server restarts.')
}

const jwks=createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'))
const store=createFirestoreClient({projectId:PROJECT_ID,databaseId:DATABASE_ID})

const staticTypes={
 '/':'text/html',
 '/app.js':'text/javascript',
 '/style.css':'text/css',
 '/firebase-applet-config.json':'application/json'
}

createServer(async(req,res)=>{
 const path=(req.url||'/').split('?')[0]
 const secure=String(req.headers['x-forwarded-proto']||'').includes('https')
 res.setHeader('Cache-Control','no-store')
 res.setHeader('Referrer-Policy','no-referrer')
 res.setHeader('X-Content-Type-Options','nosniff')
 try{
  if(path==='/api'){
   res.setHeader('Content-Type','application/json; charset=utf-8')
   if(req.method==='GET'){
    if(!req.headers.cookie?.match(/(?:^|; *)ballot_id=[a-f0-9]{32}\b/)){
     const id=crypto.randomUUID().replaceAll('-','')
     const attrs=secure?'HttpOnly; Secure; SameSite=None; Partitioned; Path=/; Max-Age=31536000':'HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000'
     res.setHeader('Set-Cookie',`ballot_id=${id}; ${attrs}`)
    }
    return res.end(JSON.stringify({
     project:PROJECT_ID,
     key:WEB_KEY,
     appId:APP_ID,
     authDomain:AUTH_DOMAIN,
     databaseId:DATABASE_ID,
     siteKey:SITE_KEY,
     primaryAdmin:PRIMARY_ADMIN
    }))
   }
   if(req.method!=='POST'){res.writeHead(405);return res.end(JSON.stringify({error:'Method not allowed.'}))}
   const ct=String(req.headers['content-type']||'')
   if(!ct.startsWith('application/json')){res.writeHead(403);return res.end(JSON.stringify({error:'Invalid request.'}))}
   const expectedHost=String(req.headers['x-forwarded-host']||req.headers.host||'')
   const origin=req.headers.origin
   if(origin&&expectedHost){
    try{
     if(new URL(origin).host!==expectedHost){res.writeHead(403);return res.end(JSON.stringify({error:'Invalid origin.'}))}
    }catch{res.writeHead(403);return res.end(JSON.stringify({error:'Invalid origin.'}))}
   }
   let raw=''
   for await(const part of req){
    raw+=part
    if(raw.length>80000){res.writeHead(413);return res.end(JSON.stringify({error:'Please shorten this poll.'}))}
   }
   const body=JSON.parse(raw)
   const ip=String(req.headers['cf-connecting-ip']||req.headers['x-forwarded-for']||'').split(',')[0].trim()||req.socket.remoteAddress
   const device=req.headers.cookie?.match(/(?:^|; *)ballot_id=([a-f0-9]{32})\b/)?.[1]||''

   const authenticate=async()=>{
    const fail=()=>{throw Object.assign(Error('Use an authorized Google account.'),{status:403})}
    const authHeader=String(req.headers.authorization||'')
    if(!authHeader.startsWith('Bearer '))fail()
    const token=authHeader.slice(7).trim()
    if(!token)fail()
    const {payload:p}=await jwtVerify(token,jwks,{
     algorithms:['RS256'],
     issuer:`https://securetoken.google.com/${PROJECT_ID}`,
     audience:PROJECT_ID,
     requiredClaims:['exp','iat','sub']
    }).catch(fail)
    if(!p.email_verified||!p.sub||!p.email||p.firebase?.sign_in_provider!=='google.com')fail()
    return {uid:p.sub,email:p.email,token}
   }

   const challenge=async()=>{
    if(!TURNSTILE_SECRET||!SITE_KEY)return
    const r=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
     method:'POST',
     body:new URLSearchParams({secret:TURNSTILE_SECRET,response:body.token||'',remoteip:ip||''})
    })
    const t=await r.json()
    const host=expectedHost.split(':')[0]
    if(!t.success||(host&&t.hostname!==host)||t.action!=='vote'){
     throw Object.assign(Error('Complete the verification again.'),{status:403})
    }
   }

   const result=await handleQuorumApi(body,{store,secret:PEPPER,authenticate,extraCreators:EXTRA_CREATORS,ip,device,challenge})
   return res.end(JSON.stringify(result))
  }

  const type=staticTypes[path]
  if(!type){res.writeHead(404);return res.end('Not found')}
  res.setHeader('Content-Type',type+'; charset=utf-8')
  const filePath=path==='/firebase-applet-config.json'?'./firebase-applet-config.json':'./public'+(path==='/'?'/index.html':path)
  res.end(await readFile(new URL(filePath,import.meta.url)))
 }catch(e){
  const status=e.status||(e instanceof SyntaxError?400:500)
  res.setHeader('Content-Type','application/json; charset=utf-8')
  res.writeHead(status)
  res.end(JSON.stringify({error:e.status?e.message:(e instanceof SyntaxError?'Invalid JSON request.':'Service unavailable. Please try again.')}))
 }
}).listen(Number(process.env.PORT)||3000,'0.0.0.0',()=>{
 console.log(`Quorum server listening on http://0.0.0.0:${Number(process.env.PORT)||3000} (Firestore DB: ${DATABASE_ID})`)
})
