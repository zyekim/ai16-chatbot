import MarkdownIt from './markdown-it.js'

const md=new MarkdownIt({html:false, breaks:true, linkify:false})
md.validateLink=url=>/^https?:\/\//i.test(url)
md.renderer.rules.image=(tokens,i)=>md.utils.escapeHtml(tokens[i].content)
const originals=new WeakMap()

function renderAnswer(body,source){
  originals.set(body,source)
  body.classList.add('markdown')
  body.innerHTML=md.render(source)
  for(const link of body.querySelectorAll('a')){
    link.target='_blank'
    link.rel='noopener noreferrer'
  }
  for(const block of body.querySelectorAll('table,pre')){
    const wrap=el('div','',block.tagName==='PRE'?'codeblock':'tablewrap')
    block.replaceWith(wrap)
    if(block.tagName==='PRE'){
      const language=block.firstElementChild?.className.replace(/^language-/,'')||'코드'
      const bar=el('div',language,'codebar')
      bar.append(copyButton('코드 복사',()=>block.textContent))
      wrap.append(bar)
    }
    wrap.append(block)
  }
}

function copyButton(title,getSource){
  const copy=button(title,'copy',async()=>{
    try{
      await navigator.clipboard.writeText(getSource())
      copy.textContent='복사됨'
    }catch{copy.textContent='복사 실패'}
    setTimeout(()=>copy.replaceChildren(icon('copy')),1400)
  })
  return copy
}

const $ = s => document.querySelector(s)
const el = (tag, text='', cls='') => {
  const node=document.createElement(tag)
  node.textContent=text
  node.className=cls
  return node
}
const icons={
  plus:'M5 12h14M12 5v14', x:'M6 6l12 12M18 6L6 18',
  compare:'M3 5h7v14H3zM14 5h7v14h-7z',
  file:'M5 3h10l4 4v14H5zM9 11h6M9 15h5',
  menu:'M3 4h18v16H3zM9 4v16',down:'M6 9l6 6 6-6',
  cube:'M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10',
  corner:'M20 5v10H4l5-5M4 15l5 5',up:'M12 20V4M5 11l7-7 7 7',
  play:'M6 4v16l14-8z',chat:'M3 4h18v13H9l-5 4v-4H3z',
  edit:'M4 16L16 4l4 4L8 20H4zM14 6l4 4',
  screen:'M3 4h18v13H3zM12 17v4M8 21h8',code:'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  copy:'M8 8h12v13H8zM4 16V3h12', stop:'M6 6h12v12H6z'
}
function icon(name){
  const i=el('i')
  i.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[name]+'"/></svg>'
  return i
}
document.querySelectorAll('[data-i]').forEach(i=>i.replaceWith(icon(i.dataset.i)))
const cfg=await (await fetch('/api/config')).json()
const lab=location.pathname==='/compare'
const names=['GPT-6 Luna','Claude Haiku 5.5','DeepSeek V4 Flash','Mistral 5 Flash','Gemma 4 31B','GLM 5.3','Nemotron 3.5 Lightning','Gemma 4 26B']
const nameOf=id=>id ? (names[cfg.models.indexOf(id)] || id)+' · '+(id.endsWith(':free')?'무료':'유료') : '이전 모델'
const model=$('#model'), input=$('textarea'), stream=$('#stream')
cfg.models.forEach(id=>model.add(new Option(nameOf(id),id)))
$('#mock').hidden=!cfg.mock
const web=$('#web'), usage=$('#usage')
web.checked=false
if(lab) $('#experiment').insertBefore($('#search'),$('#choices').nextElementSibling)
usage.hidden=cfg.mock||!cfg.local
async function refreshUsage(){
  if(usage.hidden)return
  usage.disabled=true
  try{
    const res=await fetch('/api/usage',{cache:'no-store'})
    if(!res.ok)throw Error()
    const {used,limit}=await res.json()
    usage.textContent='사용 $'+used.toFixed(4)+' / $'+limit+' ↻'
    usage.title='키 누적 사용액 · 잔여 $'+Math.max(0,limit-used).toFixed(6)+' · 클릭하여 갱신'
  }catch{usage.textContent='사용량 조회 실패 ↻'}
  finally{usage.disabled=false}
}
usage.onclick=refreshUsage
function details(body,meta){
  if(!meta)return
  const section=el('footer')
  const status=meta.searches==null?'확인 불가':meta.searches===0?'미실행':meta.searches+'회 실행'
  section.append(el('div','웹 검색 '+(meta.enabled?'허용':'꺼짐')+' · '+status+
    (meta.cost==null?'':' · $'+meta.cost.toFixed(6))))
  for(const source of meta.sources){
    let url
    try{url=new URL(source.url)}catch{continue}
    if(!['https:','http:'].includes(url.protocol))continue
    const link=el('a','↗ '+source.title+' ('+url.hostname+')')
    link.href=url.href
    link.target='_blank'
    link.rel='noopener noreferrer'
    section.append(link)
  }
  if(meta.enabled&&!meta.sources.length)section.append(el('div','API가 제공한 출처 없음'))
  body.after(section)
}
function fitModel(){
  model.style.width=(nameOf(model.value).length*8+58)+'px'
  model.title=model.value
}
fitModel()
$('#compare').hidden=!cfg.local
$('#compare').classList.toggle('active',lab)
$('#compareTitle').hidden=!lab
for(const s of ['#picker','#toggle','#chat']) $(s).hidden=lab
$('#lab').hidden=!lab
$('#menu').onclick=()=>document.body.classList.toggle('flip')
$('#shade').onclick=()=>document.body.classList.remove('flip')
$('#version').onclick=()=>$('dialog').showModal()
$('dialog p').textContent=cfg.prompt
$('dialog button').onclick=()=>$('dialog').close()

