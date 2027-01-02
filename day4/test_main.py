import json
import unittest
from unittest.mock import patch
from fastapi.testclient import TestClient
from main import app, create_app

BASE = 'http://127.0.0.1:8765'


class MockTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(create_app(local=True), base_url=BASE, client=('127.0.0.1', 1234))
        self.models = self.client.get('/api/config').json()['models']
        self.assertEqual(len(self.models), 8)

    def test_production(self):
        prod = TestClient(app, base_url=BASE, client=('127.0.0.1', 1234))
        self.assertFalse(prod.get('/api/config').json()['local'])
        self.assertEqual(prod.get('/compare').status_code, 404)
        self.assertEqual(prod.post('/api/compare', json={}).status_code, 404)

    def test_access(self):
        for path in ('/.env', '/assets/.env', '/main.py'):
            self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(self.client.get('/compare', headers={'x-forwarded-for':'127.0.0.1'}).status_code, 404)
        self.assertEqual(self.client.get('/compare').status_code, 200)

    @patch('main.dotenv_values', side_effect=AssertionError('Unexpected key access'))
    @patch('main.httpx.AsyncClient', side_effect=AssertionError('Unexpected outbound request'))
    def test_comparison(self, *_):
        for model in self.models:
            data = dict(model=model, question='/error ' + self.models[0])
            r = self.client.post('/api/compare', json=data)
            self.assertEqual(r.status_code, 502 if model == self.models[0] else 200)
            data['messages'] = []
            self.assertEqual(self.client.post('/api/compare', json=data).status_code, 422)

    def test_chat(self):
        data = dict(model=self.models[0], messages=[dict(role='user', content='화면 개선')], stream=True)
        r = self.client.post('/api/chat', json=data)
        events = [json.loads(line) for line in r.iter_lines()]
        self.assertTrue(events[-1]['done'])
        self.assertGreater(len(events), 2)
        answer = ''.join(e['text'] for e in events[:-1])
        data['stream'] = False
        data['messages'].extend([dict(role='assistant', content=answer), dict(role='user', content='검색창 확대')])
        text = self.client.post('/api/chat', json=data).json()['text']
        self.assertIn('화면 개선', text)
        self.assertIn('검색창 확대', text)
        data['model'] = 'unknown'
        self.assertEqual(self.client.post('/api/chat', json=data).status_code, 422)


class BudgetTests(unittest.IsolatedAsyncioTestCase):
    async def test_budget(self):
        from main import budget_slot, ReplyError
        from unittest.mock import AsyncMock, Mock
        client = Mock()
        client.get = AsyncMock(return_value=Mock())
        info = dict(limit=1, limit_reset=None, limit_remaining=0.015)
        client.get.return_value.json.return_value = {"data": info}
        async with budget_slot(client, {}, []):
            with self.assertRaises(ReplyError):
                async with budget_slot(client, {}, []):
                    self.fail()
        for limit, left, reset in [(1,0,None), (None,None,None), (2,1,None), (1,1,"daily")]:
            info.update(limit=limit, limit_remaining=left, limit_reset=reset)
            with self.assertRaises(ReplyError):
                async with budget_slot(client, {}, []):
                    self.fail()

    def test_models(self):
        client = TestClient(create_app(local=True, mock=False), base_url=BASE, client=('127.0.0.1', 1234))
        cfg = client.get('/api/config').json()
        self.assertFalse(cfg['mock'])
        self.assertEqual(cfg["models"][:4], ['openai/gpt-6-luna','anthropic/claude-haiku-5.5',
                                         'deepseek/deepseek-v4-flash','mistralai/mistral-5-flash'])
        self.assertEqual(client.post('/api/compare', json=dict(model='other', question='test')).status_code, 422)


