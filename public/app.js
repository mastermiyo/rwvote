const $=s=>document.querySelector(s),main=$('main'),nav=$('nav')
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const date=n=>new Date(n).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})
const address=id=>location.origin+'/#'+id
let config,auth,F,timer,toast,widget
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
async function request(action,data={}){
 const headers={'Content-Type':'application/json'}
 if(['create','summary','history','details','close'].includes(action)&&!config.demo){
  if(!auth?.currentUser)throw Error('Sign in with an authorized Google account.')
  headers.Authorization='Bearer '+await auth.currentUser.getIdToken()
 }
 const r=await fetch('/api',{method:'POST',headers,body:JSON.stringify({action,...data})})
 const obj=await r.json()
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
function home(){
 main.innerHTML=`<div class="hero"><div><div class="eyebrow">Private polls &nbsp; / &nbsp; One shared link</div>
 <h1>Every vote<br>counts<span style="color:var(--blue)">.</span></h1>
 <p>Open a timed poll, share one link and see where the group stands. Voters don’t need an account.</p>
 <button id="entry">${config.demo?'Open practice studio':'Organizer sign-in'} &nbsp; ↗</button>
 <p class="hint">Here to vote? Open the link your organizer shared.</p></div>
 <svg viewBox="0 0 480 510" aria-hidden="true"><rect width="480" height="510" rx="27" fill="#3038ec"/>
 <g transform="rotate(-13 240 260)">
 ${[3,2,1,0].map(i=>'<rect x="96" y="'+(85+i*21)+'" width="288" height="285" rx="30" stroke="#151938" stroke-width="4" fill="'+['#dafa68','#fff','#b4b4ff','#171b39'][i]+'"/>').join('')}
 <path d="M157 219l57 57 111-112" stroke="#151938" stroke-width="38" fill="none"/></g></svg></div>`
 bind($('#entry'),()=>login(historyPage))
}
async function login(next){
 if(!config.demo){
  if(!F){
   const base='https://www.gstatic.com/firebasejs/13.5.1/'
   const A=await import(base+'firebase-app.js')
   F=await import(base+'firebase-auth.js')
   auth=F.getAuth(A.initializeApp({projectId:config.project,appId:config.appId,apiKey:config.key,authDomain:config.project+'.firebaseapp.com'}))
   await F.setPersistence(auth,F.browserSessionPersistence)
   await auth.authStateReady()
  }
  if(!auth.currentUser)await F.signInWithPopup(auth,new F.GoogleAuthProvider().setCustomParameters({prompt:'select_account'}))
 }
 nav.innerHTML='<button class="link" id="history">Poll archive</button><button class="light" id="exit">Sign out</button>'
 bind($('#history'),historyPage)
 bind($('#exit'),async()=>{if(auth)await F.signOut(auth);location.replace('/')})
 await next()
}
async function historyPage(){
 const {items}=await request('history')
 show(`<div class="eyebrow">Organizer studio</div><div class="spread"><h1>Polls</h1><button id="new">+ New poll</button></div>
 ${items.length?items.map(p=>`<div class="archive spread"><div><h3>${esc(p.title)}</h3><small>${Date.now()>=p.end?'Closed':'Closes'} · ${date(p.end)}</small></div><button class="light" data-id="${p.id}">Open ↗</button></div>`).join(''):'<div class="panel"><h2>Your first poll</h2><p>Add one or more questions and choose how long voting stays open.</p></div>'}`)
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
  show(`<h1>Poll open.</h1><div class="panel ticket"><small>Private results code</small><div class="code">${r.pin}</div><p>Save this now. It cannot be recovered. Keep it separate from the voting link.</p></div>
  <p>Closes ${date(r.end)}</p>${share(r.id)}<button id="manage">I saved the code · Manage poll</button>`)
  sharing(r.id);bind($('#manage'),()=>summary(r.id))
 },'submit')
}
function share(id){
 return `<section class="panel"><small>Voting link</small><input aria-label="Voting link" readonly value="${esc(address(id))}"><br><div class="row"><button id="copy">Copy link</button>${navigator.share?'<button class="light" id="share">Share ↗</button>':''}<a class="link" href="/#${id}" target="_blank" rel="noopener">View ballot ↗</a></div></section>`
}
function sharing(id){
 bind($('#copy'),async()=>{await navigator.clipboard.writeText(address(id));say('Link copied')})
 if($('#share'))bind($('#share'),()=>navigator.share({title:'Vote',url:address(id)}))
}
function countdown(end,now,done){
 timer=setInterval(()=>{
  const seconds=Math.ceil((end-now-(Date.now()-start))/1000)
  if(seconds<=0){clearInterval(timer);done().catch(e=>say(e.message));return}
  $('#clock').textContent=Math.floor(seconds/3600)+'h '+Math.floor(seconds%3600/60)+'m '+seconds%60+'s remaining'
 },1000)
 const start=Date.now()
}
function totals(p){
 return p.questions.map(q=>`<section class="panel"><h2>${esc(q.name)}</h2><p>Target · ${esc(q.target)} at ${q.quota}%</p>
 <span class="status ${q.result==='Quota reached'?'good':''}">${q.result}</span>
 ${q.options?q.options.map((name,i)=>{const n=q.counts[i],pct=p.total?100*n/p.total:0;return `<div class="spread"><p>${esc(name)}</p><span>${n} / ${p.total} · ${pct.toFixed(1)}%</span></div><meter min="0" max="100" value="${pct}"></meter>`}).join(''):''}</section>`).join('')
}
async function summary(id){
 const p=await request('summary',{id})
 const code='<label>Four-digit results code<input type="password" name="pin" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required></label><br>'
 show(`<div class="eyebrow">Organizer studio</div><h1>${esc(p.title||'Poll closed')}</h1>
 ${p.closed?`<div id="results">${p.questions?totals(p):''}</div><form class="panel">${code}<button>Unlock results</button></form>`:
 `<p>Closes ${date(p.end)} · <span id="clock"></span></p>${share(id)}${p.mine?`<form class="panel">${p.sensitive?code:''}<button class="light">Close now</button></form>`:''}`}`)
 if(!p.closed){sharing(id);countdown(p.end,p.now,()=>summary(id))}
 const form=main.querySelector('form')
 if(form)bind(form,async()=>{
  const pin=form.elements.pin?.value
  if(p.closed){
   const result=await request('details',{id,pin})
   main.querySelector('h1').textContent=result.title
   $('#results').innerHTML=totals(result);form.remove()
  }else if(confirm('Close voting permanently for every question?')){
   await request('close',{id,pin});await summary(id)
  }
 },'submit')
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
 if(!config.demo){
  if(!window.turnstile)await new Promise((ok,no)=>{const s=document.createElement('script');s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';s.onload=ok;s.onerror=()=>no(Error('Verification unavailable. Reload to retry.'));document.head.append(s)})
  widget=turnstile.render('#check',{sitekey:config.siteKey,action:'vote',size:'flexible'})
 }
 const form=main.querySelector('form')
 bind(form,async()=>{
  const answers=p.questions.map((_,i)=>+form.elements['q'+i].value)
  const token=config.demo?'':turnstile.getResponse(widget)
  if(!config.demo&&!token)throw Error('Complete verification first.')
  if(!confirm('Submit every answer? Your choices cannot be changed.'))return
  try{await request('cast',{id,answers,token})}catch(e){if(widget!=null)turnstile.reset(widget);throw e}
  show(`<div class="panel"><div class="eyebrow">Recorded ✓</div><h1>Thank you.</h1><p>Your ballot was counted.</p>${p.policy==='repeat'?'<button onclick="location.reload()">Vote again</button>':''}</div>`)
 },'submit')
}
window.onhashchange=()=>location.reload()
try{
 config=await (await fetch('/api')).json()
 if(config.error)throw Error(config.error)
 $('#practice').hidden=!config.demo
 if(location.hash)await ballot(location.hash.slice(1));else home()
}catch(e){show('<h2>'+esc(e.message)+'</h2>')}
