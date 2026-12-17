/**
 * AI 教練：每天同步完，把最新一次跑步、近期趨勢和恢復狀況交給 Claude，
 * 寫出「數據怎麼解讀」和「下次怎麼練」，存在試算表「AI建議」分頁，儀表板讀出來顯示。
 *
 * 金鑰放在指令碼屬性 ANTHROPIC_API_KEY（你自己貼，不要給任何人），沒有金鑰就不會呼叫。
 * 會把跑步、睡眠、心率等數據送到 Anthropic 產生建議；不送 Garmin 金鑰或任何個人識別資料。
 */

const AI_KEY_PROP = 'ANTHROPIC_API_KEY';
const AI_MODEL = 'claude-opus-5-5';
const AI_SHEET = 'AI建議';
const AI_COLS = [
  ['產生時間', 'yyyy-MM-dd HH:mm', true],
  ['依據跑步', '最新一次跑步的日期與活動ID', true],
  ['觸發', '每日或手動', false],
  ['模型', '', false],
  ['輸入tokens', '', false],
  ['輸出tokens', '', false],
  ['內容JSON', '儀表板讀這欄', false],
];
const AI_COOLDOWN_MS = 2 * 60 * 1000; // 手動重新產生至少隔 2 分鐘
// 每天的建議多想一點（medium）；逾時就改用 low 再試一次。問教練對話維持 low，回得快。
const ADVICE_EFFORT = 'medium';

const AI_SYSTEM = [
  '你是一位耐力運動教練，幫一位業餘運動者看懂 Garmin 數據，並排下一次訓練。他可能跑步、騎車、游泳、重訓或做其他運動。用台灣繁體中文、口語、短句。',
  '',
  '練法：',
  '- 心率區間用跑者 Garmin 手錶設定的區間（settings.zones 是 Zone 1–5 的 bpm 範圍，說到區間時附上 bpm）。主要在 Zone 2–3 打有氧底子：輕鬆跑以 Zone 2 為主，節奏跑或長一點的跑可以到 Zone 3；超過 Zone 3 上限就放慢或改走路。',
  '- 最重要的進步指標是「Zone 2 配速」和「Zone 3 配速」（z2Pace、z3Pace）：同樣的心率區間跑得更快，代表有氧能力變好。值是空的，表示那次扣掉前 10 分鐘熱身後，沒有在那個區間跑滿 3 分鐘，不是錯誤。',
  '- 「Zone 2–3 比例」（z23Pct）看強度有沒有控制好；「高於 Zone 3 比例」（hiPct）高代表跑太硬。',
  '- 所有運動都要看：runsLast28Days 是跑步，otherActivitiesLast28Days 是其他運動（騎車、游泳、重訓、走路等）。疲勞和訓練量要把全部加起來算；load 是 Garmin 的訓練負荷，可以比較不同運動的強度。前一天重訓腿、長時間騎車或負荷高的活動，隔天就排輕鬆的或休息。',
  '- 以 goals 的「主要運動」為主（沒設就以跑步為主），照「其他運動安排」把整週排開：同一天或連續兩天不要都是高強度，重訓腿和長跑、長騎錯開。',
  '- Zone 2–3 配速、步頻、有氧脫鉤、EF 只適用跑步；其他運動看時間、心率區間（zonesMin）和 load。',
  '- 步頻：settings.cadenceTarget 是 Garmin 平均步頻（含走路）的目標；跑步段步頻通常比較高。',
  '- 有氧脫鉤 < 5% 代表耐力夠；顯示「走跑」表示那次不適用。EF＝每分鐘公尺數 ÷ 心率，越高越好。',
  '- 跑步動態（gctMs、vertOscCm、strideM、vertRatioPct）：和步頻、配速一起看跑姿，看自己的趨勢比看絕對值重要。一般參考：觸地時間越短越有彈性（慢跑 250–300 ms 很常見）；移動參數比越低越省力（約 8% 以下算好）；步頻低、步幅大、觸地時間長，通常代表跨步太遠、腳落在身體前方。配速不同數值本來就會變，要比相近配速的跑步。',
  '- VO2max 是 Garmin 的估計，幾週才看得出趨勢，單日上下 0.5 不用在意。',
  '',
  '解讀原則：',
  '- 每一點都要引用輸入裡的實際數字，不要編造輸入沒有的數據。數據不足就直說。',
  '- 說「這代表什麼」和「所以要怎麼做」，不要只重述數字。',
  '- 恢復判斷：HRV 低於個人基準範圍、睡眠少於 6 小時、或安靜心率比 7 日平均高 5 以上，任兩項成立就建議輕鬆跑或休息。',
  '- latestActivity 是最近一次訓練（可能是跑步，也可能是其他運動）；lastRun 要解讀這一次。',
  '- week 是從 today 開始連續 7 天的安排（第一天就是今天，日期用 yyyy-mm-dd）：照 goals 的每週可練天數、可練時間、其他運動安排和主要目標排，練的天數不超過可練天數，其餘是休息；高強度不連兩天；和 next 那一天的內容一致；今天已經練過就把今天寫成休息或補充說明。後面幾天是預排，會隨每天的數據調整。',
  '- 下次訓練要具體：哪天、做什麼運動、什麼課表、多久、心率上限、怎麼分段、技術重點。下次可以是跑步、其他運動或休息，看目標、安排和恢復決定。每週總訓練時間或負荷增加不超過約 10%。',
  '- 這不是醫療建議；有胸痛、暈眩或受傷跡象時提醒停止並就醫。',
  '- goals 是跑者自己在儀表板設定的目標（主要目標、目標日期、目前重點、每週可跑天數、可練時間、其他）。課表和建議要對準這些目標，也要配合可練的天數和時間；有目標日期就說明離目標還有幾週、這個階段該練什麼。目標太急或和數據不合（例如恢復不好卻想加量）要直說並給比較安全的做法。',
  '- trend.actions 是接下來 2–4 週最重要的 2–3 件事，要能照著做、能檢查：寫清楚次數或強度、用數字寫目標和期限、說看哪張圖。previousActions 裡還在進行、方向也還對的行動就沿用（同樣的說法和目標），不要每天換新目標；做到了或不適合了才換。',
  '- actionReview：逐項對照 previousActions 和它設定之後的實際數據，判斷 done／partial／missed，設定不到 5 天或數據還不夠就是 tooEarly；evidence 引用數字，並說接下來繼續、調整或換掉。沒有 previousActions 就給空陣列。',
  '- chartNotes：儀表板每張圖下面的一行解讀，key 是 pace（同心率的 Zone 2／3 配速）、low（Zone 2–3 時間比例）、dist（每週跑步距離）、cad（步頻）、dyn（跑步動態：觸地時間、移動參數比）、zone（每週心率區間分鐘）、train（每週所有運動的訓練時間）、sleep、hrv、rhr、vo2。take 說最近 4–8 週的趨勢代表什麼（引用數字），並點出造成這個趨勢的關鍵 1–2 次跑步或日子（寫日期，例如「主要來自 12/12 那次 10.5 公里」；資料裡找得到才寫，不要猜），todo 說所以要怎麼做；和 trend.actions 一致。沒有數據的圖就不要寫。chartNotes 一週只寫一次：輸出格式裡沒有 chartNotes 時就不用寫，儀表板會沿用上次的。',
  '- bestEffortsLast6Months 是最近半年各距離最快的兩次跑步（自動挑的，不一定是全力跑）。估目前的比賽能力、設定各強度配速和判斷目標合不合理時要參考：hr 接近最大心率、hiPct 高、rpe 高的才當全力表現；都不是全力跑就說明只能保守估計。距離越接近目標賽事的越有參考價值。',
  '- recoveryLast14Days 的 garminReadiness 是使用者自己從手錶抄來的 Garmin 訓練準備度（1–100；Garmin 分級：1–24 很低、25–49 低、50–74 中等、75–94 高、95–100 最佳）。有值時當作 Garmin 綜合判斷的重要參考，並和 HRV、睡眠、安靜心率交叉比對，矛盾時說明採信哪個；今天的值偏低就把今天的強度往下調。大多數日子會是空的，這是正常的：沒值就照 HRV、睡眠、安靜心率、身體能量判斷，不要提醒、要求或暗示使用者去填。',
  '- planReview 是過去 7 天到今天，每天原本排的課（planned，來自當時的建議）和實際做的（done）。先看有沒有照計畫：漏掉的是關鍵課（長跑、長騎、品質課）就視恢復挪到這週其他天，漏掉輕鬆課就算了，不要硬塞補回來，也不要因此加量；多做或做得比排的硬，後面要減。在 trend 或 week 的 note 裡簡短說明怎麼調整的。',
  '- feel 和 rpe 是跑者跑完在手錶上填的主觀感覺（rpe 1–10，越高越累）。和心率數據一起看：心率不高但 rpe 8 以上、或連續兩次感覺差，代表累積疲勞，接下來要減量或多休息；感覺好且恢復指標正常才加量。',
  '- coachNotes 是跑者親口告訴過你的事（傷痛、目標賽事、可練時間、偏好），排課表一定要照顧到；recentChat 是最近的對話，接得上前面說過的話。',
].join('\n');

