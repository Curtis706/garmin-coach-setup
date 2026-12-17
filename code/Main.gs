/**
 * Garmin 數據自動整理（Google Apps Script）
 *
 * 你要手動執行的函式（在編輯器上方的下拉選單選函式名稱，再按「執行」）：
 *   1. setup()            建立試算表和所有分頁，執行紀錄會寫出試算表網址
 *   2. testConnection()   測試 Garmin 是否接受 Apps Script 的連線
 *   3. exploreApi()       （選用）把各端點昨天的原始回應寫進「API探勘」分頁，用來核對欄位名稱
 *   4. installTriggers()  設定每天 6–7 點的觸發器，並立刻開始補抓 90 天
 *
 * 其他函式由觸發器自動呼叫，不用手動執行。
 * 金鑰只從指令碼屬性 GARMIN_PERSONAL_API_KEY 讀取，不會寫進試算表或紀錄。
 */

const TZ = 'Asia/Taipei';
const BASE_URL = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const KEY_PROP = 'GARMIN_PERSONAL_API_KEY';
const MAX_RUN_MS = 5 * 60 * 1000;   // 快到 5 分鐘就存進度停下
// 這次執行從什麼時候開始（Apps Script 一次最多 6 分鐘）：同步花太久時，AI 教練改用快的設定或留到下一輪
let RUN_STARTED_MS = 0;
const WINDOW_DAYS = 14;              // 每次處理 14 天一段

const SHEET = {
  RUNS: '跑步紀錄',
  DAILY: '每日身體',
  WEEKLY: '每週彙整',
  LOG: '執行紀錄',
  SETTINGS: '設定',
  DOC: '欄位說明',
  OTHER: '其他運動',
  SAMPLES: '_區間配速樣本',
  PROBE: 'API探勘',
};

// [欄名, 說明, 是否文字欄]
const RUN_COLS = [
  ['日期', '台灣時間的開始日期', true],
  ['開始時間', 'HH:MM，台灣時間', true],
  ['活動ID', 'Garmin 的活動編號', true],
  ['類型', '路跑、跑步機、越野等', false],
  ['距離_km', '公里，小數兩位', false],
  ['總時間_分', '含走路時間', false],
  ['平均配速', '分:秒/km，總時間 ÷ 距離', true],
  ['平均心率', 'bpm，取 Garmin 摘要', false],
  ['最高心率', 'bpm，取 Garmin 摘要', false],
  ['爬升_m', '公尺', false],
  ['Garmin平均步頻_spm', 'Garmin 摘要的平均步頻（含走路），和 App 對照用', false],
  ['跑步段步頻_spm', '只算判定為跑步的秒數，每分鐘雙腳總步數', false],
  ['走路時間_分', '判定為走路的時間加總', false],
  ['Z2到Z3_分', '心率在 Zone 2–3 的時間（區間取自 Garmin，見設定分頁「心率區間」）', false],
  ['Z2到Z3_%', 'Z2到Z3_分 ÷ 有心率的時間', false],
  ['高於Z3_%', 'Zone 4–5 的時間比例；太高代表跑太硬', false],
  ['Z1_分', '心率低於 Zone 2 下限（含 Zone 1 以下）', false],
  ['Z2_分', 'Zone 2', false],
  ['Z3_分', 'Zone 3', false],
  ['Z4_分', 'Zone 4', false],
  ['Z5_分', 'Zone 5', false],
  ['Z2配速', '跑步中、心率在 Zone 2、排除前 10 分鐘熱身的配速中位數（分:秒/km）；不足 3 分鐘留空', true],
  ['Z3配速', '同上，心率在 Zone 3', true],
  ['EF效率', '跑步段平均速度（公尺/分）÷ 跑步段平均心率，越高越好', false],
  ['有氧脫鉤_%', '（前半 EF − 後半 EF）÷ 前半 EF × 100；連續跑不到 40 分鐘或走路 ≥10% 時填「走跑」', false],
  ['有氧訓練效果', 'Garmin 的有氧訓練效果（0–5）', false],
  ['訓練負荷', 'Garmin 的訓練負荷', false],
  ['備註', '程式自動填的提醒', false],
  ['感覺', '跑完在 Garmin 手錶或 App 上填的感覺（很差／差／普通／好／很好）', false],
  ['費力_RPE', '跑完填的費力程度 1–10', false],
  ['觸地時間_ms', 'Garmin 跑步動態：平均觸地時間（毫秒）；需要支援跑步動態的手錶或感測器，沒有就空白', false],
  ['垂直振幅_cm', '跑步時身體上下起伏的平均高度', false],
  ['步幅_m', '平均每步距離（公尺）', false],
  ['移動參數比_%', '垂直振幅 ÷ 步幅，越低代表上下浪費的力氣越少', false],
];

// 跑步以外的運動：不下載 FIT，直接用 Garmin 活動摘要（含 Garmin 算好的各區間時間）
const OTHER_COLS = [
  ['日期', '台灣時間的開始日期', true],
  ['開始時間', 'HH:MM，台灣時間', true],
  ['活動ID', 'Garmin 的活動編號', true],
  ['類型', '騎車、游泳、重訓等（Garmin 的活動類型）', false],
  ['類別', '騎車／游泳／體能訓練／走路健行／其他，儀表板分色用', false],
  ['時間_分', 'Garmin 摘要的時間', false],
  ['距離_km', '沒有距離的運動留空', false],
  ['平均心率', 'bpm', false],
  ['最高心率', 'bpm', false],
  ['Z1_分', 'Garmin 算的 Zone 1 時間', false],
  ['Z2_分', 'Zone 2', false],
  ['Z3_分', 'Zone 3', false],
  ['Z4_分', 'Zone 4', false],
  ['Z5_分', 'Zone 5', false],
  ['有氧訓練效果', 'Garmin（0–5）', false],
  ['無氧訓練效果', 'Garmin（0–5）', false],
  ['訓練負荷', 'Garmin 的訓練負荷', false],
  ['卡路里', 'kcal', false],
  ['感覺', '跑完在 Garmin 手錶或 App 上填的感覺（很差／差／普通／好／很好）', false],
  ['費力_RPE', '跑完填的費力程度 1–10', false],
];

const DAILY_COLS = [
  ['日期', '睡眠算在醒來那天', true],
  ['安靜心率', 'bpm', false],
  ['安靜心率_7日平均', 'bpm', false],
  ['HRV_夜間平均', '毫秒', false],
  ['HRV_基準下限', '毫秒', false],
  ['HRV_基準上限', '毫秒', false],
  ['HRV_狀態', 'Garmin 給的狀態文字', false],
  ['睡眠_小時', '總睡眠時數', false],
  ['深眠_分', '分鐘', false],
  ['淺眠_分', '分鐘', false],
  ['REM_分', '分鐘', false],
  ['清醒_分', '分鐘', false],
  ['睡眠分數', '0 到 100', false],
  ['身體能量_最高', '0 到 100', false],
  ['身體能量_最低', '0 到 100', false],
  ['身體能量_充電', '0 到 100', false],
  ['身體能量_消耗', '0 到 100', false],
  ['平均壓力', '0 到 100', false],
  ['步數', '整天步數', false],
  ['VO2max', 'Garmin 估計的最大攝氧量（跑步）；只有 Garmin 更新那天有值', false],
  // Garmin 個人 API 沒有訓練準備度，只能自己在儀表板輸入；同步不會覆蓋（upsert_ 遇到空值保留舊值）
  ['訓練準備度_手動', '手錶上的訓練準備度 1 到 100，自己在儀表板輸入；選填', false],
];

const WEEKLY_COLS = [
  ['週起始日', '週一的日期', true],
  ['跑步次數', '這週加總', false],
  ['總距離_km', '跑步，這週加總', false],
  ['總時間_分', '跑步，這週加總', false],
  ['Z2到Z3_%', '全週跑步有心率的時間中，Zone 2–3 的比例', false],
  ['高於Z3_%', '全週跑步有心率的時間中，Zone 4–5 的比例', false],
  ['Z2配速_中位數', '這週所有跑步在 Zone 2 的秒數合併計算', true],
  ['Z3配速_中位數', '這週所有跑步在 Zone 3 的秒數合併計算', true],
  ['EF平均', '這週各次 EF 的平均', false],
  ['跑步段步頻平均', '這週各次跑步段步頻的平均', false],
  ['最長一次_km', '這週最長的一次', false],
  ['其他運動_次數', '跑步以外的運動', false],
  ['其他運動_分', '跑步以外的運動時間加總', false],
  ['總訓練時間_分', '跑步＋其他運動', false],
  ['總訓練負荷', 'Garmin 訓練負荷加總（跑步＋其他運動）', false],
  ['安靜心率平均', '取自每日身體', false],
  ['HRV平均', '取自每日身體', false],
  ['睡眠平均_小時', '取自每日身體', false],
];

const LOG_COLS = [
  ['執行時間', '台灣時間', true],
  ['類型', '每日、補抓、測試連線、探勘', false],
  ['抓取範圍', '起訖日期', true],
  ['跑步紀錄_筆數', '新增或更新的筆數', false],
  ['每日身體_筆數', '新增或更新的筆數', false],
  ['結果', '成功、部分成功、失敗', false],
  ['訊息', '錯誤或提醒，不含金鑰或 token', false],
];

const SAMPLE_COLS = [
  ['活動ID', '', true],
  ['日期', '', true],
  ['區間配速直方圖', '{z2: {秒/km: 秒數}, z3: {...}}，算每週合併中位數用', true],
];