class SearchTests(unittest.IsolatedAsyncioTestCase):
    async def test_search_and_concurrency(self):
        import asyncio
        import httpx
        import main
        original = httpx.AsyncClient
        payloads = []
        citation = dict(type='url_citation', url_citation=dict(url='https://example.org/', title='Test'))

        async def fake(req):
            await asyncio.sleep(.01)
            if req.method == 'GET':
                return httpx.Response(200, json={'data': dict(limit=1, limit_reset=None, limit_remaining=.99)})
            payload = json.loads(req.content)
            payloads.append(payload)
            msg = dict(content='ok')
            usage = {'cost': .001}
            if 'tools' in payload:
                usage['server_tool_use_details'] = {'web_search_requests': 1}
                msg['annotations'] = [citation, citation, dict(type='url_citation',url='javascript:bad')]
            if payload['stream']:
                events = [dict(choices=[dict(delta=msg)]), dict(choices=[],usage=usage)]
                return httpx.Response(200, text=''.join('data: '+json.dumps(e)+'\n\n' for e in events)+'data: [DONE]\n\n')
            return httpx.Response(200, json=dict(choices=[dict(message=msg)],usage=usage))

        def fake_client(**opts):
            return original(transport=httpx.MockTransport(fake), **opts)

        app = create_app(local=True, mock=False)
        async with original(transport=httpx.ASGITransport(app=app),base_url=BASE) as client:
            with patch('main.api_headers',return_value={}), patch('main.httpx.AsyncClient',fake_client):
                model = 'openai/gpt-6-luna'
                chat = dict(model=model,messages=[dict(role='user',content='hello')])
                r = await client.post('/api/chat',json=chat)
                self.assertIsNone(r.json()['meta']['searches'])
                self.assertNotIn('tools',payloads[0])
                self.assertEqual((await client.post('/api/chat',json=dict(chat,web_search='false'))).status_code,422)
                r = await client.post('/api/chat',json=dict(chat,stream=True,web_search=True))
                meta = json.loads(r.text.splitlines()[-1])['meta']
                self.assertEqual(meta['searches'],1)
                self.assertEqual(len(meta['sources']),1)
                self.assertEqual(meta['sources'][0]['url'],'https://example.org/')
                responses = await asyncio.gather(*(client.post('/api/compare',json={
                    'model':m,'question':'hello','web_search':True
                }) for m in main.get_args(main.Model)[:4]))
                for response in responses:
                    self.assertEqual(response.json()['meta'],meta)
                for data in payloads[1:]:
                    self.assertEqual(data['tools'][0]['type'],'openrouter:web_search')
                    self.assertEqual(data['tools'][0]['parameters']['max_uses'],1)
                self.assertEqual(main.pending_cents,0)


class DiagnosticsTests(unittest.TestCase):
    def test_reasons(self):
        import main
        for event, ended, code in [
            ({}, False, 'STREAM_EOF'),
            ({}, True, 'EMPTY_REPLY'),
            ({'choices':[{'delta':{'reasoning':'private'}}]}, True, 'REASONING_ONLY'),
            ({'choices':[{'finish_reason':'length'}]}, True, 'TOKEN_LIMIT'),
            ({'choices':[{'finish_reason':'content_filter'}]}, True, 'FILTERED'),
            ({'error':{'code':429, 'message':'private'}}, True, '429'),
        ]:
            with self.subTest(code=code):
                state = dict(chars=0)
                with self.assertRaisesRegex(main.ReplyError, code) as exc:
                    main.decode_event(event,dict(searches=None,sources=[]),state)
                    main.check_completion(state, ended)
                self.assertNotIn('private',str(exc.exception))
        main.check_completion(dict(chars=2,visible=True,finish='stop'),False)

    def test_partial(self):
        async def fail(chat, mock, meta, state):
            state.update(stage='답변 수신', chars=3, finish='length', output=2048)
            yield '답변중'
            from main import ReplyError
            raise ReplyError('[TOKEN_LIMIT]')
        client = TestClient(create_app())
        with patch('main.generate',fail):
            for stream in [True, False]:
                r = client.post('/api/chat',json=dict(model='openai/gpt-6-luna',stream=stream,
                    messages=[dict(role='user',content='test')]))
                if stream:
                    first, last = map(json.loads, r.text.splitlines())
                    self.assertEqual(first['text'],'답변중')
                else:
                    last=r.json()
                    self.assertEqual(last['partial'],'답변중')
                self.assertIn('2048토큰',last['error'])
                self.assertIn('답변 수신',last['error'])
