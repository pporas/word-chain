# 끝말잇기 교실 — 스트리머 vs 시청자 (치지직)

치지직 Open API로 채팅을 받아 **스트리머 1명 vs 시청자 전원**이 끝말잇기를 하는 방송용 웹 게임입니다.
Cloudflare Workers(정적 파일 + 로그인 서버)에 올려서 사용합니다.

- 배포 주소: https://word-chain.rree1369s.workers.dev
- 밝은 교실 화면: 칠판에 현재 단어, 교탁에 스트리머, 책상마다 시청자 캐릭터와 말풍선

## 게임 규칙

| 항목 | 기본값 | 설명 |
|---|---|---|
| 채팅 인식 | `!단어` | `!`로 시작하는 채팅만 인식합니다. 접두사는 설정에서 바꿀 수 있습니다. |
| 게임 모드 | 착석 순서 | **착석 순서**: `!참여`로 앉은 사람(최대 10명)이 자리 번호 순서대로 차례를 받습니다. **언리밋**: 참여 없이 누구나 단어를 칠 수 있고 가장 먼저 맞힌 사람이 정답입니다. 의자 5개에는 최근에 채팅한 사람이 앉습니다. |
| 참여 | `!참여` | 빈 좌석에 앉습니다. 자리가 꽉 찼으면 대기열로 갑니다. |
| 대기 | `!대기` | 대기열에 줄을 섭니다. 앉아 있었다면 자리에서 일어납니다. 자리가 나면 앞사람부터 앉습니다. |
| 나가기 | `!퇴장` | 자리나 대기열에서 나갑니다. |
| 시청자 순서 | 자리 번호 순서 | 스트리머가 시작하면 스트리머 → 1번 자리 → 스트리머 → 2번 자리 … 순서로 돌아갑니다. 누가 나가도 다른 사람의 자리와 번호는 그대로이고, 새로 온 사람은 비어 있는 자리 중 앞 번호에 앉습니다. 자기 차례가 아닐 때 친 단어는 무시됩니다. |
| 시청자 시간 | 15초에서 시작, 최소 8초 | 시청자 턴마다 0.5초씩 줄어듭니다. |
| 스트리머 시간 | 시청자 시간 × 2 | |
| 목숨 | 스트리머 3 / 시청자 3 | 시간 초과 시 목숨 -1. 실패한 쪽이 새 제시어로 다시 시작합니다. |
| 한방 단어 금지 | 켜짐 | 끝 글자(두음법칙 포함)로 시작하는 명사가 사전에 하나도 없는 단어(예: ~륨, ~슭)는 인정하지 않습니다. 사전 키가 있어야 동작합니다. |
| 두음법칙 | 켜짐 | 력→역, 녀→여, 라→나 |
| 국어사전 검사 | 켜짐 | 표준국어대사전에 **명사로 등재된 단어만** 인정합니다. 사전 확인이 실패하면 그 단어는 인정하지 않고 다시 입력받습니다. 키가 없으면 게임 시작 때 '사전 없이 시작'할지 묻습니다. |

스트리머는 화면의 입력창에 단어를 치거나, 방송 채팅에 단어를 쳐도 됩니다(스트리머는 `!` 없이도 인식).
단어장의 **🧹 초기화**로 입력 기록을 비우면 이미 나온 단어도 다시 쓸 수 있습니다.
모든 값은 오른쪽 위 **로그인/로그아웃 옆의 ⚙ 설정** 버튼에서 바꿀 수 있고, 브라우저에 저장됩니다.

### 설정에서 바꿀 수 있는 것
- 목숨: 스트리머 / 시청자
- 시간: 시청자 시작·최소 시간, 턴마다 줄어드는 시간, 스트리머 시간 배수
- 인원: 게임 모드(착석 순서 / 언리밋), 방 최대 인원(2~10명)
- 규칙: 첫 차례, 최소 글자 수, 명령어 접두사, 두음법칙, 사전에 등재된 단어만 인정, 사전 범위(표준국어대사전 / 우리말샘 포함 / 우리말샘+방언·북한어·옛말), 한방 단어 금지, 치지직 채팅으로 차례 안내
- 화면: 캐릭터 성별(랜덤 / 남자만 / 여자만), 캐릭터 모양(사람 / 마네킹 인형), 효과음, 말풍선 시간, 테스트 채팅·대기열 보이기
- 서버 상태: 치지직 키, 사전 키, 로그인 리디렉션 주소 확인

## Cloudflare 배포

### 1. 치지직 개발자 센터에서 앱 만들기
1. <https://developers.chzzk.naver.com> 에서 애플리케이션을 등록합니다.
2. **API Scope**에서 아래 권한을 켭니다.
   - 유저 정보 조회
   - 채팅 메시지 조회
   - 채팅 메시지 쓰기 (선택: "치지직 채팅으로 차례 안내" 기능을 쓸 때)
3. **로그인 리디렉션 URL**에 배포 주소를 등록합니다.
   - `https://word-chain.<내 계정>.workers.dev/auth/callback`
   - 로컬 테스트용: `http://localhost:8787/auth/callback`
4. Client ID와 Client Secret을 복사해 둡니다.

