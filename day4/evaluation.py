"""Local-only evaluation storage. A saved dataset is immutable."""
import asyncio
import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional
from uuid import uuid4

from fastapi import HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Item(Record):
    id: str = Field(min_length=1, max_length=80)
    kind: str = ""
    question: str = Field(min_length=1, max_length=32000)
    origin: str = ""
    followup: str = Field(default="", max_length=32000)
    criterion: str = ""
    previous: str = Field(default="", max_length=32000)
    expected: str = Field(min_length=1)
    fail: str = Field(min_length=1)


class Dataset(Record):
    name: str = Field(min_length=1)
    items: list[Item] = Field(min_length=1)

    @model_validator(mode="after")
    def unique(self):
        if len({i.id for i in self.items}) != len(self.items):
            raise ValueError("Duplicate question ID")
        seen = set()
        for item in self.items:
            if re.fullmatch(r"Q[0-9]+",item.previous) and item.previous not in seen:
                raise ValueError("Previous question must precede this item")
            seen.add(item.id)
        return self


class Revision(Record):
    prompt: str = Field(min_length=1, max_length=32000)


class Target(Record):
    item: str
    model: str


class Review(Target):
    verdict: Literal["", "통과", "실패", "보류"] = ""
    memo: str = Field(default="", max_length=8000)
    selected: StrictBool = False


class Batch(Record):
    source: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    targets: Optional[list[Target]] = Field(default=None, min_length=1)
    dataset: str = Field(pattern=r"^(original|[a-f0-9]{32})$")
    version: str = Field(pattern=r"^v[1-9][0-9]*$")
    models: list[str] = Field(min_length=1, max_length=8)
    mock: StrictBool = True
    prompt: str
    count: int = Field(gt=0)


def save(path, obj):
    tmp = path.with_suffix("." + uuid4().hex + ".tmp")
    tmp.write_text(obj if isinstance(obj, str) else json.dumps(obj, ensure_ascii=False), encoding="utf8")
    tmp.replace(path)


def load(path):
    if not path.exists():
        raise HTTPException(404, "저장 파일을 찾을 수 없습니다.")
    return json.loads(path.read_text(encoding="utf8"))


