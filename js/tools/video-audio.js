/**
 * 视频处理 → 视频配音频
 * 选一个视频 + 一个音频，生成新视频：画面不变，声音换成这个音频。
 *   · 音频比视频长：超出视频的部分截掉（可选结尾淡出）
 *   · 音频比视频短：音频放完后面没有声音
 *   · 默认替换原声，也可以选择保留原声和新音频混在一起（各自调音量）
 * 画面能直接复制就直接复制（不重新编码，画质无损、速度快）；声音能直接复制也直接复制。
 * 用 Mediabunny（vendor/mediabunny，浏览器自带的 WebCodecs）在本地处理，文件不会上传。
 */
(function () {
  const LIB_URL = new URL('vendor/mediabunny/mediabunny.min.mjs?v=1', document.baseURI).href;
  const SR = 48000;          // 需要重新编码声音时的输出采样率
  const CHUNK = 4800;        // 每次写入 0.1 秒声音
  const FADE = 2;            // 结尾淡出秒数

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
  const isMedia = (f, re) => f && (f.type.startsWith('video/') || f.type.startsWith('audio/') || re.test(f.name || ''));
  const MEDIA_RE = /\.(mp4|m4v|mov|webm|mkv|avi|ts|mts|3gp|mp3|m4a|aac|wav|ogg|oga|opus|flac|wma|amr)$/i;

  class Canceled extends Error {}

  // 线性插值重采样到 SR，输出双声道
  class Resampler {
    constructor(rate) {
      this.step = rate / SR;
      this.buf = [new Float32Array(0), new Float32Array(0)];
      this.pos = 0;
    }
    push(chs) {
      const two = [chs[0], chs[1] || chs[0]];
      const buf = this.buf.map((b, c) => {
        const n = new Float32Array(b.length + two[c].length);
        n.set(b); n.set(two[c], b.length);
        return n;
      });
      const len = buf[0].length;
      if (this.step === 1) {
        this.buf = [new Float32Array(0), new Float32Array(0)];
        return buf;
      }
      const count = Math.max(0, Math.floor((len - 1 - this.pos) / this.step) + 1);
      const out = [new Float32Array(count), new Float32Array(count)];
      let p = this.pos;
      for (let i = 0; i < count; i++, p += this.step) {
        const i0 = Math.floor(p), f = p - i0;
        const i1 = Math.min(i0 + 1, len - 1);
        out[0][i] = buf[0][i0] * (1 - f) + buf[0][i1] * f;
        out[1][i] = buf[1][i0] * (1 - f) + buf[1][i1] * f;
      }
      const keep = Math.floor(p);
      this.pos = p - keep;
      this.buf = buf.map(b => b.slice(Math.min(keep, b.length)));
      return out;
    }
  }

  // 按需读取一条声音轨道的 PCM（48kHz 双声道），从 start 秒开始；读完以后补静音
  class PcmReader {
    constructor(MB, track, start) {
      this.it = new MB.AudioSampleSink(track).samples(start)[Symbol.asyncIterator]();
      this.start = start;
      this.rs = null;
      this.q = [new Float32Array(0), new Float32Array(0)];
      this.done = false;
      this.first = true;
    }
    async fill(n) {
      while (!this.done && this.q[0].length < n) {
        const { value: s, done } = await this.it.next();
        if (done) { this.done = true; break; }
        const nch = Math.min(2, s.numberOfChannels);
        let chs = [];
        for (let c = 0; c < nch; c++) {
          const a = new Float32Array(s.numberOfFrames);
          s.copyTo(a, { planeIndex: c, format: 'f32-planar' });
          chs.push(a);
        }
        if (!this.rs) this.rs = new Resampler(s.sampleRate);
        let lead = 0;
        if (this.first) {
          this.first = false;
          const d = s.timestamp - this.start;
          if (d < 0) { // 第一段跨过了开始点，切掉前面一截
            const cut = Math.min(s.numberOfFrames, Math.round(-d * s.sampleRate));
            chs = chs.map(a => a.subarray(cut));
          } else lead = Math.round(d * SR); // 开始点之后才有声音，前面补静音
        }
        s.close();
        const [L, R] = this.rs.push(chs);
        const len = this.q[0].length;
        this.q = this.q.map((b, c) => {
          const add = c ? R : L;
          const nb = new Float32Array(len + lead + add.length);
          nb.set(b); nb.set(add, len + lead);
          return nb;
        });
      }
    }
    // 读 n 帧，返回 [L, R]，不够就补 0
    async read(n) {
      await this.fill(n);
      const out = [new Float32Array(n), new Float32Array(n)];
      const k = Math.min(n, this.q[0].length);
      for (let c = 0; c < 2; c++) {
        out[c].set(this.q[c].subarray(0, k));
        this.q[c] = this.q[c].slice(k);
      }
      return out;
    }
    async close() {
      if (!this.done && this.it.return) { try { await this.it.return(); } catch (e) { /* 忽略 */ } }
    }
  }

  function render(container) {
    container.innerHTML = `
      <div class="crop-tool vaudio">
        <div class="vc-unsupported" id="vauUnsupported" hidden>
          当前浏览器不支持本地视频处理。请使用新版 <strong>Chrome</strong> 或 <strong>Edge</strong> 浏览器打开本页。
        </div>
        <div class="vau-grid">
          <section class="crop-pane">
            <div class="crop-pane-head"><strong>选择文件</strong></div>
            <div class="vau-slots">
              <label class="vau-slot" id="vauVSlot">
                <input type="file" accept="video/*,.mkv,.mov" id="vauVFile" hidden>
                <span class="vau-slot-icon">🎬</span>
                <span class="vau-slot-body">
                  <strong>视频</strong>
                  <span class="vau-slot-name" id="vauVName">点击选择视频，或拖到这里</span>
                  <span class="vau-slot-meta" id="vauVInfo"></span>
                </span>
              </label>
              <label class="vau-slot" id="vauASlot">
                <input type="file" accept="audio/*,video/*,.mp3,.m4a,.aac,.wav,.flac,.ogg,.opus" id="vauAFile" hidden>
                <span class="vau-slot-icon">🎵</span>
                <span class="vau-slot-body">
                  <strong>音频</strong>
                  <span class="vau-slot-name" id="vauAName">点击选择音频（MP3、M4A、WAV 等，也可以选一个视频只取它的声音）</span>
                  <span class="vau-slot-meta" id="vauAInfo"></span>
                </span>
              </label>
            </div>
            <div class="vau-compare" id="vauCompare"></div>

            <div class="vc-options">
              <label>视频原来的声音
                <select id="vauMode">
                  <option value="replace">去掉，换成新音频（推荐）</option>
                  <option value="mix">保留，和新音频混在一起</option>
                </select>
              </label>
              <div class="vau-vols" id="vauVols" hidden>
                <label>原声音量 <input type="range" id="vauVolOrig" min="0" max="200" step="5" value="100"> <span id="vauVolOrigV">100%</span></label>
                <label>新音频音量 <input type="range" id="vauVolNew" min="0" max="200" step="5" value="100"> <span id="vauVolNewV">100%</span></label>
              </div>
              <label>音频从第
                <input type="number" id="vauOffset" class="vau-num" min="0" step="0.1" value="0"> 秒开始用
                <span class="crop-hint vau-inline">（想跳过歌曲前奏可以填这里）</span>
              </label>
              <label class="vau-check"><input type="checkbox" id="vauFade"> 结尾淡出（最后 ${FADE} 秒声音慢慢变小，截断时不会太突然）</label>
              <label>保存格式
                <select id="vauFormat">
                  <option value="mp4">MP4（通用，推荐）</option>
                  <option value="webm">WebM</option>
                </select>
              </label>
            </div>
            <div class="vc-progress" id="vauProgress" hidden>
              <div class="vc-bar"><div id="vauBar"></div></div>
              <span id="vauPct">0%</span>
            </div>
            <div class="vc-msg" id="vauMsg">先选择一个视频和一个音频。音频比视频长时，多出来的部分会自动截掉。</div>
            <div class="crop-actions">
              <button type="button" class="crop-btn primary" id="vauRun" disabled>开始合成</button>
              <button type="button" class="crop-btn" id="vauCancel" hidden>取消</button>
            </div>
          </section>

          <section class="crop-pane">
            <div class="crop-pane-head">
              <strong>合成结果</strong>
              <span class="crop-pane-meta" id="vauResultInfo"></span>
            </div>
            <div class="vau-result">
              <div class="crop-hint" id="vauResultHint">点「开始合成」后，在这里预览</div>
              <video id="vauResult" controls playsinline hidden></video>
            </div>
            <div class="crop-actions">
              <button type="button" class="crop-btn primary" id="vauDownload" hidden>下载视频</button>
            </div>
          </section>
        </div>
      </div>
    `;

    const $ = id => container.querySelector('#' + id);
    const runBtn = $('vauRun'), cancelBtn = $('vauCancel'), dlBtn = $('vauDownload');
    const msg = $('vauMsg'), player = $('vauResult');

    const supported = typeof VideoEncoder !== 'undefined' && typeof AudioDecoder !== 'undefined';
    if (!supported) $('vauUnsupported').hidden = false;

    // v: {file, name, dur, hasAudio, codec}; a: {file, name, dur}
    let v = null, a = null;
    let running = null, result = null;
    let loadSeq = { v: 0, a: 0 };

    function setProgress(p) {
      p = Math.min(1, Math.max(0, p));
      $('vauBar').style.width = (p * 100).toFixed(1) + '%';
      $('vauPct').textContent = Math.floor(p * 100) + '%';
    }
    function clearResult() {
      if (result) {
        player.pause(); player.removeAttribute('src'); player.load();
        URL.revokeObjectURL(result.url);
      }
      result = null;
      player.hidden = true;
      $('vauResultHint').hidden = false;
      $('vauResultInfo').textContent = '';
      dlBtn.hidden = true;
    }

    function offset() { return Math.max(0, +$('vauOffset').value || 0); }

    function refresh() {
      const mix = $('vauMode').value === 'mix';
      $('vauVols').hidden = !mix;
      $('vauMode').disabled = !!(v && !v.hasAudio);
      if (v && !v.hasAudio) $('vauMode').value = 'replace';
      const cmp = $('vauCompare');
      cmp.className = 'vau-compare';
      if (v && a) {
        const left = Math.max(0, a.dur - offset());
        const d = left - v.dur;
        if (offset() >= a.dur) {
          cmp.textContent = `「从第几秒开始」超过了音频长度（${fmtTime(a.dur)}），请改小一点。`;
          cmp.classList.add('warn');
        } else if (d > 0.05) {
          cmp.textContent = `音频比视频长 ${fmtTime(d)}，多出来的部分会截掉，结果和视频一样长（${fmtTime(v.dur)}）。`;
        } else if (d < -0.05) {
          cmp.textContent = `音频比视频短 ${fmtTime(-d)}，音频放完后，视频最后 ${fmtTime(-d)} 没有新声音` +
            (mix ? '（只有原声）。' : '（静音）。');
          cmp.classList.add('warn');
        } else {
          cmp.textContent = '音频和视频一样长。';
        }
      } else cmp.textContent = '';
      runBtn.disabled = !!running || !v || !a || offset() >= a.dur;
    }

    async function probe(f) {
      const MB = await loadLib();
      const input = new MB.Input({ source: new MB.BlobSource(f), formats: MB.ALL_FORMATS });
      try {
        const vt = await input.getPrimaryVideoTrack();
        const at = await input.getPrimaryAudioTrack();
        const info = { vt: null, at: null };
        if (vt) {
          const t0 = await vt.getFirstTimestamp();
          info.vt = { w: vt.displayWidth, h: vt.displayHeight, codec: vt.codec, dur: (await vt.computeDuration()) - Math.max(0, t0) };
        }
        if (at) {
          const t0 = await at.getFirstTimestamp();
          info.at = { codec: at.codec, dur: (await at.computeDuration()) - Math.max(0, t0) };
        }
        return info;
      } finally { input.dispose(); }
    }

    async function loadVideo(f) {
      if (!f || running) return;
      if (!isMedia(f, MEDIA_RE)) { alert('请选择视频文件'); return; }
      const seq = ++loadSeq.v;
      clearResult();
      v = null; refresh();
      $('vauVName').textContent = f.name || '视频';
      $('vauVInfo').textContent = '正在读取…';
      $('vauVSlot').classList.add('filled');
      try {
        const info = await probe(f);
        if (seq !== loadSeq.v) return;
        if (!info.vt) { $('vauVInfo').textContent = '这个文件里没有画面，请选一个视频'; return; }
        v = { file: f, name: (f.name || 'video').replace(/\.[^.]+$/, '') || 'video', dur: info.vt.dur, hasAudio: !!info.at, codec: info.vt.codec };
        $('vauVInfo').textContent = `${info.vt.w} × ${info.vt.h} · ${fmtTime(v.dur)} · ${fmtSize(f.size)}` +
          (info.at ? '' : ' · 原视频没有声音');
        // 画面能直接复制的格式优先
        $('vauFormat').value = info.vt.codec === 'vp8' || (/webm/i.test(f.type) || /\.webm$/i.test(f.name || '')) && info.vt.codec !== 'avc' && info.vt.codec !== 'hevc' ? 'webm' : 'mp4';
      } catch (err) {
        if (seq !== loadSeq.v) return;
        $('vauVInfo').textContent = '读取失败：' + (err && err.message || err);
      }
      refresh();
    }

    async function loadAudio(f) {
      if (!f || running) return;
      if (!isMedia(f, MEDIA_RE)) { alert('请选择音频文件'); return; }
      const seq = ++loadSeq.a;
      clearResult();
      a = null; refresh();
      $('vauAName').textContent = f.name || '音频';
      $('vauAInfo').textContent = '正在读取…';
      $('vauASlot').classList.add('filled');
      try {
        const info = await probe(f);
        if (seq !== loadSeq.a) return;
        if (!info.at) { $('vauAInfo').textContent = '这个文件里没有声音，请换一个'; return; }
        a = { file: f, dur: info.at.dur };
        $('vauAInfo').textContent = `${fmtTime(a.dur)} · ${fmtSize(f.size)}`;
      } catch (err) {
        if (seq !== loadSeq.a) return;
        $('vauAInfo').textContent = '读取失败（浏览器可能不认识这种格式，可以换成 MP3 / M4A / WAV 试试）';
      }
      refresh();
    }

    $('vauVFile').addEventListener('change', () => loadVideo($('vauVFile').files[0]));
    $('vauAFile').addEventListener('change', () => loadAudio($('vauAFile').files[0]));
    ['vauVFile', 'vauAFile'].forEach(id => $(id).addEventListener('click', e => {
      if (running) e.preventDefault(); else e.target.value = '';
    }));

    // 拖放：拖到某个框就是那个；拖到别处按文件类型判断
    ['dragenter', 'dragover'].forEach(ev => container.addEventListener(ev, e => e.preventDefault()));
    container.addEventListener('drop', e => {
      e.preventDefault();
      const files = [...e.dataTransfer.files];
      if (!files.length) return;
      const slot = e.target.closest && e.target.closest('.vau-slot');
      if (slot && files.length === 1) {
        if (slot.id === 'vauVSlot') loadVideo(files[0]); else loadAudio(files[0]);
        return;
      }
      for (const f of files.slice(0, 2)) {
        const isAudio = f.type.startsWith('audio/') || /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|wma|amr)$/i.test(f.name || '');
        if (isAudio) loadAudio(f); else loadVideo(f);
      }
    });

    $('vauMode').addEventListener('change', () => { clearResult(); refresh(); });
    $('vauOffset').addEventListener('input', () => { clearResult(); refresh(); });
    ['vauFade', 'vauFormat'].forEach(id => $(id).addEventListener('change', clearResult));
    [['vauVolOrig', 'vauVolOrigV'], ['vauVolNew', 'vauVolNewV']].forEach(([id, out]) => {
      $(id).addEventListener('input', () => { $(out).textContent = $(id).value + '%'; clearResult(); });
    });

    // ---------- 合成 ----------
    async function run() {
      if (running || !v || !a) return;
      if (!supported) { msg.textContent = '当前浏览器不支持本地视频处理，请使用新版 Chrome 或 Edge。'; return; }
      clearResult();
      runBtn.disabled = true;
      cancelBtn.hidden = false;
      $('vauProgress').hidden = false;
      container.classList.add('vau-busy');
      setProgress(0);
      msg.textContent = '正在加载处理组件…';

      const started = performance.now();
      let canceled = false, output = null;
      const inputs = [], readers = [];
      running = { cancel() { canceled = true; } };
      const check = () => { if (canceled) throw new Canceled(); };

      try {
        const MB = await loadLib();
        const ext = $('vauFormat').value;
        const mix = $('vauMode').value === 'mix' && v.hasAudio;
        const fade = $('vauFade').checked;
        const off = offset();
        const gNew = mix ? +$('vauVolNew').value / 100 : 1;
        const gOrig = +$('vauVolOrig').value / 100;

        const vIn = new MB.Input({ source: new MB.BlobSource(v.file), formats: MB.ALL_FORMATS });
        const aIn = new MB.Input({ source: new MB.BlobSource(a.file), formats: MB.ALL_FORMATS });
        inputs.push(vIn, aIn);
        const vt = await vIn.getPrimaryVideoTrack();
        const at = await aIn.getPrimaryAudioTrack();
        if (!vt) throw new Error('视频里没有画面');
        if (!at) throw new Error('音频文件里没有声音');

        const vt0 = Math.max(0, await vt.getFirstTimestamp());
        const vDur = (await vt.computeDuration()) - vt0;
        const at0 = Math.max(0, await at.getFirstTimestamp());
        const aStart = at0 + off;
        const aEnd = await at.computeDuration();
        const newLen = Math.min(vDur, Math.max(0, aEnd - aStart)); // 新音频在结果里占多长

        const format = ext === 'webm' ? new MB.WebMOutputFormat() : new MB.Mp4OutputFormat({ fastStart: 'in-memory' });
        output = new MB.Output({ format, target: new MB.BufferTarget() });

        // 画面：能直接复制就复制
        const vCfg = await vt.getDecoderConfig();
        const copyVideo = !!vt.codec && format.getSupportedVideoCodecs().includes(vt.codec) && !!vCfg;
        let videoSource;
        if (copyVideo) {
          videoSource = new MB.EncodedVideoPacketSource(vt.codec);
          output.addVideoTrack(videoSource, { rotation: vt.rotation || 0 });
        } else {
          if (!(await vt.canDecode())) throw new Error('浏览器不能解码这个视频的画面');
          const vCodec = await MB.getFirstEncodableVideoCodec(format.getSupportedVideoCodecs(), { width: vt.codedWidth, height: vt.codedHeight });
          if (!vCodec) throw new Error('浏览器没有可用的视频编码器，可以试试换一种保存格式');
          videoSource = new MB.VideoSampleSource({ codec: vCodec, quality: MB.QUALITY_HIGH });
          output.addVideoTrack(videoSource, { rotation: vt.rotation || 0 });
        }

        // 声音：只换声音、不淡出、编码适合这个格式时直接复制，否则解码后重新编码
        const copyable = ext === 'webm' ? ['opus', 'vorbis'] : ['aac', 'mp3'];
        const copyAudio = !mix && !fade && !!at.codec && copyable.includes(at.codec) &&
          format.getSupportedAudioCodecs().includes(at.codec) && !!(await at.getDecoderConfig());
        let audioSource, aCodec = at.codec;
        const origAt = mix ? await vIn.getPrimaryAudioTrack() : null;
        if (copyAudio) {
          audioSource = new MB.EncodedAudioPacketSource(at.codec);
        } else {
          if (!(await at.canDecode())) throw new Error('浏览器不能解码这个音频，可以换成 MP3 / M4A / WAV 试试');
          if (origAt && !(await origAt.canDecode())) throw new Error('浏览器不能解码视频原来的声音，可以选择「去掉原声」');
          const prefer = ext === 'webm' ? ['opus', 'vorbis'] : ['aac', 'mp3', 'opus'];
          aCodec = await MB.getFirstEncodableAudioCodec(prefer.filter(c => format.getSupportedAudioCodecs().includes(c)), {
            numberOfChannels: 2, sampleRate: SR
          });
          if (!aCodec) throw new Error('浏览器没有可用的声音编码器，可以试试换一种保存格式');
          audioSource = new MB.AudioSampleSource({ codec: aCodec, quality: MB.QUALITY_HIGH });
        }
        output.addAudioTrack(audioSource);
        await output.start();

        msg.textContent = '正在合成（' + (copyVideo ? '画面直接复制，不损失画质' : '画面需要重新编码，会慢一些') + '，' +
          (copyAudio ? '声音直接复制' : '声音重新编码') + '）…';

        let vDone = 0, aDone = 0;
        const report = () => setProgress(Math.min(vDone, aDone) / Math.max(0.01, vDur) * 0.98);

        const videoJob = (async () => {
          if (copyVideo) {
            const sink = new MB.EncodedPacketSink(vt);
            const meta = { decoderConfig: vCfg };
            let first = true;
            for await (const p of sink.packets()) {
              check();
              const t = p.timestamp - vt0;
              await videoSource.add(p.clone({ timestamp: Math.max(t, 0) }), first ? meta : undefined);
              first = false;
              vDone = Math.max(vDone, t + p.duration); report();
            }
          } else {
            const sink = new MB.VideoSampleSink(vt);
            for await (const s of sink.samples()) {
              if (canceled) { s.close(); break; }
              const t = Math.max(0, s.timestamp - vt0);
              s.setTimestamp(t);
              await videoSource.add(s);
              s.close();
              vDone = t; report();
            }
          }
          check();
          vDone = vDur; report();
          videoSource.close();
        })();

        const audioJob = (async () => {
          if (copyAudio) {
            const sink = new MB.EncodedPacketSink(at);
            const meta = { decoderConfig: await at.getDecoderConfig() };
            let first = true;
            const start = await sink.getPacket(aStart) || await sink.getFirstPacket();
            const cutAt = vDur - 0.001;
            if (start) {
              for await (const p of sink.packets(start)) {
                check();
                const t = p.timestamp - aStart;
                if (t < -0.001) continue;
                if (t >= cutAt) break; // 超出视频长度的部分截掉
                await audioSource.add(p.clone({ timestamp: Math.max(0, t) }), first ? meta : undefined);
                first = false;
                aDone = t + p.duration; report();
              }
            }
          } else {
            const nr = new PcmReader(MB, at, aStart); readers.push(nr);
            const or = origAt ? new PcmReader(MB, origAt, Math.max(0, await origAt.getFirstTimestamp())) : null;
            if (or) readers.push(or);
            const total = Math.round(vDur * SR);
            const newFrames = Math.round(newLen * SR);
            // 只有原声时，写到视频结尾；否则写到新音频结束为止
            const limit = or ? total : newFrames;
            const fadeFrames = fade ? Math.min(Math.round(FADE * SR), newFrames) : 0;
            const fadeStart = newFrames - fadeFrames;
            for (let pos = 0; pos < limit; pos += CHUNK) {
              check();
              const n = Math.min(CHUNK, limit - pos);
              const data = new Float32Array(n * 2);
              const L = data.subarray(0, n), R = data.subarray(n);
              if (pos < newFrames) {
                const [nl, nrr] = await nr.read(n);
                for (let i = 0; i < n; i++) {
                  const k = pos + i;
                  let g = k < newFrames ? gNew : 0;
                  if (fadeFrames && k >= fadeStart) g *= Math.max(0, (newFrames - k) / fadeFrames);
                  L[i] = nl[i] * g; R[i] = nrr[i] * g;
                }
              }
              if (or) {
                const [ol, orr] = await or.read(n);
                for (let i = 0; i < n; i++) { L[i] += ol[i] * gOrig; R[i] += orr[i] * gOrig; }
              }
              if (mix || gNew > 1) {
                for (let i = 0; i < n * 2; i++) data[i] = data[i] > 1 ? 1 : data[i] < -1 ? -1 : data[i];
              }
              const s = new MB.AudioSample({ data, format: 'f32-planar', numberOfChannels: 2, sampleRate: SR, timestamp: pos / SR });
              await audioSource.add(s);
              s.close();
              aDone = (pos + n) / SR; report();
            }
          }
          check();
          aDone = vDur; report();
          audioSource.close();
        })();

        await Promise.all([videoJob, audioJob]);
        check();
        msg.textContent = '正在生成文件…';
        await output.finalize();

        const blob = new Blob([output.target.buffer], { type: format.mimeType });
        result = { blob, url: URL.createObjectURL(blob), ext };
        player.src = result.url;
        player.hidden = false;
        $('vauResultHint').hidden = true;
        $('vauResultInfo').textContent = `${fmtTime(vDur)} · ${fmtSize(blob.size)}`;
        dlBtn.hidden = false;
        setProgress(1);
        const secs = ((performance.now() - started) / 1000).toFixed(1);
        msg.textContent = `完成，用时 ${secs} 秒。` +
          (copyVideo ? '画面直接复制（画质无损）。' : '画面已重新编码。') +
          (copyAudio ? '声音直接复制（音质无损）。' : `声音已编码为 ${aCodec}。`);
      } catch (err) {
        if (output && output.state !== 'finalized' && output.state !== 'canceled') {
          try { await output.cancel(); } catch (e) { /* 忽略 */ }
        }
        if (err instanceof Canceled || canceled) {
          msg.textContent = '已取消。';
          $('vauProgress').hidden = true;
        } else {
          console.error(err);
          msg.textContent = '合成失败：' + (err && err.message || err);
        }
      } finally {
        for (const r of readers) await r.close();
        inputs.forEach(i => { try { i.dispose(); } catch (e) { /* 已释放 */ } });
        running = null;
        cancelBtn.hidden = true;
        container.classList.remove('vau-busy');
        refresh();
      }
    }

    runBtn.addEventListener('click', run);
    cancelBtn.addEventListener('click', () => { if (running) running.cancel(); });
    dlBtn.addEventListener('click', () => {
      if (result && v) saveBlob(result.blob, `${v.name}_with_audio.${result.ext}`);
    });

    // 离开页面时停止处理、释放内存
    const obs = new MutationObserver(() => {
      if (!container.isConnected) {
        obs.disconnect();
        if (running) running.cancel();
        clearResult();
      }
    });
    obs.observe(document.getElementById('content') || document.body, { childList: true });
  }

  const mod = MODULES.find(m => m.id === 'video');
  if (mod) {
    mod.tools.push({
      id: 'video-audio',
      name: '视频配音频',
      desc: '给视频换上一段音频（配乐/配音）：音频比视频长会自动截掉，可保留原声混音、结尾淡出',
      render
    });
  }
})();