const SETTINGS_DEFAULTS = [
  ['心率區間', 'Garmin', '填 Garmin＝每次同步自動抓手錶的跑步心率區間；要自己設就填 Zone 1–5 的下限，例如 104,124,145,166,186'],
  ['跑步配速門檻', '10:30', '配速快於這個（分:秒/km）且步頻夠才算跑步'],
  ['跑步步頻門檻', 130, '每分鐘雙腳總步數'],
  ['熱身排除_分', 10, '固定心率配速排除開頭幾分鐘'],
  ['固定心率最少_分', 3, '固定心率的跑步時間不足就留空'],
  ['脫鉤最短跑步_分', 40, '跑步時間超過才算有氧脫鉤'],
  ['脫鉤走路上限_%', 10, '走路比例低於這個才算有氧脫鉤'],
  ['補抓天數', 90, '第一次往回抓幾天'],
  ['重抓天數', 3, '每次重抓最近幾天，補手錶晚同步的資料'],
  ['金鑰到期日', '', '建金鑰時看到的到期日（yyyy-mm-dd），不是金鑰本身；到期前 7 天開始提醒'],
  ['通知信箱', '', '失敗通知寄到哪；空白就寄給腳本擁有者'],
];

// 舊版（145 走跑法）的設定，已經不用：開試算表時從設定分頁移掉
const OBSOLETE_SETTINGS = ['145以下門檻', '區間界線1', '區間界線2', '區間界線3', '區間界線4', '固定心率下限', '固定心率上限'];
const DEFAULT_ZONE_FLOORS = [100, 120, 140, 160, 180]; // 還沒抓到 Garmin 區間時暫用

// ======================================================================
// 你手動執行的函式
// ======================================================================

function setup() {
  const ss = openSs_();
  writeLog_(ss, '設定', '', '', '', '成功', '試算表已就緒：' + ss.getUrl());
  Logger.log('試算表網址：' + ss.getUrl());
}

function testConnection() {
  const ss = openSs_();
  const ctx = newCtx_();
  const y = addDays_(today_(), -1);
  let result = '成功', msg;
  try {
    ctx.token = getToken_(ctx);
    const sleep = apiGet_(ctx, '/sleep-service/sleep/dailySleep', { date: y });
    const secs = pickNum_(sleep, ['sleepTimeSeconds']);
    msg = '換 token 成功；' + y + ' 睡眠 ' +
      (secs != null ? (secs / 3600).toFixed(2) + ' 小時' : '有回應，但沒有睡眠時數（可能那晚沒戴錶）') +
      '。下一步：執行 installTriggers()';
  } catch (err) {
    result = '失敗';
    if (err.kind === 'KEY_INVALID') msg = err.message + '：先確認指令碼屬性的金鑰沒貼錯、沒過期，必要時重建金鑰再試一次。';
    else if (err.kind === 'BLOCKED') msg = err.message + '：Garmin 不接受 Google 那邊的連線，改用 GitHub Actions 備案。';
    else if (err.kind === 'AUTH') msg = err.message + '：金鑰沒問題但抓資料被拒，改用 GitHub Actions 備案。';
    else msg = describeErr_(err, ctx);
  }
  msg = redact_(msg, ctx.secrets);
  writeLog_(ss, '測試連線', y, '', '', result, msg);
  Logger.log(result + '：' + msg);
}

function installTriggers() {
  removeTriggers_('dailyRun');
  removeTriggers_('eveningRun');
  ScriptApp.newTrigger('dailyRun').timeBased().everyDays(1).atHour(6).inTimezone(TZ).create();
  createEveningTrigger_();
  Logger.log('已設定每天 6–7 點執行 dailyRun、23:59 左右執行 eveningRun。現在先跑第一輪補抓。');
  dailyRun();
}

/** 把各端點昨天的原始回應寫進「API探勘」分頁，用來核對欄位名稱。只放健康數據，不含金鑰或 token。 */
function exploreApi() {
  const ss = openSs_();
  const ctx = newCtx_();
  const y = addDays_(today_(), -1);
  const from = addDays_(y, -13);
  const sh = ensureSheet_(ss, SHEET.PROBE, [['端點', '', true], ['HTTP 結果', '', true], ['回應（前 45000 字）', '', true]]);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 3).clearContent();
  const rows = [];
  try {
    ctx.token = getToken_(ctx);
    const calls = [
      ['dailySleep', '/sleep-service/sleep/dailySleep', { date: y }],
      ['dailySleepSummariesByDate', '/sleep-service/sleep/dailySleepSummariesByDate', { startDate: from, endDate: y }],
      ['dailyHeartRate', '/wellness-service/wellness/dailyHeartRate', { date: y }],
      ['hrv', '/hrv-service/hrv/' + y, null],
      ['hrv/daily', '/hrv-service/hrv/daily/' + from + '/' + y, null],
      ['bodyBattery', '/wellness-service/wellness/bodyBattery/reports/daily', { startDate: y, endDate: y }],
      ['stress', '/usersummary-service/stats/stress/daily/' + from + '/' + y, null],
      ['dailysummaries', '/usersummary-service/v2/dailysummaries', { startDate: y, endDate: y }],
      ['heartRateZones', '/biometric-service/heartRateZones/v2', null],
      ['vo2max', '/metrics-service/metrics/maxmet/daily/' + addDays_(y, -60) + '/' + y, null],
      ['activities', '/activitylist-service/activities/search/activities', { start: 0, limit: 5 }],
    ];
    let firstRunId = null;
    calls.forEach(function (c) {
      let status, text;
      try {
        const json = apiGet_(ctx, c[1], c[2]);
        status = 'OK';
        text = JSON.stringify(json);
        if (c[0] === 'activities' && Array.isArray(json)) {
          const run = json.filter(isRun_)[0];
          if (run) firstRunId = String(pickNum_(run, ['activityId']));
        }
      } catch (err) {
        if (isFatal_(err)) throw err;
        status = '錯誤';
        text = describeErr_(err, ctx);
      }
      rows.push([c[0], status, redact_(String(text).slice(0, 45000), ctx.secrets)]);
    });
    if (firstRunId) {
      const act = apiGet_(ctx, '/activity-service/activity/' + firstRunId, null);
      rows.push(['activity/' + firstRunId, 'OK', redact_(JSON.stringify(act).slice(0, 45000), ctx.secrets)]);
    }
    writeLog_(ss, '探勘', from + ' ~ ' + y, '', '', '成功', '已寫入「API探勘」分頁');
  } catch (err) {
    writeLog_(ss, '探勘', from + ' ~ ' + y, '', '', '失敗', describeErr_(err, ctx));
  }
  if (rows.length) sh.getRange(2, 1, rows.length, 3).setValues(rows);
}

/** 欄位對應修正後手動執行：重抓補抓天數內的每日身體（跑步已算過的不重算）。 */
function refetchAll() {
  PropertiesService.getScriptProperties().deleteProperty('CURSOR_DATE');
  dailyRun();
}

/** 只補 VO2max 一欄（新增這欄時手動執行一次）：補抓天數內每 90 天打一次，其他欄位不動。 */
function backfillVo2max() {
  const ss = openSs_();
  const cfg = readSettings_(ss);
  const ctx = newCtx_();
  ctx.token = getToken_(ctx);
  const end = today_();
  let from = addDays_(end, -(cfg.backfillDays - 1)), filled = 0;
  while (from <= end) {
    const to = minDate_(addDays_(from, 89), end);
    const json = apiGet_(ctx, '/metrics-service/metrics/maxmet/daily/' + from + '/' + to, null);
    const rows = [];
    datesBetween_(from, to).forEach(function (d) {
      const v = pickNum_(recordFor_(json, d), ['vo2MaxPreciseValue', 'vo2MaxValue']);
      if (v != null) rows.push({ '日期': d, 'VO2max': v });
    });
    filled += rows.length;
    upsert_(ss, SHEET.DAILY, DAILY_COLS, '日期', rows);
    from = addDays_(to, 1);
  }
  Logger.log('VO2max 補了 ' + filled + ' 天');
}

