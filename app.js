import * as E from './engine.js';
import { lookupPlate, recognize } from './services.js';
import * as cloud from './cloud.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => `₪${Math.round(n).toLocaleString('he-IL')}`;

// ---------- local storage (drafts always; intakes too in local mode)
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

let DATA = { kits: [], models: [], jobs: [], engines: {}, terms: [] };
let CLOUD_TERMS = null; // typed services/repairs from earlier intakes, loaded once
const STEPS = ['plate', 'vehicle', 'customer', 'km', 'service', 'complaint', 'summary'];
let draft = null;

let CLOUD = false;
let profile = null;
async function loadData() {
  const get = (f) => (CLOUD ? cloud.loadCatalogFile(f) : fetch(`data/${f}`).then((r) => r.json()));
  const [kits, models, jobs, engines] = await Promise.all([get('kits.json'), get('models.json'), get('jobs.json'),
    get('engines.json').catch(() => ({}))]); // engines.json is optional
  DATA = { kits, models, jobs, engines: engines ?? {}, terms: [] };
  DATA.terms = baseTerms();
}

function newDraft() {
  return {
    id: crypto.randomUUID?.() ?? String(Date.now()),
    createdAt: new Date().toISOString(),
    plate: '', platePhoto: null, gov: null, model: null,
    kodan: '', // the car's immobiliser keypad code, optional
    customer: null, orderPhoto: null, // customer = { type: 'existing' | 'albar' | 'other', name, phone, orderNo }
    km: '', kmPhoto: null,
    kitCode: null, customService: '', addOns: [], extraJobs: [], extras: [], repairOnly: false,
    complaint: '', status: 'draft',
  };
}

// ---------- shell
function setHeader(title, showBack) {
  $('#title').textContent = title;
  $('#back').hidden = !showBack;
}
function setSteps(i) {
  const el = $('#steps');
  if (i == null) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = STEPS.map((_, j) => `<span class="${j <= i ? 'done' : ''}"></span>`).join('');
}
function setBar(html) { $('#bar').innerHTML = html; }
function view(html) { $('#view').innerHTML = html; window.scrollTo(0, 0); }

let stepIndex = null;
let receiptReturn = null; // the screen the receipt button was pressed on
function go(step) {
  if (step === 'receipt') receiptReturn = stepIndex >= 0 ? STEPS[stepIndex] : null;
  stepIndex = step == null ? null : STEPS.indexOf(step);
  $('#rcpt-top').hidden = step === 'receipt';
  setSteps(stepIndex >= 0 ? stepIndex : null);
  if (step !== null && unsubscribe) { unsubscribe(); unsubscribe = null; }
  ({ home, plate, vehicle, customer, km, service, complaint, summary, receipt }[step ?? 'home'])();
}
$('#back').addEventListener('click', () => {
  if (stepIndex == null) return;
  if (stepIndex === -1) { leaveReceipt(); return; } // receipt screen
  if (stepIndex === 0) { if (confirmLeave()) go(null); return; }
  const prev = STEPS[stepIndex - 1];
  // the customer step was skipped for a vehicle Nesher already knows
  go(prev === 'customer' && draft?.customer?.type === 'existing' && draft.customer.auto ? 'vehicle' : prev);
});
function leaveReceipt() { go(receiptReturn); }
$('#rcpt-top').addEventListener('click', () => { if (stepIndex !== -1) go('receipt'); });
function confirmLeave() { return true; } // drafts are kept, nothing is lost by leaving

