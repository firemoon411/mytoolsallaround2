# mytoolsallaround2 · 常用功能集合 2（视频处理）

在线访问：https://firemoon411.github.io/mytoolsallaround2/

个人日常视频工具网站，纯静态页面（HTML + CSS + JavaScript），无需安装或构建，所有处理都在浏览器本地完成，不上传文件。

- 图片处理工具在 [mytoolsallaround1](https://github.com/firemoon411/mytoolsallaround1)（在线访问：https://firemoon411.github.io/mytoolsallaround1/）
- 文件处理与其他工具（PDF 转 Word、PDF 拆分、文字翻译、图片文字识别）在 [mytoolsallaround3](https://github.com/firemoon411/mytoolsallaround3)（在线访问：https://firemoon411.github.io/mytoolsallaround3/）

- 本地使用：直接用浏览器打开 `index.html`（部分功能需要通过网址访问，建议用在线版）。
- 在线访问：在仓库 Settings → Pages 中开启 GitHub Pages（分支选 `main`，目录选 `/ (root)`）。

### 目录结构

```
index.html       页面框架（顶栏 + 侧边导航 + 内容区）
css/style.css    样式
js/modules.js    模块与功能注册表（新增功能改这里）
js/app.js        导航与路由
js/tools/        各个功能的代码（每个功能一个文件）
css/tools/       各个功能的样式（image-crop.css 里是几个工具共用的通用样式）
vendor/          第三方运行库与 AI 模型（见 vendor/README.md）
```

### 当前模块

- 🎬 视频处理
  - 视频裁剪：按开始/结束时间截取片段，或框选画面区域裁剪，原视频与结果左右对照（浏览器 WebCodecs 本地处理，运行库在 `vendor/mediabunny/`，约 0.75 MB；需新版 Chrome / Edge）
  - 视频翻转镜像：把视频向右 / 向左旋转 90° 或旋转 180°，也可左右镜像、上下翻转（可组合），右边实时预览；默认重新编码保证所有播放器方向正确，MP4 可选「快速模式」只写方向标记、不重新编码（同样用 `vendor/mediabunny/`）
  - 视频拆分：在时间轴上添加/拖动拆分点（也可平均分 N 段、每隔 N 秒一段、直接输入时间），把一个视频拆成多个文件，可逐段下载或打包 ZIP（同样用 Mediabunny 本地处理）
  - 视频截图：播放、拖动时间轴、逐帧前后移动或直接输入时间，把指定时间的一帧保存为 PNG / JPG / WebP 图片；也可输入多个时间点或每隔 N 秒批量截取，打包 ZIP 下载（浏览器自带的 video + canvas，不需要额外运行库）
  - 视频合并：把多个视频按顺序拼接成一个，可拖动排序、删除；尺寸 / 格式 / 帧率不同时自动统一（加黑边、裁满或拉伸可选），声音统一为 48kHz 双声道（同样用 `vendor/mediabunny/`）
  - 视频去除边框：自动检测视频四周的黑边 / 纯色边框（整段视频均匀抽取多帧分析），可手动微调上下左右要去掉的像素或在画面上拖动，原视频与结果左右对照（同样用 `vendor/mediabunny/`）
  - 黑屏音频视频：上传视频，只保留原来的声音，画面全部换成纯黑或上传的图片（默认 600×600，图片不是 1:1 时自动居中截取，可改尺寸和帧率），生成新的 MP4 / WebM；声音能直接复制时原样保留、音质无损（同样用 `vendor/mediabunny/`）
  - 视频配音频：选一个视频和一个音频，把音频配到视频上（默认替换原声，也可保留原声混音、调音量）；音频比视频长时自动截掉多出的部分，可设「从第几秒开始用」和结尾淡出；画面直接复制不重新编码（同样用 `vendor/mediabunny/`）
  - 提取硬字幕：识别画面上已有的字幕文字（没有字幕文件的视频），框选字幕区域后按间隔取帧识别，相同文字自动合并成带时间的字幕，可编辑后导出 SRT / TXT（PaddleOCR PP-OCRv5 中英文模型，放在 `vendor/ppocr-v5/`，约 21 MB，首次下载后缓存在浏览器）
  - 语音识别字幕：听视频或音频里说的话自动生成带时间的字幕（中文 / 英语 / 日语 / 韩语，可指定或每段自动识别语言），没人说话的部分自动跳过，可编辑后导出 SRT / TXT（OpenAI Whisper 量化模型：标准 base 约 80 MB、高精度 small 约 250 MB，由 Transformers.js 在浏览器后台线程运行，放在 `vendor/whisper/`；繁转简用 `vendor/opencc/`；首次下载后缓存在浏览器）
  - 歌词对齐字幕：提供歌曲视频（或音频）和歌词，自动把每句歌词对上演唱时间（中 / 英 / 日 / 韩），可边听边校对、拖动调整，导出 SRT 或 LRC（同样用 `vendor/whisper/`）

新增功能：在 `js/modules.js` 对应模块的 `tools` 数组中添加一项，提供 `id`、`name`、`desc` 和 `render(container)` 即可。较大的功能可以单独放一个文件（如 `js/tools/video-crop.js`），在 `index.html` 里 `js/modules.js` 之后、`js/app.js` 之前引入。

每次修改 CSS/JS 后，把 `index.html` 里引用文件后面的 `?v=数字` 加 1，避免浏览器用旧缓存导致页面显示异常。
