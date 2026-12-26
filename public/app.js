const $=s=>document.querySelector(s),main=$('main'),nav=$('nav')
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const date=n=>new Date(n).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})
const address=id=>location.origin+'/#'+id
const FB_BASE='https://www.gstatic.com/firebasejs/11.4.0/'
const AUTH_ACTIONS=new Set(['session','history','create','summary','details','close','delete','directors.list','directors.add','directors.remove'])

const OperationType={
 CREATE:'create',
 UPDATE:'update',
 DELETE:'delete',
 LIST:'list',
 GET:'get',
 WRITE:'write'
}

let config,auth,db,F,FS,session,timer,toast,widget

function handleFirestoreError(error,operationType,path){
 const errInfo={
  error:error instanceof Error?error.message:String(error),
  authInfo:{
   userId:auth?.currentUser?.uid||null,
   email:auth?.currentUser?.email||null,
   emailVerified:auth?.currentUser?.emailVerified??null,
   isAnonymous:auth?.currentUser?.isAnonymous??null,
   tenantId:auth?.currentUser?.tenantId||null,
   providerInfo:(auth?.currentUser?.providerData||[]).map(p=>({providerId:p.providerId,email:p.email}))
  },
  operationType,
  path
 }
 console.error('Firestore Error:',JSON.stringify(errInfo))
 throw new Error(JSON.stringify(errInfo))
}

function say(message){
 const n=$('#notice')
 n.textContent=message;n.hidden=false;clearTimeout(toast);toast=setTimeout(()=>n.hidden=true,5500)
}

function show(html){
 clearInterval(timer)
 if(widget!=null){window.turnstile?.remove(widget);widget=null}
 main.innerHTML='<div class="sheet">'+html+'</div>'
 scrollTo(0,0)
}

async function initFirebase(){
 if(F&&auth&&db)return
 const [A,Auth,Fs]=await Promise.all([
  import(FB_BASE+'firebase-app.js'),
  import(FB_BASE+'firebase-auth.js'),
  import(FB_BASE+'firebase-firestore.js')
 ])
 F=Auth;FS=Fs
 const app=A.getApps().length?A.getApp():A.initializeApp({
  projectId:config.project,
  appId:config.appId,
  apiKey:config.key,
  authDomain:config.authDomain||`${config.project}.firebaseapp.com`
 })
 auth=F.getAuth(app)
 // Explicitly pass firestoreDatabaseId — never assume (default).
 db=FS.getFirestore(app,config.databaseId||'(default)')
 await F.setPersistence(auth,F.browserSessionPersistence)
 await auth.authStateReady()
 testConnection()
}

async function testConnection(){
 try{
  await FS.getDocFromServer(FS.doc(db,'test','connection'))
 }catch(error){
  if(error instanceof Error&&error.message.includes('the client is offline')){
   console.error('Please check your Firebase configuration.')
  }
 }
}

async function request(action,data={}){
 const headers={'Content-Type':'application/json'}
 if(AUTH_ACTIONS.has(action)){
  if(!auth?.currentUser)throw Error('Sign in with an authorized Google account.')
  headers.Authorization='Bearer '+await auth.currentUser.getIdToken()
 }
 const r=await fetch('/api',{method:'POST',headers,body:JSON.stringify({action,...data})})
 const obj=await r.json().catch(()=>({error:'Service unavailable. Please try again.'}))
 if(!r.ok)throw Error(obj.error||'Please try again.')
 return obj
}

function bind(el,fn,event='click'){
 el.addEventListener(event,async e=>{
  e.preventDefault()
  const b=e.submitter||el
  if(b.disabled)return
  b.disabled=true
  try{await fn(e)}catch(err){say(err.message)}finally{b.disabled=false}
 })
}

function renderNav(){
 if(!session){nav.innerHTML='';return}
 nav.innerHTML=`<button class="link" id="history">Poll archive</button>${session.isPrimary?'<button class="link" id="directors">Directors</button>':''}<button class="light" id="exit">Sign out</button>`
 bind($('#history'),historyPage)
 if(session.isPrimary)bind($('#directors'),directorsPage)
 bind($('#exit'),signOutUser)
}

async function signOutUser(){
 session=null
 nav.innerHTML=''
 if(auth)await F.signOut(auth)
 home()
}