// ---------- home
let unsubscribe = null;
const STATUS = {
  saving: ['wait', 'שומר בענן...'],
  queued: ['wait', 'ממתין למחשב'],
  processing: ['wait', 'נפתח בנשר...'],
  manual: ['wait', 'להקלדה ידנית בנשר'],
  failed: ['fail', 'נכשל'],
};
async function todayList() {
  const today = new Date().toDateString();
  if (!CLOUD) return store.get('intakes', []).filter((x) => new Date(x.createdAt).toDateString() === today).reverse();
  const pending = cloud.pendingIntakes().map((x) => ({ ...x, status: 'saving' }));
  let rows = [];
  try { rows = await cloud.todayIntakes(); } catch { /* offline: show what is waiting on the phone */ }
  return [...pending.filter((p) => !rows.some((r) => r.id === p.id)).reverse(), ...rows];
}
async function home() {
  setHeader('קבלת רכבים', false);
  $('#pc-status').hidden = false;
  const saved = store.get('draft', null);
  const render = async () => {
    const list = await todayList();
    const receipts = await recentReceipts();
    if (stepIndex != null) return; // the user already moved on
    view(`
      <button class="big-btn" id="start">＋ קבלת רכב</button>
      <button class="btn ghost" id="rcpt" style="width:100%;margin-top:10px">🧾 קבלה / תעודת משלוח מספק${store.get('rdraft', null) ? ' (המשך)' : ''}</button>
      ${saved ? `<button class="btn ghost" id="resume" style="width:100%;margin-top:10px">המשך קבלה שלא הסתיימה${saved.plate ? ` · ${esc(E.formatPlate(saved.plate))}` : ''}</button>` : ''}
      <h2 style="margin-top:22px">היום במוסך</h2>
      ${list.length ? list.map(card).join('') : '<div class="empty">עוד לא נקלטו רכבים היום</div>'}
      ${receipts.length ? `<h2 style="margin-top:22px">קבלות אחרונות</h2>${receipts.map(receiptCard).join('')}` : ''}
      ${CLOUD ? `<p class="meta" style="text-align:center;margin-top:24px">${esc(profile?.full_name ?? '')} · <button class="linkish" id="logout">יציאה</button></p>` : ''}
    `);
    $('#start').onclick = () => { draft = newDraft(); store.set('draft', draft); go('plate'); };
    $('#rcpt').onclick = () => go('receipt');
    document.querySelectorAll('[data-approve]').forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try { await cloud.setReceiptStatus(b.dataset.approve, 'approved'); } catch { b.textContent = 'לא הצליח, נסה שוב'; b.disabled = false; return; }
      render();
    }));
    if ($('#resume')) $('#resume').onclick = () => { draft = saved; go(saved.model ? 'service' : 'plate'); };
    if ($('#logout')) $('#logout').onclick = async () => { await cloud.signOut(); location.reload(); };
    document.querySelectorAll('[data-retry]').forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try { await cloud.retry(b.dataset.retry); } catch (e) { b.textContent = 'רק מנהל יכול לנסות שוב'; return; }
      render();
    }));
  };
  setBar('');
  await render();
  if (CLOUD) {
    cloud.flushOutbox().then(() => stepIndex == null && render());
    refreshPcStatus();
    if (!unsubscribe) unsubscribe = cloud.subscribe(() => { if (stepIndex == null) { render(); refreshPcStatus(); } });
  }
}
function card(x) {
  const st = x.status === 'opened' ? ['done', `נפתח · כרטיס ${esc(x.nesherCard)}`] : STATUS[x.status] ?? ['wait', esc(x.status)];
  const kit = x.kitName ? `<bdi>${esc(x.kitName)}</bdi>` : x.repairOnly ? 'תיקון' : '';
  const canRetry = CLOUD && (x.status === 'failed' || x.status === 'manual') && profile?.role === 'manager';
  return `<div class="card"><div class="row spaced">
    <span class="plate">${esc(E.formatPlate(x.plate))}</span><span class="status ${st[0]}">${st[1]}</span></div>
    <div style="margin-top:8px"><b>${esc(x.modelDesc ?? '')}</b></div>
    <div class="meta">${kit}${x.km ? ` · <bdi>${Number(x.km).toLocaleString('he-IL')} ק"מ</bdi>` : ''} · ${new Date(x.createdAt).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}</div>
    ${x.status === 'failed' && x.error ? `<div class="note">${esc(x.error)}</div>` : ''}
    ${canRetry ? `<button class="btn ghost" data-retry="${esc(x.id)}" style="margin-top:8px">נסה שוב לפתוח בנשר</button>` : ''}</div>`;
}
async function refreshPcStatus() {
  const pill = $('#pc-status');
  const st = await cloud.agentStatus();
  const map = {
    ok: ['ok', 'מחשב: מחובר'],
    warn: ['off', `מחשב: ${st.text ?? ''}`],
    off: ['off', 'מחשב: לא מחובר'],
    none: ['off', 'מחשב: עוד לא הותקן'],
    unknown: ['', 'מחשב: לא ידוע'],
  }[st.state];
  pill.className = `pill ${map[0]}`;
  pill.textContent = map[1];
}

// ---------- login (cloud mode)
function login(msg) {
  setHeader('כניסה', false);
  $('#pc-status').hidden = true;
  $('#rcpt-top').hidden = true;
  setSteps(null);
  view(`
    <h2>כניסה למערכת</h2><p class="sub">כל עובד נכנס עם המשתמש שלו.</p>
    <form id="lf">
      <label class="field"><span>אימייל</span><input class="input text ltr" id="em" type="email" autocomplete="username" required></label>
      <label class="field"><span>סיסמה</span><input class="input text ltr" id="pw" type="password" autocomplete="current-password" required></label>
      <div class="note" id="lerr" ${msg ? '' : 'hidden'}>${esc(msg ?? '')}</div>
    </form>
    <p class="sub" style="text-align:center;margin:16px 0 8px">או</p>
    <button class="btn ghost" id="lgg" type="button" style="width:100%">כניסה עם Google</button>`);
  setBar(`<button class="btn primary" id="lgo" type="submit" form="lf">כניסה</button>`);
  $('#lgg').onclick = async () => {
    $('#lgg').disabled = true;
    try { await cloud.signInWithGoogle(); }
    catch { $('#lerr').hidden = false; $('#lerr').textContent = 'הכניסה עם Google לא הצליחה. נסה שוב.'; $('#lgg').disabled = false; }
  };
  $('#lf').onsubmit = async (e) => {
    e.preventDefault();
    $('#lgo').disabled = true;
    try { await cloud.signIn($('#em').value.trim(), $('#pw').value); start(); }
    catch { $('#lerr').hidden = false; $('#lerr').textContent = 'האימייל או הסיסמה לא נכונים.'; $('#lgo').disabled = false; }
  };
}

// ---------- photo helper
function photoBox(id, label, src) {
  return `<label class="photo" for="${id}">${src ? `<img src="${src}" alt="">` : `<span class="cam">📷</span><span>${label}</span>`}
    <input type="file" id="${id}" accept="image/*" capture="environment"></label>`;
}
function readPhoto(input, maxSide = 1280) {
  return new Promise((res) => {
    const f = input.files?.[0];
    if (!f) return res(null);
    const img = new Image();
    img.onload = () => {
      // shrink to ~1280px so it stores and uploads fast
      const s = Math.min(1, maxSide / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = img.width * s; c.height = img.height * s;
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      res(c.toDataURL('image/jpeg', maxSide > 1280 ? 0.85 : 0.8));
      URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(f);
  });
}
function save() { store.set('draft', draft); }
// Live camera inside the app. A plain file input lets some Android phones show the
// gallery picker even with capture="environment", so we open the camera ourselves
// and keep the file input only as the "from gallery" fallback.
function openCamera(onShot, onGallery, maxSide = 1280) {
  const box = document.createElement('div');
  box.className = 'camview';
  box.innerHTML = `<video playsinline autoplay muted></video>
    <div class="cambar">
      <button class="btn ghost" type="button" data-a="x">ביטול</button>
      <button class="shutter" type="button" data-a="shot" aria-label="צלם" disabled></button>
      <button class="btn ghost" type="button" data-a="gal">מהגלריה</button>
    </div>`;
  document.body.append(box);
  const video = box.querySelector('video'), shot = box.querySelector('[data-a="shot"]');
  let stream = null;
  const close = () => { stream?.getTracks().forEach((t) => t.stop()); box.remove(); };
  box.querySelector('[data-a="x"]').onclick = close;
  box.querySelector('[data-a="gal"]').onclick = () => { close(); onGallery(); };
  shot.onclick = () => {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w) return;
    const s = Math.min(1, maxSide / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * s); c.height = Math.round(h * s);
    c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', maxSide > 1280 ? 0.85 : 0.8);
    close(); onShot(url);
  };
  navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
    .then((st) => {
      if (!box.isConnected) { st.getTracks().forEach((t) => t.stop()); return; }
      stream = st; video.srcObject = st;
      video.onloadedmetadata = () => { shot.disabled = false; };
    })
    .catch(() => { close(); onGallery(); }); // no permission or no camera: fall back to the picker
}
const hasCamera = () => !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;

function bindPhoto(id, key, kind, note, apply, opts = {}) {
  const maxSide = opts.maxSide ?? 1280;
  const input = document.getElementById(id);
  const label = input.closest('.photo');
  const use = async (url) => {
    draft[key] = url; save();
    if (!draft[key]) return;
    label.querySelectorAll(':scope > :not(input)').forEach((n) => n.remove());
    const img = new Image(); img.src = draft[key]; img.alt = ''; label.prepend(img);
    note.hidden = false; note.textContent = 'מזהה מהתמונה...';
    const ok = apply(await recognize(draft[key], kind));
    note.textContent = ok ? (opts.okText ?? 'זוהה מהתמונה. בדוק שהמספר נכון.') : (opts.failText ?? 'זיהוי אוטומטי עוד לא מחובר. הקלד את המספר.');
  };
  input.onchange = async () => use(await readPhoto(input, maxSide));
  label.addEventListener('click', (e) => {
    if (e.target === input || !hasCamera()) return; // let the browser open its own picker
    e.preventDefault();
    openCamera(use, () => input.click(), maxSide);
  });
}

// ---------- step 1: plate
function plate() {
  setHeader('לוחית רישוי', true);
  view(`
    <h2>צלם את הלוחית</h2><p class="sub">המספר יזוהה מהתמונה. אפשר גם להקליד.</p>
    ${photoBox('pp', 'צילום לוחית', draft.platePhoto)}
    <label class="field"><span>מספר רישוי</span>
      <input class="input ltr" id="plateIn" inputmode="numeric" autocomplete="off" placeholder="12-345-67" value="${esc(draft.plate ? E.formatPlate(draft.plate) : '')}"></label>
    <div class="note" id="plateNote" hidden></div>
    <label class="field"><span>קודן (לא חובה)</span>
      <input class="input ltr" id="kodanIn" inputmode="numeric" maxlength="10" autocomplete="off" placeholder="אם יש לרכב קודן" value="${esc(draft.kodan ?? '')}"></label>
  `);
  setBar(`<button class="btn primary" id="next" disabled>המשך</button>`);
  const inp = $('#plateIn'), next = $('#next');
  const check = () => { next.disabled = !E.normalizePlate(inp.value); };
  inp.oninput = check; check();
  bindPhoto('pp', 'platePhoto', 'plate', $('#plateNote'), (r) => {
    if (!r?.plate) return false;
    inp.value = E.formatPlate(r.plate); check(); return true;
  });
  const kodan = $('#kodanIn');
  kodan.oninput = () => { draft.kodan = kodan.value.trim(); save(); };
  next.onclick = () => { draft.plate = E.normalizePlate(inp.value); draft.kodan = kodan.value.trim(); save(); go('vehicle'); };
}

// ---------- step 2: vehicle
async function vehicle() {
  setHeader('הרכב', true);
  const known = CLOUD ? await cloud.getVehicle(draft.plate) : store.get('vehicles', {})[draft.plate];
  if (!draft.kodan && known?.kodan) { draft.kodan = known.kodan; save(); } // remembered from an earlier visit
  view(`<h2><span class="plate">${esc(E.formatPlate(draft.plate))}</span></h2><p class="sub">מחפש את הרכב...</p>`);
  setBar('');
  let match = known ? DATA.models.find((m) => m.make === known.make && m.model === known.model) : null;
  let gov = null;
  if (!match) {
    gov = await lookupPlate(draft.plate);
    draft.gov = gov; save();
    if (gov) {
      // Nesher's numeric make/model codes appear to be the Ministry of Transport codes; verify in phase 0.
      match = DATA.models.find((m) => m.make === String(gov.makeCode) && m.model === String(gov.modelCode));
    }
  }
  const candidates = match ? [match] : gov ? E.searchModels(DATA.models, gov.tradeName ?? '', 6) : [];
  const history = CLOUD ? await cloud.plateHistory(draft.plate) : store.get('intakes', []).filter((x) => x.plate === draft.plate).slice(-3).reverse();
  view(`
    <h2><span class="plate">${esc(E.formatPlate(draft.plate))}</span></h2>
    ${gov ? `<p class="sub">${esc([gov.makeName, gov.tradeName, gov.year, gov.fuel].filter(Boolean).join(' · '))}</p>` : known ? '<p class="sub">רכב מוכר מביקור קודם</p>' : '<p class="sub">לא נמצא במאגר. בחר דגם מהרשימה.</p>'}
    ${history.length ? `<div class="note">ביקורים קודמים: ${history.map((h) => `${new Date(h.createdAt).toLocaleDateString('he-IL')} ${esc(h.kitName ?? 'תיקון')}${h.km ? ` (${Number(h.km).toLocaleString('he-IL')} ק"מ)` : ''}`).join(' · ')}</div>` : ''}
    <div class="list" id="cands">${candidates.map(modelOpt).join('')}</div>
    <label class="field"><span>${candidates.length ? 'לא זה? חפש דגם' : 'חפש דגם'}</span>
      <input class="input text" id="q" placeholder="למשל: אלנטרה, NIRO, 481-429" autocomplete="off"></label>
    <div class="list" id="results"></div>
  `);
  const bind = (root) => root.querySelectorAll('.opt').forEach((b) => (b.onclick = () => pickModel(b.dataset.k)));
  bind($('#cands'));
  $('#q').oninput = (e) => { $('#results').innerHTML = E.searchModels(DATA.models, e.target.value, 10).map(modelOpt).join(''); bind($('#results')); };
}
function modelOpt(m) {
  const kits = E.kitsForModel(DATA.kits, m.make, m.model).length;
  return `<button class="opt" data-k="${esc(m.make)}|${esc(m.model)}"><b>${esc(m.desc)}</b>
    <small>${esc(m.makeName)} · קוד ${esc(m.make)}-${esc(m.model)} · ${kits ? `${kits} קיטים` : 'אין קיטים'}${m.entries ? ` · ${m.entries} כניסות השנה` : ''}</small></button>`;
}
function pickModel(k) {
  const [make, model] = k.split('|');
  const m = DATA.models.find((x) => x.make === make && x.model === model);
  draft.model = { make, model, desc: m?.desc ?? '' };
  if (CLOUD) cloud.rememberVehicle(draft.plate, { make, model, desc: m?.desc ?? '' }, draft.gov);
  else { const v = store.get('vehicles', {}); v[draft.plate] = { make, model }; store.set('vehicles', v); }
  save(); go('customer');
}

// ---------- step 3: customer (only for a vehicle that is not in Nesher yet)
const ALBAR_NO = '1893';
async function customer() {
  setHeader('לקוח', true);
  view(`<h2><span class="plate">${esc(E.formatPlate(draft.plate))}</span></h2><p class="sub">בודק אם הרכב קיים בנשר...</p>`);
  setBar('');
  const inNesher = CLOUD ? await cloud.nesherVehicle(draft.plate) : null; // true | false | null (unknown)
  if (stepIndex !== STEPS.indexOf('customer')) return; // the user left meanwhile
  if (inNesher === true) { draft.customer = { type: 'existing', auto: true }; save(); go('km'); return; }
  if (!draft.customer || draft.customer.auto) draft.customer = { type: 'albar', name: '', phone: '', orderNo: '' };
  const c = draft.customer;
  const render = () => {
    const tab = (t, label) => `<button class="chip ${c.type === t ? 'on' : ''}" data-t="${t}" type="button">${label}</button>`;
    view(`
      <h2><span class="plate">${esc(E.formatPlate(draft.plate))}</span></h2>
      <p class="sub">${inNesher === false ? 'רכב חדש: הוא עוד לא קיים בנשר.' : 'לא ידוע אם הרכב קיים בנשר. אם הוא כבר היה במוסך, בחר "קיים בנשר".'}</p>
      <div class="chips" id="ctype">${tab('albar', 'אלבר')}${tab('other', 'לקוח אחר')}${inNesher === false ? '' : tab('existing', 'קיים בנשר')}</div>
      ${c.type === 'albar' ? `${photoBox('op', 'צילום הזמנת עבודה של אלבר', draft.orderPhoto)}<div class="note" id="opNote" hidden></div>` : ''}
      ${c.type === 'existing' ? '<p class="sub">הלקוח והטלפונים יילקחו מנשר.</p>' : `
        <label class="field"><span>${c.type === 'albar' ? 'שם הנהג' : 'שם הלקוח'}</span>
          <input class="input text" id="cName" autocomplete="off" value="${esc(c.name)}"></label>
        <label class="field"><span>טלפון</span>
          <input class="input ltr" id="cPhone" inputmode="tel" autocomplete="off" placeholder="050-0000000" value="${esc(c.phone)}"></label>
        ${c.type === 'albar' ? `<label class="field"><span>מספר הזמנה (לא חובה)</span>
          <input class="input ltr" id="cOrder" autocomplete="off" value="${esc(c.orderNo)}"></label>` : ''}`}
      <div class="note" id="cWarn" hidden></div>
    `);
    setBar(`<button class="btn primary" id="next">המשך</button>`);
    $('#ctype').querySelectorAll('[data-t]').forEach((b) => (b.onclick = () => { c.type = b.dataset.t; save(); render(); }));
    const name = $('#cName'), phone = $('#cPhone'), order = $('#cOrder'), warn = $('#cWarn');
    if (name) name.oninput = () => { c.name = name.value; save(); };
    if (phone) phone.oninput = () => { c.phone = phone.value.replace(/[^\d-]/g, ''); phone.value = c.phone; save(); };
    if (order) order.oninput = () => { c.orderNo = order.value; save(); };
    if (c.type === 'albar') {
      bindPhoto('op', 'orderPhoto', 'order', $('#opNote'), (r) => {
        if (!r || !Object.keys(r).length) return false;
        if (r.name) { c.name = r.name; name.value = r.name; }
        if (r.phone) { c.phone = r.phone; phone.value = r.phone; }
        if (r.orderNo) { c.orderNo = r.orderNo; order.value = r.orderNo; }
        if (r.km && !draft.km) draft.km = String(r.km);
        if (r.work && !draft.complaint) draft.complaint = r.work;
        if (r.plate && r.plate !== draft.plate) { warn.hidden = false; warn.textContent = `שים לב: בהזמנה כתוב רכב ${E.formatPlate(r.plate)}, לא ${E.formatPlate(draft.plate)}.`; }
        save(); return true;
      }, { maxSide: 2000, okText: 'נקרא מההזמנה. בדוק שהפרטים נכונים.', failText: 'לא הצלחתי לקרוא את ההזמנה. הקלד את הפרטים.' });
    }
    $('#next').onclick = () => {
      const digits = (c.phone || '').replace(/\D/g, '');
      if (c.type === 'other' && (!c.name.trim() || digits.length < 9)) {
        warn.hidden = false; warn.textContent = 'ללקוח חדש צריך שם וטלפון.'; return;
      }
      if (c.type === 'albar' && digits && digits.length < 9) {
        warn.hidden = false; warn.textContent = 'מספר הטלפון קצר מדי.'; return;
      }
      save(); go('km');
    };
  };
  render();
}

// ---------- step 4: km
function km() {
  setHeader('קילומטראז\'', true);
  view(`
    <h2>צלם את לוח השעונים</h2><p class="sub">${esc(draft.model.desc)}</p>
    ${photoBox('kp', 'צילום שעונים', draft.kmPhoto)}
    <label class="field"><span>קילומטראז'</span>
      <input class="input ltr" id="kmIn" inputmode="numeric" placeholder="0" value="${esc(draft.km)}"></label>
    <div class="note" id="kmNote" hidden></div>
  `);
  // km is required: Nesher's work card needs it (Alon, 03/12)
  setBar(`<button class="btn primary" id="next" disabled>המשך</button>`);
  const inp = $('#kmIn'), next = $('#next');
  const check = () => { next.disabled = !(Number(inp.value) > 0); };
  inp.oninput = () => { inp.value = inp.value.replace(/\D/g, ''); check(); };
  check();
  bindPhoto('kp', 'kmPhoto', 'odometer', $('#kmNote'), (r) => {
    if (!r?.km) return false;
    inp.value = r.km; check(); return true;
  });
  next.onclick = () => { draft.km = inp.value; save(); go('service'); };
}

// ---------- step 4: service
// Words the mechanic can pick instead of typing: job names, common jobs per model, service numbers,
// and everything typed before (on this phone and, when connected, in earlier intakes).
function baseTerms() {
  const services = [...new Set(DATA.kits.flatMap((k) => E.serviceNumbers(k.service)))].map((n) => ({ text: `טיפול ${n}`, count: 5 }));
  return E.buildTerms(
    DATA.jobs.map((j) => ({ text: j.desc, count: j.count ?? 1 })),
    DATA.models.flatMap((m) => (m.topJobs ?? []).map((t) => ({ text: t.text, count: t.count }))),
    services, store.get('terms', []));
}
function rememberTerm(text) {
  const t = String(text ?? '').trim();
  if (!t) return;
  const list = store.get('terms', []);
  const hit = list.find((x) => x.text === t);
  if (hit) hit.count++; else list.push({ text: t, count: 1 });
  store.set('terms', list.slice(-500));
}
function allTerms() { return CLOUD_TERMS ? E.buildTerms(DATA.terms, CLOUD_TERMS) : DATA.terms; }

function service() {
  setHeader('מה עושים', true);
  const { make, model } = draft.model;
  const kmN = draft.km ? Number(draft.km) : null;
  const own = E.kitsForModel(DATA.kits, make, model);
  const carEngine = draft.gov?.raw?.degem_manoa ?? null;
  const twin = own.length ? null : E.sameEngineKits(DATA.kits, DATA.engines, make, model, carEngine);
  const order = (k) => E.serviceNumbers(k.service)[0] ?? 0; // "כללי" first, then by service number
  const pool = (own.length ? own : twin?.kits ?? []).slice().sort((x, y) => order(x) - order(y));
  const rec = own.length ? E.recommendKit(DATA.kits, make, model, kmN) : twin ? E.recommendFromPool(twin.kits, kmN) : { best: null, reason: 'no-kits' };
  const near = E.nearestService(kmN);
  // first visit to this screen: pick for the mechanic (kit by km, else the nearest service by km)
  const ctx = `${make}-${model}-${kmN ?? ''}`; // re-pick when the model or km changed
  if (draft.serviceFor !== ctx && !draft.repairOnly) {
    if (draft.serviceFor) { draft.kitCode = null; if (/^טיפול \d+$/.test(draft.customService)) draft.customService = ''; }
    if (!draft.kitCode && rec.best) draft.kitCode = rec.best.code;
    else if (!draft.kitCode && !draft.customService && near) draft.customService = `טיפול ${near}`;
    draft.serviceFor = ctx; save();
  }
  const sel = DATA.kits.find((k) => k.code === draft.kitCode);
  const minfo = DATA.models.find((m) => m.make === make && m.model === model);
  const twinInfo = twin ? DATA.models.find((m) => m.make === twin.make && m.model === twin.model) : null;
  const addOns = E.suggestAddOns(minfo);
  const why = own.length
    ? { km: `לפי ${Number(kmN).toLocaleString('he-IL')} ק"מ`, far: 'הקיט הקרוב ביותר שיש, רחוק מהקילומטראז\'', general: 'קיט כללי לדגם', 'no-km': 'בלי קילומטראז\', בחר טיפול' }[rec.reason]
    : twin ? `אין קיטים לדגם הזה. מוצעים קיטים של ${twin.models.length > 1 ? 'דגמים' : (twinInfo?.desc ?? `${twin.make}-${twin.model}`)} עם אותו מנוע (${twin.engine}).`
      : near ? `אין קיטים לדגם הזה. מוצע טיפול ${near} לפי ${Number(kmN).toLocaleString('he-IL')} ק"מ.` : 'אין קיטים לדגם הזה.';
  const nearChip = near && !pool.some((k) => E.serviceNumbers(k.service).includes(near));
  const custom = draft.customService;
  const isNear = near && custom === `טיפול ${near}`;
  // common extras: brakes always once a service is picked; flushing when the car is past the service mileage
  draft.extras ??= [];
  const svcText = sel ? sel.service : (/^טיפול\s+(\d+)$/.exec(custom ?? '')?.[1] ?? null);
  const hasService = !!(sel || /^טיפול\s+\d+$/.test(custom ?? ''));
  const overdue = hasService && E.overdueForService(kmN, svcText);
  // something is already chosen: the free-text field then ADDS to it instead of replacing it
  const picked = !!(sel || custom || draft.repairOnly);
  const flushOn = draft.extras.includes('flush');
  const offered = picked ? E.EXTRAS.filter((x) => x.kind !== 'flush' || overdue || flushOn) : [];
  if (!picked && draft.extras.length) draft.extras = [];
  const added = draft.addOns.filter((a) => !addOns.includes(a));
  view(`
    <h2>${esc(draft.model.desc)}</h2><p class="sub">${esc(why)}</p>
    ${sel ? kitCard(sel, true) + (twin && !(sel.make === make && sel.model === model) ? `<div class="note">קיט של ${esc(DATA.models.find((m) => m.make === sel.make && m.model === sel.model)?.desc ?? sel.code)}, אותו מנוע. בנשר השורות נכנסות אחת-אחת.</div>` : '') : ''}
    ${!sel && custom ? `<div class="card pick"><div class="row spaced"><h3>${esc(custom)}</h3>${isNear ? '<span class="meta">לפי ק"מ, בלי קיט</span>' : ''}<button class="linkish" id="clearCustom" type="button">שנה</button></div><div class="meta">בלי קיט מוכן. המכונאי יוסיף חלקים בנשר.</div></div>` : ''}
    ${pool.length || nearChip ? `<div class="field"><span>${own.length ? 'טיפול אחר' : 'בחר טיפול'}</span><div class="chips">${pool
      .map((k) => `<button class="chip ${k.code === draft.kitCode ? 'on' : ''}" data-kit="${esc(k.code)}">${esc(k.service === 'כללי' ? 'כללי' : `טיפול ${k.service}`)}</button>`).join('')}${
      nearChip ? `<button class="chip ${isNear && !sel ? 'on' : ''}" data-near="${near}">טיפול ${near} (לפי ק"מ)</button>` : ''}</div></div>` : ''}
    ${offered.length ? `<div class="field"><span>להציע ללקוח${overdue ? ` · עבר את הטיפול ב-${(kmN - E.serviceKm(svcText)).toLocaleString('he-IL')} ק"מ` : ''}</span><div class="chips">${offered
      .map((x) => `<button class="chip ${draft.extras.includes(x.id) ? 'on' : ''}" data-extra="${x.id}">${esc(x.label)}</button>`).join('')}</div>
      ${draft.extras.some((x) => x.startsWith('brake')) ? '<div class="meta">דיסק בלם חדש נכנס בלי מק"ט. המכונאי או המנהל יזינו את הפריט בנשר.</div>' : ''}</div>` : ''}
    ${addOns.length ? `<div class="field"><span>נפוץ בדגם הזה</span><div class="chips">${addOns
      .map((a) => `<button class="chip ${draft.addOns.includes(a) ? 'on' : ''}" data-add="${esc(a)}">${esc(a)}</button>`).join('')}</div></div>` : ''}
    ${added.length ? `<div class="field"><span>נוסף</span><div class="chips">${added
      .map((a) => `<button class="chip on" data-add="${esc(a)}">${esc(a)} ✕</button>`).join('')}</div></div>` : ''}
    ${picked ? `<label class="field"><span>להוסיף עבודה או פריט</span>
      <div class="row"><input class="input text grow" id="other" autocomplete="off" enterkeyhint="done" placeholder="הקלד, למשל: פלאשינג, החלפת מגבים">
      <button class="btn ghost" id="addOther" type="button">הוסף</button></div></label>`
    : `<label class="field"><span>טיפול או תיקון אחר</span>
      <input class="input text" id="other" autocomplete="off" placeholder="הקלד, למשל: החלפת רצועת תזמון" value="${esc(custom && !isNear ? custom : '')}"></label>`}
    <div class="chips" id="sugg"></div>
    <button class="chip ${draft.repairOnly ? 'on' : ''}" id="repair" style="width:100%;margin-top:12px">תקלה / תיקון בלי טיפול</button>
  `);
  const pickKit = (code) => { draft.kitCode = draft.kitCode === code ? null : code; draft.customService = ''; draft.repairOnly = false; save(); service(); };
  document.querySelectorAll('[data-kit]').forEach((b) => (b.onclick = () => pickKit(b.dataset.kit)));
  document.querySelectorAll('[data-near]').forEach((b) => (b.onclick = () => {
    const t = `טיפול ${b.dataset.near}`; draft.kitCode = null; draft.repairOnly = false;
    draft.customService = draft.customService === t ? '' : t; save(); service();
  }));
  document.querySelectorAll('[data-add]').forEach((b) => (b.onclick = () => {
    const a = b.dataset.add; draft.addOns = draft.addOns.includes(a) ? draft.addOns.filter((x) => x !== a) : [...draft.addOns, a]; save(); service();
  }));
  document.querySelectorAll('[data-extra]').forEach((b) => (b.onclick = () => {
    draft.extras = E.toggleExtra(draft.extras, b.dataset.extra); save(); service();
  }));
  $('#repair').onclick = () => { draft.repairOnly = !draft.repairOnly; if (draft.repairOnly) { draft.kitCode = null; draft.customService = ''; } save(); service(); };
  const other = $('#other'), sugg = $('#sugg');
  const canGo = () => !!(draft.kitCode || draft.customService || draft.repairOnly || draft.addOns.length);
  const setOther = (text) => {
    if (picked) return; // adding mode: nothing changes until "הוסף"
    draft.customService = text.trim();
    if (draft.customService) { draft.kitCode = null; draft.repairOnly = false; }
    save(); $('#next').disabled = !canGo();
  };
  const addOther = (text) => {
    const t = text.trim();
    if (!t) return;
    if (/פלאש|פלשינג|שטיפ|flush/i.test(t)) { if (!draft.extras.includes('flush')) draft.extras = E.toggleExtra(draft.extras, 'flush'); }
    else if (!draft.addOns.includes(t)) draft.addOns = [...draft.addOns, t];
    save(); service();
  };
  if ($('#clearCustom')) $('#clearCustom').onclick = () => { draft.customService = ''; save(); service(); };
  if (picked) {
    $('#addOther').onclick = () => addOther(other.value);
    other.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addOther(other.value); } };
  }
  const showSugg = () => {
    const list = other.value.trim() ? E.suggestTerms(allTerms(), other.value, 6) : [];
    sugg.innerHTML = list.map((t) => `<button class="chip" type="button" data-term="${esc(t.text)}">${esc(t.text)}</button>`).join('');
    sugg.querySelectorAll('[data-term]').forEach((b) => {
      b.onpointerdown = (e) => e.preventDefault(); // keep the field focused so its change event doesn't redraw first
      b.onclick = () => { if (picked) { addOther(b.dataset.term); return; } other.value = b.dataset.term; setOther(other.value); service(); };
    });
  };
  other.oninput = () => { setOther(other.value); showSugg(); };
  other.onchange = () => { if (!picked && other.value.trim()) service(); }; // redraw the picked card when the field is left
  if (CLOUD && !CLOUD_TERMS) cloud.recentTerms().then((t) => { CLOUD_TERMS = t; if (document.activeElement === other) showSugg(); });
  setBar(`<button class="btn primary" id="next" ${canGo() ? '' : 'disabled'}>המשך</button>`);
  $('#next').onclick = () => {
    if (picked && other.value.trim()) { addOther(other.value); } // typed but not added yet: add it, don't lose it
    go('complaint');
  };
}

