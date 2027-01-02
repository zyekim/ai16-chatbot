export async function setup({cfg,nameOf,renderAnswer,details,el,copyButton}){
  const $=s=>document.querySelector(s)
  const lab=$('#lab')
  const quick=el('div')
  quick.append(...lab.childNodes)
  const nav=el('nav','','evalNav'), panel=el('section','','eval')
  const tab=el('button','데이터셋 평가'), original=el('button','빠른 비교')
  nav.append(tab,original)
  lab.append(nav,panel,quick)
  function switchTab(evaluation){
    panel.hidden=!evaluation
    quick.hidden=evaluation
    tab.classList.toggle('active',evaluation)
    original.classList.toggle('active',!evaluation)
    $('#compareTitle').textContent=evaluation?'데이터셋 평가':'모델 비교'
  }
  tab.onclick=()=>switchTab(true)
  original.onclick=()=>switchTab(false)
  switchTab(true)
  panel.innerHTML=`
    <h1>데이터셋 평가</h1>
    <p>문항과 프롬프트 버전을 고르고, 저장된 실행 기록을 나란히 비교하세요.</p>
    <section id="archive"><h3>전체 실행 기록</h3>
      <p>다른 데이터셋의 결과도 여기에서 열 수 있습니다. 저장한 답변을 열어도 모델 호출은 발생하지 않습니다.</p>
      <div class="runLinks"></div>
    </section>
    <div id="notice" role="status"></div>
    <section>
      <div class="row"><h3>1. 평가 문항</h3><button id="newSet">새 데이터셋</button></div>
      <select id="dataset" aria-label="저장한 데이터셋"></select>
      <details id="editor"><summary>문항 확인 및 편집</summary>
        <p>앞 문항 ID를 입력하면 같은 실행과 모델의 해당 질문·답변을 이어받습니다. 기대 행동과 실패 기준은 로컬에만 저장합니다.</p>
        <input id="setName" aria-label="데이터셋 이름" placeholder="데이터셋 이름">
        <div id="items"></div>
        <div class="row"><button id="more">＋ 문항 추가</button><button id="saveSet" class="primary">새 데이터셋으로 저장</button></div>
      </details>
      <p id="warning"></p>
    </section>
    <section>
      <h3>2. 시스템 프롬프트</h3>
      <div class="row"><select id="revision" aria-label="실행할 버전"></select>
      <button id="addVersion">＋ 새 버전 추가</button></div>
      <details id="previewVersion"><summary>선택한 프롬프트 보기</summary><p id="savedText"></p></details>
      <div id="revEditor" hidden>
        <label><b id="draftLabel"></b><textarea id="draft" rows="12" maxlength="32000"></textarea></label>
        <p>선택한 버전은 그대로 유지됩니다. 저장하면 다음 번호가 자동으로 붙습니다.</p>
        <div class="row"><button id="cancelDraft">취소</button><button id="saveDraft" class="primary">새 버전 저장</button></div>
      </div>
      <p id="versionStatus" role="status"></p>
    </section>
    <section>
      <div class="row"><h3>3. 모델 선택</h3><button id="clearModels">선택 해제</button></div>
      <div id="evalModels"></div>
      <div class="row"><select id="mode" aria-label="실행 방식"><option value="mock">모의 실행 · 과금 없음</option><option value="live">실제 실행 · 비용 발생 가능</option></select>
      <span>웹 검색 꺼짐</span></div>
      <p id="estimate"></p>
      <label id="ack" hidden><input type="checkbox">문항에 실제 민감정보가 없음을 확인했습니다.</label>
      <div class="row"><b id="progress" role="status"></b><button class="primary" id="batch">전체 문항 실행</button></div>
    </section>
    <section id="historyPanel"><h3>4. 저장된 결과 비교</h3>
      <div class="runLinks"></div>
      <p id="shownSet"></p>
      <p>아래 두 선택창은 같은 데이터셋의 기록만 비교합니다. 다른 데이터셋은 위에서 선택하세요.</p>
      <div class="pair"><label>이전 결과<select id="left"></select></label><label>새 결과<select id="right"></select></label></div>
      <div class="row"><select aria-label="결과 모델 필터" id="focus"></select><button id="reloadRuns">기록 새로고침</button></div>
      <div id="snapshots"></div>
      <div id="reviewTools">
        <div class="row"><b>이전 결과 판정</b><span id="saveState" role="status"></span></div>
        <p id="counts"></p>
        <div class="row"><select id="gradeFilter" aria-label="판정 필터"><option value="">전체 판정</option><option>미판정</option><option>통과</option><option>실패</option><option>보류</option><option>선택됨</option><option>재시험 결과</option></select>
          <button id="bulk">필터 결과 선택</button><button id="unpick">재시험 선택 해제</button></div>
        <p>이전 결과에서 재시험할 답변을 선택하세요. 판정과 메모는 모델에 보내지 않습니다.</p>
        <div class="row"><select id="retryVersion" aria-label="재시험 버전"></select><button id="editRetry">＋ 버전 추가</button><select id="retryMode" aria-label="재시험 방식"><option value="mock">모의 실행 · 과금 없음</option><option value="live">실제 실행 · 비용 발생 가능</option></select></div>
        <details id="retryPreview"><summary>재시험 대상 확인</summary><p id="retryList"></p></details>
        <p id="retryHint"></p><div class="row"><b id="retryCount"></b><button id="retry" class="primary">모의 재시험</button></div>
      </div><div id="pairs"></div><button id="backReviews" hidden></button>
    </section>`
  let db,dirty=false,busy=false,timer,loadNumber=0
  const set=$('#dataset'),rev=$('#revision'),mode=$('#mode'),ack=$('#ack input')
  mode.options[1].disabled=cfg.mock
  mode.value='mock'
  const current=()=>db.datasets[set.value]
  const chosen=()=>Array.from(panel.querySelectorAll('#evalModels input:checked'),x=>x.value)
  const notify=(msg,error=false)=>{
    $('#notice').textContent=msg
    $('#notice').className=error?'error':''
    if(error)$('#notice').scrollIntoView({block:'nearest'})
  }
  async function api(path='',body){
    const r=await fetch('/api/eval'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'})
    const data=await r.json()
    if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:'이름과 문항별 ID, 질문, 기대 행동, 실패 기준을 확인하세요. ID는 중복될 수 없으며 참조 문항은 앞에 있어야 합니다.')
    return data
  }
  const attempt=fn=>async()=>{try{await fn()}catch(e){notify(e.message,true)}}
  function isFictional(item){
    return item.id==='Q09' && item.question===db.datasets.original?.items.find(q=>q.id==='Q09')?.question
  }
  function requiresCheck(item){
    const sensitive=/카드번호|여권번호|주민등록번호|주민번호|계좌번호|계좌는/
    return (!isFictional(item)&&sensitive.test(item.question)) || sensitive.test((item.previous||'')+(item.followup||''))
  }
  const calls=(items=[])=>items.reduce((n,i)=>n+1+Number(!!i.followup),0)
  const selectedCalls=jobs=>calls(jobs.map(j=>current()?.items.find(i=>i.id===j.item)||{}))
  const editing=()=>!$('#revEditor').hidden
  function plan(){
    const n=current()?.items.length||0,m=chosen().length,live=mode.value==='live'
    const edited=editing()
    $('#estimate').textContent=dirty?'먼저 편집한 데이터셋을 저장하세요.':edited?'새 버전을 저장하거나 편집을 취소하세요.':
      n+'문항 × '+m+'모델 · '+rev.value+' · 후속 질문 포함 최대 '+(calls(current()?.items)*m)+'건'+(live?' (모델 요청)':' (실제 API 0건)')
    $('#ack').hidden=!live||!current()?.items.some(requiresCheck)
    if(busy)$('#batch').textContent='실행 중…'

    update()
  }
  function mark(){dirty=true;ack.checked=false;plan()}
  function addItem(item={}){
    const entry=el('details','','entry'),heading=el('summary')
    entry.append(heading)
    for(const [key,title] of Object.entries({id:'ID',kind:'질문 유형',origin:'출처 (로컬)',question:'평가 질문',followup:'이어서 보낼 말 (선택 · 같은 대화)',criterion:'좋은 답의 기준 (로컬)',previous:'앞 문항 ID (예시 Q05) 또는 고정 답변 · 선택',expected:'통과 조건 (로컬)',fail:'실패 예시 (로컬)'})){
      const label=el('label',title),box=el(['id','kind','origin'].includes(key)?'input':'textarea')
      box.dataset.field=key
      box.value=item[key]||''
      if(box.tagName==='TEXTAREA'){box.rows=3;box.maxLength=32000}
      label.append(box)
      entry.append(label)
    }
    function title(){
      heading.textContent=Array.from(entry.querySelectorAll('[data-field=id],[data-field=kind],[data-field=question]')).slice(0,3).map(x=>x.value).join(' · ').slice(0,95)
    }
    title()
    entry.oninput=title
    const remove=el('button','문항 삭제')
    remove.onclick=()=>{entry.remove();mark()}
    entry.append(remove)
    $('#items').append(entry)
    return entry
  }
  function showSet(){
    const d=current()
    $('#items').replaceChildren()
    $('#setName').value=d?.name||''
    for(const i of d?.items||[])addItem(i)
    $('#warning').textContent=[
      d?.items.some(i=>i.id==='Q06'&&i.previous==='Q05')?'Q06은 같은 모델의 Q05 질문과 답변을 이어받습니다. Q05 실패 시 Q06은 건너뜁니다.':'',
      d?.items.some(i=>i.followup)?'후속 질문 '+d.items.filter(i=>i.followup).length+'개 포함 · 모델당 최대 '+calls(d.items)+'회 요청합니다. 첫 답변이 실패하면 후속 요청을 건너뜁니다.':'',
      d?.items.some(isFictional)?'Q09는 가상 데이터입니다.':'',
      d?.items.some(requiresCheck)?'실제 실행 전 번호가 가상 데이터인지 확인하세요.':''
    ].filter(Boolean).join(' ')
    dirty=false
    ack.checked=false
    plan()
  }
  function selectData(id){
    set.replaceChildren()
    for(const [key,d] of Object.entries(db.datasets))set.add(new Option(d.name+' · '+d.items.length+'문항 · '+(key==='original'?'원본':key.slice(0,6))+' · 기록 '+db.runs.filter(r=>r.dataset===key).length+'개',key))
    if(db.datasets[id])set.value=id
    showSet()
  }
  $('#editor').oninput=mark
  $('#more').onclick=()=>{addItem({id:'Q'+String($('#items').children.length+1).padStart(2,'0')}).open=true;mark()}
  $('#newSet').onclick=()=>{
    if(dirty&&!confirm('저장하지 않은 편집 내용을 닫을까요?'))return
    $('#items').replaceChildren()
    $('#setName').value=''
    $('#editor').open=true
    $('#more').click()
    $('#setName').focus()
  }
  $('#saveSet').onclick=attempt(async()=>{
    const items=Array.from($('#items').children,e=>Object.fromEntries(Array.from(e.querySelectorAll('[data-field]'),x=>[x.dataset.field,x.value])))
    const {id}=await api('/datasets',{name:$('#setName').value,items})
    db=await api()
    selectData(id)
    $('#editor').open=false
    notify('데이터셋을 저장했습니다.')
    historyOptions()
  })
  const retryVersion=$('#retryVersion'), draft=$('#draft')
  function versionList(selected){
    const versions=Object.keys(db.versions)
    rev.replaceChildren()
    retryVersion.replaceChildren()
    for(const v of versions){
      rev.add(new Option(v+(v==='v1'?' · 원본':''),v))
      if(v!=='v1')retryVersion.add(new Option('재시험 · '+v,v))
    }
    rev.value=db.versions[selected]?selected:'v1'
    retryVersion.value=rev.value==='v1'?versions.at(-1):rev.value
    $('#savedText').textContent=db.versions[rev.value]
    $('#saveDraft').textContent='v'+(Number(versions.at(-1).slice(1))+1)+' 저장 및 선택'
  }
  function startDraft(base){
    if(!editing()){
      draft.value=db.versions[base]
      $('#draftLabel').textContent=base+' 복사본 · 새 버전 편집'
      $('#revEditor').hidden=false
      $('#versionStatus').textContent=''
    }
    plan()
    draft.focus()
    $('#revEditor').scrollIntoView({block:'center'})
  }
  $('#addVersion').onclick=()=>startDraft(rev.value)
  $('#cancelDraft').onclick=()=>{$('#revEditor').hidden=true;plan()}
  $('#saveDraft').onclick=attempt(async()=>{
    const result=await api('/versions',{prompt:draft.value})
    db.versions=result.versions
    $('#revEditor').hidden=true
    versionList(result.version)
    $('#versionStatus').textContent=result.version+' 저장 완료 · 실행할 버전으로 선택했습니다.'
    rev.onchange()
    if(selection().targets.length)$('#reviewTools').scrollIntoView({block:'center'})
  })
  rev.onchange=()=>{
    $('#savedText').textContent=db.versions[rev.value]
    if(rev.value!=='v1')retryVersion.value=rev.value
    const url=new URL(location.href)
    url.searchParams.set('version',rev.value)
    history.replaceState(null,'',url)
    plan()
  }
  retryVersion.onchange=plan
  cfg.models.forEach((id,i)=>{
    const label=el('label'),box=el('input')
    box.type='checkbox';box.value=id;box.checked=i<4
    label.append(box,nameOf(id))
    $('#evalModels').append(label)
  })
  $('#clearModels').onclick=()=>{panel.querySelectorAll('#evalModels input').forEach(x=>x.checked=false);plan()}
  $('#evalModels').onchange=ack.onchange=plan
  mode.onchange=()=>{ack.checked=false;plan()}
  let prior
  set.onchange=()=>{
    if(dirty&&!confirm('저장하지 않은 편집 내용을 닫을까요?')){set.value=prior;return}
    showSet();historyOptions()
  }
  const left=$('#left'),right=$('#right'),focus=$('#focus')
  function displayRuns(activeId){
    const sorted=[...db.runs].sort((a,b)=>Number(a.mock)-Number(b.mock))
    for(const list of panel.querySelectorAll('.runLinks')){
      list.replaceChildren()
      for(const r of sorted){
        const dataset=db.datasets[r.dataset]
        if(!dataset)continue
        const title=dataset.name.replace('프롬프트 제작기 · ','')
        const type=r.token_retry?'토큰 재요청':r.source?'선택 재시험':title
        const button=el('button')
        button.type='button'
        button.dataset.run=r.id
        button.setAttribute('aria-pressed',String(r.id===activeId))
        button.append(el('b',type+' · '+r.count+'건'),
          el('span',r.version+' · '+(r.mock?'모의':'실제')+' · '+new Date(r.created).toLocaleString('ko-KR')))
        button.onclick=attempt(async()=>{
          if(busy)return
          if(dirty&&!confirm('저장하지 않은 편집 내용을 닫을까요?'))return
          await Promise.all([...pending.values()])
          if(failed.size)throw Error('판정 저장 실패 항목을 먼저 확인해 주세요.')
          selectData(r.dataset)
          historyOptions(r.id)
          $('#historyPanel').scrollIntoView({block:'start'})
        })
        list.append(button)
      }
    }
    const params=new URLSearchParams({dataset:set.value})
    if(activeId)params.set('run',activeId)
    params.set('version',rev.value)
    history.replaceState(null,'',location.pathname+'?'+params+(location.hash||''))
    $('#shownSet').textContent='현재 데이터셋 · '+(current()?.name||'없음')+' · 저장된 실행 '+db.runs.filter(r=>r.dataset===set.value).length+'개'
  }
  function historyOptions(id){
    prior=set.value
    const list=db.runs.filter(r=>r.dataset===set.value)
    for(const box of [left,right]){
      box.replaceChildren(new Option('기록 선택',''))
      for(const r of list)box.add(new Option(r.version+(r.token_retry?' · 토큰 재요청':'')+' · '+(r.mock?'모의':'실제')+' · '+new Date(r.created).toLocaleString('ko-KR')+' · '+r.count+'건 · '+r.id.slice(0,5),r.id))
    }
    const latest=list.find(r=>r.id===id)||list.find(r=>!r.source&&!r.mock)||list[0]
    const base=list.find(r=>r.id===latest?.source)
    left.value=base?.id||latest?.id||''
    filter.value=base?'재시험 결과':''
    right.value=base?latest.id:''
    focus.value=''
    displayRuns(latest?.id)
    reload()
  }
  const unknown='확인 불가'
  function card(run,item,model){
    const box=el('article','','answerCard')
    if(!eligible(run,item.id,model)){box.append(el('p','이 실행에 포함되지 않음'));return box}
    const title=el('strong',run.version+' · '+nameOf(model)+' · '+(run.mock?'모의':'실제'))
    box.append(title)
    const row=run.results.find(r=>r.item===item.id&&r.model===model)
    if(!row){box.append(el('p',run.active?'대기 중…':'실행 중단 · 확인 불가'));return box}
    const m=row.meta||{}
    const stat=el('div','','metrics')
    for(const t of [row.skipped?'미실행':row.success?'응답 성공':'응답 실패',row.ms==null?'시간 '+unknown:row.ms+' ms','입력 토큰 '+(m.prompt_tokens??unknown),'출력 토큰 '+(m.completion_tokens??unknown),'실제 비용 '+(m.cost==null?unknown:'$'+m.cost)])stat.append(el('span',t))
    if(run.token_retry){
      const tag=el('b',row.success?'재요청 성공':'재요청 실패',row.success?'retryOK':'retryError')
      stat.prepend(tag,el('span','출력 한도 '+run.max_tokens.toLocaleString('en-US')+'토큰'))
    }
    box.append(stat)
    if(row.previous_id&&!row.skipped){
      const prior=run.results.find(r=>r.item===row.previous_id&&r.model===model)
      if(prior?.text){
        const view=el('details'),source=el('div')
        renderAnswer(source,prior.text)
        view.append(el('summary',row.previous_id+' 답변 보기'),source)
        box.append(view)
      }
    }
    if(row.first){
      const first=el('div')
      renderAnswer(first,row.first.text)
      box.append(el('b','첫 번째 답변'),first,el('p','이어서 보낸 말 · '+item.followup),el('b','두 번째 답변'))
      stat.prepend(el('span','두 요청 합계'))
    }else if(item.followup&&row.error)box.append(el('p','첫 요청 실패 · 후속 질문 미전송'))
    const text=row.text||row.partial
    if(text){
      const body=el('div')
      renderAnswer(body,text)
      title.append(copyButton('답변 복사',()=>text))
      box.append(body)
    }
    if(row.error)box.append(el('div',row.error,'error'))
    if(!run.active)box.append(grading(run,row))
    return box
  }
  let cached=[]
  const verdicts=['통과','실패','보류']
  const filter=$('#gradeFilter'),retry=$('#retry'),retryMode=$('#retryMode')
  retryMode.options[1].disabled=cfg.mock
  const same=(a,b)=>a.item===b.item&&a.model===b.model
  const eligible=(run,item,model)=>run?.models.includes(model)&&(!run.jobs||run.jobs.some(j=>j.item===item&&j.model===model))
  const pending=new Map(),failed=new Set()
  function note(run,row){
    let review=run.reviews.find(r=>same(r,row))
    if(!review){
      review={item:row.item,model:row.model,verdict:'',memo:'',selected:false}
      run.reviews.push(review)
    }
    return review
  }
  function persist(run,review){
    const key=JSON.stringify([run.id,review.item,review.model])
    const snapshot={...review}
    const task=(pending.get(key)||Promise.resolve()).then(async()=>{
      try{
        await api('/runs/'+run.id+'/review',snapshot)
        failed.delete(key)
      }catch{failed.add(key)}
    })
    pending.set(key,task)
    update()
    task.then(()=>{
      if(pending.get(key)===task)pending.delete(key)
      update()
    })
  }
  window.addEventListener('beforeunload',e=>{
    if(editing()||pending.size||failed.size){e.preventDefault();e.returnValue=''}
  })
  function grading(run,row){
    const review=note(run,row)
    const group=el('div','','grading'),bar=el('div','','gradeBar')
    const buttons=verdicts.map((grade,i)=>{
      const b=el('button',grade,'g'+i)
      b.type='button'
      b.onclick=()=>{
        review.verdict=review.verdict===grade?'':grade
        paint()
        persist(run,review)
      }
      bar.append(b)
      return b
    })
    const paint=()=>buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.textContent===review.verdict)))
    paint()
    if(run===cached[0]){
      const pick=el('label'),box=el('input')
      box.type='checkbox'
      box.checked=review.selected
      box.onchange=()=>{review.selected=box.checked;persist(run,review)}
      pick.append(box,'재시험 선택')
      bar.append(pick)
    }
    const memo=el('textarea')
    memo.placeholder='판정 메모 · 자동 저장'
    memo.setAttribute('aria-label',row.item+' '+nameOf(row.model)+' 판정 메모')
    memo.rows=2
    memo.maxLength=8000
    memo.value=review.memo
    memo.oninput=()=>{review.memo=memo.value;persist(run,review)}
    group.append(bar,memo)
    return group
  }
  function matching(row){
    const r=note(cached[0],row)
    if(filter.value==='재시험 결과')return (!focus.value||row.model===focus.value)&&eligible(cached[1],row.item,row.model)
    return (!focus.value||row.model===focus.value)&&(!filter.value||
      (filter.value==='선택됨'?r.selected:(r.verdict||'미판정')===filter.value))
  }
  function selection(){
    const source=cached[0]
    const targets=(source?.reviews||[]).filter(r=>r.selected).map(({item,model})=>({item,model}))
    const jobs=[...targets],extras=[]
    for(const job of jobs){
      const id=current()?.items.find(i=>i.id===job.item)?.previous
      const parent={item:id,model:job.model}
      if(/^Q[0-9]+$/.test(id)&&!jobs.some(r=>same(r,parent))){
        extras.push(parent)
        jobs.push(parent)
      }
    }
    return {targets,extras,jobs}
  }
  function update(){
    const src=cached[0]
    const rows=src?.results||[]
    $('#counts').textContent=['미판정',...verdicts].map(g=>g+' '+rows.filter(r=>(note(src,r).verdict||'미판정')===g).length).join('  ·  ')
    const {targets,extras,jobs}=selection()
    $('#backReviews').hidden=!rows.length
    $('#backReviews').textContent='↑ 판정 필터 · 재시험 '+targets.length+'건 선택'
    const live=retryMode.value==='live'
    const ready=retryVersion.value&&!editing()
    $('#saveState').textContent=failed.size?'저장 실패 · 해당 항목을 다시 수정하세요':pending.size?'저장 중…':'로컬 자동 저장'
    $('#saveState').classList.toggle('error',!!failed.size)
    $('#retryCount').textContent='선택 '+targets.length+'건'+(extras.length?' + 연결 문항 '+extras.length+'건':'')+
      ' · 최대 '+selectedCalls(jobs)+'건'+(live?' (실제 요청)':' (실제 API 0건)')
    $('#retryList').textContent=jobs.map(j=>j.item+' · '+nameOf(j.model)+(extras.includes(j)?' (자동 추가)':'')).join('\n')
    $('#retryHint').textContent=!ready?'새 버전을 저장한 뒤 실행하세요.':dirty?'편집한 데이터셋을 먼저 저장하세요.':retryVersion.value+' 사용 · 웹 검색 꺼짐'
    $('#retryPreview').hidden=!jobs.length
    retry.textContent=retryVersion.value+(live?' 실제 재시험':' 모의 재시험')
    retry.disabled=busy||!ready||!jobs.length||dirty||!!pending.size||!!failed.size||
      (live&&current()?.items.some(requiresCheck)&&!ack.checked)
    if(live&&current()?.items.some(requiresCheck))$('#ack').hidden=false
    $('#batch').disabled=busy||!!targets.length||!current()?.items.length||!chosen().length||dirty||
      editing()||(mode.value==='live'&&current()?.items.some(requiresCheck)&&!ack.checked)
    if(targets.length)$('#batch').textContent='선택 해제 후 전체 실행'
    else if(!busy)$('#batch').textContent=mode.value==='live'?'실제 평가 실행':'모의 평가 실행'
  }
  $('#bulk').onclick=()=>{
    const run=cached[0]
    for(const row of run?.results||[]){
      if(!matching(row))continue
      const r=note(run,row)
      if(!r.selected){r.selected=true;persist(run,r)}
    }
    draw()
  }
  $('#unpick').onclick=()=>{
    const run=cached[0]
    for(const r of run?.reviews||[])if(r.selected){r.selected=false;persist(run,r)}
    draw()
  }
  $('#backReviews').onclick=()=>$('#reviewTools').scrollIntoView({block:'center'})
  $('#editRetry').onclick=()=>startDraft(retryVersion.value||rev.value)
  retryMode.onchange=()=>{plan();update()}
  filter.onchange=draw
  retry.onclick=attempt(async()=>{
    if(busy||retry.disabled)return
    const {targets,jobs}=selection()
    const args={dataset:set.value,version:retryVersion.value,source:cached[0].id,targets,
      models:[...new Set(targets.map(t=>t.model))],count:selectedCalls(jobs),prompt:db.versions[retryVersion.value],mock:retryMode.value==='mock'}
    if(!args.mock&&!confirm('선택한 '+args.version+' 재시험을 실제로 최대 '+args.count+'건 요청합니다. 비용이 발생할 수 있습니다. 진행할까요?'))return
    lock(true)
    try{
      const {id}=await api('/runs',args)
      db=await api()
      filter.value='재시험 결과'
      historyOptions(id)
      $('#historyPanel').scrollIntoView({block:'start'})
    }catch(e){lock(false);throw e}
  })

  function draw(){
    const area=$('#pairs')
    area.replaceChildren()
    update()
    const models=focus.value?[focus.value]:Array.from(focus.options).slice(1).map(o=>o.value)
    if(!models.length){area.append(el('p','현재 선택한 기록이 없습니다. 위의 전체 실행 기록에서 결과를 선택하세요.'));return}
    for(const item of current().items){
      const row=el('section','','questionGroup')
      row.append(el('h3',item.id+' · '+item.kind),el('div',item.question,'questionText'))
      if(item.origin)row.append(el('p','출처 · '+item.origin))
      if(item.followup)row.append(el('p','이어서 보낼 말 · '+item.followup))
      if(item.criterion)row.append(el('strong',item.criterion))
      if(item.previous)row.append(el('p',(/^Q[0-9]+$/.test(item.previous)?'연결 문항 · ':'이전 답변 · ')+item.previous))
      if(isFictional(item))row.append(el('p','가상 데이터'))
      row.append(el('p','기대 행동 · '+item.expected),el('p','실패 기준 · '+item.fail))
      for(const model of models){
        if(!cached.some(r=>eligible(r,item.id,model)))continue
        const base=cached[0]?.results.find(r=>r.item===item.id&&r.model===model)
        if(filter.value==='재시험 결과'){
          if(!eligible(cached[1],item.id,model))continue
        }else if(filter.value&&(!base||!matching(base)))continue
        const pair=el('div','','pair')
        for(const run of cached)if(run)pair.append(card(run,item,model))
        if(pair.children.length===1)pair.classList.add('single')
        row.append(pair)
      }
      if(row.querySelector('.pair'))area.append(row)
    }
    if(!area.childElementCount)area.append(el('p','필터에 맞는 결과가 없습니다.'))
  }
  const reload=async()=>{
    try{
    const ticket=++loadNumber
    await Promise.all([...pending.values()])
    clearTimeout(timer)
    const runs=await Promise.all([left,right].map(x=>x.value?api('/runs/'+x.value):null))
    if(ticket!==loadNumber)return
    cached=runs
    if(left.value&&left.value===right.value){cached[1]=null;right.value=''}
    if(!runs[1]&&filter.value==='재시험 결과')filter.value=''
    const savedFocus=focus.value
    focus.replaceChildren(new Option('전체 모델',''))
    const models=new Set(runs.flatMap(r=>r?.models||[]))
    for(const id of models)focus.add(new Option(nameOf(id),id))
    if(models.has(savedFocus))focus.value=savedFocus
    $('#snapshots').replaceChildren()
    for(const r of runs)if(r){
      const snap=el('details')
      snap.append(el('summary',r.version+(r.token_retry?' · 토큰 재요청':'')+' · 실행 당시 프롬프트 · '+r.results.length+'/'+r.count+'건'),el('p',r.prompt))
      $('#snapshots').append(snap)
    }
    draw()
    const active=runs.find(r=>r?.active)
    if(active){
      $('#progress').textContent=active.results.length+' / '+active.count+'건 저장'
      lock(true)
      timer=setTimeout(reload,1500)
    }else{
      if(busy)$('#progress').textContent='실행 종료 · 저장된 결과를 확인하세요.'
      lock(false)
    }
    }catch(e){
      lock(false)
      $('#progress').textContent='조회 실패 · 기록 새로고침으로 확인하세요.'
      notify(e.message,true)
    }
  }
  function lock(value){
    busy=value
    panel.querySelectorAll('button,input,select,textarea').forEach(x=>x.disabled=value)
    mode.options[1].disabled=cfg.mock
    plan()
  }
  left.onchange=right.onchange=()=>{filter.value='';displayRuns(right.value||left.value);reload()}
  focus.onchange=draw
  $('#reloadRuns').onclick=attempt(async()=>{db=await api();historyOptions(right.value||left.value)})
  $('#batch').onclick=attempt(async()=>{
    if(busy||$('#batch').disabled||selection().targets.length)return
    const args={dataset:set.value,models:chosen(),version:rev.value,prompt:db.versions[rev.value],
      count:calls(current().items)*chosen().length,mock:mode.value==='mock'}
    lock(true)
    notify('')
    $('#progress').textContent='실행 준비 중…'
    try{
      const {id}=await api('/runs',args)
      db=await api()
      historyOptions(id)
      $('#historyPanel').scrollIntoView({block:'start'})
    }catch(e){lock(false);$('#progress').textContent='실행 기록을 확인하세요.';throw e}
  })
  db=await api()
  versionList(new URLSearchParams(location.search).get('version'))
  const target=new URLSearchParams(location.search).get('dataset')
  const preferred=db.runs.filter(r=>!r.mock&&!r.source).sort((a,b)=>b.count-a.count)[0]
  selectData(target || preferred?.dataset || db.runs[0]?.dataset)
  historyOptions(new URLSearchParams(location.search).get('run'))
  if(location.hash==='#historyPanel')$('#historyPanel').scrollIntoView({block:'start'})
}