function home(){
 renderNav()
 main.innerHTML=`<div class="hero"><div><div class="eyebrow">Private polls &nbsp; / &nbsp; One shared link</div>
 <h1>Every vote<br>counts<span style="color:var(--blue)">.</span></h1>
 <p>Open a timed poll, share one link and see where the group stands. Voters don’t need an account.</p>
 <button id="entry">Organizer sign-in &nbsp; ↗</button>
 <p class="hint">Organizer sign-in must use <strong>${esc(config.primaryAdmin)}</strong> (or a director authorized by Rebirth).<br>Here to vote? Open the link your organizer shared.</p></div>
 <svg viewBox="0 0 480 510" aria-hidden="true"><rect width="480" height="510" rx="27" fill="#3038ec"/>
 <g transform="rotate(-13 240 260)">
 ${[3,2,1,0].map(i=>'<rect x="96" y="'+(85+i*21)+'" width="288" height="285" rx="30" stroke="#151938" stroke-width="4" fill="'+['#dafa68','#fff','#b4b4ff','#171b39'][i]+'"/>').join('')}
 <path d="M157 219l57 57 111-112" stroke="#151938" stroke-width="38" fill="none"/></g></svg></div>`
 bind($('#entry'),()=>login(historyPage))
}

function showUnauthorized(email,message){
 session=null
 nav.innerHTML='<button class="light" id="switch-acct">Sign out</button>'
 bind($('#switch-acct'),signOutUser)
 show(`<div class="eyebrow">Access restricted</div><h1>Not authorized</h1>
 <div class="panel"><p>${esc(message||`${email} is not authorized to sign in as an organizer.`)}</p>
 <p class="hint">Organizer sign-in requires <strong>${esc(config.primaryAdmin)}</strong> or an approved director account.</p>
 <button id="retry-login">Sign in with ${esc(config.primaryAdmin)}</button></div>`)
 bind($('#retry-login'),async()=>{
  if(auth)await F.signOut(auth)
  await login(historyPage)
 })
}

async function login(next){
 await initFirebase()
 if(!auth.currentUser){
  const provider=new F.GoogleAuthProvider()
  provider.setCustomParameters({prompt:'select_account',login_hint:config.primaryAdmin})
  await F.signInWithPopup(auth,provider)
 }
 try{
  session=await request('session')
 }catch(err){
  if(auth.currentUser){
   showUnauthorized(auth.currentUser.email,err.message)
   return
  }
  throw err
 }
 renderNav()
 await next()
}

async function directorsPage(){
 const data=await request('directors.list')
 const envList=(data.envCreators||[]).map(email=>`<div class="archive spread"><div><h3>${esc(email)}</h3><small>Configured via server allowlist</small></div><span class="status">Allowlist</span></div>`).join('')
 const rows=data.items.map(d=>`<div class="archive spread"><div><h3>${esc(d.name||d.email)}</h3><small>${esc(d.email)}</small></div><button class="light" data-remove="${esc(d.email)}">Remove</button></div>`).join('')
 show(`<div class="eyebrow">Primary administrator / Access</div><div class="spread"><h1>Directors</h1><button class="light" id="back-polls">← Poll archive</button></div>
 <div class="panel"><div class="spread"><div><small>Primary administrator</small><h3>${esc(data.primaryAdmin)}</h3></div><span class="status good">Primary</span></div>
 <p class="hint">The primary administrator can always manage polls, view the archive, authorize directors and delete expired records.</p></div>
 <form class="panel" id="add-director"><h2>Authorize a director</h2>
 <div class="cols"><label>Google email<input type="email" required name="email" maxlength="160" placeholder="director@example.com"></label>
 <label>Name (optional)<input name="name" maxlength="120" placeholder="Board member name"></label></div>
 <button>Add director</button></form>
 <section class="panel"><h2>Authorized directors</h2>
 ${envList}${rows||(envList?'':'<p class="hint">No additional directors have been added yet.</p>')}</section>`)
 bind($('#back-polls'),historyPage)
 const form=$('#add-director')
 bind(form,async()=>{
  const f=form.elements
  await request('directors.add',{email:f.email.value,name:f.name.value})
  say('Director added')
  await directorsPage()
 },'submit')
 for(const btn of main.querySelectorAll('[data-remove]')){
  let armed=false
  btn.addEventListener('click',async()=>{
   if(!armed){armed=true;btn.textContent='Confirm remove';setTimeout(()=>{armed=false;if(btn.isConnected)btn.textContent='Remove'},4000);return}
   btn.disabled=true
   try{
    await request('directors.remove',{email:btn.dataset.remove})
    say('Director removed')
    await directorsPage()
   }catch(err){say(err.message);btn.disabled=false}
  })
 }
}

