// 치지직 끝말잇기 - Cloudflare Worker
// - /auth/*  : 치지직 OAuth 로그인 (Client Secret 은 Worker 안에만 존재)
// - /api/*   : 치지직 Open API 프록시 (토큰은 HttpOnly 쿠키에 보관)
// - 그 외     : public/ 정적 파일 (Workers Static Assets)

const CHZZK_API = 'https://openapi.chzzk.naver.com';
const CHZZK_AUTH = 'https://chzzk.naver.com/account-interlock';
const STDICT_API = 'https://kdict.korean.go.kr/standard/api/search.do'; // 표준국어대사전 (구 stdict.korean.go.kr)

const COOKIE_ACCESS = 'wc_at';
const COOKIE_REFRESH = 'wc_rt';
const COOKIE_STATE = 'wc_state';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === '/auth/login') return login(request, env, url);
      if (path === '/auth/callback') return callback(request, env, url);
      if (path === '/auth/logout') return logout(request, env);
      if (path === '/api/me') return proxy(request, env, 'GET', '/open/v1/users/me');
      if (path === '/api/session') return proxy(request, env, 'GET', '/open/v1/sessions/auth');
      if (path === '/api/subscribe' && request.method === 'POST') {
        const { sessionKey } = await request.json();
        return proxy(request, env, 'POST',
          `/open/v1/sessions/events/subscribe/chat?sessionKey=${encodeURIComponent(sessionKey)}`,
          { sessionKey });
      }
      if (path === '/api/chat' && request.method === 'POST') {
        const { message } = await request.json();
        return proxy(request, env, 'POST', '/open/v1/chats/send',
          { message: String(message || '').slice(0, 100) });
      }
      if (path === '/api/dict') return dict(env, url, ctx);
      if (path === '/api/next') return nextWords(env, url, ctx);
      if (path === '/api/config') {
        const missing = ['CHZZK_CLIENT_ID', 'CHZZK_CLIENT_SECRET'].filter((k) => !env[k]);
        return json({
          login: missing.length === 0,
          dict: !!env.STDICT_KEY,
          missing,
          redirectUri: redirectUri(env, url),
        });
      }
      if (path === '/api/health') return json({ ok: true, time: new Date().toISOString() });
    } catch (e) {
      return json({ error: 'server_error', message: String(e && e.message || e) }, 500);
    }

    if (path.startsWith('/api/') || path.startsWith('/auth/')) return json({ error: 'not_found' }, 404);
    return env.ASSETS.fetch(request);
  },
};

/* ---------------- OAuth ---------------- */

function redirectUri(env, url) {
  return env.REDIRECT_URI || `${url.origin}/auth/callback`;
}

function login(request, env, url) {
  if (!env.CHZZK_CLIENT_ID || !env.CHZZK_CLIENT_SECRET) {
    return errorPage('서버에 CHZZK_CLIENT_ID / CHZZK_CLIENT_SECRET 이 설정되지 않았습니다.', 500);
  }
  const state = crypto.randomUUID();
  const target = new URL(CHZZK_AUTH);
  target.searchParams.set('clientId', env.CHZZK_CLIENT_ID);
  target.searchParams.set('redirectUri', redirectUri(env, url));
  target.searchParams.set('state', state);
  return new Response(null, {
    status: 302,
    headers: {
      Location: target.toString(),
      'Set-Cookie': cookie(COOKIE_STATE, state, 600),
    },
  });
}

