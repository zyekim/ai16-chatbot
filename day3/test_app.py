import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from app import app, FREE, MODELS, ALL

client = TestClient(app)
question = [{"role":"user","content":"심야 라면집 이름을 세 개 추천해 줘."}]


class Tests(unittest.TestCase):
    @patch("app.api_key", return_value="mock")
    def test_battle(self, _):
        catalog = client.get("/api/battle/models").json()
        self.assertEqual(len(catalog), 7)
        self.assertTrue(all(m["id"].endswith(":free") for m in catalog if not m["paid"]))

        async def fake(body, key):
            self.assertTrue(body["stream"])
            self.assertEqual(body["messages"][-1]["content"], "질문")
            yield {"choices":[{"delta":{"content":"답"}}]}
            yield {"choices":[], "usage":{"prompt_tokens":8, "completion_tokens":4,
                                          "total_tokens":12, "private":"hidden"}}

        with patch("app.generate", fake):
            for m in catalog:
                result = client.post("/api/battle", json={"model":m["id"], "question":"질문"})
                self.assertIn('"total_tokens": 12', result.text)
                self.assertNotIn("hidden", result.text)
        for model, text, status in [("invalid","질문",400),(catalog[0]["id"],"   ",422)]:
            self.assertEqual(client.post("/api/battle", json={"model":model,"question":text}).status_code,status)

    @patch("app.api_key", return_value="test-only")
    def test_usage_public_fields(self, _):
        values = dict(limit=1, limit_remaining=.75, usage=.25, usage_daily=.1,
                      usage_weekly=.2, usage_monthly=.25)
        data = dict(values, limit_reset=None, label="PRIVATE", email="PRIVATE")
        with patch("admin.httpx.AsyncClient.get", return_value=httpx.Response(200, json={"data":data})):
            result = client.get("/api/usage").json()
            self.assertTrue(result.pop("checked"))
            self.assertEqual(result, dict(values, reset=None))
        with patch("admin.httpx.AsyncClient.get", return_value=httpx.Response(401, text="PRIVATE")):
            response = client.get("/api/usage")
            self.assertEqual(response.status_code, 401)
            self.assertEqual(response.json(), {})

    def test_token_limits(self):
        from app import Chat
        self.assertEqual(Chat(messages=question).payload()["max_tokens"], 8192)
        for model in set(MODELS) - {FREE}:
            self.assertEqual(Chat(model=model, messages=question).payload()["max_tokens"], 512)
            with self.assertRaises(ValueError):
                Chat(model=model, messages=question, max_tokens=8192)

    @patch("app.api_key", return_value="mock")
    def test_length(self, _):
        async def truncated(body, key):
            yield {"choices":[{"delta":{"content":"일부"}}]}
            yield {"choices":[{"delta":{}, "finish_reason":"length"}]}
        with patch("app.generate", truncated):
            result = client.post("/api/chat", json={"messages":question})
            self.assertIn('"truncated": true', result.text)

    def test_models(self):
        self.assertEqual(client.get("/api/models").json()[0]["id"], FREE)
        self.assertEqual(len(MODELS), 5)
        self.assertEqual(client.get("/.env").status_code, 404)
        self.assertEqual(client.post("/api/chat", json={"model":"unknown", "messages":question}).status_code, 422)

    @patch("app.api_key", return_value="mock")
    def test_chat(self, _):
        real = httpx.AsyncClient
        for mid, (_, supported) in MODELS.items():
            for stream in (True, False):
                def fake(request):
                    import json
                    data = json.loads(request.content)
                    self.assertEqual(data["model"], mid)
                    self.assertEqual(data["stream"], stream)
                    self.assertEqual(set(data).intersection(ALL), set(supported))
                    self.assertEqual(data["messages"][1:], question)
                    if stream:
                        return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"응답"}}]}\n\ndata: [DONE]\n\n')
                    return httpx.Response(200, json={"choices":[{"message":{"content":"응답"}}]})
                with patch("app.httpx.AsyncClient", return_value=real(transport=httpx.MockTransport(fake))):
                    result = client.post("/api/chat", json={"model":mid,"stream":stream,"messages":question})
                    self.assertIn('응답', result.text)
                    self.assertIn('"done": true', result.text)

    @patch("app.api_key", return_value="")
    def test_missing_key(self, _):
        self.assertEqual(client.post("/api/chat", json={"messages":question}).status_code, 503)
