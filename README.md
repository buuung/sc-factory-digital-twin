# 자율팹팹 | OpenFab

**아주대학교 「아주마스터클래스 2026-2」 자율팹팹 팀의 프로젝트 결과물을 개발하고 기록하는 저장소입니다.**

> 반도체 공장을 컴퓨터 안에 작게 만들고(OpenFab), 실험을 자동으로 돌리는 하네스를 붙인 뒤, AI Agent가 그 하네스로 병목을 찾게 만듭니다. 마지막에 3D 디지털 트윈을 맛보기로 붙입니다.

> 현재 단계: 시뮬레이터·하네스가 동작하고, AI Agent의 도구 호출 루프와 자동 채점까지 구현했습니다. 공정별 장비 수·처리시간은 명민 조사값 v0.1([docs/process_params.md](docs/process_params.md))입니다. Agent는 가짜 모델로만 테스트했고 실제 API로 시험 문제를 푼 기록은 아직 없습니다. 디지털 트윈은 입력이 될 장비 상태 타임라인까지만 있습니다.

## 프로젝트 정보

| 항목 | 내용 |
| --- | --- |
| 프로그램 | 아주대학교 아주마스터클래스 2026-2 |
| 팀명 | 자율팹팹 |
| 프로젝트 | OpenFab: 반도체 생산 시뮬레이터와 실험 하네스, 하네스를 도구로 쓰는 AI Agent |
| 활동 기간 | 2026년 9월 ~ 2027년 1월 (1인당 주 3~4시간, 시험 기간은 쉼) |
| 팀원 | 김명민, 김현준 |
| 저장소 | [buuung/sc-factory-digital-twin](https://github.com/buuung/sc-factory-digital-twin) |

## 왜 하는가

- **명민**: 반도체 제조 AI · Autonomous Fab(스스로 판단하는 공장)이 실제로 어떻게 돌아가는지 작게라도 직접 이해합니다.
- **현준**: 장비의 상태·이벤트를 소프트웨어로 모델링하는 임베디드 관점을 공장 전체로 넓히고, 시뮬레이터·하네스·Agent를 직접 만듭니다.

## 비유로 이해하기: 놀이공원

| 놀이공원                          | OpenFab                                  |
| ----------------------------- | ---------------------------------------- |
| 손님 무리                         | **Lot** (웨이퍼 묶음)                         |
| 놀이기구 5개를 순서대로 탐               | 공정 5개를 순서대로 지남 (포토 → 식각 → 증착 → CMP → 검사) |
| 놀이기구가 꽉 차면 줄을 섬               | 장비가 바쁘면 **대기열**에서 기다림                    |
| 줄이 제일 긴 놀이기구                  | **병목** 공정                                |
| "그 놀이기구를 하나 더 만들면 줄이 얼마나 줄까?" | "병목 공정에 장비를 추가하면 생산량이 얼마나 늘까?"           |

## 핵심 질문

- **반도체 제조**: 어느 공정이 병목이고, 장비를 어디에 추가해야 생산량이 가장 많이 늘까? 왜 그런지 데이터로 설명할 수 있을까?
- **AI**: AI가 하네스로 실험을 계획·실행하고 근거를 들어 판단할 수 있을까? 데이터가 없을 때는 지어내지 않고 "모른다"고 말할 수 있을까?

## 전체 구조 · 4층

```mermaid
flowchart BT
    SIM["[1] 시뮬레이터<br/>Lot이 5개 공정을 지나가는 가상 공장"]
    HARNESS["[2] 하네스<br/>조건표 → 반복 실행 → 결과 CSV·그래프"]
    AGENT["[3] AI Agent<br/>실험 계획 → 사람 승인 → 실행 → 해석"]
    TWIN["[4] 디지털 트윈<br/>3D 장면에 장비 상태 표시"]
    SIM --> HARNESS
    HARNESS -->|"도구로 사용"| AGENT
    HARNESS --> TWIN
```

| 층          | 하는 일                                                         | 우선순위 | 상태           |
| ---------- | ------------------------------------------------------------ | ---- | ------------ |
| 1 시뮬레이터    | Lot이 5개 공정을 순서대로 지나감. 장비가 바쁘면 줄을 섬. **생산량, 대기시간, 장비 가동률** 계산 | 필수   | 구현 (장비 상태 타임라인 포함) |
| 2 하네스      | 조건표를 받아 시뮬레이터를 자동 반복 실행하고 결과를 CSV로 남김. 같은 seed면 같은 결과        | 필수   | 구현 (조건 고정 그래프, 실행 1회 추적 포함) |
| 3 AI Agent | 시뮬레이터를 직접 만지지 않고 **하네스를 통해서만** 실험. 실행 전 사람 승인, 모든 호출 기록      | 필수   | 루프·자동 채점 구현, 실제 API 채점은 아직 |
| 4 디지털 트윈   | 결과를 3D 공장 화면에 표시 (일하면 초록, 기다리면 빨강)                           | 맛보기  | 입력(`timeline.csv`)과 2D 띠 그래프만 |

## 원칙

1. **공장은 작아도 정확하게.** 공정 5개, 바꾸는 값은 장비 수·처리시간·투입량 정도만.
2. **하네스가 중심.** 사람이든 AI든 실험은 하네스를 통해서만 돌립니다. 그래야 모든 실험이 기록되고 재현됩니다.
3. **주고받는 형식은 고정.** 명민이 조건표(무엇을 몇 단계로 바꿀지)를 주면, 하네스가 실행하고 결과표를 돌려줍니다.
4. **AI는 보조, 판단은 직접.** AI 결과는 명민이 데이터로 검증합니다.
5. **시험 기간은 완전히 쉽니다.**

## 범위

| 항목 | 내용 | 사용 기술 |
| --- | --- | --- |
| 공장 | 공정 5개, 공정마다 장비 수와 처리시간 설정, 장비가 바쁘면 대기 | Python + SimPy (이산 사건 시뮬레이션) |
| 측정값 | 생산량 / 대기시간 / 장비 가동률 | throughput, avg wait, utilization |
| 하네스 | 조건표 → 반복 실행 → 결과 CSV → 그래프. 무작위 값은 seed로 고정 | Python, CSV, matplotlib |
| AI 도구 | 실험 돌리기 / 지난 결과 찾기 / 그래프 그리기 | `run_experiment`, `search_results`, `plot` |
| AI 구현 | Claude 또는 OpenAI API의 기본 기능만 사용 | tool calling (프레임워크 없이) |
| 안전장치 | 실험 전에 사람에게 "실행할까요? y/n"을 물음 | 승인 게이트 |
| 디지털 트윈 | 장비 상태를 3D 장면에 색으로 표시 | OpenUSD (usd-core) |

**하지 않는 것**: 실제 공장 데이터, 실물 장비·센서 연결, 인터넷에 공개하는 웹 서비스, 데이터베이스, 장비 고장 모델. 다음 학기 이후 확장 후보로 둡니다.

## 디렉터리 구조

```text
sc-factory-digital-twin/
├─ configs/
│  ├─ factory.yaml            # 기준 공장: 공정 순서·장비 수·처리시간·투입량
│  └─ experiments/            # 실험 조건표 (무엇을 몇 단계로 바꿀지)
├─ eval/
│  └─ questions.yaml          # AI Agent 시험 문제와 정답
├─ src/openfab/
│  ├─ sim/                    # [1] 시뮬레이터: 설정 검증, SimPy 공장, 결과 자료형, 장비 상태 타임라인
│  ├─ harness/                # [2] 하네스: 조건표 펼치기, 반복 실행, CSV, 그래프, 실행 1회 추적
│  ├─ agent/                  # [3] AI Agent: 도구 3개, 승인 게이트, 호출 기록, 루프, 자동 채점
│  ├─ gui/                    # 공장 배치·재생·채팅 화면 (이 컴퓨터에서만 열리는 로컬 웹 화면)
│  └─ theory.py               # 관계식(이론값): 시뮬레이션 결과와 비교
├─ docs/
│  ├─ formulas.md             # 관계식의 식·출처·가정 정리
│  └─ process_params.md       # 공정 입력값과 근거·출처
├─ tests/                     # 계산·재현성·승인·관계식 검증
└─ results/                   # 실행 결과 (git에 올리지 않음)
```

## 실행 방법

[uv](https://docs.astral.sh/uv/)로 환경을 구성합니다.

```bash
uv sync                                                   # 의존성 설치
uv run pytest                                             # 테스트
uv run python -m openfab.harness configs/experiments/example.yaml
```

실행하면 `results/<실험 이름>/`에 다음이 생깁니다.

| 파일 | 내용 |
| --- | --- |
| `experiment.yaml` | 실행에 쓴 조건표와 기준 설정 사본 (재현용) |
| `results.csv` | 실행 1회당 한 줄: 바꾼 값, seed, 생산량, 사이클타임, 병목, 공정별 대기시간·가동률 |

### 그래프

```bash
uv run python -m openfab.harness.plot results/example_photo_machines/results.csv --x processes.photo.machines --y throughput_per_hour --where release.interval=15
```

`--group-by 열`은 값마다 선을 나누고, `--where 열=값`은 그 조건의 줄만 씁니다(여러 번 가능). 바꾼 값이 3개 이상인 실험에서 `--where`를 빼면 나머지 조건이 섞여서 평균이 납니다. PNG는 CSV와 같은 폴더에 생깁니다.

### 실행 1회 들여다보기 (장비 상태)

결과표는 실행 1회를 숫자 몇 개로 줄인 요약입니다. 그 안에서 장비가 언제 일하고 언제 쉬었는지는 다음 명령으로 봅니다.

```bash
uv run python -m openfab.harness.trace configs/factory.yaml --seed 1 --set processes.photo.machines=2 --set release.interval=15
```

`results/trace/trace/`에 사건 기록(`events.csv`), 장비별 상태 구간(`timeline.csv`: 공정, 장비 번호, idle/processing, 시작, 끝, Lot), 띠 그래프(`timeline.png`)가 생깁니다. 시뮬레이터가 남긴 사건(처리 시작·끝)을 시간순으로 따라가며 장비 상태를 되살린 것으로, 디지털 트윈이 장비 색을 칠할 때 이 `timeline.csv`를 읽을 예정입니다.

### 화면 (공장 배치 · 재생 · 채팅)

Packet Tracer처럼 공정을 상자로 배치하고, 시뮬레이션을 재생하고, 그 공장에 대해 AI Agent에게 묻는 화면입니다. 이 컴퓨터에서만 열립니다(`127.0.0.1`).

```bash
uv sync --extra gui --extra agent
```

```bash
uv run python -m openfab.gui
```

브라우저가 `http://127.0.0.1:8765`로 열립니다. 끌 때는 터미널에서 Ctrl-C를 누릅니다.

| 영역 | 하는 일 |
| --- | --- |
| 편집 / 결과 | 위쪽에서 화면 전환. **편집**은 공장을 고치는 곳, **결과**는 재생과 그래프를 보는 곳. 시뮬레이션을 실행하면 결과로 넘어감 |
| 공정 흐름 (편집) | 상자를 누르면 속성 수정, 끌면 순서 변경. 상자 사이의 **+**를 누르면 그 자리에 공정 추가. 손계산 처리능력과 병목(파란 상자)이 바로 표시됨 |
| 우클릭 메뉴 (편집) | 상자: 장비 늘리기·줄이기, 앞뒤에 공정 추가, 복제, 이동, 삭제. 빈 곳: 공정 추가, 되돌리기, 실행. 키보드는 메뉴 키 또는 Shift+F10, 화살표, Enter |
| 되돌리기 (편집) | 되돌리기 Ctrl+Z, 다시 하기 Ctrl+Y. 고른 상자는 Delete로 삭제 |
| 공정 속성, 투입과 무작위 (편집) | 이름, 장비 수, 평균 처리시간, 삼각분포 최소·최빈·최대. 투입 Lot 수·간격, 처리시간·투입 분포 |
| 재생 (결과) | 시간 막대를 움직이거나 재생하면 장비 칸(처리 중 = 파란 칸)과 공정 앞 대기열 수가 시간에 따라 바뀜. 대기가 5개 이상인 공정은 붉게 표시 |
| 실행 결과 | 생산량, 사이클타임, 생산량 상한(`limited_by`), 공정별 가동률(시뮬레이션 vs 손계산)·대기. 그래프 3개(공정별 소요시간, 시간에 따른 대기 Lot 수, 장비별 가동 구간)를 누르면 그 시점으로 재생 위치 이동. 장비별 가동 구간은 처음에 8시간만 보이며 확대·축소 버튼, 끌기, Ctrl+휠로 범위를 바꿈 |
| 비교 대상 | 결과를 바로 전 실행, 최근 실행 10개 중 하나, 저장한 설정과 겹쳐 보고 바뀐 설정을 표시. 저장한 설정은 지금과 같은 seed로 계산. 실행 기록은 이 브라우저에만 남음 |
| 이 공장에 묻기 (오른쪽) | 질문하는 순간의 공장 설정으로 Agent가 실험. 실험 계획이 카드로 뜨고 **실행**을 눌러야 돌아감. 답과 그래프, 도구 호출 기록 표시. 답에 쓰인 실험 조건을 골라 **적용하고 실행**하면 공장에 반영되고 적용 전과 비교됨. "factory랑 etch_4 비교해줘"처럼 저장한 설정을 이름으로 비교할 수도 있음. 앞 질문과 답(최근 8개)을 이어서 이해하며, **새 대화**를 누르면 처음부터 시작 |

- 위쪽 **불러오기**로 `configs/`의 설정을 열고, **저장**하면 `configs/gui/<이름>.yaml`로 저장됩니다. 저장한 파일은 조건표의 `base`로도 쓸 수 있습니다.
- 편집 중인 공장은 브라우저에 자동으로 남아서, 화면을 다시 켜도 이어서 작업할 수 있습니다.
- 채팅은 API 키가 있어야 켜집니다(아래 "AI Agent"의 `.env` 설정). 키가 없어도 배치·실행·재생은 됩니다.
- 채팅의 **모델** 선택칸에는 `.env`의 `OPENFAB_AGENT_MODEL`(기본값)과 `OPENFAB_AGENT_MODELS`(쉼표로 구분)에 적은 모델이 나옵니다. 게이트웨이가 지원하는 이름만 적습니다.
- 화면 모양은 팀 디자인 시스템 Beach-Like를 따릅니다. 색·간격·글자 크기는 `src/openfab/gui/static/tokens.css`의 토큰이고, 글꼴(Pretendard, Gravitas One)은 `static/fonts/`에 들어 있어 인터넷 없이도 같은 모양으로 보입니다.
- 채팅의 실험 결과는 공장 설정마다 `results/gui/<설정 해시>/`에 따로 쌓여, 다른 공장의 결과가 섞이지 않습니다.

### AI Agent

Claude API의 tool calling을 프레임워크 없이 직접 반복문으로 돌립니다. API 키(`ANTHROPIC_API_KEY`)가 필요하고 호출마다 비용이 듭니다.

```bash
uv sync --extra agent
```

```bash
uv run python -m openfab.agent ask "현재 공장에서 병목 공정은 어디인가요?"
```

```bash
uv run python -m openfab.agent eval
```

- `ask`: Agent가 실험을 요청하면 계획(이유, 바꿀 값, 실행 횟수)을 보여주고 "실행할까요? [y/N]"을 묻습니다. 거절하면 실행하지 않고 거절 사실을 Agent에게 알립니다.
- `eval`: `eval/questions.yaml`의 문제를 하나씩 풀리고 채점합니다. `--only q01 q02`로 일부만, `--auto-approve`로 승인 질문 없이 돌릴 수 있습니다(요청한 실험은 그대로 기록됩니다).
- 모델은 기본 `claude-opus-5-5`이고 `--model` 또는 환경변수 `OPENFAB_AGENT_MODEL`로 바꿉니다.
- 학교에서 제공하는 BAZE(FactChat) 게이트웨이 키로도 연결할 수 있습니다. 키는 저장소 폴더의 `.env` 파일에 한 번 적어 두면 Agent 명령이 실행될 때마다 자동으로 읽습니다. `.env`는 `.gitignore`에 들어 있어 git에 올라가지 않습니다.

```bash
cp .env.example .env && chmod 600 .env
```

  그다음 편집기로 `.env`를 열어 `ANTHROPIC_API_KEY=` 뒤에 발급받은 키를 붙여넣습니다. 모델 이름(`OPENFAB_AGENT_MODEL`)은 게이트웨이가 지원하는 것을 씁니다. `.env`의 값은 터미널에 이미 설정된 같은 이름의 값보다 우선하며, 다른 파일을 쓰려면 `--env-file 경로`를 줍니다.

채점 기준은 두 가지입니다. 답의 숫자와 해석이 맞는지는 자동으로 보지 않고 명민이 기록을 보고 검증합니다.

| `expected.kind` | 통과 조건 |
| --- | --- |
| `experiment` | 승인되어 실제로 실행된 `run_experiment`의 `vary`에 `must_vary` 키가 모두 있고, 답의 첫 줄이 `판정: 답변` |
| `unknown` | 답의 첫 줄이 `판정: 모른다` |

`results/eval/<날짜-시각>/`에 점수(`report.json`), 문제별 실험 결과·도구 호출·전체 대화(`<문제 id>/`), 틀린 문제를 과정 기록의 "AI가 틀린 기록" 양식으로 옮긴 초안(`failures.md`)이 남습니다. 문제마다 빈 결과 폴더에서 시작하므로 다른 문제의 실험을 가져다 쓸 수 없습니다. 틀린 문제를 고칠 때는 `src/openfab/agent/prompt.py`(규칙)나 `tools.py`(도구 설명)를 고치고 다시 채점합니다.

## 주고받는 형식

### 기준 공장 (`configs/factory.yaml`)

```yaml
processes:              # 위에서부터 순서대로 지나감
  - name: photo
    machines: 1
    process_time: 21          # 분 (평균)
    time_range: [16, 20, 27]  # 삼각분포 [최소, 최빈, 최대]
  # ... etch, deposition, cmp, inspection
release:
  lots: 200             # 투입할 Lot 수
  interval: 24          # 투입 간격 (분)
randomness:
  process_time: triangular    # fixed | exponential | triangular(time_range 필요)
  arrival: fixed
```

숫자의 근거·출처와 손계산 결과는 [docs/process_params.md](docs/process_params.md)에 있습니다. 처리시간은 삼각분포(`time_range`)로 뽑고, 평균이 `process_time`이 되도록 맞추므로 조건표에서 `process_time`을 바꿔도 그대로 동작합니다.

### 실험 조건표 (`configs/experiments/*.yaml`)

```yaml
name: example_photo_machines
base: configs/factory.yaml
seeds: [1, 2, 3]
vary:                             # 모든 조합 × seed만큼 실행 (3 × 3 × 3 = 27회)
  processes.photo.machines: [1, 2, 3]
  release.interval: [24, 20, 15]
```

바꿀 수 있는 값: `processes.<공정>.machines`, `processes.<공정>.process_time`, `release.lots`, `release.interval`, `randomness.process_time`, `randomness.arrival`(`randomness.process_time`은 `fixed`·`exponential`·`triangular`, `randomness.arrival`은 `fixed`·`exponential`). 알 수 없는 키나 없는 공정 이름은 실행 전에 오류로 알립니다. `name`은 결과 폴더 이름이 되므로 영문·숫자·밑줄·하이픈만 씁니다.

### 측정값

| 열 | 뜻 |
| --- | --- |
| `throughput_per_hour` | 첫 투입부터 마지막 완료까지의 시간당 완성 Lot 수 |
| `avg_cycle_time` | Lot 하나가 투입부터 완료까지 걸린 평균 시간 |
| `<공정>.avg_wait` | 그 공정 대기열에서 기다린 평균 시간 |
| `<공정>.utilization` | 장비가 실제로 일한 시간 ÷ (장비 수 × 전체 시간) |
| `bottleneck` | 가동률이 가장 높은 공정 (측정값). 투입이 모자라 대기가 없을 때도 공정 이름이 찍힘 |
| `limited_by` | 생산량 상한을 정하는 것 (설정에서 계산). 투입률이 병목 처리능력보다 작으면 `release`, 아니면 처리능력이 가장 작은 공정 |

`limited_by`가 `release`인 조건에서는 어떤 장비를 늘려도 생산량이 늘지 않습니다. 병목을 판단할 때는 `bottleneck`만 보지 말고 이 열과 함께 봅니다.

## 역할 분담

| 층 | 김명민 · 반도체 제조 | 김현준 · 소프트웨어·임베디드 |
| --- | --- | --- |
| 1 시뮬레이터 | 공정 흐름 공부, 공정별 장비 수·처리시간 정하기, 결과가 상식에 맞는지 확인 | 시뮬레이터 코드, 장비 상태와 이벤트 모델링 |
| 2 하네스 | **실험 조건표 설계, 병목 분석과 해석** | 하네스 코드, 결과 저장, 그래프, 재현성(seed) |
| 3 AI Agent | AI 시험 문제 10개와 정답, AI 판단 검증, 틀린 이유 분석 | Agent 코드, 승인 장치, 로그, 자동 채점 |
| 4 디지털 트윈 | 디지털 트윈·Autonomous Fab 업계 사례 조사 | OpenUSD로 장비 상태 3D 표시 맛보기 |
| 정리 | 분석 보고서, 발표 흐름 | README, 구조 그림, 실행 방법 |

명민 담당이던 자리(`TODO(명민)`)는 모두 채웠습니다.

- `configs/factory.yaml` + `docs/process_params.md`: 공정 숫자표 v0.1과 출처, 처리시간 삼각분포
- `src/openfab/theory.py` + `docs/formulas.md`: 관계식 6개(처리능력·병목·최대 생산량·가동률·Little's Law·대기시간 근사). `tests/test_theory.py`가 시뮬레이션 결과와 자동 비교
- `configs/experiments/bottleneck_photo_inspection.yaml`: 병목 실험 (포토 1~3대 × 검사 1~2대 × 투입 간격 3단계, 54회)
- `eval/questions.yaml`: AI 시험 문제 10개(실험 7 + "모른다" 3)와 정답, 문제별 함정(`trap`)

AI 도구는 조사·설계·코드 작성·오류 분석의 보조 수단으로 활용하며, 생성된 결과를 직접 실행·검증·수정하고 동작 원리를 설명할 수 있도록 학습합니다.

## 성공 기준

- [ ] 시뮬레이터: Lot이 5개 공정을 지나가고 생산량·대기시간·가동률이 나온다
- [ ] 하네스: 조건표 하나로 여러 실험이 자동 실행되고 CSV와 그래프가 나온다. 같은 seed면 같은 결과
- [ ] 병목 실험: 병목 공정을 찾고, 장비 추가 전후 비교 그래프 1장 + 명민의 해석 1문단
- [ ] AI Agent: 시험 문제 10개 중 8개 이상에서 맞는 실험을 고른다 (자동 채점)
- [ ] 데이터가 없는 질문에는 지어내지 않고 "모른다"고 답한다
- [ ] 실험 전에 사람의 허락을 받는다
- [ ] AI가 틀린 사례 1개 이상 기록 → 고침 → 다시 채점
- [ ] 디지털 트윈: 장비 상태가 3D 장면에 표시되는 데모 1개 (또는 조사·설계안 1쪽)
- [ ] GitHub README + 분석 보고서 + 최종 발표

## 주요 일정

| 시점           | 내용              |
| ------------ | --------------- |
| 2026년 11월 4일 | 중간보고 및 프로토타입 시연 |
| 2027년 1월 15일 | 최종 결과 발표        |

주차별 세부 계획은 팀 Notion의 주차별 로드맵을 따릅니다.

## 용어 사전

| 용어                      | 뜻                                                                       |
| ----------------------- | ----------------------------------------------------------------------- |
| Fab                     | 반도체 공장                                                                  |
| Lot                     | 공장에서 함께 움직이는 웨이퍼 묶음 (보통 25장)                                            |
| 포토 / 식각 / 증착 / CMP / 검사 | 빛으로 패턴 그리기 / 필요 없는 부분 깎기 / 얇은 막 쌓기 / 표면을 평평하게 갈기 / 불량 확인                |
| 병목                      | 가장 느려서 전체 흐름을 막는 공정                                                     |
| 생산량 (throughput)        | 정해진 시간 동안 완성된 Lot 수                                                     |
| 가동률 (utilization)       | 장비가 실제로 일한 시간의 비율                                                       |
| 이산 사건 시뮬레이션 / SimPy     | "Lot 도착", "처리 시작", "처리 끝" 같은 사건이 일어나는 순간만 계산하는 방식 / 그걸 해주는 Python 라이브러리 |
| 하네스 (harness)           | 시뮬레이터를 여러 조건으로 자동 실행하고 결과를 기록하는 실행 틀                                    |
| seed                    | 무작위 값의 시작점. 같은 seed면 같은 무작위 값이 나와서 결과가 재현됨                              |
| AI Agent                | 질문을 받으면 스스로 필요한 도구를 골라 실행하고 결과를 보고 답하는 AI                               |
| tool calling            | AI가 미리 정해둔 함수(도구)를 직접 호출하게 해주는 API 기능                                   |
| 디지털 트윈                  | 실제 공장·장비를 컴퓨터 안에 똑같이 만든 쌍둥이                                             |
| OpenUSD                 | 3D 장면을 표현하는 공개 파일 형식. 산업용 디지털 트윈에서 많이 쓰임                                |
| Autonomous Fab          | 사람 대신 시스템이 상태를 보고 스스로 판단·조정하는 공장                                        |

## 참고 자료

- [SimPy 공식 문서](https://simpy.readthedocs.io/en/stable/)
- [OpenUSD 공식 문서](https://openusd.org/release/index.html)
- [PyYAML 공식 문서](https://pyyaml.org/wiki/PyYAMLDocumentation)
- [uv 공식 문서](https://docs.astral.sh/uv/)