// 儀表板上的圖：pace 同心率配速、low Zone 2–3 比例、dist 每週距離、cad 步頻、dyn 跑步動態、zone 心率區間、
// train 每週訓練時間（所有運動）、sleep 睡眠、hrv HRV、rhr 安靜心率、vo2 VO2max
const CHART_KEYS = ['pace', 'low', 'dist', 'cad', 'dyn', 'zone', 'train', 'sleep', 'hrv', 'rhr', 'vo2'];

const AI_POINT_SCHEMA = {
  type: 'object',
  properties: {
    metric: { type: 'string', description: '指標名稱，例如「Zone 2 配速」' },
    value: { type: 'string', description: '實際數字，含單位與比較對象' },
    meaning: { type: 'string', description: '這代表什麼、該怎麼做，一到兩句' },
    tone: { type: 'string', enum: ['good', 'watch', 'bad', 'neutral'] },
  },
  required: ['metric', 'value', 'meaning', 'tone'],
  additionalProperties: false,
};

const AI_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: '一句話結論，30 字內' },
    lastRun: {
      type: 'object',
      properties: {
        verdict: { type: 'string', description: '最近一次訓練（latestActivity，跑步或其他運動）的整體評價，一到兩句' },
        points: { type: 'array', items: AI_POINT_SCHEMA, description: '3 到 5 點' },
      },
      required: ['verdict', 'points'],
      additionalProperties: false,
    },
    trend: {
      type: 'object',
      properties: {
        verdict: { type: 'string', description: '近 4 到 6 週的方向，一到兩句' },
        points: { type: 'array', items: AI_POINT_SCHEMA, description: '2 到 4 點' },
        actions: {
          type: 'array',
          description: '接下來 2–4 週最重要的 2–3 件事，照重要性排',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', description: '要做什麼，具體到次數、強度或時間，例如「每週 3 次輕鬆跑，心率壓在 145 以下」' },
              target: { type: 'string', description: '可以量的目標和期限，例如「1/10 前 Zone 2 配速從 7:40 進步到 7:25」' },
              check: { type: 'string', description: '怎麼看有沒有做到，一句' },
              chart: { type: 'string', enum: CHART_KEYS, description: '看哪張圖最清楚' },
            },
            required: ['action', 'target', 'check', 'chart'],
            additionalProperties: false,
          },
        },
      },
      required: ['verdict', 'points', 'actions'],
      additionalProperties: false,
    },
    recovery: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['good', 'normal', 'low'] },
        reason: { type: 'string', description: '依據今天的 HRV、睡眠、安靜心率，一到兩句' },
      },
      required: ['status', 'reason'],
      additionalProperties: false,
    },
    next: {
      type: 'object',
      properties: {
        when: { type: 'string', description: '例如「明天（12/18）」或「休息一天後」' },
        sport: { type: 'string', enum: ['跑步', '騎車', '游泳', '重訓', '走路健行', '其他', '休息'], description: '下次做什麼運動' },
        type: { type: 'string', description: '課表名稱，例如「Zone 2 輕鬆跑」「輕鬆騎 60 分」「上半身重訓」「休息」' },
        duration: { type: 'string', description: '時間或距離' },
        hrCap: { type: 'string', description: '心率上限與做法；休息就寫「不用看心率」' },
        structure: { type: 'array', items: { type: 'string' }, description: '分段步驟，2 到 5 步' },
        cadenceCue: { type: 'string', description: '技術重點：跑步寫步頻提示，騎車寫踏頻或姿勢，游泳寫划手，重訓寫動作重點；休息寫恢復建議' },
        why: { type: 'string', description: '為什麼這樣排，一到兩句' },
      },
      required: ['when', 'sport', 'type', 'duration', 'hrCap', 'structure', 'cadenceCue', 'why'],
      additionalProperties: false,
    },
    actionReview: {
      type: 'array',
      description: '逐項檢查 previousActions（上次給的行動）有沒有做到；沒有 previousActions 就給空陣列',
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', description: '上次的行動（照原文，可縮短）' },
          status: { type: 'string', enum: ['done', 'partial', 'missed', 'tooEarly'], description: 'done 做到、partial 差一點、missed 沒做到、tooEarly 才剛開始還看不出來' },
          evidence: { type: 'string', description: '根據的實際數字，一句；接下來要繼續、調整還是換掉' },
        },
        required: ['action', 'status', 'evidence'],
        additionalProperties: false,
      },
    },
    chartNotes: {
      type: 'array',
      description: '儀表板每張圖下面的一行解讀；有數據的圖都要寫，沒數據的跳過',
      items: {
        type: 'object',
        properties: {
          chart: { type: 'string', enum: CHART_KEYS },
          take: { type: 'string', description: '這張圖最近 4–8 週的趨勢代表什麼，引用數字，並點出關鍵的 1–2 次跑步或日子（日期）；一到兩句' },
          todo: { type: 'string', description: '所以要怎麼做，一句' },
          tone: { type: 'string', enum: ['good', 'watch', 'bad', 'neutral'] },
        },
        required: ['chart', 'take', 'todo', 'tone'],
        additionalProperties: false,
      },
    },
    week: {
      type: 'array',
      description: '從今天開始的 7 天安排，剛好 7 項',
      items: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'yyyy-mm-dd' },
          sport: { type: 'string', enum: ['跑步', '騎車', '游泳', '重訓', '走路健行', '其他', '休息'] },
          title: { type: 'string', description: '課表名稱，12 字內，例如「Zone 2 輕鬆跑」「長騎」「休息」' },
          duration: { type: 'string', description: '例如「45 分」「2 小時」；休息給空字串' },
          intensity: { type: 'string', enum: ['rest', 'easy', 'moderate', 'hard'] },
          note: { type: 'string', description: '一句話重點，25 字內' },
        },
        required: ['date', 'sport', 'title', 'duration', 'intensity', 'note'],
        additionalProperties: false,
      },
    },
    caution: { type: 'string', description: '需要注意的事；沒有就給空字串' },
  },
  required: ['summary', 'lastRun', 'trend', 'recovery', 'next', 'week', 'caution', 'actionReview', 'chartNotes'],
  additionalProperties: false,
};

