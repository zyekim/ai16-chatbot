const $ = s => document.querySelector(s)
const model = $('#model'), input = $('textarea'), send = $('#send'), stream = $('#stream')
const chat = $('#chat'), notice = $('#notice'), area = $('#scroll')
const params = {
  temperature: ['Temperature', 0, 2, .1, .7, '낮을수록 일관된 표현을, 높을수록 다양한 표현을 선택합니다.'],
  top_k: ['Top-K', 1, 100, 1, 40, '다음 단어 조각을 고를 때 확률이 높은 후보를 몇 개까지 고려할지 정합니다.'],
  top_p: ['Top-P', .01, 1, .01, .9, '누적 확률이 이 값에 이를 때까지 가능성이 높은 후보를 모읍니다.'],
  max_tokens: ['최대 출력 토큰', 64, 8192, 64, 8192, '응답 길이의 상한입니다. 모델에 따라 추론에 쓰인 토큰도 포함됩니다.']
}
const storageKey = 'moa.local.v1'
const usagePanel = $('#usagePanel')
if (location.origin === 'http://127.0.0.1:8000') {
  fetch('/api/dev/models').then(res => { $('#devLink').hidden = !res.ok }).catch(() => {})
}
const fresh = () => ({id: crypto.randomUUID(), messages: []})
let sessions = [], current, models = [], pending
try { sessions = JSON.parse(localStorage.getItem(storageKey)) || [] } catch {}
if (!sessions.length) sessions.push(fresh())
current = sessions[0]

function save() {
  try { localStorage.setItem(storageKey, JSON.stringify(sessions)) }
  catch { $('.local').textContent = '브라우저 저장 공간을 확인하세요.' }
}

function el(tag, text, cls) {
  const node = document.createElement(tag)
  node.textContent = text
  if (cls) node.className = cls
  return node
}

function panel(id) {
  for (const side of ['left','right']) $('#'+side).classList.toggle('open', side === id)
  $('#shade').hidden = !id
}
$('#menu').onclick = () => panel('left')
$('#settings').onclick = () => panel('right')
for (const button of document.querySelectorAll('.close,#shade')) button.onclick = () => panel()
document.addEventListener('keydown', e => { if (e.key === 'Escape') panel() })

function list() {
  $('nav').replaceChildren()
  for (const session of sessions) {
    const title = session.messages[0]?.content.slice(0,36) || '새 대화'
    const row = el('div','',session === current ? 'active' : '')
    const open = el('button',title)
    open.title = title
    open.onclick = () => selectSession(session)
    const remove = el('button','×','remove')
    remove.setAttribute('aria-label',title+' 삭제')
    remove.onclick = () => {
      if (!confirm('이 대화를 삭제할까요?')) return
      sessions = sessions.filter(s => s !== session)
      if (!sessions.length) sessions.push(fresh())
      if (current === session) selectSession(sessions[0])
      else list()
      save()
    }
    row.append(open,remove)
    $('nav').append(row)
  }
}

const lengthNote = '길이 제한으로 답변이 중단됐어요. “이어서 작성해 줘”라고 요청해 보세요.'
function bubble(m) {
  const row = el('article','',m.role)
  const label = el('strong',m.model || '나')
  const body = el('div',m.content)
  if (m.role === 'assistant') renderMarkdown(body,m.content)
  row.append(label,body)
  if (m.truncated) row.append(el('small',lengthNote))
  chat.append(row)
  return {label,body}
}
function render() {
  list()
  $('#welcome').hidden = current.messages.length > 0
  chat.replaceChildren()
  current.messages.forEach(bubble)
  area.scrollTop = area.scrollHeight
}
function selectSession(session) {
  pending?.abort()
  pending = null
  current = session
  notice.textContent = input.value = ''
  panel()
  render()
  update()
}
$('#create').onclick = () => {
  sessions.unshift(fresh())
  selectSession(sessions[0])
  model.selectedIndex = 0
  update()
  save()
  input.focus()
}
for (const b of document.querySelectorAll('[data-q]')) b.onclick = () => {
  input.value = b.dataset.q
  input.focus()
  update()
}

