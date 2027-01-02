import asyncio
from threading import Lock
from urllib.parse import urlsplit
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path
from typing import Literal, get_args

import httpx
from dotenv import dotenv_values
from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import FileResponse, StreamingResponse, JSONResponse
from pydantic import StrictBool, BaseModel, ConfigDict, Field, model_validator

MAX_OUTPUT_TOKENS = 3000
ROOT = Path(__file__).resolve().parent
PROMPT = (ROOT / "prompts/v1.txt").read_text(encoding="utf8").strip()
Model = Literal["openai/gpt-6-luna", "anthropic/claude-haiku-5.5",
                "deepseek/deepseek-v4-flash", "mistralai/mistral-5-flash",
                "google/gemma-4-31b-it:free", "z-ai/glm-5.3:free",
                "nvidia/nemotron-3.5-lightning:free", "google/gemma-4-26b-a4b-it:free"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Message(Strict):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=32000)


class Chat(Strict):
    model: Model
    web_search: StrictBool = False
    messages: list[Message] = Field(min_length=1, max_length=101)
    stream: bool = False

    @model_validator(mode="after")
    def validate_turns(self):
        if len(self.messages) % 2 == 0 or any(
            msg.role != ("assistant" if i % 2 else "user")
            for i, msg in enumerate(self.messages)
        ):
            raise ValueError("Invalid conversation")
        return self


class Comparison(Strict):
    model: Model
    web_search: StrictBool = False
    question: str = Field(min_length=1, max_length=32000)


class ReplyError(Exception):
    pass


def simulate(chat):
    first = chat.messages[0].content
    latest = chat.messages[-1].content
    if first == "/error" or first == "/error " + chat.model:
        raise ReplyError("테스트용 오류입니다.")
    if len(chat.messages) == 1:
        return ("“" + first[:120] + "” 요청을 조금 더 구체화해 볼게요.\n\n"
                "가장 먼저 바꾸고 싶은 점은 무엇인가요? 그대로 유지할 부분도 함께 알려 주세요.")
    return (f"목표\n{first[:500]}\n\n변경 사항\n{latest[:500]}\n\n"
            "유지 사항\n요청 범위 밖의 기존 기능과 동작은 유지해 주세요.\n\n"
            "완료 기준\n요청한 변경 사항이 반영됐는지 확인하고 결과를 알려 주세요.")



# Shared across chat and comparison requests on the single local worker.
budget_lock = Lock()
pending_cents = 0


@asynccontextmanager
async def budget_slot(client, headers, messages, search=False):
    global pending_cents
    size = sum(len(m["content"].encode("utf8")) + 64 for m in messages)
    if size > 64000:
        raise ReplyError("대화가 너무 깁니다. 입력을 줄이거나 새 대화를 시작해 주세요.")
    # Conservative estimate using byte length, message overhead and output ceiling.
    cents = 1 if size < 24000 else 2
    if search:
        cents += 3
    result = await client.get("https://openrouter.ai/api/v1/key", headers=headers)
    result.raise_for_status()
    info = result.json()["data"]
    limit = info.get("limit")
    remaining = info.get("limit_remaining")
    if not (isinstance(limit, (float, int)) and 0 < limit <= 1
            and info.get("limit_reset", "unknown") is None
            and isinstance(remaining, (float, int)) and 0 <= remaining <= limit):
        raise ReplyError("누적 1달러 이하의 키 한도를 확인할 수 없어 요청을 차단했습니다.")
    # Only reserve funds inside this lock. Never hold it across an await.
    with budget_lock:
        if remaining * 100 < pending_cents + cents:
            raise ReplyError("남은 키 한도가 부족합니다. 진행 중인 요청이 있다면 완료 후 다시 시도해 주세요.")
        pending_cents += cents
    try:
        yield
    finally:
        with budget_lock:
            pending_cents -= cents


def api_headers():
    key = os.getenv("OPENROUTER_API_KEY") or dotenv_values(ROOT / ".env").get("OPENROUTER_API_KEY")
    if not key:
        raise ReplyError("서버에 API 키가 설정되지 않았습니다.")
    return {"Authorization": "Bearer " + key}


