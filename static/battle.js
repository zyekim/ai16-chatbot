const $ = s => document.querySelector(s)
const question = $('textarea'), run = $('#run'), stopButton = $('#stop')
const choices = $('#choices'), cards = $('#cards'), statusLine = $('#status')
const palette = ['#3671dc','#228064','#8b4bce','#364156','#b95632','#3756c9','#a46612']
const suggestions = [
  '개발자들이 야근 후 찾는 심야 라면집 이름을 세 개 추천해 줘. 이름만 한 줄에 하나씩 써 줘.',
  "나는 배를 먹었다. 이 문장에서 '배'를 영어로 한 단어로 번역해 줘.",
  'JavaScript에서 async와 await의 역할을 초보자가 이해할 수 있게 짧은 코드 예시로 설명해 줘.',
  '민수는 지수보다 먼저 도착했고 지수는 유나보다 늦게 도착했어. 누가 1등인지 알 수 있을까? 이유도 알려 줘.'
]
const failures = {401:'인증 실패',402:'크레딧 또는 한도 부족',403:'모델 접근 제한',404:'모델을 찾지 못했어요',429:'요청이 많아요. 잠시 후 다시 시도하세요.',503:'서비스 또는 키 설정 확인',504:'응답 시간 초과',length:'토큰 한도 내에서 본문이 생성되지 않았어요.'}
let models = [], results = [], controller
const selected = () => models.filter(m => m.input.checked)
function element(tag, text, cls) {
  const node = document.createElement(tag)
  node.textContent = text
  if (cls) node.className = cls
  return node
}
function icon(m) {
  const mark = element('span',m.label[0],'icon')
  mark.style.setProperty('--tone',m.color)
  return mark
}
function update() {
  const group = selected()
  const paid = group.filter(m=>m.paid).length
  $('#count').textContent = group.length+' / 4'
  for (const m of models) m.input.disabled = !!controller || (!m.input.checked && group.length >= 4)
  $('#cost').textContent = group.length < 2 ? '비교할 모델을 두 개 이상 선택하세요.' :
    paid ? '유료 모델 '+paid+'개 포함 · 시작하면 공유 크레딧이 차감될 수 있어요.' : '무료 모델만 선택했어요. 유료 모델로 자동 전환되지 않아요.'
  $('#cost').classList.toggle('paid',!!paid)
  run.disabled = !!controller || !question.value.trim() || group.length < 2
  run.hidden = !!controller
  stopButton.hidden = !controller
  for (const control of document.querySelectorAll('textarea,select,.suggest button,#demo')) control.disabled = !!controller
  if (!results.length) {
    statusLine.textContent = '시작 전'
    cards.replaceChildren()
    for (const m of group) createCard(m,'대기')
  }
}
const formatTime = ms => ms == null ? '—' : (ms/1000).toFixed(2)+'초'
const number = n => n == null ? '—' : n.toLocaleString('ko-KR')
function createCard(m,state) {
  const card = element('article','')
  const title = element('div','','model')
  const badge = element('small',state)
  title.append(icon(m),element('span',m.label),badge)
  const stats = element('div','','stats')
  const values = ['첫 응답','완료 시간','총 토큰'].map(label=>{
    const part = element('span',label), value = element('b','—')
    part.append(value)
    stats.append(part)
    return value
  })
  const detail = element('small','입력 —  ·  출력 —')
  stats.append(detail)
  const answer = element('div','','answer')
  const error = element('div','','error')
  const id = element('div',m.id,'id')
  card.append(title,stats,answer,error,id)
  cards.append(card)
  return {m,badge,values,detail,answer,error,id,usage:{}}
}
function paint(r) {
  const u = r.usage
  r.total = u.total_tokens ?? (u.prompt_tokens!=null && u.completion_tokens!=null ? u.prompt_tokens+u.completion_tokens : null)
  r.values[0].textContent = formatTime(r.first)
  r.values[1].textContent = formatTime(r.elapsed)
  r.values[2].textContent = number(r.total)
  r.detail.textContent = '입력 '+number(u.prompt_tokens)+'  ·  출력 '+number(u.completion_tokens)
}
function score() {
  const box = $('#score')
  box.replaceChildren()
  for (const [field,label,format] of [['elapsed','완료 시간',formatTime],['total','총 토큰',number]]) {
    const ready = results.filter(r=>r[field]!=null && r.elapsed!=null)
    if (ready.length < 2) continue
    const max = Math.max(1,...ready.map(r=>r[field]))
    const column = element('div','')
    column.append(element('strong',label))
    for (const r of ready) {
      const row = element('div','','metric')
      row.style.setProperty('--tone',r.m.color)
      row.title = r.m.label
      const track = element('i',''), bar = element('span','')
      bar.style.width = 100*r[field]/max+'%'
      track.append(bar)
      row.append(element('b',r.m.label.split(/[- ]/)[0]),track,element('span',format(r[field])))
      column.append(row)
    }
    box.append(column)
  }
}
function start(group, text) {
  $('#prompt').textContent = text
  cards.replaceChildren()
  $('#score').replaceChildren()
  results = group.map(m=>createCard(m,'요청 중'))
}
async function compete(r, text, limit, signal) {
  const t = performance.now()
  let done = false, truncated = false, content = ''
  try {
    const response = await fetch('/api/battle',{method:'POST',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model:r.m.id,question:text,max_tokens:limit})})
    if (!response.ok) throw response.status
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      const lines = (buffer+chunk.value).split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        const event = JSON.parse(line)
        if (event.error) throw event.error
        if (event.model) r.id.textContent = event.model
        if (event.text) {
          if (r.first == null) {
            r.first = performance.now()-t
            r.badge.textContent = '답변 중'
            paint(r)
          }
          content += event.text
        }
        if (event.usage) { Object.assign(r.usage,event.usage); paint(r) }
        if (event.done) { done = true; truncated = event.truncated }
      }
      if (content) renderMarkdown(r.answer,content)
    }
    if (!done || !content.trim()) throw 502
    r.elapsed = performance.now()-t
    r.badge.textContent = truncated ? '길이 제한' : '완료'
    if (truncated) r.error.textContent = '출력 한도에 도달해 답변이 잘렸어요.'
  } catch (err) {
    r.badge.textContent = signal.aborted ? '중단' : '실패'
    if (!signal.aborted) r.error.textContent = failures[err] || '응답을 받지 못했어요. 다른 모델을 선택해 보세요.'
  }
  paint(r)
  score()
}
$('form').onsubmit = async e => {
  e.preventDefault()
  const group = selected(), text = question.value.trim(), limit = Number($('select').value)
  if (controller || !text || group.length<2 || group.length>4) return
  const paid = group.filter(m=>m.paid)
  if (paid.length && !confirm(paid.map(m=>m.label).join(', ')+'에 각각 한 번씩 유료 요청을 보냅니다. 모델당 최대 '+limit+'토큰이며 공유 예산을 사용합니다. 진행할까요?')) return
  controller = new AbortController()
  start(group,text)
  update()
  statusLine.textContent = '동시 비교 중'
  await Promise.all(results.map(r=>compete(r,text,limit,controller.signal)))
  const complete = results.filter(r=>r.elapsed!=null).length
  statusLine.textContent = (controller.signal.aborted ? '중단 · ' : '')+complete+' / '+group.length+' 응답'
  controller = null
  update()
}
stopButton.onclick = () => controller?.abort()
question.oninput = update
choices.onchange = update
document.querySelectorAll('.suggest button').forEach((button,i)=>{
  button.onclick = () => { question.value = suggestions[i]; update(); question.focus() }
})
$('#demo').onclick = () => {
  if (controller) return
  const group = ['예시 A','예시 B'].map((label,i)=>({label:'AB'[i]+' · '+label,id:'가상 예시 · 실제 모델 측정값 아님',color:palette[i]}))
  start(group,suggestions[0])
  statusLine.textContent = '데모 · 가상 데이터'
  results.forEach((r,i)=>{
    r.first = [380,620][i]
    r.elapsed = [1760,2540][i]
    r.usage = {prompt_tokens:58,completion_tokens:[32,24][i]}
    r.answer.textContent = ['퇴근 후 한 그릇\n면치기 커밋\n야근 끝, 라면 시작','면접 말고 면식\n야간 빌드\n라면.exe'][i]
    r.badge.textContent = '예시'
    paint(r)
  })
  score()
  $('#prompt').scrollIntoView({block:'nearest'})
}
async function init() {
  const response = await fetch('/api/battle/models')
  if (!response.ok) throw Error()
  const data = await response.json()
  models = data.map((m,i)=>{
    if (!i || data[i-1].paid!==m.paid) choices.append(element('h3',m.paid?'유료 · 공유 크레딧 사용':'무료'))
    const label = element('label','','choice')
    const input = document.createElement('input')
    input.type='checkbox'
    input.checked = i<2 && !m.paid
    input.value=m.id
    m.color=palette[i]
    label.append(icon(m),element('span',m.label),input)
    choices.append(label)
    return {...m,input}
  })
  update()
}
init().catch(()=>{statusLine.textContent='목록 로딩 실패';$('#cost').textContent='모델 목록을 불러올 수 없어요. 새로고침해 주세요.'})