for (const [key,[label,min,max,step,value,tip]] of Object.entries(params)) {
  const box = el('div','','param')
  const name = el('label',label)
  name.htmlFor = key
  const help = el('button','?','help')
  help.setAttribute('aria-label',label+' 도움말')
  const hint = el('span',tip,'tip')
  hint.id = key+'-tip'
  hint.role = 'tooltip'
  help.setAttribute('aria-describedby',hint.id)
  const slider = Object.assign(el('input',''),{type:'range',id:key,min,max,step,value})
  const out = el('output',value)
  slider.oninput = () => out.textContent = slider.value
  box.append(name,help,hint,out,slider)
  $('#params').append(box)
}
$('#reset').onclick = () => {
  for (const [key,p] of Object.entries(params)) $('#'+key).value = p[4]
  $('#max_tokens').value = models[model.selectedIndex]?.default_tokens ?? 8192
  update()
}
function update() {
  const item = models[model.selectedIndex]
  model.disabled = !item || !!pending
  stream.disabled = !!pending
  send.disabled = !item || !!pending || !input.value.trim()
  if (!item) return
  const tokens = $('#max_tokens')
  if (tokens.dataset.model !== item.id) {
    tokens.dataset.model = item.id
    tokens.max = item.limit
    tokens.value = item.default_tokens
  }
  $('#tier').textContent = item.paid ? '유료' : '무료'
  $('#tier').classList.toggle('paid', item.paid)
  $('#cost').textContent = item.paid ? '전송 시 크레딧 사용' : ''
  $('#support').textContent = !item.paid ? '무료 모델 중 자동으로 선택해요. 실제 모델에 따라 옵션이 다르게 적용될 수 있어요.' :
    item.options.length < 4 ? '이 모델이 지원하지 않는 옵션은 꺼져 있어요.' : '이 모델은 모든 설정을 지원해요.'
  for (const key of Object.keys(params)) {
    const range = $('#'+key)
    range.disabled = !item.options.includes(key)
    range.previousElementSibling.textContent = range.disabled ? '미지원' : range.value
  }
}
model.onchange = update
input.oninput = () => { send.disabled = !!pending || !models.length || !input.value.trim() }
input.onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault()
    $('form').requestSubmit()
  }
}
const errors = {401:'키 인증을 확인하세요.',402:'크레딧이나 키 한도를 확인하세요.',403:'모델 사용 권한을 확인하세요.',429:'요청이 많아요. 잠시 후 다시 시도하세요.',503:'서버의 API 키 설정 또는 모델 상태를 확인하세요.',504:'응답 시간이 초과됐어요.'}

$('form').onsubmit = async e => {
  e.preventDefault()
  const content = input.value.trim(), item = models[model.selectedIndex]
  if (!content || pending || !item) return
  const request = pending = new AbortController()
  const history = current.messages
  const messages = [...history,{role:'user',content}].slice(-20).map(({role,content})=>({role,content}))
  const payload = {model:item.id, stream:stream.checked, messages}
  for (const key of item.options) payload[key] = Number($('#'+key).value)
  input.value = notice.textContent = ''
  update()
  $('#welcome').hidden = true
  bubble(messages.at(-1))
  const reply = {role:'assistant',model:item.label,content:''}
  const line = bubble({...reply,content:'답변을 기다리고 있어요'})
  line.body.classList.add("waiting")
  area.scrollTop = area.scrollHeight
  let done = false
  try {
    const response = await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(payload),signal:request.signal})
    if (!response.ok) throw response.status
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    while (true) {
      const chunk = await reader.read()
      if (pending !== request) return
      if (chunk.done) break
      const rows = (buffer+chunk.value).split('\n')
      buffer = rows.pop()
      for (const row of rows) {
        const event = JSON.parse(row)
        if (event.error) throw event.error
        if (event.model) line.label.textContent = reply.model = event.model
        if (event.text) reply.content += event.text
        if (event.done) {
          done = true
          if (event.truncated) {
            reply.truncated = true
            line.body.after(el('small',lengthNote))
          }
        }
      }
      if (reply.content) {
        line.body.classList.remove("waiting")
        renderMarkdown(line.body,reply.content)
      }
      area.scrollTop = area.scrollHeight
    }
    if (!done || !reply.content.trim()) throw 502
    history.push(messages.at(-1), reply)
    save()
    list()
  } catch (err) {
    if (pending !== request) return
    const code = Number.isInteger(err) ? err : 502
    render()
    if (!input.value) input.value = content
    notice.textContent = err === 'length' ? '답변을 표시하기 전에 길이 제한에 도달했어요. 질문을 줄이거나 모델을 바꿔 보세요.' :
      code+' · '+(errors[code] || '답변을 받지 못했어요. 모델이나 설정을 확인하세요.')
  } finally {
    usagePanel.contentWindow?.postMessage('refresh-usage',location.origin)
    if (pending === request) { pending = null; update(); input.focus() }
  }
}
render()
fetch('/api/models').then(r=>r.json()).then(data=>{
  models = data
  model.replaceChildren(...models.map(m=>new Option(m.label+(m.paid?' · 유료':''),m.id)))
  model.selectedIndex = 0
  update()
}).catch(()=>{notice.textContent='모델 목록을 불러오지 못했어요. 새로고침해 주세요.'})
