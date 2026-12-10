(function () {
  'use strict';

  const AudioEngine = {
    ctx: null,
    buffer: null,
    mono: null,
    regions: [],
    detected: [],
    meta: null,
    playSource: null,
    toneOsc: null,

    ensureCtx() {
      if (!this.ctx) {
        const C = window.AudioContext || window.webkitAudioContext;
        this.ctx = new C();
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    },

    // Reads WAV chunks without decoding audio: Slicex cue points, sampler unity note.
    parseWavMeta(arrayBuffer) {
      if (arrayBuffer.byteLength < 12) return null;
      const dv = new DataView(arrayBuffer);
      const tag = o => String.fromCharCode(
        dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
      if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
      let o = 12, sampleRate = null, unity = null;
      const cues = [];
      while (o + 8 <= dv.byteLength) {
        const id = tag(o), size = dv.getUint32(o + 4, true);
        if (id === 'fmt ') sampleRate = dv.getUint32(o + 12, true);
        else if (id === 'cue ') {
          const n = dv.getUint32(o + 8, true);
          for (let i = 0; i < n; i++) {
            const base = o + 12 + i * 24;
            if (base + 24 > dv.byteLength) break;
            cues.push(dv.getUint32(base + 20, true));
          }
        } else if (id === 'inst') {
          unity = dv.getUint8(o + 8);
        } else if (id === 'smpl') {
          const note = dv.getUint32(o + 20, true);
          if (unity === null) unity = note;
        }
        o += 8 + size + (size & 1);
      }
      return { sampleRate, cues, unityNote: unity };
    },

    regionsFromCues(cues, scale, total) {
      const starts = cues
        .map(c => Math.round(c * scale))
        .filter(v => v >= 0 && v < total);
      const out = [];
      for (let i = 0; i < starts.length; i++) {
        const a = starts[i];
        const b = i + 1 < starts.length ? starts[i + 1] : total;
        if (b - a > 64) out.push({ start: a, end: b });
      }
      return out;
    },

    async decodeFile(file, targetRate, sliceOpts) {
      const ctx = this.ensureCtx();
      const raw = await file.arrayBuffer();
      let meta = null;
      try { meta = this.parseWavMeta(raw); } catch (e) { meta = null; }
      const decoded = await ctx.decodeAudioData(raw.slice(0));
      let buf = decoded;
      if (targetRate && decoded.sampleRate !== targetRate) {
        const O = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        const off = new O(Math.min(2, decoded.numberOfChannels), Math.ceil(decoded.duration * targetRate), targetRate);
        const src = off.createBufferSource();
        src.buffer = decoded;
        src.connect(off.destination);
        src.start();
        buf = await off.startRendering();
      }
      this.buffer = buf;
      this.mono = this.toMono(buf);
      this.meta = meta;
      this.analyze(sliceOpts || {});
      return buf;
    },

    toMono(buf) {
      const n = buf.length, ch = buf.numberOfChannels;
      const out = new Float32Array(n);
      for (let c = 0; c < ch; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < n; i++) out[i] += d[i] / ch;
      }
      return out;
    },

    findRegions() {
      const mono = this.mono, rate = this.buffer.sampleRate;
      const win = Math.max(1, Math.floor(rate * 0.03));
      const quiet = new Uint8Array(Math.floor(mono.length / win));
      for (let w = 0; w < quiet.length; w++) {
        let sum = 0;
        const base = w * win;
        for (let i = 0; i < win; i++) {
          const v = mono[base + i] || 0;
          sum += v * v;
        }
        quiet[w] = (Math.sqrt(sum / win) < 0.004) ? 1 : 0;
      }
      const cuts = [];
      let s = -1;
      for (let i = 0; i <= quiet.length; i++) {
        const q = i < quiet.length ? quiet[i] : 0;
        if (q && s < 0) s = i;
        if (!q && s >= 0) {
          if ((i - s) * win >= rate * 0.15) cuts.push(Math.floor((s + i) / 2) * win);
          s = -1;
        }
      }
      const points = [0, ...cuts, mono.length];
      const out = [];
      for (let i = 0; i < points.length - 1; i++) {
        let a = points[i], b = points[i + 1];
        if (b - a < rate * 0.04) continue;
        let x = a;
        while (x < b && Math.abs(mono[x]) < 0.0025) x++;
        let y = b - 1;
        while (y > x && Math.abs(mono[y]) < 0.0025) y--;
        const margin = Math.round(rate * 0.01);
        x = Math.max(a, x - margin);
        y = Math.min(b, y + margin);
        if (y - x < rate * 0.03) continue;
        out.push({ start: x, end: y });
      }
      return out;
    },

    detectPitch(start, end) {
      const mono = this.mono, rate = this.buffer.sampleRate;
      const span = Math.min(end - start, 4096);
      if (span < 1024) return null;
      const off = start + Math.floor((end - start - span) / 2);
      let mean = 0;
      for (let i = 0; i < span; i++) mean += mono[off + i];
      mean /= span;
      const minLag = Math.max(2, Math.floor(rate / 1000));
      const maxLag = Math.min(Math.floor(rate / 55), Math.floor(span / 2));
      let best = 0, bestLag = 0;
      for (let lag = minLag; lag <= maxLag; lag++) {
        let c = 0, n = 0;
        for (let i = 0; i < span - lag; i += 2) {
          c += (mono[off + i] - mean) * (mono[off + i + lag] - mean);
          n++;
        }
        c /= n || 1;
        if (c > best) { best = c; bestLag = lag; }
      }
      if (!bestLag || best <= 0) return null;
      const hz = rate / bestLag;
      const midi = 69 + 12 * Math.log2(hz / 440);
      if (!isFinite(midi) || midi < 12 || midi > 120) return null;
      return { hz, midi, note: Math.round(midi) };
    },

    // Onset detection, the browser equivalent of FL Mobile's auto-slice knob:
    // watches the RMS envelope rise and cuts at each sharp attack.
    findOnsets(sensitivity = 1) {
      const mono = this.mono, rate = this.buffer.sampleRate;
      const win = Math.max(64, Math.round(rate * 0.01));
      const n = Math.floor(mono.length / win);
      if (n < 8) return [];
      const env = new Float32Array(n);
      for (let w = 0; w < n; w++) {
        let sum = 0;
        const base = w * win;
        for (let i = 0; i < win; i++) {
          const v = mono[base + i] || 0;
          sum += v * v;
        }
        env[w] = Math.sqrt(sum / win);
      }
      // Positive rise of the log envelope = onset strength.
      const diff = new Float32Array(n);
      for (let w = 1; w < n; w++) {
        const a = Math.log(env[w - 1] + 1e-6);
        const b = Math.log(env[w] + 1e-6);
        diff[w] = Math.max(0, b - a);
      }
      // Smooth over ~30 ms so single-window spikes don't win.
      const sm = Math.max(1, Math.round(0.03 * rate / win));
      const smooth = new Float32Array(n);
      for (let w = 0; w < n; w++) {
        let s = 0, c = 0;
        for (let k = Math.max(0, w - sm); k <= Math.min(n - 1, w + sm); k++) { s += diff[k]; c++; }
        smooth[w] = s / c;
      }
      let mean = 0;
      for (let w = 0; w < n; w++) mean += smooth[w];
      mean /= n;
      let varSum = 0;
      for (let w = 0; w < n; w++) varSum += (smooth[w] - mean) ** 2;
      const std = Math.sqrt(varSum / n);
      const thr = Math.max(1e-4, (mean + 1.2 * std) / Math.max(0.2, sensitivity));
      const minGap = Math.round(0.08 * rate / win);
      const onsets = [];
      let last = -minGap;
      for (let w = 1; w < n - 1; w++) {
        if (smooth[w] < thr) continue;
        if (smooth[w] < smooth[w - 1] || smooth[w] < smooth[w + 1]) continue;
        if (w - last < minGap) {
          if (onsets.length && smooth[w] > smooth[onsets[onsets.length - 1]]) onsets[onsets.length - 1] = w;
          last = w;
          continue;
        }
        onsets.push(w);
        last = w;
      }
      // Back off a hair so the attack transient is included.
      const pre = Math.round(0.01 * rate);
      return onsets.map(w => Math.max(0, w * win - pre));
    },

    regionsFromOnsets(onsets) {
      const total = this.buffer.length;
      const out = [];
      const points = [0, ...onsets.filter(o => o > 64), total];
      for (let i = 0; i < points.length - 1; i++) {
        const a = points[i], b = points[i + 1];
        if (b - a > 64) out.push({ start: a, end: b });
      }
      return out;
    },

    analyze(opts = {}) {
      const meta = this.meta;
      const method = opts.method || 'auto';
      const sensitivity = Number(opts.sensitivity) || 1;
      let regions = null;
      let used = null;
      const hasCues = meta && meta.cues && meta.cues.length > 1 && meta.sampleRate;
      if ((method === 'auto' || method === 'markers') && hasCues) {
        const scale = this.buffer.sampleRate / meta.sampleRate;
        regions = this.regionsFromCues(meta.cues, scale, this.buffer.length);
        used = 'markers';
      }
      if ((!regions || !regions.length) && (method === 'auto' || method === 'onsets')) {
        const onsets = this.findOnsets(sensitivity);
        const byOnset = this.regionsFromOnsets(onsets);
        if (byOnset.length) {
          regions = byOnset;
          used = 'onsets';
        }
      }
      if (!regions || !regions.length) {
        regions = this.findRegions();
        used = 'silence';
      }
      this.regions = regions;
      this.sliceMethod = used;
      this.detected = this.regions.map(r => this.detectPitch(r.start, r.end));
      return { regions: this.regions, detected: this.detected, method: used };
    },

    extractStereo(start, end, mono) {
      const buf = this.buffer;
      const ch = buf.numberOfChannels;
      const n = Math.max(0, end - start);
      const l = buf.getChannelData(0);
      const r = ch > 1 ? buf.getChannelData(1) : l;
      const out = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        let L = l[start + i] || 0;
        let R = (ch > 1 ? r[start + i] : L) || 0;
        if (mono) { const m = (L + R) * 0.5; L = R = m; }
        out[i * 2] = L;
        out[i * 2 + 1] = R;
      }
      return out;
    },

    stopAll() {
      if (this.playSource) { try { this.playSource.stop(); } catch (e) {} this.playSource = null; }
      if (this.toneOsc) { try { this.toneOsc.stop(); } catch (e) {} this.toneOsc = null; }
      this.active = null;
    },

    play(start, end, token) {
      const ctx = this.ensureCtx();
      if (this.playSource) { try { this.playSource.stop(); } catch (e) {} }
      if (this.toneOsc) { try { this.toneOsc.stop(); } catch (e) {} this.toneOsc = null; }
      const src = ctx.createBufferSource();
      src.buffer = this.buffer;
      src.connect(ctx.destination);
      src.onended = () => { if (this.active === token) this.active = null; };
      src.start(0, start / this.buffer.sampleRate, Math.max(0.02, (end - start) / this.buffer.sampleRate));
      this.playSource = src;
      this.active = token;
    },

    playTone(midi, seconds = 0.7, token) {
      const ctx = this.ensureCtx();
      if (this.toneOsc) { try { this.toneOsc.stop(); } catch (e) {} }
      if (this.playSource) { try { this.playSource.stop(); } catch (e) {} this.playSource = null; }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
      const t = ctx.currentTime;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.16, t + 0.01);
      gain.gain.setValueAtTime(0.16, t + Math.max(0.05, seconds - 0.08));
      gain.gain.linearRampToValueAtTime(0, t + seconds);
      osc.onended = () => { if (this.active === token) this.active = null; };
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + seconds + 0.02);
      this.toneOsc = osc;
      this.active = token;
    }
  };

  window.AudioEngine = AudioEngine;
})();
