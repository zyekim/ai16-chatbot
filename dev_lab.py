"""Run locally with .venv/Scripts/python.exe dev_lab.py. Never mounted by app.py."""
import json
import math
import os
from time import perf_counter
from typing import Literal

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from app import ROOT, Chat, MODELS, api_key, events, generate, app

PORT = 8000
ORIGIN = f"http://127.0.0.1:{PORT}"
DEEPSEEK = "deepseek/deepseek-v4.1-flash-1214"
MISTRAL = "mistralai/mistral-5-flash"
ASSETS = ROOT / "developer"


class Experiment(Chat):
    model: Literal[DEEPSEEK, MISTRAL]
    instruction: str = Field(default="", max_length=12000)
    quick: bool = False

    def payload(self):
        body = super().payload()
        if self.instruction.strip():
            body["messages"][0]["content"] = self.instruction
        if self.quick:
            body["reasoning"] = {"effort": "none" if self.model == DEEPSEEK else "low"}
        return body


class Comparison(BaseModel):
    model_config = ConfigDict(extra="forbid")
    model: Literal[DEEPSEEK, MISTRAL]
    instruction: str = Field(max_length=12000)
    question: str = Field(min_length=1, max_length=4000)
    max_tokens: Literal[512, 1024, 2048]


def comparison_usage(item):
    usage = item.get("usage")
    if not isinstance(usage, dict):
        return {}
    result = {}
    for name in ("prompt_tokens", "completion_tokens", "total_tokens"):
        value = usage.get(name)
        if type(value) is int and value >= 0:
            result[name] = value
    cost = usage.get("cost")
    if type(cost) in (int, float) and cost >= 0 and math.isfinite(cost):
        result["cost"] = cost
    return result


def create_lab(port=PORT):
    host = f"127.0.0.1:{port}"
    origin = f"http://{host}"
    lab = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @lab.middleware("http")
    async def loopback(request: Request, call_next):
        h = request.headers
        if (os.getenv("VERCEL") or os.getenv("VERCEL_ENV")
                or not request.client or request.client.host != "127.0.0.1"
                or h.get("host") != host
                or any(k.startswith(("forwarded", "x-forwarded-", "x-real-ip")) for k in h)
                or (h.get("sec-fetch-site", "none") not in {"same-origin", "none"}
                    and not (request.method == "GET" and request.url.path in {"/", "/dev", "/dev/"}
                             and h.get("sec-fetch-mode") == "navigate"))
                or h.get("origin", origin) != origin
                or (request.method == "POST" and h.get("origin") != origin)):
            return JSONResponse({}, status_code=403)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Content-Type-Options"] = "nosniff"
        if request.url.path.startswith(("/dev", "/api/dev")) or (port == 8017 and request.url.path == "/"):
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
            )
        return response

    @lab.exception_handler(RequestValidationError)
    async def invalid_request(request, exc):
        return JSONResponse({}, status_code=422)

    @lab.get("/dev")
    @lab.get("/dev/")
    def home():
        return FileResponse(ASSETS / "index.html")

    if port == 8017:
        lab.get("/")(home)

    @lab.get("/dev/lab.js")
    def script():
        return FileResponse(ASSETS / "lab.js", media_type="text/javascript")

    @lab.get("/dev/lab.css")
    def styles():
        return FileResponse(ASSETS / "lab.css", media_type="text/css")

    @lab.get("/dev/compare.js")
    def comparison_script():
        return FileResponse(ASSETS / "compare.js", media_type="text/javascript")

    @lab.get("/api/dev/models")
    def models():
        return [{"id": mid, "name": MODELS[mid][0]} for mid in (DEEPSEEK, MISTRAL)]

    @lab.post("/api/dev/compare")
    async def compare(req: Comparison):
        if not req.question.strip():
            raise HTTPException(400)
        key = api_key()
        if not key:
            raise HTTPException(503)
        body = Experiment(model=req.model, instruction=req.instruction, quick=True,
                          stream=False, max_tokens=req.max_tokens,
                          messages=[{"role": "user", "content": req.question}]).payload()
        started = perf_counter()
        try:
            async for item in generate(body, key):
                elapsed = round((perf_counter() - started) * 1000)
                choice = item["choices"][0]
                if item.get("error") or choice.get("error") or choice.get("finish_reason") == "error":
                    raise HTTPException(502)
                text = (choice.get("message") or {}).get("content") or ""
                truncated = choice.get("finish_reason") == "length"
                if not isinstance(text, str) or (not text.strip() and not truncated):
                    raise HTTPException(502)
                return {"text": text, "elapsed_ms": elapsed, "truncated": truncated,
                        "usage": comparison_usage(item)}
        except httpx.HTTPStatusError as exc:
            raise HTTPException(exc.response.status_code) from None
        except httpx.TimeoutException:
            raise HTTPException(504) from None
        except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError, IndexError):
            raise HTTPException(502) from None
        raise HTTPException(502)

    @lab.post("/api/dev/{action}")
    async def experiment(action: Literal["preview", "chat"], req: Experiment):
        last = req.messages[-1]
        if last.role != "user" or not last.content.strip() or len(last.content) > 4000:
            raise HTTPException(400)
        body = req.payload()
        if action == "preview":
            return {"messages": body["messages"]}
        key = api_key()
        if not key:
            raise HTTPException(503)

        async def lines():
            inspected = False
            try:
                async for event in events(body, key):
                    if not inspected and "error" not in event:
                        yield json.dumps({"messages": body["messages"]}, ensure_ascii=False) + "\n"
                        inspected = True
                    if "model" not in event:
                        yield json.dumps(event, ensure_ascii=False) + "\n"
            except Exception:
                # Provider exceptions can include headers or request details.
                yield '{"error":502}\n'

        return StreamingResponse(lines(), media_type="application/x-ndjson")

    # Only this loopback launcher combines the lab with the user application.
    lab.mount("/", app)
    return lab


if __name__ == "__main__":
    import sys
    import uvicorn
    if os.getenv("VERCEL") or os.getenv("VERCEL_ENV"):
        raise SystemExit("Local use only")
    port = 8017 if "--legacy" in sys.argv else PORT
    uvicorn.run(create_lab(port), host="127.0.0.1", port=port, proxy_headers=False, access_log=False)