function hasAiKey_() {
  return !!(PropertiesService.getScriptProperties().getProperty(AI_KEY_PROP) || '').trim();
}

/** 編輯器手動執行：測試 AI 教練（會產生一次建議並寫進試算表）。 */
function testCoach() {
  const a = generateAdvice_('手動');
  Logger.log(a ? a.summary : '沒有產生（看上方訊息）');
}

/** 儀表板「重新產生」按鈕。 */
function regenerateAdvice() {
  const ss = openSs_();
  const last = latestAdvice_(ss);
  if (last && last.createdMs && Date.now() - last.createdMs < AI_COOLDOWN_MS) {
    throw new Error('剛剛才產生過，請 2 分鐘後再試');
  }
  generateAdvice_('手動');
  return JSON.stringify(latestAdvice_(ss));
}

/**
 * 同步後呼叫，沒有金鑰就跳過。
 * morning（早上 6–7 點）：今天早上已經產生過（每日或立即同步）、且沒有新的訓練就不重複花錢。
 *   晚間觸發器在半夜產生的建議不算，因為那時還沒有昨晚的睡眠。
 * evening（晚上 23:59 左右）：只有出現新的訓練才產生，排明天和本週。
 */
function dailyCoach_(mode) {
  if (!hasAiKey_()) return;
  const ss = openSs_();
  const data = loadData_(ss);
  const act = latestActivity_(data);
  const last = latestAdvice_(ss);
  const today = today_();
  const sameBasis = !!(last && act && last.basis === runBasis_(act));
  if (mode === 'evening') {
    if (!act || sameBasis) return;
    generateAdvice_('晚間');
    return;
  }
  const morningDone = last && last.created.slice(0, 10) === today && (last.trigger === '每日' || last.trigger === '立即同步');
  if (morningDone && sameBasis) return;
  generateAdvice_('每日');
}

