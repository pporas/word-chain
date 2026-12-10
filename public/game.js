/* 끝말잇기 교실 — 스트리머 vs 시청자 (치지직 Open API) */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* =========================================================
   * 설정
   * ======================================================= */
  const DEFAULTS = {
    streamerLives: 3,
    viewerLives: 3,
    viewerStartTime: 15,
    viewerMinTime: 8,
    viewerTimeDecrease: 2,
    defaultsVersion: 6, // 기본값을 바꿀 때 올림 (loadSettings 참고)
    streamerTimeMultiplier: 2,
    maxSeats: 5,
    mode: 'seats', // seats: 착석 순서(최대 10명) / unlimited: 누구나 참여(의자 5개)
    firstTurn: 'streamer',
    minWordLength: 2,
    prefix: '!',
    dueum: true,
    useDict: true,
    dictScope: 'std', // 사전 범위: std 표준국어대사전 / urim 우리말샘 / all 우리말샘+방언·북한어·옛말
    banHanbang: true,
    announce: false,
    avatarStyle: 'human',
    avatarGender: 'crow', // random / m(남자만) / f(여자만) / crow(까마귀)
    volume: 0.5,
    bubbleSeconds: 5,
    showTestPanel: false,
    showWaitingPanel: false,
  };
  const SETTINGS_KEY = 'wordchain.settings.v1';
  let S = loadSettings();

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      // 기본값이 바뀐 항목은 예전에 저장한 설정에도 한 번 새 기본값을 적용
      if ((saved.defaultsVersion || 1) < 2) {
        delete saved.viewerTimeDecrease; // 0.5초 → 2초
        delete saved.avatarGender; // 랜덤 → 까마귀
      }
      if ((saved.defaultsVersion || 1) < 4) delete saved.viewerLives; // 시청자 목숨 기본 3
      if ((saved.defaultsVersion || 1) < 5) delete saved.maxSeats; // 방 기본 좌석 8 → 5
      if ((saved.defaultsVersion || 1) < 6) { delete saved.showTestPanel; delete saved.showWaitingPanel; } // 기본으로 숨김
      return { ...DEFAULTS, ...saved, defaultsVersion: 6 };
    } catch {
      return { ...DEFAULTS };
    }
  }
  function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(S)); }

  /** 시청자 시간: 시청자 턴이 지날수록 줄어들고 최소 시간 아래로는 안 내려감 */
  function viewerTime(idx = G.viewerTurnIdx) {
    const passed = Math.max(0, idx - 1);
    return Math.max(S.viewerMinTime, S.viewerStartTime - S.viewerTimeDecrease * passed);
  }
  function streamerTime() {
    return viewerTime(Math.max(1, G.viewerTurnIdx)) * S.streamerTimeMultiplier;
  }

  /* =========================================================
   * 한글 · 두음법칙
   * ======================================================= */
  const HANGUL_BASE = 0xac00;
  function decompose(ch) {
    const c = ch.charCodeAt(0) - HANGUL_BASE;
    if (c < 0 || c > 11171) return null;
    return { cho: Math.floor(c / 588), jung: Math.floor((c % 588) / 28), jong: c % 28 };
  }
  function compose(cho, jung, jong) {
    return String.fromCharCode(HANGUL_BASE + cho * 588 + jung * 28 + jong);
  }
  // 중성 인덱스: ㅑ2 ㅕ6 ㅖ7 ㅛ12 ㅠ17 ㅣ20
  const DUEUM_R_TO_O = new Set([2, 6, 7, 12, 17, 20]); // 랴려례료류리 → 야여예요유이
  const DUEUM_N_TO_O = new Set([6, 7, 12, 17, 20]); // 녀녜뇨뉴니 → 여예요유이
  function dueum(ch) {
    const d = decompose(ch);
    if (!d) return null;
    if (d.cho === 5) { // ㄹ
      return compose(DUEUM_R_TO_O.has(d.jung) ? 11 : 2, d.jung, d.jong); // ㅇ 또는 ㄴ
    }
    if (d.cho === 2 && DUEUM_N_TO_O.has(d.jung)) return compose(11, d.jung, d.jong);
    return null;
  }
  function startChars(word) {
    const last = word[word.length - 1];
    const list = [last];
    if (S.dueum) {
      const a = dueum(last);
      if (a && a !== last) {
        list.push(a);
        const b = dueum(a); // 례→녜? 없음. 라→나 이후 추가 변환 없음
        if (b && !list.includes(b)) list.push(b);
      }
    }
    return list;
  }

  /* =========================================================
   * 상태
   * ======================================================= */
  const STARTERS = [
    '사과', '기차', '나무', '바다', '하늘', '구름', '학교', '연필', '공책', '토끼', '고양이', '강아지',
    '우유', '자전거', '바나나', '시계', '거울', '모자', '우산', '가방', '의자', '노래', '친구', '과자',
    '사탕', '피자', '두부', '호박', '오이', '감자', '고구마', '수박', '포도', '지구', '우주', '달팽이',
    '거북이', '코끼리', '기린', '사자', '호랑이', '여우', '다람쥐', '소나무', '장미', '무지개', '눈사람',
    '도서관', '운동장', '칠판', '지우개', '선물', '편지', '기타', '피아노', '축구', '야구', '배구',
    '바구니', '자동차', '비행기', '라디오', '사다리', '주머니', '도토리', '보자기', '허수아비', '오리',
  ];

  const G = {
    phase: 'idle', // idle | countdown | playing | paused | ended
    turn: null, // 'streamer' | 'viewers' | null(전환 중)
    turnId: 0,
    chain: [], // {word, role, nick}
    used: new Set(),
    streamerLives: 0,
    viewerLives: 0,
    viewerTurnIdx: 0,
    totalTurns: 0,
    deadline: 0,
    duration: 1,
    pausedRemaining: 0,
    lastTickSec: null,
    currentViewer: null, // 지금 차례인 시청자 id
    lastViewerSeq: -1, // 마지막으로 차례를 받은 시청자의 착석 순번
    waitingForViewer: false, // 앉은 시청자가 없어 멈춘 상태
    dictSkip: false, // 사전 키가 없어 이번 게임은 사전 검사 없이 진행
    stats: { streamerWords: 0, viewerWords: 0, longest: '' },
  };

  const players = new Map(); // id → player
  let seats = []; // 좌석 인덱스 → player id | null
  const waiting = []; // player id 목록
  let me = null; // 로그인한 스트리머 {channelId, channelName}
  let serverOk = false;
  let dictAvailable = false;

  /* =========================================================
   * 효과음 (WebAudio)
   * ======================================================= */
  let audioCtx = null;
  function tone(freq, dur = 0.12, type = 'sine', delay = 0, gain = 1) {
    if (S.volume <= 0) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const t = audioCtx.currentTime + delay;
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25 * S.volume * gain, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(audioCtx.destination);
      o.start(t);
      o.stop(t + dur + 0.02);
    } catch { /* 무시 */ }
  }
  const sfx = {
    good: () => { tone(660, 0.1, 'triangle'); tone(880, 0.14, 'triangle', 0.08); },
    bad: () => tone(180, 0.18, 'square', 0, 0.5),
    tick: () => tone(1200, 0.04, 'square', 0, 0.4),
    join: () => { tone(520, 0.08, 'sine'); tone(780, 0.1, 'sine', 0.06); },
    lose: () => { tone(440, 0.15, 'sawtooth', 0, 0.5); tone(330, 0.2, 'sawtooth', 0.15, 0.5); tone(220, 0.3, 'sawtooth', 0.32, 0.5); },
    win: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, 'triangle', i * 0.12)),
    start: () => tone(880, 0.25, 'triangle'),
  };

  /* =========================================================
   * 캐릭터
   * ======================================================= */
  const SKINS = ['#ffe0c7']; // 피부색은 모두 같은 밝은 톤
  const HAIRS = ['#3b2a20', '#5a3825', '#2b2b2b', '#6b4630']; // 자연스러운 머리색
  const SHIRTS = ['#ff7a59', '#4aa3ff', '#2ec49a', '#ffd257', '#b18cff', '#ff6b8b', '#5fd0e0', '#9ad154', '#ffa24a'];
  // 남성체 / 여성체 머리 모양과 소품
  // 기본 캐릭터: 남자는 짧은 머리, 여자는 긴 머리로 고정. 표정은 기본 웃는 얼굴
  const HAIR_M = ['short'];
  const HAIR_F = ['long'];
  const ACC_M = ['none'];
  const ACC_F = ['none'];
  const MOUTHS = ['smile'];

  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function lookFor(id) {
    const h = hash(String(id));
    const h2 = hash(`${id}#2`);
    const gender = S.avatarGender === 'm' || S.avatarGender === 'f' ? S.avatarGender : ((h2 >>> 12) & 1 ? 'f' : 'm');
    const styles = gender === 'f' ? HAIR_F : HAIR_M;
    const accs = gender === 'f' ? ACC_F : ACC_M;
    return {
      gender,
      skin: SKINS[h % SKINS.length],
      hair: HAIRS[(h >>> 3) % HAIRS.length],
      shirt: SHIRTS[(h >>> 7) % SHIRTS.length],
      style: styles[(h >>> 11) % styles.length],
      acc: accs[h2 % accs.length],
      mouth: MOUTHS[(h2 >>> 4) % MOUTHS.length],
      blink: ((h2 >>> 8) % 40) / 10, // 깜빡이는 타이밍을 사람마다 다르게
      mannequin: ((h >>> 15) & 1) === 1,
    };
  }
  /** 까마귀 모드: 사람 대신 까마귀 그림 (스트리머 검정 · 시청자 흰색) */
  function isCrow() { return S.avatarGender === 'crow'; }
  function buildAvatar(look, extraClass = '', role = 'viewer') {
    const a = document.createElement('div');
    if (isCrow()) {
      a.className = `avatar crow ${extraClass}`;
      const img = document.createElement('img');
      img.src = role === 'streamer' ? 'img/crow-black.png?v=2' : 'img/crow-white.png?v=2';
      img.alt = '';
      img.draggable = false;
      a.appendChild(img);
      return a;
    }
    const isMannequin = S.avatarStyle === 'mannequin' || (S.avatarStyle === 'mix' && look.mannequin);
    const style = isMannequin ? 'none' : look.style;
    const acc = isMannequin ? 'none' : (look.acc || 'none');
    a.className = `avatar g-${look.gender || 'f'} hair-${style} acc-${acc} mouth-${look.mouth || 'smile'} ${isMannequin ? 'mannequin' : ''} ${extraClass}`;
    a.style.setProperty('--skin', isMannequin ? '#f1dcc0' : look.skin);
    a.style.setProperty('--hair', look.hair);
    a.style.setProperty('--shirt', look.shirt);
    a.style.setProperty('--blink-delay', `${look.blink || 0}s`);
    a.innerHTML = `
      <div class="av-back"></div>
      <div class="av-body"><span class="collar"></span></div>
      <div class="av-head">
        <div class="av-hair"></div>
        <span class="eye l"></span><span class="eye r"></span>
        <span class="cheek l"></span><span class="cheek r"></span>
        <span class="mouth"></span>
        <span class="glasses"><i></i><i></i></span>
      </div>
      <div class="av-acc"><i></i><i></i></div>`;
    return a;
  }
  /** 잠깐 표정 바꾸기: happy(^^) / oops(><) */
  function emote(avatarEl, kind, ms = 1400) {
    if (!avatarEl) return;
    avatarEl.classList.remove('happy', 'oops');
    void avatarEl.offsetWidth;
    avatarEl.classList.add(kind);
    clearTimeout(avatarEl._emoteTimer);
    avatarEl._emoteTimer = setTimeout(() => avatarEl.classList.remove(kind), ms);
  }

  /* =========================================================
   * 플레이어 · 좌석 · 대기열
   * ======================================================= */
  const MAX_SEATS = 10;
  const UNLIMITED_SEATS = 5;
  function isUnlimited() { return S.mode === 'unlimited'; }
  /** 무제한 모드: !참여 한 사람 수만큼 자리가 늘어남 (인원 제한 없음) */
  function isGrow() { return S.mode === 'grow'; }
  function seatCount() {
    if (isUnlimited()) return UNLIMITED_SEATS;
    if (isGrow()) return seats.length;
    return Math.min(MAX_SEATS, S.maxSeats);
  }
  /** 무제한 모드: 맨 뒤의 빈자리는 정리 (중간 빈자리는 다른 사람이 움직이지 않게 그대로 둠) */
  function trimSeats() {
    if (!isGrow()) return;
    while (seats.length && seats[seats.length - 1] == null) seats.pop();
  }
  /** 빈자리 번호 (무제한 모드에서는 없으면 새 자리를 만듦) */
  function freeSeat() {
    const free = seats.indexOf(null);
    if (free >= 0 || !isGrow()) return free;
    seats.push(null);
    return seats.length - 1;
  }

  /** 언리밋 모드: 채팅한 사람을 의자에 앉힘 (꽉 차면 가장 오래 조용했던 사람과 교대) */
  function showInSeat(p) {
    p.lastActive = Date.now();
    if (p.seat != null) return;
    let free = seats.indexOf(null);
    if (free < 0) {
      let oldest = null;
      seats.forEach((id) => {
        const q = players.get(id);
        if (q && (!oldest || (q.lastActive || 0) < (oldest.lastActive || 0))) oldest = q;
      });
      free = oldest.seat;
      leaveSeat(oldest);
    }
    sitDown(p, free);
    renderSeats();
  }

  function seatedCount() { return seats.filter(Boolean).length; }
  /** 자리 번호 순서대로 정렬된 시청자 목록 */
  function seatedPlayers() {
    return seats.filter(Boolean).map((id) => players.get(id)).filter(Boolean).sort((a, b) => a.joinSeq - b.joinSeq);
  }
  /** 지난 차례 다음 사람 (끝까지 가면 처음으로) */
  function pickNextViewer(afterSeq = G.lastViewerSeq) {
    const list = seatedPlayers();
    if (!list.length) return null;
    return list.find((p) => p.joinSeq > afterSeq) || list[0];
  }

  function getPlayer(id, nick) {
    let p = players.get(id);
    if (p) {
      if (nick && p.nick !== nick) {
        p.nick = nick;
        if (p.seat != null) renderSeats();
        if (waiting.includes(id)) renderWaiting();
      }
      return p;
    }
    p = { id, nick: nick || '익명', seat: null, joinSeq: 0, score: 0, look: lookFor(id), bubble: null, justJoined: false };
    players.set(id, p);
    return p;
  }

  function sitDown(p, seatIdx) {
    seats[seatIdx] = p.id;
    p.seat = seatIdx;
    p.joinSeq = seatIdx; // 차례는 자리 순서대로 (자리는 움직이지 않음)
    p.justJoined = true;
    const wi = waiting.indexOf(p.id);
    if (wi >= 0) waiting.splice(wi, 1);
  }

  /** !참여 : 빈자리가 있으면 착석, 없으면 대기열 */
  function joinSeat(p) {
    if (p.seat != null) return 'seated';
    const running = ['countdown', 'playing', 'paused'].includes(G.phase) && !G.waitingForViewer;
    // 게임 도중: 대기열에 있던 사람은 그대로 대기, 착석 순서 모드에선 줄이 있으면 새로 온 사람도 줄 뒤로
    if (running && (waiting.includes(p.id) || (!isGrow() && waiting.length))) {
      if (!waiting.includes(p.id)) waiting.push(p.id);
      renderWaiting();
      toast(`🚶 게임 중이라 ${p.nick} 님은 대기열 ${waiting.indexOf(p.id) + 1}번 · 게임이 끝나면 앉아요`, 'info');
      return 'waiting';
    }
    const free = freeSeat();
    if (free >= 0) {
      sitDown(p, free);
      sfx.join();
      renderSeats();
      renderWaiting();
      resumeIfWaitingForViewer();
      return 'seated';
    }
    if (!waiting.includes(p.id)) waiting.push(p.id);
    renderWaiting();
    toast(`🪑 자리가 꽉 찼어요 · ${p.nick} 님 대기열 ${waiting.indexOf(p.id) + 1}번`, 'info');
    return 'waiting';
  }

  /** !대기 : 대기열로 이동 (앉아 있었다면 자리에서 일어남) */
  function goWaiting(p) {
    if (waiting.includes(p.id)) return;
    const wasSeated = p.seat != null;
    if (wasSeated) leaveSeat(p);
    waiting.push(p.id);
    if (wasSeated) fillSeatsFromWaiting(p.id);
    renderSeats();
    renderWaiting();
    afterSeatChange(p.id);
  }

  function leaveSeat(p) {
    if (p.seat == null) return;
    seats[p.seat] = null;
    p.seat = null;
    p.el = null;
    trimSeats();
  }

  function removePlayer(id) {
    const p = players.get(id);
    if (!p) return;
    leaveSeat(p);
    const wi = waiting.indexOf(id);
    if (wi >= 0) waiting.splice(wi, 1);
    players.delete(id);
    fillSeatsFromWaiting();
    renderSeats();
    renderWaiting();
    afterSeatChange(id);
  }

  /** 빈자리를 대기열 앞사람부터 채움 (except: 방금 대기열로 간 사람은 제외) */
  function fillSeatsFromWaiting(except, gameOver = false) {
    if (isUnlimited()) return;
    // 대기열은 게임 도중에는 들어오지 않고, 게임이 끝날 때 앉음
    // (단, 게임 중에 앉은 시청자가 한 명도 없어 멈춰 있으면 바로 채움)
    const running = ['countdown', 'playing', 'paused'].includes(G.phase) && !G.waitingForViewer;
    if (!gameOver && (isGrow() || running)) return;
    let free;
    let i = 0;
    while (i < waiting.length) {
      const id = waiting[i];
      const p = players.get(id);
      if (!p) { waiting.splice(i, 1); continue; }
      if (id === except) { i++; continue; }
      if ((free = freeSeat()) < 0) break;
      sitDown(p, free); // waiting 에서 제거됨
    }
    trimSeats();
    resumeIfWaitingForViewer();
  }

  /** 차례인 시청자가 자리를 떠나면 다음 사람에게 넘김 */
  function afterSeatChange(leftId) {
    if (G.phase === 'playing' && G.turn === 'viewers' && G.currentViewer === leftId) {
      G.turn = null;
      G.turnId++;
      G.totalTurns--;
      G.viewerTurnIdx--;
      startTurn('viewers');
    } else {
      updateTurnMarks();
    }
  }

  function resizeSeats(n) {
    const removed = [];
    if (seats.length > n) {
      seats.slice(n).filter(Boolean).forEach((id) => removed.push(id));
      seats = seats.slice(0, n);
      removed.forEach((id) => { const p = players.get(id); if (p) { p.seat = null; p.el = null; } });
      if (!isUnlimited()) waiting.unshift(...removed);
    } else {
      while (seats.length < n) seats.push(null);
    }
    fillSeatsFromWaiting();
    renderSeats();
    renderWaiting();
    if (removed.includes(G.currentViewer)) afterSeatChange(G.currentViewer);
  }

  /* =========================================================
   * 렌더링
   * ======================================================= */
  const seatsEl = $('seats');

  function renderSeats() {
    seatsEl.innerHTML = '';
    seatsEl.classList.toggle('unlimited', isUnlimited());
    // 무제한 모드: 맨 끝에 '!참여' 빈자리 하나를 보여줌 (들어오면 그 자리에 앉음)
    const shown = isGrow() ? [...seats, null] : seats;
    const n = shown.length;
    const cols = n <= 5 ? n : n <= 10 ? Math.ceil(n / 2) : bestCols(n); // 10명까지는 최대 두 줄
    seatsEl.style.gridTemplateColumns = `repeat(${cols}, 150px)`;
    shown.forEach((id) => {
      const seat = document.createElement('div');
      seat.className = 'seat';
      if (!id) {
        seat.classList.add('empty');
        seat.innerHTML = `<div class="chair"></div><div class="desk"><span class="nametag">${isUnlimited() ? '빈 자리' : `${S.prefix}참여`}</span></div>`;
        seatsEl.appendChild(seat);
        return;
      }
      const p = players.get(id);
      seat.dataset.id = id;
      p.justJoined = false;

      const bubble = document.createElement('div');
      bubble.className = 'bubble';
      seat.appendChild(bubble);
      seat.appendChild(buildAvatar(p.look));

      seat.style.setProperty('--skin', p.look.skin);
      const desk = document.createElement('div');
      desk.className = 'desk';
      desk.insertAdjacentHTML('beforeend', '<span class="hand l"></span><span class="hand r"></span>');
      const order = document.createElement('span');
      order.className = 'order-num';
      const tag = document.createElement('span');
      tag.className = 'nametag';
      tag.textContent = p.nick;
      tag.title = p.nick;
      desk.append(order, tag);
      seat.appendChild(desk);

      const badge = document.createElement('span');
      badge.className = 'turn-badge hidden';
      seat.appendChild(badge);

      const kick = document.createElement('button');
      kick.className = 'kick';
      kick.type = 'button';
      kick.title = '자리에서 내보내기';
      kick.textContent = '✕';
      kick.addEventListener('click', async () => {
        const ok = await ask({
          title: '자리에서 내보내기',
          message: `'${p.nick}' 님을 자리에서 내보낼까요?`,
          okText: '내보내기',
          danger: true,
        });
        if (ok) removePlayer(id);
      });
      seat.appendChild(kick);
      seatsEl.appendChild(seat);

      p.el = seat;
      applyBubble(p);
    });
    updateTurnMarks();
    updateStats();
    fitSeats();
  }

  /** 자리가 많을 때: 교실 바닥에 가장 크게 들어가는 한 줄 자리 수 */
  function bestCols(n) {
    const floor = seatsEl.parentElement;
    const W = floor.clientWidth - 16;
    const H = floor.clientHeight - 16;
    if (W <= 0 || H <= 0) return Math.ceil(n / Math.ceil(n / 8));
    let best = 1;
    let bestScale = 0;
    for (let c = 1; c <= n; c++) {
      const r = Math.ceil(n / c);
      const w = c * 150 + (c - 1) * 18;
      const h = 50 + r * 130 + (r - 1) * 50 + 36; // 위 여백 + 자리 + 줄 간격 + 아래 표식 자리
      const sc = Math.min(1, W / w, H / h);
      if (sc > bestScale + 0.001) { bestScale = sc; best = c; }
    }
    return best;
  }

  /** 스크롤 대신 교실 바닥에 맞게 책상을 줄여서 위로 붙임 */
  function fitSeats() {
    const floor = seatsEl.parentElement;
    seatsEl.style.transform = '';
    const avail = floor.clientHeight - 16;
    const need = seatsEl.scrollHeight;
    const availW = floor.clientWidth - 16;
    // 가운데 정렬로 양옆으로 넘친 폭은 scrollWidth 에 안 잡히므로 직접 계산
    const cols = (seatsEl.style.gridTemplateColumns.match(/repeat\((\d+)/) || [])[1] || 1;
    const needW = cols * 150 + (cols - 1) * 18;
    let scale = 1;
    if (need > avail && avail > 0) scale = avail / need;
    if (needW > availW && availW > 0) scale = Math.min(scale, availW / needW);
    scale = Math.max(0.25, scale);
    seatsEl.style.transform = scale < 1 ? `scale(${scale.toFixed(3)})` : '';
  }
  window.addEventListener('resize', () => fitSeats());
  // 글꼴을 다 받거나 화면 배치가 바뀌어 교실 바닥 크기가 달라지면 다시 맞춤 (처음 화면과 앉은 뒤 크기가 다르지 않게)
  if (window.ResizeObserver) new ResizeObserver(() => fitSeats()).observe(seatsEl.parentElement);
  if (document.fonts) document.fonts.ready.then(() => fitSeats());

  /** 순번 · 현재 차례 · 다음 차례 표시 */
  function updateTurnMarks() {
    const list = seatedPlayers();
    if (isUnlimited()) { // 누구나 참여: 순서 표시 없음
      list.forEach((p) => {
        if (!p.el || !p.el.isConnected) return;
        p.el.classList.remove('myturn', 'nextturn');
        p.el.querySelector('.turn-badge').classList.add('hidden');
      });
      return;
    }
    const inGame = G.phase === 'playing' || G.phase === 'paused';
    const current = inGame && G.turn === 'viewers' ? G.currentViewer : null;
    const upcoming = inGame ? pickNextViewer(G.turn === 'viewers' ? G.lastViewerSeq : G.lastViewerSeq) : list[0];
    list.forEach((p) => {
      if (!p.el || !p.el.isConnected) return;
      p.el.querySelector('.order-num').textContent = p.seat + 1; // 자리 번호 = 순서
      const isCur = p.id === current;
      const isNext = !isCur && upcoming && p.id === upcoming.id && G.phase !== 'idle' && G.phase !== 'ended';
      p.el.classList.toggle('myturn', isCur);
      p.el.classList.toggle('nextturn', !!isNext);
      const badge = p.el.querySelector('.turn-badge');
      badge.classList.toggle('hidden', !isCur && !isNext);
      badge.textContent = isCur ? '✏️ 내 차례!' : '다음 차례';
    });
  }

  function renderWaiting() {
    const box = $('waiting');
    box.innerHTML = '';
    if (!waiting.length) {
      box.innerHTML = `<span class="muted small">대기 중인 시청자가 없어요 · ${S.prefix}대기 로 줄 서기</span>`;
    } else {
      waiting.forEach((id, i) => {
        const p = players.get(id);
        if (!p) return;
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.textContent = `${i + 1}. ${p.nick}`;
        box.appendChild(chip);
      });
    }
    updateStats();
  }

  function updateStats() {
    $('seatStat').textContent = isGrow() ? `${seatedCount()}명` : `${seatedCount()}/${seatCount()}`;
    $('waitStat').textContent = waiting.length;
    const vt = G.phase === 'idle' || G.phase === 'ended' ? viewerTime(1) : viewerTime(Math.max(1, G.viewerTurnIdx));
    $('viewerTimeStat').textContent = `${fmt(vt)}초`;
    document.querySelectorAll('.prefix-show').forEach((el) => { el.textContent = S.prefix; });
  }

  function fmt(n) { return Number.isInteger(n) ? String(n) : n.toFixed(1); }

  /* 말풍선 */
  function setBubble(p, text, cls = '', sub = '') {
    p.bubble = { text, cls, sub, until: Date.now() + S.bubbleSeconds * 1000 };
    applyBubble(p);
    const av = p.el && p.el.querySelector('.avatar');
    if (av) {
      av.classList.add('talk');
      setTimeout(() => av.classList.remove('talk'), 700);
      if (cls === 'ok') emote(av, 'happy');
      else if (cls === 'bad') emote(av, 'oops');
    }
    clearTimeout(p.bubbleTimer);
    p.bubbleTimer = setTimeout(() => applyBubble(p), S.bubbleSeconds * 1000 + 30);
  }
  function applyBubble(p) {
    if (!p.el) return;
    const el = p.el.querySelector('.bubble');
    if (!el) return;
    const b = p.bubble;
    if (!b || b.until < Date.now()) { el.className = 'bubble'; return; }
    el.className = `bubble show ${b.cls}`;
    el.textContent = b.text;
    if (b.sub) {
      const s = document.createElement('small');
      s.textContent = b.sub;
      el.appendChild(s);
    }
  }

  const teacher = { el: $('teacher'), bubble: null };
  /** 교탁의 스트리머 모습 (로그인하면 채널마다 다르게, 남/여 설정 따름) */
  function refreshTeacherAvatar() {
    const base = me ? lookFor(me.channelId || me.channelName) : lookFor('streamer');
    const look = { ...base, shirt: '#ff6b8b', mannequin: false };
    const old = $('streamerAvatar');
    if (old) old.replaceWith(Object.assign(buildAvatar(look, '', 'streamer'), { id: 'streamerAvatar' }));
  }
  function teacherSay(text, cls = '', sub = '') { setBubble(teacher, text, cls, sub); }
  refreshTeacherAvatar();

  /* 칠판 */
  function renderBoard(animate) {
    const wordEl = $('currentWord');
    const last = G.chain[G.chain.length - 1];
    wordEl.classList.remove('small');
    if (!last) {
      wordEl.textContent = G.phase === 'idle' ? '게임 시작을 눌러주세요' : '';
      wordEl.classList.add('small');
      $('nextHint').innerHTML = '&nbsp;';
    } else {
      wordEl.textContent = '';
      wordEl.append(document.createTextNode(last.word.slice(0, -1)));
      const span = document.createElement('span');
      span.className = 'last';
      span.textContent = last.word.slice(-1);
      wordEl.appendChild(span);
      const chars = startChars(last.word);
      $('nextHint').innerHTML = `다음 글자 <b>${chars[0]}</b>${chars.length > 1 ? ` <span>(또는 ${chars.slice(1).join(', ')})</span>` : ''}`;
    }
    if (animate) {
      wordEl.classList.remove('pop');
      void wordEl.offsetWidth;
      wordEl.classList.add('pop');
    }
    const trail = $('chainTrail');
    trail.innerHTML = '';
    G.chain.slice(-7, -1).forEach((c) => {
      const s = document.createElement('span');
      s.textContent = c.word;
      trail.appendChild(s);
    });
    $('roundInfo').textContent = `턴 ${G.totalTurns}`;
  }

  function renderTurn() {
    const pill = $('turnPill');
    pill.className = 'turn-pill';
    const streamerTurn = G.phase === 'playing' && G.turn === 'streamer';
    if (G.phase === 'paused') pill.textContent = G.waitingForViewer ? '🪑 시청자 기다리는 중' : '⏸ 일시정지';
    else if (G.phase === 'countdown') pill.textContent = '곧 시작!';
    else if (G.turn === 'streamer') { pill.textContent = '🎤 스트리머 차례'; pill.classList.add('streamer'); }
    else if (G.turn === 'viewers') {
      const cur = players.get(G.currentViewer);
      pill.textContent = isUnlimited() ? '🙋 시청자 차례 (누구나!)' : `🙋 ${cur ? cur.nick : '시청자'} 차례`;
      pill.classList.add('viewers');
    }
    else pill.textContent = G.phase === 'ended' ? '게임 종료' : (G.phase === 'playing' ? '...' : '대기 중');

    teacher.el.classList.toggle('active', streamerTurn);
    // 입력칸은 항상 쓸 수 있게 두고, 제출은 스트리머 차례에만 받음
    $('streamerForm').classList.toggle('my-turn', streamerTurn);
    if (streamerTurn && document.activeElement !== $('streamerWord') && $('settingsOverlay').classList.contains('hidden')
      && $('askOverlay').classList.contains('hidden')) $('streamerWord').focus();

    $('startBtn').textContent = G.phase === 'idle' || G.phase === 'ended' ? '▶ 게임 시작' : '■ 그만하기';
    $('pauseBtn').disabled = !(G.phase === 'playing' || G.phase === 'paused');
    $('pauseBtn').textContent = G.phase === 'paused' ? '▶ 계속하기' : '⏸ 일시정지';
  }

  /* 단어장 */
  function addHistory(word, role, nick, cls = '') {
    const li = document.createElement('li');
    li.className = cls || role;
    const tag = document.createElement('span');
    tag.className = `tag ${role === 'streamer' ? 's' : role === 'viewer' ? 'v' : 'x'}`;
    tag.textContent = role === 'streamer' ? '스' : role === 'viewer' ? '시' : '!';
    const w = document.createElement('span');
    w.className = 'w';
    w.textContent = word;
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = nick || '';
    li.append(tag, w, who);
    const list = $('history');
    list.prepend(li);
    while (list.children.length > 200) list.lastChild.remove();
    $('historyCount').textContent = `${G.used.size}개`;
  }

  /* 확인 창 (alert/confirm 대신) */
  let askResolve = null;
  function ask({ title, message = '', okText = '확인', cancelText = '취소', danger = false, input = null }) {
    if (askResolve) askResolve(false);
    const field = $('askInput');
    field.classList.toggle('hidden', !input);
    if (input) { field.value = input.value || ''; field.placeholder = input.placeholder || ''; }
    askWithInput = !!input;
    $('askTitle').textContent = title;
    $('askMessage').textContent = message;
    const ok = $('askOk');
    ok.textContent = okText;
    ok.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
    const cancel = $('askCancel');
    cancel.textContent = cancelText || '';
    cancel.classList.toggle('hidden', !cancelText);
    $('askOverlay').classList.remove('hidden');
    setTimeout(() => (input ? field : ok).focus(), 30);
    return new Promise((resolve) => { askResolve = resolve; });
  }
  let askWithInput = false;
  function closeAsk(result) {
    $('askOverlay').classList.add('hidden');
    const r = askResolve;
    askResolve = null;
    // 입력칸이 있으면 확인 → 입력한 글자, 취소 → null
    if (r) r(askWithInput ? (result ? $('askInput').value : null) : result);
  }

  /* 알림 */
  function toast(text, cls = '') {
    const t = document.createElement('div');
    t.className = `toast ${cls}`;
    t.textContent = text;
    $('toasts').appendChild(t);
    setTimeout(() => t.classList.add('out'), 2200);
    setTimeout(() => t.remove(), 2600);
  }

  function confetti() {
    const colors = ['#ff7a59', '#4aa3ff', '#2ec49a', '#ffd257', '#ff6b8b', '#b18cff'];
    for (let i = 0; i < 90; i++) {
      const c = document.createElement('div');
      c.className = 'confetti';
      c.style.left = `${Math.random() * 100}vw`;
      c.style.background = colors[i % colors.length];
      c.style.animationDuration = `${2 + Math.random() * 2}s`;
      c.style.animationDelay = `${Math.random() * 0.6}s`;
      c.style.borderRadius = Math.random() > 0.5 ? '50%' : '2px';
      document.body.appendChild(c);
      setTimeout(() => c.remove(), 5000);
    }
  }

  /* =========================================================
   * 사전
   * ======================================================= */
  const dictCache = new Map(); // 단어 → Promise<{exists, error}>
  let lastDictErrorToast = 0;
  /** 이번 게임에서 사전 검사를 하는지 */
  function dictOn() { return S.useDict && !G.dictSkip; }

  // 한 번 확인한 결과는 브라우저에 저장해서 다음부터는 바로 판정
  const STORE_KEY = 'wordchain.dict.v1';
  const store = (() => {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch { return {}; }
  })();
  let storeTimer = null;
  function remember(key, value) {
    store[key] = value;
    clearTimeout(storeTimer);
    storeTimer = setTimeout(() => {
      const keys = Object.keys(store);
      if (keys.length > 20000) keys.slice(0, keys.length - 20000).forEach((k) => delete store[k]);
      try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch { /* 저장 공간 부족은 무시 */ }
    }, 1000);
  }

  function fetchDict(word) {
    return fetch(`/api/dict?q=${encodeURIComponent(word)}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => ({ exists: j.exists ?? null, error: j.error || null }))
      .catch((e) => ({ exists: null, error: String(e && e.message || e) }));
  }
  /* 사전 단어 목록. 받아오면 서버에 묻지 않고 바로 판정
   *  std   : 표준국어대사전 명사 (data/words.txt)
   *  urim  : 우리말샘에만 있는 명사 (방언·북한어·옛말 제외)
   *  extra : 우리말샘의 방언·북한어·옛말 명사 */
  const LIST_FILES = { std: 'data/words.txt?v=1', urim: 'data/words-urim.txt?v=1', extra: 'data/words-urim-extra.txt?v=1' };
  const SCOPE_LISTS = { std: ['std'], urim: ['std', 'urim'], all: ['std', 'urim', 'extra'] };
  const SCOPE_NAMES = { std: '표준국어대사전', urim: '우리말샘', all: '우리말샘 + 방언·북한어·옛말' };
  const lists = {}; // 이름 → { set, firstMax } (firstMax: 첫 글자 → 그 글자로 시작하는 가장 긴 단어 길이)
  const listLoading = {};
  function loadList(name) {
    if (!listLoading[name]) {
      listLoading[name] = fetch(LIST_FILES[name])
        .then((r) => (r.ok ? r.text() : null))
        .then((t) => {
          const words = t ? t.split('\n').filter(Boolean) : [];
          if (words.length < 50000) throw new Error('목록 파일 이상'); // 잘못 받은 파일은 쓰지 않음
          const firstMax = new Map();
          for (const w of words) if ((firstMax.get(w[0]) || 0) < w.length) firstMax.set(w[0], w.length);
          lists[name] = { set: new Set(words), firstMax };
          if (name === 'std') { dictAvailable = true; $('dictState').textContent = ''; }
          renderListStatus();
        })
        .catch(() => { delete listLoading[name]; });
    }
    return listLoading[name];
  }
  function scopeLists() { return SCOPE_LISTS[S.dictScope] || SCOPE_LISTS.std; }
  /** 지금 사전 범위의 목록이 모두 준비됐는지 */
  function listsReady() { return scopeLists().every((n) => lists[n]); }
  function ensureLists() { return Promise.all(scopeLists().map(loadList)); }
  function scopeCount() { return scopeLists().reduce((a, n) => a + (lists[n] ? lists[n].set.size : 0), 0); }
  function renderListStatus() {
    const el = $('listState');
    if (!el) return;
    el.textContent = listsReady()
      ? `${SCOPE_NAMES[S.dictScope] || SCOPE_NAMES.std} ✅ ${scopeCount().toLocaleString()}개`
      : '단어 목록 받는 중…';
  }
  loadList('std');

  function dictLookup(word) {
    if (!dictOn() || !dictAvailable) return Promise.resolve({ exists: null, error: null });
    if (lists.std) {
      const check = () => ({ exists: scopeLists().some((n) => lists[n] && lists[n].set.has(word)), error: null });
      if (listsReady() || lists.std.set.has(word)) return Promise.resolve(check());
      return ensureLists().then(check); // 넓은 범위 목록을 아직 받는 중이면 기다렸다가 판정
    }
    const saved = store[`w:${word}`];
    if (saved !== undefined) return Promise.resolve({ exists: saved, error: null });
    if (!dictCache.has(word)) {
      const pr = fetchDict(word).then((r) => {
        if (r.exists === null) dictCache.delete(word); // 실패한 결과는 저장하지 않음
        else remember(`w:${word}`, r.exists);
        return r;
      });
      dictCache.set(word, pr);
    }
    return dictCache.get(word);
  }

  /** 그 글자로 시작하는 단어가 사전에 있는지 (한방 단어 판정) */
  const nextCache = new Map();
  function nextLookup(ch) {
    if (lists.std) {
      const check = () => ({ possible: scopeLists().some((n) => lists[n] && (lists[n].firstMax.get(ch) || 0) >= S.minWordLength), error: null });
      if (listsReady() || (lists.std.firstMax.get(ch) || 0) >= S.minWordLength) return Promise.resolve(check());
      return ensureLists().then(check);
    }
    const key = `${ch}/${S.minWordLength}`;
    const saved = store[`n:${key}`];
    if (saved !== undefined) return Promise.resolve({ possible: saved, error: null });
    if (!nextCache.has(key)) {
      const pr = fetch(`/api/next?c=${encodeURIComponent(ch)}&min=${S.minWordLength}`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((j) => ({ possible: j.possible ?? null, error: j.error || null }))
        .catch((e) => ({ possible: null, error: String(e && e.message || e) }))
        .then((r) => {
          if (r.possible === null) nextCache.delete(key);
          else remember(`n:${key}`, r.possible);
          return r;
        });
      nextCache.set(key, pr);
    }
    return nextCache.get(key);
  }
  function hanbangOn() { return S.banHanbang && dictOn() && dictAvailable; }
  /** 입력이 오자마자 사전 조회를 미리 시작 */
  function prefetch(word) {
    if (!/^[가-힣]+$/.test(word)) return;
    dictLookup(word);
    if (hanbangOn()) startChars(word).forEach((c) => nextLookup(c));
  }

  /* 사전 확인하는 동안은 시계를 멈춘다 (확인 시간 때문에 시간 초과되지 않게).
   * 한 턴에 멈출 수 있는 시간은 FREEZE_BUDGET 까지 (틀린 단어를 연달아 쳐서 시간을 버는 것 방지) */
  const FREEZE_BUDGET = 5000;
  function freezeCredit() {
    if (!G.frozen) return 0;
    return Math.min(performance.now() - G.freezeAt, Math.max(0, FREEZE_BUDGET - G.frozenUsed));
  }
  function freezeClock() {
    if (G.phase !== 'playing' && G.phase !== 'paused') return () => {};
    const tid = G.turnId;
    if (!G.frozen) G.freezeAt = performance.now();
    G.frozen = (G.frozen || 0) + 1;
    let done = false;
    return () => {
      if (done || G.turnId !== tid || !G.frozen) return;
      done = true;
      if (G.frozen === 1 && G.phase === 'playing') {
        const c = freezeCredit();
        G.frozenUsed += c;
        G.deadline += c;
      }
      G.frozen--;
    };
  }
  async function checkWord(word) {
    const unfreeze = freezeClock();
    try { return await validate(word); } finally { unfreeze(); }
  }

  async function validate(word) {
    if (!/^[가-힣]+$/.test(word)) return { ok: false, reason: '한글 단어만 가능' };
    if (word.length < S.minWordLength) return { ok: false, reason: `${S.minWordLength}글자 이상` };
    const last = G.chain[G.chain.length - 1];
    if (last) {
      const allowed = startChars(last.word);
      if (!allowed.includes(word[0])) return { ok: false, reason: `'${allowed.join('/')}'(으)로 시작해야 해요` };
    }
    if (G.used.has(word)) return { ok: false, reason: '이미 나온 단어' };
    if (dictOn() && !dictAvailable) return { ok: false, reason: '사전 연결 안 됨' };
    // 사전 등재 확인과 한방 단어 확인을 동시에 (기다리는 시간 = 둘 중 긴 쪽)
    const ends = hanbangOn() ? startChars(word) : [];
    const [dictR, ...nextR] = await Promise.all([dictLookup(word), ...ends.map((c) => nextLookup(c))]);
    if (dictOn()) {
      let r = dictR;
      if (r.exists === null) r = await dictLookup(word); // 한 번 더 시도
      if (r.exists === false) return { ok: false, reason: '국어사전에 없는 단어' };
      if (r.exists === null) {
        if (Date.now() - lastDictErrorToast > 5000) {
          lastDictErrorToast = Date.now();
          toast(`📕 사전 확인 실패${r.error ? `: ${r.error}` : ''}`, 'bad');
        }
        return { ok: false, reason: '사전 확인 실패 · 다시 입력' };
      }
    }
    if (ends.length && !nextR.some((r) => r.possible === true)) {
      // 끝 글자(두음법칙 포함)로 시작하는 단어가 하나도 없으면 한방 단어
      if (nextR.every((r) => r.possible === false)) {
        return { ok: false, reason: `한방 단어 금지 ('${ends.join('/')}'로 잇는 말이 없어요)` };
      }
      // 확인에 실패한 경우는 막지 않고 넘어감
      const err = nextR.find((r) => r.error);
      if (Date.now() - lastDictErrorToast > 5000) {
        lastDictErrorToast = Date.now();
        toast(`📕 한방 단어 확인 실패${err ? `: ${err.error}` : ''} · 이번 단어는 통과`, 'info');
      }
    }
    return { ok: true };
  }

  /* =========================================================
   * 게임 진행
   * ======================================================= */
  function resetRound() {
    G.chain = [];
    G.used = new Set();
    G.streamerLives = S.streamerLives;
    G.viewerLives = S.viewerLives;
    G.viewerTurnIdx = 0;
    G.totalTurns = 0;
    G.turn = null;
    G.stats = { streamerWords: 0, viewerWords: 0, longest: '' };
    G.currentViewer = null;
    G.lastViewerSeq = -1;
    G.waitingForViewer = false;
    players.forEach((p) => { p.score = 0; });
    $('history').innerHTML = '';
    $('historyCount').textContent = '';
  }

  function putStarter(custom) {
    const pool = STARTERS.filter((w) => !G.used.has(w));
    const word = custom || (pool.length ? pool : STARTERS)[Math.floor(Math.random() * (pool.length || STARTERS.length))];
    G.chain.push({ word, role: 'system', nick: '제시어' });
    G.used.add(word);
    addHistory(word, 'system', '제시어');
    renderBoard(true);
  }

  async function startGame() {
    if (!isUnlimited() && seatedCount() === 0) {
      await ask({
        title: '아직 착석한 시청자가 없어요',
        message: `채팅에 ${S.prefix}참여 를 입력한 시청자가 자리에 앉아야 시작할 수 있어요.`,
        okText: '확인',
        cancelText: null,
      });
      return;
    }
    let skipDict = false;
    if (S.useDict && !dictAvailable) {
      skipDict = await ask({
        title: '국어사전 검사를 할 수 없어요',
        message: 'Cloudflare 에 표준국어대사전 키(STDICT_KEY)가 없거나 서버에 연결되지 않았어요. 사전 검사 없이 시작할까요?',
        okText: '사전 없이 시작',
        cancelText: '취소',
      });
      if (!skipDict) return;
    }
    resetRound();
    G.dictSkip = skipDict;
    G.phase = 'countdown';
    renderBoard();
    renderTurn();
    updateTurnMarks();
    $('resultOverlay').classList.add('hidden');
    const wordEl = $('currentWord');
    for (const n of ['3', '2', '1']) {
      if (G.phase !== 'countdown') return;
      wordEl.textContent = n;
      wordEl.classList.remove('pop', 'small');
      void wordEl.offsetWidth;
      wordEl.classList.add('pop');
      sfx.tick();
      await sleep(700);
    }
    if (G.phase !== 'countdown') return;
    sfx.start();
    G.phase = 'playing';
    putStarter();
    startTurn(S.firstTurn);
  }

  /** 대기열에 있던 시청자는 게임이 끝나면 자동으로 참여 */
  function seatWaitingAfterGame() {
    if (!waiting.length) return;
    const before = waiting.length;
    fillSeatsFromWaiting(null, true);
    const seated = before - waiting.length;
    renderSeats();
    renderWaiting();
    if (seated) toast(`🪑 대기열 ${seated}명이 자리에 앉았어요`, 'info');
  }

  function stopGame() {
    G.phase = 'idle';
    G.turn = null;
    G.turnId++;
    G.currentViewer = null;
    G.waitingForViewer = false;
    seatWaitingAfterGame();
    updateTurnMarks();
    renderTurn();
    renderBoard();
    updateTimerUI(0, 1);
    $('timerNum').textContent = '--';
  }

  function startTurn(side) {
    let viewer = null;
    if (side === 'viewers' && isUnlimited()) {
      G.currentViewer = null;
      G.viewerTurnIdx++;
    } else if (side === 'viewers') {
      viewer = pickNextViewer();
      if (!viewer) { // 앉은 시청자가 없으면 누군가 !참여 할 때까지 멈춤
        G.turn = null;
        G.turnId++;
        G.currentViewer = null;
        G.waitingForViewer = true;
        G.phase = 'paused';
        G.pausedRemaining = 0;
        renderTurn();
        toast(`🪑 앉은 시청자가 없어요 · ${S.prefix}참여 를 기다리는 중`, 'info');
        if (waiting.length) { fillSeatsFromWaiting(); renderSeats(); renderWaiting(); } // 대기열이 있으면 바로 채워서 계속
        return;
      }
      G.currentViewer = viewer.id;
      G.lastViewerSeq = viewer.joinSeq;
      G.viewerTurnIdx++;
    } else {
      G.currentViewer = null;
    }
    G.turn = side;
    G.turnId++;
    G.totalTurns++;
    const sec = side === 'viewers' ? viewerTime() : streamerTime();
    G.duration = sec * 1000;
    G.deadline = performance.now() + G.duration;
    G.frozen = 0;
    G.frozenUsed = 0;
    G.lastTickSec = null;
    renderTurn();
    renderBoard();
    updateTurnMarks();
    updateStats();

    const last = G.chain[G.chain.length - 1];
    if (side === 'viewers') {
      const ch = last ? startChars(last.word).join('/') : '아무 글자';
      announce(`[끝말잇기] ${viewer ? `${viewer.nick}님` : '시청자'} 차례! '${ch}'(으)로 시작하는 단어를 ${S.prefix}단어 로 입력 (${fmt(sec)}초)`);
    }
  }

  function endTurnWithWord(word, role, nick) {
    G.chain.push({ word, role, nick });
    G.used.add(word);
    if (word.length > G.stats.longest.length) G.stats.longest = word;
    if (role === 'streamer') G.stats.streamerWords++;
    else G.stats.viewerWords++;
    addHistory(word, role, nick);
    sfx.good();
    const next = role === 'streamer' ? 'viewers' : 'streamer';
    G.turn = null;
    G.turnId++;
    renderBoard(true);
    renderTurn();
    updateTurnMarks();
    setTimeout(() => { if (G.phase === 'playing' && G.turn === null) startTurn(next); }, 450);
  }

  function onTimeout() {
    const side = G.turn;
    G.turn = null;
    G.turnId++;
    sfx.lose();
    document.querySelector('.classroom').classList.remove('flash-red');
    void document.querySelector('.classroom').offsetWidth;
    document.querySelector('.classroom').classList.add('flash-red');
    if (side === 'streamer') {
      G.streamerLives--;
      toast(`⏰ 스트리머 시간 초과! 목숨 -1 (남은 목숨 ${G.streamerLives})`, 'bad');
      teacherSay('으앗…', 'bad');
      addHistory('시간 초과', 'system', '스트리머', 'fail');
    } else {
      const vp = isUnlimited() ? null : players.get(G.currentViewer);
      const who = vp ? vp.nick : '시청자';
      G.viewerLives--;
      toast(`⏰ ${who} 님 시간 초과! 시청자 목숨 -1 (남은 목숨 ${G.viewerLives})`, 'bad');
      addHistory('시간 초과', 'system', who, 'fail');
      if (vp) setBubble(vp, '으앗…', 'bad', '시간 초과');
    }
    renderTurn();

    if (G.streamerLives <= 0) return endGame('viewers');
    if (G.viewerLives <= 0) return endGame('streamer');

    // 실패한 쪽이 새 제시어로 다시 시작
    setTimeout(() => {
      if (G.phase !== 'playing') return;
      putStarter();
      startTurn(side);
    }, 1600);
  }

  function endGame(winner) {
    G.phase = 'ended';
    G.turn = null;
    G.turnId++;
    G.currentViewer = null;
    seatWaitingAfterGame();
    updateTurnMarks();
    renderTurn();
    updateTimerUI(0, 1);
    $('timerNum').textContent = '--';

    let mvp = null;
    players.forEach((p) => { if (p.score > 0 && (!mvp || p.score > mvp.score)) mvp = p; });

    const streamerWon = winner === 'streamer';
    $('resultEmoji').textContent = streamerWon ? '🎤' : '🎉';
    $('resultTitle').textContent = streamerWon ? '스트리머 승리!' : '시청자 승리!';
    $('resultDesc').textContent = streamerWon
      ? '시청자 연합이 단어를 잇지 못했어요.'
      : '스트리머의 목숨이 모두 사라졌어요!';
    const stats = [
      ['이어간 단어', G.stats.streamerWords + G.stats.viewerWords],
      ['스트리머', `${G.stats.streamerWords}개`],
      ['시청자', `${G.stats.viewerWords}개`],
      ['가장 긴 단어', G.stats.longest || '-'],
      ['MVP', mvp ? `${mvp.nick} ★${mvp.score}` : '-'],
    ];
    const box = $('resultStats');
    box.innerHTML = '';
    stats.forEach(([k, v]) => {
      const d = document.createElement('div');
      const b = document.createElement('b');
      b.textContent = v;
      d.append(b, document.createTextNode(k));
      box.appendChild(d);
    });
    $('resultOverlay').classList.remove('hidden');
    sfx.win();
    confetti();
    if (mvp && mvp.el) mvp.el.classList.add('winner');
    announce(`[끝말잇기] ${streamerWon ? '스트리머' : '시청자'} 승리! 이어간 단어 ${G.stats.streamerWords + G.stats.viewerWords}개${mvp ? ` · MVP ${mvp.nick}` : ''}`);
  }

  function resumeIfWaitingForViewer() {
    if (G.waitingForViewer && G.phase === 'paused' && seatedCount() > 0) {
      G.waitingForViewer = false;
      G.phase = 'playing';
      toast('🙋 시청자가 앉았어요! 다시 시작', 'good');
      startTurn('viewers');
    }
  }

  function togglePause() {
    if (G.waitingForViewer) {
      if (seatedCount() > 0) resumeIfWaitingForViewer();
      else toast(`아직 앉은 시청자가 없어요 · ${S.prefix}참여 를 기다리는 중`, 'info');
      return;
    }
    if (G.phase === 'playing') {
      G.phase = 'paused';
      const c = freezeCredit();
      G.frozenUsed = (G.frozenUsed || 0) + c;
      G.pausedRemaining = Math.max(0, G.deadline + c - performance.now());
    } else if (G.phase === 'paused') {
      G.phase = 'playing';
      G.deadline = performance.now() + G.pausedRemaining;
      if (G.frozen) G.freezeAt = performance.now();
    }
    renderTurn();
  }

  /** 단어장(입력 기록) 초기화: 이미 나온 단어도 다시 쓸 수 있게 됨 */
  function resetHistory() {
    $('history').innerHTML = '';
    G.used = new Set();
    const last = G.chain[G.chain.length - 1];
    if (last && G.phase !== 'idle' && G.phase !== 'ended') {
      G.used.add(last.word);
      addHistory(last.word, last.role === 'system' ? 'system' : last.role, last.nick);
    }
    $('historyCount').textContent = G.used.size ? `${G.used.size}개` : '';
    toast('🧹 입력 기록을 비웠어요', 'info');
  }

  /* 타이머 */
  function updateTimerUI(remaining, duration) {
    const ratio = Math.max(0, Math.min(1, remaining / duration));
    const fill = $('timerFill');
    fill.style.width = `${ratio * 100}%`;
    fill.classList.toggle('warn', ratio < 0.5 && ratio >= 0.25);
    fill.classList.toggle('danger', ratio < 0.25);
    const num = $('timerNum');
    num.textContent = `${(Math.max(0, remaining) / 1000).toFixed(1)}`;
    num.classList.toggle('danger', remaining < 3000 && remaining > 0);
  }
  function loop() {
    document.body.classList.toggle('checking', G.phase === 'playing' && !!G.frozen
      && freezeCredit() < FREEZE_BUDGET - (G.frozenUsed || 0));
    if (G.phase === 'playing' && G.turn) {
      const remaining = G.deadline + freezeCredit() - performance.now();
      updateTimerUI(remaining, G.duration);
      const sec = Math.ceil(remaining / 1000);
      if (sec <= 3 && sec > 0 && sec !== G.lastTickSec) { G.lastTickSec = sec; sfx.tick(); }
      if (remaining <= 0) onTimeout();
    } else if (G.phase === 'paused') {
      updateTimerUI(G.pausedRemaining, G.duration);
    }
    requestAnimationFrame(loop);
  }

  /* =========================================================
   * 입력 처리
   * ======================================================= */
  let viewerQueue = Promise.resolve();

  function viewerAttempt(p, word) {
    const tid = G.turnId;
    prefetch(word); // 사전 조회 미리 시작
    viewerQueue = viewerQueue.then(async () => {
      const stillMine = () => G.phase === 'playing' && G.turn === 'viewers' && G.turnId === tid
        && (isUnlimited() || G.currentViewer === p.id);
      const late = isUnlimited() ? '한 발 늦었어요' : '차례가 지났어요';
      if (!stillMine()) {
        setBubble(p, word, 'ignored', late);
        return;
      }
      const r = await checkWord(word);
      if (!stillMine()) {
        setBubble(p, word, 'ignored', late);
        return;
      }
      if (!r.ok) {
        setBubble(p, word, 'bad', r.reason);
        return;
      }
      p.score++;
      setBubble(p, word, 'ok');
      if (p.el) {
        p.el.classList.remove('winner');
        void p.el.offsetWidth;
        p.el.classList.add('winner');
        setTimeout(() => p.el && p.el.classList.remove('winner'), 1200);
      }
      endTurnWithWord(word, 'viewer', p.nick);
    }).catch((e) => console.error(e));
  }

  let streamerBusy = false;
  async function streamerAttempt(word) {
    if (G.phase !== 'playing' || G.turn !== 'streamer' || streamerBusy) return;
    const tid = G.turnId;
    streamerBusy = true;
    try {
      const r = await checkWord(word);
      if (G.turn !== 'streamer' || G.turnId !== tid) return;
      if (!r.ok) {
        teacherSay(word, 'bad', r.reason);
        sfx.bad();
        const form = $('streamerForm');
        form.classList.remove('shake');
        void form.offsetWidth;
        form.classList.add('shake');
        return;
      }
      teacherSay(word, 'ok');
      $('streamerWord').value = '';
      endTurnWithWord(word, 'streamer', me ? me.channelName : '스트리머');
    } finally {
      streamerBusy = false;
    }
  }

  /** 채팅 한 줄 처리. msg = {id, nick, content, isStreamer} */
  function onChat(msg) {
    const content = String(msg.content || '').trim();

    // 스트리머: 자기 차례에는 ! 없이 단어만 쳐도 인식
    if (msg.isStreamer) {
      const raw = content.startsWith(S.prefix) ? content.slice(S.prefix.length).trim() : content;
      const w = raw.split(/\s+/)[0];
      if (G.phase === 'playing' && G.turn === 'streamer' && /^[가-힣]+$/.test(w)) streamerAttempt(w);
      else if (content.startsWith(S.prefix) && raw) teacherSay(raw);
      return;
    }

    if (!S.prefix || !content.startsWith(S.prefix)) return; // 접두사로 시작해야 인식
    const body = content.slice(S.prefix.length).trim();
    if (!body) return;
    const word = body.split(/\s+/)[0];

    if (isUnlimited()) { // 누구나 참여: 먼저 맞힌 사람이 정답
      if (body === '퇴장' || body === '나가기') { removePlayer(msg.id); return; }
      const p = getPlayer(msg.id, msg.nick);
      showInSeat(p);
      if (['참여', '참가', '입장', '대기'].includes(body)) return;
      if (G.phase === 'playing' && G.turn === 'viewers') {
        setBubble(p, word);
        viewerAttempt(p, word);
      } else {
        setBubble(p, body);
      }
      return;
    }

    if (body === '퇴장' || body === '나가기') {
      removePlayer(msg.id);
      return;
    }

    const p = getPlayer(msg.id, msg.nick);
    if (body === '참여' || body === '참가' || body === '입장') {
      joinSeat(p);
      return;
    }
    if (body === '대기') {
      goWaiting(p);
      toast(`🚶 ${p.nick} 님 대기열 ${waiting.indexOf(p.id) + 1}번`, 'info');
      return;
    }
    if (p.seat == null) return; // 앉지 않은 사람의 채팅은 무시

    if (G.phase === 'playing' && G.turn === 'viewers') {
      if (G.currentViewer !== p.id) {
        const cur = players.get(G.currentViewer);
        setBubble(p, word, 'ignored', cur ? `지금은 ${cur.nick} 님 차례` : '차례가 아니에요');
        return;
      }
      setBubble(p, word);
      viewerAttempt(p, word);
    } else {
      setBubble(p, body);
    }
  }

  /* =========================================================
   * 치지직 연결
   * ======================================================= */
  function setConn(state, label) {
    const dot = $('connDot');
    dot.className = `conn-dot ${state}`;
    if (label) dot.title = label;
  }

  const parse = (raw) => {
    if (typeof raw === 'string') { try { return JSON.parse(raw); } catch { return {}; } }
    return raw || {};
  };

  /** 사전 키가 실제로 동작하는지 '사과'로 확인 */
  async function checkDictKey(loginOk) {
    const r = await fetchDict('사과');
    const head = loginOk ? '치지직 키 ✅' : '치지직 키 없음';
    if (r.exists === true) {
      $('serverStatus').textContent = `${head} · 사전 키 ✅`;
    } else {
      $('serverStatus').textContent = `${head} · 사전 키 오류: ${r.error || '검색 결과 이상'}`;
      toast(`📕 국어사전 연결 오류: ${r.error || '검색 결과 이상'}`, 'bad');
    }
  }

  async function initAuth() {
    try {
      const res = await fetch('/api/config', { cache: 'no-store' });
      if (!res.ok) throw new Error('no server');
      const cfg = await res.json();
      serverOk = true;
      dictAvailable = dictAvailable || !!cfg.dict;
      $('redirectShow').textContent = cfg.redirectUri || '-';
      $('serverStatus').textContent = `${cfg.login ? '치지직 키 ✅' : `치지직 키 없음: ${(cfg.missing || []).join(', ')}`}` +
        ` · 사전 키 ${cfg.dict ? '확인 중…' : '없음 (STDICT_KEY)'}`;
      if (cfg.dict) checkDictKey(cfg.login);
      if (!cfg.login) {
        $('loginBtn').classList.add('hidden');
        $('channelName').textContent = '서버 키 미설정 (테스트 모드)';
        return;
      }
    } catch {
      serverOk = false;
      $('loginBtn').classList.add('hidden');
      $('serverStatus').textContent = '서버에 연결할 수 없어요 (파일로 직접 열었거나 Worker 오류)';
      $('channelName').textContent = '오프라인 (테스트 모드)';
      return;
    } finally {
      $('dictState').textContent = dictAvailable ? '' : '(STDICT_KEY 없음)';
    }

    const r = await fetch('/api/me', { cache: 'no-store' }).catch(() => null);
    if (!r || !r.ok) {
      $('channelName').textContent = '로그인 필요';
      return;
    }
    const j = await r.json();
    me = j.content || j;
    $('channelName').textContent = me.channelName || '스트리머';
    $('streamerName').textContent = me.channelName || '스트리머';
    refreshTeacherAvatar();
    $('loginBtn').classList.add('hidden');
    $('logoutBtn').classList.remove('hidden');
    connectChat();
  }

  let socket = null;
  let reconnectTimer = null;
  function scheduleReconnect() {
    if (reconnectTimer) return;
    setConn('wait', '재연결 중');
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connectChat(); }, 3000);
  }

  async function connectChat() {
    if (typeof io === 'undefined') { toast('socket.io 를 불러오지 못했어요', 'bad'); return; }
    setConn('wait', '연결 중');
    try {
      if (socket) { try { socket.disconnect(); } catch { /* 무시 */ } socket = null; }
      const res = await fetch('/api/session', { cache: 'no-store' });
      if (res.status === 401) { $('channelName').textContent = '다시 로그인 필요'; setConn(''); return; }
      const j = await res.json();
      const url = (j.content || j).url;
      if (!url) throw new Error('세션 URL 없음');

      const s = io.connect(url, {
        reconnection: false,
        'force new connection': true,
        'connect timeout': 3000,
        transports: ['websocket'],
      });
      socket = s;

      s.on('SYSTEM', async (raw) => {
        const d = parse(raw);
        if (d.type === 'connected') {
          const sessionKey = d.data && d.data.sessionKey;
          const sub = await fetch('/api/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sessionKey }),
          });
          if (!sub.ok) toast('채팅 구독 실패 — 앱 권한(채팅 메시지 조회)을 확인하세요', 'bad');
        } else if (d.type === 'subscribed') {
          setConn('on', '채팅 연결됨');
          toast('💬 치지직 채팅 연결 완료!', 'good');
        } else if (d.type === 'revoked') {
          setConn('', '권한 해제됨');
          toast('채팅 권한이 해제됐어요. 다시 로그인해 주세요.', 'bad');
        }
      });

      s.on('CHAT', (raw) => {
        const d = parse(raw);
        const isStreamer = d.userRoleCode === 'streamer' || (me && d.senderChannelId === me.channelId);
        onChat({
          id: d.senderChannelId || `anon:${d.profile && d.profile.nickname}`,
          nick: (d.profile && d.profile.nickname) || '익명',
          content: d.content,
          isStreamer,
        });
      });

      s.on('disconnect', () => { if (socket === s) { socket = null; scheduleReconnect(); } });
      s.on('connect_error', () => { if (socket === s) { socket = null; scheduleReconnect(); } });
      s.on('connect_timeout', () => { if (socket === s) { socket = null; scheduleReconnect(); } });
    } catch (e) {
      console.error(e);
      scheduleReconnect();
    }
  }

  /* 채팅 안내 (선택) */
  let lastAnnounce = 0;
  function announce(text) {
    if (!S.announce || !me) return;
    const now = Date.now();
    if (now - lastAnnounce < 2500) return;
    lastAnnounce = now;
    fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text.slice(0, 100) }),
    }).catch(() => {});
  }

  /* =========================================================
   * 설정 창
   * ======================================================= */
  const form = $('settingsForm');
  const NUM_KEYS = ['streamerLives', 'viewerLives', 'viewerStartTime', 'viewerMinTime', 'viewerTimeDecrease',
    'streamerTimeMultiplier', 'maxSeats', 'minWordLength', 'volume', 'bubbleSeconds'];
  const BOOL_KEYS = ['dueum', 'useDict', 'banHanbang', 'announce', 'showTestPanel', 'showWaitingPanel'];
  const STR_KEYS = ['dictScope', 'mode', 'avatarGender', 'firstTurn', 'prefix', 'avatarStyle'];

  function fillForm(src) {
    NUM_KEYS.forEach((k) => { if (form.elements[k]) form.elements[k].value = src[k]; });
    BOOL_KEYS.forEach((k) => { if (form.elements[k]) form.elements[k].checked = !!src[k]; });
    STR_KEYS.forEach((k) => { if (form.elements[k]) form.elements[k].value = src[k]; });
    syncFormState();
  }
  function readForm() {
    const out = { ...S };
    const clamp = (v, el) => {
      let n = Number(v);
      if (!Number.isFinite(n)) n = DEFAULTS[el.name];
      if (el.min !== '') n = Math.max(Number(el.min), n);
      if (el.max !== '') n = Math.min(Number(el.max), n);
      return n;
    };
    NUM_KEYS.forEach((k) => { if (form.elements[k]) out[k] = clamp(form.elements[k].value, form.elements[k]); });
    ['streamerLives', 'viewerLives', 'maxSeats', 'minWordLength'].forEach((k) => { out[k] = Math.round(out[k]); });
    BOOL_KEYS.forEach((k) => { if (form.elements[k]) out[k] = form.elements[k].checked; });
    STR_KEYS.forEach((k) => { if (form.elements[k]) out[k] = form.elements[k].value; });
    out.prefix = (out.prefix || '!').trim() || '!';
    if (out.viewerMinTime > out.viewerStartTime) out.viewerMinTime = out.viewerStartTime;
    return out;
  }
  function syncFormState() {
    form.elements.maxSeats.disabled = form.elements.mode.value !== 'seats';
    const t = readForm();
    const steps = t.viewerTimeDecrease > 0 ? Math.ceil((t.viewerStartTime - t.viewerMinTime) / t.viewerTimeDecrease) + 1 : null;
    $('timePreview').textContent =
      `시청자 ${fmt(t.viewerStartTime)}초 → 최소 ${fmt(t.viewerMinTime)}초${steps ? ` (${steps}번째 시청자 턴부터)` : ''} · ` +
      `스트리머 ${fmt(t.viewerStartTime * t.streamerTimeMultiplier)}초 → ${fmt(t.viewerMinTime * t.streamerTimeMultiplier)}초`;
  }
  form.addEventListener('input', syncFormState);

  function renderHowto() {
    const pf = S.prefix;
    $('howtoSteps').innerHTML = isUnlimited()
      ? `<li><b>누구나</b> 바로 참여할 수 있어요 (의자는 ${UNLIMITED_SEATS}개)</li>
         <li>시청자 차례에 <b class="kbd">${pf}단어</b> 를 입력!</li>
         <li><b>가장 먼저</b> 맞힌 사람이 정답</li>`
      : `<li><b class="kbd">${pf}참여</b> 로 자리에 앉아요 (${isGrow() ? '인원 제한 없음 · 들어오는 만큼 자리가 늘어나요' : `최대 ${seatCount()}명`})</li>
         <li>스트리머가 시작하면 <b>자리 번호 순서대로</b> 차례가 와요</li>
         <li>내 차례에 <b class="kbd">${pf}단어</b> 를 입력!</li>`;
    $('howtoExtra').classList.toggle('hidden', isUnlimited());
    $('howtoExtra').innerHTML = isGrow()
      ? `<b>${pf}대기</b> 로 줄 서면 게임이 끝날 때 자동으로 앉아요 · <b>${pf}퇴장</b> 으로 나가기`
      : `자리가 꽉 찼으면 <b>${pf}대기</b> 로 줄 서기 (게임이 끝나면 빈자리에 자동으로 앉아요) · <b>${pf}퇴장</b> 으로 나가기`;
  }

  function applySettings() {
    document.body.classList.toggle('crow-mode', isCrow());
    ensureLists().then(renderListStatus);
    renderListStatus();
    $('testPanel').classList.toggle('hidden', !S.showTestPanel);
    document.querySelector('.waiting-panel').classList.toggle('hidden', !S.showWaitingPanel || isUnlimited());
    if (isUnlimited()) { waiting.length = 0; renderWaiting(); }
    renderHowto();
    if (isGrow()) { trimSeats(); renderSeats(); renderWaiting(); }
    else if (seats.length !== seatCount()) resizeSeats(seatCount());
    else renderSeats();
    renderBoard();
    updateStats();
  }

  $('settingsBtn').addEventListener('click', () => {
    fillForm(S);
    $('settingsOverlay').classList.remove('hidden');
  });
  const closeSettings = () => $('settingsOverlay').classList.add('hidden');
  $('settingsClose').addEventListener('click', closeSettings);
  $('settingsOverlay').addEventListener('click', (e) => { if (e.target.id === 'settingsOverlay') closeSettings(); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    S = readForm();
    saveSettings();
    players.forEach((p) => { p.look = lookFor(p.id); p.justJoined = false; });
    refreshTeacherAvatar();
    applySettings();
    closeSettings();
    toast(G.phase === 'playing' ? '저장됨 (목숨은 다음 게임부터 적용)' : '설정 저장 완료', 'good');
  });
  $('resetSettingsBtn').addEventListener('click', () => fillForm(DEFAULTS));
  $('clearSeatsBtn').addEventListener('click', async () => {
    const ok = await ask({ title: '좌석 비우기', message: '모든 좌석과 대기열을 비울까요?', okText: '비우기', danger: true });
    if (!ok) return;
    players.clear();
    waiting.length = 0;
    seats = seats.map(() => null);
    if (G.phase === 'playing' || G.phase === 'paused') stopGame();
    renderSeats();
    renderWaiting();
  });

  /* =========================================================
   * 버튼 · 키보드
   * ======================================================= */
  $('startBtn').addEventListener('click', async () => {
    if (G.phase === 'idle' || G.phase === 'ended') { startGame(); return; }
    // 묻는 동안 타이머가 흐르지 않게 잠깐 멈춤
    const wasPlaying = G.phase === 'playing';
    if (wasPlaying) togglePause();
    const ok = await ask({
      title: '게임을 그만할까요?',
      message: '지금까지의 진행 상황은 사라지고, 착석한 시청자는 그대로 남아요.',
      okText: '그만하기',
      cancelText: '계속하기',
      danger: true,
    });
    if (ok) stopGame();
    else if (wasPlaying && G.phase === 'paused') togglePause();
  });
  $('pauseBtn').addEventListener('click', togglePause);
  $('againBtn').addEventListener('click', startGame);
  $('askOk').addEventListener('click', () => closeAsk(true));
  $('askCancel').addEventListener('click', () => closeAsk(false));
  $('askOverlay').addEventListener('click', (e) => { if (e.target.id === 'askOverlay') closeAsk(false); });
  $('historyReset').addEventListener('click', resetHistory);
  $('askInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); closeAsk(true); }
  });
  $('closeResultBtn').addEventListener('click', () => $('resultOverlay').classList.add('hidden'));

  function submitStreamerWord() {
    const word = $('streamerWord').value.trim().replace(/^!/, '').split(/\s+/)[0];
    if (!word) return;
    if (G.phase !== 'playing' || G.turn !== 'streamer') {
      toast(G.phase === 'playing' ? '지금은 시청자 차례예요' : '게임을 시작하면 입력할 수 있어요', 'info');
      return;
    }
    streamerAttempt(word);
  }
  // 한글 입력 중(조합 중) Enter 를 누르면 글자가 끝난 뒤에 제출
  let composing = false;
  let submitAfterCompose = false;
  $('streamerWord').addEventListener('compositionstart', () => { composing = true; });
  // 타이핑하는 동안 미리 사전 조회 → Enter 를 누를 때쯤엔 결과가 와 있음
  let typingTimer = null;
  $('streamerWord').addEventListener('input', () => {
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      const w = $('streamerWord').value.trim().replace(/^!/, '').split(/\s+/)[0];
      if (G.phase === 'playing' && w.length >= S.minWordLength) prefetch(w);
    }, 250);
  });
  $('streamerWord').addEventListener('compositionend', () => {
    composing = false;
    if (submitAfterCompose) { submitAfterCompose = false; setTimeout(submitStreamerWord, 0); }
  });
  $('streamerWord').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (e.isComposing || composing || e.keyCode === 229) { submitAfterCompose = true; return; }
    submitStreamerWord();
  });
  $('streamerForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitStreamerWord();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (askResolve) { closeAsk(false); return; } closeSettings(); $('resultOverlay').classList.add('hidden'); }
  });

  /* 테스트 채팅 */
  $('testForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const nick = $('testNick').value.trim() || '시청자';
    const msg = $('testMsg').value.trim();
    if (!msg) return;
    onChat({ id: `test:${nick}`, nick, content: msg, isStreamer: false });
    $('testMsg').value = '';
  });
  const BOT_NAMES = ['감자도리', '모찌떡', '별사탕', '고래밥', '두부한모', '꿀벌이', '초코송이', '말랑콩', '보리차', '귤까기', '마카롱', '솜사탕'];
  $('testBots').addEventListener('click', () => {
    for (let i = 0; i < 3; i++) {
      const nick = `${BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)]}${Math.floor(Math.random() * 90 + 10)}`;
      setTimeout(() => onChat({ id: `test:${nick}`, nick, content: `${S.prefix}참여`, isStreamer: false }), i * 250);
    }
  });

  /* =========================================================
   * 시작
   * ======================================================= */
  seats = Array(seatCount()).fill(null);
  applySettings();
  renderTurn();
  requestAnimationFrame(loop);
  initAuth();

  // 디버그용
  window.wordchain = { onChat, G, players, settings: () => S };
})();
