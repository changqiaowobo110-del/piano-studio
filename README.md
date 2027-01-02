# 小白练琴工作台 · 50首入门简谱 (PWA)

专为安卓大平板（如小米平板 5 Pro 12.4 英寸）与手机打造的**零外部依赖、可离线秒开**的纯钢琴简谱跟弹 Web App。

## v4.4.0 核心特性

- **50 首高传唱度全白键（`5,`–`5'`）四阶曲库 + 逐首权威出处**：从原曲库精选 50 首传唱度最高的经典曲目（一阶 12 首 / 二阶 13 首 / 三阶 15 首 / 四阶 10 首），每首曲目均标明调式（`keyMode`）与权威公开谱源出处（`source`），谱头可直接查看；完整保留历史曲目 `id`，从旧版升级时自动过滤已移除曲目，确保「已掌握 / 正在练」计数与 `PS1-...` 同步码绝不出现超出 50 首的异常显示。
- **标准原调纯钢琴音色（`A4=440Hz`）+ 精准时值与休止门控**：彻底移除所有合成人声/唱谱/哼唱功能，仅保留纯净的 4 泛音动态低通钢琴音色与防破音动态压缩；升级自适应止音包络（`gateSec + releaseTail <= durSec`），跨小节与同小节延音线（`tied: true`）连续不重弹且支持直接从延音小节起播；遇到空音（`0`）时主旋律与左手和弦伴奏同步静音并在后续音符处干净恢复；`3/4` 拍双和弦按整数拍切分（默认第 2 拍或 `chordSplit`，绝不出现 `1.5` 拍切分）。
- **纯 CSS 水平延音弧线 + 清晰十六分双下划线**：使用无字体依赖的纯 CSS 圆弧渲染 `tied: true` 延音线（`.jianpu-tie-arc`，兼容打印上色与深色模式）；十六分音符双下划线（`.jianpu-double-underline`）采用双层透明间隔渐变绘制，与四分/八分音符唱名、歌词基线齐平不偏移。
- **可选文字唱名（哆来咪）+ 极简纯简谱**：顶部「唱名歌词」下拉菜单支持「唱名(哆来咪) + 歌词」「仅唱名(哆来咪)」「仅歌词」「极简纯简谱」四档自由切换。
- **手机 + 平板全端丝滑体验**：单一滚动容器架构杜绝安卓手机卡顿；纯页面级谱面全屏避免原生全屏白屏；目录与琴键按钮带展开/收起小三角（`▸` / `▾`）提示；左侧目录支持「⭐ 正在练」、风格分类（儿歌 / 中文 / 民谣 / 古典）、阶段筛选与瞬时搜索。
- **免注册「🔗 进度同步码」（多端同步）**：点击左下角「🔗 同步码」一键生成 `PS1-...` 短码，复制到另一台平板/手机/电脑粘贴即可同步「已掌握」与「⭐ 正在练」清单，支持「合并导入（推荐，不丢本机记录）」与「覆盖导入」。
- **离线秒开 + 后台静默更新**：Service Worker 缓存静态资源（`piano-studio-v4.4.0`），联网时比对永不缓存的 `version.json` 并弹出更新横幅。

## 文件结构

- `index.html`：主页面骨架、谱源出处栏（`#songSource`）、分类/收藏筛选栏、迷你工具栏与全屏悬浮控制条
- `styles.css`：纯原生响应式样式（暖纸 / 深色双护眼主题、纯 CSS 水平延音弧线、清晰十六分双下划线、全屏谱架、15 白键琴键栏、A4 打印排版；零 `color-mix()`、零外链）
- `songs.js`：50 首高传唱度全白键四阶入门简谱曲库（含 `keyMode`、`source`、`category`、`chordSplit` 与跨小节/同小节 `tied: true`）
- `app.js`：Web Audio 纯钢琴合成引擎（`computePlaybackTimeline` 确定性排程、自适应止音、延音连奏、休止门控低音伴奏）、高精度节拍器、活跃 ID 统计过滤、防息屏、全屏控制与静默更新检查
- `manifest.json` / `icon.svg` / `icon-192.png` / `icon-512.png`：PWA 桌面图标与配置
- `sw.js`：Service Worker 离线缓存（`piano-studio-v4.4.0`）
- `version.json`：版本标识文件（`4.4.0`，`songCount: 50`）

