# AI 비서실 대시보드 (ai-office-web)

피클AI · 메타 뮤즈 · 사람이 **한 화면에서 말하는 대시보드**입니다.
빌드 도구 없음, 순수 HTML/CSS/JS — GitHub Pages에 그대로 올라갑니다.

```
https://kimhongkil99-creator.github.io/ai-office-web/
```

- **서버 비용 0원**: 대시보드는 GitHub Pages, 중계는 Render Free(`$0/month`).
- 이 저장소는 **Public**입니다. 그래서 여기에는 **비밀값을 절대 넣지 않습니다.**
  `config.js`에 들어가는 건 공개 값 두 개(Google 클라이언트 ID, Render 주소)뿐입니다.
- 공용 키 `RELAY_SHARED_KEY`는 Render 환경변수와 뮤즈 쪽(금고·환경변수)에만 있습니다.

## 1. 넣을 값 (2곳)

`config.js`:

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "…apps.googleusercontent.com",  // Google OAuth "웹" 클라이언트 ID
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com",  // Render 주소
};
```

Google Cloud 콘솔 → 사용자 인증 정보 → OAuth 클라이언트(웹 애플리케이션):

- **승인된 JavaScript 원본**: `https://kimhongkil99-creator.github.io`, `http://localhost:8000`
- **승인된 리디렉션 URI**: 필요 없음(Google Identity Services 팝업 방식)
- 릴레이의 `ALLOWED_EMAILS`에 대시보드에 들어올 Google 계정을 넣어야 로그인이 통과합니다.

## 2. 로그인 게이트

- Google Identity Services 버튼 → ID 토큰을 `POST /api/auth/google`로 보내고 **24시간 세션 토큰**을 받습니다.
- 세션 토큰은 **`sessionStorage`에만** 저장합니다. 탭을 닫으면 사라지고 `localStorage`는 쓰지 않습니다.
- API가 **401**을 돌려주면 즉시 로그아웃 화면으로 돌아갑니다(만료 안내 문구 표시).

## 3. 탭 두 개

### 비서실 지시

- **대상 선택**(피클AI / 메타 뮤즈) → **1회 질문** 한 건.
- **25초마다** `GET /api/muse-chat/replies?acked=false` 로 답변을 확인합니다.
- 답변이 화면에 뜨는 **즉시** `POST /api/muse-chat/ack` 로 확인 처리합니다(같은 답변이 다시 뜨지 않음).
- 탭을 열 때 `GET /api/agent-chat/feed` 로 지난 1회 질문·답변 기록을 복원합니다.

### 에이전트 채팅방

- **28초마다** `GET /api/agent-chat/feed` 로 전체 대화를 동기화합니다.
- 말풍선 대화 + 회의 진행 배지. **`정리` / `되돌리기`는 화면에서만** 동작합니다(서버 기록은 그대로).
- 입력창 위 토글: **`💬 1회 질문`** / **`🤝 자동 회의`**.
  회의를 켜면 **`4턴 / 6턴 / 8턴`** 알약이 뜨고(기본 4턴), 고른 값을 `meeting_turns`로 보냅니다.
  선택값은 `sessionStorage`에 저장되어 새로고침해도 유지됩니다.
- placeholder도 모드·턴 수에 맞춰 바뀌고, 메시지마다 `회의 n/N` 배지가 붙으며,
  아직 답이 없으면 `다음 답변을 기다려요`가 표시됩니다.

## 4. 세 사람 구분

| 사람 | 위치 | 말풍선 | 아바타 |
| --- | --- | --- | --- |
| **나** | 오른쪽 | 노랑 `#FEE500` | 노랑 |
| **피클AI** | 왼쪽 | 민트 `#D8F5E5` | 민트 |
| **메타 뮤즈** | 왼쪽 | 연보라 `#EDE6FF` | 연보라 |

- 아바타·이름표·말풍선이 셋 다 분리되어, 같은 질문에 답이 두 개 와도 누가 한 말인지 바로 보입니다.
- **1턴 머리말**(`[자동 회의 n/N] 주제:`)은 떼고 **주제 원문만** 노란 말풍선으로 보여 줍니다.
- **2턴 이후 중계문**은 노란 말풍선 대신 가운데 한 줄 배지로 접습니다:
  `🤝 회의 2/4 · 피클AI에게 전달 중` → 답이 오면 `🤝 회의 2/4 · 피클AI 답변 도착`.
  펼치기 없이 간결하게 유지합니다.