function showFailure(body,err){
  const message=err instanceof TypeError
    ? '[LOCAL_NETWORK] 브라우저와 로컬 서버 연결에 문제가 생겼습니다. 서버 실행 상태를 확인해 주세요.'
    : err.message
  const note=el('div','','error')
  const [reason,...facts]=message.split('\n')
  note.append(el('div',reason))
  if(facts.length)note.append(el('div',facts.join(' · '),'facts'))
  if(err.partial)renderAnswer(body,err.partial)
  if(body.textContent==='작성 중…')body.textContent=''
  else if(body.textContent)note.prepend(el('b','일부만 받은 답변입니다.'))
  body.after(note)
  if(err.meta?.cost!=null||err.meta?.sources?.length||err.meta?.searches!=null)details(body,err.meta)
}

async function request(path, data, signal, append){
  const res=await fetch('/api/'+path,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(data),signal})
  if(!res.ok || !data.stream){
    const body=await res.json().catch(()=>{throw Error('서버 응답 오류 ('+res.status+'). 잠시 후 다시 시도해 주세요.')})
    if(!res.ok) throw Object.assign(Error(body.error || (res.status===422?
      '[입력 오류] 모델 선택, 메시지 길이(최대 32,000자), 대화 순서를 확인해 주세요.':
      '[HTTP '+res.status+'] 로컬 서버가 요청을 처리하지 못했습니다. 페이지를 새로고침해 주세요.')),
      {meta:body.meta,partial:body.partial})
    return body
  }
  let text='', buffer=''
  const reader=res.body.pipeThrough(new TextDecoderStream()).getReader()
  while(true){
    const {value,done}=await reader.read()
    if(done) throw Error('[LOCAL_EOF] 브라우저가 답변 완료 신호를 받기 전에 로컬 서버 연결이 닫혔습니다. Stream을 끄고 시도해 주세요.')
    const lines=(buffer+value).split('\n')
    buffer=lines.pop()
    for(const line of lines){
      let part
      try{part=JSON.parse(line)}catch{throw Error('[LOCAL_FORMAT] 로컬 서버의 스트림 데이터 형식이 올바르지 않습니다. 페이지를 새로고침해 주세요.')}
      if(part.error) throw Object.assign(Error(part.error),{meta:part.meta})
      if(part.done) return {text,meta:part.meta}
      text+=part.text
      append(text)
    }
  }
}