/** 要從頭重算所有跑步（例如改了門檻）時手動執行：清掉跑步紀錄、從補抓天數重來。 */
function resetAndRecomputeAll() {
  const ss = openSs_();
  [SHEET.RUNS, SHEET.OTHER, SHEET.SAMPLES, SHEET.WEEKLY].forEach(function (n) {
    const sh = ss.getSheetByName(n);
    if (sh && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
  });
  PropertiesService.getScriptProperties().deleteProperty('CURSOR_DATE');
  dailyRun();
}

// ======================================================================
// 觸發器呼叫的函式
// ======================================================================

function dailyRun() {
  RUN_STARTED_MS = Date.now();
  // 舊版只有早上的觸發器：在這裡補上晚上的（從觸發器執行，新觸發器才會跟著最新程式碼）
  try { ensureEveningTrigger_(); } catch (e) { /* 略過 */ }
  runSync_('每日');
  // AI 教練：失敗只記紀錄，不影響同步結果，也不寄信
  try { dailyCoach_('morning'); } catch (e) { writeLog_(null, 'AI教練', '', '', '', '失敗', redact_(e && e.message, [])); }
}
function catchUpRun() { runSync_('補抓'); }

/** 只重設晚上 23:59 的觸發器（在編輯器手動執行；不會跑同步）。 */
function installEveningTrigger() {
  removeTriggers_('eveningRun');
  createEveningTrigger_();
  Logger.log('已設定每天 23:59 左右執行 eveningRun。');
}

/** 晚上 23:59 左右：同步當天的運動；當天有新的訓練才重新產生建議（排明天和本週）。 */
function eveningRun() {
  RUN_STARTED_MS = Date.now();
  runSync_('晚間');
  try { dailyCoach_('evening'); } catch (e) { writeLog_(null, 'AI教練', '', '', '', '失敗', redact_(e && e.message, [])); }
}

/**
 * 儀表板「立即同步」按鈕：只抓最近幾天（不做大量補抓），再用最新的睡眠、HRV 重新產生建議。
 * 回傳整份儀表板資料（JSON），多一個 syncResult。
 */
function syncNow() {
  RUN_STARTED_MS = Date.now();
  const sync = runSync_('立即同步', { recentOnly: true });
  if (sync.busy) throw new Error('另一輪同步正在進行，請一兩分鐘後再試');
  let coach = '';
  if (sync.result === '失敗') coach = '同步失敗，沒有產生新建議';
  else if (hasAiKey_()) {
    const last = latestAdvice_(openSs_());
    if (last && last.createdMs && Date.now() - last.createdMs < AI_COOLDOWN_MS) coach = '建議剛剛才產生過，這次沒有重新產生';
    else {
      try { generateAdvice_('立即同步'); coach = 'ok'; } catch (e) {
        coach = '建議沒有產生：' + redact_(e && e.message, []);
        writeLog_(null, 'AI教練', '', '', '', '失敗', coach);
      }
    }
  }
  const data = JSON.parse(getDashboardData());
  data.syncResult = { result: sync.result, message: sync.message, coach: coach };
  return JSON.stringify(data);
}

/** opts.recentOnly：只抓最近幾天，不推進補抓進度（補抓交給觸發器）。回傳 { busy, result, message }。 */
function runSync_(kind, opts) {
  const recentOnly = !!(opts && opts.recentOnly);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { busy: true, result: '', message: '' }; // 另一輪還在跑
  const ctx = newCtx_();
  let ss = null, cfg = null, range = '', result = '成功', message = '';
  try {
    ss = openSs_();
    cfg = readSettings_(ss);
    const props = PropertiesService.getScriptProperties();
    const today = today_();
    let cursor = props.getProperty('CURSOR_DATE') || addDays_(today, -(cfg.backfillDays - 1));
    const recentStart = addDays_(today, -cfg.refetchDays);
    const backlog = cursor < recentStart; // 還有沒補完的舊資料
    const start = recentOnly ? recentStart : minDate_(cursor, recentStart);
    ctx.token = getToken_(ctx);
    refreshZones_(ctx, cfg);
    // 改版重算時只重抓運動，每日身體已經有了（最近幾天照常重抓）
    const skipDailyBefore = props.getProperty('SKIP_DAILY_BEFORE');

    let s = start, finished = true, doneTo = null;
    while (s <= today) {
      const e = minDate_(addDays_(s, WINDOW_DAYS - 1), today);
      try {
        if (!(skipDailyBefore && e < skipDailyBefore)) syncDaily_(ctx, ss, s, e);
        syncRuns_(ctx, ss, cfg, s, e);
      } catch (err) {
        if (err.kind === 'TIMEUP') { finished = false; break; }
        throw err;
      }
      doneTo = e;
      if (!(recentOnly && backlog) && addDays_(e, 1) > cursor) { cursor = addDays_(e, 1); props.setProperty('CURSOR_DATE', cursor); }
      s = addDays_(e, 1);
    }
    // 跑後自我評估只在單筆活動的詳細資料裡：補最近 14 天還沒有的
    if (finished) {
      try { refreshFeel_(ctx, ss, 14); } catch (err) { if (err.kind !== 'TIMEUP') throw err; }
    }
    rebuildWeekly_(ss);
    range = start + ' ~ ' + (doneTo || '（這輪沒做完任何一段）');

    if (!finished) {
      result = '部分成功';
      ctx.warnings.unshift('快到 5 分鐘，已存進度，下一輪（每小時補抓）接著做');
      ensureCatchUpTrigger_();
    } else {
      if (!(recentOnly && backlog)) {
        removeTriggers_('catchUpRun');
        props.deleteProperty('SKIP_DAILY_BEFORE');
      }
      props.setProperty('LAST_SUCCESS_DATE', today);
    }
    if (ctx.warnings.length && result === '成功') result = '部分成功';
    message = ctx.warnings.concat(keyExpiryNotes_(cfg)).join('；');
  } catch (err) {
    result = '失敗';
    message = describeErr_(err, ctx);
    const transient = ['SERVER', 'NETWORK', 'RATE_LIMIT'].indexOf(err.kind) >= 0;
    if (transient) {
      try { ensureCatchUpTrigger_(); message += '（一小時後自動重試）'; } catch (e) { /* 略過 */ }
    }
    // 每小時重試時的暫時故障不寄信，避免一直收到；其他失敗都寄
    if (!(transient && kind === '補抓') && kind !== '立即同步') { // 立即同步的錯誤直接顯示在儀表板
      notify_(cfg, '[Garmin 同步] 失敗', message + '\n\n試算表：' + (ss ? ss.getUrl() : '（打不開）'));
    }
  } finally {
    if (result !== '失敗' && cfg) {
      const exp = keyExpiryNotes_(cfg);
      if (exp.length && isMonday_()) notify_(cfg, '[Garmin 同步] 金鑰快到期', exp.join('\n'));
    }
    writeLog_(ss, kind, range, ctx.counts.runs, ctx.counts.daily, result, redact_(message, ctx.secrets));
    lock.releaseLock();
  }
  return { busy: false, result: result, message: redact_(message, ctx.secrets) };
}

// ======================================================================
// 抓資料
// ======================================================================

function syncDaily_(ctx, ss, s, e) {
  const sleepR = safe_(ctx, '睡眠', function () {
    return apiGet_(ctx, '/sleep-service/sleep/dailySleepSummariesByDate', { startDate: s, endDate: e });
  });
  const hrvR = safe_(ctx, 'HRV', function () { return apiGet_(ctx, '/hrv-service/hrv/daily/' + s + '/' + e, null); });
  const bbR = safe_(ctx, '身體能量', function () {
    return apiGet_(ctx, '/wellness-service/wellness/bodyBattery/reports/daily', { startDate: s, endDate: e });
  });
  const stressR = safe_(ctx, '壓力', function () { return apiGet_(ctx, '/usersummary-service/stats/stress/daily/' + s + '/' + e, null); });
  const sumR = safe_(ctx, '每日摘要', function () {
    return apiGet_(ctx, '/usersummary-service/v2/dailysummaries', { startDate: s, endDate: e });
  });
  // 實測（2026-12-17）：回傳陣列，每筆 { generic: { calendarDate, vo2MaxPreciseValue, vo2MaxValue, sport } }
  const vo2R = safe_(ctx, 'VO2max', function () { return apiGet_(ctx, '/metrics-service/metrics/maxmet/daily/' + s + '/' + e, null); });

  const today = today_();
  const rows = [];
  datesBetween_(s, e).forEach(function (d) {
    const row = { '日期': d };

    const hr = safe_(ctx, '心率 ' + d, function () {
      return apiGet_(ctx, '/wellness-service/wellness/dailyHeartRate', { date: d });
    });
    row['安靜心率'] = pickNum_(hr, ['restingHeartRate', 'restingHR']);
    row['安靜心率_7日平均'] = pickNum_(hr, ['lastSevenDaysAvgRestingHeartRate', 'sevenDayAvgRestingHeartRate']);

    let hrv = recordFor_(hrvR, d);
    if (pickNum_(hrv, ['lastNightAvg']) == null && d < today) {
      const one = safe_(ctx, 'HRV ' + d, function () { return apiGet_(ctx, '/hrv-service/hrv/' + d, null); });
      if (one) hrv = one;
    }
    row['HRV_夜間平均'] = pickNum_(hrv, ['lastNightAvg', 'lastNightAverage']);
    row['HRV_基準下限'] = pickNum_(hrv, ['baseline.balancedLow', 'balancedLow']);
    row['HRV_基準上限'] = pickNum_(hrv, ['baseline.balancedUpper', 'balancedUpper']);
    row['HRV_狀態'] = pickStr_(hrv, ['status', 'hrvStatus']);

    let sl = recordFor_(sleepR, d);
    if (pickNum_(sl, ['sleepTimeSeconds']) == null) {
      const one = safe_(ctx, '睡眠 ' + d, function () { return apiGet_(ctx, '/sleep-service/sleep/dailySleep', { date: d }); });
      if (one) sl = one;
    }
    const secs = pickNum_(sl, ['sleepTimeSeconds']);
    row['睡眠_小時'] = secs != null ? round_(secs / 3600, 2) : null;
    row['深眠_分'] = minutes_(pickNum_(sl, ['deepSleepSeconds']));
    row['淺眠_分'] = minutes_(pickNum_(sl, ['lightSleepSeconds']));
    row['REM_分'] = minutes_(pickNum_(sl, ['remSleepSeconds']));
    row['清醒_分'] = minutes_(pickNum_(sl, ['awakeSleepSeconds']));
    row['睡眠分數'] = pickNum_(sl, ['sleepScores.overall.value', 'overallSleepScore', 'sleepScore']);

    const bb = bodyBatteryStats_(recordFor_(bbR, d));
    row['身體能量_最高'] = bb.max;
    row['身體能量_最低'] = bb.min;
    row['身體能量_充電'] = bb.charged;
    row['身體能量_消耗'] = bb.drained;

    row['平均壓力'] = pickNum_(recordFor_(stressR, d), ['overallStressLevel', 'averageStressLevel', 'avgStressLevel']);
    // 實測（2026-12-16 exploreApi）：dailysummaries 的步數在 movement.steps.value
    row['步數'] = pickNum_(recordFor_(sumR, d), ['movement.steps.value', 'totalSteps', 'steps.value']);
    row['VO2max'] = pickNum_(recordFor_(vo2R, d), ['vo2MaxPreciseValue', 'vo2MaxValue']);
    rows.push(row);
  });
  ctx.counts.daily += upsert_(ss, SHEET.DAILY, DAILY_COLS, '日期', rows);
}

function syncRuns_(ctx, ss, cfg, s, e) {
  const acts = [];
  for (let start = 0; start < 2000; start += 100) {
    const page = apiGet_(ctx, '/activitylist-service/activities/search/activities',
      { start: start, limit: 100, startDate: s, endDate: e });
    const list = Array.isArray(page) ? page : (page && (page.activityList || page.activities)) || [];
    list.forEach(function (a) { acts.push(a); });
    if (list.length < 100) break;
  }

  const others = acts.filter(function (a) { return !isRun_(a); })
    .map(function (a) { return otherRow_(a, localStart_(a)); })
    .filter(function (r) { return r && r['日期'] >= s && r['日期'] <= e; });
  if (others.length) ctx.counts.others += upsert_(ss, SHEET.OTHER, OTHER_COLS, '活動ID', others);

  const existing = readColumnMap_(ss, SHEET.RUNS, RUN_COLS, '活動ID', '備註');
  const runs = acts.filter(isRun_)
    .map(function (a) { return { a: a, local: localStart_(a) }; })
    .filter(function (x) { return x.local && x.local.date >= s && x.local.date <= e; })
    .sort(function (x, y) { return (x.local.date + x.local.time) < (y.local.date + y.local.time) ? -1 : 1; });

  const feelRows = [];
  runs.forEach(function (x) {
    let a = x.a;
    const id = String(pickNum_(a, ['activityId']));
    if (existing.hasOwnProperty(id) && String(existing[id]).indexOf('失敗') < 0) { // 已算過：只更新感覺和跑步動態
      const patch = Object.assign({ '日期': x.local.date, '開始時間': x.local.time, '活動ID': id, '感覺': feelText_(a), '費力_RPE': rpeValue_(a) }, dynamics_(a));
      if (Object.keys(patch).some(function (k) { return k !== '日期' && k !== '開始時間' && k !== '活動ID' && patch[k] != null; })) feelRows.push(patch);
      return;
    }

    if (pickNum_(a, ['distance']) == null || pickNum_(a, ['averageHR', 'averageHeartRate']) == null) {
      const detail = safe_(ctx, '活動摘要 ' + id, function () { return apiGet_(ctx, '/activity-service/activity/' + id, null); });
      if (detail) a = { list: a, detail: detail };
    }

    const typeKey = pickStr_(a, ['activityType.typeKey', 'activityTypeDTO.typeKey', 'typeKey']) || '';
    let distM = pickNum_(a, ['distance']);
    let durS = pickNum_(a, ['duration', 'elapsedDuration']);
    const row = {
      '日期': x.local.date,
      '開始時間': x.local.time,
      '活動ID': id,
      '類型': typeName_(typeKey),
      '平均心率': roundOrNull_(pickNum_(a, ['averageHR', 'averageHeartRate']), 0),
      '最高心率': roundOrNull_(pickNum_(a, ['maxHR', 'maxHeartRate']), 0),
      '爬升_m': roundOrNull_(pickNum_(a, ['elevationGain']), 0),
      'Garmin平均步頻_spm': roundOrNull_(pickNum_(a, ['averageRunningCadenceInStepsPerMinute', 'averageRunCadence']), 0),
      '有氧訓練效果': roundOrNull_(pickNum_(a, ['aerobicTrainingEffect']), 1),
      '訓練負荷': roundOrNull_(pickNum_(a, ['activityTrainingLoad']), 0),
      '備註': '',
      '感覺': feelText_(a),
      '費力_RPE': rpeValue_(a),
    };
    Object.assign(row, dynamics_(a));

    let m = null;
    const notes = [];
    try {
      const blob = apiGet_(ctx, '/download-service/files/activity/' + id, null, true);
      const recs = parseFitRecords_(extractFit_(blob));
      m = computeRunMetrics_(recs, cfg);
      m.notes.forEach(function (n) { notes.push(n); });
    } catch (err) {
      if (isFatal_(err)) throw err;
      notes.push('FIT 失敗：' + describeErr_(err, ctx));
      ctx.warnings.push('活動 ' + id + ' FIT 失敗（最近 ' + cfg.refetchDays + ' 天內的下一輪自動重試，更早的可執行 resetAndRecomputeAll）');
    }

    if (m) {
      if (distM == null && m.distM != null) distM = m.distM;
      if (durS == null) durS = m.totalMin * 60;
      if (row['平均心率'] == null && m.avgHr != null) row['平均心率'] = Math.round(m.avgHr);
      if (row['最高心率'] == null && m.maxHr != null) row['最高心率'] = m.maxHr;
      row['跑步段步頻_spm'] = roundOrNull_(m.runCadence, 0);
      row['走路時間_分'] = round_(m.walkMin, 1);
      row['Z2到Z3_分'] = round_(m.z23Min, 1);
      row['Z2到Z3_%'] = m.z23Pct == null ? '' : round_(m.z23Pct, 1);
      row['高於Z3_%'] = m.aboveZ3Pct == null ? '' : round_(m.aboveZ3Pct, 1);
      [0, 1, 2, 3, 4].forEach(function (i) { row['Z' + (i + 1) + '_分'] = round_(m.zoneMin[i], 1); });
      row['Z2配速'] = paceText_(m.z2PaceSec);
      row['Z3配速'] = paceText_(m.z3PaceSec);
      row['EF效率'] = round_(m.ef, 3);
      row['有氧脫鉤_%'] = m.decoupling === '走跑' ? '走跑' : round_(m.decoupling, 1);
      upsert_(ss, SHEET.SAMPLES, SAMPLE_COLS, '活動ID',
        [{ '活動ID': id, '日期': x.local.date, '區間配速直方圖': JSON.stringify(m.hists) }]);
    }
    row['距離_km'] = distM != null ? round_(distM / 1000, 2) : null;
    row['總時間_分'] = durS != null ? round_(durS / 60, 1) : null;
    row['平均配速'] = distM && durS ? paceText_(durS / (distM / 1000)) : '';
    row['備註'] = notes.join('；');

    // 一筆一筆寫，時間到被打斷也不會白做
    ctx.counts.runs += upsert_(ss, SHEET.RUNS, RUN_COLS, '活動ID', [row]);
  });
  if (feelRows.length) upsert_(ss, SHEET.RUNS, RUN_COLS, '活動ID', feelRows);
}

/** 跑步以外的活動 → 其他運動分頁的一列。 */
/**
 * 跑完在手錶上填的感覺和費力程度（Garmin 的 directWorkoutFeel 0–100、directWorkoutRpe 10–100）。
 * 沒填就回 null（寫表時保留原值）。
 */
const FEEL_PATHS = ['directWorkoutFeel', 'summaryDTO.directWorkoutFeel', 'list.directWorkoutFeel', 'detail.summaryDTO.directWorkoutFeel'];
const RPE_PATHS = ['directWorkoutRpe', 'summaryDTO.directWorkoutRpe', 'list.directWorkoutRpe', 'detail.summaryDTO.directWorkoutRpe'];
function feelText_(a) {
  const v = pickNum_(a, FEEL_PATHS);
  if (v == null) return null;
  return ['很差', '差', '普通', '好', '很好'][Math.max(0, Math.min(4, Math.round(v / 25)))];
}
function rpeValue_(a) {
  const v = pickNum_(a, RPE_PATHS);
  return v == null ? null : Math.max(1, Math.min(10, Math.round(v / 10)));
}

/**
 * 實測（2026-12-17）：活動列表不帶自我評估，單筆活動的 summaryDTO 才有 directWorkoutFeel / directWorkoutRpe。
 * 對最近 days 天、感覺和費力都還空著的活動逐筆讀詳細資料，有填就寫回（跑步和其他運動兩個分頁）。
 */
function refreshFeel_(ctx, ss, days) {
  const since = addDays_(today_(), -(days - 1));
  let calls = 0;
  [[SHEET.RUNS, RUN_COLS], [SHEET.OTHER, OTHER_COLS]].forEach(function (p) {
    const rows = readRows_(ss, p[0], p[1]).filter(function (r) {
      return String(r['日期']) >= since && r['活動ID'] !== '' && (r['感覺'] === '' || r['感覺'] == null) && (r['費力_RPE'] === '' || r['費力_RPE'] == null);
    });
    const out = [];
    rows.forEach(function (r) {
      if (calls >= 40) return;
      calls++;
      const det = safe_(ctx, '自我評估 ' + r['日期'], function () { return apiGet_(ctx, '/activity-service/activity/' + r['活動ID'], null); });
      const f = feelText_(det), v = rpeValue_(det);
      if (f != null || v != null) out.push({ '日期': String(r['日期']), '開始時間': String(r['開始時間']), '活動ID': String(r['活動ID']), '感覺': f, '費力_RPE': v });
    });
    if (out.length) upsert_(ss, p[0], p[1], '活動ID', out);
  });
}

/**
 * Garmin 跑步動態（活動列表就有）：觸地時間 ms、垂直振幅 cm、步幅 cm→m、移動參數比 %。
 * 手錶不支援時這幾個欄位不存在，回傳 null（寫表時保留原值）。
 */
function dynamics_(a) {
  const gct = pickNum_(a, ['avgGroundContactTime', 'list.avgGroundContactTime', 'detail.summaryDTO.groundContactTime']);
  const vo = pickNum_(a, ['avgVerticalOscillation', 'list.avgVerticalOscillation', 'detail.summaryDTO.verticalOscillation']);
  const st = pickNum_(a, ['avgStrideLength', 'list.avgStrideLength', 'detail.summaryDTO.strideLength']);
  const vr = pickNum_(a, ['avgVerticalRatio', 'list.avgVerticalRatio', 'detail.summaryDTO.verticalRatio']);
  return {
    '觸地時間_ms': gct ? round_(gct, 0) : null,
    '垂直振幅_cm': vo ? round_(vo, 1) : null,
    '步幅_m': st ? round_(st / 100, 2) : null,
    '移動參數比_%': vr ? round_(vr, 1) : null,
  };
}

/** 在編輯器手動執行：把最近 365 天跑步的跑步動態補進「跑步紀錄」（只讀活動列表，不重算其他欄位）。 */
function backfillDynamics() {
  const ss = openSs_(), ctx = newCtx_();
  ctx.token = getToken_(ctx);
  const e = today_(), s = addDays_(e, -364);
  const rows = [];
  for (let start = 0; start < 2000; start += 100) {
    const page = apiGet_(ctx, '/activitylist-service/activities/search/activities', { start: start, limit: 100, startDate: s, endDate: e });
    const list = Array.isArray(page) ? page : (page && (page.activityList || page.activities)) || [];
    list.filter(isRun_).forEach(function (a) {
      const local = localStart_(a);
      if (!local) return;
      const d = dynamics_(a);
      if (Object.keys(d).some(function (k) { return d[k] != null; })) {
        rows.push(Object.assign({ '日期': local.date, '開始時間': local.time, '活動ID': String(pickNum_(a, ['activityId'])) }, d));
      }
    });
    if (list.length < 100) break;
  }
  const have = {};
  readRows_(ss, SHEET.RUNS, RUN_COLS).forEach(function (r) { have[String(r['活動ID'])] = true; });
  const mine = rows.filter(function (r) { return have[r['活動ID']]; }); // 只更新已經在表上的跑步
  if (mine.length) upsert_(ss, SHEET.RUNS, RUN_COLS, '活動ID', mine);
  Logger.log('有跑步動態的跑步 ' + rows.length + ' 筆，更新 ' + mine.length + ' 筆' +
    (mine.length ? '；最近一筆 ' + JSON.stringify(mine.sort(function (x, y) { return x['日期'] < y['日期'] ? 1 : -1; })[0]) : ''));
}

/** 在編輯器手動執行：補最近 60 天活動的跑後自我評估（只讀 Garmin、只寫感覺和費力兩欄）。 */
function backfillFeel() {
  const ss = openSs_(), ctx = newCtx_();
  ctx.token = getToken_(ctx);
  refreshFeel_(ctx, ss, 60);
  [[SHEET.RUNS, RUN_COLS], [SHEET.OTHER, OTHER_COLS]].forEach(function (p) {
    readRows_(ss, p[0], p[1]).filter(function (r) { return r['感覺'] !== '' && r['感覺'] != null || r['費力_RPE'] !== '' && r['費力_RPE'] != null; })
      .forEach(function (r) { Logger.log(p[0] + ' ' + r['日期'] + '：感覺 ' + r['感覺'] + '，費力 ' + r['費力_RPE']); });
  });
  Logger.log('完成' + (ctx.warnings.length ? '，有些沒讀到：' + ctx.warnings.join('；') : ''));
}

/** 在編輯器手動執行：看最近 60 天的活動有沒有抓到手錶上填的感覺（只列筆數，不改任何資料）。 */
function checkWorkoutFeel() {
  const ctx = newCtx_();
  ctx.token = getToken_(ctx);
  const e = today_(), s = addDays_(e, -59);
  const list = apiGet_(ctx, '/activitylist-service/activities/search/activities', { start: 0, limit: 100, startDate: s, endDate: e });
  const acts = Array.isArray(list) ? list : (list && (list.activityList || list.activities)) || [];
  const withFeel = acts.filter(function (a) { return feelText_(a) != null || rpeValue_(a) != null; });
  const keys = {};
  acts.forEach(function (a) { Object.keys(a).forEach(function (k) { if (/feel|rpe|perceived/i.test(k)) keys[k] = (keys[k] || 0) + 1; }); });
  Logger.log('最近 60 天 ' + acts.length + ' 筆活動，有填感覺或費力的 ' + withFeel.length + ' 筆；相關欄位：' + JSON.stringify(keys));
  withFeel.slice(0, 5).forEach(function (a) { Logger.log(localStart_(a).date + ' 感覺 ' + feelText_(a) + '，費力 ' + rpeValue_(a)); });
  Logger.log('活動日期：' + acts.map(function (a) { return (localStart_(a) || {}).date; }).join(', '));
  // 指定日期那幾筆：列出列表和詳細資料的所有欄位名稱（只列名稱）
  const target = PropertiesService.getScriptProperties().getProperty('FEEL_CHECK_DATE') || '2026-12-12';
  acts.filter(function (a) { return (localStart_(a) || {}).date === target; }).forEach(function (a) {
    const id = pickNum_(a, ['activityId']);
    const det = safe_(ctx, '活動摘要 ' + id, function () { return apiGet_(ctx, '/activity-service/activity/' + id, null); }) || {};
    Logger.log(target + ' 列表欄位：' + Object.keys(a).join(','));
    Logger.log(target + ' 詳細欄位：' + Object.keys(det).join(',') + ' | summaryDTO：' + Object.keys(det.summaryDTO || {}).join(','));
  });
  // 列表沒給的話，看單筆活動的詳細摘要有沒有
  acts.slice(0, 3).forEach(function (a) {
    const id = pickNum_(a, ['activityId']);
    const det = safe_(ctx, '活動摘要 ' + id, function () { return apiGet_(ctx, '/activity-service/activity/' + id, null); });
    const sum = (det && det.summaryDTO) || {};
    const k = Object.keys(sum).filter(function (x) { return /feel|rpe|perceived/i.test(x); });
    Logger.log((localStart_(a) || {}).date + ' 詳細摘要相關欄位：' + JSON.stringify(k) + '，感覺 ' + feelText_(det) + '，費力 ' + rpeValue_(det));
  });
}

function otherRow_(a, local) {
  if (!local) return null;
  const key = pickStr_(a, ['activityType.typeKey', 'activityTypeDTO.typeKey', 'typeKey']) || '';
  const dur = pickNum_(a, ['duration', 'elapsedDuration']), dist = pickNum_(a, ['distance']);
  const row = {
    '日期': local.date, '開始時間': local.time, '活動ID': String(pickNum_(a, ['activityId'])),
    '類型': typeName_(key), '類別': sportGroup_(key),
    '時間_分': dur != null ? round_(dur / 60, 1) : null,
    '距離_km': dist ? round_(dist / 1000, 2) : '',
    '平均心率': roundOrNull_(pickNum_(a, ['averageHR', 'averageHeartRate']), 0),
    '最高心率': roundOrNull_(pickNum_(a, ['maxHR', 'maxHeartRate']), 0),
    '有氧訓練效果': roundOrNull_(pickNum_(a, ['aerobicTrainingEffect']), 1),
    '無氧訓練效果': roundOrNull_(pickNum_(a, ['anaerobicTrainingEffect']), 1),
    '訓練負荷': roundOrNull_(pickNum_(a, ['activityTrainingLoad']), 0),
    '卡路里': roundOrNull_(pickNum_(a, ['calories']), 0),
    '感覺': feelText_(a),
    '費力_RPE': rpeValue_(a),
  };
  for (let i = 1; i <= 5; i++) {
    const sec = pickNum_(a, ['hrTimeInZone_' + i]);
    row['Z' + i + '_分'] = sec == null ? '' : round_(sec / 60, 1);
  }
  return row;
}

/** 抓 Garmin 手錶設定的心率區間（跑步優先，沒有就用預設那組），存起來給計算用。 */
function refreshZones_(ctx, cfg) {
  if (!cfg.zoneAuto) return;
  const json = safe_(ctx, '心率區間', function () { return apiGet_(ctx, '/biometric-service/heartRateZones/v2', null); });
  const z = parseZones_(json);
  if (!z) return; // 抓不到就用上次存的
  z.updated = today_();
  PropertiesService.getScriptProperties().setProperty('HR_ZONES', JSON.stringify(z));
  cfg.zoneFloors = z.floors;
  cfg.zoneSource = 'Garmin';
  cfg.zoneUpdated = z.updated;
  cfg.zoneMaxHr = z.maxHr;
}

function rebuildWeekly_(ss) {
  const runs = readRows_(ss, SHEET.RUNS, RUN_COLS);
  const others = readRows_(ss, SHEET.OTHER, OTHER_COLS);
  const daily = readRows_(ss, SHEET.DAILY, DAILY_COLS);
  const samples = readRows_(ss, SHEET.SAMPLES, SAMPLE_COLS);
  const hists = {};
  samples.forEach(function (r) { try { hists[r['活動ID']] = JSON.parse(r['區間配速直方圖'] || '{}'); } catch (e) { /* 略過 */ } });

  const weeks = {};
  function wk(date) {
    const k = mondayOf_(String(date));
    if (!weeks[k]) weeks[k] = { runs: [], others: [], days: [] };
    return weeks[k];
  }
  runs.forEach(function (r) { if (r['日期']) wk(r['日期']).runs.push(r); });
  others.forEach(function (r) { if (r['日期']) wk(r['日期']).others.push(r); });
  daily.forEach(function (r) { if (r['日期']) wk(r['日期']).days.push(r); });

  const ZC = ['Z1_分', 'Z2_分', 'Z3_分', 'Z4_分', 'Z5_分'];
  const rows = Object.keys(weeks).sort().map(function (k) {
    const w = weeks[k];
    const sum = function (arr, col) { return arr.reduce(function (s, r) { return s + (num_(r[col]) || 0); }, 0); };
    const totalMin = sum(w.runs, '總時間_分');
    const zone = ZC.map(function (c) { return sum(w.runs, c); });
    const hrMin = zone.reduce(function (s, x) { return s + x; }, 0);
    const zonePace = function (z) {
      const merged = mergeHists_(w.runs.map(function (r) { return (hists[r['活動ID']] || {})[z]; }));
      const secs = Object.keys(merged).reduce(function (s, kk) { return s + merged[kk]; }, 0);
      return secs >= 180 ? paceText_(histMedian_(merged)) : '';
    };
    const otherMin = sum(w.others, '時間_分');
    const load = sum(w.runs, '訓練負荷') + sum(w.others, '訓練負荷');
    return {
      '週起始日': k,
      '跑步次數': w.runs.length || '',
      '總距離_km': w.runs.length ? round_(sum(w.runs, '距離_km'), 2) : '',
      '總時間_分': w.runs.length ? round_(totalMin, 1) : '',
      'Z2到Z3_%': hrMin ? round_((zone[1] + zone[2]) / hrMin * 100, 1) : '',
      '高於Z3_%': hrMin ? round_((zone[3] + zone[4]) / hrMin * 100, 1) : '',
      'Z2配速_中位數': zonePace('z2'),
      'Z3配速_中位數': zonePace('z3'),
      'EF平均': mean_(w.runs, 'EF效率', 3),
      '跑步段步頻平均': mean_(w.runs, '跑步段步頻_spm', 0),
      '最長一次_km': w.runs.length ? Math.max.apply(null, w.runs.map(function (r) { return num_(r['距離_km']) || 0; })) : '',
      '其他運動_次數': w.others.length || '',
      '其他運動_分': w.others.length ? round_(otherMin, 1) : '',
      '總訓練時間_分': (w.runs.length || w.others.length) ? round_(totalMin + otherMin, 1) : '',
      '總訓練負荷': load ? Math.round(load) : '',
      '安靜心率平均': mean_(w.days, '安靜心率', 1),
      'HRV平均': mean_(w.days, 'HRV_夜間平均', 1),
      '睡眠平均_小時': mean_(w.days, '睡眠_小時', 2),
    };
  });

  const sh = ensureSheet_(ss, SHEET.WEEKLY, WEEKLY_COLS);
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, WEEKLY_COLS.length).clearContent();
  if (rows.length) {
    const headers = WEEKLY_COLS.map(function (c) { return c[0]; });
    sh.getRange(2, 1, rows.length, headers.length).setValues(rows.map(function (r) {
      return headers.map(function (h) { return r[h] == null ? '' : r[h]; });
    }));
  }
}