function kitCard(k, picked) {
  const est = E.estimate(k.lines);
  return `<div class="card ${picked ? 'pick' : ''}"><div class="row spaced"><h3>${esc(k.name)}</h3><b>${money(est.total)}</b></div>
    <div class="meta">${k.lines.filter((l) => l.type === 'part').map((l) => esc(l.desc)).join(' · ')}</div>
    <div class="meta">${est.hours} שעות עבודה${est.unpriced ? ` · ${est.unpriced} פריטים בלי מחיר` : ''}</div></div>`;
}

// ---------- step 5: complaint
function complaint() {
  setHeader('תלונת לקוח', true);
  view(`
    <h2>מה הלקוח מספר?</h2><p class="sub">אפשר להקליט. ייכנס לשדה תלונת לקוח בנשר.</p>
    <div class="row"><textarea class="input grow" id="txt" placeholder="למשל: רעש מלפנים בבלימה">${esc(draft.complaint)}</textarea></div>
    <div class="row" style="margin-top:10px"><button class="btn ghost mic" id="mic" aria-label="הקלטה">🎤</button><span class="meta" id="micNote">לחץ ודבר</span></div>
    <div class="field"><span>עבודות מתאימות</span><div class="chips" id="sugg"></div></div>
  `);
  const txt = $('#txt');
  const renderSugg = () => {
    const found = E.matchComplaint(DATA.jobs, txt.value, 4);
    const chosen = draft.extraJobs;
    const all = [...chosen, ...found.filter((j) => !chosen.some((c) => c.desc === j.desc))];
    $('#sugg').innerHTML = all.length
      ? all.map((j) => `<button class="chip ${chosen.some((c) => c.desc === j.desc) ? 'on' : ''}" data-job="${esc(j.desc)}">${esc(j.desc)}${j.hours ? ` · ${j.hours} ש'` : ''}</button>`).join('')
      : '<span class="meta">יופיעו כאן לפי מה שנכתב</span>';
    $('#sugg').querySelectorAll('[data-job]').forEach((b) => (b.onclick = () => {
      const j = DATA.jobs.find((x) => x.desc === b.dataset.job) ?? chosen.find((x) => x.desc === b.dataset.job);
      draft.extraJobs = chosen.some((c) => c.desc === j.desc) ? chosen.filter((c) => c.desc !== j.desc) : [...chosen, j];
      save(); renderSugg();
    }));
  };
  txt.oninput = () => { draft.complaint = txt.value; save(); renderSugg(); };
  renderSugg();
  setupMic($('#mic'), $('#micNote'), (said) => { txt.value = (txt.value ? `${txt.value} ` : '') + said; txt.oninput(); });
  setBar(`<button class="btn primary" id="next">לסיכום</button>`);
  $('#next').onclick = () => go('summary');
}
function setupMic(btn, note, onText) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { btn.disabled = true; note.textContent = 'הקלטה לא נתמכת בדפדפן הזה'; return; }
  let rec = null;
  btn.onclick = () => {
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = 'he-IL'; rec.interimResults = false;
    rec.onresult = (e) => onText(Array.from(e.results).map((r) => r[0].transcript).join(' '));
    rec.onend = () => { rec = null; btn.classList.remove('rec'); note.textContent = 'לחץ ודבר'; };
    rec.onerror = () => { note.textContent = 'ההקלטה נכשלה, נסה שוב'; };
    btn.classList.add('rec'); note.textContent = 'מקשיב...'; rec.start();
  };
}