const key='promptly.v1.'+(cfg.mock?'mock':'live')
let sessions=JSON.parse(localStorage.getItem(key)||'[]')
let current, controller
function button(title, symbol, action){
  const b=el('button')
  b.type='button'
  b.title=title
  b.setAttribute('aria-label',title)
  b.append(icon(symbol))
  b.onclick=action
  return b
}
function save(){
  try{localStorage.setItem(key,JSON.stringify(sessions))}
  catch{alert('브라우저 저장 공간이 부족해 대화를 저장하지 못했습니다.')}
  historyList()
}
function historyList(){
  const list=$('#sessions')
  list.replaceChildren()
  if(!sessions.length) list.append(el('p','아직 대화가 없어요.'))
  for(const s of sessions){
    const item=el('div','',s===current?'active':'')
    const open=button(s.title,'chat',()=>select(s))
    open.append(el('span',s.title))
    item.append(open,button('이름 변경','edit',()=>{
      const title=prompt('대화 이름',s.title)?.trim()
      if(title){s.title=title;save()}
    }),button('삭제','x',()=>{
      if(!confirm('이 대화를 삭제할까요?'))return
      sessions=sessions.filter(a=>a!==s)
      if(current===s) select()
      save()
    }))
    list.append(item)
  }
}
const messages=$('#messages')
function bubble(role,content,modelId,meta){
  const wrap=el('article','',role)
  const body=el('div',content)
  if(role==='assistant'){
    const label=el('strong',nameOf(modelId))
    if(content!=='작성 중…')renderAnswer(body,content)
    label.append(copyButton('답변 복사',()=>originals.get(body)||''))
    wrap.append(label)
  }
  wrap.append(body)
  details(body,meta)
  messages.append(wrap)
  messages.scrollTop=messages.scrollHeight
  return body
}
function select(s){
  if(lab){location.href=s?'/?id='+s.id:'/';return}
  controller?.abort()
  busy(null)
  current=s
  web.checked=false
  if(s)model.value=cfg.models.includes(s.model)?s.model:cfg.models[0]
  fitModel()
  messages.replaceChildren()
  $('#chat').classList.toggle('empty',!s)
  input.value=''
  input.style.height=''
  s?.turns.forEach(m=>bubble(m.role,m.content,m.model,m.meta))
  historyList()
  if(matchMedia('(max-width:760px)').matches) document.body.classList.remove('flip')
  history.replaceState(null,'',s?'/?id='+s.id:'/')
}
$('#new').onclick=()=>{select();input.focus()}
model.onchange=()=>{fitModel();if(current){current.model=model.value;save()}}
stream.checked=localStorage.getItem('stream')!=='false'
stream.onchange=()=>localStorage.setItem('stream',stream.checked)
function busy(c){
  controller=c
  web.disabled=model.disabled=stream.disabled=input.disabled=!!c
  $('#send').replaceChildren(icon(c?'stop':'up'))
  $('#send').setAttribute('aria-label',c?'중지':'전송')
}
input.oninput=()=>{input.style.height='auto';input.style.height=input.scrollHeight+'px'}
input.onkeydown=e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){
    e.preventDefault()
    $('#composer').requestSubmit()
  }
}
$('#composer').onsubmit=async e=>{
  e.preventDefault()
  if(controller){controller.abort();return}
  if(!input.value.trim())return
  const user={role:'user',content:input.value.trim()}
  const id=model.value
  const s=current||{id:crypto.randomUUID(),title:user.content.slice(0,32),model:id,turns:[]}
  const c=new AbortController()
  busy(c)
  input.value=''
  input.style.height=''
  $('#chat').classList.remove('empty')
  bubble('user',user.content)
  const out=bubble('assistant','작성 중…',id)
  try{
    const turns=[...s.turns.slice(-100),user].map(({role,content})=>({role,content}))
    const answer=await request('chat',{model:id,messages:turns,stream:stream.checked,web_search:web.checked},c.signal,text=>{
      renderAnswer(out,text)
      messages.scrollTop=messages.scrollHeight
    })
    if(controller!==c)return
    renderAnswer(out,answer.text)
    details(out,answer.meta)
    s.model=id
    s.turns.push(user,{role:'assistant',content:answer.text,meta:answer.meta,model:id})
    current=s
    sessions=[s,...sessions.filter(a=>a!==s)]
    history.replaceState(null,'','/?id='+s.id)
    save()
  }catch(err){
    if(controller!==c)return
    showFailure(out,c.signal.aborted?Error('생성을 중지했습니다.'):err)
    input.value=user.content
  }finally{
    refreshUsage()
    if(controller===c){busy(null);input.focus();messages.scrollTop=messages.scrollHeight}
  }
}
for(const [symbol,title,example] of [
  ['screen','화면 개선','챗봇 화면을 좀 더 쓰기 편하게 바꾸고 싶어'],
  ['code','기능 추가','내 웹사이트에 검색 기능을 추가하고 싶어'],
  ['edit','글 다듬기','소개 글을 더 쉽고 자연스럽게 바꾸고 싶어']
]){
  const b=el('button')
  b.append(icon(symbol),el('strong',title),el('span',example))
  b.onclick=()=>{input.value=example;input.oninput();input.focus()}
  $('#ideas').append(b)
}
if(!lab) select(sessions.find(s=>s.id===new URLSearchParams(location.search).get('id')))
else {historyList();comparison()}