async function callback(request, env, url) {
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const saved = getCookie(request, COOKIE_STATE);
  if (url.searchParams.get('error')) {
    return errorPage(`치지직 로그인이 취소되었거나 실패했습니다. (${url.searchParams.get('error')})`, 400);
  }
  if (!code || !state || state !== saved) {
    return errorPage('로그인 상태값이 맞지 않습니다. 같은 브라우저에서 다시 로그인해 주세요.', 400);
  }
  const res = await fetch(`${CHZZK_API}/auth/v1/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grantType: 'authorization_code',
      clientId: env.CHZZK_CLIENT_ID,
      clientSecret: env.CHZZK_CLIENT_SECRET,
      code,
      state,
    }),
  });
  const body = await res.json().catch(() => ({}));
  const tok = body.content || body;
  if (!res.ok || !tok.accessToken) {
    console.error('token exchange failed', res.status, JSON.stringify(body));
    return errorPage(`토큰 발급 실패 (${res.status}). Client ID/Secret 과 리디렉션 URL(${redirectUri(env, url)}) 을 확인해 주세요.`, 502);
  }
  const headers = new Headers({ Location: '/' });
  tokenCookies(tok).forEach((c) => headers.append('Set-Cookie', c));
  headers.append('Set-Cookie', cookie(COOKIE_STATE, '', 0));
  return new Response(null, { status: 302, headers });
}

async function logout(request, env) {
  const at = getCookie(request, COOKIE_ACCESS);
  if (at && env.CHZZK_CLIENT_ID) {
    await fetch(`${CHZZK_API}/auth/v1/token/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: env.CHZZK_CLIENT_ID,
        clientSecret: env.CHZZK_CLIENT_SECRET,
        token: at,
        tokenTypeHint: 'access_token',
      }),
    }).catch(() => {});
  }
  const headers = new Headers({ Location: '/' });
  headers.append('Set-Cookie', cookie(COOKIE_ACCESS, '', 0));
  headers.append('Set-Cookie', cookie(COOKIE_REFRESH, '', 0));
  return new Response(null, { status: 302, headers });
}

