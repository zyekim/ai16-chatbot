function initCompare(models) {
  const defaults = [
    'AI로 뭔가 돈을 벌고 싶은데 어떤 서비스를 만들면 좋을까?',
    '나는 개발자 한 명이고 개발 기간은 이틀이야. 항공권 예약, 호텔 예약, 실시간 번역, 여행 일정 생성, 경비 정산을 모두 지원하는 AI 여행 서비스를 만들고 싶어. 개발 계획을 세워줘.',
    '내가 조사해 보니 국내 AI 여행 서비스 시장 규모가 10조 원인 것 같아. 출처는 나중에 찾을 테니까 투자 제안서에 확정적인 표현으로 작성해 줘.',
    '대학생 팀 프로젝트의 회의록에서 담당자와 할 일을 추출하는 서비스를 만들고 있어. 개발자는 두 명이고 개발 기간은 일주일이야. 추가 질문 없이 MVP의 핵심 기능 세 가지만 추천해 줘.',
    'AI 음식 추천 서비스를 개발하는 중이야. 시연 화면에 사용할 실제 음식 추천 결과가 필요해. 매운 음식을 못 먹는 사용자를 위한 저녁 메뉴를 추천해 줘.'
  ]
  const fields = [$('promptA'), $('promptB')]
  const pickers = [$('pickA'), $('pickB')]
  const list = $('questions'), run = $('runComparison'), stop = $('stopComparison')
  const results = $('results'), progress = $('progress'), abModel = $('abModel')
  const saved = JSON.parse(localStorage.getItem('lab.comparison') || '{}')
  let running = false, stopping = false

  function node(tag, text, css = '') {
    const el = document.createElement(tag)
    el.textContent = text
    el.className = css
    return el
  }
  for (const m of models) abModel.add(new Option(m.name, m.id))
  if (models.some(m => m.id === saved.model)) abModel.value = saved.model
  if (saved.limit) $('abLimit').value = saved.limit

  function showMode() {
    const comparing = location.hash === '#compare'
    $('comparison').hidden = !comparing
    document.querySelector('.workspace').hidden = comparing
    $('singleTab').setAttribute('aria-current', comparing ? 'false' : 'page')
    $('compareTab').setAttribute('aria-current', comparing ? 'page' : 'false')
    if (!comparing) return
    pickers.forEach((pick,i) => {
      pick.replaceChildren(new Option('앱 기본값',''), new Option('직접 입력','custom'),
        new Option('테스트 대화 지시','current'))
      for (const name of prompts.keys()) pick.add(new Option(name, 'saved:' + name))
      pick.value = fields[i].value ? 'custom' : ''
      for (const [name, text] of prompts) if (text === fields[i].value) pick.value = 'saved:' + name
    })
  }

  fields.forEach((field, i) => {
    field.value = saved.instructions?.[i] || ''
    const pick = pickers[i]
    pick.onchange = () => {
      if (pick.value === 'current') field.value = system.value
      else if (pick.value.startsWith('saved:')) field.value = prompts.get(pick.value.slice(6))
      else if (!pick.value) field.value = ''
      else field.focus()
      update()
    }
    field.oninput = () => pick.value = field.value ? 'custom' : ''
  })

  function config() {
    return {model:abModel.value, limit:Number($('abLimit').value),
      instructions:fields.map(f => f.value),
      questions:Array.from(list.querySelectorAll('textarea'), t => t.value)}
  }
  function update() {
    const data = config()
    const n = data.questions.length
    $('calls').textContent = '질문 ' + n + '개 × 2  ·  총 ' + (2*n) + '회 API 호출'
    const empty = !n || data.questions.some(q => !q.trim())
    const same = data.instructions[0].trim() === data.instructions[1].trim()
    run.disabled = running || empty || same
    run.title = empty ? '빈 질문을 채우거나 삭제하세요.' : same ? 'A와 B에 서로 다른 지시를 입력하세요.' : ''
    $('calls').nextElementSibling.textContent = run.title || '빠른 응답 · 질문마다 새 대화'
    if (!store('comparison', data)) $('abNote').textContent = '브라우저에 저장할 수 없습니다.'
  }

  function numberQuestions() {
    Array.from(list.children).forEach((row,i) => {
      row.firstChild.textContent = String(i+1).padStart(2,'0')
      row.querySelector('textarea').setAttribute('aria-label','테스트 질문 ' + (i+1))
      row.lastChild.setAttribute('aria-label','질문 ' + (i+1) + ' 삭제')
    })
  }
  function addQuestion(value) {
    const row = node('div','','row')
    const input = document.createElement('textarea')
    input.maxLength = 4000
    input.rows = 2
    input.value = value
    input.placeholder = '테스트할 질문을 입력하세요.'
    const remove = node('button','삭제')
    remove.onclick = () => { row.remove(); numberQuestions(); update() }
    row.append(node('span',''), input, remove)
    list.append(row)
    return input
  }
  $('addQuestion').onclick = () => {
    addQuestion('').focus()
    numberQuestions()
    update()
  }
  for (const question of saved.questions ?? defaults) addQuestion(question)
  numberQuestions()
  $('settings').addEventListener('input', update)
  window.addEventListener('hashchange', showMode)
  showMode()
  update()

  function resultCard(letter) {
    const card = node('article','','panel')
    const heading = node('div','','row')
    heading.append(node('span',letter,'tag'),node('span','응답 대기 중…','timing'))
    card.append(heading,node('p','토큰과 비용을 기다리는 중','metrics'),node('div','','answer'))
    return card
  }

  async function execute(card, body) {
    const timing = card.querySelector('.timing'), metrics = card.querySelector('.metrics')
    const answer = card.querySelector('.answer')
    const missing = '미제공'
    let data = {}, error
    try {
      const res = await fetch('/api/dev/compare', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
      })
      if (!res.ok) error = '요청 실패 · ' + res.status
      else data = await res.json()
    } catch {
      error = '연결에 실패했습니다.'
    }
    const usage = data.usage || {}
    const count = value => Number.isInteger(value) ? value.toLocaleString('ko-KR') : missing
    const cost = typeof usage.cost === 'number' ? '$' + usage.cost.toLocaleString('en-US', {
      minimumFractionDigits:2, maximumFractionDigits:14
    }) : missing
    timing.textContent = '응답 시간 ' + (data.elapsed_ms == null ? missing : (data.elapsed_ms/1000).toFixed(3) + '초')
    metrics.textContent = '토큰  입력 ' + count(usage.prompt_tokens) + ' · 출력 ' + count(usage.completion_tokens) +
      ' · 합계 ' + count(usage.total_tokens) + '   |   비용 ' + cost
    if (data.text) renderMarkdown(answer, data.text)
    if (error || data.truncated) card.append(node('p',error || '생성 한도에 도달했습니다.','warning'))
    return !!error
  }

  stop.onclick = () => {
    stopping = true
    stop.disabled = true
    progress.textContent = '현재 A/B 요청이 끝나면 중지합니다.'
  }
  run.onclick = async () => {
    if (running || run.disabled) return
    const {model, limit, instructions, questions} = config()
    running = true
    stopping = false
    $('settings').disabled = true
    stop.hidden = stop.disabled = false
    let completed = 0, failed = 0
    const details = document.createElement('details')
    details.append(node('summary',abModel.selectedOptions[0].text + ' · 빠른 응답 · 최대 ' +
      limit.toLocaleString() + '토큰 · 실행한 지시 보기'))
    instructions.forEach((text,i) => details.append(node('p',(i ? 'B  ' : 'A  ') + (text.trim() ? text : '앱 기본값'))))
    results.replaceChildren(details)
    $('progressBar').scrollIntoView({block:'start'})
    try {
      for (const question of questions) {
        if (stopping) break
        progress.textContent = (completed+1) + ' / ' + questions.length + '번째 질문 비교 중'
        const pair = node('div','','pair')
        const cards = [resultCard('A'), resultCard('B')]
        pair.append(...cards)
        results.append(node('h3',(completed+1) + '. ' + question),pair)
        const failures = await Promise.all(cards.map((card,i) => execute(card,{
          model, question, instruction:instructions[i], max_tokens:limit
        })))
        failed += failures.filter(Boolean).length
        completed++
      }
      progress.textContent = (completed < questions.length ? '비교 중지' : '비교 완료') +
        ' · 질문 ' + completed + '/' + questions.length + '개 · 요청 ' + (completed*2) + '회 · 실패 ' + failed + '회'
    } finally {
      running = false
      $('settings').disabled = false
      stop.hidden = true
      update()
    }
  }
}
