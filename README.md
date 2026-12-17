# 我的跑步教練：先看這份

這是一個 Claude skill。裝進 Claude 之後，跟 Claude 說「幫我建立 Garmin 跑步教練」，它會一步一步帶你在**你自己的** Google 帳號裡建好：

- 每天早上和晚上自動把 Garmin 的運動和身體數據整理進一份 Google 試算表
- 一個只有你自己看得到的網頁儀表板：AI 教練的今日建議、本週 7 天安排、數據解讀、問教練、我的目標、圖表
- 拍跑鞋鞋底給教練看：配合跑步動態，建議跑姿哪裡要改、適合什麼類型的鞋
- 趨勢不只給數字：列出接下來 2–4 週要做的 2–3 件事（目標、怎麼檢查），下次回頭檢查做到沒有；每張圖下面都有一行教練解讀（每週更新，點出是哪幾次跑步造成的）

![系統架構圖](架構圖.svg)

## 開始前，先準備好這些

| 要準備的 | 一定要嗎 | 去哪裡拿 | 注意 |
| --- | --- | --- | --- |
| Google 帳號 | 一定要 | 你平常用的就可以 | 試算表和程式都會建在這個帳號裡 |
| Garmin 手錶＋Garmin Connect 帳號 | 一定要 | — | 手錶要有同步到 Garmin Connect |
| **Garmin 個人 API 金鑰**（Garmin Personal API） | 一定要 | Garmin Connect 網頁版建立，說明：<https://developer.garmin.com/gc-developer-program/personal/personal-api/> | 效期建議選 1 年，**記下到期日** |
| **Claude API 金鑰**（Anthropic API key） | 要 AI 教練才需要 | <https://console.anthropic.com> → API Keys | 帳號要先儲值。實測每次產生建議約 0.17 美元；每天早上一次、有新訓練的晚上再一次，加上偶爾問問題，一個月約 5–10 美元，實際看用量。想省錢可把 `Coach.gs` 的 `ADVICE_EFFORT` 改成 `'low'`，大約省一半。這和 Claude.ai 的訂閱是分開的 |
| 電腦 | 建議 | — | 安裝時用電腦比較順，裝好之後手機就能看儀表板 |
| Node.js | 只有用 Claude Code 或桌面版的 Code 讓 Claude 幫你上傳時才需要 | <https://nodejs.org>（LTS 版） | 只有聊天視窗的話不用，改成自己複製貼上程式碼 |
| Git | 只有用 `git clone` 安裝 skill 時才需要 | <https://git-scm.com> | 用 zip 安裝就不用 |

## 最重要的三件事

1. **金鑰只貼在一個地方**：Apps Script 的「專案設定 → 指令碼屬性」。不要貼給 Claude、不要貼在聊天室、不要貼給分享這個 skill 給你的朋友。
2. **每個人建自己的一份**。不要跟別人共用腳本或試算表，也不要把編輯權限分享出去。
3. 送給 Claude 的只有訓練和身體數據、你的目標和對話，不含金鑰、姓名或信箱。

## 怎麼安裝這個 skill

- **claude.ai 或 Claude 桌面版的聊天**：到右邊的 [Releases](https://github.com/Curtis706/garmin-coach-setup/releases/latest) 下載 `garmin-coach-setup.zip`，在設定裡的 Skills（技能）上傳這個 zip。
- **Claude Code 或桌面版的 Code**：

  Mac／Linux：

  ```
  git clone https://github.com/Curtis706/garmin-coach-setup.git ~/.claude/skills/garmin-coach-setup
  ```

  Windows（PowerShell）：

  ```
  git clone https://github.com/Curtis706/garmin-coach-setup.git "$HOME\.claude\skills\garmin-coach-setup"
  ```

  之後有新版，進那個資料夾執行 `git pull` 就會更新。

裝好後跟 Claude 說：「幫我建立 Garmin 跑步教練」。

不在台灣的話，一開始就告訴 Claude 你在哪個時區，程式預設是台灣時間。

已經建好教練、想換成新版程式：把新的 `code/` 裡的檔案照 SKILL.md 的步驟重新上傳到你自己的 Apps Script 專案就好，試算表和資料都不會動。

## 裡面有什麼

| 檔案 | 用途 |
| --- | --- |
| `SKILL.md` | 給 Claude 看的安裝流程 |
| `README.md` | 這份說明 |
| `架構圖.svg` | 系統架構圖 |
| `code/Main.gs` | 每天同步：用金鑰向 Garmin 換 token、抓資料、補抓、寫試算表、失敗寄信 |
| `code/Logic.gs` | 計算跑步指標：Zone 2／3 配速、步頻、有氧脫鉤、EF |
| `code/Coach.gs` | AI 教練：今日建議、本週安排、問教練、教練筆記 |
| `code/Goals.gs` | 我的目標 |
| `code/Web.gs`、`code/Dashboard.html` | 網頁儀表板 |
| `code/appsscript.json` | Apps Script 設定（時區、權限、儀表板只有自己能看） |

## 授權

[MIT](LICENSE)：可以自由使用、修改和分享，轉發時保留原本的版權聲明。程式按現狀提供，不附任何保證；AI 教練的建議僅供參考，不是醫療建議。
