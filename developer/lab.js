const $ = id => document.getElementById(id)
const system = $('system'), model = $('model'), question = $('question'), log = $('log')
const note = $('saved-note'), notice = $('notice')
const quick = $('quick')
const prompts = new Map(JSON.parse(localStorage.getItem('lab.prompts') || '[]'))
const fresh = () => ({history: [], instruction: system.value, model: model.value})
let sessions = JSON.parse(localStorage.getItem('lab.sessions') || 'null') || [fresh()]
let current = sessions[0], draft, busy = false

function store(key, value) {
  try {
    localStorage.setItem('lab.' + key, JSON.stringify(value))
    return true
  } catch {
    note.textContent = '저장 공간이 부족하거나 브라우저 저장이 차단됐습니다.'
    return false
  }
}
function listPrompts() {
  $('saved').replaceChildren(...Array.from(prompts.keys(), name => new Option(name, name)))
  if (!prompts.size) $('saved').add(new Option('저장한 프롬프트 없음', ''))
  $('load').disabled = !prompts.size
}
$('save').onclick = () => {
  const name = $('name').value.trim()
  if (!name || !system.value.trim()) {
    note.textContent = '이름과 시스템 지시를 모두 입력하세요.'
    return
  }
  if (prompts.has(name) && !confirm('같은 이름의 프롬프트를 덮어쓸까요?')) return
  prompts.set(name, system.value)
  listPrompts()
  $('saved').value = name
  if (store('prompts', [...prompts])) note.textContent = '이 브라우저에 저장했습니다.'
}
$('load').onclick = () => {
  $('name').value = $('saved').value
  system.value = prompts.get($('saved').value)
  note.textContent = '저장한 지시를 불러왔습니다.'
  edit()
}
$('reset').onclick = () => {
  system.value = $('name').value = ''
  note.textContent = '앱 기본값으로 초기화했습니다.'
  edit()
}

function inspect(sent) {
  const data = sent ? current.last : draft
  $('draft').setAttribute('aria-pressed', !sent)
  $('sent').setAttribute('aria-pressed', sent)
  $('source').textContent = data ? data.model : sent ? '이 대화에서 확인된 전송 내역이 없습니다.' : '질문을 입력하고 미리보기를 누르세요.'
  document.querySelector('.inspect pre').textContent = data ? JSON.stringify(data.messages, null, 2) : sent ? '[]' : '미리보기는 비용이 발생하지 않습니다.'
}
$('draft').onclick = () => inspect(false)
$('sent').onclick = () => inspect(true)
function edit() {
  draft = null
  $('effort').textContent = !quick.checked ? '모델 기본 설정' :
    model.value.startsWith('deepseek/') ? '추론 끄기' : '추론 낮음'
  $('mode').textContent = system.value.trim() ? '직접 입력' : '앱 기본값'
  notice.textContent = ''
  inspect(false)
}
system.oninput = question.oninput = model.onchange = quick.onchange = $('stream').onchange = $('limit').onchange = edit

function bubble({role, content, label}) {
  const node = document.createElement('article')
  const title = document.createElement('b'), text = document.createElement('div')
  node.className = role
  title.textContent = role === 'user' ? '나' : label
  if (role === 'assistant') renderMarkdown(text,content)
  else text.textContent = content
  node.append(title, text)
  log.append(node)
  log.scrollTop = log.scrollHeight
  return text
}
function render() {
  $('sessions').replaceChildren(...sessions.map((s,i) =>
    new Option(s.history[0]?.content.slice(0,32) || '새 대화', i, false, s === current)))
  log.replaceChildren()
  if (!current.history.length) {
    const tip = document.createElement('p')
    tip.textContent = '첫 질문을 입력해 보세요.\n전송 전에 요청 내용을 확인할 수 있어요.'
    log.append(tip)
  }
  current.history.forEach(bubble)
  if (current.history.at(-1)?.role === 'assistant') {
    const more = document.createElement('button')
    more.textContent = '이어쓰기 요청 작성'
    more.onclick = () => {
      if (!question.value.trim()) {
        question.value = '방금 답변이 끝난 부분부터 앞 내용을 반복하지 말고 이어서 마무리해 줘.'
        edit()
      }
      question.focus()
    }
    log.lastElementChild.append(more)
    log.scrollTop = log.scrollHeight
  }
}
function remember() {
  current.instruction = system.value
  current.model = model.value
  store('sessions', sessions)
}
function openSession(s) {
  current = s
  system.value = s.instruction
  model.value = s.model || model.options[0].value
  question.value = $('name').value = ''
  edit()
  render()
  inspect(!!s.last)
  remember()
}
$('new').onclick = () => {
  remember()
  sessions.unshift(fresh())
  openSession(sessions[0])
}
$('sessions').onchange = () => {
  remember()
  openSession(sessions[Number($('sessions').value)])
}
$('delete').onclick = () => {
  if (!confirm('현재 대화를 삭제할까요?')) return
  sessions = sessions.filter(s => s !== current)
  if (!sessions.length) sessions.push(fresh())
  openSession(sessions[0])
}

