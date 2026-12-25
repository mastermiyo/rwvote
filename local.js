import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {api} from './core.js'
const records=new Map()
const db={
 async get(id){return structuredClone(records.get(id))},
 async put(id,data,v){
  if((records.get(id)?.version??null)!==v)return false
  records.set(id,{data:structuredClone(data),version:(v||0)+1});return true
 },
 async list(uid){return [...records.values()].map(x=>x.data).filter(x=>x.owner===uid)}
}
createServer(async(req,res)=>{
 try{
  const path=req.url.split('?')[0]
  if(path==='/api'){
   res.setHeader('Content-Type','application/json')
   if(req.method==='GET'){
    if(!req.headers.cookie?.includes('voteDev='))res.setHeader('Set-Cookie','voteDev='+crypto.randomUUID()+'; HttpOnly; SameSite=Strict; Path=/')
    return res.end('{"demo":true}')
   }
   let raw='';for await(const part of req)raw+=part
   const result=await api(JSON.parse(raw),{db,owner:async()=>'local',secret:'temporary',device:req.headers.cookie?.match(/voteDev=([^;]+)/)?.[1],ip:req.socket.remoteAddress,challenge:async()=>{}})
   return res.end(JSON.stringify(result))
  }
  const type={'/':'text/html','/app.js':'text/javascript','/style.css':'text/css'}[path]
  if(!type){res.writeHead(404);return res.end()}
  res.setHeader('Content-Type',type+'; charset=utf-8')
  res.end(await readFile('public'+(path==='/'?'/index.html':path)))
 }catch(e){res.writeHead(e.status||500);res.end(JSON.stringify({error:e.message}))}
}).listen(4173,'127.0.0.1',()=>console.log('Practice only http://127.0.0.1:4173'))