// ======================================================================
// Garmin 連線
// ======================================================================

function GarminError(kind, message) {
  const e = new Error(message);
  e.kind = kind;
  return e;
}

/** 這幾種錯誤代表整輪不能繼續，不要被單一項目吞掉。 */
function isFatal_(err) {
  return ['TIMEUP', 'KEY_INVALID', 'AUTH', 'BLOCKED', 'NETWORK', 'SERVER', 'RATE_LIMIT', 'NO_KEY'].indexOf(err.kind) >= 0;
}

function newCtx_() {
  return { start: Date.now(), lastCall: 0, calls: 0, token: null, secrets: [], warnings: [], counts: { runs: 0, others: 0, daily: 0 } };
}

function getToken_(ctx) {
  const key = (PropertiesService.getScriptProperties().getProperty(KEY_PROP) || '').trim();
  if (!key) throw GarminError('NO_KEY', '找不到指令碼屬性 ' + KEY_PROP + '，請到「專案設定 → 指令碼屬性」新增');
  ctx.secrets.push(key);
  let resp, code;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) Utilities.sleep(attempt * 10000); // Garmin 暫時故障：等 10、20 秒再試
    try {
      resp = UrlFetchApp.fetch(BASE_URL + TOKEN_PATH, {
        method: 'post',
        headers: { Accept: '*/*', Authorization: 'ApiKey ' + key },
        muteHttpExceptions: true,
        followRedirects: false,
      });
    } catch (e) {
      if (attempt < 2) continue;
      throw GarminError('NETWORK', '連不上 Garmin：' + e.message);
    }
    code = resp.getResponseCode();
    if (code < 500) break;
  }
  ctx.lastCall = Date.now();
  // 5xx 先判斷：閘道逾時的錯誤頁也是 HTML，不能當成被防機器人擋
  if (code >= 500) throw GarminError('SERVER', 'Garmin 暫時故障（換 token HTTP ' + code + '，試了 3 次），下一輪自動補');
  if (looksHtml_(resp, false) || (code >= 300 && code < 400)) {
    throw GarminError('BLOCKED', '換 token 時回傳網頁而不是資料（HTTP ' + code + '），可能被防機器人機制擋下');
  }
  if (code === 401 || code === 403) throw GarminError('KEY_INVALID', '金鑰失效：換 token 被拒（HTTP ' + code + '）');
  if (code !== 200) throw GarminError('HTTP', '換 token 失敗（HTTP ' + code + '）');
  const token = resp.getContentText().trim().replace(/^"|"$/g, '');
  if (token.split('.').length !== 3) throw GarminError('HTTP', '換 token 的回應不是預期的 JWT 格式');
  ctx.secrets.push(token);
  return token;
}