def collect(meta, event):
    usage = event.get("usage") or {}
    for field in ("prompt_tokens", "completion_tokens"):
        value = usage.get(field)
        if type(value) is int and value >= 0:
            meta[field] = value
    details = usage.get("server_tool_use_details") or usage.get("server_tool_use") or {}
    count = details.get("web_search_requests")
    if type(count) is int and count >= 0:
        meta["searches"] = max(meta["searches"] or 0, count)
    cost = usage.get("cost")
    if isinstance(cost, (float, int)) and cost >= 0:
        meta["cost"] = cost
    containers = [event]
    for choice in event.get("choices") or []:
        containers.extend([choice.get("delta") or {}, choice.get("message") or {}])
    for item in containers:
        for annotation in item.get("annotations") or []:
            if not isinstance(annotation, dict) or annotation.get("type") != "url_citation":
                continue
            cite = annotation.get("url_citation") or annotation
            url = cite.get("url")
            if not isinstance(url, str) or len(url) > 4096:
                continue
            try:
                parsed = urlsplit(url)
                if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username:
                    continue
            except ValueError:
                continue
            if not any(source["url"] == url for source in meta["sources"]):
                meta["sources"].append({"url": url, "title": str(cite.get("title") or parsed.hostname)})


def upstream_error(code):
    reasons = {
        400: "요청 형식이나 입력 길이를 모델이 허용하지 않았습니다. 질문을 줄이고 웹 검색을 꺼 보세요.",
        401: "API 인증에 실패했습니다. 서버의 키 설정을 확인해 주세요.",
        402: "OpenRouter 크레딧 또는 키 잔여 한도가 부족합니다. 사용량을 확인해 주세요.",
        403: "요청이 거부됐습니다. 계정 권한과 예산, 검색 설정을 확인해 주세요.",
        404: "조건에 맞는 제공자를 찾지 못했습니다. 다른 모델을 선택하거나 웹 검색을 꺼 보세요.",
        408: "제공자 응답 시간이 초과됐습니다. 입력을 줄이거나 다른 모델을 선택해 주세요.",
        429: "요청 한도에 도달했습니다. 잠시 기다리거나 동시 비교 모델 수를 줄여 주세요.",
        502: "제공자에서 정상 응답을 받지 못했습니다. 다른 모델을 선택해 주세요.",
        503: "서비스를 일시적으로 이용할 수 없습니다. 잠시 후 다시 시도해 주세요.",
    }
    return reasons.get(code, "요청을 처리하지 못했습니다. 잠시 후 다른 모델로 시도해 주세요.")


def decode_event(event, meta, state):
    if not isinstance(event, dict):
        raise ValueError()
    collect(meta, event)
    usage = event.get("usage") or {}
    for key, value in (("output", usage.get("completion_tokens")),
                       ("reasoning", (usage.get("completion_tokens_details") or {}).get("reasoning_tokens"))):
        if type(value) is int and value >= 0:
            state[key] = value
    choice = (event.get("choices") or [{}])[0]
    reason = choice.get("finish_reason")
    if reason:
        state["finish"] = reason if reason in ("stop", "length", "content_filter", "error", "tool_calls") else "other"
    error = event.get("error") or choice.get("error")
    if error or reason == "error":
        code = str(error.get("code")) if isinstance(error, dict) else ""
        if code.isascii() and code.isdigit() and len(code) == 3:
            raise ReplyError(f"[OpenRouter {code}] " + upstream_error(int(code)))
        raise ReplyError("[PROVIDER_ERROR] 제공자가 답변 생성을 중단했습니다. 다른 모델로 시도해 주세요.")
    message = choice.get("delta") or choice.get("message") or {}
    if message.get("refusal") or reason == "content_filter":
        raise ReplyError("[FILTERED] 모델이 답변을 거절했거나 필터가 작동했습니다. 요청 내용을 확인해 주세요.")
    if message.get("reasoning") or message.get("reasoning_details"):
        state["has_reasoning"] = True
    text = message.get("content") or ""
    if isinstance(text, list):
        text = "".join(item["text"] for item in text if isinstance(item, dict) and isinstance(item.get("text"), str))
    if not isinstance(text, str):
        raise ValueError()
    state["chars"] += len(text)
    if text.strip():
        state["visible"] = True
    return text