## 50 首曲目权威出处总表

| 编号 | 曲名 | 阶次 · 风格 | 调式 | 拍号 | 速度 | 权威谱源出处 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 01 | 热十字面包 (Hot Cross Buns) | 第1阶 · 儿歌 | 1=C（C大调） | 4/4 | ♩=96 | 英国传统童谣 / 约翰·汤普森《简易钢琴教程》第一册 & SongToNotes |
| 02 | 玛丽有只小羊羔 (Mary Had a Little Lamb) | 第1阶 · 儿歌 | 1=C（C大调） | 4/4 | ♩=100 | Sarah J. Hale / Lowell Mason (1830s) · 简谱空间 jianpu.space/70 & 汤普森第一册 |
| 03 | 两只老虎 (Frère Jacques) | 第1阶 · 儿歌 | 1=C（C大调） | 4/4 | ♩=96 | 法国传统轮唱曲 Frère Jacques（Wikipedia <score>）& 人音版小学音乐教材 |
| 04 | 小蜜蜂（嗡嗡嗡） | 第1阶 · 儿歌 | 1=C（C大调） | 4/4 | ♩=100 | 德国童谣 Hänschen klein（Wikipedia <score>）& 人音版小学音乐一年级下册 |
| 05 | 粉刷匠 | 第1阶 · 儿歌 | 1=C（C大调） | 2/4 | ♩=96 | 人民音乐出版社《义务教育教科书·音乐》二年级下册（波兰儿歌，佳明译词） |
| 06 | 小星星 (Twinkle Little Star) | 第1阶 · 儿歌 | 1=C（C大调） | 4/4 | ♩=92 | 法国童谣 / Mozart K.265 主题（Wikipedia Twinkle, Twinkle, Little Star <score>） |
| 07 | 欢乐颂 (Ode to Joy · 贝多芬) | 第1阶 · 古典 | 1=C（C大调） | 4/4 | ♩=100 | Beethoven 第九交响曲 Op.125 IV · Mutopia Project BeethovenLv/ode/ode.ly (Mutopia-2009/08/05-528) |
| 08 | 伦敦桥 (London Bridge) | 第1阶 · 儿歌 | 1=C（C大调） | 4/4 | ♩=104 | 英国传统童谣 · Wikipedia London Bridge Is Falling Down <score> |
| 09 | 划小船 (Row, Row, Row Your Boat) | 第1阶 · 儿歌 | 1=C（C大调） | 3/4 | ♩=126 | Eliphalet Oram Lyte (1852) · 简谱空间 jianpu.space/632879e3fd6f2b46eabfb1d2（3/4拍标准轮唱版） |
| 10 | 王老先生有块地 (Old MacDonald) | 第1阶 · 儿歌 | 1=C（C大调） | 4/4 | ♩=100 | 美国传统童谣 Old MacDonald · 简谱空间 jianpu.space/11 标准简谱 |
| 11 | 幸福拍手歌 (If You're Happy) | 第1阶 · 儿歌 | 1=C（C大调） | 4/4 | ♩=104 | Wikipedia If You're Happy and You Know It <score> & 人音版小学音乐教材 |
| 12 | 新年好 (Happy New Year) | 第1阶 · 儿歌 | 1=C（C大调） | 3/4 | ♩=104 | 人民音乐出版社《义务教育教科书·音乐》一年级上册 & SongToNotes happy-new-year |
| 13 | 生日快乐 (Happy Birthday) | 第2阶 · 民谣 | 1=C（C大调） | 3/4 | ♩=96 | Patty & Mildred J. Hill (1893, PD) · Wikipedia Happy Birthday to You <score> |
| 14 | 铃儿响叮当 (Jingle Bells) | 第2阶 · 民谣 | 1=C（C大调） | 4/4 | ♩=112 | James Lord Pierpont (1857, Library of Congress 初版副歌) & 简谱空间 jianpu.space/68 |
| 15 | 找朋友 | 第2阶 · 儿歌 | 1=C（C大调） | 2/4 | ♩=96 | 人民音乐出版社《中国经典儿歌精选》/ 人音版小学音乐教材 |
| 16 | 卖报歌（聂耳） | 第2阶 · 儿歌 | 1=C（C宫五声） | 2/4 | ♩=102 | 聂耳曲、安娥词 (1933) · 人音版小学音乐四年级下册《聂耳全集》 |
| 17 | 娃哈哈（新疆儿歌） | 第2阶 · 儿歌 | 1=C（6=Am · A自然小调） | 2/4 | ♩=104 | 石夫编词曲（新疆维吾尔族民歌）· 人音版小学音乐二年级上册 |
| 18 | 小毛驴 | 第2阶 · 儿歌 | 1=C（C大调） | 2/4 | ♩=100 | 经典中文童谣（林志明）· 简谱空间 jianpu.space/7 标准简谱 |
| 19 | 洋娃娃和小熊跳舞 | 第2阶 · 儿歌 | 1=C（C大调） | 2/4 | ♩=100 | 波兰儿歌（M. Качурбина，曾齐译词）· 人音版小学音乐一年级下册（2/4拍原版） |
| 20 | 世上只有妈妈好 | 第2阶 · 中文 | 1=C（C徵五声） | 4/4 | ♩=76 | 林国雄曲、蔡振南词 (1958) · 简谱空间 jianpu.space/12 标准简谱 |
| 21 | 兰花草 | 第2阶 · 中文 | 1=C（6=Am · A自然小调） | 2/4 | ♩=92 | 陈贤德、张弼曲，胡适《希望》词 (1921) · 标准校园民谣出版简谱 |
| 22 | 西风的话 | 第2阶 · 中文 | 1=C（C大调） | 4/4 | ♩=80 | 黄自曲、廖辅叔词 (1935) · 人音版音乐教材 & 简谱空间 jianpu.space/17 |
| 23 | 送别 | 第2阶 · 中文 | 1=C（C大调） | 4/4 | ♩=74 | J. P. Ordway (1868) 曲、李叔同词 (1914) · 中文维基百科《送别》<score> & 人音版教材 |
| 24 | 茉莉花（江苏民歌） | 第2阶 · 中文 | 1=C（C徵五声） | 4/4 | ♩=84 | 江苏民歌《鲜花调》（何仿整理）· 中文维基百科《茉莉花》<score> & ChineseFolkMusic |
| 25 | 凤阳花鼓 | 第2阶 · 中文 | 1=C（C宫五声） | 4/4 | ♩=96 | 安徽凤阳传统民歌 · 《中国民歌集成·安徽卷》& 简谱空间 jianpu.space/34 |
| 26 | 康定情歌 | 第3阶 · 中文 | 1=C（6=Am · A羽五声） | 2/4 | ♩=82 | 四川康定民歌（江定仙整理）· 中文维基百科《康定情歌》<score> & 人音版教材 |
| 27 | 青春舞曲（王洛宾） | 第3阶 · 中文 | 1=C（6=Am · A自然小调） | 4/4 | ♩=112 | 新疆维吾尔族民歌（王洛宾整理）· 人音版初中音乐教材 & 简谱空间 jianpu.space/26 |
| 28 | 高山青（阿里山的姑娘） | 第3阶 · 中文 | 1=C（6=Am · A羽五声） | 4/4 | ♩=100 | 张彻词、周蓝萍曲 (1949《阿里山风云》) · 简谱空间 jianpu.space/36 标准简谱 |
| 29 | 沂蒙山小调（山东民歌） | 第3阶 · 中文 | 1=C（C徵五声） | 3/4 | ♩=92 | 山东民歌（阮若珊词、李林整理）· YueYvetteHao/ChineseFolkMusic (yimengshan) & 人音版教材 |
| 30 | 太阳出来喜洋洋（四川民歌） | 第3阶 · 中文 | 1=C（D商五声） | 2/4 | ♩=102 | 四川川东民歌（杨鸿年/黎英海改编）· yetist/music-score jps/009-太阳出来喜洋洋.jps |
| 31 | 望春风（邓雨贤） | 第3阶 · 中文 | 1=C（C宫五声） | 4/4 | ♩=76 | 邓雨贤曲、李临秋词 (1933) · 简谱空间 jianpu.space/6338653dca84127578956c62 & SongToNotes |
| 32 | 长城谣（刘雪庵） | 第3阶 · 中文 | 1=C（C宫五声） | 4/4 | ♩=78 | 刘雪庵曲、潘孑农词 (1937) · 简谱空间 jianpu.space/23 标准简谱 |
| 33 | 哦！苏珊娜 (Oh! Susanna) | 第3阶 · 民谣 | 1=C（C大调） | 4/4 | ♩=108 | Stephen Foster (1848, Library of Congress 初版) & 简谱空间 jianpu.space/39 |
| 34 | 洋基歌 (Yankee Doodle) | 第3阶 · 民谣 | 1=C（C大调） | 2/4 | ♩=112 | 美国传统进行曲 (18世纪, PD) · 简谱空间 jianpu.space/65 标准简谱 |
| 35 | 克莱门汀 (Clementine) | 第3阶 · 民谣 | 1=C（C大调） | 3/4 | ♩=108 | Percy Montross / 美国传统民谣 (1884, PD) · 简谱空间 jianpu.space/63959373ffad1b05ddd241d7 |
| 36 | 红河谷 (Red River Valley) | 第3阶 · 民谣 | 1=C（C大调） | 4/4 | ♩=88 | 北美传统民谣 · Wikipedia Red River Valley <score> & 人音版初中音乐教材 |
| 37 | 友谊地久天长 (Auld Lang Syne) | 第3阶 · 民谣 | 1=C（C大调） | 4/4 | ♩=84 | 苏格兰传统民谣 / Robert Burns (1788) · Wikipedia Auld Lang Syne <score> & 人音版教材 |
| 38 | 奇异恩典 (Amazing Grace) | 第3阶 · 民谣 | 1=C（C大调） | 3/4 | ♩=78 | New Britain (Southern Harmony, 1835) · Wikipedia Amazing Grace <score> |
| 39 | 平安夜 (Silent Night) | 第3阶 · 民谣 | 1=C（C大调） | 3/4 | ♩=72 | Franz Xaver Gruber (1818) · Wikipedia Silent Night <score> |
| 40 | 樱花 (Sakura) | 第3阶 · 民谣 | 1=C（日本都节音阶） | 4/4 | ♩=78 | 日本江户传统筝曲 · 中文维基百科《樱花 (民谣)》<score> |
| 41 | 阿里郎 (Arirang) | 第4阶 · 民谣 | 1=C（C宫五声） | 3/4 | ♩=84 | 朝鲜族传统民谣（京畿本调阿里郎）· Wikipedia Arirang <score> & 人音版教材 |
| 42 | 故乡的亲人 (Swanee River) | 第4阶 · 民谣 | 1=C（C大调） | 4/4 | ♩=78 | Stephen Foster (1851) · Mutopia Project FosterSC/oldfolks/oldfolks.ly (Mutopia-2009/03/09-1641) |
| 43 | 紫竹调 | 第4阶 · 中文 | 1=C（C宫/羽五声） | 2/4 | ♩=88 | 江南民间小调《紫竹调》· 《中国民歌集成·江苏卷》& YueYvetteHao/ChineseFolkMusic (zizhudiao) |
| 44 | 无锡景（江苏小调） | 第4阶 · 中文 | 1=C（C宫五声） | 4/4 | ♩=96 | 江苏无锡传统小调 · 《中国民歌集成·江苏卷》& YueYvetteHao/ChineseFolkMusic (wuxijing) |
| 45 | 念故乡 (Going Home · 德沃夏克) | 第4阶 · 古典 | 1=C（C大调） | 4/4 | ♩=72 | Dvořák 第九交响曲 Op.95 II · Mutopia Project DvorakA/O95/Sym9/Sym9-lys/woods.notesL.ily & 李抱忱词 |
| 46 | 摇篮曲（勃拉姆斯 Op.49 No.4） | 第4阶 · 古典 | 1=C（C大调） | 3/4 | ♩=76 | J. Brahms 摇篮曲 Op.49 No.4 · Wikipedia Wiegenlied (Brahms) <score> |
| 47 | 普世欢腾 (Joy to the World · 亨德尔) | 第4阶 · 古典 | 1=C（C大调） | 2/4 | ♩=92 | G. F. Handel / Lowell Mason (1836) · 简谱空间 jianpu.space/63975046ffad1b05ddd241e8 |
| 48 | 小步舞曲 (BWV Anh. 114) | 第4阶 · 古典 | 1=C（C大调） | 3/4 | ♩=96 | C. Petzold (BWV Anh. 114, 1725) · Mutopia Project BachJS/BWVAnh114/anna-magdalena-04.ly (Mutopia-2017/01/19-75) |
| 49 | 四季·春主题 (Vivaldi Spring) | 第4阶 · 古典 | 1=C（C大调） | 4/4 | ♩=108 | A. Vivaldi 四季·春 Op.8 No.1 I · Mutopia Project VivaldiA/O8/spring/spring-lys/spring1.ly（全白键倍拍简化） |
| 50 | 卡农主题 (Canon in C) | 第4阶 · 古典 | 1=C（C大调） | 4/4 | ♩=76 | J. Pachelbel Canon in D, P.37 · Wikipedia Pachelbel's Canon <score> & Mutopia PachelbelJ/CanonInD/CanonInD.ly (Mutopia-2009/09/07-1700) |

## 如何维护与新增曲目

1. 打开 `songs.js`，在 `window.PIANO_SONGS` 数组按格式维护曲目（**请勿改动已有曲目的 `id`**，以免影响平板本地进度）：
   - 可弹音高 `p`：`5,` `6,` `7,` `1` `2` `3` `4` `5` `6` `7` `1'` `2'` `3'` `4'` `5'`
   - 延音线 `'-'`（必须为 `1` 拍，且紧跟 `d === 1` 的音符或前一个 `'-'`），休止符 `'0'`
   - 同音延音线：重复前一发声音高并添加 `tied: true`（指法与歌词留空 `''`，支持跨小节与同小节）
   - 时值 `d`：四分 `1`，附点四分 `1.5`，附点八分 `0.75`，八分 `0.5`，十六分 `0.25`
   - 右手指法 `f`：'1'～'5'（延音、`tied: true` 与休止留空 `''`）
   - 小节和弦 `chord`：支持 `C` `Dm` `Em` `F` `G` `Am`，或双和弦如 `F→C`（`3/4` 拍可用 `chordSplit: 1 | 2` 显式指定整数拍切分），弱起小节写 `'弱起'`
   - 风格分类 `category`：`kids` / `chinese` / `world` / `classic`
   - 调式与出处：必填 `keyMode` 与 `source`
2. 同步更新以下三处版本号：
   - `version.json` 中的 `"version"` 和 `"songCount"`
   - `sw.js` 中的 `CACHE_NAME`
   - `app.js` 中的 `APP_VERSION`
3. 推送到 GitHub `main` 分支后，平板打开原网址即可收到更新提示并一键同步，本地进度自动保留。