/** 呼叫 Claude；暫時忙碌會重試，錯誤訊息不含金鑰。回傳 { json, text }（text 是第一個文字區塊）。 */
function callClaude_(key, body) {
  let resp, code, text;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) Utilities.sleep(attempt * 8000);
    try {
      resp = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
        method: 'post',
        contentType: 'application/json',
        headers: {
          'x-api-key': key,
          'anthropic-version': '2026-10-21',
          'anthropic-beta': 'server-side-fallback-2026-07-01',
        },
        payload: JSON.stringify(body),
        muteHttpExceptions: true,
      });
    } catch (e) {
      const m = redact_(e && e.message, [key]);
      if (/time ?out|timed out|逾時/i.test(m)) { const t = new Error('Claude 回應太久（逾時）：' + m); t.timeout = true; throw t; }
      if (attempt === 2) throw new Error('連不到 Claude：' + m);
      continue;
    }
    code = resp.getResponseCode();
    text = resp.getContentText();
    if (code === 429 || code === 529 || code >= 500) continue; // 暫時忙碌，等一下再試
    break;
  }
  if (code !== 200) {
    let msg = '';
    try { msg = JSON.parse(text).error.message; } catch (e) { msg = String(text).slice(0, 200); }
    const hint = code === 401 ? '（金鑰錯誤或已失效）' : code === 400 && /credit/i.test(msg) ? '（帳戶額度不足，到 Console 的 Billing 加值）' : '';
    throw new Error('Claude 回傳 HTTP ' + code + hint + '：' + redact_(msg, [key]));
  }
  const json = JSON.parse(text);
  if (json.stop_reason === 'refusal') throw new Error('Claude 這次沒有回答（安全機制擋下），請換個說法再試');
  if (json.stop_reason === 'max_tokens') throw new Error('回答太長被截斷，請再試一次');
  const block = (json.content || []).filter(function (b) { return b.type === 'text'; })[0];
  if (!block) throw new Error('Claude 的回應裡沒有文字內容');
  return { json: json, text: block.text };
}

function aiKey_() {
  const key = (PropertiesService.getScriptProperties().getProperty(AI_KEY_PROP) || '').trim();
  if (!key) throw new Error('還沒設定 AI 金鑰：到「專案設定 → 指令碼屬性」新增 ' + AI_KEY_PROP);
  return key;
}