async function receive(response, body, user) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  const reply = {role:'assistant', content:'', label:model.selectedOptions[0].text}
  log.querySelector(':scope > p')?.remove()
  log.querySelector('button')?.remove()
  bubble(user)
  const output = bubble(reply)
  let buffer = ''
  while (true) {
    const {value, done} = await reader.read()
    if (done) throw Error('응답이 중단됐습니다.')
    const lines = (buffer + value).split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      const event = JSON.parse(line)
      if (event.messages) {
        current.last = {model:body.model, messages:event.messages}
        inspect(true)
        remember()
      }
      if (event.error === 'length') {
        render()
        notice.textContent = '답변이 나오기 전에 ' + body.max_tokens + '토큰 한도에 도달했습니다. ' +
          (!body.quick ? '빠른 응답을 켜 보세요.' : body.max_tokens < 2048 ? '생성 한도를 높여 보세요.' : '다른 모델을 선택해 보세요.')
        return
      }
      if (event.error) throw Error(String(event.error))
      if (event.text) reply.content += event.text
      if (event.done) {
        current.history.push(user, reply)
        question.value = ''
        notice.textContent = event.truncated ? body.max_tokens + '토큰 한도에서 끊겼습니다. 이어쓰기 요청을 작성한 뒤 유료 전송을 눌러 주세요.' : ''
        remember()
        render()
        return
      }
    }
    if (reply.content) {
      renderMarkdown(output,reply.content)
      log.scrollTop = log.scrollHeight
    }
  }
}
function lock(value) {
  busy = value
  document.querySelectorAll('.workspace :is(button,input,select,textarea)').forEach(el => el.disabled = value)
  $('load').disabled = busy || !prompts.size
}
async function request(action) {
  if (busy || !model.value) return
  if (!question.value.trim()) return question.focus()
  const user = {role:'user', content:question.value}
  const body = {model:model.value, instruction:system.value, quick:quick.checked, stream:$('stream').checked,
    max_tokens:Number($('limit').value),
    messages:[...current.history.slice(-19), user].map(({role,content}) => ({role,content}))}
  lock(true)
  notice.textContent = action === 'chat' ? '답변을 기다리는 중…' : ''
  try {
    const res = await fetch('/api/dev/' + action, {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
    })
    if (!res.ok) throw Error(String(res.status))
    if (action === 'preview') {
      draft = {model:body.model, messages:(await res.json()).messages}
      inspect(false)
    } else {
      draft = null
      inspect(true)
      await receive(res, body, user)
    }
  } catch (error) {
    render()
    notice.textContent = /^\d{3}$/.test(error.message) ? '요청 실패 · ' + error.message : '응답을 확인할 수 없습니다.'
  } finally {
    lock(false)
  }
}
$('preview').onclick = () => request('preview')
document.querySelector('form').onsubmit = e => {
  e.preventDefault()
  request('chat')
}
lock(true)
fetch('/api/dev/models').then(res => res.json()).then(models => {
  for (const item of models) model.add(new Option(item.name, item.id))
  listPrompts()
  openSession(current)
  lock(false)
  initCompare(models)
}).catch(() => notice.textContent = '로컬 서버와 연결할 수 없습니다.')
