/**
 * 互動儀表板：Apps Script 網頁應用程式。
 * 部署成「只有我自己能存取」，用你的 Google 帳號登入才看得到。
 */

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Dashboard')
    .setTitle('Garmin 跑步儀表板')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 給網頁讀的資料：只讀試算表，不呼叫 Garmin、不含金鑰或 token。 */
/**
 * 儀表板「今天準備度」：把手錶上的訓練準備度記到今天那列（選填）。
 * value 給空字串就清掉。回傳 { date, value }。
 */
function setReadiness(value) {
  const raw = String(value == null ? '' : value).trim();
  let v = '';
  if (raw !== '') {
    v = Number(raw);
    if (!isFinite(v) || v !== Math.round(v) || v < 1 || v > 100) throw new Error('準備度要是 1 到 100 的整數');
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw new Error('正在同步資料，等一下再按一次');
  try {
    const date = today_();
    const row = { '日期': date };
    row['訓練準備度_手動'] = v;
    upsert_(openSs_(), SHEET.DAILY, DAILY_COLS, '日期', [row]);
    return JSON.stringify({ date: date, value: v === '' ? null : v });
  } finally {
    lock.releaseLock();
  }
}

// 儀表板預設只送最近 2 年，資料多了也開得快；按「全部」才另外載入完整歷史。
const DASH_DAYS = 730;

function getDashboardData(full) {
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  const ss = SpreadsheetApp.openById(id);
  const data = loadData_(ss);
  if (full !== true) trimDashData_(data, addDays_(today_(), -DASH_DAYS));
  data.advice = latestAdvice_(ss);
  data.aiReady = hasAiKey_();
  data.tz = TZ; // 儀表板用同一個時區判斷「今天」
  data.chat = recentChat_(ss, 40, 3650);
  data.notes = activeNotes_(ss);
  return JSON.stringify(data);
}

/** 只留 since 之後的資料；有更早的就標 hasOlder，儀表板按「全部」時再要完整的。 */
function trimDashData_(data, since) {
  let older = false;
  ['runs', 'others', 'daily'].forEach(function (k) {
    const all = data[k] || [];
    data[k] = all.filter(function (r) { return r.date >= since; });
    if (data[k].length < all.length) older = true;
  });
  const wk = data.weekly || [];
  data.weekly = wk.filter(function (w) { return w.week >= addDays_(since, -6); });
  if (data.weekly.length < wk.length) older = true;
  data.since = since;
  data.hasOlder = older;
}

/** 讀試算表整理成英文鍵的物件；儀表板和 AI 教練共用。 */
function loadData_(ss) {
  const cfg = readSettings_(ss);
  const n = function (v) { return num_(v); };
  const s = function (v) { return v === '' || v == null ? null : String(v); };

  const runs = readRows_(ss, SHEET.RUNS, RUN_COLS).filter(function (r) { return r['日期']; }).map(function (r) {
    return {
      date: s(r['日期']), time: s(r['開始時間']), id: s(r['活動ID']), type: s(r['類型']),
      km: n(r['距離_km']), min: n(r['總時間_分']), pace: s(r['平均配速']),
      hr: n(r['平均心率']), maxHr: n(r['最高心率']), climb: n(r['爬升_m']),
      cadGarmin: n(r['Garmin平均步頻_spm']), cadRun: n(r['跑步段步頻_spm']),
      walkMin: n(r['走路時間_分']), z23Min: n(r['Z2到Z3_分']), z23Pct: n(r['Z2到Z3_%']), hiPct: n(r['高於Z3_%']),
      zones: [n(r['Z1_分']), n(r['Z2_分']), n(r['Z3_分']), n(r['Z4_分']), n(r['Z5_分'])],
      z2Pace: s(r['Z2配速']), z3Pace: s(r['Z3配速']), ef: n(r['EF效率']),
      te: n(r['有氧訓練效果']), load: n(r['訓練負荷']),
      decoupling: r['有氧脫鉤_%'] === '走跑' ? '走跑' : n(r['有氧脫鉤_%']), note: s(r['備註']),
      feel: s(r['感覺']), rpe: n(r['費力_RPE']),
      gct: n(r['觸地時間_ms']), vo: n(r['垂直振幅_cm']), stride: n(r['步幅_m']), vr: n(r['移動參數比_%']),
    };
  });

  const others = readRows_(ss, SHEET.OTHER, OTHER_COLS).filter(function (r) { return r['日期']; }).map(function (r) {
    return {
      date: s(r['日期']), time: s(r['開始時間']), id: s(r['活動ID']), type: s(r['類型']), group: s(r['類別']) || '其他',
      min: n(r['時間_分']), km: n(r['距離_km']), hr: n(r['平均心率']), maxHr: n(r['最高心率']),
      zones: [n(r['Z1_分']), n(r['Z2_分']), n(r['Z3_分']), n(r['Z4_分']), n(r['Z5_分'])],
      te: n(r['有氧訓練效果']), teAn: n(r['無氧訓練效果']), load: n(r['訓練負荷']), cal: n(r['卡路里']),
      feel: s(r['感覺']), rpe: n(r['費力_RPE']),
    };
  });

  const goals = readGoals_(ss);

  const daily = readRows_(ss, SHEET.DAILY, DAILY_COLS).filter(function (r) { return r['日期']; }).map(function (r) {
    return {
      date: s(r['日期']), rhr: n(r['安靜心率']), rhr7: n(r['安靜心率_7日平均']),
      hrv: n(r['HRV_夜間平均']), hrvLo: n(r['HRV_基準下限']), hrvHi: n(r['HRV_基準上限']), hrvStatus: s(r['HRV_狀態']),
      sleep: n(r['睡眠_小時']), deep: n(r['深眠_分']), light: n(r['淺眠_分']), rem: n(r['REM_分']), awake: n(r['清醒_分']),
      sleepScore: n(r['睡眠分數']), bbMax: n(r['身體能量_最高']), bbMin: n(r['身體能量_最低']),
      stress: n(r['平均壓力']), steps: n(r['步數']), vo2: n(r['VO2max']), ready: n(r['訓練準備度_手動']),
    };
  });

  const weekly = readRows_(ss, SHEET.WEEKLY, WEEKLY_COLS).filter(function (r) { return r['週起始日']; }).map(function (r) {
    return {
      week: s(r['週起始日']), runs: n(r['跑步次數']), km: n(r['總距離_km']), min: n(r['總時間_分']),
      z23Pct: n(r['Z2到Z3_%']), hiPct: n(r['高於Z3_%']), z2Pace: s(r['Z2配速_中位數']), z3Pace: s(r['Z3配速_中位數']),
      ef: n(r['EF平均']), cadRun: n(r['跑步段步頻平均']), longest: n(r['最長一次_km']),
      otherCount: n(r['其他運動_次數']), otherMin: n(r['其他運動_分']), trainMin: n(r['總訓練時間_分']), load: n(r['總訓練負荷']),
      rhr: n(r['安靜心率平均']), hrv: n(r['HRV平均']), sleep: n(r['睡眠平均_小時']),
    };
  });

  return {
    runs: runs, others: others, daily: daily, weekly: weekly, goals: goals,
    settings: { zones: zoneRanges_(cfg.zoneFloors), zoneSource: cfg.zoneSource, zoneUpdated: cfg.zoneUpdated, maxHr: cfg.zoneMaxHr, cadenceTarget: Number(goals.cadence) || 160 },
    updated: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'),
    sheetUrl: ss.getUrl(),
  };
}

/** Zone 1–5 的 bpm 範圍，給儀表板和 AI 教練看：[{zone:1, from:104, to:123}, …]，Zone 1 從 0 起算、Zone 5 沒有上限。 */
function zoneRanges_(floors) {
  return floors.map(function (f, i) {
    return { zone: i + 1, from: i ? f : null, to: i < 4 ? floors[i + 1] - 1 : null };
  });
}
