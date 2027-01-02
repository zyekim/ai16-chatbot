# ai-16

| 프로젝트 | 주요 기능 | 로컬 실행 |
| --- | --- | --- |
| [Day 3](day3/) | AI 챗봇, 모델 배틀, 로컬 프롬프트 실험실과 A/B 비교 | `cd day3` 후 `python dev_lab.py` |
| [Day 4 · Promptly](day4/README.md) | 요청문 제작기, 웹 검색, 프롬프트 버전 관리, 멀티턴 평가와 재시험 | `cd day4` 후 `APP_ENV=local USE_REAL_API=0 python main.py` |

각 폴더에서 실행 전에 별도의 가상환경을 만들고 의존성을 설치하세요.

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m unittest -q
```

실제 모델을 사용하려면 해당 폴더의 `.env`에 `OPENROUTER_API_KEY`를 설정하세요. 실제 호출 시 비용이 발생할 수 있습니다. Day 4의 위 명령은 모의 모드로 시작합니다. 평가 데이터, 실행 결과, 개인 메모와 추가 프롬프트 버전은 로컬에만 보관합니다.
