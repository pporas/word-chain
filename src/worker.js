// 치지직 끝말잇기 - Cloudflare Worker
// - /auth/*  : 치지직 OAuth 로그인 (Client Secret 은 Worker 안에만 존재)
// - /api/*   : 치지직 Open API 프록시 (토큰은 HttpOnly 쿠키에 보관)
// - 그 외     : public/ 정적 파일 (Workers Static Assets)

const CHZZK_API = 'https://openapi.chzzk.naver.com';
const CHZZK_AUTH = 'https://chzzk.naver.com/account-interlock';
const STDICT_API = 'https://stdict.korean.go.kr/api/search.do';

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
      if (path === '/api/config') {
        return json({ login: !!(env.CHZZK_CLIENT_ID && env.CHZZK_CLIENT_SECRET), dict: !!env.STDICT_KEY });
      }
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
  if (!env.CHZZK_CLIENT_ID) return new Response('CHZZK_CLIENT_ID 가 설정되지 않았습니다.', { status: 500 });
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
  if (!code || !state || state !== saved) {
    return new Response('로그인 상태값이 맞지 않습니다. 다시 시도해 주세요.', { status: 400 });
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
    return new Response(`토큰 발급 실패: ${JSON.stringify(body)}`, { status: 502 });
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

/* ---------------- 표준국어대사전 단어 확인 ---------------- */

async function dict(env, url, ctx) {
  const q = (url.searchParams.get('q') || '').trim();
  if (!/^[가-힣]{1,20}$/.test(q)) return json({ q, exists: false });
  if (!env.STDICT_KEY) return json({ q, exists: null }); // 사전 미설정 → 검사 생략

  const cache = caches.default;
  const cacheKey = new Request(`https://dict-cache.local/${encodeURIComponent(q)}`);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  const target = new URL(STDICT_API);
  target.searchParams.set('key', env.STDICT_KEY);
  target.searchParams.set('q', q);
  target.searchParams.set('req_type', 'json');
  target.searchParams.set('advanced', 'y');
  target.searchParams.set('method', 'exact');
  target.searchParams.set('pos', '1'); // 명사
  target.searchParams.set('num', '10');

  let exists = null;
  try {
    const res = await fetch(target.toString());
    const text = await res.text();
    if (!res.ok) exists = null;
    else if (!text.trim()) exists = false; // 결과 없으면 빈 응답
    else {
      const data = JSON.parse(text);
      exists = Number(data?.channel?.total || 0) > 0;
    }
  } catch {
    exists = null;
  }

  const out = json({ q, exists }, 200, exists === null ? 'no-store' : 'public, max-age=604800');
  if (exists !== null) ctx.waitUntil(cache.put(cacheKey, out.clone()));
  return out;
}

/* ---------------- 유틸 ---------------- */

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
