import json
import os
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from app import Chat, app
from dev_lab import DEEPSEEK, MISTRAL, ORIGIN, Experiment, create_lab

MESSAGES = [{"role": "user", "content": "첫 질문"},
            {"role": "assistant", "content": "답"},
            {"role": "user", "content": "다음 질문"}]


class LabTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(create_lab(), base_url=ORIGIN, client=("127.0.0.1", 1000),
                                 headers={"origin": ORIGIN})
        self.body = dict(model=DEEPSEEK, messages=MESSAGES)
        key = patch("dev_lab.api_key", return_value="fake-test-key")
        self.key = key.start()
        self.addCleanup(key.stop)

    def test_default(self):
        self.assertEqual(Experiment(**self.body).payload(), Chat(**self.body).payload())
        expected = Chat(**self.body).payload()["messages"]
        for instruction in ("", " \n "):
            r = self.client.post("/api/dev/preview", json=dict(self.body, instruction=instruction))
            self.assertEqual(r.json()["messages"], expected)
        self.key.assert_not_called()

    def test_transport(self):
        client = httpx.AsyncClient
        def reply(request):
            sent.append(json.loads(request.content))
            if stream:
                return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n')
            return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}]})

        for model, stream in [(DEEPSEEK, True), (MISTRAL, False)]:
            sent = []
            body = dict(self.body, model=model, stream=stream, instruction=" 한 단어로 ", quick=True)
            preview = self.client.post("/api/dev/preview", json=body).json()["messages"]
            with patch("app.httpx.AsyncClient", side_effect=lambda **kw: client(
                    transport=httpx.MockTransport(reply), **kw)):
                r = self.client.post("/api/dev/chat", json=body)
            self.assertEqual(len(sent), 1)
            self.assertEqual(sent[0]["messages"], [{"role": "system", "content": body["instruction"]}, *MESSAGES])
            self.assertEqual(sent[0]["messages"], preview)
            self.assertEqual(sent[0]["model"], model)
            self.assertEqual(sent[0]["stream"], stream)
            self.assertEqual(sent[0]["reasoning"], {"effort": "none" if model == DEEPSEEK else "low"})
            self.assertEqual(sent[0]["max_tokens"], 512)
            self.assertNotIn("quick", sent[0])
            self.assertNotIn("fake-test-key", r.text)
            rows = [json.loads(line) for line in r.text.splitlines()]
            self.assertEqual(rows[0], {"messages": preview})
            self.assertTrue(rows[-1]["done"])

    def test_compare(self):
        client = httpx.AsyncClient
        sent = []

        def reply(request):
            sent.append(json.loads(request.content))
            usage = {"prompt_tokens": 0, "completion_tokens": 15, "cost": 0.000021,
                     "private_metadata": "hidden"} if len(sent) == 1 else {}
            return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}], "usage": usage})

        payload = dict(model=MISTRAL, question="질문", instruction="A", max_tokens=2048)
        with patch("app.httpx.AsyncClient", side_effect=lambda **kw: client(
                transport=httpx.MockTransport(reply), **kw)):
            first = self.client.post("/api/dev/compare", json=payload)
            second = self.client.post("/api/dev/compare", json=dict(payload, instruction="B"))
        self.assertEqual(first.json()["usage"], {"prompt_tokens": 0, "completion_tokens": 15, "cost": 0.000021})
        self.assertGreaterEqual(first.json()["elapsed_ms"], 0)
        self.assertEqual(second.json()["usage"], {})
        self.assertNotIn("fake-test-key", first.text)
        self.assertEqual(len(sent), 2)
        for instruction, body in zip("AB", sent):
            self.assertEqual(body.pop("messages"), [{"role": "system", "content": instruction},
                                                   {"role": "user", "content": "질문"}])
        self.assertEqual(sent[0], sent[1])
        self.assertFalse(sent[0]["stream"])

    def test_compare_rejects_history_and_external_access(self):
        path = "/api/dev/compare"
        payload = dict(model=DEEPSEEK, question="질문", instruction="", max_tokens=512)
        self.assertEqual(TestClient(app).post(path, json=payload).status_code, 404)
        for changes in (dict(messages=MESSAGES), dict(model="openrouter/free"), dict(max_tokens=8192)):
            self.assertEqual(self.client.post(path, json={**payload, **changes}).status_code, 422)
        with patch.dict(os.environ, VERCEL_ENV="production"):
            self.assertEqual(self.client.post(path, json=payload).status_code, 403)
        self.assertEqual(self.client.post(path, headers={"origin":"null"}, json=payload).status_code, 403)
        self.key.assert_not_called()

    def test_access(self):
        for path in ["/dev", "/dev/", "/dev/lab.js", "/dev/lab.css", "/dev/compare.js", "/api/dev/models"]:
            self.assertEqual(self.client.get(path).status_code, 200)
            self.assertEqual(TestClient(create_lab(), base_url=ORIGIN).get(path).status_code, 403)
            with patch.dict(os.environ, VERCEL="1"):
                self.assertEqual(self.client.get(path).status_code, 403)
        for headers in [{"origin": "null"}, {"host": "example.org"}, {"x-forwarded-for": "127.0.0.1"}]:
            self.assertEqual(self.client.post("/api/dev/chat", headers=headers, json=self.body).status_code, 403)
        del self.client.headers["origin"]
        self.assertEqual(self.client.post("/api/dev/chat", json=self.body).status_code, 403)
        public = TestClient(app)
        self.assertEqual(public.get("/dev").status_code, 404)
        self.assertEqual(public.get("/dev/lab.js").status_code, 404)
        self.assertEqual(public.post("/api/dev/chat", json=self.body).status_code, 404)
        self.assertEqual(public.get("/developer/index.html").status_code, 404)
        self.key.assert_not_called()

    def test_reject(self):
        for change in [dict(model="openrouter/free"), dict(messages=[{"role":"system","content":"extra"}, *MESSAGES])]:
            r = self.client.post("/api/dev/chat", json={**self.body, **change})
            self.assertEqual(r.status_code, 422)
        self.key.assert_not_called()
