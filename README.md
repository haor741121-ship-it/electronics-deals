# ⚡ 便宜電子產品追蹤看板（GitHub Pages + Actions 雲端通用版）

完全免費、免裝任何本機軟體，**手機與公司電腦直接用瀏覽器就能看**，並於**每日 07:35、11:35 與 19:35（台灣時間）**由 GitHub Actions 在雲端自動抓價更新！

---

## 🚀 三分鐘部署步驟（全程只需瀏覽器，不需安裝 Git）

### 第 1 步：建立 GitHub Repo 並上傳檔案
1. 登入 [GitHub](https://github.com) → 點右上角 **+** → **New repository**。
2. 取一個名字（例如 `electronics-deals`），選擇 **Public**（免費版 GitHub Pages 需為公開），按 **Create repository**。
3. 在新建立的頁面點 **uploading an existing file**。
4. 把 `electronics-deals-github` 資料夾內的**所有檔案與資料夾**（包含 `index.html`、`style.css`、`app.js`、`data/`、`scripts/`、`.github/`）直接拖曳上傳，最後按 **Commit changes**。
   > 💡 如果瀏覽器拖曳沒帶到 `.github` 隱藏資料夾，可在 Repo 裡點 **Add file → Create new file**，檔名直接輸入 `.github/workflows/update-deals.yml`，再把本機該檔案內容貼上並 Commit 即可。

### 第 2 步：開啟 GitHub Pages（取得手機＋電腦固定網址）
1. 在 Repo 上方點 **Settings** → 左側選 **Pages**。
2. **Build and deployment → Source** 選 **Deploy from a branch**。
3. Branch 選 **main**、資料夾選 **`/ (root)`**，按 **Save**。
4. 等約 1 分鐘重新整理，就會看到你的專屬網址：`https://你的帳號.github.io/electronics-deals/`（手機與公司電腦皆可直接開啟！）。

### 第 3 步：啟用網頁直接「新增／刪除型號」與「立即雲端更新」
1. 前往 GitHub 右上角頭像 → **Settings** → 最下方 **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**。
2. **Repository access** 選 **Only select repositories** → 選剛剛建立的 `electronics-deals`。
3. **Permissions → Repository permissions** 只勾選這兩項為 **Read and write**：
   - `Contents`
   - `Actions`
4. 產生後複製 Token，打開你的看板網址，點右上角 **「⚙️ GitHub 同步設定」** 貼上並儲存。
5. 之後不管在**手機還是公司電腦**，都可以直接在網頁上新增／刪除想追蹤的型號，按 **「🔄 立即雲端更新」** 就會馬上叫 GitHub Actions 抓最新價格；平常每天 **07:35、11:35 與 19:35** 也會自動更新！