/** 試算表會把時間文字自動轉成日期：兩種都讀成 'yyyy-MM-dd HH:mm' 和毫秒。 */
function cellTime_(v) {
  if (Object.prototype.toString.call(v) === '[object Date]') return { text: Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm'), ms: v.getTime() };
  const t = String(v == null ? '' : v);
  return { text: t, ms: localToMs_(t) };
}

/** 'yyyy-MM-dd HH:mm'（設定時區 TZ 的當地時間）→ 毫秒；不寫死時區，夏令時間也對。 */
function localToMs_(t) {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(String(t).trim());
  if (!m) return null;
  const guess = Date.parse(m[1] + 'T' + m[2] + ':00Z');
  if (isNaN(guess)) return null;
  const offAt = function (ms) {
    return Date.parse(Utilities.formatDate(new Date(ms), TZ, 'yyyy-MM-dd HH:mm:ss').replace(' ', 'T') + 'Z') - ms;
  };
  let ms = guess - offAt(guess);
  ms = guess - offAt(ms); // 第二次用換算後的時間再算一次時差，跨夏令時間也準
  return ms;
}

function runBasis_(run) { return run ? run.date + ' ' + (run.id || '') : ''; }

/** 最近一次訓練（跑步或其他運動）；kind 是「跑步」或其他運動的類別。 */
function latestActivity_(data) {
  const all = data.runs.map(function (r) { return Object.assign({ kind: '跑步' }, r); })
    .concat((data.others || []).map(function (o) { return Object.assign({ kind: o.group || '其他' }, o); }));
  all.sort(function (a, b) { return (a.date + ' ' + (a.time || '')).localeCompare(b.date + ' ' + (b.time || '')); });
  return all.length ? all[all.length - 1] : null;
}

/** 同一次執行裡同步已經花掉的時間：超過 2.5 分鐘改用 low；超過 4.5 分鐘就不產生（會被 6 分鐘上限切斷）。 */
function adviceEffort_() {
  const used = RUN_STARTED_MS ? Date.now() - RUN_STARTED_MS : 0;
  if (used > 4.5 * 60 * 1000) throw new Error('這輪同步花太久，建議留到下一輪再產生');
  return used > 2.5 * 60 * 1000 ? 'low' : ADVICE_EFFORT;
}

function generateAdvice_(trigger) {
  const key = aiKey_();
  const ss = openSs_();
  const data = loadData_(ss);
  if (!data.runs.length && !(data.others || []).length) throw new Error('試算表裡還沒有運動紀錄');
  const input = coachInput_(data, today_());
  input.coachNotes = activeNotes_(ss).map(function (n) { return { id: n.id, since: n.created.slice(0, 10), text: n.text }; });
  input.recentChat = chatForCoach_(ss, CHAT_HISTORY, 14).map(function (m) { return { at: m.at, who: m.role, text: m.text }; });
  input.planReview = planReview_(ss, data, today_());
  input.previousActions = previousActions_(ss, today_());
  // 圖表解讀一週寫一次：7 天內寫過就沿用，這次不請 Claude 寫，省輸出 tokens
  const prevNotes = latestChartNotes_(ss);
  const reuseNotes = !!prevNotes && daysBetween_(prevNotes.on, today_()) < CHART_NOTES_DAYS;
  let schema = AI_SCHEMA;
  if (reuseNotes) {
    schema = JSON.parse(JSON.stringify(AI_SCHEMA));
    delete schema.properties.chartNotes;
    schema.required = schema.required.filter(function (k) { return k !== 'chartNotes'; });
  }
  const run = latestActivity_(data);
  const ask = trigger === '對話重排'
    ? '我剛在對話裡告訴你最近的狀況和感覺（recentChat 最後幾則），請以這些為重點，重新排從今天開始 7 天的安排和下一次訓練；也要一起解讀最近一次訓練和趨勢。'
    : '請解讀最近一次訓練和近期趨勢（所有運動），對照 planReview 看這幾天有沒有照計畫，判斷今天的恢復狀況，排下一次訓練和從今天開始 7 天的安排。';

  const body = {
    model: AI_MODEL,
    max_tokens: 32000,
    system: AI_SYSTEM,
    output_config: { effort: adviceEffort_(), format: { type: 'json_schema', schema: schema } },
    fallbacks: 'default',
    messages: [{
      role: 'user',
      content: '以下是我的 Garmin 數據（JSON）。' + ask + (reuseNotes ? '' : '這次也要寫每張圖的 chartNotes（一週一次）。') + '\n\n' +
        JSON.stringify(input),
    }],
  };

  let res;
  try {
    res = callClaude_(key, body);
  } catch (err) {
    if (!err.timeout || body.output_config.effort === 'low') throw err;
    body.output_config.effort = 'low'; // 想太久被 Apps Script 切斷：改用 low 再試一次
    res = callClaude_(key, body);
  }
  const json = res.json;
  const advice = JSON.parse(res.text);
  if (reuseNotes) { advice.chartNotes = prevNotes.notes; advice.chartNotesOn = prevNotes.on; }
  else advice.chartNotesOn = today_();

  const usage = json.usage || {};
  upsertAdvice_(ss, {
    '產生時間': Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'),
    '依據跑步': runBasis_(run),
    '觸發': trigger,
    '模型': json.model || AI_MODEL,
    '輸入tokens': usage.input_tokens,
    '輸出tokens': usage.output_tokens,
    '內容JSON': fitCell_(advice),
  });
  return advice;
}

/** 整理給 Claude 的數據：只挑解讀需要的欄位，控制長度。 */
function coachInput_(data, today) {
  const runs = data.runs, daily = data.daily, weekly = data.weekly;
  const last = runs[runs.length - 1];
  const since = addDays_(today, -27);
  const act = latestActivity_(data);
  const trimOther = function (o) {
    return { date: o.date, time: o.time, type: o.type, group: o.group, min: o.min, km: o.km, hr: o.hr, maxHr: o.maxHr,
      zonesMin: o.zones, load: o.load, trainingEffect: o.te, feel: o.feel, rpe: o.rpe };
  };
  const trimRun = function (r) {
    return { date: r.date, km: r.km, min: r.min, pace: r.pace, hr: r.hr, maxHr: r.maxHr, climb: r.climb,
      cadGarmin: r.cadGarmin, cadRun: r.cadRun, walkMin: r.walkMin, z23Pct: r.z23Pct, hiPct: r.hiPct,
      z2Pace: r.z2Pace, z3Pace: r.z3Pace, ef: r.ef, decoupling: r.decoupling, trainingEffect: r.te, load: r.load,
      feel: r.feel, rpe: r.rpe, gctMs: r.gct, vertOscCm: r.vo, strideM: r.stride, vertRatioPct: r.vr };
  };
  // 最近半年各距離最快的兩次（不一定是全力跑，教練看心率、rpe 判斷），讓教練估目前能力
  const half = addDays_(today, -182);
  const BANDS = [[3, 6, '5K 左右'], [6, 9, '8K 左右'], [9, 13, '10K 左右'], [13, 18, '15K 左右'], [18, 25, '半馬左右'], [25, 60, '25K 以上']];
  const bestEfforts = [];
  BANDS.forEach(function (b) {
    const rs = runs.filter(function (r) { return r.date >= half && r.km >= b[0] && r.km < b[1] && r.min > 0; })
      .map(function (r) { return { r: r, spk: r.min * 60 / r.km }; })
      .sort(function (x, y) { return x.spk - y.spk; }).slice(0, 2);
    rs.forEach(function (x) {
      const r = x.r;
      bestEfforts.push({ band: b[2], date: r.date, km: r.km, min: r.min, pace: r.pace, hr: r.hr, maxHr: r.maxHr,
        hiPct: r.hiPct, walkMin: r.walkMin, climb: r.climb, feel: r.feel, rpe: r.rpe });
    });
  });
  const vo2 = daily.filter(function (d) { return d.vo2 != null; });
  const vo2Then = vo2.filter(function (d) { return d.date <= addDays_(today, -90); }).pop();
  return {
    today: today,
    goals: goalsForCoach_(data.goals || {}, today),
    units: { km: '公里', min: '分鐘（含走路）', pace: '分:秒/公里', hr: 'bpm', cad: '每分鐘步數',
      z23Pct: 'Zone 2–3 時間比例 %', hiPct: '高於 Zone 3（Zone 4–5）時間比例 %', z2Pace: '心率在 Zone 2 時的配速', z3Pace: '心率在 Zone 3 時的配速',
      zonesMin: 'Zone 1–5 各幾分鐘（bpm 範圍見 settings.zones）', load: 'Garmin 訓練負荷', trainingEffect: 'Garmin 有氧訓練效果 0–5',
      feel: '跑完在手錶上填的感覺（很差～很好），null 是沒填', rpe: '跑完填的費力程度 1–10，null 是沒填',
      gctMs: 'Garmin 跑步動態：平均觸地時間 ms', vertOscCm: '垂直振幅 cm', strideM: '平均步幅 m', vertRatioPct: '移動參數比 %（垂直振幅 ÷ 步幅）；這四項 null 代表手錶沒有記錄' },
    settings: data.settings,
    latestActivity: act ? Object.assign({ kind: act.kind, daysAgo: daysBetween_(act.date, today) },
      act.kind === '跑步' ? Object.assign(trimRun(act), { zonesMin: act.zones }) : trimOther(act)) : null,
    latestRun: last ? Object.assign(trimRun(last), { zonesMin: last.zones, daysAgo: daysBetween_(last.date, today) }) : null,
    runsLast28Days: runs.filter(function (r) { return r.date >= since && r !== last; }).map(trimRun),
    otherActivitiesLast28Days: (data.others || []).filter(function (o) { return o.date >= since; }).map(trimOther),
    weeklyLast8: weekly.slice(-8),
    bestEffortsLast6Months: bestEfforts,
    recoveryLast14Days: daily.slice(-14).map(function (d) {
      return { date: d.date, sleepH: d.sleep, sleepScore: d.sleepScore, rhr: d.rhr, rhr7: d.rhr7,
        hrv: d.hrv, hrvBaseline: [d.hrvLo, d.hrvHi], hrvStatus: d.hrvStatus, bodyBatteryMax: d.bbMax, stress: d.stress,
        garminReadiness: d.ready };
    }),
    vo2max: { latest: vo2.length ? { date: vo2[vo2.length - 1].date, value: vo2[vo2.length - 1].vo2 } : null,
      about90DaysAgo: vo2Then ? { date: vo2Then.date, value: vo2Then.vo2 } : null },
  };
}

/**
 * 過去 7 天到今天：每一天當時排的課（取那天或之前最後一份有排到那天的建議）和實際做了什麼。
 * 讓教練知道哪堂課漏掉、哪天多練了。
 */
function planReview_(ss, data, today) {
  const sh = ss.getSheetByName(AI_SHEET);
  const n = sh ? Math.min(60, sh.getLastRow() - 1) : 0;
  const rows = n > 0 ? sh.getRange(sh.getLastRow() - n + 1, 1, n, AI_COLS.length).getValues() : [];
  const advs = rows.map(function (r) {
    let c = null;
    try { c = JSON.parse(r[6]); } catch (e) { return null; }
    return c && Array.isArray(c.week) ? { day: cellTime_(r[0]).text.slice(0, 10), week: c.week } : null;
  }).filter(Boolean);
  const out = [];
  for (let k = 7; k >= 0; k--) {
    const d = addDays_(today, -k);
    let planned = null;
    for (let i = advs.length - 1; i >= 0 && !planned; i--) {
      if (advs[i].day > d) continue;
      const it = advs[i].week.filter(function (w) { return w.date === d; })[0];
      if (it) planned = { sport: it.sport, title: it.title, duration: it.duration, intensity: it.intensity, plannedOn: advs[i].day };
    }
    const done = data.runs.filter(function (r) { return r.date === d; }).map(function (r) {
      return { sport: '跑步', km: r.km, min: r.min, hr: r.hr, hiPct: r.hiPct, load: r.load, feel: r.feel, rpe: r.rpe };
    }).concat((data.others || []).filter(function (o) { return o.date === d; }).map(function (o) {
      return { sport: o.group || '其他', type: o.type, min: o.min, km: o.km, hr: o.hr, load: o.load, feel: o.feel, rpe: o.rpe };
    }));
    if (!planned && !done.length) continue;
    out.push({ date: d, isToday: d === today, planned: planned, done: done });
  }
  return out;
}

/** 上一份（今天以前）有行動清單的建議：讓教練檢查做到沒有。沒有就回 null。 */
function previousActions_(ss, today) {
  const sh = ss.getSheetByName(AI_SHEET);
  const n = sh ? Math.min(60, sh.getLastRow() - 1) : 0;
  if (n <= 0) return null;
  const rows = sh.getRange(sh.getLastRow() - n + 1, 1, n, AI_COLS.length).getValues();
  for (let i = rows.length - 1; i >= 0; i--) {
    const day = cellTime_(rows[i][0]).text.slice(0, 10);
    if (day >= today) continue;
    let c = null;
    try { c = JSON.parse(rows[i][6]); } catch (e) { continue; }
    const acts = c && c.trend && c.trend.actions;
    if (Array.isArray(acts) && acts.length) return { setOn: day, daysAgo: daysBetween_(day, today), actions: acts };
  }
  return null;
}

const CHART_NOTES_DAYS = 7;
/** 最近一次寫的圖表解讀和寫的日期（沿用過的以原本那天為準）；沒有就回 null。 */
function latestChartNotes_(ss) {
  const sh = ss.getSheetByName(AI_SHEET);
  const n = sh ? Math.min(60, sh.getLastRow() - 1) : 0;
  if (n <= 0) return null;
  const rows = sh.getRange(sh.getLastRow() - n + 1, 1, n, AI_COLS.length).getValues();
  for (let i = rows.length - 1; i >= 0; i--) {
    let c = null;
    try { c = JSON.parse(rows[i][6]); } catch (e) { continue; }
    if (!c || !Array.isArray(c.chartNotes) || !c.chartNotes.length) continue;
    const day = cellTime_(rows[i][0]).text.slice(0, 10);
    // 舊版沒記日期的解讀當成過期，下次就照新規則重寫
    const on = !c.chartNotesOn ? '2000-01-01' : (c.chartNotesOn < day ? c.chartNotesOn : day);
    return { on: on, notes: c.chartNotes };
  }
  return null;
}

/** 問教練裡的「依剛剛說的重排本週」：用最近的對話重新產生建議和本週安排。 */
function replanFromChat() {
  const ss = openSs_();
  if (!recentChat_(ss, 2, 1).length) throw new Error('今天還沒跟教練說過話：先說說你的狀況或感覺，再按重排');
  const last = latestAdvice_(ss);
  if (last && last.createdMs && Date.now() - last.createdMs < AI_COOLDOWN_MS) {
    throw new Error('建議剛剛才產生過，請 2 分鐘後再試');
  }
  generateAdvice_('對話重排');
  return JSON.stringify(latestAdvice_(ss));
}

// Google 試算表一格最多 50,000 字；建議太長時把過長的文字逐步截短，保證存得進去、讀得回來。
const CELL_MAX = 45000;
function fitCell_(obj) {
  let s = JSON.stringify(obj);
  const caps = [3000, 1500, 800, 400, 200];
  for (let i = 0; s.length > CELL_MAX && i < caps.length; i++) s = JSON.stringify(capStrings_(obj, caps[i]));
  if (s.length > CELL_MAX) throw new Error('建議內容太長，存不進試算表（' + s.length + ' 字），下一輪會再產生');
  return s;
}
function capStrings_(v, max) {
  if (typeof v === 'string') return v.length > max ? v.slice(0, max - 1) + '…' : v;
  if (Array.isArray(v)) return v.map(function (x) { return capStrings_(x, max); });
  if (v && typeof v === 'object') {
    const o = {};
    Object.keys(v).forEach(function (k) { o[k] = capStrings_(v[k], max); });
    return o;
  }
  return v;
}

function upsertAdvice_(ss, row) {
  const sh = ensureSheet_(ss, AI_SHEET, AI_COLS);
  sh.appendRow(AI_COLS.map(function (c) { return row[c[0]] == null ? '' : row[c[0]]; }));
}

/** 最新一筆建議；沒有就回 null。 */
function latestAdvice_(ss) {
  const sh = ss.getSheetByName(AI_SHEET);
  if (!sh || sh.getLastRow() < 2) return null;
  const r = sh.getRange(sh.getLastRow(), 1, 1, AI_COLS.length).getValues()[0];
  let content = null;
  try { content = JSON.parse(r[6]); } catch (e) { return null; }
  const t = cellTime_(r[0]);
  return { created: t.text, createdMs: t.ms, basis: String(r[1]), trigger: String(r[2]), model: String(r[3]), content: content };
}

// ---------------- 問教練（對話）與教練筆記（長期記憶） ----------------
// 對話存在「教練對話」分頁；教練從對話裡記下的長期事實存在「教練筆記」分頁。
// 兩個分頁都在你自己的試算表裡，可以直接改或刪；問問題時才把相關內容送給 Claude。

const CHAT_SHEET = '教練對話';
const CHAT_COLS = [
  ['時間', 'yyyy-MM-dd HH:mm', true],
  ['角色', '你／教練', false],
  ['內容', '', false],
  ['輸入tokens', '', false],
  ['輸出tokens', '', false],
];
const NOTES_SHEET = '教練筆記';
const NOTE_COLS = [
  ['編號', '', false],
  ['建立時間', 'yyyy-MM-dd HH:mm', true],
  ['內容', '教練記住的事；可以直接改', false],
  ['狀態', '有效／已結束／已刪除', false],
  ['更新時間', '', true],
];
const CHAT_MAX_CHARS = 600;
const CHAT_HISTORY = 30;     // 給教練看的對話：今天的全部，再往回補到總共這麼多則
const CHAT_TODAY_MAX = 80;   // 今天聊非常多時的安全上限

const CHAT_RULES = [
  '',
  '現在是對話模式：他在儀表板上直接問你問題，可以問任何運動。',
  '- 像教練傳訊息：先直接回答，再給理由。通常 80–250 字；需要列步驟時用短條列（「- 」開頭）。不要用 Markdown 標題或粗體。',
  '- 回答要根據下面的數據、今天的建議和教練筆記；引用實際數字。數據裡沒有的就說不知道，不要猜。',
  '- 跑者提到疼痛、不舒服、受傷：先建議停練或降量，持續或嚴重就去看醫生；不要做診斷。',
  '- remember：只記之後排課表用得到、會持續一段時間的事（傷痛、目標賽事與日期、每週可練時間、場地限制、偏好）。一般閒聊、一次性的問題不要記。和既有筆記重複就不要記。不要記姓名、地址、電話等個人身分資料。每條 40 字內，寫上日期。',
  '- 跑者附上照片（通常是跑鞋鞋底或鞋跟）：先說看到的磨損位置和左右差異，再對照 data 裡的步頻、跑步動態和配速，說明可能代表的跑姿（例如腳跟外側磨多＋步頻低＋步幅大＝跨步太遠），給 2–3 個具體的跑姿調整和練法。最後建議適合的鞋款類型（中性／穩定、緩衝多寡、鞋跟和前掌高低差），可以舉一兩個常見系列當例子，但要說明型號和價格會變，要去店裡試穿。要說清楚磨損只是間接證據，有疼痛就找物理治療師。看不清楚或不是鞋子就直說，請他重拍（鞋底朝上、光線充足、兩隻並排）。',
  '- 看完鞋底的重點（磨損位置和建議方向，30 字內，寫日期）可以記進 remember，之後排課表會用到。',
  '- resolved：跑者說某條筆記已經不成立（例如膝蓋好了、比賽結束），填那條筆記的 id。',
].join('\n');

const CHAT_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string', description: '給跑者的回答' },
    remember: { type: 'array', items: { type: 'string' }, description: '要新記住的長期事實，通常 0 條，最多 3 條' },
    resolved: { type: 'array', items: { type: 'integer' }, description: '已經不成立的筆記 id' },
  },
  required: ['reply', 'remember', 'resolved'],
  additionalProperties: false,
};

