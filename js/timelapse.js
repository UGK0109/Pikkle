/* Dance Party - time-lapse recorder
 *
 * During the dance: every `intervalMs` (4x -> 133ms, 8x -> 250ms) the current
 * camera frame + light watermark is drawn on a dedicated timelapse <canvas>
 * and stored as a JPEG frame.
 * After the dance: the stored frames are replayed on the same <canvas> at
 * 30fps and recorded with `canvas.captureStream(30)` + MediaRecorder, which
 * yields a real speed-up video (a 60s dance becomes ~15s at 4x, ~7.5s at 8x).
 */
(function () {
  'use strict';
  const DP = (window.DP = window.DP || {});
  const sleep = (ms) => new Promise((res) => setTimeout(res, Math.max(0, ms)));

  function pickWebmMime() {
    if (typeof MediaRecorder === 'undefined') return null;
    const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    for (const c of candidates) {
      try {
        if (MediaRecorder.isTypeSupported(c)) return c;
      } catch (e) { /* ignore */ }
    }
    return '';
  }

  class TimelapseRecorder {
    constructor(canvas, opts) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.intervalMs = (opts && opts.intervalMs) || 133;
      this.onFrame = (opts && opts.onFrame) || null;
      this.frames = [];
      this.timer = null;
      this.paused = false;
      this.running = false;
      this.drawFn = null;
      this.building = false;
      this.lastBuild = null;
    }

    start(drawFn) {
      this.drawFn = drawFn;
      this.frames = [];
      this.running = true;
      this.paused = false;
      this.building = false;
      this.lastBuild = null;
      if (this.timer) clearInterval(this.timer);
      this.capture();
      this.timer = setInterval(() => this.capture(), this.intervalMs);
    }

    capture() {
      if (!this.running || this.paused || !this.drawFn) return;
      try {
        this.drawFn(this.ctx, this.canvas.width, this.canvas.height);
        const url = this.canvas.toDataURL('image/jpeg', 0.72);
        this.frames.push(url);
        if (this.onFrame) this.onFrame(this.frames.length);
      } catch (e) {
        // one failed frame should never break the game
      }
    }

    pause() { this.paused = true; }
    resume() { this.paused = false; if (this.running) this.capture(); }

    stop() {
      this.running = false;
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      return this.frames.length;
    }

    clear() { this.frames = []; }

    /**
     * Replay the stored frames at `fps` on the canvas and record via MediaRecorder.
     * @returns {Promise<{blob: Blob|null, mime: string|null, frames: number, durationMs: number}>}
     */
    async buildVideo(opts) {
      const fps = (opts && opts.fps) || 30;
      const onProgress = (opts && opts.onProgress) || null;
      const frames = this.frames.slice();
      const meta = { blob: null, mime: null, frames: frames.length, durationMs: 0 };
      if (this.building) return this.lastBuild || meta;
      if (!frames.length) return meta;

      const hasCapture = typeof this.canvas.captureStream === 'function' && typeof MediaRecorder !== 'undefined';
      if (!hasCapture) return meta;

      this.building = true;
      const canvas = this.canvas;
      const ctx = this.ctx;
      const w = canvas.width, h = canvas.height;
      const frameMs = 1000 / fps;
      const mime = pickWebmMime();
      let rec = null;
      let stream = null;
      try {
        stream = canvas.captureStream(fps);
        const options = { videoBitsPerSecond: 4500000 };
        if (mime) options.mimeType = mime;
        rec = new MediaRecorder(stream, options);
        const chunks = [];
        rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
        const stopped = new Promise((resolve) => { rec.onstop = resolve; });
        rec.start(250);

        const loadFrame = (i) =>
          new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('frame decode failed'));
            img.src = frames[i];
          });

        const t0 = performance.now() + 80;
        let pending = loadFrame(0);
        for (let i = 0; i < frames.length; i++) {
          const img = await pending;
          pending = i + 1 < frames.length ? loadFrame(i + 1) : null;
          const target = t0 + i * frameMs;
          const wait = target - performance.now();
          if (wait > 0) await sleep(wait);
          ctx.fillStyle = '#12082a';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          if (onProgress) onProgress((i + 1) / frames.length);
          // let the captureStream pick up the change
          if (wait > 6) await sleep(0);
        }
        await sleep(Math.max(140, frameMs * 3));
        rec.stop();
        await stopped;
        const outMime = (rec.mimeType || mime || 'video/webm').split(';')[0] || 'video/webm';
        meta.blob = new Blob(chunks, { type: outMime });
        meta.mime = outMime;
        meta.durationMs = Math.round((frames.length + 3) * frameMs);
      } catch (e) {
        console.warn('timelapse build failed', e);
        try { if (rec && rec.state !== 'inactive') rec.stop(); } catch (e2) { /* ignore */ }
        meta.error = String((e && e.message) || e);
      } finally {
        try { if (stream) stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
        this.building = false;
        this.lastBuild = meta;
      }
      return meta;
    }
  }

  DP.timelapse = { TimelapseRecorder, pickWebmMime };
})();