function apiGet_(ctx, path, params, binary) {
  const url = BASE_URL + path + queryString_(params);
  for (let attempt = 0; attempt <= 3; attempt++) {
    if (Date.now() - ctx.start > MAX_RUN_MS) throw GarminError('TIMEUP', '時間快到');
    const wait = 1000 - (Date.now() - ctx.lastCall);
    if (wait > 0) Utilities.sleep(wait); // 請求之間停 1 秒

    let resp;
    try {
      resp = UrlFetchApp.fetch(url, {
        headers: {
          Authorization: 'Bearer ' + ctx.token,
          Accept: binary ? 'application/zip, application/x-zip-compressed, application/octet-stream' : 'application/json',
        },
        muteHttpExceptions: true,
        followRedirects: false,
      });
    } catch (e) {
      ctx.lastCall = Date.now();
      throw GarminError('NETWORK', '連不上 Garmin：' + e.message);
    }
    ctx.lastCall = Date.now();
    ctx.calls++;
    const code = resp.getResponseCode();

    if (code === 429) {
      if (attempt === 3) throw GarminError('RATE_LIMIT', 'Garmin 回「請求太多」三次，這輪先停');
      const ra = parseInt(header_(resp, 'Retry-After'), 10);
      const sec = isFinite(ra) && ra > 0 ? ra : 30;
      if (Date.now() - ctx.start + sec * 1000 > MAX_RUN_MS) throw GarminError('TIMEUP', '等 429 會超時');
      Utilities.sleep(sec * 1000);
      continue;
    }
    if (code >= 500) {
      // 5xx 先判斷（閘道逾時的錯誤頁也是 HTML）；等一下再試，三次仍失敗才放棄這輪
      if (attempt < 2 && Date.now() - ctx.start + 15000 < MAX_RUN_MS) { Utilities.sleep((attempt + 1) * 5000); continue; }
      throw GarminError('SERVER', 'Garmin 暫時故障（' + path.split('/')[1] + '，HTTP ' + code + '），下一輪自動補');
    }
    if (looksHtml_(resp, binary) || (code >= 300 && code < 400)) {
      throw GarminError('BLOCKED', path.split('/')[1] + ' 回傳網頁而不是資料（HTTP ' + code + '），可能被防機器人機制擋下');
    }
    if (code === 401 || code === 403) throw GarminError('AUTH', '抓資料被拒（' + path.split('/')[1] + '，HTTP ' + code + '）');
    if (code === 204 || code === 404) return null; // 手錶不支援或那天沒資料
    if (code !== 200) {
      throw GarminError('HTTP', path.split('/')[1] + ' HTTP ' + code + '：' + resp.getContentText().slice(0, 150));
    }
    if (binary) return resp.getBlob();
    const text = resp.getContentText();
    if (!text) return null;
    try { return JSON.parse(text); }
    catch (e) { throw GarminError('HTTP', path.split('/')[1] + ' 回應不是 JSON'); }
  }
}

