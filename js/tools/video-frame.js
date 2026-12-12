/**
 * 视频处理 → 视频截图（截取指定时间的一帧）
 * 播放 / 拖动时间轴 / 输入时间，找到想要的画面，把这一帧保存为 PNG / JPG / WebP 图片。
 * 也可以一次输入多个时间点，或每隔 N 秒截一张。
 * 用浏览器自带的 <video> + <canvas> 在本地处理，视频不会上传。
 */
(function () {
  const ZIP_SRC = 'vendor/jszip/jszip.min.js';
  const MAX_SHOTS = 300;

  let zipPromise = null;
  function loadZip() {
    if (window.JSZip) return Promise.resolve();
    if (!zipPromise) {
      zipPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = ZIP_SRC;
        s.onload = resolve;
        s.onerror = () => { zipPromise = null; reject(new Error('打包组件加载失败，请检查网络后重试')); };
        document.head.appendChild(s);
      });
    }
    return zipPromise;
  }

  const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
  function fmtTime(t, sep) {
    if (!isFinite(t)) t = 0;
    t = Math.max(0, t);
    const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60);
    const s = (t % 60).toFixed(sep ? 3 : 2).padStart(sep ? 6 : 5, '0');
    const mm = String(m).padStart(2, '0');
    sep = sep || ':';
    return h ? `${h}${sep}${mm}${sep}${s}` : `${mm}${sep}${s}`;
  }
  // 支持 "83.5"、"1:23.5"、"1:02:03"
  function parseTime(str) {
    const parts = String(str).trim().replace(/：/g, ':').split(':');
    if (!parts.length || parts.length > 3 || parts.some(p => p === '' || isNaN(+p))) return NaN;
    return parts.reduce((acc, p) => acc * 60 + +p, 0);
  }
  function fmtSize(bytes) {
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }
  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const FORMATS = {
    png: { mime: 'image/png', ext: 'png' },
    jpg: { mime: 'image/jpeg', ext: 'jpg' },
    webp: { mime: 'image/webp', ext: 'webp' }
  };

  function render(container) {
    container.innerHTML = `
      <div class="crop-tool vframe">
        <label class="crop-drop" id="vfDrop">
          <input type="file" accept="video/*,.mkv,.mov" id="vfFile" hidden>
          <div class="crop-drop-icon">📷</div>
          <div><strong>点击选择视频</strong>，或把视频拖到这里</div>
          <div class="crop-hint">支持 MP4、MOV、WebM 等浏览器能播放的视频 · 视频只在你的浏览器里处理，不会上传</div>
        </label>

        <div id="vfWork" hidden>
          <div class="vsp-grid">
            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>原视频</strong>
                <span class="crop-pane-meta" id="vfOrigInfo"></span>
              </div>
              <div class="vsp-video-wrap"><video id="vfVideo" playsinline preload="auto"></video></div>
              <div class="vc-timeline" id="vfTimeline" title="点击或拖动跳到对应位置">
                <div class="vc-track"></div>
                <div class="vc-range" id="vfDone" style="left:0"></div>
                <div class="vc-playhead" id="vfPlayhead"></div>
              </div>
              <div class="crop-toolbar">
                <button type="button" class="crop-btn" id="vfPlay">▶ 播放</button>
                <button type="button" class="crop-btn" id="vfBack1" title="后退 1 秒">−1s</button>
                <button type="button" class="crop-btn" id="vfPrev" title="上一帧（键盘 ←）">◀ 上一帧</button>
                <button type="button" class="crop-btn" id="vfNext" title="下一帧（键盘 →）">下一帧 ▶</button>
                <button type="button" class="crop-btn" id="vfFwd1" title="前进 1 秒">+1s</button>
                <span class="vc-now" id="vfNow">00:00.00</span>
                <button type="button" class="crop-btn" id="vfChange">换一个视频</button>
              </div>
              <div class="crop-toolbar">
                <label class="vc-time">跳到时间 <input type="text" id="vfGoto" placeholder="例如 1:23.5" inputmode="decimal" style="width:110px"></label>
                <button type="button" class="crop-btn" id="vfGotoBtn">跳转</button>
                <button type="button" class="crop-btn primary" id="vfShot">📷 截取当前画面</button>
              </div>
              <div class="crop-toolbar vsp-auto">
                <span class="crop-label">批量截取</span>
                <input type="text" class="vsp-points" id="vfPoints" placeholder="多个时间点，用逗号或空格隔开，例如 0:05, 1:30, 125.5">
                <button type="button" class="crop-btn" id="vfPointsBtn">截取</button>
              </div>
              <div class="crop-toolbar vsp-auto">
                <label class="vc-time">每隔 <input type="text" id="vfEvery" value="10" inputmode="decimal" style="width:64px"> 秒截一张</label>
                <button type="button" class="crop-btn" id="vfEveryBtn">截取</button>
              </div>
            </section>

            <section class="crop-pane">
              <div class="crop-pane-head">
                <strong>截图</strong>
                <span class="crop-pane-meta" id="vfCount"></span>
              </div>
              <div class="vc-options">
                <label>图片格式
                  <select id="vfFormat">
                    <option value="png">PNG（无损，文件较大）</option>
                    <option value="jpg">JPG（文件小，通用）</option>
                    <option value="webp">WebP（文件更小）</option>
                  </select>
                </label>
                <label id="vfQualityRow" hidden>画质
                  <select id="vfQuality">
                    <option value="1">最高</option>
                    <option value="0.92" selected>高（推荐）</option>
                    <option value="0.8">中</option>
                    <option value="0.6">低</option>
                  </select>
                </label>
                <label>图片尺寸
                  <select id="vfScale">
                    <option value="1">原始尺寸</option>
                    <option value="0.75">75%</option>
                    <option value="0.5">50%</option>
                    <option value="0.25">25%</option>
                  </select>
                </label>
              </div>
              <div class="vc-progress" id="vfProgress" hidden>
                <div class="vc-bar"><div id="vfBar"></div></div>
                <span id="vfPct">0%</span>
              </div>
              <div class="vc-msg" id="vfMsg"></div>
              <div class="vfr-list" id="vfList"></div>
              <div class="crop-actions">
                <button type="button" class="crop-btn" id="vfCancel" hidden>停止</button>
                <button type="button" class="crop-btn primary" id="vfZip" hidden>全部打包下载（ZIP）</button>
                <button type="button" class="crop-btn" id="vfClear" hidden>清空截图</button>
              </div>
            </section>
          </div>
        </div>
      </div>`;

    const $ = id => container.querySelector('#' + id);
    const drop = $('vfDrop'), fileInput = $('vfFile'), work = $('vfWork');
    const video = $('vfVideo'), timeline = $('vfTimeline'), list = $('vfList'), msg = $('vfMsg');
    const fmtSel = $('vfFormat');

    let srcUrl = null, fileName = 'video', D = 0;
    let frameDur = 1 / 30;     // 估算的每帧时长（秒）
    let shots = [];            // { t, blob, url, name, w, h }
    let busy = false, cancelled = false;

    // ---------- 载入 ----------
    function loadFile(f) {
      if (!f || busy) return;
      if (!(f.type.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv|avi|ts|mts)$/i.test(f.name || ''))) {
        alert('请选择视频文件');
        return;
      }
      fileName = (f.name || 'video').replace(/\.[^.]+$/, '') || 'video';
      if (srcUrl) URL.revokeObjectURL(srcUrl);
      srcUrl = URL.createObjectURL(f);
      video.onloadedmetadata = () => {
        D = video.duration;
        if (!video.videoWidth) { alert('读不到视频画面，可能是纯音频文件'); return; }
        if (!isFinite(D) || D <= 0) { alert('读不到视频时长'); return; }
        drop.hidden = true; work.hidden = false;
        $('vfOrigInfo').textContent = `${video.videoWidth} × ${video.videoHeight} · ${fmtTime(D)} · ${fmtSize(f.size)}`;
        $('vfEvery').value = D > 600 ? 60 : D > 120 ? 10 : Math.max(1, Math.round(D / 10));
        frameDur = 1 / 30;
        msg.textContent = '';
        video.currentTime = 0;
        detectFps();
      };
      video.onerror = () => alert('浏览器无法播放这个视频（可能是编码格式不支持，例如部分 HEVC/H.265 视频），请换一个视频或换用新版 Chrome / Edge 试试');
      video.src = srcUrl;
    }
    fileInput.addEventListener('change', () => loadFile(fileInput.files[0]));
    ['dragenter', 'dragover'].forEach(ev => container.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(ev => container.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
    container.addEventListener('drop', e => loadFile(e.dataTransfer.files[0]));
    $('vfChange').addEventListener('click', () => { if (busy) return; fileInput.value = ''; fileInput.click(); });

    // 估算帧率（用于“上一帧 / 下一帧”）：用一个隐藏的静音视频悄悄播放一小段，
    // 通过 requestVideoFrameCallback 记录相邻两帧的时间差。不支持时按 30fps。
    let probe = null;
    function detectFps() {
      if (probe) { probe.pause(); probe.removeAttribute('src'); probe.load(); probe = null; }
      if (!('requestVideoFrameCallback' in HTMLVideoElement.prototype)) return;
      const v = probe = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto';
      let last = null; const diffs = [];
      const stop = () => { if (probe === v) { v.pause(); v.removeAttribute('src'); v.load(); probe = null; } };
      const cb = (now, meta) => {
        if (probe !== v) return;
        if (last != null && meta.mediaTime > last) diffs.push(meta.mediaTime - last);
        last = meta.mediaTime;
        if (diffs.length >= 12) {
          diffs.sort((a, b) => a - b);
          const d = diffs[Math.floor(diffs.length / 4)];   // 偏小的值，避免掉帧影响
          if (d > 1 / 241 && d < 1) frameDur = d;
          stop();
          return;
        }
        v.requestVideoFrameCallback(cb);
      };
      v.requestVideoFrameCallback(cb);
      v.src = srcUrl;
      v.currentTime = Math.min(D / 3, 5);
      v.play().catch(stop);
      setTimeout(stop, 5000);
    }

    // ---------- 播放 / 定位 ----------
    const playBtn = $('vfPlay');
    playBtn.addEventListener('click', () => { if (busy) return; if (video.paused) video.play(); else video.pause(); });
    const seekBy = d => { if (busy) return; video.pause(); video.currentTime = clamp(video.currentTime + d, 0, D); };
    $('vfBack1').addEventListener('click', () => seekBy(-1));
    $('vfFwd1').addEventListener('click', () => seekBy(1));
    $('vfPrev').addEventListener('click', () => seekBy(-frameDur));
    $('vfNext').addEventListener('click', () => seekBy(frameDur));
    container.addEventListener('keydown', e => {
      if (work.hidden || e.target.matches('input, select, textarea')) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); seekBy(-frameDur); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); seekBy(frameDur); }
    });
    video.tabIndex = 0;
    video.addEventListener('click', () => video.focus());
    video.addEventListener('play', () => { playBtn.textContent = '⏸ 暂停'; tick(); });
    video.addEventListener('pause', () => { playBtn.textContent = '▶ 播放'; drawPlayhead(); });
    video.addEventListener('seeked', drawPlayhead);
    video.addEventListener('timeupdate', drawPlayhead);
    function tick() {
      if (!container.isConnected) { video.pause(); return; }
      drawPlayhead();
      if (!video.paused) requestAnimationFrame(tick);
    }
    function drawPlayhead() {
      const p = (D ? video.currentTime / D * 100 : 0) + '%';
      $('vfPlayhead').style.left = p;
      $('vfDone').style.width = p;
      $('vfNow').textContent = fmtTime(video.currentTime);
    }
    function gotoInput() {
      const t = parseTime($('vfGoto').value);
      if (isNaN(t)) { msg.textContent = '看不懂这个时间，请输入例如 83.5、1:23.5 或 1:02:03'; return; }
      if (t > D) { msg.textContent = `超出视频长度（${fmtTime(D)}），已跳到结尾。`; } else msg.textContent = '';
      video.pause();
      video.currentTime = clamp(t, 0, D);
    }
    $('vfGotoBtn').addEventListener('click', gotoInput);
    $('vfGoto').addEventListener('keydown', e => { if (e.key === 'Enter') gotoInput(); });

    let dragging = false;
    const timeAt = e => {
      const b = timeline.getBoundingClientRect();
      return clamp((e.clientX - b.left) / b.width, 0, 1) * D;
    };
    timeline.addEventListener('pointerdown', e => {
      if (!D || e.button > 0 || busy) return;
      e.preventDefault();
      timeline.setPointerCapture(e.pointerId);
      dragging = true;
      video.pause();
      video.currentTime = timeAt(e);
    });
    timeline.addEventListener('pointermove', e => { if (dragging) video.currentTime = timeAt(e); });
    const endDrag = () => { dragging = false; };
    timeline.addEventListener('pointerup', endDrag);
    timeline.addEventListener('pointercancel', endDrag);

    // ---------- 截图 ----------
    fmtSel.addEventListener('change', () => { $('vfQualityRow').hidden = fmtSel.value === 'png'; });

    // 跳到 t 并等画面准备好
    function seekTo(t) {
      return new Promise((resolve, reject) => {
        t = clamp(t, 0, D);
        if (Math.abs(video.currentTime - t) < 1e-4 && !video.seeking && video.readyState >= 2) { resolve(); return; }
        const done = () => { cleanup(); resolve(); };
        const fail = () => { cleanup(); reject(new Error('视频读取失败')); };
        const cleanup = () => { video.removeEventListener('seeked', done); video.removeEventListener('error', fail); };
        video.addEventListener('seeked', done);
        video.addEventListener('error', fail);
        video.currentTime = t;
      });
    }
    // seeked 之后有时画面还没真正画出来，再等一帧
    const waitFrame = () => new Promise(r => {
      if ('requestVideoFrameCallback' in video) {
        let ok = false;
        video.requestVideoFrameCallback(() => { ok = true; r(); });
        setTimeout(() => { if (!ok) r(); }, 120);
      } else requestAnimationFrame(() => requestAnimationFrame(r));
    });

    async function capture() {
      const fmt = FORMATS[fmtSel.value] || FORMATS.png;
      const scale = +$('vfScale').value || 1;
      const w = Math.max(1, Math.round(video.videoWidth * scale));
      const h = Math.max(1, Math.round(video.videoHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (fmt.ext === 'jpg') { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h); }
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(video, 0, 0, w, h);
      const q = fmt.ext === 'png' ? undefined : +$('vfQuality').value;
      const blob = await new Promise(r => canvas.toBlob(r, fmt.mime, q));
      if (!blob) throw new Error('生成图片失败');
      // 浏览器不支持 WebP 编码时会自动变成 PNG
      const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
      const t = video.currentTime;
      let name = `${fileName}_${fmtTime(t, '-')}.${ext}`;
      let k = 2;
      while (shots.some(s => s.name === name)) name = `${fileName}_${fmtTime(t, '-')}_${k++}.${ext}`;
      shots.push({ t, blob, url: URL.createObjectURL(blob), name, w, h });
    }

    async function captureMany(times) {
      if (busy) return;
      if (shots.length + times.length > MAX_SHOTS) {
        msg.textContent = `截图太多了（最多 ${MAX_SHOTS} 张），请减少数量或先清空截图。`;
        return;
      }
      busy = true; cancelled = false;
      video.pause();
      const many = times.length > 1;
      $('vfProgress').hidden = !many;
      $('vfCancel').hidden = !many;
      setBusyUi(true);
      let n = 0;
      try {
        for (const t of times) {
          if (cancelled || !container.isConnected) break;
          await seekTo(t);
          await waitFrame();
          await capture();
          n++;
          if (many) {
            const pct = Math.round(n / times.length * 100);
            $('vfBar').style.width = pct + '%';
            $('vfPct').textContent = `${n} / ${times.length}`;
          }
        }
        msg.textContent = many ? (cancelled ? `已停止，截取了 ${n} 张。` : `完成，截取了 ${n} 张。`) : '';
      } catch (err) {
        msg.textContent = '截图失败：' + (err && err.message || err);
      } finally {
        busy = false;
        $('vfProgress').hidden = true;
        $('vfCancel').hidden = true;
        $('vfBar').style.width = '0';
        setBusyUi(false);
        renderList();
      }
    }
    function setBusyUi(b) {
      container.querySelectorAll('#vfShot, #vfPointsBtn, #vfEveryBtn, #vfGotoBtn, #vfZip, #vfClear').forEach(x => { x.disabled = b; });
    }

    $('vfShot').addEventListener('click', async () => {
      if (busy) return;
      busy = true; video.pause(); setBusyUi(true);
      try {
        if (video.seeking) await new Promise(r => video.addEventListener('seeked', r, { once: true }));
        await capture();
        msg.textContent = '';
      } catch (err) {
        msg.textContent = '截图失败：' + (err && err.message || err);
      } finally {
        busy = false; setBusyUi(false); renderList();
      }
    });
    $('vfPointsBtn').addEventListener('click', () => {
      const raw = $('vfPoints').value.split(/[,，;；\s]+/).filter(Boolean);
      if (!raw.length) { msg.textContent = '请先输入时间点。'; return; }
      const arr = raw.map(parseTime);
      const bad = raw.filter((_, i) => isNaN(arr[i]));
      const out = raw.filter((_, i) => !isNaN(arr[i]) && arr[i] > D);
      const ok = arr.filter(t => !isNaN(t) && t <= D);
      if (!ok.length) { msg.textContent = '没有可以截取的时间点。' + (bad.length ? `看不懂：${bad.join('、')}` : '') + (out.length ? `超出视频长度：${out.join('、')}` : ''); return; }
      captureMany(ok).then(() => {
        const notes = [];
        if (bad.length) notes.push(`看不懂这些时间，已忽略：${bad.join('、')}`);
        if (out.length) notes.push(`超出视频长度（${fmtTime(D)}），已忽略：${out.join('、')}`);
        if (notes.length) msg.textContent += ' ' + notes.join('；');
      });
    });
    $('vfEveryBtn').addEventListener('click', () => {
      const step = parseTime($('vfEvery').value);
      if (!(step >= 0.1)) { msg.textContent = '请输入正确的秒数（至少 0.1 秒）。'; return; }
      const arr = [];
      for (let t = 0; t < D; t += step) arr.push(t);
      captureMany(arr);
    });
    $('vfCancel').addEventListener('click', () => { cancelled = true; });

    // ---------- 截图列表 ----------
    function renderList() {
      $('vfCount').textContent = shots.length ? `${shots.length} 张` : '';
      $('vfZip').hidden = shots.length < 2;
      $('vfClear').hidden = !shots.length;
      if (!shots.length) {
        list.innerHTML = '<div class="vsp-empty">还没有截图。<br>找到想要的画面后，点「📷 截取当前画面」。</div>';
        return;
      }
      list.innerHTML = '';
      shots.forEach((s, i) => {
        const row = document.createElement('div');
        row.className = 'vfr-item';
        row.innerHTML = `
          <img alt="" title="点击跳回这个位置">
          <div class="vfr-info">
            <div class="vfr-time"></div>
            <div class="crop-hint"></div>
            <div class="vfr-btns">
              <button type="button" class="crop-btn primary" data-act="dl">下载</button>
              <button type="button" class="crop-btn" data-act="del">删除</button>
            </div>
          </div>`;
        row.querySelector('img').src = s.url;
        row.querySelector('.vfr-time').textContent = fmtTime(s.t) + ` · ${s.name.split('.').pop().toUpperCase()}`;
        row.querySelector('.crop-hint').textContent = `${s.w} × ${s.h} · ${fmtSize(s.blob.size)}`;
        row.querySelector('img').addEventListener('click', () => { if (!busy) { video.pause(); video.currentTime = s.t; } });
        row.querySelector('[data-act="dl"]').addEventListener('click', () => saveBlob(s.blob, s.name));
        row.querySelector('[data-act="del"]').addEventListener('click', () => {
          if (busy) return;
          URL.revokeObjectURL(s.url);
          shots.splice(i, 1);
          renderList();
        });
        list.appendChild(row);
      });
      list.scrollTop = list.scrollHeight;
    }
    function clearShots() {
      shots.forEach(s => URL.revokeObjectURL(s.url));
      shots = [];
    }
    $('vfClear').addEventListener('click', () => { if (busy) return; clearShots(); renderList(); msg.textContent = ''; });
    $('vfZip').addEventListener('click', async () => {
      const zipBtn = $('vfZip');
      zipBtn.disabled = true;
      try {
        await loadZip();
        const zip = new JSZip();
        shots.forEach(s => zip.file(s.name, s.blob));
        const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
        saveBlob(blob, `${fileName}_截图.zip`);
      } catch (err) {
        msg.textContent = '打包失败：' + (err && err.message || err);
      } finally {
        zipBtn.disabled = false;
      }
    });
    renderList();

    // 离开页面时停止播放 / 处理
    const obs = new MutationObserver(() => {
      if (!container.isConnected) {
        obs.disconnect();
        video.pause();
        cancelled = true;
        clearShots();
        if (probe) { probe.pause(); probe.removeAttribute('src'); probe = null; }
        if (srcUrl) URL.revokeObjectURL(srcUrl);
      }
    });
    obs.observe(document.getElementById('content') || document.body, { childList: true });
  }

  const mod = MODULES.find(m => m.id === 'video');
  if (mod) {
    mod.tools.push({
      id: 'video-frame',
      name: '视频截图',
      desc: '截取视频里指定时间的一帧，保存为 PNG / JPG 图片，可批量截取',
      render
    });
  }
})();