### 2. 표준국어대사전 API 키 (선택)
사전 검사는 `public/data/words.txt`(표준국어대사전 전체 내려받기 자료에서 명사만 뽑은 목록)로 바로 합니다.
목록을 받지 못했을 때만 아래 API 키로 사전 서버에 물어봅니다.
1. <https://kdict.korean.go.kr/standard/openapi/openApiInfo.do> 에서 오픈 API 키(32자리)를 신청합니다. 예전 주소 stdict.korean.go.kr 은 여기로 옮겨졌습니다.
2. Cloudflare Worker의 **Settings → Variables and Secrets**에 `STDICT_KEY`를 Secret으로 넣습니다.
3. 게임 화면 ⚙ 설정 맨 아래 **서버 상태**에 `사전 키 ✅`가 나오면 정상입니다. 키가 틀리면 `사전 키 오류: 020 Unregistered key`처럼 이유가 나옵니다.

### 3. 배포
```bash
npm install
npx wrangler login                          # Cloudflare 계정 연결 (처음 한 번)
npx wrangler secret put CHZZK_CLIENT_ID
npx wrangler secret put CHZZK_CLIENT_SECRET
npx wrangler secret put STDICT_KEY          # 국어사전 검사용
npm run deploy
```
배포가 끝나면 `https://word-chain.<내 계정>.workers.dev` 가 출력됩니다.
이 주소가 1단계의 리디렉션 URL과 같아야 합니다.

**커스텀 도메인을 쓸 때:** Cloudflare 대시보드 → Workers → 이 Worker → Settings → Domains & Routes 에서 도메인을 연결합니다.
그다음 `wrangler.toml`의 `REDIRECT_URI`를 `https://내도메인/auth/callback` 으로 적고, 치지직 개발자 센터에도 같은 주소를 등록합니다.

### GitHub 연동 자동 배포 (선택)
Cloudflare 대시보드 → Workers & Pages → `word-chain` → Settings → **Build** 에서 이 GitHub 저장소를 연결하면, `main`에 푸시할 때마다 자동으로 배포됩니다.
- Build command: `npm ci`
- Deploy command: `npx wrangler deploy`
- Worker 이름은 `wrangler.toml`의 `name`(`word-chain`)과 같아야 합니다.

### 설정 파일에 들어 있는 것 (`wrangler.toml`, `public/_headers`)
- `keep_vars = true`: 대시보드에서 넣은 변수를 배포할 때 지우지 않습니다.
- `run_worker_first`: `/auth/*`, `/api/*`는 항상 Worker가 처리합니다.
- `observability`: 대시보드 **Logs** 탭에서 로그인 실패 같은 오류 로그를 볼 수 있습니다.
- `_headers`: 보안 헤더를 붙이고, 캐시를 정합니다. 화면 파일(html·js·css)은 매번 새 버전인지 확인하고, `vendor/` 파일은 길게 캐시합니다.

### 배포 후 확인
- `https://<주소>/api/health` → `{"ok":true}`
- `https://<주소>/api/config` → `"login": true` 이면 치지직 키가 정상입니다. 여기 나오는 `redirectUri`가 치지직 개발자 센터에 등록한 주소와 **글자 하나까지 같아야** 합니다.
- 게임 화면 ⚙ 설정 맨 아래 **서버 상태**에서도 같은 내용을 볼 수 있습니다.

### 4. 방송에서 쓰기
1. 배포 주소를 열고 **치지직 로그인**을 누릅니다. 오른쪽 위 점이 초록색이 되면 채팅이 연결된 것입니다.
2. OBS에서는 **윈도우 캡처**로 브라우저 창을 잡는 방식을 권장합니다. 스트리머가 화면에서 직접 단어를 입력하기 때문입니다.
3. ⚙ 설정에서 규칙을 조정하고 **▶ 게임 시작**을 누릅니다.

## 로컬 테스트
```bash
cp .dev.vars.example .dev.vars   # 값 채우기 (비워둬도 테스트 모드로 실행됨)
npm run dev                      # http://localhost:8787
```
로그인 없이도 오른쪽 **테스트 채팅** 패널로 시청자 채팅을 흉내 낼 수 있습니다.
방송에서 안 보이게 하려면 설정에서 끄면 됩니다.

## 구조
```
public/               정적 화면 (Workers Static Assets)
  index.html, style.css, game.js
  _headers                    보안 헤더 · 캐시 정책
  data/words.txt              표준국어대사전 명사 전체 목록 (21만여 개) · 사전 등재·한방 단어를 바로 판정
  data/words-urim.txt         우리말샘에만 있는 명사 (방언·북한어·옛말 제외, 12만여 개)
  data/words-urim-extra.txt   우리말샘의 방언·북한어·옛말 명사 (10만여 개)
  vendor/socket.io-2.0.3.js   치지직 세션이 지원하는 socket.io 클라이언트 (1.0~2.0.3)
src/worker.js         OAuth 로그인 · 토큰 갱신 · API 프록시 · 사전 검사(/api/dict, /api/next)
wrangler.toml         Cloudflare 설정
.dev.vars.example     로컬 테스트용 비밀값 예시
```
- 화면 파일을 고치면 `index.html`의 `?v=` 숫자를 올려야 브라우저가 새 파일을 받습니다.
- Client Secret과 토큰은 Worker 안과 HttpOnly 쿠키에만 있고, 화면 코드에서는 볼 수 없습니다.
- 채팅 소켓은 브라우저가 치지직 세션 서버에 직접 연결합니다. Worker는 세션 URL 발급과 구독 요청만 대신합니다.
