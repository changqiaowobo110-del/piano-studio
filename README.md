# 小白练琴工作台 · 30首入门简谱 (PWA)

专为安卓大平板（如小米平板 5 Pro 12.4 英寸）打造的**零外部依赖、可离线秒开**的简谱跟弹 Web App。

## 文件结构

- `index.html`：主页面骨架与工具栏
- `styles.css`：纯原生响应式样式（暖纸 / 深色双护眼主题、分栏谱架、15 白键琴键栏、A4 打印排版）
- `songs.js`：30 首全白键（`1=C` / `Am`）入门简谱曲库数据
- `app.js`：Web Audio 钢琴合成与高精度节拍器、分小节和弦伴奏、唱谱语音、防息屏与静默更新检查
- `manifest.json` / `icon.svg` / `icon-192.png` / `icon-512.png`：PWA 桌面图标与配置
- `sw.js`：Service Worker 离线缓存（`version.json` 永不缓存，静态资源本地秒开）
- `version.json`：版本标识文件，用于后台静默检查更新

## 如何新增曲目

1. 打开 `songs.js`，在 `window.PIANO_SONGS` 数组末尾按相同格式追加一首曲子：
   - 可弹音高 `p`：`5,` `6,` `7,` `1` `2` `3` `4` `5` `6` `7` `1'` `2'` `3'` `4'` `5'`
   - 延音线 `'-'`，休止符 `'0'`
   - 时值 `d`：四分音符 `1`，八分音符 `0.5`，附点四分音符 `1.5`
   - 右手指法 `f`：`'1'`～`'5'`（延音与休止留空 `''`）
   - 小节和弦 `chord`：支持 `C` `Dm` `Em` `F` `G` `Am`，或双和弦如 `F→C`，弱起小节写 `'弱起'`
2. 同时修改以下三处版本号（保持一致）：
   - `version.json` 中的 `"version"` 和 `"songCount"`
   - `sw.js` 中的 `CACHE_NAME`（如 `'piano-studio-v2.1.0'`）
   - `app.js` 中的 `APP_VERSION`
3. 推送到 GitHub 仓库主分支后，平板下次打开就会在后台静默发现新版本并弹出提示条，点击「立即更新」即可同步。

## 部署到 GitHub Pages

1. 在 GitHub 新建公开仓库（例如 `piano-studio`），将本目录全部文件推送到 `main` 分支。
2. 进入仓库 **Settings → Pages → Build and deployment**，Source 选择 **Deploy from a branch**，分支选 `main` / `/ (root)`，保存。
3. 等待 1～2 分钟后，在小米平板 Chrome / Edge / 小米浏览器打开生成的 `https://<你的用户名>.github.io/<仓库名>/`，点菜单「添加到主屏幕」即可作为独立 App 离线秒开使用。
