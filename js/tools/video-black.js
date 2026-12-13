/**
 * 视频处理 → 黑屏音频视频
 * 上传视频，生成一个新视频：只保留原来的声音，画面全部换成纯黑（默认 600×600），
 * 也可以上传一张图片代替黑屏（不是 1:1 的图片自动居中截成 1:1，准确说是截成输出画面的比例）。
 * 声音能直接复制就直接复制（音质无损、速度快），不能复制时才重新编码。
 * 用 Mediabunny（vendor/mediabunny，浏览器自带的 WebCodecs）在本地处理，视频不会上传。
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
  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  class Canceled extends Error {}

  function render(container) {
    container.innerHTML = `
      <div class="crop-tool vblack">
        <label class="crop-drop" id="vbDrop">
          <input type="file" accept="video/*,audio/*,.mkv,.mov" id="vbFile" hidden>
          <div class="crop-drop-icon">⬛</div>
          <div><strong>点击选择视频</strong>，或把视频拖到这里</div>
          <div class="crop-hint">只保留声音，画面换成纯黑（也可以换成图片） · 支持 MP4、MOV、WebM、MKV 等 · 视频只在你的浏览器里处理，不会上传</div>
        </label>
        <div class="vc-unsupported" id="vbUnsupported" hidden>
          当前浏览器不支持本地视频处理。请使用新版 <strong>Chrome</strong> 或 <strong>Edge</strong> 浏览器打开本页。
        </div>

        <div id="vbWork" hidden>
          <div class="vbk-grid">
            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>原视频</strong>
                <span class="crop-pane-meta" id="vbOrigInfo"></span>
              </div>
              <div class="vbk-name" id="vbName"></div>
              <div class="vc-options">
                <label>画面大小
                  <span class="vbk-size">
                    <input type="number" id="vbW" min="16" max="3840" step="2" value="600"> ×
                    <input type="number" id="vbH" min="16" max="3840" step="2" value="600"> 像素
                  </span>
                </label>
                <div class="vbk-bg">
                  <span>画面内容</span>
                  <canvas id="vbThumb" class="vbk-thumb" width="96" height="96"></canvas>
                  <span class="vbk-bg-btns">
                    <button type="button" class="crop-btn" id="vbPickImg">上传图片代替黑屏</button>
                    <button type="button" class="crop-btn" id="vbClearImg" hidden>改回纯黑</button>
                    <input type="file" accept="image/*" id="vbImgFile" hidden>
                  </span>
                  <span class="crop-hint" id="vbImgInfo">目前是纯黑画面。图片不是 1:1 时会自动居中截取成 1:1。</span>
                </div>
                <label>帧率
                  <select id="vbFps">
                    <option value="25">25 帧/秒（通用，推荐）</option>
                    <option value="30">30 帧/秒</option>
                    <option value="5">5 帧/秒（更快、文件更小）</option>
                  </select>
                </label>
                <label>保存格式
                  <select id="vbFormat">
                    <option value="mp4">MP4（通用，推荐）</option>
                    <option value="webm">WebM</option>
                  </select>
                </label>
              </div>
              <div class="vc-progress" id="vbProgress" hidden>
                <div class="vc-bar"><div id="vbBar"></div></div>
                <span id="vbPct">0%</span>
              </div>
              <div class="vc-msg" id="vbMsg"></div>
              <div class="crop-actions">
                <button type="button" class="crop-btn primary" id="vbRun">开始生成</button>
                <button type="button" class="crop-btn" id="vbCancel" hidden>取消</button>
                <button type="button" class="crop-btn" id="vbChange">换一个视频</button>
              </div>
            </section>

            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>生成结果</strong>
                <span class="crop-pane-meta" id="vbResultInfo"></span>
              </div>
              <div class="vbk-result" id="vbResultBox">
                <div class="crop-hint" id="vbResultHint">点「开始生成」后，在这里预览</div>
                <video id="vbResult" controls playsinline hidden></video>
              </div>
              <div class="crop-actions">
                <button type="button" class="crop-btn primary" id="vbDownload" hidden>下载视频</button>
              </div>
            </section>
          </div>
        </div>
      </div>
    `;

    const $ = id => container.querySelector('#' + id);
    const drop = $('vbDrop'), fileInput = $('vbFile'), work = $('vbWork');
    const runBtn = $('vbRun'), cancelBtn = $('vbCancel'), dlBtn = $('vbDownload');
    const msg = $('vbMsg'), player = $('vbResult');

    const supported = typeof VideoEncoder !== 'undefined' && typeof AudioDecoder !== 'undefined';
    if (!supported) $('vbUnsupported').hidden = false;

    let file = null, fileName = 'video';
    let running = null, result = null;
    let bgImg = null, bgName = '';   // 代替黑屏的图片（ImageBitmap）

    // 把图片居中截取成 w:h 的比例，铺满画布；没有图片就是纯黑
    function paintBg(ctx, w, h) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      if (!bgImg) return;
      const iw = bgImg.width, ih = bgImg.height;
      const r = w / h;
      let sw = iw, sh = iw / r;
      if (sh > ih) { sh = ih; sw = ih * r; }
      const sx = (iw - sw) / 2, sy = (ih - sh) / 2;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bgImg, sx, sy, sw, sh, 0, 0, w, h);
    }
    function drawThumb() {
      const c = $('vbThumb');
      const w = +$('vbW').value || 600, h = +$('vbH').value || 600;
      const k = 96 / Math.max(w, h);
      c.width = Math.max(8, Math.round(w * k)); c.height = Math.max(8, Math.round(h * k));
      paintBg(c.getContext('2d'), c.width, c.height);
    }
    async function loadImage(f) {
      if (!f || running) return;
      if (!f.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(f.name || '')) { alert('请选择图片文件'); return; }
      try {
        const bmp = await createImageBitmap(f);
        if (bgImg) bgImg.close();
        bgImg = bmp; bgName = f.name || '图片';
        $('vbClearImg').hidden = false;
        $('vbPickImg').textContent = '换一张图片';
        const sq = bmp.width === bmp.height;
        $('vbImgInfo').textContent = `${bgName}（${bmp.width} × ${bmp.height}）` +
          (sq ? '' : ' · 不是 1:1，已自动居中截取，左边小图就是实际效果');
        drawThumb();
        clearResult();
      } catch (e) {
        alert('读不出这张图片，请换一张试试');
      }
    }
    $('vbPickImg').addEventListener('click', () => { if (running) return; $('vbImgFile').value = ''; $('vbImgFile').click(); });
    $('vbImgFile').addEventListener('change', () => loadImage($('vbImgFile').files[0]));
    $('vbClearImg').addEventListener('click', () => {
      if (running) return;
      if (bgImg) bgImg.close();
      bgImg = null; bgName = '';
      $('vbClearImg').hidden = true;
      $('vbPickImg').textContent = '上传图片代替黑屏';
      $('vbImgInfo').textContent = '目前是纯黑画面。图片不是 1:1 时会自动居中截取成 1:1。';
      drawThumb();
      clearResult();
    });
    ['vbW', 'vbH'].forEach(id => $(id).addEventListener('input', drawThumb));
    drawThumb();

    function setProgress(p) {
      p = Math.min(1, Math.max(0, p));
      $('vbBar').style.width = (p * 100).toFixed(1) + '%';
      $('vbPct').textContent = Math.floor(p * 100) + '%';
    }

    function clearResult() {
      if (result) {
        player.pause(); player.removeAttribute('src'); player.load();
        URL.revokeObjectURL(result.url);
      }
      result = null;
      player.hidden = true;
      $('vbResultHint').hidden = false;
      $('vbResultInfo').textContent = '';
      dlBtn.hidden = true;
    }

    // ---------- 载入视频：用 Mediabunny 读一下有没有声音、时长多少 ----------
    async function loadFile(f) {
      if (!f || running) return;
      if (!(f.type.startsWith('video/') || f.type.startsWith('audio/') ||
            /\.(mp4|m4v|mov|webm|mkv|avi|ts|mts|mp3|m4a|aac|wav|ogg|flac)$/i.test(f.name || ''))) {
        alert('请选择视频文件');
        return;
      }
      clearResult();
      file = null;
      fileName = (f.name || 'video').replace(/\.[^.]+$/, '') || 'video';
      drop.hidden = true; work.hidden = false;
      $('vbName').textContent = f.name || '';
      $('vbOrigInfo').textContent = '正在读取…';
      msg.textContent = '';
      $('vbProgress').hidden = true;
      runBtn.disabled = true;
      let input = null;
      try {
        const MB = await loadLib();
        input = new MB.Input({ source: new MB.BlobSource(f), formats: MB.ALL_FORMATS });
        const at = await input.getPrimaryAudioTrack();
        if (!at) {
          $('vbOrigInfo').textContent = fmtSize(f.size);
          msg.textContent = '这个视频里没有声音，无法生成。请换一个有声音的视频。';
          return;
        }
        const dur = await input.computeDuration();
        const vt = await input.getPrimaryVideoTrack();
        const parts = [];
        if (vt) parts.push(`${vt.displayWidth} × ${vt.displayHeight}`);
        parts.push(fmtTime(dur), fmtSize(f.size));
        $('vbOrigInfo').textContent = parts.join(' · ');
        $('vbFormat').value = /webm/i.test(f.type) || /\.webm$/i.test(f.name) ? 'webm' : 'mp4';
        file = f;
        runBtn.disabled = false;
      } catch (err) {
        $('vbOrigInfo').textContent = fmtSize(f.size);
        msg.textContent = '读取视频失败：' + (err && err.message || err);
      } finally {
        if (input) input.dispose();
      }
    }

    fileInput.addEventListener('change', () => loadFile(fileInput.files[0]));
    ['dragenter', 'dragover'].forEach(ev => container.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.add('over');
    }));
    ['dragleave', 'drop'].forEach(ev => container.addEventListener(ev, e => {
      e.preventDefault(); drop.classList.remove('over');
    }));
    container.addEventListener('drop', e => {
      const f = e.dataTransfer.files[0];
      if (f && f.type.startsWith('image/') && !work.hidden) loadImage(f); else loadFile(f);
    });
    $('vbChange').addEventListener('click', () => { if (running) return; fileInput.value = ''; fileInput.click(); });

    function outSize() {
      const even = v => Math.max(16, Math.min(3840, Math.round((+v || 600) / 2) * 2));
      const w = even($('vbW').value), h = even($('vbH').value);
      $('vbW').value = w; $('vbH').value = h;
      return { w, h };
    }

    // ---------- 生成 ----------
    async function run() {
      if (running || !file) return;
      if (!supported) { msg.textContent = '当前浏览器不支持本地视频处理，请使用新版 Chrome 或 Edge。'; return; }
      clearResult();
      runBtn.disabled = true;
      cancelBtn.hidden = false;
      $('vbChange').disabled = true;
      $('vbProgress').hidden = false;
      setProgress(0);
      msg.textContent = '正在加载处理组件…';

      const started = performance.now();
      let canceled = false, input = null, output = null;
      running = { cancel() { canceled = true; } };
      const check = () => { if (canceled) throw new Canceled(); };

      try {
        const MB = await loadLib();
        const ext = $('vbFormat').value;
        const size = outSize();
        const fps = +$('vbFps').value || 25;
        input = new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });
        const at = await input.getPrimaryAudioTrack();
        if (!at) throw new Error('这个视频里没有声音');

        const format = ext === 'webm' ? new MB.WebMOutputFormat() : new MB.Mp4OutputFormat({ fastStart: 'in-memory' });
        output = new MB.Output({ format, target: new MB.BufferTarget() });

        // 画面：纯黑或上传的图片
        const vCodec = await MB.getFirstEncodableVideoCodec(format.getSupportedVideoCodecs(), { width: size.w, height: size.h });
        if (!vCodec) throw new Error('浏览器没有可用的视频编码器，可以试试换一种保存格式');
        const canvas = document.createElement('canvas');
        canvas.width = size.w; canvas.height = size.h;
        paintBg(canvas.getContext('2d'), size.w, size.h);
        drawThumb();
        // 静止画面，码率不用高；用图片时给高一点保证清晰
        const videoSource = new MB.CanvasSource(canvas, { codec: vCodec, bitrate: bgImg ? 1.5e6 : 200e3, keyFrameInterval: 2 });
        output.addVideoTrack(videoSource, { frameRate: fps });

        // 声音：能直接复制就复制，否则重新编码
        // MP4 里只直接放 AAC / MP3（其他编码放进 MP4，很多播放器放不出声音）
        const srcCodec = at.codec;
        const copyable = ext === 'webm' ? ['opus', 'vorbis'] : ['aac', 'mp3'];
        const canCopy = !!srcCodec && copyable.includes(srcCodec) &&
          format.getSupportedAudioCodecs().includes(srcCodec) && !!(await at.getDecoderConfig());
        let audioSource, aCodec = srcCodec;
        if (canCopy) {
          audioSource = new MB.EncodedAudioPacketSource(srcCodec);
        } else {
          if (!(await at.canDecode())) throw new Error('浏览器不能解码这个视频里的声音');
          const prefer = ext === 'webm' ? ['opus', 'vorbis'] : ['aac', 'mp3', 'opus'];
          aCodec = await MB.getFirstEncodableAudioCodec(prefer.filter(c => format.getSupportedAudioCodecs().includes(c)), {
            numberOfChannels: at.numberOfChannels, sampleRate: at.sampleRate
          });
          if (!aCodec) throw new Error('浏览器没有可用的声音编码器，可以试试换一种保存格式');
          audioSource = new MB.AudioSampleSource({ codec: aCodec, quality: MB.QUALITY_HIGH });
        }
        output.addAudioTrack(audioSource);
        await output.start();

        const t0 = Math.max(0, await at.getFirstTimestamp());
        const end = await at.computeDuration();
        const total = Math.max(0.01, end - t0);
        msg.textContent = canCopy
          ? '正在生成（声音直接复制，音质无损）…'
          : '正在生成（声音需要重新编码，会稍慢一些）…';

        let vDone = 0, aDone = 0;
        const report = () => setProgress(Math.min(vDone, aDone) / total * 0.98);

        const audioJob = (async () => {
          if (canCopy) {
            const sink = new MB.EncodedPacketSink(at);
            const meta = { decoderConfig: await at.getDecoderConfig() };
            let first = true;
            for await (const p of sink.packets()) {
              check();
              const t = p.timestamp - t0;
              if (t < 0) continue;
              await audioSource.add(p.clone({ timestamp: t }), first ? meta : undefined);
              first = false;
              aDone = t + p.duration; report();
            }
          } else {
            const sink = new MB.AudioSampleSink(at);
            for await (const s of sink.samples()) {
              if (canceled) { s.close(); break; }
              const t = s.timestamp - t0;
              if (t < 0) { s.close(); continue; }
              s.setTimestamp(t);
              await audioSource.add(s);
              aDone = t + s.duration; report();
              s.close();
            }
          }
          check();
          aDone = total; report();
          audioSource.close();
        })();

        const videoJob = (async () => {
          const n = Math.max(1, Math.ceil(total * fps - 1e-6));
          for (let i = 0; i < n; i++) {
            check();
            const t = i / fps;
            await videoSource.add(t, Math.min(1 / fps, total - t));
            vDone = t; if (i % 25 === 0) report();
          }
          vDone = total; report();
          videoSource.close();
        })();

        await Promise.all([audioJob, videoJob]);
        check();
        msg.textContent = '正在生成文件…';
        await output.finalize();

        const blob = new Blob([output.target.buffer], { type: format.mimeType });
        result = { blob, url: URL.createObjectURL(blob), ext, withImg: !!bgImg };
        player.src = result.url;
        player.hidden = false;
        $('vbResultHint').hidden = true;
        $('vbResultInfo').textContent = `${size.w} × ${size.h} · ${fmtTime(total)} · ${fmtSize(blob.size)}`;
        dlBtn.hidden = false;
        setProgress(1);
        const secs = ((performance.now() - started) / 1000).toFixed(1);
        msg.textContent = `完成，用时 ${secs} 秒。` + (canCopy ? '声音为原声直接复制。' : `声音已重新编码为 ${aCodec}。`);
      } catch (err) {
        if (output && output.state !== 'finalized' && output.state !== 'canceled') {
          try { await output.cancel(); } catch (e) { /* ignore */ }
        }
        if (err instanceof Canceled) {
          msg.textContent = '已取消。';
          $('vbProgress').hidden = true;
        } else {
          console.error(err);
          msg.textContent = '生成失败：' + (err && err.message || err);
        }
      } finally {
        if (input) input.dispose();
        running = null;
        runBtn.disabled = !file;
        cancelBtn.hidden = true;
        $('vbChange').disabled = false;
      }
    }

    runBtn.addEventListener('click', run);
    cancelBtn.addEventListener('click', () => { if (running) running.cancel(); });
    dlBtn.addEventListener('click', () => {
      if (result) saveBlob(result.blob, `${fileName}_${result.withImg ? '图片' : '黑屏'}.${result.ext}`);
    });

    // 离开页面时停止处理、释放内存
    const obs = new MutationObserver(() => {
      if (!container.isConnected) {
        obs.disconnect();
        if (running) running.cancel();
        clearResult();
        if (bgImg) { bgImg.close(); bgImg = null; }
      }
    });
    obs.observe(document.getElementById('content') || document.body, { childList: true });
  }

  const mod = MODULES.find(m => m.id === 'video');
  if (mod) {
    mod.tools.push({
      id: 'video-black',
      name: '黑屏音频视频',
      desc: '只保留视频的声音，画面换成纯黑或你上传的图片（默认 600×600，图片自动截成 1:1），生成新视频',
      render
    });
  }
})();