function comparison(){
  const form=$('#experiment'), questions=$('#questions'), run=$('#run')
  let running=false
  const inputs=()=>Array.from(questions.querySelectorAll('textarea'))
  const selected=()=>Array.from(form.querySelectorAll('#choices :checked'),c=>c.value)
  const valid=()=>inputs().map(q=>q.value.trim()).filter(Boolean)
  function count(){
    const n=valid().length, m=selected().length
    $('output').textContent='질문 '+n+'개 × 모델 '+m+'개 · 총 '+(n*m)+'건'
    run.disabled=running||!n||!m
  }
  function number(){
    inputs().forEach((q,i)=>{
      q.placeholder='질문 '+(i+1)+'을 입력하세요'
      q.setAttribute('aria-label','질문 '+(i+1))
      q.nextSibling.disabled=inputs().length===1
    })
    count()
  }
  function add(){
    const row=el('div','','row'), q=el('textarea')
    q.rows=2;q.maxLength=32000
    row.append(q,button('질문 삭제','x',()=>{row.remove();number()}))
    questions.append(row)
    number()
  }
  cfg.models.forEach((id,i)=>{
    const label=el('label'), box=el('input')
    box.type='checkbox';box.value=id;box.checked=i<4
    label.append(box,nameOf(id))
    $('#choices').append(label)
  })
  add()
  $('#add').onclick=add
  form.oninput=count
  form.onsubmit=async e=>{
    e.preventDefault()
    if(run.disabled)return
    running=true
    const models=selected(), prompts=valid()
    form.querySelectorAll('button,input,textarea').forEach(x=>x.disabled=true)
    $('#results').replaceChildren()
    const jobs=[]
    prompts.forEach((question,i)=>{
      const grid=el('div','','grid')
      $('#results').append(el('h3',(i+1)+'. '+question),grid)
      models.forEach(model=>{
        const cell=el('article'), body=el('div','대기 중…')
        const label=el('strong',nameOf(model))
        label.append(copyButton('답변 복사',()=>originals.get(body)||''))
        cell.append(label,body)
        grid.append(cell)
        jobs.push(async()=>{
          body.textContent='작성 중…'
          try{
            const answer=await request('compare',{model,question,web_search:web.checked})
            renderAnswer(body,answer.text)
            details(body,answer.meta)
          }
          catch(err){showFailure(body,err)}
        })
      })
    })
    await Promise.all(Array.from({length:4},async()=>{while(jobs.length)await jobs.shift()()}))
    refreshUsage()
    running=false
    form.querySelectorAll('button,input,textarea').forEach(x=>x.disabled=false)
    number()
  }
}

if(lab && cfg.local){
  const {setup}=await import('/local/evaluation.js?v=turns7')
  await setup({cfg,nameOf,renderAnswer,details,el,copyButton})
}
