// Recommendation engine: pure functions, no DOM, so they run in the app and in Node tests.

export const HOUR_PRICE = 160; // ₪ per labor hour, from the receipts

/** "120+135" -> [120, 135]; "כללי" -> [] */
export function serviceNumbers(service) {
  return String(service)
    .split('+')
    .map((s) => parseInt(s, 10))
    .filter((n) => Number.isFinite(n));
}

export function kitsForModel(kits, make, model) {
  return kits.filter((k) => k.make === String(make) && k.model === String(model));
}

/**
 * Pick the kit for a car by mileage (services are in thousands of km).
 * Returns { best, alternatives, general, reason }.
 * Rule: the closest service to the odometer; on a tie the higher one.
 * A combined kit ("120+135") counts at each of its numbers.
 */
export function recommendKit(kits, make, model, km) {
  return recommendFromPool(kitsForModel(kits, make, model), km);
}

/** Same as recommendKit, for a ready list of kits (e.g. kits of several same-engine models). */
export function recommendFromPool(own, km) {
  const general = own.find((k) => serviceNumbers(k.service).length === 0) || null;
  const numbered = own.filter((k) => serviceNumbers(k.service).length > 0);
  if (!numbered.length) {
    return { best: general, alternatives: [], general, reason: general ? 'general' : 'no-kits' };
  }
  if (km == null || !Number.isFinite(km) || km <= 0) {
    const sorted = [...numbered].sort((a, b) => serviceNumbers(a.service)[0] - serviceNumbers(b.service)[0]);
    return { best: null, alternatives: sorted.slice(0, 3), general, reason: 'no-km' };
  }
  const t = km / 1000;
  const dist = (k) => Math.min(...serviceNumbers(k.service).map((n) => Math.abs(n - t)));
  const top = (k) => Math.max(...serviceNumbers(k.service));
  const ranked = [...numbered].sort((a, b) => dist(a) - dist(b) || top(b) - top(a));
  const best = ranked[0];
  const bestNums = serviceNumbers(best.service);
  // Far past the last kit (e.g. 210k km on a car whose kits end at 120): still offer it, but say so.
  const reason = Math.min(...bestNums.map((n) => Math.abs(n - t))) > 10 ? 'far' : 'km';
  const alternatives = ranked
    .slice(1)
    .sort((a, b) => serviceNumbers(a.service)[0] - serviceNumbers(b.service)[0])
    .filter((k) => Math.abs(serviceNumbers(k.service)[0] - bestNums[0]) <= 30)
    .slice(0, 2);
  return { best, alternatives, general, reason };
}

export function linePrice(line) {
  if (line.type === 'job') return line.price ?? Math.round(line.qty * HOUR_PRICE);
  return line.price == null ? null : Math.round(line.price * line.qty);
}

/** Price estimate for a list of lines; unknown prices are counted, not guessed. */
export function estimate(lines) {
  let total = 0, hours = 0, unpriced = 0;
  for (const l of lines) {
    if (l.type === 'job') hours += l.hours ?? l.qty ?? 0;
    const p = linePrice(l);
    if (p == null) unpriced++;
    else total += p;
  }
  return { total: Math.round(total), hours: Math.round(hours * 10) / 10, unpriced };
}