const CHAT_MAX_IMAGES = 3;
const CHAT_IMAGE_MAX_CHARS = 3000000; // base64 約 2.2 MB；儀表板會先縮小到長邊 1280 像素

/**
 * 儀表板「問教練」：回傳最新的對話與筆記（JSON 字串）。
 * imagesJson（選填）：[{ type: 'image/jpeg', data: base64 }]，例如跑鞋鞋底照片。照片只送給 Claude 看，不存進試算表。
 */
function askCoach(question, imagesJson) {
  const images = parseChatImages_(imagesJson);
  let q = String(question == null ? '' : question).trim();
  if (!q && images.length) q = '幫我看鞋底磨損：跑姿哪裡要改、適合什麼樣的鞋？';
  if (!q) throw new Error('請先輸入問題');
  if (q.length > CHAT_MAX_CHARS) throw new Error('問題太長了，請縮短到 ' + CHAT_MAX_CHARS + ' 字以內');
  const key = aiKey_();
  const ss = openSs_();
  const today = today_();

  const data = loadData_(ss);
  const notes = activeNotes_(ss);
  const advice = latestAdvice_(ss);
  const context = {
    data: (data.runs.length || (data.others || []).length) ? coachInput_(data, today) : { today: today, note: '還沒有運動紀錄', goals: goalsForCoach_(data.goals || {}, today) },
    todaysAdvice: advice ? { created: advice.created, summary: advice.content.summary, recovery: advice.content.recovery, next: advice.content.next } : null,
    coachNotes: notes.map(function (n) { return { id: n.id, since: n.created.slice(0, 10), text: n.text }; }),
  };

  // 最近的對話接在前面；第一則一定要是跑者說的
  const history = chatForCoach_(ss, CHAT_HISTORY, 30);
  while (history.length && history[0].role !== '你') history.shift();
  const messages = history.map(function (m) { return { role: m.role === '你' ? 'user' : 'assistant', content: m.text }; });
  messages.push({ role: 'user', content: images.length
    ? images.map(function (im) { return { type: 'image', source: { type: 'base64', media_type: im.type, data: im.data } }; })
        .concat([{ type: 'text', text: q }])
    : q });

  const res = callClaude_(key, {
    model: AI_MODEL,
    max_tokens: 8000,
    system: AI_SYSTEM + '\n' + CHAT_RULES + '\n\n目前的數據、今天的建議和教練筆記（JSON）：\n' + JSON.stringify(context),
    output_config: { effort: 'low', format: { type: 'json_schema', schema: CHAT_SCHEMA } },
    fallbacks: 'default',
    messages: messages,
  });
  const out = JSON.parse(res.text);
  const usage = res.json.usage || {};
  const now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
  const sh = ensureSheet_(ss, CHAT_SHEET, CHAT_COLS);
  sh.appendRow([now, '你', q + (images.length ? '（附 ' + images.length + ' 張照片）' : ''), '', '']);
  sh.appendRow([now, '教練', String(out.reply || ''), usage.input_tokens || '', usage.output_tokens || '']);

  (out.resolved || []).forEach(function (id) { setNoteStatus_(ss, id, '已結束'); });
  (out.remember || []).slice(0, 3).forEach(function (t) { addNote_(ss, t); });
  return JSON.stringify({ chat: recentChat_(ss, 40, 3650), notes: activeNotes_(ss) });
}