async function historyPage(){
 const data=await request('history')
 const items=data.items||[]
 show(`<div class="eyebrow">Organizer studio${session?.email?' / '+esc(session.email):''}</div><div class="spread"><h1>Polls</h1><button id="new">+ New poll</button></div>
 ${items.length?items.map(p=>`<div class="archive spread"><div><h3>${esc(p.title)}</h3><small>${p.closed?'Closed':'Closes'} · ${date(p.end)} · ${esc(p.category)}${p.sensitive?' · Protected':''}</small></div><button class="light" data-id="${esc(p.id)}">Open ↗</button></div>`).join(''):'<div class="panel"><h2>Your first poll</h2><p>Add one or more questions and choose how long voting stays open.</p></div>'}`)
 bind($('#new'),builder)
 for(const el of main.querySelectorAll('[data-id]'))bind(el,()=>summary(el.dataset.id))
}

function builder(){
 show(`<div class="eyebrow">Organizer studio / Create</div><h1>New poll</h1>
 <form id="builder"><section class="panel"><label>Poll title<input required name="title" maxlength="120" placeholder="Give your ballot a name"></label>
 <div class="cols"><label>Subject<select name="type"><option>Miscellaneous</option><option>Director or board</option><option>Shared account holder</option><option>Resolution</option><option>Team selection</option><option>Event</option><option>Custom</option></select></label>
 <label>Close after (hours)<input required name="hours" type="number" min="1" max="720" value="3"></label></div>
 <label hidden id="custom">Custom subject<input name="custom" maxlength="70"></label>
 <label><input type="checkbox" name="protect">Require the PIN even for quota status and early closure</label>
 <p class="hint">Required for board, director or shared account votes. Exact totals always need the PIN.</p></section>
 <div id="questions"></div><button type="button" class="light" id="add">+ Add question</button>
 <section class="panel"><h2>Voting limits</h2>
 <label><input type="radio" name="policy" value="strict" checked>One per browser and public IP</label><p class="hint">People on the same Wi-Fi may block each other.</p>
 <label><input type="radio" name="policy" value="shared">Shared Wi-Fi · one per browser</label>
 <label><input type="radio" name="policy" value="repeat">Allow repeat submissions</label>
 <p class="hint">Links can be forwarded. Browser and IP limits reduce repeats but cannot verify a unique person.</p></section>
 <p>Opening starts the timer and locks the questions. Save the four-digit code shown on the next screen.</p><button>Open poll ↗</button></form>`)
 const form=$('#builder'),f=form.elements
 f.type.onchange=()=>{
  const forced=[1,2].includes(f.type.selectedIndex)
  f.protect.disabled=forced
  if(forced)f.protect.checked=true
  $('#custom').hidden=f.type.value!=='Custom'
  f.custom.required=!$('#custom').hidden
 }
 function add(){
  if(form.querySelectorAll('fieldset').length>=40)return say('Limit of 40 questions.')
  const el=document.createElement('fieldset')
  el.innerHTML=`<div class="spread"><small>Question</small><button class="link remove" type="button">Remove</button></div>
  <label>Question or person<input class="question" required maxlength="180"></label>
  <p class="hint">Select the circle beside the answer that must reach the quota.</p>
  <div class="options"></div><button type="button" class="link more">+ Add option</button>
  <label>Required percentage<input type="number" class="quota" required min="1" max="100" value="70"></label>`
  const group=crypto.randomUUID()
  function option(v){
   const box=el.querySelector('.options')
   if(box.children.length>=12)return say('Limit of 12 options.')
   const row=document.createElement('div');row.className='row'
   row.innerHTML=`<input type="radio" aria-label="Quota target" required name="${group}"><input required aria-label="Answer" maxlength="90"><button class="link" type="button" aria-label="Remove option">×</button>`
   row.children[1].value=v
   row.children[0].checked=!box.children.length
   row.lastChild.onclick=()=>{if(box.children.length>2)row.remove();else say('Keep at least two options.')}
   box.append(row)
  }
  $('#questions').append(el)
  option('Yes');option('No')
  el.querySelector('.more').onclick=()=>option('')
  el.querySelector('.remove').onclick=()=>{if($('#questions').children.length>1)el.remove();else say('Keep at least one question.')}
 }
 $('#add').onclick=add;add()
 bind(form,async()=>{
  const questions=[...form.querySelectorAll('fieldset')].map(el=>{
   const rows=[...el.querySelector('.options').children]
   return {name:el.querySelector('.question').value,options:rows.map(r=>r.children[1].value),target:rows.findIndex(r=>r.firstChild.checked),quota:+el.querySelector('.quota').value}
  })
  const data=Object.fromEntries(new FormData(form))
  const r=await request('create',{...data,questions,hours:+data.hours,protect:f.protect.checked})
  show(`<h1>Poll open.</h1><div class="panel ticket"><small>Private results code</small><div class="code">${esc(r.pin)}</div><p>Save this now. It cannot be recovered. Keep it separate from the voting link.</p></div>
  <p>Closes ${date(r.end)}</p>${share(r.id)}<button id="manage">I saved the code · Manage poll</button>`)
  sharing(r.id);bind($('#manage'),()=>summary(r.id))
 },'submit')
}