/** Common extra jobs for this model from past cards, leaving out the plain service entries. */
export function suggestAddOns(modelInfo, limit = 4) {
  if (!modelInfo?.topJobs) return [];
  const seen = new Set();
  const out = [];
  for (const j of modelInfo.topJobs) {
    // "טיפול 60+בד בלמים" -> the part after the service, "בד בלמים"
    const parts = j.text.split('+').map((s) => s.trim()).filter((s) => !/^טיפול(\s+\d+)?$/.test(s));
    for (const p of parts) {
      if (!seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
    }
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

const STOP = new Set(['של', 'את', 'עם', 'יש', 'לא', 'גם', 'על', 'כל', 'רק', 'זה', 'הוא', 'היא', 'מה', 'אחרי', 'בזמן']);
const PREFIX = /^[והבלמש]/;

function tokens(text) {
  return String(text)
    .replace(/["'״׳.,!?()\-/+]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

// spoken words -> the words used in job names
const SYN = { 'מלפנים': 'קדמי', 'מקדימה': 'קדמי', 'קדימה': 'קדמי', 'מאחור': 'אחורי', 'אחורה': 'אחורי',
  'בלימה': 'בלמים', 'ברקס': 'בלמים', 'ברקסים': 'בלמים', 'מהבלמים': 'בלמים', 'רעשים': 'רעש', 'נורה': 'נורת', 'מיזוג': 'מזגן' };

function stem(w) {
  w = SYN[w] ?? w;
  // strip one Hebrew prefix letter (ו, ה, ב, ל, מ, ש) when the rest is still a word
  return w.length > 3 && PREFIX.test(w) ? w.slice(1) : w;
}

/**
 * Offline fallback for matching a complaint to jobs (the Claude API does this better when online).
 * Scores jobs by shared word stems, weighted toward jobs done often.
 */
export function matchComplaint(jobs, complaint, limit = 3) {
  const q = new Set(tokens(complaint).map(stem));
  if (!q.size) return [];
  const scored = [];
  for (const j of jobs) {
    const words = new Set(tokens(`${j.desc} ${j.category}`).map(stem));
    let hit = 0;
    for (const w of q) {
      for (const v of words) {
        if (v === w || (w.length >= 3 && (v.startsWith(w) || w.startsWith(v)) && Math.min(v.length, w.length) >= 3)) {
          hit++;
          break;
        }
      }
    }
    if (hit) scored.push({ job: j, score: hit + Math.log10(1 + j.count) / 10 });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.job);
}

/** Israeli plates: 7 or 8 digits. Returns digits only, or null. */
export function normalizePlate(text) {
  const d = String(text ?? '').replace(/\D/g, '');
  return d.length === 7 || d.length === 8 ? d : null;
}

export function formatPlate(d) {
  if (d.length === 7) return `${d.slice(0, 2)}-${d.slice(2, 5)}-${d.slice(5)}`;
  if (d.length === 8) return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
  return d;
}

/** Search models by free text (description, make name, or code). */
export function searchModels(models, query, limit = 12) {
  const q = String(query).trim().toLowerCase();
  if (!q) return models.slice(0, limit);
  const parts = q.split(/\s+/);
  return models
    .filter((m) => {
      const hay = `${m.desc} ${m.makeName} ${m.make}-${m.model}`.toLowerCase();
      return parts.every((p) => hay.includes(p));
    })
    .slice(0, limit);
}

/** Nearest regular service by mileage (every 15,000 km): 58,000 -> 60, 8,000 -> 15. */
export function nearestService(km) {
  const n = Number(km);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.max(15, Math.round(n / 15000) * 15);
}

/** "G4FL|בנזין" -> "G4FL" */
const engineCode = (e) => String(e ?? '').split('|')[0].trim().toUpperCase();

/**
 * When a model has no kits: kits of another model with the same engine.
 * engines: { "make-model": ["G4FL|בנזין", ...] }; carEngine: engine code from the registry (optional).
 * Returns { make, model, engine, kits, models } or null. make/model = the same-engine model with the most kits;
 * kits = one kit per service: the most complete one among all same-engine models
 * (so a service the main twin lacks, e.g. 75, still comes from a model that has it); models = all matching keys.
 */
export function sameEngineKits(kits, engines, make, model, carEngine) {
  const mine = new Set([...(engines?.[`${make}-${model}`] ?? []).map(engineCode), engineCode(carEngine)].filter(Boolean));
  if (!mine.size) return null;
  const byModel = new Map();
  for (const k of kits) {
    const key = `${k.make}-${k.model}`;
    if (key === `${make}-${model}`) continue;
    if (!byModel.has(key)) byModel.set(key, []);
    byModel.get(key).push(k);
  }
  const twins = [];
  for (const [key, list] of byModel) {
    const hit = (engines?.[key] ?? []).map(engineCode).find((e) => mine.has(e));
    if (hit) twins.push({ key, engine: hit, list });
  }
  if (!twins.length) return null;
  twins.sort((a, b) => b.list.length - a.list.length);
  // service -> kit: the most complete kit (most part lines) among the same-engine models; ties go to the model with more kits
  const parts = (k) => k.lines.filter((l) => l.type === 'part').length;
  const pool = new Map();
  for (const t of twins) for (const k of t.list) if (!pool.has(k.service) || parts(k) > parts(pool.get(k.service))) pool.set(k.service, k);
  const [mk, md] = twins[0].key.split('-');
  return { make: mk, model: md, engine: twins[0].engine, kits: [...pool.values()], models: twins.map((t) => t.key) };
}

/**
 * Autocomplete for a typed service or repair. terms: [{ text, count }].
 * Words of the query must all appear (any order); prefix matches rank first, then by use count.
 */
export function suggestTerms(terms, query, limit = 6) {
  const q = String(query ?? '').trim();
  if (!q) return terms.slice().sort((a, b) => b.count - a.count).slice(0, limit);
  const words = q.split(/\s+/);
  const scored = [];
  for (const t of terms) {
    if (t.text === q) continue;
    if (!words.every((w) => t.text.includes(w))) continue;
    scored.push({ t, s: (t.text.startsWith(q) ? 1000 : 0) + t.count });
  }
  return scored.sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.t);
}

/** Merge term sources into one list with counts, ignoring empties and duplicates. */
export function buildTerms(...sources) {
  const m = new Map();
  for (const src of sources) {
    for (const x of src ?? []) {
      const text = String(typeof x === 'string' ? x : x?.text ?? '').trim().replace(/\s+/g, ' ');
      if (text.length < 2) continue;
      m.set(text, (m.get(text) ?? 0) + (typeof x === 'string' ? 1 : x.count ?? 1));
    }
  }
  return [...m].map(([text, count]) => ({ text, count }));
}

// ---------- supplier receipts: is this part already in Nesher?

/** Catalogue numbers compare without dashes, spaces, dots or case: "26300-35505" = "2630035505". */
export function normCode(code) {
  return String(code ?? '').toUpperCase().replace(/[^0-9A-Z֐-׿]/g, '');
}

/** Index the Nesher item list once: by item number and by any barcode / alternate number. */
export function indexItems(items) {
  const byCode = new Map();
  const add = (k, it) => { if (k) { const a = byCode.get(k); if (a) { if (!a.includes(it)) a.push(it); } else byCode.set(k, [it]); } };
  for (const it of items) {
    add(normCode(it.s), it);
    if (it.b) String(it.b).split(/[;,|]/).map(normCode).filter((b) => b.length >= 3).forEach((b) => add(b, it));
  }
  const words = items.map((it) => new Set(tokens(it.d ?? '').map((w) => stem(w.toLowerCase()))));
  return { items, byCode, words };
}

/**
 * One receipt line -> { status: 'exists' | 'maybe' | 'new', item, cands }.
 * 'exists' only on a catalogue-number match; a description that looks alike is only a suggestion ('maybe'),
 * because the same words fit many cars and the mechanic has to confirm it.
 */
export function matchLine(index, line, limit = 3) {
  const code = normCode(line.code);
  const byCode = code ? index.byCode.get(code) : null;
  if (byCode?.length) return { status: 'exists', item: byCode[0], cands: [] };
  const q = [...new Set(tokens(line.desc ?? '').map((w) => stem(w.toLowerCase())))];
  if (!q.length) return { status: 'new', item: null, cands: [] };
  const scored = [];
  index.items.forEach((it, i) => {
    const w = index.words[i];
    let hit = 0;
    for (const t of q) if (w.has(t)) hit++;
    // most of the receipt's words must appear; among those, the shorter (more exact) name wins
    if (hit < Math.min(2, q.length) || hit / q.length < 0.5) return;
    scored.push({ it, score: hit / q.length - 0.01 * w.size });
  });
  scored.sort((a, b) => b.score - a.score);
  // the same item number is often listed under several makers: show it once
  const seen = new Set();
  const cands = scored.map((x) => x.it).filter((it) => !seen.has(it.s) && seen.add(it.s)).slice(0, limit);
  return { status: cands.length ? 'maybe' : 'new', item: null, cands };
}

/**
 * A new Nesher item number in the garage's format: make-model-NNNN for a car part,
 * GEN-NNNN for a general material (oil, coolant, seal ring...). Never one that already exists.
 */
export function newSku(index, make, model, rnd = Math.random) {
  const prefix = make && model ? `${make}-${model}-` : 'GEN-';
  for (let i = 0; i < 200; i++) {
    const sku = prefix + String(1000 + Math.floor(rnd() * 9000));
    if (!index.byCode.has(normCode(sku))) return sku;
  }
  return prefix + Date.now().toString().slice(-6);
}

/** Usual sale/cost ratio in Nesher, to propose a sale price from the receipt cost; null if not enough data. */
export function usualMarkup(items) {
  const r = items.filter((it) => it.p > 0 && it.c > 0).map((it) => it.p / it.c).filter((x) => x >= 1 && x <= 5).sort((a, b) => a - b);
  return r.length >= 20 ? Math.round(r[Math.floor(r.length / 2)] * 100) / 100 : null;
}

/** Until the full Nesher list is exported, the part lines of the kits are the known items. */
export function itemsFromKits(kits) {
  const seen = new Map();
  for (const k of kits) for (const l of k.lines) {
    if (l.type !== 'part' || seen.has(l.sku)) continue;
    seen.set(l.sku, { s: l.sku, v: l.vnd, d: l.desc, p: l.price ?? null, u: l.unit });
  }
  return [...seen.values()];
}

// ---------- common extras offered with every service: brakes and flushing

/** Over the service mileage by more than this many km -> offer flushing + oil additive. */
export const FLUSH_AFTER_KM = 1500;

export const EXTRAS = [
  { id: 'brakeF-turn', axle: 'F', kind: 'turn', label: 'בלמים קדמי + חריטה' },
  { id: 'brakeR-turn', axle: 'R', kind: 'turn', label: 'בלמים אחורי + חריטה' },
  { id: 'brakeF-disc', axle: 'F', kind: 'disc', label: 'בלמים קדמי + דיסק חדש' },
  { id: 'brakeR-disc', axle: 'R', kind: 'disc', label: 'בלמים אחורי + דיסק חדש' },
  { id: 'flush', kind: 'flush', label: 'פלאשינג + תוסף שמן' },
];

const AXLE = { F: 'קדמי', R: 'אחורי' };
// Nesher items (vendor 1 = general)
const PADS = { F: { sku: '7', vnd: '1', desc: 'סט דיסקיות קדמי', price: 234 }, R: { sku: '67', vnd: '1', desc: 'סט רפידות אחורי', price: 217 } };
const TURNING = { sku: '6', vnd: '1', desc: 'חריטה צלחות', price: 60 };
const FLUSHING = { sku: '10', vnd: '1', desc: 'פלאשינג', price: 140 };
const OIL_ADDITIVE = { sku: '260027', vnd: '1', desc: 'תוסף שמן (מונע עשן)', price: 120 };

const part = (it, qty) => ({ type: 'part', sku: it.sku, vnd: it.vnd, desc: it.desc, qty, unit: "יח'", price: it.price ?? null });
/** A part line without an item number: the mechanic or manager picks the item in Nesher. */
const manualPart = (desc, qty) => ({ type: 'part', sku: '', vnd: '', desc, qty, unit: "יח'", price: null, manual: true });

/**
 * Lines for one extra. picks (optional): { discF, discR, padsR } -> a Nesher item { s, v, d, p } for this car.
 * Brakes: wheel off/on labor 0.8 h + pad set; with turning 2 x turning, with a new disc 2 x disc (no turning).
 * Flushing: only the parts, no labor.
 */
export function extraLines(id, picks = {}) {
  const x = EXTRAS.find((e) => e.id === id);
  if (!x) return [];
  if (x.kind === 'flush') return [part(FLUSHING, 1), part(OIL_ADDITIVE, 1)];
  const a = x.axle, name = AXLE[a];
  const fromItem = (it) => ({ sku: it.s, vnd: it.v ?? '1', desc: it.d, price: it.p ?? null });
  const lines = [{ type: 'job', sku: '', desc: `פרו"ה בלמים ${name}`, qty: 0.8, unit: 'שעות', price: null }];
  const padPick = picks[`pads${a}`];
  const pads = padPick ? fromItem(padPick) : PADS[a];
  lines.push(pads ? part(pads, 1) : manualPart(`סט דסקיות בלם ${name}`, 1));
  if (x.kind === 'turn') lines.push(part(TURNING, 2));
  else {
    const disc = picks[`disc${a}`];
    lines.push(disc ? part(fromItem(disc), 2) : manualPart(`דיסק בלם ${name}`, 2));
  }
  return lines;
}

/** Front and rear each take one brake option: picking one replaces the other on the same axle. */
export function toggleExtra(list, id) {
  const x = EXTRAS.find((e) => e.id === id);
  if (list.includes(id)) return list.filter((i) => i !== id);
  const keep = x?.axle ? list.filter((i) => EXTRAS.find((e) => e.id === i)?.axle !== x.axle) : list;
  return [...keep, id];
}

/** The service mileage (thousands -> km) of a picked service, e.g. "120+135" -> 135,000; null if unknown. */
export function serviceKm(service) {
  const n = serviceNumbers(service);
  return n.length ? Math.max(...n) * 1000 : null;
}

/** Flushing is offered when the odometer is past the service by more than FLUSH_AFTER_KM. */
export function overdueForService(km, service) {
  const s = serviceKm(service), k = Number(km);
  return s != null && Number.isFinite(k) && k > 0 && k - s > FLUSH_AFTER_KM;
}
