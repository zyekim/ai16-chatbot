import asyncio
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

import httpx
import main


class EvaluationTests(unittest.IsolatedAsyncioTestCase):
    async def test_local_only(self):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app),base_url="http://127.0.0.1") as c:
            for path in ["/api/eval","/local/evaluation.js","/.local-eval/datasets/original.json","/prompts/v2.txt"]:
                self.assertEqual((await c.get(path)).status_code,404)
            for path in ["/api/eval/v2","/api/eval/datasets","/api/eval/runs"]:
                self.assertEqual((await c.post(path,json={})).status_code,404)

    async def test_batch(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            (root/'prompts').mkdir()
            before=(main.ROOT/'prompts/v1.txt').read_bytes()
            app=main.create_app(local=True,mock=False,eval_root=root)
            original=httpx.AsyncClient
            sent=[]
            def fake(req):
                if req.method=='GET':
                    return httpx.Response(200,json={'data':dict(limit=1,limit_reset=None,limit_remaining=.95)})
                import json
                payload=json.loads(req.content)
                sent.append(payload)
                if payload['messages'][-1]['content']=='bad':
                    return httpx.Response(429)
                return httpx.Response(200,json=dict(choices=[dict(message=dict(content='ok'))],
                    usage=dict(prompt_tokens=22,completion_tokens=5,cost=.00001)))
            async with original(transport=httpx.ASGITransport(app=app),base_url="http://127.0.0.1") as c:
                with patch('main.api_headers',return_value={}),patch('main.httpx.AsyncClient',
                        lambda **kw: original(transport=httpx.MockTransport(fake))):
                    async def batch(version,models,mock):
                        payload=dict(dataset=key,models=models,version=version,count=len(items)*len(models),
                                     prompt=main.PROMPT if version=='v1' else 'version two',mock=mock)
                        r=await c.post('/api/eval/runs',json=payload)
                        self.assertEqual(r.status_code,200)
                        url='/api/eval/runs/'+r.json()['id']
                        for _ in range(100):
                            data=(await c.get(url)).json()
                            if not data['active']:
                                return data
                            await asyncio.sleep(.01)
                        self.fail('unfinished')
                    items=[dict(id='Q1',question='good',expected='secret1',fail='secret2'),
                           dict(id='Q2',question='bad',expected='secret3',fail='secret4')]
                    key=(await c.post('/api/eval/datasets',json=dict(name='Test',items=items))).json()['id']
                    models=list(main.get_args(main.Model)[:4])
                    self.assertEqual(len((await batch('v1',models,True))['results']),8)
                    self.assertFalse(sent)
                    first=await batch('v1',models,False)
                    self.assertEqual(len(sent),8)
                    self.assertEqual(sum(r['success'] for r in first['results']),4)
                    await c.post('/api/eval/v2',json=dict(prompt='version two'))
                    second=await batch('v2',models[:1],False)
                    self.assertEqual(len(sent),10)
                    good=next(r for r in second['results'] if r['success'])
                    self.assertEqual(good['meta']['prompt_tokens'],22)
                    self.assertEqual(good['meta']['completion_tokens'],5)
                    self.assertEqual(good['meta']['cost'],.00001)
                    self.assertGreaterEqual(good['ms'],0)
                    for i,payload in enumerate(sent):
                        self.assertNotIn('secret',str(payload))
                        self.assertEqual(len(payload['messages']),2)
                        self.assertEqual(payload['messages'][0]['content'],main.PROMPT if i<8 else 'version two')
                    await c.post('/api/eval/v2',json=dict(prompt='new revision'))
                    self.assertEqual((await c.get('/api/eval/runs/'+second['id'])).json()['prompt'],'version two')
                    self.assertEqual(len((await c.get('/api/eval')).json()['runs']),3)
                    self.assertEqual(len(sent),10)
                    self.assertEqual((main.ROOT/'prompts/v1.txt').read_bytes(),before)

    async def test_followup(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            calls=[]
            async def fake(chat, mock, prompt):
                self.assertTrue(mock)
                msgs=[m.content for m in chat.messages]
                calls.append((chat.model,msgs))
                if chat.model==models[0] and msgs==['first']:
                    await asyncio.sleep(.015)
                    return {'error':'failed'}
                return {'text':'reply '+chat.model}
            models=list(main.get_args(main.Model)[:3])
            app=main.create_app(local=True,mock=True,eval_root=root)
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://127.0.0.1") as c:
                with patch('main.respond',fake):
                    items=[dict(id='Q05',question='first',expected='secret',fail='secret'),
                           dict(id='Q06',question='next',previous='Q05',expected='secret',fail='secret')]
                    key=(await c.post('/api/eval/datasets',json=dict(name='linked',items=items))).json()['id']
                    run=await c.post('/api/eval/runs',json=dict(dataset=key,version='v1',models=models,
                                                              prompt=main.PROMPT,count=6,mock=True))
                    for _ in range(100):
                        data=(await c.get('/api/eval/runs/'+run.json()['id'])).json()
                        if not data['active']:
                            break
                        await asyncio.sleep(.01)
                    self.assertEqual(len(calls),5)
                    self.assertEqual(len(data['results']),6)
                    self.assertEqual([r['model'] for r in data['results'] if r['skipped']],[models[0]])
                    for model in models[1:]:
                        self.assertIn((model,['first','reply '+model,'next']), calls)

    async def test_review_and_selective_retest(self):
        import json
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            store=root/'.local-eval'
            for directory in (root/'prompts',store/'datasets',store/'runs'):
                directory.mkdir(parents=True,exist_ok=True)
            models=list(main.get_args(main.Model)[:2])
            items=[dict(id=q,question=q+' example',expected='private',fail='private',
                        previous='Q05' if q=='Q06' else '') for q in ('Q01','Q05','Q06')]
            (store/'datasets/original.json').write_text(json.dumps(dict(name='test',items=items)))
            source='a'*32
            path=store/'runs'/(source+'.json')
            raw=json.dumps(dict(id=source,dataset='original',results=[
                dict(item=i['id'],model=m,text='old') for i in items for m in models]))
            path.write_text(raw)
            app=main.create_app(local=True,mock=True,eval_root=root)
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://127.0.0.1') as c:
                url='/api/eval/runs/'+source
                targets=[dict(item='Q06',model=models[0]),dict(item='Q01',model=models[1])]
                for grade in ('통과','보류','실패'):
                    entry=dict(**targets[0],verdict=grade,memo='local note',selected=True)
                    self.assertEqual((await c.post(url+'/review',json=entry)).status_code,200)
                self.assertEqual((await c.get(url)).json()['reviews'],[entry])
                self.assertEqual(path.read_text(),raw)
                await c.post('/api/eval/v2',json={'prompt':'changed'})
                args=dict(source=source,targets=targets,dataset='original',models=models,version='v2',
                          mock=True,count=2,prompt='changed')
                self.assertEqual((await c.post('/api/eval/runs',json=args)).status_code,409)
                args['count']=3
                run=(await c.post('/api/eval/runs',json=args)).json()
                for _ in range(100):
                    data=(await c.get('/api/eval/runs/'+run['id'])).json()
                    if not data['active']:
                        break
                    await asyncio.sleep(.01)
                self.assertEqual({(r['item'],r['model']) for r in data['results']},
                                 {('Q05',models[0]),('Q06',models[0]),('Q01',models[1])})
                self.assertNotIn('local note',json.dumps(data))
                self.assertEqual(path.read_text(),raw)

    async def test_versions_and_followup(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            app=main.create_app(local=True,mock=True,eval_root=root)
            sent=[]
            async def fake(chat,mock,prompt):
                sent.append(([m.content for m in chat.messages],prompt))
                return dict(text="reply",meta=dict(prompt_tokens=10,completion_tokens=20,cost=.001))
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://127.0.0.1') as c:
                for v in ('v2','v3','v4'):
                    result=await c.post('/api/eval/versions',json=dict(prompt='saved '+v))
                    self.assertEqual(result.json()['version'],v)
                self.assertEqual((await c.post('/api/eval/v2',json=dict(prompt='overwrite'))).status_code,409)
                self.assertEqual((await c.get('/api/eval')).json()['versions']['v2'],'saved v2')
                item=dict(id='1',kind='test',origin='private',question='question',followup='followup',
                          criterion='private',expected='private',fail='private')
                key=(await c.post('/api/eval/datasets',json=dict(name='Test',items=[item]))).json()['id']
                args=dict(dataset=key,models=['openai/gpt-6-luna'],version='v3',count=1,prompt='saved v3')
                self.assertEqual((await c.post('/api/eval/runs',json=args)).status_code,409)
                args['count']=2
                with patch('main.respond',fake):
                    run=(await c.post('/api/eval/runs',json=args)).json()
                    for _ in range(100):
                        data=(await c.get('/api/eval/runs/'+run['id'])).json()
                        if not data['active']:
                            break
                        await asyncio.sleep(.01)
                self.assertEqual(sent,[(['question'],'saved v3'),(['question','reply','followup'],'saved v3')])
                self.assertEqual(data['results'][0]['meta']['prompt_tokens'],20)
                self.assertEqual(data['results'][0]['meta']['cost'],.002)
