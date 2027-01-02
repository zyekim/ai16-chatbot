import json
import os
from pathlib import Path
from typing import Literal

import httpx
from dotenv import dotenv_values
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, StreamingResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, field_validator

from admin import usage_summary

ROOT = Path(__file__).parent
FREE = "openrouter/free"
FREE_LIMIT = 8192
PAID_LIMIT = 2048
PAID_DEFAULT = 512
ALL = ["temperature", "top_k", "top_p", "max_tokens"]
# OpenRouter /api/v1/models supported_parameters, limited to controls shown in the UI.
MODELS = {
    FREE: ("무료 자동 선택", ALL),
    "openai/gpt-6.3-astra": ("GPT-6.3 Astra", ["max_tokens"]),
    "anthropic/claude-opus-5.6": ("Claude Opus 5.6", ["max_tokens"]),
    "deepseek/deepseek-v4.1-flash-1214": ("DeepSeek V4.1 Flash 1214", ALL),
    "mistralai/mistral-5-flash": ("Mistral 5 Flash", ["top_p", "max_tokens"]),
}
BATTLE_MODELS = {
    "google/gemma-4-31b-it:free": "Gemma 4 31B",
    "nvidia/nemotron-3.5-lightning:free": "Nemotron 3.5 Lightning",
    "z-ai/glm-5.3:free": "GLM 5.3",
    **{mid: title for mid, (title, _) in MODELS.items() if mid != FREE},
}
app = FastAPI()
app.mount("/static", StaticFiles(directory=ROOT / "static"), name="static")


@app.get("/")
def home():
    return FileResponse(ROOT / "static/index.html")


@app.get("/api/models")
def models():
    return [{"id": mid, "label": label, "options": opts, "paid": mid != FREE,
             "limit": FREE_LIMIT if mid == FREE else PAID_LIMIT,
             "default_tokens": FREE_LIMIT if mid == FREE else PAID_DEFAULT}
            for mid, (label, opts) in MODELS.items()]


class Message(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=65536)


class Chat(BaseModel):
    model_config = ConfigDict(extra="forbid")
    model: str = FREE
    stream: bool = True
    messages: list[Message] = Field(min_length=1, max_length=20)
    temperature: float = Field(default=0.7, ge=0, le=2)
    top_k: int = Field(default=40, ge=1, le=100)
    top_p: float = Field(default=0.9, gt=0, le=1)
    max_tokens: int = Field(default_factory=lambda data: FREE_LIMIT if data.get("model") == FREE else PAID_DEFAULT,
                            ge=64, le=FREE_LIMIT)

    @field_validator("max_tokens")
    @classmethod
    def check_limit(cls, value, info):
        if info.data.get("model") != FREE and value > PAID_LIMIT:
            raise ValueError("유료 모델 출력 한도 초과")
        return value

    @field_validator("model")
    @classmethod
    def allowed(cls, value):
        if value not in MODELS:
            raise ValueError("지원하지 않는 모델")
        return value

    def payload(self):
        options = {key: getattr(self, key) for key in MODELS[self.model][1]}
        return {"model": self.model, "stream": self.stream, **options, "messages": [
            {"role": "system", "content": "기본적으로 한국어로 친절하고 정확하게 답하세요. 요청한 언어와 형식을 지키세요."},
            *[m.model_dump() for m in self.messages],
        ]}


def api_key():
    key = os.getenv("OPENROUTER_API_KEY")
    if not key and not os.getenv("VERCEL"):
        key = dotenv_values(ROOT / ".env", interpolate=False).get("OPENROUTER_API_KEY")
    return (key or "").strip()


async def generate(body, key):
    async with httpx.AsyncClient(timeout=90, trust_env=False) as client:
        async with client.stream("POST", "https://openrouter.ai/api/v1/chat/completions",
                                 headers={"Authorization": f"Bearer {key}"}, json=body) as res:
            res.raise_for_status()
            if not body["stream"]:
                await res.aread()
                yield res.json()
                return
            async for line in res.aiter_lines():
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    return
                if data:
                    yield json.loads(data)
            raise ValueError("incomplete stream")


async def events(body, key):
    sent = False
    truncated = False
    try:
        async for item in generate(body, key):
            if item.get("error"):
                raise ValueError()
            if item.get("model"):
                yield {"model": item["model"]}
            if isinstance(item.get("usage"), dict):
                counts = {name: value for name, value in item["usage"].items()
                          if name in ("prompt_tokens", "completion_tokens", "total_tokens")
                          and type(value) is int and value >= 0}
                if counts:
                    yield {"usage": counts}
            if not item.get("choices"):
                continue
            choice = item["choices"][0]
            if choice.get("finish_reason") == "length":
                truncated = True
            if choice.get("error") or choice.get("finish_reason") == "error":
                raise ValueError()
            text = (choice.get("delta") or choice.get("message") or {}).get("content")
            if text:
                sent = True
                yield {"text": text}
        if not sent and truncated:
            yield {"error": "length"}
            return
        if not sent:
            raise ValueError()
        yield {"done": True, "truncated": truncated}
    except httpx.HTTPStatusError as exc:
        yield {"error": exc.response.status_code}
    except httpx.TimeoutException:
        yield {"error": 504}
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError, IndexError):
        yield {"error": 502}


@app.post("/api/chat")
async def chat(req: Chat):
    last = req.messages[-1]
    if last.role != "user" or not last.content.strip() or len(last.content) > 4000:
        raise HTTPException(400)
    return stream_reply(req.payload())


@app.get("/battle")
def battle_page():
    return FileResponse(ROOT / "static/battle.html")


@app.get("/api/battle/models")
def battle_models():
    return [{"id": mid, "label": label, "paid": mid in MODELS}
            for mid, label in BATTLE_MODELS.items()]


class Battle(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    model: str
    question: str = Field(min_length=1, max_length=2000)
    max_tokens: Literal[256, 512, 1024, 2048] = 512


@app.post("/api/battle")
async def battle(req: Battle):
    if req.model not in BATTLE_MODELS:
        raise HTTPException(400)
    return stream_reply({
        "model": req.model, "stream": True, "max_tokens": req.max_tokens,
        "messages": [
            {"role": "system", "content": "기본적으로 한국어로 간결하게 답하세요. 요청한 언어와 형식을 지키세요."},
            {"role": "user", "content": req.question},
        ],
    })


def stream_reply(body):
    key = api_key()
    if not key:
        raise HTTPException(503, "OPENROUTER_API_KEY 설정을 확인하세요.")

    async def lines():
        async for event in events(body, key):
            yield json.dumps(event, ensure_ascii=False) + "\n"

    return StreamingResponse(lines(), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@app.get("/usage")
def usage_page():
    return FileResponse(ROOT / "admin.html", headers={
        "Content-Security-Policy": "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; "
                                   "script-src 'self' 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'",
        "Referrer-Policy": "no-referrer",
    })


@app.get("/chart.js")
def chart():
    return FileResponse(ROOT / "chartjs/chart.umd.min.js", media_type="text/javascript")


@app.get("/api/usage")
async def usage():
    result = await usage_summary(api_key())
    if isinstance(result, JSONResponse):
        return result
    return JSONResponse(result, headers={"Cache-Control": "public, max-age=0, s-maxage=10"})
