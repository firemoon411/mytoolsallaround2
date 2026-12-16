/**
 * 视频处理 → 视频翻转镜像
 *   - 旋转：顺时针 90° / 180° / 270°（逆时针 90°）
 *   - 镜像：左右镜像、上下翻转，可和旋转一起用
 * 用 Mediabunny（vendor/mediabunny）在浏览器本地处理，视频不会上传。
 * 默认重新编码画面，任何播放器看到的方向都正确；
 * 「快速模式」只在 MP4 里写入方向标记（不重新编码、画质无损、几秒完成），但少数播放器 / 网站会忽略这个标记。
 */
(function () {
  const LIB_URL = new URL('vendor/mediabunny/mediabunny.min.mjs?v=1', document.baseURI).href;
  let libPromise = null;
  const loadLib = () => {
    if (!libPromise) {
      libPromise = import(LIB_URL).catch(err => {
        libPromise = null;
        throw new Error('处理组件加载失败，请检查网络后重试（' + err.message + '）');
      });
    }
    return libPromise;
  };

  const ROTS = [
    { label: '不旋转', value: 0 },
    { label: '向右转 90°', value: 90 },
    { label: '旋转 180°', value: 180 },
    { label: '向左转 90°', value: 270 }
  ];

  function fmtTime(t) {
    if (!isFinite(t)) t = 0;
    t = Math.max(0, t);
    const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60);
    const s = (t % 60).toFixed(2).padStart(5, '0');
    const mm = String(m).padStart(2, '0');
    return h ? `${h}:${mm}:${s}` : `${mm}:${s}`;
  }
  function fmtSize(bytes) {
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function render(container) {
    container.innerHTML = `
      <div class="crop-tool vrot">
        <label class="crop-drop" id="vrDrop">
          <input type="file" accept="video/*,.mkv,.mov" id="vrFile" hidden>
          <div class="crop-drop-icon">🔄</div>
          <div><strong>点击选择视频</strong>，或把视频拖到这里</div>
          <div class="crop-hint">支持 MP4、MOV、WebM、MKV 等 · 视频只在你的浏览器里处理，不会上传</div>
        </label>
        <div class="vc-unsupported" id="vrUnsupported" hidden>
          当前浏览器不支持本地视频处理。请使用新版 <strong>Chrome</strong> 或 <strong>Edge</strong> 浏览器打开本页。
        </div>

        <div class="crop-work" id="vrWork" hidden>
          <div class="vc-section">
            <div class="crop-toolbar">
              <span class="crop-label">旋转</span>
              <div class="crop-ratios" id="vrRots">
                ${ROTS.map((r, i) => `<button type="button" data-v="${r.value}" class="${i === 0 ? 'active' : ''}">${r.label}</button>`).join('')}
              </div>
            </div>
            <div class="crop-toolbar">
              <span class="crop-label">镜像</span>
              <div class="crop-ratios">
                <button type="button" id="vrFlipH">左右镜像</button>
                <button type="button" id="vrFlipV">上下翻转</button>
              </div>
              <button type="button" class="crop-btn" id="vrReset">还原</button>
              <button type="button" class="crop-btn" id="vrChange">换一个视频</button>
            </div>
          </div>

          <div class="crop-compare">
            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>原视频</strong>
                <span class="crop-pane-meta" id="vrOrigInfo"></span>
              </div>
              <div class="crop-pane-body vc-result-body">
                <video id="vrVideo" controls playsinline preload="auto"></video>
              </div>
              <div class="crop-hint">播放或拖动进度条，右边会同步显示效果。</div>
            </section>

            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong id="vrResultTitle">效果预览</strong>
                <span class="crop-pane-meta" id="vrInfo"></span>
              </div>
              <div class="crop-pane-body vc-result-body">
                <canvas id="vrPreview"></canvas>
                <video id="vrResult" controls playsinline hidden></video>
              </div>
              <div class="vc-options">
                <label>保存格式
                  <select id="vrFormat">
                    <option value="mp4">MP4（通用，推荐）</option>
                    <option value="webm">WebM</option>
                  </select>
                </label>
                <label class="vc-check" id="vrFastWrap">
                  <input type="checkbox" id="vrFast"> 快速模式
                  <span class="crop-hint">（仅 MP4：不重新编码、画质无损、几秒完成，只在文件里写入方向标记；手机和电脑的常见播放器都认，但少数网站或剪辑软件可能忽略它，显示成原来的方向）</span>
                </label>
              </div>
              <div class="vc-progress" id="vrProgress" hidden>
                <div class="vc-bar"><div id="vrBar"></div></div>
                <span id="vrPct">0%</span>
              </div>
              <div class="vc-msg" id="vrMsg"></div>
              <div class="crop-actions">
                <button type="button" class="crop-btn primary" id="vrRun">开始处理</button>
                <button type="button" class="crop-btn" id="vrCancel" hidden>取消</button>
                <button type="button" class="crop-btn primary" id="vrDownload" hidden>下载结果</button>
              </div>
            </section>
          </div>
        </div>
      </div>`;

    const $ = id => container.querySelector('#' + id);
    const drop = $('vrDrop'), fileInput = $('vrFile'), work = $('vrWork');
    const video = $('vrVideo'), preview = $('vrPreview'), resultVideo = $('vrResult');
    const runBtn = $('vrRun'), cancelBtn = $('vrCancel'), dlBtn = $('vrDownload');
    const flipHBtn = $('vrFlipH'), flipVBtn = $('vrFlipV');
    const msg = $('vrMsg');

    if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') {
      $('vrUnsupported').hidden = false;
    }

    let file = null, fileName = 'video', srcUrl = null;
    let W = 0, H = 0, D = 0;
    let rot = 0, flipH = false, flipV = false;
    let running = null, result = null;

    // 上下翻转 = 旋转 180° 再左右镜像；Mediabunny 的 flip 是在旋转之后做左右镜像
    const finalTransform = () => ({
      rotate: (rot + (flipV ? 180 : 0)) % 360,
      flip: flipH !== flipV
    });
    const isNoop = () => { const t = finalTransform(); return t.rotate === 0 && !t.flip; };
    const outSize = () => (rot % 180 === 0 ? [W, H] : [H, W]);

    // ---------- 载入视频 ----------
    function loadFile(f) {
      if (!f) return;
      if (!(f.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|avi|ts|mts)$/i.test(f.name || ''))) {
        alert('请选择视频文件');
        return;
      }
      if (running) return;
      file = f;
      fileName = (f.name || 'video').replace(/\.[^.]+$/, '') || 'video';
      if (srcUrl) URL.revokeObjectURL(srcUrl);
      srcUrl = URL.createObjectURL(f);
      clearResult();
      video.onloadedmetadata = () => {
        W = video.videoWidth; H = video.videoHeight; D = video.duration;
        if (!W || !H) { alert('读不到视频画面，可能是纯音频文件'); return; }
        drop.hidden = true; work.hidden = false;
        $('vrFormat').value = /webm/i.test(f.type) || /\.webm$/i.test(f.name) ? 'webm' : 'mp4';
        $('vrOrigInfo').textContent = `${W} × ${H} · ${fmtTime(D)} · ${fmtSize(f.size)}`;
        msg.textContent = '';
        settingsChanged();
        video.currentTime = Math.min(0.01, D);
      };
      video.onerror = () => alert('浏览器无法播放这个视频（可能是编码格式不支持，例如部分 HEVC/H.265 视频），请换一个视频或换用新版 Chrome / Edge 试试');
      video.src = srcUrl;
    }

    fileInput.addEventListener('change', () => loadFile(fileInput.files[0]));
    ['dragenter', 'dragover'].forEach(ev => container.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.add('over');
    }));
    ['dragleave', 'drop'].forEach(ev => container.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.remove('over');
    }));
    container.addEventListener('drop', e => loadFile(e.dataTransfer.files[0]));
    $('vrChange').addEventListener('click', () => { if (running) return; fileInput.value = ''; fileInput.click(); });

    // ---------- 设置 ----------
    $('vrRots').addEventListener('click', e => {
      const btn = e.target.closest('button');
      if (!btn || running) return;
      rot = +btn.dataset.v;
      settingsChanged();
    });
    flipHBtn.addEventListener('click', () => { if (running) return; flipH = !flipH; settingsChanged(); });
    flipVBtn.addEventListener('click', () => { if (running) return; flipV = !flipV; settingsChanged(); });
    $('vrReset').addEventListener('click', () => { if (running) return; rot = 0; flipH = flipV = false; settingsChanged(); });
    $('vrFormat').addEventListener('change', settingsChanged);
    $('vrFast').addEventListener('change', settingsChanged);

    function settingsChanged() {
      container.querySelectorAll('#vrRots button').forEach(b => b.classList.toggle('active', +b.dataset.v === rot));
      flipHBtn.classList.toggle('active', flipH);
      flipVBtn.classList.toggle('active', flipV);
      const isMp4 = $('vrFormat').value === 'mp4';
      const fast = $('vrFast');
      fast.disabled = !isMp4;
      $('vrFastWrap').classList.toggle('disabled', !isMp4);
      if (!isMp4) fast.checked = false;
      if (!W) return;
      if (result) clearResult();
      const [ow, oh] = outSize();
      const parts = [];
      if (rot) parts.push(ROTS.find(r => r.value === rot).label);
      if (flipH) parts.push('左右镜像');
      if (flipV) parts.push('上下翻转');
      $('vrInfo').textContent = `${ow} × ${oh} · ${parts.length ? parts.join(' + ') : '未改变'}`;
      drawFrame();
    }

    // ---------- 预览 ----------
    function drawFrame() {
      if (!W || video.readyState < 2) return;
      const [ow, oh] = outSize();
      const s = Math.min(1, 960 / Math.max(ow, oh));
      const pw = Math.max(1, Math.round(ow * s)), ph = Math.max(1, Math.round(oh * s));
      if (preview.width !== pw) preview.width = pw;
      if (preview.height !== ph) preview.height = ph;
      const ctx = preview.getContext('2d');
      ctx.save();
      ctx.clearRect(0, 0, pw, ph);
      ctx.translate(pw / 2, ph / 2);
      ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1); // 镜像在旋转之后
      ctx.rotate(rot * Math.PI / 180);
      const dw = W * s, dh = H * s;
      ctx.drawImage(video, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }
    function tick() {
      if (!container.isConnected) { video.pause(); return; }
      drawFrame();
      if (!video.paused) requestAnimationFrame(tick);
    }
    video.addEventListener('play', tick);
    video.addEventListener('seeked', drawFrame);
    video.addEventListener('loadeddata', drawFrame);
    video.addEventListener('timeupdate', () => { if (video.paused) drawFrame(); });

    function clearResult() {
      if (result) URL.revokeObjectURL(result.url);
      result = null;
      resultVideo.pause();
      resultVideo.removeAttribute('src');
      resultVideo.load();
      resultVideo.hidden = true;
      preview.hidden = false;
      dlBtn.hidden = true;
      $('vrResultTitle').textContent = '效果预览';
      if (!running) { msg.textContent = ''; $('vrProgress').hidden = true; }
    }

    // ---------- 处理 ----------
    function setProgress(p) {
      $('vrBar').style.width = (p * 100).toFixed(1) + '%';
      $('vrPct').textContent = Math.floor(p * 100) + '%';
    }

    const REASONS = {
      undecodable_source_codec: '浏览器不能解码这种编码',
      unknown_source_codec: '无法识别的编码',
      no_encodable_target_codec: '浏览器没有可用的编码器',
      cannot_copy: '无法直接复制'
    };

    async function run() {
      if (!file || running) return;
      if (isNoop()) {
        msg.textContent = '还没有选择旋转或镜像。';
        return;
      }
      const fast = $('vrFast').checked && $('vrFormat').value === 'mp4';
      if (!fast && typeof VideoEncoder === 'undefined') {
        msg.textContent = '当前浏览器不支持本地视频处理，请使用新版 Chrome 或 Edge。';
        return;
      }
      video.pause();
      clearResult();
      runBtn.disabled = true;
      cancelBtn.hidden = false;
      $('vrProgress').hidden = false;
      setProgress(0);
      msg.textContent = '正在加载处理组件…';
      const started = performance.now();
      try {
        const MB = await loadLib();
        const ext = $('vrFormat').value;
        const input = new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });
        const format = ext === 'webm' ? new MB.WebMOutputFormat() : new MB.Mp4OutputFormat({ fastStart: 'in-memory' });
        const output = new MB.Output({ format, target: new MB.BufferTarget() });
        const t = finalTransform();
        const conv = await MB.Conversion.init({
          input, output,
          // 不写 quality：需要重新编码时默认就是高画质
          video: { rotate: t.rotate, flip: t.flip, allowTransformationMetadata: fast },
          showWarnings: false
        });
        const lostVideo = conv.discardedTracks.find(d => d.track.type === 'video');
        const hasVideo = conv.utilizedTracks.some(tr => tr.type === 'video');
        if (!conv.isValid || !hasVideo) {
          const why = lostVideo ? (REASONS[lostVideo.reason] || lostVideo.reason) : '没有可处理的画面';
          throw new Error(`这个视频无法处理（${why}）。可以试试换成另一种保存格式，或用新版 Chrome / Edge。`);
        }
        const lostAudio = conv.discardedTracks.filter(d => d.track.type === 'audio' && d.reason !== 'discarded_by_user');
        running = conv;
        msg.textContent = fast ? '正在处理…' : '正在处理（需要重新编码画面，视频越长越久）…';
        conv.onProgress = p => setProgress(p);
        await conv.execute();
        const blob = new Blob([output.target.buffer], { type: format.mimeType });
        result = { blob, url: URL.createObjectURL(blob), ext };
        resultVideo.src = result.url;
        resultVideo.hidden = false;
        preview.hidden = true;
        dlBtn.hidden = false;
        $('vrResultTitle').textContent = '处理结果';
        setProgress(1);
        const secs = ((performance.now() - started) / 1000).toFixed(1);
        msg.textContent = `完成，用时 ${secs} 秒，文件大小 ${fmtSize(blob.size)}。可以在上面播放检查，再点「下载结果」。` +
          (lostAudio.length ? ' 注意：原视频的声音无法转换，结果没有声音（可以换一种保存格式再试）。' : '');
      } catch (err) {
        if (err && err.name === 'ConversionCanceledError') msg.textContent = '已取消。';
        else {
          console.error(err);
          msg.textContent = '处理失败：' + (err && err.message || err);
        }
        $('vrProgress').hidden = true;
      } finally {
        running = null;
        runBtn.disabled = false;
        cancelBtn.hidden = true;
      }
    }

    runBtn.addEventListener('click', run);
    cancelBtn.addEventListener('click', () => { if (running) running.cancel(); });
    dlBtn.addEventListener('click', () => {
      if (!result) return;
      const a = document.createElement('a');
      a.href = result.url;
      a.download = `${fileName}_rotated.${result.ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    });

    // 离开页面时停止播放 / 处理
    const obs = new MutationObserver(() => {
      if (!container.isConnected) {
        obs.disconnect();
        video.pause();
        if (running) running.cancel();
      }
    });
    obs.observe(document.getElementById('content') || document.body, { childList: true });
  }

  const mod = MODULES.find(m => m.id === 'video');
  if (mod) {
    mod.tools.push({
      id: 'video-rotate',
      name: '视频翻转镜像',
      desc: '把视频旋转 90° / 180° / 270°，或左右镜像、上下翻转，可以组合使用，右边实时预览效果',
      render
    });
  }
})();
