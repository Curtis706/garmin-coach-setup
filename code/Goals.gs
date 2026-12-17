/**
 * 我的目標：每個人、每段時間的目標不一樣，在儀表板「我的目標」填，存在試算表「目標」分頁。
 * AI 教練排課表和回答問題時都會看這些（不填就用預設：在 Zone 2–3 打有氧底子）。
 */

const GOALS_SHEET = '目標';
// [key, 項目名稱（試算表 A 欄）, 說明, 最多幾字, 舊名稱]
const GOAL_FIELDS = [
  ['sport', '主要運動', '跑步／騎車／游泳／鐵人三項／綜合體能', 10],
  ['goal', '主要目標', '例如：2027-03 半馬跑完不走、百K騎完、先打有氧底子', 120],
  ['date', '目標日期', 'yyyy-mm-dd，沒有就空白', 10],
  ['phase', '目前重點', '打有氧底子／增加距離／提升速度／賽前調整／恢復減量', 20],
  ['days', '每週可以練幾天', '所有運動加起來，1–7', 1, '每週可以跑幾天'],
  ['when', '可以練的時間', '例如：平日早上 45 分鐘、週末可以練久一點', 120],
  ['others', '其他運動安排', '例如：週三重訓、週六長騎 2 小時、週日游泳', 120],
  ['cadence', '跑步步頻目標', 'Garmin 平均步頻（每分鐘步數），空白＝160', 3, '步頻目標'],
  ['other', '其他要教練知道的', '傷痛、偏好、不想做的課表', 300],
];
const GOAL_PHASES = ['打有氧底子', '增加距離', '提升速度', '賽前調整', '恢復減量'];
const GOAL_SPORTS = ['跑步', '騎車', '游泳', '鐵人三項', '綜合體能'];

/** 讀目標：{goal, date, phase, days, when, cadence, other, updated}，沒填的是空字串。 */
function readGoals_(ss) {
  const out = { updated: '' };
  GOAL_FIELDS.forEach(function (f) { out[f[0]] = ''; });
  const sh = ss.getSheetByName(GOALS_SHEET);
  if (!sh || sh.getLastRow() < 2) return out;
  const byName = {};
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) { byName[String(r[0]).trim()] = r[1]; });
  GOAL_FIELDS.forEach(function (f) {
    let v = byName[f[1]];
    if ((v == null || v === '') && f[4]) v = byName[f[4]];
    if (v instanceof Date) v = Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
    out[f[0]] = v == null ? '' : String(v).trim();
  });
  const u = byName['更新時間'];
  out.updated = u instanceof Date ? Utilities.formatDate(u, TZ, 'yyyy-MM-dd HH:mm') : String(u || '');
  return out;
}

/** 儀表板存目標：檢查格式後整個覆寫「目標」分頁，回傳存好的目標（JSON）。 */
function saveGoals(json) {
  let g;
  try { g = JSON.parse(json); } catch (e) { throw new Error('格式不對，請重新整理頁面再試'); }
  if (!g || typeof g !== 'object') throw new Error('格式不對');
  const clean = {};
  GOAL_FIELDS.forEach(function (f) {
    const v = String(g[f[0]] == null ? '' : g[f[0]]).replace(/\s+/g, ' ').trim();
    if (v.length > f[3]) throw new Error(f[1] + '太長了，請縮短到 ' + f[3] + ' 字以內');
    clean[f[0]] = v;
  });
  if (clean.date && !/^\d{4}-\d{2}-\d{2}$/.test(clean.date)) throw new Error('目標日期請用 yyyy-mm-dd');
  if (clean.phase && GOAL_PHASES.indexOf(clean.phase) < 0) throw new Error('目前重點請從選單挑');
  if (clean.sport && GOAL_SPORTS.indexOf(clean.sport) < 0) throw new Error('主要運動請從選單挑');
  if (clean.days && !/^[1-7]$/.test(clean.days)) throw new Error('每週可以練幾天請填 1–7');
  if (clean.cadence && !(Number(clean.cadence) >= 120 && Number(clean.cadence) <= 220)) throw new Error('步頻目標請填 120–220');

  const ss = openSs_();
  let sh = ss.getSheetByName(GOALS_SHEET);
  if (!sh) sh = ss.insertSheet(GOALS_SHEET);
  const rows = [['項目', '內容', '說明']].concat(GOAL_FIELDS.map(function (f) { return [f[1], clean[f[0]], f[2]]; }));
  rows.push(['更新時間', Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'), '在儀表板「我的目標」存檔的時間']);
  if (sh.getLastRow() > 0) sh.getRange(1, 1, sh.getLastRow(), 3).clearContent();
  sh.getRange(1, 2, rows.length, 1).setNumberFormat('@'); // 日期、數字都存成文字，不讓試算表自動轉
  sh.getRange(1, 1, rows.length, 3).setValues(rows);
  sh.getRange(1, 1, 1, 3).setFontWeight('bold');
  return JSON.stringify(readGoals_(ss));
}

/** 給 AI 教練的目標：只放有填的項目，附上離目標日期幾週。 */
function goalsForCoach_(goals, today) {
  const out = {};
  GOAL_FIELDS.forEach(function (f) { if (goals[f[0]]) out[f[1]] = goals[f[0]]; });
  if (goals.date && /^\d{4}-\d{2}-\d{2}$/.test(goals.date)) out['離目標日期'] = Math.round(daysBetween_(today, goals.date) / 7 * 10) / 10 + ' 週';
  if (!Object.keys(out).length) out['（未設定）'] = '還沒設定目標：以跑步為主，在 Zone 2–3 打有氧底子';
  return out;
}