// ---------- step 6: summary
function draftLines() {
  const kit = DATA.kits.find((k) => k.code === draft.kitCode);
  const lines = kit ? kit.lines.map((l) => ({ ...l })) : [];
  if (!kit && draft.customService) {
    const n = /^טיפול\s+(\d+)$/.exec(draft.customService);
    // a plain service number gets the general service job (101, 1.2 h); anything else is for the mechanic to price
    lines.push(n ? { type: 'job', sku: '101', desc: `עבודה עבור ${draft.customService}`, qty: 1.2, unit: 'שעות', price: null }
      : { type: 'note', desc: draft.customService, qty: 1, price: 0 });
  }
  for (const id of draft.extras ?? []) lines.push(...E.extraLines(id));
  for (const j of draft.extraJobs) lines.push({ type: 'job', sku: j.code || '', desc: j.desc, qty: j.hours ?? 1, hours: j.hours, price: j.price });
  for (const a of draft.addOns) lines.push({ type: 'note', desc: a, qty: 1, price: 0 });
  return { kit, lines };
}
function intakeCustomer() {
  const c = draft.customer;
  if (!c || c.type === 'existing') return c ? { type: 'existing' } : null;
  return { type: c.type, customerNo: c.type === 'albar' ? ALBAR_NO : null, name: c.name.trim(), phone: (c.phone || '').replace(/\D/g, ''), orderNo: c.type === 'albar' ? c.orderNo.trim() : '' };
}
function customerLine() {
  const c = intakeCustomer();
  if (!c || c.type === 'existing') return '';
  return `<div class="note">רכב חדש · ${c.type === 'albar' ? 'אלבר' : 'לקוח חדש'}${c.name ? ` · ${esc(c.name)}` : ''}${c.phone ? ` · <bdi>${esc(c.phone)}</bdi>` : ''}${c.orderNo ? ` · הזמנה ${esc(c.orderNo)}` : ''}</div>`;
}
function summary() {
  setHeader('סיכום', true);
  const { kit, lines } = draftLines();
  const est = E.estimate(lines.filter((l) => l.type !== 'note'));
  view(`
    <div class="row spaced"><span class="plate">${esc(E.formatPlate(draft.plate))}</span>
      <span class="meta">${draft.km ? `${Number(draft.km).toLocaleString('he-IL')} ק"מ` : 'בלי ק"מ'}${draft.kodan ? ` · קודן <bdi>${esc(draft.kodan)}</bdi>` : ''}</span></div>
    <h2 style="margin-top:10px">${esc(draft.model.desc)}</h2>
    <p class="sub"><bdi>${kit ? esc(kit.name) : esc(draft.customService || 'תיקון')}</bdi>${draft.complaint ? ` · ${esc(draft.complaint)}` : ''}</p>
    ${customerLine()}
    <div class="card"><table class="lines">${lines.map((l) => {
      const p = l.type === 'note' ? null : E.linePrice(l);
      return `<tr><td>${esc(l.desc)}${l.type === 'note' ? ' <span class="meta">(לבדיקה)</span>' : ''}${l.manual ? ' <span class="meta">(פריט יוזן בנשר)</span>' : ''}<div class="sku">${esc(l.sku)}${l.type !== 'note' ? ` · ${l.qty} ${esc(l.unit ?? (l.type === 'job' ? 'שעות' : ''))}` : ''}</div></td>
        <td class="num">${p == null ? (l.type === 'note' ? '' : '—') : money(p)}</td></tr>`;
    }).join('') || '<tr><td class="meta">אין שורות</td></tr>'}</table>
      <div class="total"><span>הערכה</span><span>${money(est.total)}</span></div>
      <div class="meta">${est.hours} שעות עבודה לפי 160 ₪ לשעה${est.unpriced ? ` · ${est.unpriced} פריטים בלי מחיר` : ''}</div></div>
    <div class="note">${CLOUD ? 'הכרטיס ייפתח בנשר דרך המחשב במוסך. אם אין קליטה, הקבלה נשמרת בטלפון ונשלחת כשהחיבור חוזר.' : 'גרסת ניסיון: הקבלה נשמרת רק בטלפון הזה.'}</div>
  `);
  setBar(`<button class="btn primary" id="send">פתח כרטיס בנשר</button>`);
  $('#send').onclick = () => {
    $('#send').disabled = true; // one tap, one card
    const intake = {
      id: draft.id, createdAt: draft.createdAt, plate: draft.plate, km: draft.km,
      make: draft.model.make, model: draft.model.model, modelDesc: draft.model.desc,
      kitCode: kit?.code ?? null, kitName: kit?.name ?? (draft.customService || null), repairOnly: draft.repairOnly,
      complaint: draft.complaint, addOns: draft.addOns, lines, estimate: est, status: 'queued',
      customer: intakeCustomer(), kodan: draft.kodan || null,
    };
    if (CLOUD) {
      if (draft.kodan) cloud.saveKodan(draft.plate, draft.kodan);
      cloud.queueIntake(intake, { plate: draft.platePhoto, odometer: draft.kmPhoto, order: draft.customer?.type === 'albar' ? draft.orderPhoto : null });
    } else {
      const all = store.get('intakes', []);
      if (!all.some((x) => x.id === intake.id)) { all.push(intake); store.set('intakes', all); }
    }
    rememberTerm(draft.customService); draft.addOns.forEach(rememberTerm);
    store.set('draft', null); draft = null;
    go(null);
  };
}

// ---------- supplier receipts: photograph, check each part against Nesher, queue the new ones
let ITEMS = null; // { index, markup, full } built once, on first use
async function itemIndex() {
  if (ITEMS) return ITEMS;
  let items = null, full = false;
  try {
    items = await (CLOUD ? cloud.loadCatalogFile('items.json') : fetch('data/items.json').then((r) => { if (!r.ok) throw 0; return r.json(); }));
    full = Array.isArray(items) && items.length > 0;
  } catch { /* not exported yet */ }
  if (!full) items = E.itemsFromKits(DATA.kits); // the parts known from the kits until the full Nesher list is in
  ITEMS = { index: E.indexItems(items), markup: E.usualMarkup(items), full };
  return ITEMS;
}
const RSTATUS = {
  review: ['wait', 'ממתין לאישור'],
  approved: ['wait', 'אושר, ממתין להזנה'],
  entering: ['wait', 'נכנס לנשר...'],
  entered: ['done', 'הוזן לנשר'],
  failed: ['fail', 'נכשל'],
  cancelled: ['fail', 'בוטל'],
  saving: ['wait', 'שומר בענן...'],
};
async function recentReceipts() {
  if (!CLOUD) return store.get('receipts', []).slice(-5).reverse();
  const pending = cloud.pendingReceipts().map((x) => ({ ...x, status: 'saving' }));
  let rows = [];
  try { rows = await cloud.recentReceipts(); } catch { /* offline or table not there yet */ }
  return [...pending.filter((p) => !rows.some((r) => r.id === p.id)), ...rows];
}
function receiptCard(r) {
  const st = RSTATUS[r.status] ?? ['wait', esc(r.status)];
  const n = (r.newItems ?? []).length, all = (r.lines ?? []).length;
  const canApprove = CLOUD && r.status === 'review' && n && profile?.role === 'manager';
  return `<div class="card"><div class="row spaced"><b>${esc(r.supplier || 'ספק לא ידוע')}</b><span class="status ${st[0]}">${st[1]}</span></div>
    <div class="meta">${r.docNo ? `מסמך ${esc(r.docNo)} · ` : ''}${all} שורות · ${n ? `${n} פריטים חדשים` : 'כל הפריטים קיימים'} · ${new Date(r.createdAt).toLocaleDateString('he-IL')}</div>
    ${canApprove ? `<button class="btn ghost" data-approve="${esc(r.id)}" style="margin-top:8px">אשר הכנסת ${n} פריטים חדשים לנשר</button>` : ''}</div>`;
}

function newReceipt() {
  return { id: crypto.randomUUID?.() ?? String(Date.now()), createdAt: new Date().toISOString(),
    supplier: '', docNo: '', date: '', photos: [], lines: [] };
}
let rdraft = null;
const rsave = () => store.set('rdraft', rdraft);
let lineSeq = 0;
function newLine(src = {}) {
  return { id: `l${Date.now()}${lineSeq++}`, code: String(src.code ?? '').trim(), desc: String(src.desc ?? '').trim(),
    qty: src.qty ?? 1, cost: src.price ?? null, choice: null, // choice: 'exists' | 'new' | 'skip' | item number picked from the suggestions
    make: '', model: '', modelDesc: '', general: false, sku: '', sale: null, newDesc: '' };
}

async function receipt() {
  setHeader('קבלה מספק', true);
  $('#pc-status').hidden = true;
  rdraft = store.get('rdraft', null) ?? newReceipt();
  rsave();
  const ix = await itemIndex();
  const render = () => {
    // keep the cursor where the mechanic is typing when the list is redrawn
    const a = document.activeElement, keep = a?.dataset?.f ? { f: a.dataset.f, l: a.dataset.l, pos: a.selectionStart } : a?.id ? { id: a.id } : null;
    const y = window.scrollY;
    view(`
      <p class="sub">צלם את הקבלה או תעודת המשלוח. כל עמוד בתמונה נפרדת. אם לא קריא, אפשר להוסיף שורות ביד.</p>
      <div class="row" style="gap:8px;flex-wrap:wrap">${rdraft.photos.map((p, i) => `<img src="${p}" alt="עמוד ${i + 1}" class="thumb">`).join('')}
        <label class="photo small" for="rp"><span class="cam">📷</span><span>${rdraft.photos.length ? 'עוד עמוד' : 'צלם קבלה'}</span>
        <input type="file" id="rp" accept="image/*" capture="environment"></label></div>
      <div class="note" id="rnote" hidden></div>
      <label class="field"><span>ספק</span><input class="input text" id="rsup" value="${esc(rdraft.supplier)}" autocomplete="off"></label>
      <div class="row" style="gap:8px">
        <label class="field" style="flex:1"><span>מספר מסמך</span><input class="input text ltr" id="rdoc" value="${esc(rdraft.docNo)}" autocomplete="off"></label>
        <label class="field" style="flex:1"><span>תאריך</span><input class="input text ltr" id="rdate" value="${esc(rdraft.date)}" autocomplete="off" placeholder="01/12/2026"></label>
      </div>
      ${ix.full ? '' : '<div class="note">עדיין אין כאן את רשימת כל הפריטים מנשר. בינתיים הבדיקה היא רק מול הפריטים שבקיטים, אז פריט שמסומן "חדש" אולי כבר קיים.</div>'}
      <h2 style="margin-top:18px">שורות (${rdraft.lines.length})</h2>
      <div id="rlines">${rdraft.lines.map((l) => lineCard(l, ix)).join('') || '<div class="empty">עוד אין שורות</div>'}</div>
      <button class="btn ghost" id="radd" style="width:100%;margin-top:8px">＋ הוסף שורה ידנית</button>
      <button class="linkish" id="rdrop" style="display:block;margin:18px auto 0">מחק את הקבלה הזאת והתחל מחדש</button>
    `);
    const counts = summarize(rdraft.lines, ix);
    setBar(`<button class="btn primary" id="rsend" ${counts.ready ? '' : 'disabled'}>${counts.newCount ? `שמור · ${counts.newCount} פריטים חדשים לנשר` : 'שמור קבלה'}</button>`);
    if (counts.unresolved) $('#rsend').disabled = true;
    bindReceipt(ix, render);
    window.scrollTo(0, y);
    const el = keep?.f ? document.querySelector(`[data-f="${keep.f}"][data-l="${keep.l}"]`) : keep?.id ? document.getElementById(keep.id) : null;
    if (el) { el.focus({ preventScroll: true }); try { if (keep.pos != null) el.setSelectionRange(keep.pos, keep.pos); } catch { /* not a text field */ } }
  };
  render();
}

// what each line ends up as, after the mechanic's choices
function resolve(l, ix) {
  if (l.choice === 'skip') return { kind: 'skip' };
  const m = E.matchLine(ix.index, l);
  if (l.choice && l.choice !== 'new' && l.choice !== 'exists') {
    const it = ix.index.items.find((x) => x.s === l.choice);
    if (it) return { kind: 'exists', item: it, m };
  }
  if (m.status === 'exists' && l.choice !== 'new') return { kind: 'exists', item: m.item, m };
  if (m.status === 'maybe' && l.choice !== 'new') return { kind: 'maybe', m };
  return { kind: 'new', m };
}
function summarize(lines, ix) {
  let newCount = 0, unresolved = 0;
  for (const l of lines) {
    const r = resolve(l, ix);
    if (r.kind === 'maybe') unresolved++;
    if (r.kind === 'new') { newCount++; if (!l.desc || (!l.general && !l.model)) unresolved++; }
  }
  return { newCount, unresolved, ready: lines.length > 0 };
}
function lineCard(l, ix) {
  const r = resolve(l, ix);
  const badge = { exists: ['done', 'קיים בנשר'], maybe: ['wait', 'אולי קיים'], new: ['fail', 'פריט חדש'], skip: ['', 'לא פריט'] }[r.kind];
  let body = '';
  if (r.kind === 'exists') {
    body = `<div class="meta">בנשר: <bdi>${esc(r.item.s)}</bdi> · ${esc(r.item.d)}${r.item.p != null ? ` · ${money(r.item.p)}` : ''}</div>
      <button class="linkish" data-act="new" data-l="${l.id}">זה לא אותו פריט, פתח פריט חדש</button>`;
  } else if (r.kind === 'maybe') {
    body = `<div class="meta">אולי זה אחד מאלה. בחר, או סמן שזה פריט חדש:</div>
      <div class="chips">${r.m.cands.map((c) => `<button class="chip" data-act="pick" data-l="${l.id}" data-s="${esc(c.s)}"><bdi>${esc(c.s)}</bdi> · ${esc(c.d)}</button>`).join('')}
      <button class="chip" data-act="new" data-l="${l.id}">פריט חדש</button></div>`;
  } else if (r.kind === 'new') {
    if (!l.sku && (l.general || l.model)) { l.sku = E.newSku(ix.index, l.general ? '' : l.make, l.general ? '' : l.model); rsave(); }
    const sale = l.sale ?? (ix.markup && l.cost ? Math.round(l.cost * ix.markup) : null);
    body = `<div class="chips"><button class="chip ${l.general ? 'on' : ''}" data-act="general" data-l="${l.id}">פריט כללי (שמן, נוזל...)</button>
        <button class="chip ${!l.general && l.model ? 'on' : ''}" data-act="car" data-l="${l.id}">${l.model ? esc(l.modelDesc || `${l.make}-${l.model}`) : 'בחר דגם רכב'}</button></div>
      <div class="msearch" id="ms-${l.id}" hidden><input class="input text" data-f="mq" data-l="${l.id}" placeholder="חפש דגם, למשל אלנטרה" autocomplete="off"><div class="list" id="mr-${l.id}"></div></div>
      ${l.general || l.model ? `<div class="row" style="gap:8px">
        <label class="field" style="flex:1"><span>מק"ט חדש בנשר</span><input class="input text ltr" data-f="sku" data-l="${l.id}" value="${esc(l.sku)}"></label>
        <label class="field" style="flex:1"><span>מחיר מכירה</span><input class="input text ltr" data-f="sale" data-l="${l.id}" inputmode="decimal" value="${sale ?? ''}" placeholder="${ix.markup ? '' : 'לא חובה'}"></label></div>
        <label class="field"><span>תיאור בנשר</span><input class="input text" data-f="newDesc" data-l="${l.id}" value="${esc(l.newDesc || defaultDesc(l))}"></label>` : '<div class="meta">בחר אם זה פריט כללי או של דגם מסוים.</div>'}`;
  }
  return `<div class="card rline"><div class="row spaced"><span class="status ${badge[0]}">${badge[1]}</span>
      <button class="linkish" data-act="${l.choice === 'skip' ? 'unskip' : 'skip'}" data-l="${l.id}">${l.choice === 'skip' ? 'החזר' : 'הסר שורה'}</button></div>
    <label class="field"><span>תיאור</span><input class="input text" data-f="desc" data-l="${l.id}" value="${esc(l.desc)}"></label>
    <div class="row" style="gap:8px">
      <label class="field" style="flex:2"><span>מק"ט ספק</span><input class="input text ltr" data-f="code" data-l="${l.id}" value="${esc(l.code)}"></label>
      <label class="field" style="flex:1"><span>כמות</span><input class="input text ltr" data-f="qty" data-l="${l.id}" inputmode="decimal" value="${esc(l.qty)}"></label>
      <label class="field" style="flex:1.3"><span>מחיר יח'</span><input class="input text ltr" data-f="cost" data-l="${l.id}" inputmode="decimal" value="${l.cost ?? ''}"></label>
    </div>${body}</div>`;
}
function defaultDesc(l) {
  if (l.general || !l.modelDesc) return l.desc.slice(0, 40);
  // "מסנן מזגן ELANTRA" + "ELANTRA HEV PREMIUM FL" -> "מסנן מזגן ELANTRA HEV PREMIUM FL"
  const inModel = new Set(l.modelDesc.toUpperCase().split(/\s+/));
  const own = l.desc.split(/\s+/).filter((w) => !inModel.has(w.toUpperCase())).join(' ');
  return `${own} ${l.modelDesc}`.trim().slice(0, 40);
}
const num = (v) => { const n = Number(String(v).replace(/[^\d.]/g, '')); return String(v).trim() === '' || !Number.isFinite(n) ? null : n; };

function bindReceipt(ix, render) {
  const find = (id) => rdraft.lines.find((l) => l.id === id);
  const head = () => { rdraft.supplier = $('#rsup').value.trim(); rdraft.docNo = $('#rdoc').value.trim(); rdraft.date = $('#rdate').value.trim(); rsave(); };
  ['#rsup', '#rdoc', '#rdate'].forEach((s) => ($(s).onchange = head));
  // fields: save on every key, re-check against Nesher when a field that decides the match is left
  document.querySelectorAll('[data-f]').forEach((inp) => {
    const l = find(inp.dataset.l), f = inp.dataset.f;
    if (f === 'mq') {
      inp.oninput = () => {
        const box = document.getElementById(`mr-${l.id}`);
        box.innerHTML = E.searchModels(DATA.models, inp.value, 6).map((m) =>
          `<button class="opt" data-k="${esc(m.make)}|${esc(m.model)}"><b>${esc(m.desc)}</b><small>${esc(m.makeName)} · ${esc(m.make)}-${esc(m.model)}</small></button>`).join('');
        box.querySelectorAll('.opt').forEach((b) => b.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          const [make, model] = b.dataset.k.split('|');
          const m = DATA.models.find((x) => x.make === make && x.model === model);
          Object.assign(l, { make, model, modelDesc: m?.desc ?? '', general: false, sku: '', newDesc: '' });
          rsave(); render();
        }));
      };
      return;
    }
    inp.oninput = () => {
      l[f] = f === 'qty' || f === 'cost' || f === 'sale' ? num(inp.value) : inp.value;
      if (f === 'qty' && l.qty == null) l.qty = inp.value; // keep what was typed while editing
      rsave();
    };
    // redraw after the focus has moved on, so the next field keeps it
    if (f === 'desc' || f === 'code') inp.onchange = () => { if (l.choice === 'new' || l.choice === 'exists') l.choice = null; rsave(); setTimeout(render, 0); };
  });
  document.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const l = find(b.dataset.l);
    const act = b.dataset.act;
    if (act === 'pick') l.choice = b.dataset.s;
    if (act === 'new') { l.choice = 'new'; }
    if (act === 'skip') l.choice = 'skip';
    if (act === 'unskip') l.choice = null;
    if (act === 'general') Object.assign(l, { general: true, make: '', model: '', modelDesc: '', sku: '', newDesc: '' });
    if (act === 'car') { const box = document.getElementById(`ms-${l.id}`); box.hidden = false; box.querySelector('input').focus(); return; }
    rsave(); render();
  }));
  $('#radd').onclick = () => { rdraft.lines.push(newLine()); rsave(); render(); setTimeout(() => document.querySelector('.rline:last-of-type [data-f="desc"]')?.focus(), 50); };
  $('#rdrop').onclick = () => { store.set('rdraft', null); rdraft = null; leaveReceipt(); };

  // photos: each page is read and its lines are added
  const input = $('#rp'), label = input.closest('.photo'), note = $('#rnote');
  const use = async (url) => {
    if (!url) return;
    rdraft.photos.push(url); rsave();
    note.hidden = false; note.textContent = 'קורא את הקבלה... זה לוקח עד חצי דקה.';
    $('#rsend') && ($('#rsend').disabled = true);
    const r = await recognize(url, 'receipt');
    if (!r?.lines?.length) {
      render();
      $('#rnote').hidden = false;
      $('#rnote').textContent = CLOUD ? 'לא הצלחתי לקרוא שורות מהתמונה. נסה לצלם שוב קרוב יותר ובאור טוב, או הוסף את השורות ביד.' : 'קריאת קבלות עובדת רק כשמחוברים. הוסף את השורות ביד.';
      return;
    }
    if (!rdraft.supplier && r.supplier) rdraft.supplier = r.supplier;
    if (!rdraft.docNo && r.docNo) rdraft.docNo = r.docNo;
    if (!rdraft.date && r.date) rdraft.date = r.date;
    r.lines.forEach((x) => rdraft.lines.push(newLine(x)));
    rsave(); render();
    $('#rnote').hidden = false;
    $('#rnote').textContent = `נקראו ${r.lines.length} שורות. בדוק שהמק"טים והכמויות נכונים.`;
  };
  input.onchange = async () => use(await readPhoto(input, 2000));
  label.addEventListener('click', (e) => {
    if (e.target === input || !hasCamera()) return;
    e.preventDefault();
    openCamera(use, () => input.click(), 2000);
  });

  $('#rsend').onclick = () => {
    head();
    $('#rsend').disabled = true;
    const lines = [], newItems = [];
    for (const l of rdraft.lines) {
      const r = resolve(l, ix);
      if (r.kind === 'skip') continue;
      const base = { code: l.code, desc: l.desc, qty: num(l.qty) ?? 1, cost: l.cost };
      if (r.kind === 'exists') { lines.push({ ...base, status: 'exists', sku: r.item.s, vnd: r.item.v ?? null }); continue; }
      const item = {
        sku: l.sku, vnd: l.general ? '1' : l.make, make: l.general ? null : l.make, model: l.general ? null : l.model,
        general: !!l.general, desc: (l.newDesc || defaultDesc(l)).slice(0, 40), unit: null,
        cost: l.cost, price: l.sale ?? (ix.markup && l.cost ? Math.round(l.cost * ix.markup) : null),
        supplier: rdraft.supplier || null, supplierCode: l.code || null,
      };
      newItems.push(item);
      lines.push({ ...base, status: 'new', sku: item.sku, vnd: item.vnd });
    }
    const rec = { id: rdraft.id, createdAt: rdraft.createdAt, supplier: rdraft.supplier, docNo: rdraft.docNo, date: rdraft.date,
      lines, newItems, status: 'review' };
    if (CLOUD) cloud.queueReceipt(rec, rdraft.photos);
    else { const all = store.get('receipts', []); if (!all.some((x) => x.id === rec.id)) { all.push(rec); store.set('receipts', all); } }
    store.set('rdraft', null); rdraft = null;
    leaveReceipt();
  };
}

// ---------- start
async function start() {
  try {
    CLOUD = await cloud.init();
    if (CLOUD && !(await cloud.session())) { await loadDataSafe(); return login(); }
    if (CLOUD) {
      profile = await cloud.myProfile();
      if (!profile) { await cloud.signOut(); return login('המשתמש עוד לא הוגדר במערכת. בקש ממנהל המוסך להגדיר אותו.'); }
    }
    await loadData();
    go(null);
  } catch {
    view('<div class="empty">לא הצלחתי לטעון את הנתונים. בדוק חיבור ונסה שוב.</div>');
  }
}
async function loadDataSafe() { try { await loadData(); } catch { /* loaded after login */ } }
start();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