function share(id){
 return `<section class="panel"><small>Voting link</small><input aria-label="Voting link" readonly value="${esc(address(id))}"><br><div class="row"><button type="button" id="copy">Copy link</button>${navigator.share?'<button type="button" class="light" id="share">Share ↗</button>':''}<a class="link" href="/#${esc(id)}" target="_blank" rel="noopener">View ballot ↗</a></div></section>`
}

function sharing(id){
 bind($('#copy'),async()=>{await navigator.clipboard.writeText(address(id));say('Link copied')})
 if($('#share'))bind($('#share'),()=>navigator.share({title:'Vote by Rebirth',url:address(id)}))
}

function countdown(end,now,done){
 const start=Date.now()
 timer=setInterval(()=>{
  const clock=$('#clock')
  if(!clock){clearInterval(timer);return}
  const seconds=Math.ceil((end-now-(Date.now()-start))/1000)
  if(seconds<=0){clearInterval(timer);done().catch(e=>say(e.message));return}
  clock.textContent=Math.floor(seconds/3600)+'h '+Math.floor(seconds%3600/60)+'m '+seconds%60+'s remaining'
 },1000)
}

function totals(p){
 return p.questions.map(q=>`<section class="panel"><h2>${esc(q.name)}</h2><p>Target · ${esc(q.target)} at ${q.quota}%</p>
 <span class="status ${q.result==='Quota reached'?'good':''}">${esc(q.result)}</span>
 ${q.options?q.options.map((name,i)=>{const n=q.counts[i],pct=p.total?100*n/p.total:0;return `<div class="spread"><p>${esc(name)}</p><span>${n} / ${p.total} · ${pct.toFixed(1)}%</span></div><meter min="0" max="100" value="${pct}"></meter>`}).join(''):''}</section>`).join('')
}

async function summary(id){
 const p=await request('summary',{id})
 const code='<label>Four-digit results code<input type="password" name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required></label><br>'
 const delBtn=p.isPrimary?'<section class="panel spread"><div><small>Retention cleanup</small><p class="hint">Permanently remove this poll and all aggregate records from Firestore.</p></div><button type="button" class="light danger" id="del-poll">Delete poll</button></section>':''
 show(`<div class="eyebrow">Organizer studio${p.category?' / '+esc(p.category):''}</div><h1>${esc(p.title||'Poll closed')}</h1>
 ${p.closed?`<div id="results">${p.questions?totals(p):''}</div><form class="panel">${code}<button>Unlock results</button></form>`:
 `<p>Closes ${date(p.end)} · <span id="clock"></span></p>${share(id)}${p.mine?`<form class="panel">${p.sensitive?code:''}<button class="light">Close now</button></form>`:''}`}${delBtn}`)
 if(!p.closed){sharing(id);countdown(p.end,p.now,()=>summary(id))}
 const form=main.querySelector('form')
 if(form){
  let armedClose=false
  bind(form,async()=>{
   const pin=form.elements.pin?.value
   if(p.closed){
    const result=await request('details',{id,pin})
    main.querySelector('h1').textContent=result.title
    $('#results').innerHTML=totals(result);form.remove()
   }else{
    const btn=form.querySelector('button')
    if(!armedClose){
     armedClose=true
     btn.textContent='Confirm permanent close'
     setTimeout(()=>{armedClose=false;if(btn.isConnected)btn.textContent='Close now'},5000)
     return
    }
    await request('close',{id,pin})
    say('Poll closed')
    await summary(id)
   }
  },'submit')
 }
 const del=$('#del-poll')
 if(del){
  let armedDel=false
  del.addEventListener('click',async()=>{
   if(!armedDel){
    armedDel=true
    del.textContent='Confirm delete'
    setTimeout(()=>{armedDel=false;if(del.isConnected)del.textContent='Delete poll'},5000)
    return
   }
   del.disabled=true
   try{
    await request('delete',{id})
    say('Poll deleted')
    await historyPage()
   }catch(err){say(err.message);del.disabled=false}
  })
 }
}