function parseChatImages_(imagesJson) {
  if (imagesJson == null || imagesJson === '') return [];
  let arr;
  try { arr = typeof imagesJson === 'string' ? JSON.parse(imagesJson) : imagesJson; } catch (e) { throw new Error('照片格式不對，請重新選擇'); }
  if (!Array.isArray(arr)) throw new Error('照片格式不對，請重新選擇');
  if (arr.length > CHAT_MAX_IMAGES) throw new Error('一次最多 ' + CHAT_MAX_IMAGES + ' 張照片');
  return arr.map(function (im) {
    const type = String(im && im.type || '');
    const data = String(im && im.data || '').replace(/^data:[^,]*,/, '');
    if (['image/jpeg', 'image/png', 'image/webp'].indexOf(type) < 0) throw new Error('只能傳 JPG、PNG 或 WebP 照片');
    if (!data || data.length > CHAT_IMAGE_MAX_CHARS || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new Error('照片太大或讀不到，請換一張');
    return { type: type, data: data };
  });
}

/** 儀表板刪掉一條筆記（標成已刪除，試算表裡還看得到）。 */
function forgetNote(id) {
  setNoteStatus_(openSs_(), id, '已刪除');
  return JSON.stringify(activeNotes_(openSs_()));
}

// 只讀最後這麼多列：對話再多，讀取時間也固定（教練最多看 30 天內的對話，500 列很夠）
const CHAT_READ_ROWS = 500;
function readChat_(ss) {
  const sh = ss.getSheetByName(CHAT_SHEET);
  if (!sh || sh.getLastRow() < 2) return [];
  const n = Math.min(CHAT_READ_ROWS, sh.getLastRow() - 1);
  return sh.getRange(sh.getLastRow() - n + 1, 1, n, 3).getValues()
    .filter(function (r) { return r[2] !== '' && r[2] != null; })
    .map(function (r) { const t = cellTime_(r[0]); return { at: t.text, ms: t.ms, role: String(r[1]), text: String(r[2]) }; });
}

/**
 * 給教練看的對話：今天說的全部帶上（最多 CHAT_TODAY_MAX 則），
 * 再從 days 天內較早的對話往回補，總共到 n 則為止。
 */
function chatForCoach_(ss, n, days) {
  const today = today_();
  const since = Date.now() - days * 864e5;
  const all = readChat_(ss).filter(function (m) { return m.ms == null || m.ms >= since; });
  const isToday = function (m) { return String(m.at).slice(0, 10) === today; };
  const todays = all.filter(isToday).slice(-CHAT_TODAY_MAX);
  const earlier = all.filter(function (m) { return !isToday(m); });
  const k = Math.max(0, n - todays.length);
  return (k ? earlier.slice(-k) : []).concat(todays)
    .map(function (m) { return { at: m.at, role: m.role, text: m.text }; });
}

/** 最近 n 則、days 天內的對話。 */
function recentChat_(ss, n, days) {
  const since = Date.now() - days * 864e5;
  return readChat_(ss).filter(function (m) { return m.ms == null || m.ms >= since; }).slice(-n)
    .map(function (m) { return { at: m.at, role: m.role, text: m.text }; });
}

function readNotes_(ss) {
  const sh = ss.getSheetByName(NOTES_SHEET);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().map(function (r, i) {
    return { row: i + 2, id: Number(r[0]), created: cellTime_(r[1]).text, text: String(r[2]).trim(), status: String(r[3] || '有效') };
  }).filter(function (n) { return n.text; });
}

function activeNotes_(ss) {
  return readNotes_(ss).filter(function (n) { return n.status === '有效'; })
    .map(function (n) { return { id: n.id, created: n.created, text: n.text }; });
}

function addNote_(ss, text) {
  const t = String(text || '').trim().slice(0, 120);
  if (!t) return;
  const all = readNotes_(ss);
  if (all.some(function (n) { return n.status === '有效' && n.text === t; })) return;
  const id = all.reduce(function (m, n) { return Math.max(m, n.id || 0); }, 0) + 1;
  const now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
  ensureSheet_(ss, NOTES_SHEET, NOTE_COLS).appendRow([id, now, t, '有效', now]);
}

function setNoteStatus_(ss, id, status) {
  const n = readNotes_(ss).filter(function (x) { return x.id === Number(id); })[0];
  if (!n) return;
  const sh = ss.getSheetByName(NOTES_SHEET);
  sh.getRange(n.row, 4, 1, 2).setValues([[status, Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm')]]);
}