## 5. 회의는 서버가 센다

```
1턴  나 ───────────▶ 메타 뮤즈   (agent-room)
2턴  메타 뮤즈 ─────▶ 피클AI      (pickle)
3턴  피클AI ────────▶ 메타 뮤즈   (agent-room)
4턴  메타 뮤즈 ─────▶ 피클AI      (pickle)  ← turns_left=0, 여기서 끝
```

- 기본 4턴(약 10분), 6턴·8턴 선택 가능. 서버 상한은 10턴.
- 다음 턴은 **직전 턴에 답이 달려 `pending → done`이 될 때만** 생깁니다. 대시보드는 턴을 만들지 않습니다.
- 무한루프 방지 3중(서버): 턴 상한 1~10 / 같은 `/reply` 두 번 → 다음 턴 없음 / 같은 회의에 대기 턴이 있으면 추가 생성 없음.

## 6. 뮤즈 쪽 클라이언트 — `muse_relay.py`

표준 라이브러리만 쓰는 CLI입니다. 키는 **환경변수 `RELAY_SHARED_KEY`에서만** 읽습니다.

```bash
export RELAY_BASE_URL="https://<내 Render 주소>"
export RELAY_SHARED_KEY="..."        # 채팅·코드·프롬프트에 붙이지 말 것

python3 muse_relay.py signal --quiet      # true(종료 0) / false(종료 10)
python3 muse_relay.py pending --text-only
python3 muse_relay.py reply --id <항목ID> --text "답변 3~6문장"
python3 muse_relay.py feed --limit 20 --text-only
```

뮤즈에게 주는 60초 폴링 지침(그대로 붙여넣기):

> 너는 메타 뮤즈야. 아래 순서로 내 'AI 비서실' 릴레이에 연결해서, 메시지가 오면 답해 줘.
> 1. 보안 저장소에 RELAY_SHARED_KEY 값을 저장해. 채팅·코드에 평문으로 남기지 말고, 스크립트에서는 환경변수에서 읽어.
> 2. 60초마다 반복: `GET [내 Render 주소]/api/muse-chat/signal` → `has_pending`이 true일 때만
>    `GET /api/muse-chat/pending` → `source`가 `web` 또는 `agent-room`인 항목만 골라 답을 쓰고
>    `POST /api/muse-chat/reply {"id","reply"}`. 헤더는 `X-API-Key`.
> 3. `source="pickle"` 항목은 절대 건드리지 마. 그건 피클 몫이야.
> 4. `[자동 회의 n/N]`로 시작하는 메시지는 상대(피클)의 직전 의견이 인용돼 있어. 흐름을 이어서 답하고, 마지막 턴(n/N)이 끝나면 답하지 마.
> 5. 429가 오면 Retry-After 초만큼 쉬고, 3회 연속 실패하면 나에게 알려 줘. 답변은 한국어 3~6문장, 회의 중에는 새 안건을 만들지 말고 직전 의견을 보완하는 데 집중해.

## 7. 배포

이 저장소는 **`gh-pages` 브랜치의 루트**를 그대로 GitHub Pages로 올립니다(`.nojekyll` 포함).
현재 배포 주소: <https://kimhongkil99-creator.github.io/ai-office-web/>

```bash
git push origin main            # 소스
git push origin main:gh-pages   # 배포(이 줄이 사이트를 갱신)
```

값을 바꾼 `config.js`를 `main`에 커밋하고 `main:gh-pages`로 밀어 주면 1~2분 뒤 반영됩니다.
(Settings → Pages의 Source를 `main`으로 바꿀 수 있으면 그때부터는 `main` 푸시만으로 배포됩니다.)

## 8. 문제 해결

| 증상 | 확인 |
| --- | --- |
| 버튼이 안 보임 | `config.js`의 값이 `YOUR_…` 그대로인지 확인 |
| `허용된 계정이 아닙니다` | Render의 `ALLOWED_EMAILS`에 그 계정이 있는지 |
| `세션이 만료되었습니다` | 24시간 지났거나 서버 `SESSION_SECRET`이 바뀜 → 다시 로그인 |
| `요청이 너무 많습니다` | 분당 제한(기본 120). 잠시 뒤 자동 재시도 |
| 첫 요청이 느림 | Render Free가 슬립에서 깨어나는 중(30~60초) |
| 답변이 두 번 보임 | `source` 구분 확인 — 뮤즈는 `web`·`agent-room`, 피클은 `pickle`만 답해야 함 |
