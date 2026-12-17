/**
 * 純計算：FIT 解析、心率指標、JSON 欄位挑選、日期。
 * 這個檔案不碰任何 Google 服務，所以可以在電腦上離線測試。
 */

// ---------- 日期（一律用 'yyyy-MM-dd' 字串，避免時區換算出錯） ----------

function addDays_(s, n) {
  const p = s.split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10);
}

function mondayOf_(s) {
  const p = s.split('-').map(Number);
  const dow = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
  return addDays_(s, -((dow + 6) % 7));
}

function minDate_(a, b) { return a < b ? a : b; }

function datesBetween_(s, e) {
  const out = [];
  for (let d = s; d <= e; d = addDays_(d, 1)) out.push(d);
  return out;
}

function daysBetween_(a, b) {
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}

// ---------- 格式 ----------

function paceText_(secPerKm) {
  if (secPerKm == null || !isFinite(secPerKm) || secPerKm <= 0) return '';
  const t = Math.round(secPerKm);
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
}

function parsePace_(text) {
  const m = String(text).trim().match(/^(\d+):(\d{1,2})$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  const n = Number(text);
  return isFinite(n) && n > 0 ? n * 60 : 630;
}

function round_(x, digits) {
  if (x == null || !isFinite(x)) return '';
  const f = Math.pow(10, digits);
  return Math.round(x * f) / f;
}

// ---------- 從 Garmin 回傳的 JSON 挑欄位 ----------
// Garmin 官方文件沒列回傳欄位名稱，所以用「候選名稱、不分大小寫、往內層找」的方式挑，
// 找不到就回 null，該欄留空。實際欄位名稱可以用 exploreApi() 看。

function findKey_(obj, key) {
  const lk = key.toLowerCase();
  const queue = [obj];
  let guard = 0;
  while (queue.length && guard++ < 50000) {
    const o = queue.shift();
    if (!o || typeof o !== 'object') continue;
    if (!Array.isArray(o)) {
      for (const k of Object.keys(o)) {
        if (k.toLowerCase() === lk && o[k] !== null && o[k] !== undefined) return o[k];
      }
    }
    for (const k in o) {
      const v = o[k];
      if (v && typeof v === 'object') queue.push(v);
    }
  }
  return undefined;
}

/** 'sleepScores.overall.value'：先往內層找 sleepScores，再照路徑往下走。 */
function pickPath_(obj, path) {
  const parts = path.split('.');
  let v = findKey_(obj, parts[0]);
  for (let i = 1; i < parts.length && v != null; i++) {
    if (typeof v !== 'object') return undefined;
    const k = Object.keys(v).find(function (x) { return x.toLowerCase() === parts[i].toLowerCase(); });
    v = k === undefined ? undefined : v[k];
  }
  return v;
}

function pickNum_(obj, paths) {
  if (!obj) return null;
  for (const p of paths) {
    const v = pickPath_(obj, p);
    let n = null;
    if (typeof v === 'number') n = v;
    else if (typeof v === 'string' && v.trim() !== '' && !isNaN(v)) n = Number(v);
    if (n != null && isFinite(n)) return n;
  }
  return null;
}

function pickStr_(obj, paths) {
  if (!obj) return null;
  for (const p of paths) {
    const v = pickPath_(obj, p);
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return null;
}

const DATE_KEYS_ = ['calendardate', 'date', 'summarydate', 'calendarday'];

/** 在「一段日期」的回應裡找出某一天的那筆紀錄。 */
function recordFor_(json, day) {
  const stack = [json];
  let guard = 0;
  while (stack.length && guard++ < 50000) {
    const o = stack.shift();
    if (!o || typeof o !== 'object') continue;
    if (!Array.isArray(o)) {
      for (const k of Object.keys(o)) {
        const v = o[k];
        if (DATE_KEYS_.indexOf(k.toLowerCase()) >= 0 && typeof v === 'string' && v.slice(0, 10) === day) return o;
      }
    }
    for (const k in o) if (o[k] && typeof o[k] === 'object') stack.push(o[k]);
  }
  return null;
}

function bodyBatteryStats_(rec) {
  const out = {
    max: pickNum_(rec, ['bodyBatteryHighestValue', 'highestBodyBattery', 'maxBodyBattery', 'bodyBatteryHighValue']),
    min: pickNum_(rec, ['bodyBatteryLowestValue', 'lowestBodyBattery', 'minBodyBattery', 'bodyBatteryLowValue']),
    charged: pickNum_(rec, ['charged', 'bodyBatteryChargedValue']),
    drained: pickNum_(rec, ['drained', 'bodyBatteryDrainedValue']),
  };
  if (!rec) return out;
  const stats = findKey_(rec, 'bodyBatteryStatList');
  if (Array.isArray(stats)) {
    stats.forEach(function (s) {
      const type = String(s && (s.statsType || s.type) || '').toUpperCase();
      const v = s && typeof s.statsValue === 'number' ? s.statsValue : null;
      if (v == null) return;
      if (type.indexOf('HIGH') >= 0 && out.max == null) out.max = v;
      if (type.indexOf('LOW') >= 0 && out.min == null) out.min = v;
    });
  }
  if (out.max == null || out.min == null) {
    const arr = findKey_(rec, 'bodyBatteryValuesArray');
    if (Array.isArray(arr)) {
      const vals = [];
      arr.forEach(function (x) {
        if (!Array.isArray(x)) return;
        for (let i = 1; i < x.length; i++) {
          if (typeof x[i] === 'number' && x[i] >= 0 && x[i] <= 100) { vals.push(x[i]); return; }
        }
      });
      if (vals.length) {
        if (out.max == null) out.max = Math.max.apply(null, vals);
        if (out.min == null) out.min = Math.min.apply(null, vals);
      }
    }
  }
  return out;
}

// ---------- FIT 解析（只讀 record 訊息） ----------
// 格式依 Garmin 公開的 FIT Protocol：檔頭、定義訊息、資料訊息、壓縮時間戳記。

const FIT_TYPE_SIZE_ = { 0: 1, 1: 1, 2: 1, 3: 2, 4: 2, 5: 4, 6: 4, 7: 1, 8: 4, 9: 8, 10: 1, 11: 2, 12: 4, 13: 1, 14: 8, 15: 8, 16: 8 };
const FIT_INVALID_ = { 0: 0xFF, 1: 0x7F, 2: 0xFF, 3: 0x7FFF, 4: 0xFFFF, 5: 0x7FFFFFFF, 6: 0xFFFFFFFF, 10: 0, 11: 0, 12: 0, 13: 0xFF };

/** Apps Script 的 getBytes() 是 -128..127，先轉成 0..255。 */
function toUnsigned_(bytes) {
  const out = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] & 0xFF;
  return out;
}

function parseFitRecords_(b) {
  if (b.length < 12) throw new Error('FIT 檔太短');
  const recs = [];
  let fileStart = 0;
  while (fileStart + 12 <= b.length) {
    const hs = b[fileStart];
    const sig = String.fromCharCode(b[fileStart + 8], b[fileStart + 9], b[fileStart + 10], b[fileStart + 11]);
    if (sig !== '.FIT' || (hs !== 12 && hs !== 14)) {
      if (fileStart === 0) throw new Error('不是 FIT 檔（檔頭不對）');
      break;
    }
    const dataSize = b[fileStart + 4] + b[fileStart + 5] * 256 + b[fileStart + 6] * 65536 + b[fileStart + 7] * 16777216;
    const end = Math.min(fileStart + hs + dataSize, b.length);
    parseFitBody_(b, fileStart + hs, end, recs);
    fileStart = end + 2; // 跳過 CRC，處理串接的下一個 FIT 檔
  }
  recs.sort(function (x, y) { return x.ts - y.ts; });
  return recs;
}

function parseFitBody_(b, p, end, recs) {
  const defs = {};
  let lastTs = null;

  function readUInt(pos, size, le) {
    let v = 0;
    if (le) { for (let i = size - 1; i >= 0; i--) v = v * 256 + b[pos + i]; }
    else { for (let i = 0; i < size; i++) v = v * 256 + b[pos + i]; }
    return v;
  }

  function readField(pos, f, le) {
    const tsz = FIT_TYPE_SIZE_[f.type];
    if (!tsz || f.size < tsz || tsz > 4 || f.type === 7 || f.type === 8) return null;
    const raw = readUInt(pos, tsz, le);
    if (FIT_INVALID_[f.type] !== undefined && raw === FIT_INVALID_[f.type]) return null;
    if (f.type === 1 || f.type === 3 || f.type === 5) {
      const lim = Math.pow(2, tsz * 8);
      return raw >= lim / 2 ? raw - lim : raw;
    }
    return raw;
  }

  function readData(def, pos, compressedTs) {
    const v = {};
    let q = pos;
    for (const f of def.fields) {
      if (q + f.size > end) throw new Error('FIT 資料訊息超出檔案長度');
      v[f.num] = readField(q, f, def.le);
      q += f.size;
    }
    q += def.devBytes;
    let ts = v[253] != null ? v[253] : compressedTs;
    if (v[253] != null) lastTs = v[253];
    if (def.gnum === 20 && ts != null) {
      const spd = v[73] != null ? v[73] / 1000 : (v[6] != null ? v[6] / 1000 : null);
      const alt = v[78] != null ? v[78] / 5 - 500 : (v[2] != null ? v[2] / 5 - 500 : null);
      const cad = v[4] != null ? (v[4] + (v[53] != null ? v[53] / 128 : 0)) * 2 : null;
      recs.push({
        ts: ts,
        hr: v[3] ? v[3] : null,
        speed: spd,
        cad: cad,
        alt: alt,
        dist: v[5] != null ? v[5] / 100 : null,
      });
    }
    return q;
  }

  while (p < end) {
    const h = b[p++];
    if (h & 0x80) {
      // 壓縮時間戳記的資料訊息
      const local = (h >> 5) & 0x03;
      const off = h & 0x1F;
      const def = defs[local];
      if (!def) throw new Error('FIT 壓縮訊息找不到定義');
      let ts = null;
      if (lastTs != null) {
        const lo = lastTs % 32;
        ts = lastTs - lo + off + (off < lo ? 32 : 0);
        lastTs = ts;
      }
      p = readData(def, p, ts);
    } else if (h & 0x40) {
      // 定義訊息
      const local = h & 0x0F;
      const hasDev = (h & 0x20) !== 0;
      p++; // reserved
      const le = b[p++] === 0;
      const gnum = readUInt(p, 2, le); p += 2;
      const nf = b[p++];
      const fields = [];
      for (let i = 0; i < nf; i++) { fields.push({ num: b[p], size: b[p + 1], type: b[p + 2] & 0x1F }); p += 3; }
      let devBytes = 0;
      if (hasDev) { const nd = b[p++]; for (let i = 0; i < nd; i++) { devBytes += b[p + 1]; p += 3; } }
      defs[local] = { gnum: gnum, le: le, fields: fields, devBytes: devBytes };
    } else {
      const def = defs[h & 0x0F];
      if (!def) throw new Error('FIT 資料訊息找不到定義');
      p = readData(def, p, null);
    }
  }
}

// ---------- 心率指標 ----------

/**
 * cfg: { zoneFloors:[Zone1..5 下限], runPaceSec, runCad,
 *        warmupMin, fixedMinMin, decoupleMinRun, decoupleMaxWalkPct }
 */
function computeRunMetrics_(recs, cfg) {
  const notes = [];
  const out = {};
  if (!recs.length) { out.notes = ['FIT 檔沒有每秒紀錄']; return out; }

  const hasHr = recs.some(function (r) { return r.hr != null; });
  const hasSpeed = recs.some(function (r) { return r.speed != null; });
  const hasCad = recs.some(function (r) { return r.cad != null; });
  if (!hasHr) notes.push('FIT 檔缺心率');
  if (!hasSpeed) notes.push('FIT 檔缺速度');
  if (!hasCad) notes.push('FIT 檔缺步頻，跑走只看配速判定');

  const t0 = recs[0].ts;
  const runSpeedMin = 1000 / cfg.runPaceSec; // m/s
  let total = 0, runT = 0, walkT = 0;
  const zone = [0, 0, 0, 0, 0];
  const zp = { z2: [], z3: [] };
  let efSpeed = 0, efHr = 0;
  const runSamples = [];
  let cadSum = 0, cadT = 0;
  let maxHr = null, hrSum = 0, hrT = 0, maxDist = null;

  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    let w = i < recs.length - 1 ? recs[i + 1].ts - r.ts : 1;
    if (w <= 0) continue;
    if (w > 30) w = 1; // 中間停錶或暫停：只算一秒

    const running = r.speed != null && r.speed > runSpeedMin && (!hasCad || (r.cad != null && r.cad >= cfg.runCad));
    total += w;
    if (running) runT += w; else walkT += w;

    if (r.dist != null) maxDist = maxDist == null ? r.dist : Math.max(maxDist, r.dist);

    if (r.hr != null) {
      hrSum += r.hr * w; hrT += w;
      maxHr = maxHr == null ? r.hr : Math.max(maxHr, r.hr);
      zone[zoneIndex_(r.hr, cfg.zoneFloors)] += w;
    }

    if (running && r.hr != null) {
      if (r.ts - t0 >= cfg.warmupMin * 60) {
        const zi = zoneIndex_(r.hr, cfg.zoneFloors);
        if (zi === 1) zp.z2.push({ pace: 1000 / r.speed, w: w });
        else if (zi === 2) zp.z3.push({ pace: 1000 / r.speed, w: w });
      }
      efSpeed += r.speed * 60 * w;
      efHr += r.hr * w;
      runSamples.push({ w: w, speed: r.speed, hr: r.hr });
    }
    if (running && r.cad != null) { cadSum += r.cad * w; cadT += w; }
  }

  out.totalMin = total / 60;
  out.walkMin = walkT / 60;
  out.runMin = runT / 60;
  out.zoneMin = zone.map(function (x) { return x / 60; });
  out.z23Min = (zone[1] + zone[2]) / 60;
  out.z23Pct = hrT ? (zone[1] + zone[2]) / hrT * 100 : null;
  out.aboveZ3Pct = hrT ? (zone[3] + zone[4]) / hrT * 100 : null;
  out.runCadence = cadT ? cadSum / cadT : null;
  out.avgHr = hrT ? hrSum / hrT : null;
  out.maxHr = maxHr;
  out.distM = maxDist;

  // 區間配速：Zone 2、Zone 3 各自的加權中位數，資料不足 fixedMinMin 分鐘留空
  out.hists = {};
  ['z2', 'z3'].forEach(function (z) {
    const h = {};
    let secs = 0;
    zp[z].forEach(function (x) { const k = String(Math.round(x.pace)); h[k] = (h[k] || 0) + x.w; secs += x.w; });
    out.hists[z] = h;
    out[z + 'PaceSec'] = secs >= cfg.fixedMinMin * 60 ? histMedian_(h) : null;
  });

  out.ef = efHr ? efSpeed / efHr : null;

  // 有氧脫鉤
  const walkPct = total ? walkT / total * 100 : 100;
  if (runT / 60 >= cfg.decoupleMinRun && walkPct < cfg.decoupleMaxWalkPct && runSamples.length > 1) {
    const half = runSamples.reduce(function (s, x) { return s + x.w; }, 0) / 2;
    let acc = 0, s1 = 0, h1 = 0, s2 = 0, h2 = 0;
    runSamples.forEach(function (x) {
      if (acc < half) { s1 += x.speed * 60 * x.w; h1 += x.hr * x.w; }
      else { s2 += x.speed * 60 * x.w; h2 += x.hr * x.w; }
      acc += x.w;
    });
    const ef1 = h1 ? s1 / h1 : null, ef2 = h2 ? s2 / h2 : null;
    out.decoupling = ef1 && ef2 ? (ef1 - ef2) / ef1 * 100 : null;
  } else {
    out.decoupling = '走跑';
  }

  out.notes = notes;
  return out;
}