def check_completion(state, ended):
    reason = state.get("finish")
    if reason == "length":
        raise ReplyError(f"[TOKEN_LIMIT] 모델이 길이 제한으로 생성을 끝냈습니다. 설정한 출력 한도는 {MAX_OUTPUT_TOKENS:,}토큰입니다. 질문을 나누거나 더 짧은 답변을 요청해 주세요.")
    if reason == "tool_calls" and not state.get("visible"):
        raise ReplyError("[TOOL_ONLY] 도구 호출 후 최종 답변이 없습니다. 웹 검색 설정을 바꾸거나 다른 모델을 선택해 주세요.")
    if not ended and reason != "stop":
        raise ReplyError("[STREAM_EOF] OpenRouter 연결이 정상 종료 신호 없이 닫혔습니다. Stream을 끄고 다시 시도해 주세요.")
    if not state.get("visible"):
        if state.get("reasoning") or state.get("has_reasoning"):
            raise ReplyError("[REASONING_ONLY] 추론 기록은 있지만 최종 답변이 없습니다. 질문을 짧게 나누거나 다른 모델로 시도해 주세요.")
        raise ReplyError("[EMPTY_REPLY] 요청은 끝났지만 표시할 답변 본문이 없었습니다. 다른 모델을 선택하거나 질문을 짧게 바꿔 보세요.")


def failure(err, chat, state, meta):
    facts = [state["stage"], chat.model, "Stream " + ("켜짐" if chat.stream else "꺼짐"),
             "웹 검색 " + ("허용" if chat.web_search else "꺼짐")]
    if state["stage"] == "답변 수신":
        facts.append(f'본문 {state["chars"]}자')
    if state.get("finish"):
        facts.append("종료 사유 " + state["finish"])
    for key, title in (("output", "출력"), ("reasoning", "추론")):
        if key in state:
            facts.append(f"{title} {state[key]}토큰")
    return {"error": str(err) + "\n" + " · ".join(facts), "meta": meta}


async def generate(chat, mock, meta, state):
    if mock:
        output = simulate(chat)
        for i in range(0, len(output), 5):
            if chat.stream:
                await asyncio.sleep(.045)
            yield output[i:i+5]
        return
    headers = api_headers()
    payload = dict(model=chat.model, stream=chat.stream, messages=[
        {"role": "system", "content": state.get("prompt", PROMPT)}, *[m.model_dump() for m in chat.messages]])
    payload["max_tokens"] = MAX_OUTPUT_TOKENS
    payload["provider"] = {"max_price": {"prompt": 0.25, "completion": 0.6, "request": 0}}
    if chat.model.endswith(":free"):
        payload["provider"]["max_price"].update(prompt=0, completion=0)
    if chat.web_search:
        payload["tools"] = [{"type": "openrouter:web_search", "parameters": {
            "engine": "exa", "max_uses": 1, "max_results": 3, "max_total_results": 3}}]
    if chat.stream:
        payload["stream_options"] = {"include_usage": True}
    try:
        async with httpx.AsyncClient(timeout=90) as client, budget_slot(client, headers, payload["messages"], chat.web_search):
            state["stage"] = "모델 요청"
            async with client.stream("POST", "https://openrouter.ai/api/v1/chat/completions",
                                     headers=headers, json=payload) as r:
                r.raise_for_status()
                state["stage"] = "답변 수신"
                if not chat.stream or "application/json" in r.headers.get("content-type", ""):
                    body = json.loads(await r.aread())
                    text = decode_event(body, meta, state)
                    if text:
                        yield text
                    check_completion(state, True)
                    return
                ended = False
                async for line in r.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if not data:
                        continue
                    if data == "[DONE]":
                        ended = True
                        break
                    text = decode_event(json.loads(data), meta, state)
                    if text:
                        yield text
                check_completion(state, ended)
    except httpx.HTTPStatusError as err:
        code = err.response.status_code
        raise ReplyError(f"[HTTP {code}] " + upstream_error(code)) from None
    except httpx.TimeoutException:
        raise ReplyError("[TIMEOUT] 서버가 90초 동안 연결이나 다음 데이터를 기다렸습니다. 잠시 후 다시 시도해 주세요.") from None
    except httpx.HTTPError:
        raise ReplyError("[NETWORK] 서버가 OpenRouter와 통신하는 도중 연결에 문제가 발생했습니다. 네트워크 상태를 확인해 주세요.") from None
    except (ValueError, KeyError, TypeError, IndexError, AttributeError):
        raise ReplyError("[FORMAT] OpenRouter 응답 형식을 해석할 수 없습니다. 다른 모델이나 일반 응답 모드로 시도해 주세요.") from None