/** 抓單一項目；非致命錯誤記成提醒、回 null，不讓整列失敗。 */
function safe_(ctx, label, fn) {
  try { return fn(); }
  catch (err) {
    if (isFatal_(err)) throw err;
    ctx.warnings.push(label + '：' + describeErr_(err, ctx));
    return null;
  }
}

function extractFit_(blob) {
  const raw = blob.getBytes();
  if ((raw[0] & 0xFF) === 0x50 && (raw[1] & 0xFF) === 0x4B) { // 'PK' = ZIP
    const files = Utilities.unzip(blob.setContentType('application/zip'));
    const fit = files.filter(function (f) { return /\.fit$/i.test(f.getName()); })[0] || files[0];
    if (!fit) throw new Error('ZIP 裡沒有檔案');
    return toUnsigned_(fit.getBytes());
  }
  return toUnsigned_(raw);
}

function looksHtml_(resp, binary) {
  const ct = String(header_(resp, 'Content-Type') || '').toLowerCase();
  if (ct.indexOf('text/html') >= 0) return true;
  if (binary) return false;
  return /^\s*<(!doctype|html)/i.test(resp.getContentText().slice(0, 100));
}

function header_(resp, name) {
  const h = resp.getHeaders();
  const k = Object.keys(h).find(function (x) { return x.toLowerCase() === name.toLowerCase(); });
  return k ? h[k] : null;
}

