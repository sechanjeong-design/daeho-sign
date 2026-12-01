// PDF 전자결재 — 화면 동작 (v2.0)
// 서버: 구글 Apps Script(config.js의 API_URL) / PDF 읽기·서명: pdf.js + pdf-lib (브라우저 안에서 처리)
import { API_URL } from './config.js?v=2.0.1';
import { loadPdf, findApprovalCells, stampApprove, stampReject, fmtDateTime } from './core.js?v=2.0.1';

const $ = id => document.getElementById(id);
const IS_MOBILE = (navigator.userAgentData && navigator.userAgentData.mobile) || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const BASE = location.origin + location.pathname;

const store = {
  get(k, d) { try { const v = localStorage.getItem('ea_' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ea_' + k, JSON.stringify(v)); } catch { /* 저장 불가 */ } },
  del(k) { try { localStorage.removeItem('ea_' + k); } catch { /* 무시 */ } },
};

const S = {
  token: store.get('token', null), me: null, hasSign: false, sign: null,
  users: [], approverRoles: [], docs: [], tab: 'todo',
  view: null, prev: 'vHome', cur: null, curPdf: null, up: null, loginId: null, pendingDoc: null,
};
window.__S = S; // 점검용
let UP = null, DOC = null; // 올리기/문서 화면의 PDF 서명기

// ───────────────────────── 서버 통신 ─────────────────────────
async function api(action, data = {}) {
  if (!API_URL || API_URL.startsWith('PASTE')) throw new Error('서버 주소가 아직 설정되지 않았습니다. (config.js)');
  let res;
  try {
    res = await fetch(API_URL, { method: 'POST', body: JSON.stringify({ action, token: S.token, ...data }) });
  } catch {
    throw new Error('서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.');
  }
  let j;
  try { j = await res.json(); } catch { throw new Error('서버 응답이 올바르지 않습니다. 잠시 뒤 다시 해 주세요.'); }
  if (!j.ok) {
    if (j.error === 'LOGIN_REQUIRED') { clearLogin(); throw new Error('다시 로그인해 주세요.'); }
    throw new Error(j.error || '처리하지 못했습니다.');
  }
  return j.data;
}

// ───────────────────────── 화면 전환 ─────────────────────────
const VIEWS = ['vLogin', 'vHome', 'vUpload', 'vDoc', 'vShare', 'vSettings'];
function show(view, title) {
  VIEWS.forEach(v => { $(v).hidden = v !== view; });
  if (view !== 'vSettings') S.prev = view;
  S.view = view;
  $('title').textContent = title || 'PDF 전자결재';
  $('btnBack').hidden = view === 'vHome' || view === 'vLogin';
  $('btnSettings').hidden = view === 'vLogin' || view === 'vSettings';
  $('who').textContent = S.me ? `${S.me.role} ${S.me.name}` : '';
  window.scrollTo(0, 0);
}

$('btnBack').onclick = () => {
  if (S.view === 'vSettings' && (S.prev === 'vDoc' || S.prev === 'vUpload')) {
    show(S.prev, S.prev === 'vDoc' ? '결재 문서' : '결재 올리기');
    const sg = S.prev === 'vDoc' ? DOC : UP;
    if (sg) sg.update();
    return;
  }
  if (S.view === 'vSettings') return goHome();
  if (S.view === 'vUpload' && S.up) return ask('올리기를 그만둘까요?', '', [{ t: '아니오' }, { t: '그만두기', cls: 'primary', fn: () => goHome() }]);
  goHome();
};
$('btnSettings').onclick = () => openSettings();

// ───────────────────────── 시작 / 로그인 ─────────────────────────
async function start() {
  const q = new URLSearchParams(location.search);
  S.pendingDoc = q.get('doc');
  if (S.pendingDoc) history.replaceState(null, '', location.pathname);
  busy('불러오는 중…');
  try {
    const u = await api('users');
    S.users = u.users; S.approverRoles = u.approverRoles;
    if (S.token) {
      try { const m = await api('me'); S.me = m.user; S.hasSign = m.hasSign; } catch { S.me = null; }
    }
  } catch (e) {
    unbusy();
    return ask('시작하지 못했습니다', e.message, [{ t: '다시 시도', cls: 'primary', fn: () => start() }]);
  }
  unbusy();
  if (!S.me) return showLogin();
  afterLogin();
}

function showLogin() {
  const box = $('userList');
  box.innerHTML = '';
  S.loginId = store.get('lastUser', null);
  for (const u of S.users) {
    const b = document.createElement('button');
    b.append(u.name);
    const sm = document.createElement('small'); sm.textContent = u.role; b.appendChild(sm);
    b.className = u.id === S.loginId ? 'on' : '';
    b.onclick = () => { S.loginId = u.id; [...box.children].forEach(x => x.classList.remove('on')); b.classList.add('on'); $('pin').focus(); };
    box.appendChild(b);
  }
  $('pin').value = '';
  show('vLogin', '로그인');
}

async function doLogin() {
  if (!S.loginId) return toast('이름을 먼저 골라 주세요.');
  const pin = $('pin').value.trim();
  if (!pin) return toast('PIN을 입력해 주세요.');
  busy('확인 중…');
  try {
    const r = await api('login', { userId: S.loginId, pin });
    S.token = r.token; S.me = r.user; S.hasSign = r.hasSign;
    store.set('token', r.token); store.set('lastUser', r.user.id);
    unbusy();
    afterLogin();
  } catch (e) { unbusy(); toast(e.message); }
}
$('btnLogin').onclick = doLogin;
$('pin').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });

async function afterLogin() {
  await loadSign();
  if (S.pendingDoc) { const id = S.pendingDoc; S.pendingDoc = null; return openDoc(id); }
  goHome();
  if (!S.sign) toast('처음이시면 오른쪽 위 ⚙에서 서명을 먼저 등록해 주세요.');
}

function clearLogin() {
  S.token = null; S.me = null; S.sign = null;
  store.del('token');
}

async function loadSign() {
  S.sign = null;
  if (!S.me) return;
  const cached = store.get('sign_' + S.me.id, null);
  if (!S.hasSign) { store.del('sign_' + S.me.id); return; }
  if (cached) { S.sign = cached; }
  try {
    const r = await api('getSign');
    S.sign = r.png ? 'data:image/png;base64,' + r.png : null;
    if (S.sign) store.set('sign_' + S.me.id, S.sign);
  } catch { /* 캐시 사용 */ }
}

// ───────────────────────── 결재함 ─────────────────────────
async function goHome(refresh = true) {
  UP = null; DOC = null; S.up = null; S.cur = null;
  show('vHome', 'PDF 전자결재');
  if (refresh) await loadList(); else renderList();
}

async function loadList() {
  if (!S.docs.length) $('docList').textContent = '불러오는 중…';
  try {
    const r = await api('list');
    S.docs = r.docs;
    renderList();
  } catch (e) {
    $('docList').textContent = e.message;
    if (!S.me) showLogin();
  }
}

document.querySelectorAll('.tabs button').forEach(b => {
  b.onclick = () => {
    S.tab = b.dataset.tab;
    document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
    renderList();
  };
});
$('btnRefresh').onclick = () => loadList();
window.addEventListener('focus', () => { if (S.view === 'vHome' && S.me) loadList(); });

function renderList() {
  const me = S.me.id;
  const todo = S.docs.filter(d => d.status === '진행' && d.currentUserId === me);
  const mine = S.docs.filter(d => d.uploaderId === me);
  $('cntTodo').hidden = !todo.length;
  $('cntTodo').textContent = todo.length;
  const list = { todo, mine, all: S.docs }[S.tab];
  const box = $('docList');
  box.innerHTML = '';
  if (!list.length) {
    const p = document.createElement('p');
    p.className = 'muted center';
    p.textContent = { todo: '지금 결재할 문서가 없습니다.', mine: '올린 문서가 없습니다.', all: '문서가 없습니다.' }[S.tab];
    box.appendChild(p);
    return;
  }
  for (const d of list) {
    const it = document.createElement('button');
    it.className = 'item';
    const t = document.createElement('div'); t.className = 't'; t.textContent = d.title;
    const m = document.createElement('div'); m.className = 'm';
    const st = document.createElement('span'); st.className = 'badge b-' + d.status; st.textContent = d.status;
    m.append(st, `  ${d.id} · 기안 ${d.uploaderName} · ${d.createdAt}`);
    if (d.status === '진행' && d.currentUserId === me) {
      const mb = document.createElement('span'); mb.className = 'badge b-mine'; mb.textContent = '내 차례'; mb.style.marginLeft = '6px';
      m.appendChild(mb);
    }
    it.append(t, m, stepChips(d));
    it.onclick = () => openDoc(d.id);
    box.appendChild(it);
  }
}

function stepChips(d) {
  const wrap = document.createElement('div');
  wrap.className = 'steps';
  d.steps.forEach((s, i) => {
    const c = document.createElement('span');
    const isCur = d.status === '진행' && i === d.step;
    c.className = 'chip s-' + s.status + (isCur ? ' cur' : '');
    const mark = s.status === '기안' ? ' 기안' : s.status === '승인' ? ' ✓' : s.status === '반려' ? ' 반려' : isCur ? ' 대기 중' : '';
    c.textContent = `${s.role} ${s.name}${mark}`;
    wrap.appendChild(c);
  });
  return wrap;
}

// ───────────────────────── 결재 올리기 ─────────────────────────
$('btnNew').onclick = () => {
  if (!S.sign) return needSign();
  S.up = null; UP = null;
  $('upPick').hidden = false; $('upForm').hidden = true; $('upActions').hidden = true;
  $('upPages').innerHTML = '';
  show('vUpload', '결재 올리기');
};
$('drop').onclick = () => $('file').click();
$('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) openUpload(f); };

async function openUpload(f) {
  busy('PDF 여는 중…');
  try {
    const bytes = new Uint8Array(await f.arrayBuffer());
    if (!isPdf(bytes)) throw new Error('PDF 파일이 아닙니다.');
    S.up = { bytes, fileName: f.name };
    $('upTitle').value = f.name.replace(/\.pdf$/i, '');
    renderApprovers();
    $('upPick').hidden = true; $('upForm').hidden = false; $('upActions').hidden = false;
    UP = new Signer({ info: $('upInfo'), crop: $('upCrop'), pages: $('upPages') }, '담당');
    await UP.load(bytes);
  } catch (e) {
    ask('PDF를 열지 못했습니다', e.message, [{ t: '확인', cls: 'primary' }]);
  } finally { unbusy(); }
}

function approverUsers() {
  return S.users.filter(u => S.approverRoles.includes(u.role) && u.id !== S.me.id)
    .sort((a, b) => S.approverRoles.indexOf(a.role) - S.approverRoles.indexOf(b.role));
}

function renderApprovers() {
  const box = $('apvList');
  box.innerHTML = '';
  const last = store.get('lastApprovers', null);
  for (const u of approverUsers()) {
    const l = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.value = u.id; cb.checked = last ? last.includes(u.id) : true;
    l.append(cb, `${u.role} ${u.name}`);
    box.appendChild(l);
  }
}

$('btnUpCancel').onclick = () => goHome(false);
$('btnUpSend').onclick = () => {
  const title = $('upTitle').value.trim();
  if (!title) return toast('제목을 입력해 주세요.');
  const ids = [...$('apvList').querySelectorAll('input:checked')].map(x => x.value);
  if (!ids.length) return toast('결재자를 한 명 이상 골라 주세요.');
  const line = approverUsers().filter(u => ids.includes(u.id)).map(u => `${u.role} ${u.name}`).join(' → ');
  const go = withSign => doUpload(title, ids, withSign);
  if (!UP.cells.length || UP.moveMode) {
    return ask("'담당' 칸을 찾지 못했습니다", '서명할 곳을 화면에서 직접 누르거나, 담당 서명 없이 올릴 수 있습니다.', [
      { t: '직접 지정', fn: () => { UP.moveMode = true; UP.update(); } },
      { t: '서명 없이 올리기', cls: 'primary', fn: () => confirmUpload(title, line, () => go(false)) },
    ]);
  }
  confirmUpload(title, line, () => go(true));
};

function confirmUpload(title, line, fn) {
  ask('결재를 올릴까요?', `${title}\n결재선: 담당 ${S.me.name} → ${line}`, [{ t: '취소' }, { t: '올리기', cls: 'primary', fn }]);
}

async function doUpload(title, ids, withSign) {
  busy('올리는 중…');
  try {
    let out = S.up.bytes;
    if (withSign) out = await stampApprove(S.up.bytes, UP.cells, dataUrlBytes(S.sign), { date: new Date(), showDate: true });
    const r = await api('create', { title, fileName: S.up.fileName, approvers: ids, pdf: await toB64(out) });
    store.set('lastApprovers', ids);
    S.up = null;
    showShare(r.doc, 'created');
  } catch (e) {
    ask('올리지 못했습니다', e.message, [{ t: '확인', cls: 'primary' }]);
  } finally { unbusy(); }
}

// ───────────────────────── 문서 보기 / 결재 ─────────────────────────
async function openDoc(id) {
  busy('문서 불러오는 중…');
  try {
    const [g, p] = await Promise.all([api('get', { id }), api('pdf', { id })]);
    S.cur = g.doc;
    S.curPdf = { bytes: fromB64(p.pdf), version: p.version, fileName: p.fileName };
    const mine = myTurn(S.cur);
    show('vDoc', '결재 문서');
    renderDocHead();
    $('docActions').hidden = !mine;
    $('vDoc').classList.toggle('pad-bottom', mine);
    DOC = new Signer({ info: $('docInfo'), crop: $('docCrop'), pages: $('docPages') }, mine ? S.me.role : null);
    await DOC.load(S.curPdf.bytes);
    if (!mine) docStatusInfo();
    renderDocExtra();
    if (mine && !S.sign) needSign();
  } catch (e) {
    ask('문서를 열지 못했습니다', e.message, [{ t: '확인', cls: 'primary', fn: () => (S.me ? goHome() : showLogin()) }]);
  } finally { unbusy(); }
}

const myTurn = d => d.status === '진행' && d.currentUserId === S.me.id;
const curStep = d => (d.status === '진행' ? d.steps[d.step] : null);

function renderDocHead() {
  const d = S.cur;
  $('docTitle').textContent = d.title;
  $('docMeta').textContent = `${d.id} · 기안 ${d.uploaderName} · ${d.createdAt} · ${d.status}`;
  const chips = stepChips(d);
  chips.id = 'docSteps';
  $('docSteps').replaceWith(chips);
  const rej = d.steps.find(s => s.status === '반려');
  $('docReason').hidden = !rej;
  if (rej) $('docReason').textContent = `반려 (${rej.role} ${rej.name}, ${rej.at}): ${rej.reason}`;
}

function docStatusInfo() {
  const d = S.cur, el = $('docInfo');
  let cls = 'gray', msg;
  if (d.status === '진행') { const c = curStep(d); msg = `${c.role} ${c.name} 결재 대기 중입니다.`; cls = 'warn'; }
  else if (d.status === '완료') { msg = '결재가 모두 끝났습니다.'; cls = 'ok'; }
  else if (d.status === '반려') { msg = '반려된 문서입니다.'; cls = 'bad'; }
  else msg = '기안자가 회수한 문서입니다.';
  el.className = 'info ' + cls;
  el.innerHTML = '';
  const s = document.createElement('span'); s.textContent = msg; el.appendChild(s);
}

function renderDocExtra() {
  const d = S.cur, box = $('docExtra');
  box.innerHTML = '';
  const btn = (text, cls, fn) => { const b = document.createElement('button'); b.className = cls; b.textContent = text; b.onclick = fn; box.appendChild(b); };
  if (d.status === '완료' || d.status === '반려') {
    btn(IS_MOBILE ? 'PDF 받기 / 카톡으로 보내기' : 'PDF 파일로 저장', 'kakao big', () => shareFile(S.curPdf.bytes, outName(d)));
  }
  if (d.status === '진행' && d.uploaderId === S.me.id && !myTurn(d)) {
    const c = curStep(d);
    btn(`${c.role} ${c.name}에게 다시 알리기`, 'ghost', () => shareText(requestText(d)));
    btn('회수하기', 'ghost', () => ask('이 문서를 회수할까요?', '회수하면 결재가 중단됩니다. 고쳐서 새로 올려 주세요.', [
      { t: '취소' }, { t: '회수', cls: 'danger fill', fn: doWithdraw }]));
  }
}

$('btnApprove').onclick = () => {
  if (!S.sign) return needSign();
  if (!DOC.cells.length || DOC.moveMode) { DOC.moveMode = true; DOC.update(); return toast('서명이 들어갈 곳을 먼저 눌러 주세요.'); }
  const n = DOC.cells.length;
  ask('정말 승인하시겠습니까?', S.cur.title + (n > 1 ? ` · 결재란 ${n}곳에 서명` : ''), [{ t: '아니오' }, { t: '예', cls: 'primary', fn: doApprove }]);
};

async function doApprove() {
  busy('서명하는 중…');
  try {
    const out = await stampApprove(S.curPdf.bytes, DOC.cells, dataUrlBytes(S.sign), { date: new Date(), showDate: true });
    const r = await api('approve', { id: S.cur.id, version: S.curPdf.version, pdf: await toB64(out) });
    showShare(r.doc, 'approved');
  } catch (e) {
    ask('승인하지 못했습니다', e.message, [{ t: '확인', cls: 'primary' }]);
  } finally { unbusy(); }
}

$('btnReject').onclick = () => {
  const body = document.createElement('div');
  body.innerHTML = '<h3>반려 사유를 입력해 주세요</h3>';
  const ta = document.createElement('textarea');
  ta.placeholder = '예) 단가 재확인 후 다시 올려 주세요';
  ta.maxLength = 1000;
  body.appendChild(ta);
  modal(body, [
    { t: '취소' },
    { t: '반려하기', cls: 'danger fill', check: () => { if (ta.value.trim()) return true; ta.classList.add('err'); ta.focus(); toast('반려 사유를 입력해 주세요.'); return false; },
      fn: () => doReject(ta.value.trim()) },
  ]);
  setTimeout(() => ta.focus(), 50);
};

async function doReject(reason) {
  busy('반려 처리 중…');
  try {
    const now = new Date();
    const cells = DOC.moveMode ? [] : DOC.cells;
    const out = await stampReject(S.curPdf.bytes, cells, await rejectStampPng(), await reasonPagePng(reason, now));
    const r = await api('reject', { id: S.cur.id, version: S.curPdf.version, pdf: await toB64(out), reason });
    showShare(r.doc, 'rejected', reason);
  } catch (e) {
    ask('반려하지 못했습니다', e.message, [{ t: '확인', cls: 'primary' }]);
  } finally { unbusy(); }
}

async function doWithdraw() {
  busy('회수 중…');
  try { await api('withdraw', { id: S.cur.id }); unbusy(); toast('회수했습니다.'); goHome(); }
  catch (e) { unbusy(); ask('회수하지 못했습니다', e.message, [{ t: '확인', cls: 'primary' }]); }
}

// ───────────────────────── 카톡으로 알리기 ─────────────────────────
const docLink = d => `${BASE}?doc=${encodeURIComponent(d.id)}`;
const outName = d => d.fileName.replace(/\.pdf$/i, '') + (d.status === '완료' ? '_결재완료' : d.status === '반려' ? '_반려' : '') + '.pdf';
function requestText(d) {
  const c = curStep(d);
  return `[결재요청] ${d.title}\n기안: ${d.uploaderName} / 결재: ${c.role} ${c.name}님\n아래 링크를 눌러 결재해 주세요.\n${docLink(d)}`;
}

function showShare(d, kind, reason) {
  const msg = $('shareMsg');
  msg.className = 'result' + (kind === 'rejected' ? ' bad' : '');
  msg.innerHTML = '';
  let head, sub, text;
  if (kind === 'rejected') {
    head = '반려했습니다';
    sub = `기안자 ${d.uploaderName}님에게 반려 사실을 알려 주세요.`;
    text = `[결재반려] ${d.title}\n반려: ${S.me.role} ${S.me.name}\n사유: ${reason}\n${docLink(d)}`;
  } else if (d.status === '완료') {
    head = kind === 'created' ? '결재를 올렸습니다' : '결재가 모두 끝났습니다';
    sub = `기안자 ${d.uploaderName}님에게 완료 사실을 알려 주세요.`;
    text = `[결재완료] ${d.title}\n모든 결재가 끝났습니다.\n${docLink(d)}`;
  } else {
    const c = curStep(d);
    head = kind === 'created' ? '결재를 올렸습니다' : '승인했습니다';
    sub = `다음 결재: ${c.role} ${c.name}\n아래 버튼으로 결재 링크를 보내 주세요.`;
    text = requestText(d);
  }
  msg.append(head);
  const sm = document.createElement('small'); sm.textContent = sub; sm.style.whiteSpace = 'pre-line'; msg.appendChild(sm);
  $('btnShareLink').textContent = IS_MOBILE ? '카카오톡으로 알리기' : '알림 문구 복사 (카톡에 붙여넣기)';
  $('shareHint').textContent = IS_MOBILE ? '카카오톡을 고른 뒤 보낼 대화방을 선택하세요.' : '복사한 뒤 카카오톡 대화방에서 Ctrl+V로 붙여넣고 보내세요.';
  $('btnShareLink').onclick = () => shareText(text);
  show('vShare', '알리기');
}
$('btnShareHome').onclick = () => goHome();

async function shareText(text) {
  if (IS_MOBILE && navigator.share) {
    try { await navigator.share({ text }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const ok = await copyText(text);
  if (ok) ask('복사했습니다', '카카오톡 대화방에 붙여넣어 보내 주세요.\n(PC: Ctrl+V / 휴대폰: 입력창을 길게 눌러 붙여넣기)', [{ t: '확인', cls: 'primary' }]);
  else ask('아래 내용을 복사해서 보내 주세요', text, [{ t: '확인', cls: 'primary' }]);
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* 아래 방법 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

async function shareFile(bytes, name) {
  const file = new File([bytes], name, { type: 'application/pdf' });
  if (IS_MOBILE && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
  if (!IS_MOBILE) ask('저장했습니다', '다운로드(↓) 목록의 파일을 카카오톡 대화방 창으로 끌어다 놓으면 보낼 수 있습니다.', [{ t: '확인', cls: 'primary' }]);
  else toast('파일로 저장했습니다.');
}

// ───────────────────────── PDF 서명기 (칸 인식·위치 지정·미리보기) ─────────────────────────
class Signer {
  constructor(el, label) {
    Object.assign(this, { el, label, cells: [], pages: [], moveMode: false, width: 0, job: 0 });
  }

  async load(bytes) {
    this.bytes = bytes;
    this.doc = await loadPdf(bytes);
    this.cells = this.label ? await findApprovalCells(this.doc, this.label) : [];
    this.moveMode = !!this.label && !this.cells.length;
    await this.render();
    this.update();
  }

  async render() {
    const box = this.el.pages;
    box.innerHTML = '';
    this.pages = [];
    const width = Math.min(box.clientWidth || window.innerWidth - 28, 1100);
    this.width = width;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    for (let i = 1; i <= this.doc.numPages; i++) {
      const page = await this.doc.getPage(i);
      const scale = width / page.getViewport({ scale: 1 }).width;
      const vp = page.getViewport({ scale });
      const wrap = document.createElement('div');
      wrap.className = 'page';
      wrap.style.width = vp.width + 'px'; wrap.style.height = vp.height + 'px';
      const cv = document.createElement('canvas');
      cv.width = Math.floor(vp.width * dpr); cv.height = Math.floor(vp.height * dpr);
      const mark = document.createElement('div'); mark.className = 'mark'; mark.hidden = true;
      wrap.append(cv, mark);
      box.appendChild(wrap);
      wrap.addEventListener('click', ev => this.placeAt(i, ev));
      this.pages.push({ num: i, vp, wrap, mark });
      await page.render({ canvasContext: cv.getContext('2d'), viewport: page.getViewport({ scale: scale * dpr }) }).promise;
    }
    this.drawMarks();
  }

  drawMarks() {
    for (const p of this.pages) {
      const c = this.cells.find(x => x.page === p.num);
      if (!c) { p.mark.hidden = true; continue; }
      const [x1, y1, x2, y2] = p.vp.convertToViewportRectangle([c.x, c.y, c.x + c.w, c.y + c.h]);
      Object.assign(p.mark.style, { left: Math.min(x1, x2) + 'px', top: Math.min(y1, y2) + 'px', width: Math.abs(x2 - x1) + 'px', height: Math.abs(y2 - y1) + 'px' });
      p.mark.innerHTML = S.sign ? `<img src="${S.sign}" alt="">` : '';
      p.mark.hidden = false;
    }
  }

  placeAt(num, ev) {
    if (!this.label || !this.moveMode) return;
    const p = this.pages[num - 1];
    const r = p.wrap.getBoundingClientRect();
    const [x, y] = p.vp.convertToPdfPoint(ev.clientX - r.left, ev.clientY - r.top);
    const ref = this.cells.find(c => c.page === num) || this.cells[0];
    const w = ref ? ref.w : 48, h = ref ? ref.h : 34;
    this.cells = this.cells.filter(c => c.page !== num)
      .concat({ page: num, x: x - w / 2, y: y - h / 2, w, h, method: 'manual' })
      .sort((a, b) => a.page - b.page);
    this.moveMode = false;
    this.update();
  }

  update() {
    if (!this.label) { this.el.crop.hidden = true; return; }
    const el = this.el.info, n = this.cells.length, total = this.pages.length || 1, label = this.label;
    const where = total > 1 ? ` (${n}/${total}페이지)` : '';
    let msg, cls = 'ok', btn = '위치 바꾸기';
    if (this.moveMode) {
      msg = n ? (total > 1 ? '위치를 바꿀 페이지에서 새 서명 위치를 눌러 주세요.' : '새 서명 위치를 눌러 주세요.')
              : `'${label}' 칸을 찾지 못했습니다. 서명할 곳을 눌러 주세요.`;
      cls = 'warn'; btn = n ? '취소' : '';
    } else if (this.cells.some(c => c.method === 'estimate')) {
      msg = `'${label}' 칸 위치를 추정한 곳이 있습니다. 빨간 점선을 확인해 주세요.${where}`; cls = 'warn';
    } else if (this.cells.every(c => c.method === 'lines')) {
      msg = `결재란 '${label}' 칸${n > 1 ? ` ${n}곳` : ''}에 서명합니다.${where}`;
    } else msg = `지정한 위치에 서명합니다.${where}`;
    if (!this.moveMode && total > 1 && n < total) cls = 'warn';
    el.className = 'info ' + cls;
    el.innerHTML = '';
    const s = document.createElement('span'); s.textContent = msg; el.appendChild(s);
    if (btn) {
      const b = document.createElement('button');
      b.textContent = btn;
      b.onclick = () => { this.moveMode = !this.moveMode; this.update(); };
      el.appendChild(b);
    }
    this.el.pages.classList.toggle('moving', this.moveMode);
    this.drawMarks();
    this.renderCrop();
  }

  async renderCrop() {
    const box = this.el.crop;
    const job = ++this.job;
    if (!this.cells.length || this.moveMode) { box.hidden = true; return; }
    const im = S.sign ? await loadImage(S.sign) : null;
    const maxW = Math.min((this.el.pages.clientWidth || 320) - 20, 560);
    const multi = this.pages.length > 1;
    const frag = document.createDocumentFragment();
    for (const cell of this.cells) {
      const { cv, rect } = await cropCanvas(this.doc, cell, maxW);
      if (job !== this.job) return;
      const g = cv.getContext('2d');
      g.save(); g.setLineDash([8, 6]); g.lineWidth = 3; g.strokeStyle = '#E53935';
      g.strokeRect(rect.x + 2, rect.y + 2, rect.w - 4, rect.h - 4); g.restore();
      if (im) {
        const k = Math.min(rect.w * 0.88 / im.width, rect.h * 0.7 / im.height);
        g.globalAlpha = 0.75;
        g.drawImage(im, rect.x + (rect.w - im.width * k) / 2, rect.y + (rect.h - im.height * k) / 2 - rect.h * 0.06, im.width * k, im.height * k);
        g.globalAlpha = 1;
      }
      if (multi) frag.appendChild(capEl(`${cell.page}페이지`));
      frag.appendChild(cv);
    }
    if (job !== this.job) return;
    box.innerHTML = '';
    box.appendChild(frag);
    box.appendChild(capEl(S.sign ? '서명 들어갈 자리 미리보기' : '서명 들어갈 자리 (서명을 먼저 등록해 주세요)'));
    box.hidden = false;
  }
}

async function cropCanvas(doc, cell, maxW) {
  const page = await doc.getPage(cell.page);
  const [vx0, vy0, vx1, vy1] = page.view;
  const rx0 = Math.max(vx0, cell.x - cell.w * 3.3), rx1 = Math.min(vx1, cell.x + cell.w * 1.4);
  const ry0 = Math.max(vy0, cell.y - cell.h * 0.5), ry1 = Math.min(vy1, cell.y + cell.h * 2.0);
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const scale = Math.min(maxW / (rx1 - rx0), 8);
  const vp = page.getViewport({ scale: scale * dpr });
  const [a, b, c, d] = vp.convertToViewportRectangle([rx0, ry0, rx1, ry1]);
  const L = Math.min(a, c), T = Math.min(b, d);
  const cv = document.createElement('canvas');
  cv.width = Math.ceil(Math.abs(c - a)); cv.height = Math.ceil(Math.abs(d - b));
  cv.style.width = Math.abs(c - a) / dpr + 'px'; cv.style.display = 'block'; cv.style.margin = '0 auto 6px';
  await page.render({ canvasContext: cv.getContext('2d'), viewport: vp, transform: [1, 0, 0, 1, -L, -T] }).promise;
  const [e, f, g2, h] = vp.convertToViewportRectangle([cell.x, cell.y, cell.x + cell.w, cell.y + cell.h]);
  return { cv, rect: { x: Math.min(e, g2) - L, y: Math.min(f, h) - T, w: Math.abs(g2 - e), h: Math.abs(h - f) } };
}
function capEl(text) { const d = document.createElement('div'); d.className = 'cap'; d.textContent = text; return d; }

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const sg = S.view === 'vDoc' ? DOC : S.view === 'vUpload' ? UP : null;
    if (sg && sg.doc && Math.abs((sg.el.pages.clientWidth || 0) - sg.width) > 30) sg.render().then(() => sg.update());
  }, 300);
});

// ───────────────────────── 반려 도장 / 반려 사유서 ─────────────────────────
const FONT = '"Noto Sans KR","Malgun Gothic","Apple SD Gothic Neo",sans-serif';
function rejectStampPng() {
  const cv = document.createElement('canvas');
  cv.width = 360; cv.height = 220;
  const g = cv.getContext('2d');
  g.strokeStyle = g.fillStyle = '#D32F2F';
  g.lineWidth = 14;
  roundRect(g, 14, 14, 332, 192, 26); g.stroke();
  g.font = `bold 118px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('반려', 180, 116);
  return canvasPng(cv);
}

function reasonPagePng(reason, when) {
  const W = 1240, H = 1754, M = 120;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#C62828'; g.textAlign = 'center';
  g.font = `bold 66px ${FONT}`; g.fillText('반 려 사 유 서', W / 2, 240);
  g.fillRect(W / 2 - 230, 270, 460, 5);
  const rows = [['문서', S.cur.title], ['문서번호', S.cur.id], ['반려일시', fmtDateTime(when)], ['반려자', `${S.me.role} ${S.me.name}`]];
  g.textAlign = 'left'; g.strokeStyle = '#555'; g.lineWidth = 3;
  const keyW = 230, rowH = 92;
  let y = 360;
  for (const [k, v] of rows) {
    g.fillStyle = '#F2F2F2'; g.fillRect(M, y, keyW, rowH);
    g.strokeRect(M, y, keyW, rowH); g.strokeRect(M + keyW, y, W - M * 2 - keyW, rowH);
    g.fillStyle = '#222'; g.font = `bold 34px ${FONT}`; g.fillText(k, M + 28, y + 58);
    g.font = `34px ${FONT}`; g.fillText(ellipsis(g, v, W - M * 2 - keyW - 50), M + keyW + 25, y + 58);
    y += rowH;
  }
  y += 50;
  g.font = `bold 36px ${FONT}`; g.fillStyle = '#222'; g.fillText('반려 사유', M, y);
  y += 25;
  const boxH = H - y - 230;
  g.strokeRect(M, y, W - M * 2, boxH);
  g.font = `34px ${FONT}`;
  let ly = y + 70;
  for (const ln of wrapText(g, reason, W - M * 2 - 60)) { if (ly > y + boxH - 30) break; g.fillText(ln, M + 30, ly); ly += 54; }
  g.fillStyle = '#888'; g.font = `26px ${FONT}`; g.textAlign = 'center';
  g.fillText('PDF 전자결재에서 생성된 문서입니다.', W / 2, H - 140);
  return canvasPng(cv);
}
function wrapText(g, text, maxW) {
  const out = [];
  for (const para of String(text).split(/\r?\n/)) {
    let line = '';
    for (const ch of para) {
      if (g.measureText(line + ch).width > maxW && line) { out.push(line); line = ch.trim() ? ch : ''; } else line += ch;
    }
    out.push(line);
  }
  return out;
}
function ellipsis(g, s, maxW) {
  s = String(s);
  if (g.measureText(s).width <= maxW) return s;
  while (s.length > 1 && g.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s + '…';
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

// ───────────────────────── 설정 / 서명 등록 ─────────────────────────
const pad = $('pad');
let pctx = null, drawing = false, last = null, dirty = false, importedSign = null;

function openSettings() {
  show('vSettings', '설정');
  $('meInfo').textContent = `${S.me.role} ${S.me.name}`;
  showSaved();
  requestAnimationFrame(setupPad);
}
function needSign() {
  ask('서명을 먼저 등록해 주세요', '한 번 등록하면 휴대폰·PC 어디서든 같은 서명이 들어갑니다.', [{ t: '닫기' }, { t: '서명 등록', cls: 'primary', fn: openSettings }]);
}

function setupPad() {
  const r = pad.getBoundingClientRect();
  if (!r.width) return;
  const dpr = window.devicePixelRatio || 1;
  pad.width = Math.round(r.width * dpr); pad.height = Math.round(r.height * dpr);
  pctx = pad.getContext('2d');
  pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  pctx.lineCap = 'round'; pctx.lineJoin = 'round';
  pctx.strokeStyle = pctx.fillStyle = '#111';
  pctx.lineWidth = 3.4;
  dirty = false; importedSign = null;
  $('padHint').hidden = false;
}
const ptOf = e => { const r = pad.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
pad.addEventListener('pointerdown', e => {
  e.preventDefault();
  if (importedSign || !pctx) setupPad();
  pad.setPointerCapture(e.pointerId);
  drawing = true; last = ptOf(e);
  pctx.beginPath(); pctx.arc(last.x, last.y, 1.7, 0, Math.PI * 2); pctx.fill();
  dirty = true; $('padHint').hidden = true;
});
pad.addEventListener('pointermove', e => {
  if (!drawing) return;
  e.preventDefault();
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  for (const ev of evs.length ? evs : [e]) {
    const p = ptOf(ev);
    const mid = { x: (last.x + p.x) / 2, y: (last.y + p.y) / 2 };
    pctx.beginPath(); pctx.moveTo(last.x, last.y); pctx.quadraticCurveTo(last.x, last.y, mid.x, mid.y); pctx.lineTo(p.x, p.y); pctx.stroke();
    last = p;
  }
});
['pointerup', 'pointercancel'].forEach(t => pad.addEventListener(t, () => { drawing = false; }));
$('padClear').onclick = setupPad;
$('padImg').onclick = () => $('imgFile').click();
$('imgFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const img = await loadImage(URL.createObjectURL(f));
    const s = Math.min(1, 700 / Math.max(img.width, img.height));
    const cv = document.createElement('canvas');
    cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
    const g = cv.getContext('2d');
    g.drawImage(img, 0, 0, cv.width, cv.height);
    const d = g.getImageData(0, 0, cv.width, cv.height);
    for (let i = 0; i < d.data.length; i += 4) {
      if (d.data[i] > 225 && d.data[i + 1] > 225 && d.data[i + 2] > 225) d.data[i + 3] = 0;   // 흰 배경 → 투명
    }
    g.putImageData(d, 0, 0);
    const url = trimCanvas(cv);
    if (!url) return toast('이미지에서 도장/서명을 찾지 못했습니다.');
    setupPad();
    importedSign = url;
    const im = await loadImage(url);
    const r = pad.getBoundingClientRect();
    const k = Math.min((r.width - 20) / im.width, (r.height - 20) / im.height);
    pctx.drawImage(im, (r.width - im.width * k) / 2, (r.height - im.height * k) / 2, im.width * k, im.height * k);
    dirty = true; $('padHint').hidden = true;
  } catch { toast('이미지를 불러오지 못했습니다.'); }
};

$('padSave').onclick = async () => {
  if (!dirty) return toast('서명을 먼저 그려 주세요.');
  const url = importedSign || trimCanvas(pad);
  if (!url) return toast('서명을 먼저 그려 주세요.');
  busy('서명 저장 중…');
  try {
    await api('saveSign', { png: url.split(',')[1] });
    S.sign = url; S.hasSign = true;
    store.set('sign_' + S.me.id, url);
    showSaved();
    unbusy();
    toast('서명을 저장했습니다.');
    setTimeout(() => { if (S.view === 'vSettings') $('btnBack').click(); }, 600);   // 저장 후 하던 화면으로
  } catch (e) { unbusy(); ask('저장하지 못했습니다', e.message, [{ t: '확인', cls: 'primary' }]); }
};

function showSaved() {
  $('signPreview').hidden = !S.sign;
  if (S.sign) $('signPreview').src = S.sign;
  $('savedLabel').textContent = S.sign ? '저장된 서명' : '저장된 서명 없음';
}

$('btnLogout').onclick = () => ask('로그아웃할까요?', '', [{ t: '취소' }, { t: '로그아웃', cls: 'primary', fn: async () => {
  try { await api('logout'); } catch { /* 무시 */ }
  clearLogin(); S.docs = [];
  showLogin();
} }]);

function trimCanvas(cv) {
  const g = cv.getContext('2d');
  const { width: W, height: H } = cv;
  const d = g.getImageData(0, 0, W, H).data;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (d[(y * W + x) * 4 + 3] > 10) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  const p = Math.round(Math.max(W, H) * 0.01) + 2;
  x0 = Math.max(0, x0 - p); y0 = Math.max(0, y0 - p); x1 = Math.min(W - 1, x1 + p); y1 = Math.min(H - 1, y1 + p);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

// ───────────────────────── 공통 ─────────────────────────
function modal(body, buttons) {
  const mb = $('mBody'), bt = $('mBtns');
  mb.innerHTML = '';
  if (typeof body === 'string') mb.textContent = body; else mb.appendChild(body);
  bt.innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button');
    el.textContent = b.t;
    el.className = b.cls || 'ghost';
    el.onclick = () => { if (b.check && !b.check()) return; $('modal').hidden = true; if (b.fn) b.fn(); };
    bt.appendChild(el);
  }
  $('toast').hidden = true;
  $('modal').hidden = false;
}
function ask(title, text, buttons) {
  const d = document.createElement('div');
  const h = document.createElement('h3'); h.textContent = title; d.appendChild(h);
  if (text) { const p = document.createElement('p'); p.textContent = text; d.appendChild(p); }
  modal(d, buttons);
}
let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3000);
}
function busy(text) { $('busyText').textContent = text || '처리 중…'; $('busy').hidden = false; }
function unbusy() { $('busy').hidden = true; }

function isPdf(b) {
  const n = Math.min(b.length - 4, 1024);
  for (let i = 0; i < n; i++) if (b[i] === 0x25 && b[i + 1] === 0x50 && b[i + 2] === 0x44 && b[i + 3] === 0x46) return true;
  return false;
}
function toB64(bytes) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(',')[1]);
    fr.onerror = () => rej(new Error('파일 변환 실패'));
    fr.readAsDataURL(new Blob([bytes]));
  });
}
function fromB64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const dataUrlBytes = url => fromB64(url.split(',')[1]);
function canvasPng(cv) {
  return new Promise((res, rej) => cv.toBlob(b => (b ? b.arrayBuffer().then(a => res(new Uint8Array(a))) : rej(new Error('이미지 생성 실패'))), 'image/png'));
}
function loadImage(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}

// ───────────────────────── 시작 ─────────────────────────
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
start();
window.ready = true;