async def respond(chat, mock, prompt=PROMPT):
    state = dict(prompt=prompt, stage="모의 응답" if mock else "키 및 한도 확인", chars=0)
    meta = dict(searches=None, sources=[], cost=None, enabled=chat.web_search)
    if chat.stream:
        async def lines():
            try:
                async for piece in generate(chat, mock, meta, state):
                    yield json.dumps({"text": piece}) + "\n"
                yield json.dumps({"done": True, "meta": meta}) + "\n"
            except ReplyError as err:
                yield json.dumps(failure(err, chat, state, meta)) + "\n"
        return StreamingResponse(lines(), media_type="application/x-ndjson",
                                 headers={"X-Accel-Buffering": "no"})
    pieces = []
    try:
        async for text in generate(chat, mock, meta, state):
            pieces.append(text)
        return {"text": "".join(pieces), "meta": meta}
    except ReplyError as err:
        return JSONResponse(dict(failure(err, chat, state, meta), partial="".join(pieces)), status_code=502)


def local_request(request):
    host = request.headers.get("host", "").split(":")[0]
    return (request.client and request.client.host in ("127.0.0.1", "::1")
            and host in ("localhost", "127.0.0.1")
            and not any(h.startswith(("forwarded", "x-forwarded-")) for h in request.headers)
            and request.headers.get("sec-fetch-site", "same-origin") in ("same-origin", "none")
            and request.headers.get("origin", str(request.base_url).rstrip("/")) == str(request.base_url).rstrip("/"))


async def evaluate(model, question, previous, prompt, mock, previous_question=None, *, followup=None, first_answer=None):
    # A supplied fixture is local to this one question. It costs no extra turn.
    messages = []
    if previous:
        messages.extend([Message(role="user",content=previous_question or "이전 요청문을 보여 주세요."),
                         Message(role="assistant",content=previous)])
    messages.append(Message(role="user",content=question))
    if followup:
        messages.extend([Message(role="assistant",content=first_answer), Message(role="user",content=followup)])
    result = await respond(Chat(model=model, messages=messages), mock, prompt)
    return json.loads(result.body) if isinstance(result, JSONResponse) else result


def create_app(local=False, mock=True, eval_root=ROOT):
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @api.get("/")
    def home():
        return FileResponse(ROOT / "static/index.html")

    @api.get("/assets/{name}")
    def asset(name: str):
        if name not in ("app.js", "style.css", "paper.svg", "markdown-it.js", "markdown-it.LICENSE"):
            raise HTTPException(404)
        return FileResponse(ROOT / "static" / name)

    @api.get("/api/config")
    def config(request: Request):
        return dict(models=get_args(Model), prompt=PROMPT, mock=mock,
                    local=bool(local and local_request(request)))

    @api.post("/api/chat")
    async def chat(data: Chat):
        return await respond(data, mock)

    if local:
        from evaluation import register
        register(api, eval_root, get_args(Model), PROMPT, mock, evaluate, MAX_OUTPUT_TOKENS)

        @api.middleware("http")
        async def restrict(request: Request, call_next):
            if not local_request(request):
                return JSONResponse({}, status_code=404)
            return await call_next(request)

        @api.get("/api/usage")
        async def usage():
            if mock:
                return {"used": 0, "limit": 1}
            try:
                async with httpx.AsyncClient(timeout=10) as client:
                    result = await client.get("https://openrouter.ai/api/v1/key", headers=api_headers())
                    result.raise_for_status()
                    data = result.json()["data"]
                    return JSONResponse({"used": float(data["usage"]), "limit": float(data["limit"])},
                                        headers={"Cache-Control": "no-store"})
            except (ReplyError, httpx.HTTPError, ValueError, TypeError, KeyError):
                raise HTTPException(502, "사용량 조회 실패") from None

        api.get("/compare")(home)

        @api.post("/api/compare")
        async def compare(data: Comparison):
            return await respond(Chat(model=data.model, web_search=data.web_search, messages=[
                Message(role="user", content=data.question)]), mock)

    return api


# ASGI entry point always excludes the local comparison routes.
app = create_app(mock=os.getenv("USE_REAL_API") != "1")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(create_app(local=os.getenv("APP_ENV", "local") == "local",
                           mock=os.getenv("USE_REAL_API", "1") != "1"),
                host="127.0.0.1", port=8765, proxy_headers=False)
