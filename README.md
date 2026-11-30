# 旅遊行程規劃器

選擇國家、目的地城市、日期、人數與偏好，網頁會依季節、天氣、景點位置，以及餐廳和住宿的位置，自動排出每日行程。整個網站是純靜態檔案，只用免費、不需註冊或 API key 的資料來源。

## 功能

- 國家清單內建在程式裡，名稱用瀏覽器的 `Intl.DisplayNames` 顯示繁體中文。目的地城市輸入後約 1 秒出現建議清單。
- 天氣：出發日在 16 天內用 Open-Meteo 預報，更晚的日期用去年同期的歷史天氣當參考。
- 季節判斷會自動處理南半球（季節相反）與熱帶地區。冬季與雨天會優先安排室內景點。
- 景點、餐廳、住宿來自 OpenStreetMap。景點依知名度（Wikidata、Wikipedia、多語名稱數量）評分，並讓不同偏好類型都排得進行程。
- 每日行程：用 k-means 把景點依位置分成每天一區，再用最近鄰加 2-opt 排出順路的順序。從 09:00 出發，依距離估算步行或搭車時間，午餐與晚餐挑在路線附近，整趟旅程不重複。
- 步調：悠閒每天 2–3 個景點，適中 3–4 個，緊湊 5–6 個。帶小孩會優先安排親子景點，並略過夜生活。
- 地圖：每天一種顏色，景點有編號，午晚餐另有標記。路線用 OSRM 計算，失敗時改畫直線虛線。點行程項目會跳到地圖上對應的標記。
- 每個地點都附 OpenStreetMap 與 Google 地圖連結。可以列印，最後一次的規劃會存在瀏覽器（localStorage）。
- 範圍很大的地區（例如「北海道」）會自動以景點最密集的區域為中心。景點太少時會自動擴大搜尋半徑（12 → 25 → 40 公里）。

## 檔案結構

| 檔案 | 用途 |
| --- | --- |
| `index.html` | 頁面骨架，從 unpkg 載入 Leaflet |
| `styles.css` | 版面、RWD、列印樣式 |
| `app.js` | 表單、地圖、畫面渲染、localStorage |
| `planner.js` | 純規劃邏輯（不碰 DOM 與網路），所有資料型別與偏好登錄表都在這裡 |
| `api.js` | 所有網路呼叫，負責把外部資料轉成 `planner.js` 的型別 |
| `test/planner.test.mjs` | 規劃邏輯測試，用 `node --test` 執行 |
| `scripts/smoke.mjs` | 用真實 API 跑一次完整規劃並印出結果 |
| `scripts/browser-check.mjs` | 用無頭 Edge/Chrome 實際操作頁面、截圖並檢查主控台錯誤 |

## 在本機開啟

頁面使用 ES modules，瀏覽器不允許直接雙擊 HTML 檔載入，必須透過網頁伺服器開啟。在這個資料夾執行以下任一個指令：

```bash
npx serve .
# 或
python -m http.server 8000
```

然後用瀏覽器開啟終端機顯示的網址，例如 `http://localhost:3000` 或 `http://localhost:8000`。

## 測試

需要 Node.js 20 以上（建議 22+），不用安裝任何套件。

```bash
node --test test/                       # 規劃邏輯單元測試
node scripts/smoke.mjs 京都 JP 3          # 用真實免費 API 規劃京都 3 天並印出行程
node scripts/browser-check.mjs 京都 JP    # 無頭瀏覽器實際操作並產生 screenshot*.png
```

## 免費部署

這是純靜態網站，不需要建置步驟，把整個資料夾當成網站根目錄上傳即可。

**GitHub Pages**
1. 建立 GitHub repository，把這個資料夾的檔案推上去。
2. 到 Settings → Pages，Source 選「Deploy from a branch」，分支選 `main`，資料夾選 `/ (root)`。
3. 約一分鐘後就能在 `https://<帳號>.github.io/<repo>/` 使用。

**Netlify**
- 最快的方式：開啟 <https://app.netlify.com/drop>，把整個資料夾拖進去。
- 或連接 Git repository：Build command 留空，Publish directory 填 `.`。

**Cloudflare Pages**
1. Workers & Pages → Create → Pages。
2. 選「Upload assets」直接上傳資料夾，或連接 Git repository。
3. 使用 Git 時，Framework preset 選 None，Build command 留空，Build output directory 填 `/`。

## 資料來源與授權

| 資料 | 來源 | 授權與使用規範 |
| --- | --- | --- |
| 地圖底圖、景點、餐廳、住宿 | © [OpenStreetMap](https://www.openstreetmap.org/copyright) 貢獻者 | ODbL。頁面底部與地圖右下角都有標示 |
| 景點查詢 | [Overpass API](https://overpass-api.de/)（overpass-api.de、overpass.kumi.systems、maps.mail.ru 公共鏡像） | 公共服務，請合理使用 |
| 目的地搜尋 | [Photon](https://photon.komoot.io/)（komoot）、[Nominatim](https://nominatim.org/) | Nominatim 限制每秒 1 次請求，程式已內建排隊與 1 秒防抖 |
| 天氣 | [Open-Meteo](https://open-meteo.com/) | CC BY 4.0，限非商業使用 |
| 路線 | [OSRM](https://project-osrm.org/) 示範伺服器、[FOSSGIS](https://routing.openstreetmap.de/) 步行路線 | 示範用途，請合理使用 |
| 地圖元件 | [Leaflet](https://leafletjs.com/) 1.9.4（unpkg CDN） | BSD-2-Clause |
| 國家名稱 | 瀏覽器內建 `Intl.DisplayNames` | 不需網路 |

> restcountries.com 的 v1 到 v4 已停用，v5 需要 API key，所以國家清單改為內建 ISO 3166 代碼。

## 已知限制

- Overpass 公共伺服器常常滿載。程式會同時嘗試三個鏡像，並自動重試一次。全部失敗時會顯示提示，請等 30 秒到 1 分鐘再按一次。一次查詢通常要 20 到 60 秒。
- 景點品質取決於 OpenStreetMap 在當地的資料完整度。日本、歐洲等地資料豐富，部分地區可能較少。
- 交通時間是直線距離估算（1.5 公里內步行，其餘以時速 25 公里加 10 分鐘候車計算），不是實際大眾運輸班次。地圖上的路線是開車或步行路線，僅供參考。
- 沒有考慮營業時間與門票，出發前請用每個地點附的連結確認。
- 超過 16 天後的天氣是去年同期的實際天氣，只能當參考。
- OpenStreetMap 官方圖磚只適合輕量使用。流量大的話，請改用其他圖磚服務，修改 `app.js` 的 `L.tileLayer` 網址即可。