/** 心率落在第幾區（0＝Zone 1 含以下，4＝Zone 5）；floors 是 Zone 1–5 的下限。 */
function zoneIndex_(hr, floors) {
  let i = 0;
  for (let k = 1; k < 5; k++) if (hr >= floors[k]) i = k;
  return i;
}

/** Garmin heartRateZones 回應 → {floors, maxHr, method}；挑跑步那組，沒有就用預設。 */
function parseZones_(json) {
  const list = Array.isArray(json) ? json : (json && (json.heartRateZones || json.zones)) || [];
  const pick = list.filter(function (z) { return String(z.sport).toUpperCase() === 'RUNNING'; })[0] ||
    list.filter(function (z) { return String(z.sport).toUpperCase() === 'DEFAULT'; })[0] || list[0];
  if (!pick) return null;
  const f = [1, 2, 3, 4, 5].map(function (i) { return Number(pick['zone' + i + 'Floor']); });
  if (!f.every(function (x, i) { return x > 0 && (!i || x > f[i - 1]); })) return null;
  return { floors: f, maxHr: Number(pick.maxHeartRateUsed) || null, method: pick.trainingMethod || '', sport: pick.sport || '' };
}

/** 直方圖 {秒數: 權重} 的中位數。用在單次跑步，也用在把一週的跑步合併計算。 */
function histMedian_(hist) {
  const keys = Object.keys(hist).map(Number).sort(function (a, b) { return a - b; });
  const total = keys.reduce(function (s, k) { return s + hist[k]; }, 0);
  if (!total) return null;
  let acc = 0;
  for (const k of keys) {
    acc += hist[k];
    if (acc >= total / 2) return k;
  }
  return keys[keys.length - 1];
}

function mergeHists_(hists) {
  const out = {};
  hists.forEach(function (h) {
    Object.keys(h || {}).forEach(function (k) { out[k] = (out[k] || 0) + h[k]; });
  });
  return out;
}

// ---------- 秘密遮蔽 ----------

function redact_(text, secrets) {
  let s = String(text == null ? '' : text);
  (secrets || []).forEach(function (x) { if (x && x.length >= 8) s = s.split(x).join('***'); });
  return s.replace(/eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}/g, '***')
          .replace(/(ApiKey|Bearer)\s+\S+/gi, '$1 ***')
          .replace(/sk-ant-[\w-]+/g, '***');
}