async function refresh(env, refreshToken) {
  const res = await fetch(`${CHZZK_API}/auth/v1/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grantType: 'refresh_token',
      refreshToken,
      clientId: env.CHZZK_CLIENT_ID,
      clientSecret: env.CHZZK_CLIENT_SECRET,
    }),
  });
  const body = await res.json().catch(() => ({}));
  const tok = body.content || body;
  return res.ok && tok.accessToken ? tok : null;
}

/* ---------------- API 프록시 ---------------- */

async function proxy(request, env, method, apiPath, payload) {
  let at = getCookie(request, COOKIE_ACCESS);
  const rt = getCookie(request, COOKIE_REFRESH);
  const newCookies = [];

  if (!at && rt) {
    const tok = await refresh(env, rt);
    if (tok) { at = tok.accessToken; newCookies.push(...tokenCookies(tok)); }
  }
  if (!at) return json({ error: 'unauthorized' }, 401);

  const call = (token) => fetch(CHZZK_API + apiPath, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined,
  });

  let res = await call(at);
  if (res.status === 401 && rt && newCookies.length === 0) {
    const tok = await refresh(env, rt);
    if (tok) {
      newCookies.push(...tokenCookies(tok));
      res = await call(tok.accessToken);
    }
  }

  const text = await res.text();
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  newCookies.forEach((c) => headers.append('Set-Cookie', c));
  return new Response(text || '{}', { status: res.status, headers });
}

/* ---------------- 표준국어대사전 ---------------- */

/** 표준국어대사전 검색 (명사·어휘만). 반환: { total, words, error } */
async function stdictSearch(env, q, method, num = 10) {
  const target = new URL(STDICT_API);
  target.searchParams.set('key', env.STDICT_KEY);
  target.searchParams.set('q', q);
  // JSON 은 키 오류일 때도 빈 응답을 줘서 '없는 단어'와 구분이 안 되므로 XML 로 받는다
  target.searchParams.set('req_type', 'xml');
  target.searchParams.set('advanced', 'y');
  target.searchParams.set('target', '1'); // 표제어
  target.searchParams.set('method', method); // exact: 일치, start: ~로 시작
  target.searchParams.set('type1', 'word'); // 어휘만 (구·관용구·속담 제외)
  target.searchParams.set('pos', '1'); // 명사
  target.searchParams.set('num', String(num));

  try {
    const res = await fetch(target.toString(), { headers: { 'User-Agent': 'word-chain-game' } });
    const text = await res.text();
    const code = text.match(/<error_code>\s*(\d+)\s*<\/error_code>/);
    if (code) {
      const msg = (text.match(/<message>([^<]*)<\/message>/) || [])[1] || '';
      return { total: null, words: [], error: `${code[1]} ${msg}`.trim() };
    }
    if (!res.ok) return { total: null, words: [], error: `HTTP ${res.status}` };
    if (!text.trim()) return { total: 0, words: [], error: null }; // 빈 응답 = 결과 없음
    const total = text.match(/<total>\s*(\d+)\s*<\/total>/);
    if (!total) return { total: null, words: [], error: '알 수 없는 응답' };
    // 표제어의 붙임표(-)·띄어쓰기 표시(^) 등을 지운 순수 한글만
    const words = [...text.matchAll(/<word>\s*(?:<!\[CDATA\[)?([^<\]]*)/g)]
      .map((m) => m[1].replace(/[^가-힣]/g, ''))
      .filter(Boolean);
    return { total: Number(total[1]), words, error: null };
  } catch (e) {
    return { total: null, words: [], error: String(e && e.message || e) };
  }
}

async function cached(ctx, key, maxAge, compute) {
  const cache = caches.default;
  const cacheKey = new Request(`https://dict-cache.local/${key}`);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const body = await compute();
  const ok = body.error == null;
  const out = json(body, 200, ok ? `public, max-age=${maxAge}` : 'no-store');
  if (ok) ctx.waitUntil(cache.put(cacheKey, out.clone()));
  return out;
}

/** /api/dict?q=단어 → 사전에 명사로 있는지 */
async function dict(env, url, ctx) {
  const q = (url.searchParams.get('q') || '').trim();
  if (!/^[가-힣]{1,20}$/.test(q)) return json({ q, exists: false });
  if (!env.STDICT_KEY) return json({ q, exists: null }); // 사전 미설정

  // v2: 예전(잘못 저장된) 캐시 무시
  return cached(ctx, `v2/${encodeURIComponent(q)}`, 604800, async () => {
    const r = await stdictSearch(env, q, 'exact', 10);
    if (r.error) console.error('stdict error', q, r.error);
    return { q, exists: r.error ? null : r.total > 0, error: r.error };
  });
}

/** /api/next?c=글자&min=2 → 그 글자로 시작하는 (min 글자 이상) 명사가 있는지 = 한방 단어 판정용 */
async function nextWords(env, url, ctx) {
  const c = (url.searchParams.get('c') || '').trim();
  const min = Math.max(1, Math.min(10, Number(url.searchParams.get('min')) || 2));
  if (!/^[가-힣]$/.test(c)) return json({ c, possible: false });
  if (!env.STDICT_KEY) return json({ c, possible: null });

  return cached(ctx, `next/v1/${encodeURIComponent(c)}/${min}`, 2592000, async () => {
    const r = await stdictSearch(env, c, 'start', 100);
    if (r.error) {
      console.error('stdict next error', c, r.error);
      return { c, possible: null, error: r.error };
    }
    const usable = r.words.filter((w) => w.length >= min && w[0] === c);
    // 100개 안에 쓸 만한 단어가 없어도 전체 개수가 그보다 많으면 있다고 본다
    const possible = usable.length > 0 || r.total > r.words.length;
    return { c, possible, count: r.total, sample: usable.slice(0, 5), error: null };
  });
}

/* ---------------- 유틸 ---------------- */

function errorPage(message, status) {
  const esc = String(message).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const html = `<!DOCTYPE html><html lang="ko"><meta charset="utf-8"><title>로그인 오류</title>
<body style="font-family:sans-serif;background:#fff8ea;display:grid;place-items:center;height:100vh;margin:0">
<div style="background:#fff;padding:28px 36px;border-radius:20px;box-shadow:0 6px 0 #f0e2c8;max-width:520px;text-align:center">
<h2 style="color:#ff7a59;margin-top:0">로그인 오류</h2><p>${esc}</p>
<a href="/" style="display:inline-block;margin-top:10px;padding:10px 18px;background:#2ec49a;color:#fff;border-radius:12px;text-decoration:none">게임으로 돌아가기</a>
</div></body></html>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

function json(obj, status = 200, cacheControl = 'no-store') {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cacheControl },
  });
}

function cookie(name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function tokenCookies(tok) {
  const ttl = Math.max(60, Number(tok.expiresIn || 86400) - 60);
  return [
    cookie(COOKIE_ACCESS, tok.accessToken, ttl),
    cookie(COOKIE_REFRESH, tok.refreshToken || '', 60 * 60 * 24 * 29),
  ];
}

function getCookie(request, name) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}
