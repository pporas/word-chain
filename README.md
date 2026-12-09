# 끝말잇기 교실 — 스트리머 vs 시청자 (치지직)

치지직 Open API로 채팅을 받아 **스트리머 1명 vs 시청자 전원**이 끝말잇기를 하는 방송용 웹 게임입니다.
Cloudflare Workers(정적 파일 + 로그인 서버)에 올려서 사용합니다.

## 게임 규칙

| 항목 | 기본값 | 설명 |
|---|---|---|
| 채팅 인식 | `!단어` | `!`로 시작하는 채팅만 인식합니다. 접두사는 설정에서 바꿀 수 있습니다. |
| 입장 | 처음 `!` 채팅 | 빈 좌석에 앉습니다. 자리가 없으면 복도 대기열로 갑니다. `!참가`, `!퇴장`도 쓸 수 있습니다. |
| 시청자 순서 | 먼저 친 사람 | 시청자 차례에 가장 먼저 도착한 올바른 단어가 채택됩니다. |
| 턴 중복 제한 | 자동 | 단어를 맞힌 시청자는 **방 최대 인원 5명 이하면 2턴, 6명 이상이면 3턴** 동안 입력이 무시됩니다. 직접 숫자로 정할 수도 있습니다. 앉은 사람이 적으면 (인원-1)턴까지만 쉽니다. |
| 시청자 시간 | 15초에서 시작, 최소 8초 | 시청자 턴마다 0.5초씩 줄어듭니다. |
| 스트리머 시간 | 시청자 시간 × 2 | |
| 목숨 | 스트리머 3 / 시청자 1 | 시간 초과 시 목숨 -1. 실패한 쪽이 새 제시어로 다시 시작합니다. |
| 두음법칙 | 켜짐 | 력→역, 녀→여, 라→나 |
| 사전 검사 | 켜짐 (키가 있을 때만) | 표준국어대사전 명사인지 확인합니다. |

스트리머는 화면의 입력창에 단어를 치거나, 방송 채팅에 `!단어`를 쳐도 됩니다.
모든 값은 **치지직 로그인 아래의 ⚙ 설정** 버튼에서 바꿀 수 있고, 브라우저에 저장됩니다.

## Cloudflare 배포

### 1. 치지직 개발자 센터에서 앱 만들기
1. <https://developers.chzzk.naver.com> 에서 애플리케이션을 등록합니다.
2. **API Scope**에서 아래 권한을 켭니다.
   - 유저 정보 조회
   - 채팅 메시지 조회
   - 채팅 메시지 쓰기 (선택: "치지직 채팅으로 차례 안내" 기능을 쓸 때)
3. **로그인 리디렉션 URL**에 배포 주소를 등록합니다.
   - `https://chzzk-word-chain.<내 계정>.workers.dev/auth/callback`
   - 로컬 테스트용: `http://localhost:8787/auth/callback`
4. Client ID와 Client Secret을 복사해 둡니다.

### 2. (선택) 표준국어대사전 API 키
<https://stdict.korean.go.kr/openapi/openApiInfo.do> 에서 키를 받으면 사전에 없는 단어를 걸러냅니다.
키가 없으면 한글이고 규칙에 맞으면 통과시킵니다.

### 3. 배포
```bash
npm install
npx wrangler login                          # Cloudflare 계정 연결 (처음 한 번)
npx wrangler secret put CHZZK_CLIENT_ID
npx wrangler secret put CHZZK_CLIENT_SECRET
npx wrangler secret put STDICT_KEY          # 선택
npm run deploy
```
배포가 끝나면 `https://chzzk-word-chain.<내 계정>.workers.dev` 가 출력됩니다.
이 주소가 1단계의 리디렉션 URL과 같아야 합니다.

**커스텀 도메인을 쓸 때:** Cloudflare 대시보드 → Workers → 이 Worker → Settings → Domains & Routes 에서 도메인을 연결합니다.
그다음 `wrangler.toml`의 `REDIRECT_URI`를 `https://내도메인/auth/callback` 으로 적고, 치지직 개발자 센터에도 같은 주소를 등록합니다.

### GitHub 연동 자동 배포 (선택)
Cloudflare 대시보드 → Workers & Pages → `chzzk-word-chain` → Settings → **Build** 에서 이 GitHub 저장소를 연결하면, `main`에 푸시할 때마다 자동으로 배포됩니다.
- Build command: `npm ci`
- Deploy command: `npx wrangler deploy`
- Worker 이름은 `wrangler.toml`의 `name`(`chzzk-word-chain`)과 같아야 합니다.

### 설정 파일에 들어 있는 것 (`wrangler.toml`, `public/_headers`)
- `keep_vars = true`: 대시보드에서 넣은 변수를 배포할 때 지우지 않습니다.
- `run_worker_first`: `/auth/*`, `/api/*`는 항상 Worker가 처리합니다.
- `observability`: 대시보드 **Logs** 탭에서 로그인 실패 같은 오류 로그를 볼 수 있습니다.
- `_headers`: 보안 헤더를 붙이고, 캐시를 정합니다. 화면 파일은 짧게, `vendor/` 파일은 길게 캐시합니다.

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
  vendor/socket.io-2.0.3.js   치지직 세션이 지원하는 socket.io 클라이언트 (1.0~2.0.3)
src/worker.js         OAuth 로그인 · 토큰 갱신 · API 프록시 · 사전 검사
wrangler.toml         Cloudflare 설정
```
- Client Secret과 토큰은 Worker 안과 HttpOnly 쿠키에만 있고, 화면 코드에서는 볼 수 없습니다.
- 채팅 소켓은 브라우저가 치지직 세션 서버에 직접 연결합니다. Worker는 세션 URL 발급과 구독 요청만 대신합니다.