function queryString_(params) {
  if (!params) return '';
  const parts = Object.keys(params).filter(function (k) { return params[k] != null; })
    .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); });
  return parts.length ? '?' + parts.join('&') : '';
}

function describeErr_(err, ctx) {
  const prefix = {
    TIMEUP: '時間到', NO_KEY: '沒有金鑰', KEY_INVALID: '', AUTH: '', BLOCKED: '',
    NETWORK: '網路問題，下一輪自動補', SERVER: '', RATE_LIMIT: '', HTTP: '',
  }[err.kind];
  const msg = (prefix ? prefix + '：' : '') + (err.message || String(err));
  return redact_(msg, ctx ? ctx.secrets : []);
}

// ======================================================================
// 活動判斷
// ======================================================================

function isRun_(a) {
  const key = pickStr_(a, ['activityType.typeKey', 'activityTypeDTO.typeKey', 'typeKey']) || '';
  return /run/i.test(key);
}

function typeName_(key) {
  const map = {
    running: '路跑', street_running: '路跑', treadmill_running: '跑步機', trail_running: '越野',
    track_running: '田徑場', indoor_running: '室內跑', virtual_run: '虛擬跑', ultra_run: '超馬',
    cycling: '騎車', road_biking: '公路車', indoor_cycling: '室內腳踏車', mountain_biking: '登山車',
    virtual_ride: '虛擬騎乘', gravel_cycling: '礫石車', e_bike_fitness: '電輔車', bmx: 'BMX',
    lap_swimming: '泳池游泳', open_water_swimming: '開放水域游泳', swimming: '游泳',
    strength_training: '重訓', hiit: 'HIIT', indoor_cardio: '室內有氧', yoga: '瑜伽', pilates: '皮拉提斯',
    elliptical: '滑步機', stair_climbing: '爬樓梯', indoor_rowing: '划船機', rowing: '划船',
    fitness_equipment: '健身器材', boxing: '拳擊', indoor_climbing: '室內攀岩', bouldering: '抱石',
    walking: '走路', casual_walking: '散步', speed_walking: '快走', hiking: '健行', mountaineering: '登山',
    softball: '壘球', baseball: '棒球', basketball: '籃球', soccer: '足球', tennis: '網球', badminton: '羽球', table_tennis: '桌球', volleyball: '排球', golf: '高爾夫',
    breathwork: '呼吸練習', other: '其他',
  };
  return map[key] || key || '跑步';
}

/** 儀表板分色用的大類。 */
function sportGroup_(key) {
  const k = String(key || '').toLowerCase();
  if (/cycl|bik|ride|bmx/.test(k)) return '騎車';
  if (/swim/.test(k)) return '游泳';
  if (/walk|hik|mountaineer/.test(k)) return '走路健行';
  if (/strength|hiit|cardio|yoga|pilates|fitness|elliptical|stair|row|boxing|climb|boulder/.test(k)) return '體能訓練';
  return '其他';
}

/** 回傳 {date:'yyyy-MM-dd', time:'HH:MM'}（台灣時間）。 */
function localStart_(a) {
  const local = pickStr_(a, ['startTimeLocal']);
  if (local && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(local)) {
    return { date: local.slice(0, 10), time: local.slice(11, 16) };
  }
  const gmt = pickStr_(a, ['startTimeGMT']);
  const ms = pickNum_(a, ['beginTimestamp', 'startTimeInSeconds']);
  let d = null;
  if (gmt) d = new Date(gmt.replace(' ', 'T') + (/[zZ+]/.test(gmt.slice(10)) ? '' : 'Z'));
  else if (ms) d = new Date(ms > 1e11 ? ms : ms * 1000);
  if (!d || isNaN(d)) return null;
  return { date: Utilities.formatDate(d, TZ, 'yyyy-MM-dd'), time: Utilities.formatDate(d, TZ, 'HH:mm') };
}

// ======================================================================
// 試算表
// ======================================================================

function openSs_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('SPREADSHEET_ID');
  let ss;
  if (id) {
    ss = SpreadsheetApp.openById(id); // 打不開就讓它報錯，不要另建一份
  } else {
    ss = SpreadsheetApp.create('Garmin 運動數據');
    ss.setSpreadsheetTimeZone(TZ);
    props.setProperty('SPREADSHEET_ID', ss.getId());
  }
  migrateSchema_(ss);
  ensureSheet_(ss, SHEET.RUNS, RUN_COLS);
  ensureSheet_(ss, SHEET.OTHER, OTHER_COLS);
  ensureSheet_(ss, SHEET.DAILY, DAILY_COLS);
  ensureSheet_(ss, SHEET.WEEKLY, WEEKLY_COLS);
  ensureSheet_(ss, SHEET.LOG, LOG_COLS);
  ensureSettings_(ss);
  ensureDoc_(ss);
  const samples = ensureSheet_(ss, SHEET.SAMPLES, SAMPLE_COLS);
  if (!samples.isSheetHidden()) samples.hideSheet();
  // 刪掉新試算表預設的空白分頁
  ss.getSheets().forEach(function (sh) {
    if (Object.keys(SHEET).map(function (k) { return SHEET[k]; }).indexOf(sh.getName()) < 0 &&
        sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
  });
  return ss;
}

/**
 * 欄位改版（例如 145 走跑法 → Garmin 心率區間）：表頭和程式對不上的分頁整個刪掉重建，
 * 跑步要從頭重算，所以清掉進度；每日身體已經有了，重算期間先不重抓。
 */
function migrateSchema_(ss) {
  let reset = false;
  [[SHEET.RUNS, RUN_COLS], [SHEET.SAMPLES, SAMPLE_COLS], [SHEET.WEEKLY, WEEKLY_COLS]].forEach(function (p) {
    const sh = ss.getSheetByName(p[0]);
    if (!sh || sh.getLastRow() === 0) return;
    const n = Math.min(sh.getLastColumn(), p[1].length);
    const head = sh.getRange(1, 1, 1, n).getValues()[0].map(String).join('|');
    const want = p[1].slice(0, n).map(function (c) { return c[0]; }).join('|');
    if (head === want) return;
    ss.deleteSheet(sh);
    if (p[0] !== SHEET.WEEKLY) reset = true;
  });
  ['_固定心率樣本'].forEach(function (n) { const sh = ss.getSheetByName(n); if (sh) ss.deleteSheet(sh); });
  if (reset) {
    const doc = ss.getSheetByName(SHEET.DOC);
    if (doc) ss.deleteSheet(doc);
    const props = PropertiesService.getScriptProperties();
    props.deleteProperty('CURSOR_DATE');
    props.setProperty('SKIP_DAILY_BEFORE', addDays_(today_(), -7));
  }
}

function ensureSheet_(ss, name, cols) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, cols.length).setValues([cols.map(function (c) { return c[0]; })]).setFontWeight('bold');
    sh.setFrozenRows(1);
    cols.forEach(function (c, i) { if (c[2]) sh.getRange(1, i + 1, sh.getMaxRows(), 1).setNumberFormat('@'); });
  } else if (sh.getLastColumn() < cols.length) {
    // 程式新增了欄位（例如 VO2max）：把缺的表頭補在最右邊，舊資料不動
    const from = sh.getLastColumn();
    if (sh.getMaxColumns() < cols.length) sh.insertColumnsAfter(sh.getMaxColumns(), cols.length - sh.getMaxColumns());
    sh.getRange(1, from + 1, 1, cols.length - from)
      .setValues([cols.slice(from).map(function (c) { return c[0]; })]).setFontWeight('bold');
  }
  return sh;
}

function ensureSettings_(ss) {
  let sh = ss.getSheetByName(SHEET.SETTINGS);
  if (!sh) sh = ss.insertSheet(SHEET.SETTINGS);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, 3).setValues([['項目', '值', '說明']]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(1, 2, sh.getMaxRows(), 1).setNumberFormat('@');
  }
  if (sh.getLastRow() > 1) {
    const names = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
    for (let i = names.length - 1; i >= 0; i--) {
      if (OBSOLETE_SETTINGS.indexOf(String(names[i][0]).trim()) >= 0) sh.deleteRow(i + 2);
    }
  }
  const have = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
  const missing = SETTINGS_DEFAULTS.filter(function (r) { return have.indexOf(r[0]) < 0; });
  if (missing.length) {
    sh.getRange(sh.getLastRow() + 1, 1, missing.length, 3).setValues(missing.map(function (r) { return [r[0], String(r[1]), r[2]]; }));
  }
}