def register(api, root, models, v1, mock_only, evaluate, max_tokens):
    store = root / ".local-eval"
    sets, runs = store / "datasets", store / "runs"
    reviews = store / "reviews"
    revision = root / "prompts/v2.txt"
    active = set()
    tasks = set()

    def versions():
        result = {"v1": v1}
        for file in revision.parent.glob("v*.txt"):
            if file.stem != "v1" and re.fullmatch(r"v[1-9][0-9]*", file.stem):
                result[file.stem] = file.read_text(encoding="utf8").strip()
        return dict(sorted(result.items(), key=lambda x:int(x[0][1:])))

    @api.post("/api/eval/versions")
    async def add_version(data: Revision):
        existing = versions()
        if data.prompt in existing.values():
            raise HTTPException(422, "이미 저장한 문구입니다. 내용을 수정해 주세요.")
        number = max(int(k[1:]) for k in existing)+1
        version = f"v{number}"
        revision.parent.mkdir(parents=True, exist_ok=True)
        try:
            with (revision.parent / (version+".txt")).open("x",encoding="utf8") as file:
                file.write(data.prompt)
        except FileExistsError:
            raise HTTPException(409, "다른 버전이 추가되었습니다. 버전 목록을 새로고침해 주세요.")
        return {"version":version, "versions":versions()}

    @api.get("/local/evaluation.js")
    async def script():
        return FileResponse(root / "static/evaluation.js")

    @api.get("/api/eval")
    async def index():
        datasets = {p.stem: load(p) for p in sorted(sets.glob("*.json"), key=lambda p: -p.stat().st_mtime)}
        for dataset in datasets.values():
            dataset.update(Dataset.model_validate(dataset).model_dump())
        history = []
        for path in runs.glob("*.json"):
            data = load(path)
            history.append({"source":data.get("source"), "token_retry":data.get("token_retry",False), **{k: data[k] for k in ("id","dataset","version","models","mock","created","count")}})
        return dict(datasets=datasets, versions=versions(), v2=versions().get("v2",""), runs=sorted(history,key=lambda r:r["created"],reverse=True))

    @api.post("/api/eval/datasets")
    async def create(data: Dataset):
        sets.mkdir(parents=True, exist_ok=True)
        key = uuid4().hex
        save(sets / (key+".json"), data.model_dump())
        return {"id": key}

    @api.post("/api/eval/v2")
    async def update(data: Revision):
        if data.prompt == v1:
            raise HTTPException(422, "v1을 수정한 뒤 저장해 주세요.")
        if revision.exists():
            raise HTTPException(409, "v2가 이미 있습니다. 새 버전으로 저장하세요.")
        await add_version(data)
        return {"v2": data.prompt}

    @api.get("/api/eval/runs/{key}")
    async def read(key: str):
        if len(key)!=32 or not all(c in "0123456789abcdef" for c in key):
            raise HTTPException(404)
        data = load(runs / (key+".json"))
        path = reviews / (key+".json")
        return dict(data, active=key in active, reviews=load(path) if path.exists() else [])

    @api.post("/api/eval/runs/{key}/review")
    async def review(key: str, entry: Review):
        record = await read(key)
        if not any(r["item"]==entry.item and r["model"]==entry.model for r in record["results"]):
            raise HTTPException(404, "저장된 응답을 찾지 못했습니다.")
        notes = [r for r in record["reviews"] if (r["item"],r["model"]) != (entry.item,entry.model)]
        reviews.mkdir(exist_ok=True)
        save(reviews / (key+".json"), notes+[entry.model_dump()])
        return {"saved": True}

    async def execute(data, items, jobs):
        by_id = {item.id:item for item in items}
        ready = {pair: asyncio.Event() for pair in jobs}
        answers = {}
        queue = iter((item,model) for item in items for model in data["models"] if (item.id,model) in jobs)
        async def worker():
            for item, model in queue:
                ref = item.previous if re.fullmatch(r"Q[0-9]+",item.previous) else None
                previous = item.previous
                if ref:
                    await ready[ref,model].wait()
                    previous = answers.get((ref,model))
                skipped = bool(ref and not previous)
                elapsed = None
                first = None
                if skipped:
                    result = dict(error=f"{ref} 응답이 없어 실행을 건너뛰었습니다. 추가 호출 없음.", meta={})
                else:
                    start = time.perf_counter()
                    try:
                        result = await evaluate(model, item.question, previous, data["prompt"], data["mock"],
                                                by_id[ref].question if ref else None)
                        if item.followup and result.get("text"):
                            first = dict(result, ms=round((time.perf_counter()-start)*1000, 2))
                            result = await evaluate(model, item.question, previous, data["prompt"], data["mock"],
                                                    by_id[ref].question if ref else None,
                                                    followup=item.followup, first_answer=first["text"])
                    except Exception:
                        result = dict(error="로컬 처리 오류가 발생했습니다.", meta={})
                    elapsed = round((time.perf_counter()-start)*1000, 2)
                if first:
                    result["first"] = first
                    result["second_ms"] = round(elapsed-first["ms"],2)
                    second = result.get("meta", {})
                    result["second_meta"] = second
                    result["meta"] = {}
                    for field in ("cost","prompt_tokens","completion_tokens"):
                        a,b = first.get("meta",{}).get(field),second.get(field)
                        result["meta"][field] = None if None in (a,b) else a+b
                if "error" not in result:
                    answers[item.id,model] = result["text"]
                ready[item.id,model].set()
                data["results"].append(dict(item=item.id, model=model, success="error" not in result,
                    ms=elapsed, skipped=skipped, previous_id=ref, **result))
                save(runs / (data["id"]+".json"), data)
                await asyncio.sleep(0)
        try:
            await asyncio.gather(*(worker() for _ in range(min(4, data["count"]))))
        finally:
            active.discard(data["id"])

    @api.post("/api/eval/runs")
    async def start(batch: Batch):
        if active:
            raise HTTPException(409, "진행 중인 평가가 끝난 뒤 실행해 주세요.")
        if not batch.mock and mock_only:
            raise HTTPException(403, "모의 서버입니다.")
        if not set(batch.models).issubset(models) or len(set(batch.models)) != len(batch.models):
            raise HTTPException(422, "모델 선택을 확인해 주세요.")
        dataset = Dataset.model_validate(load(sets / (batch.dataset+".json")))
        prompt = versions().get(batch.version)
        by_id = {i.id:i for i in dataset.items}
        jobs = {(i.id,m) for i in dataset.items for m in batch.models}
        if batch.source or batch.targets:
            if not batch.source or not batch.targets:
                raise HTTPException(422, "재시험할 기록과 대상을 선택하세요.")
            source = await read(batch.source)
            available = {(r["item"],r["model"]) for r in source["results"]}
            selected = {(r.item,r.model) for r in batch.targets}
            if (source["dataset"] != batch.dataset or not selected <= available
                    or not selected <= jobs or {m for _,m in selected} != set(batch.models)):
                raise HTTPException(422, "원본 실행의 문항과 모델을 확인해 주세요.")
            if batch.version == "v1":
                limited = {(r["item"],r["model"]) for r in source["results"]
                           if not r["success"] and r.get("error","").startswith("[TOKEN_LIMIT]")}
                if (source["version"] != "v1" or source["prompt"] != prompt or
                        source["mock"] != batch.mock or not selected <= limited):
                    raise HTTPException(422, "같은 v1 실행의 토큰 초과 항목만 재요청할 수 있습니다.")
            jobs = selected.copy()
            for item,model in selected:
                ref = by_id[item].previous
                while re.fullmatch(r"Q[0-9]+",ref):
                    jobs.add((ref,model))
                    ref = by_id[ref].previous
            if batch.version == "v1" and jobs != selected:
                raise HTTPException(422, "선택하지 않은 연결 문항이 있습니다.")
        if not prompt or batch.prompt != prompt or batch.count != sum(1+bool(by_id[i].followup) for i,_ in jobs):
            raise HTTPException(409, "설정이 변경되었습니다. 새로고침 후 확인해 주세요.")
        key = uuid4().hex
        data = dict(batch.model_dump(), id=key, max_tokens=max_tokens, token_retry=bool(batch.source and batch.version=="v1"), created=datetime.now(timezone.utc).isoformat(), results=[])
        data["request_count"] = batch.count
        data["count"] = len(jobs)
        if batch.source:
            data["jobs"] = [dict(item=i,model=m) for i,m in sorted(jobs)]
        runs.mkdir(parents=True, exist_ok=True)
        save(runs / (key+".json"), data)
        active.add(key)
        task = asyncio.create_task(execute(data,dataset.items,jobs))
        tasks.add(task)
        task.add_done_callback(tasks.discard)
        return {"id": key}