async function ballot(id){
 const p=await request('view',{id})
 if(p.closed){
  show('<div class="panel"><h1>Poll closed</h1><button id="unlock">Organizer sign-in</button></div>')
  bind($('#unlock'),()=>login(()=>summary(id)));return
 }
 show(`<div class="eyebrow">Open ballot / <span id="clock">Closes ${date(p.end)}</span></div>
 <h1>${esc(p.title)}</h1><p>Choose one answer per question. No name or sign-in required. We store totals only.</p>
 <p class="hint">${p.policy==='strict'?'This poll checks your browser and public IP using poll-specific codes. One response per network.':p.policy==='shared'?'One submission per browser.':'Repeat submissions allowed.'}</p>
 <form>${p.questions.map((q,i)=>`<fieldset><small>Question ${i+1} of ${p.questions.length}</small><h2>${esc(q.name)}</h2>${q.options.map((v,j)=>`<label class="pick"><input type="radio" required name="q${i}" value="${j}">${esc(v)}</label>`).join('')}</fieldset>`).join('')}
 <div id="check"></div><button>Submit ballot ↗</button></form>`)
 countdown(p.end,p.now,()=>ballot(id))
 if(config.siteKey){
  if(!window.turnstile)await new Promise((ok,no)=>{const s=document.createElement('script');s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';s.onload=ok;s.onerror=()=>no(Error('Verification unavailable. Reload to retry.'));document.head.append(s)})
  widget=window.turnstile.render('#check',{sitekey:config.siteKey,action:'vote',size:'flexible'})
 }
 const form=main.querySelector('form')
 let armedSubmit=false
 bind(form,async()=>{
  const answers=p.questions.map((_,i)=>+form.elements['q'+i].value)
  const token=config.siteKey?window.turnstile.getResponse(widget):''
  if(config.siteKey&&!token)throw Error('Complete verification first.')
  const btn=form.querySelector('button')
  if(!armedSubmit){
   armedSubmit=true
   btn.textContent='Confirm submission ↗'
   setTimeout(()=>{armedSubmit=false;if(btn.isConnected)btn.textContent='Submit ballot ↗'},5000)
   return
  }
  try{await request('cast',{id,answers,token})}catch(e){if(widget!=null)window.turnstile?.reset(widget);armedSubmit=false;btn.textContent='Submit ballot ↗';throw e}
  show(`<div class="panel"><div class="eyebrow">Recorded ✓</div><h1>Thank you.</h1><p>Your ballot was counted.</p>${p.policy==='repeat'?'<button onclick="location.reload()">Vote again</button>':''}</div>`)
 },'submit')
}

window.onhashchange=()=>location.reload()
window.handleFirestoreError=handleFirestoreError
window.OperationType=OperationType

try{
 config=await (await fetch('/api')).json()
 if(config.error)throw Error(config.error)
 await initFirebase()
 if(location.hash)await ballot(location.hash.slice(1))
 else if(auth?.currentUser){
  try{session=await request('session')}
  catch(err){showUnauthorized(auth.currentUser.email,err.message);throw null}
  renderNav()
  await historyPage()
 }else home()
}catch(e){if(e)show('<h2>'+esc(e.message)+'</h2>')}