function ensureDoc_(ss) {
  let sh = ss.getSheetByName(SHEET.DOC);
  if (sh && sh.getLastRow() > 0) return;
  if (!sh) sh = ss.insertSheet(SHEET.DOC);
  const rows = [['分頁', '欄位', '定義與單位']];
  [[SHEET.RUNS, RUN_COLS], [SHEET.OTHER, OTHER_COLS], [SHEET.DAILY, DAILY_COLS], [SHEET.WEEKLY, WEEKLY_COLS], [SHEET.LOG, LOG_COLS]].forEach(function (p) {
    p[1].forEach(function (c) { rows.push([p[0], c[0], c[1]]); });
  });
  rows.push(['（全部）', '跑步或走路', '配速快於「跑步配速門檻」且步頻 ≥「跑步步頻門檻」算跑步，其餘算走路']);
  rows.push(['（全部）', '心率區間', 'Zone 1–5 取自 Garmin 手錶的跑步心率區間（設定分頁「心率區間」填 Garmin）；Zone 1 含低於 Zone 1 下限的時間']);
  rows.push(['（全部）', '門檻', '所有門檻在「設定」分頁，改了之後執行 resetAndRecomputeAll() 重算舊資料']);
  sh.getRange(1, 1, rows.length, 3).setValues(rows);
  sh.getRange(1, 1, 1, 3).setFontWeight('bold');
  sh.setFrozenRows(1);
}

function readSettings_(ss) {
  const sh = ss.getSheetByName(SHEET.SETTINGS);
  const m = {};
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) { m[String(r[0]).trim()] = r[1]; });
  const num = function (k, def) { const v = m[k]; const n = Number(v); return (v === '' || v == null || !isFinite(n)) ? def : n; };
  let exp = m['金鑰到期日'];
  if (exp instanceof Date) exp = Utilities.formatDate(exp, TZ, 'yyyy-MM-dd');
  else if (exp) {
    const mm = String(exp).trim().match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/);
    exp = mm ? mm[1] + '-' + mm[2].padStart(2, '0') + '-' + mm[3].padStart(2, '0') : '';
  }
  // 心率區間：Garmin（自動，用上次同步存的）或自己填 5 個下限
  const zs = String(m['心率區間'] == null || m['心率區間'] === '' ? 'Garmin' : m['心率區間']).trim();
  let zoneFloors = null, zoneSource = 'Garmin', zoneMaxHr = null, zoneUpdated = '';
  if (!/garmin/i.test(zs)) {
    const v = zs.split(/[,，、\s]+/).map(Number).filter(function (x) { return x > 0; });
    if (v.length === 5 && v.every(function (x, i) { return !i || x > v[i - 1]; })) { zoneFloors = v; zoneSource = '自訂'; }
  }
  if (!zoneFloors) {
    let saved = null;
    try { saved = JSON.parse(PropertiesService.getScriptProperties().getProperty('HR_ZONES') || 'null'); } catch (e) { /* 略過 */ }
    if (saved && saved.floors) { zoneFloors = saved.floors; zoneMaxHr = saved.maxHr || null; zoneUpdated = saved.updated || ''; }
    else { zoneFloors = DEFAULT_ZONE_FLOORS.slice(); zoneSource = '預設（還沒抓到 Garmin 區間）'; }
  }
  return {
    zoneFloors: zoneFloors,
    zoneAuto: zoneSource !== '自訂',
    zoneSource: zoneSource,
    zoneMaxHr: zoneMaxHr,
    zoneUpdated: zoneUpdated,
    runPaceSec: parsePace_(m['跑步配速門檻'] || '10:30'),
    runCad: num('跑步步頻門檻', 130),
    warmupMin: num('熱身排除_分', 10),
    fixedMinMin: num('固定心率最少_分', 3),
    decoupleMinRun: num('脫鉤最短跑步_分', 40),
    decoupleMaxWalkPct: num('脫鉤走路上限_%', 10),
    backfillDays: Math.max(1, num('補抓天數', 90)),
    refetchDays: Math.max(0, num('重抓天數', 3)),
    keyExpiry: exp || '',
    notifyEmail: String(m['通知信箱'] || '').trim(),
  };
}

/**
 * 依 key 欄更新或新增。值是 null/undefined 的欄位保留原值（Garmin 這次沒給就不要清掉），
 * 值是 '' 會清空。回傳新增或更新的筆數。
 */
function upsert_(ss, name, cols, keyName, rows) {
  if (!rows.length) return 0;
  const sh = ensureSheet_(ss, name, cols);
  const headers = cols.map(function (c) { return c[0]; });
  const keyIdx = headers.indexOf(keyName);
  const n = sh.getLastRow() - 1;
  const data = n > 0 ? sh.getRange(2, 1, n, headers.length).getValues() : [];
  const index = {};
  data.forEach(function (r, i) { index[String(r[keyIdx])] = i; });
  let changed = 0;
  rows.forEach(function (obj) {
    const key = String(obj[keyName]);
    const i = index.hasOwnProperty(key) ? index[key] : -1;
    const old = i >= 0 ? data[i] : headers.map(function () { return ''; });
    const arr = headers.map(function (h, j) { return obj[h] === null || obj[h] === undefined ? old[j] : obj[h]; });
    if (i >= 0) data[i] = arr; else { index[key] = data.length; data.push(arr); }
    changed++;
  });
  const dateIdx = headers.indexOf('日期');
  const timeIdx = headers.indexOf('開始時間');
  if (dateIdx >= 0) {
    data.sort(function (a, b) {
      const ka = String(a[dateIdx]) + (timeIdx >= 0 ? String(a[timeIdx]) : '');
      const kb = String(b[dateIdx]) + (timeIdx >= 0 ? String(b[timeIdx]) : '');
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  }
  sh.getRange(2, 1, data.length, headers.length).setValues(data);
  return changed;
}

function readRows_(ss, name, cols) {
  const sh = ss.getSheetByName(name);
  if (!sh || sh.getLastRow() < 2) return [];
  const headers = cols.map(function (c) { return c[0]; });
  // 新增欄位還沒寫過表頭時，只讀表上已有的欄，缺的當空白
  const w = Math.min(headers.length, Math.max(1, sh.getLastColumn()));
  return sh.getRange(2, 1, sh.getLastRow() - 1, w).getValues().map(function (r) {
    const o = {};
    headers.forEach(function (h, i) { o[h] = r[i]; });
    return o;
  });
}

function readColumnMap_(ss, name, cols, keyCol, valCol) {
  const out = {};
  readRows_(ss, name, cols).forEach(function (r) { out[String(r[keyCol])] = r[valCol]; });
  return out;
}

function writeLog_(ss, kind, range, runs, daily, result, message) {
  try {
    if (!ss) ss = openSs_();
    const sh = ensureSheet_(ss, SHEET.LOG, LOG_COLS);
    sh.appendRow([Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'), kind, range, runs, daily, result,
      String(message || '').slice(0, 5000)]);
  } catch (e) {
    Logger.log('寫執行紀錄失敗：' + e.message);
  }
}

// ======================================================================
// 觸發器、通知、雜項
// ======================================================================

function ensureCatchUpTrigger_() {
  const has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'catchUpRun'; });
  if (!has) ScriptApp.newTrigger('catchUpRun').timeBased().everyHours(1).create();
}

function createEveningTrigger_() {
  // Google 的定時觸發器只能指定「大約」：23:59 前後 15 分鐘內執行
  ScriptApp.newTrigger('eveningRun').timeBased().everyDays(1).atHour(23).nearMinute(59).inTimezone(TZ).create();
}

/** 已經裝過每日觸發器、卻還沒有晚間觸發器時補上（舊版升級用；每天早上同步時檢查）。 */
function ensureEveningTrigger_() {
  const fns = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  if (fns.indexOf('dailyRun') >= 0 && fns.indexOf('eveningRun') < 0) createEveningTrigger_();
}

function removeTriggers_(fn) {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === fn) ScriptApp.deleteTrigger(t); });
}

function notify_(cfg, subject, body) {
  try {
    const to = (cfg && cfg.notifyEmail) || Session.getEffectiveUser().getEmail();
    if (to) MailApp.sendEmail(to, subject, body);
  } catch (e) {
    Logger.log('寄信失敗：' + e.message);
  }
}

function keyExpiryNotes_(cfg) {
  if (!cfg || !cfg.keyExpiry) return [];
  const left = daysBetween_(today_(), cfg.keyExpiry);
  if (left < 0) return ['金鑰已在 ' + cfg.keyExpiry + ' 到期，請到 Garmin Connect 網頁版建新金鑰'];
  if (left <= 7) return ['金鑰 ' + left + ' 天後（' + cfg.keyExpiry + '）到期，請到 Garmin Connect 網頁版建新金鑰並替換指令碼屬性'];
  return [];
}

function isMonday_() { return Utilities.formatDate(new Date(), TZ, 'u') === '1'; }
function today_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function minutes_(sec) { return sec == null ? null : Math.round(sec / 60); }
function roundOrNull_(x, d) { return x == null ? null : round_(x, d); }
function num_(v) { const n = Number(v); return v === '' || v == null || !isFinite(n) ? null : n; }
function mean_(rows, col, digits) {
  const vals = rows.map(function (r) { return num_(r[col]); }).filter(function (v) { return v != null; });
  return vals.length ? round_(vals.reduce(function (s, v) { return s + v; }, 0) / vals.length, digits) : '';
}
