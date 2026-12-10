(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const NOTE_OPTS = Array.from({ length: 128 }, (_, m) => `<option value="${m}">${DWP.noteName(m)}</option>`).join('');
  const state = { file: null, rowNotes: [], generated: null, name: '' };
  const el = {
    fileInput: $('fileInput'), dropZone: $('dropZone'), fileInfo: $('fileInfo'),
    bpm: $('bpm'), instrumentName: $('instrumentName'),
    lowNote: $('lowNote'), highNote: $('highNote'),
    sliceMethod: $('sliceMethod'), sensitivity: $('sensitivity'), sensitivityOut: $('sensitivityOut'),
    waveCanvas: $('waveCanvas'),
    noteTableBody: $('noteTableBody'), redetectBtn: $('redetectBtn'), mapBtn: $('mapBtn'),
    keysPerZone: $('keysPerZone'), velocityLayers: $('velocityLayers'),
    rootOffset: $('rootOffset'), maxLength: $('maxLength'),
    resample: $('resample'), bitDepth: $('bitDepth'), channels: $('channels'),
    normalize: $('normalize'), declick: $('declick'),
    loopEnable: $('loopEnable'), loopStart: $('loopStart'), loopLength: $('loopLength'),
    generateBtn: $('generateBtn'), downloadBtn: $('downloadBtn'),
    status: $('status'), summary: $('summary'),
    previewName: $('previewName'), keyboard: $('keyboard'), stats: $('stats')
  };

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  function setStatus(text, kind) {
    el.status.textContent = text;
    el.status.className = 'status' + (kind ? ' ' + kind : '');
  }
  function fillNoteSelect(sel, value) {
    sel.innerHTML = NOTE_OPTS;
    sel.value = String(value);
  }
  function fmtSize(bytes) { return (bytes / 1048576).toFixed(2) + ' MB'; }

  function autoRange() {
    const regions = AudioEngine.regions;
    const detected = AudioEngine.detected;
    const meta = AudioEngine.meta;
    const vals = detected.map(d => d ? d.note : null).filter(v => v !== null);
    let low = 60;
    if (meta && meta.cues && meta.cues.length > 1 && regions.length) {
      // Slicex export: slices are already cut and the file carries its own root note.
      if (Number.isFinite(meta.unityNote)) low = meta.unityNote;
      else if (vals.length) low = Math.min(...vals);
    } else if (vals.length) {
      const lo = Math.min(...vals), hi = Math.max(...vals);
      if (hi - lo + 1 === regions.length) low = lo;
    }
    const high = Math.min(127, low + Math.max(0, regions.length - 1));
    state.rowNotes = regions.map((_, i) => clamp(low + i, 0, 127));
    fillNoteSelect(el.lowNote, low);
    fillNoteSelect(el.highNote, high);
  }

  function mapFromLow() {
    if (!AudioEngine.regions.length) return;
    const low = num(el.lowNote.value, 60);
    state.rowNotes = AudioEngine.regions.map((_, i) => clamp(low + i, 0, 127));
    applyNotes(0);
    setStatus(`Mapped ${state.rowNotes.length} slices from ${DWP.noteName(state.rowNotes[0])} to ${DWP.noteName(state.rowNotes[state.rowNotes.length - 1])}.`, 'ok');
  }

  function renderTable() {
    const regions = AudioEngine.regions;
    if (!regions.length) {
      el.noteTableBody.innerHTML = '<tr><td colspan="4" class="empty">No note slices detected.</td></tr>';
      return;
    }
    const rate = AudioEngine.buffer ? AudioEngine.buffer.sampleRate : 44100;
    const rows = regions.map((r, i) => {
      const note = state.rowNotes[i] ?? 60;
      const t = `${(r.start / rate).toFixed(2)}–${(r.end / rate).toFixed(2)}s`;
      return `<tr>
        <td class="idx">${i + 1}</td>
        <td class="time">${t}</td>
        <td><select data-index="${i}" class="row-note">${NOTE_OPTS}</select></td>
        <td class="actions">
          <button class="play" data-index="${i}" title="Audition slice">▶</button>
          <button class="tone" data-index="${i}" title="Play selected note">♪</button>
        </td>
      </tr>`;
    }).join('');
    el.noteTableBody.innerHTML = rows;
    el.noteTableBody.querySelectorAll('select.row-note').forEach((sel, i) => {
      sel.value = String(state.rowNotes[i] ?? 60);
    });
  }

  function updatePreview() {
    const notes = state.rowNotes.filter(n => Number.isFinite(n));
    const name = el.instrumentName.value.trim() || 'Instrument';
    el.previewName.textContent = name;
    const rate = AudioEngine.buffer ? AudioEngine.buffer.sampleRate : 44100;
    const chanBytes = el.channels.value === 'mono' ? 2 : 4;
    let bytes = 4096;
    const kpz = clamp(num(el.keysPerZone.value, 1), 1, 12);
    for (let i = 0; i < AudioEngine.regions.length; i += kpz) {
      const r = AudioEngine.regions[i];
      bytes += (r.end - r.start) * chanBytes + 2048;
    }
    const lo = notes.length ? Math.min(...notes) : null;
    const hi = notes.length ? Math.max(...notes) : null;
    el.stats.innerHTML = `
      <div><span>Notes</span><strong>${notes.length || '—'}</strong></div>
      <div><span>Range</span><strong>${lo !== null ? DWP.noteName(lo) + '–' + DWP.noteName(hi) : '—'}</strong></div>
      <div><span>Size</span><strong>${notes.length ? fmtSize(bytes) : '—'}</strong></div>`;
    el.keyboard.innerHTML = '';
    if (lo === null) return;
    const start = Math.max(lo, lo - 0);
    const end = Math.min(hi, start + 47);
    for (let m = start; m <= end; m++) {
      const k = document.createElement('div');
      const black = [1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12);
      k.className = 'key ' + (black ? 'black' : 'white') + (notes.includes(m) ? ' on' : '');
      if ((((m % 12) + 12) % 12) === 0) {
        const s = document.createElement('span'); s.textContent = DWP.noteName(m); k.appendChild(s);
      }
      el.keyboard.appendChild(k);
    }
  }

  function sliceMessage(n, method) {
    if (method === 'markers') return `${n} slices from the file's own Slicex markers.`;
    if (method === 'onsets') return `${n} slices auto-sliced at note starts (this file has no markers). If notes are merged or split, adjust Sensitivity and press Re-detect notes.`;
    return `${n} slices split on silence. If notes are missing, switch Slice method to Auto-slice at note starts.`;
  }

  // Slider is 0-100 like FL's knob; internally it maps to a 0.2-4 threshold factor.
  function sensitivityValue() {
    const v = clamp(num(el.sensitivity.value, 50), 0, 100);
    return 0.2 + (v / 100) * 3.8;
  }

  function analyzeNow() {
    if (!AudioEngine.buffer) return;
    const res = AudioEngine.analyze({
      method: el.sliceMethod.value,
      sensitivity: sensitivityValue()
    });
    autoRange();
    renderTable();
    applyNotes();
    const n = res.regions.length;
    setStatus(n ? sliceMessage(n, res.method) : 'No slices found. Check the file or change the Slice method.', n ? 'ok' : 'error');
  }

  async function onFile(file) {
    if (!file) return;
    state.file = file;
    state.generated = null;
    el.downloadBtn.disabled = true;
    state.name = file.name.replace(/\.[^.]+$/, '').slice(0, 48) || 'Instrument';
    el.instrumentName.value = state.name;
    el.fileInfo.textContent = `Decoding ${file.name}…`;
    setStatus('Decoding audio…');
    try {
      const target = el.resample.value === 'native' ? null : Number(el.resample.value);
      const buf = await AudioEngine.decodeFile(file, target, {
        method: el.sliceMethod.value,
        sensitivity: sensitivityValue()
      });
      el.fileInfo.textContent = `${file.name} · ${buf.duration.toFixed(2)}s · ${buf.sampleRate} Hz · ${buf.numberOfChannels} ch`;
      const meta = AudioEngine.meta;
      if (meta && meta.cues && meta.cues.length > 2 && meta.sampleRate) {
        const gaps = [];
        for (let i = 1; i < meta.cues.length; i++) {
          gaps.push((meta.cues[i] - meta.cues[i - 1]) / meta.sampleRate);
        }
        gaps.sort((a, b) => a - b);
        const barSec = gaps[Math.floor(gaps.length / 2)];
        if (barSec > 0.2) el.bpm.value = String(Math.round(240 / barSec));
      }
      autoRange();
      renderTable();
      drawWaveform();
      updatePreview();
      el.generateBtn.disabled = false;
      const n = AudioEngine.regions.length;
      setStatus(n ? sliceMessage(n, AudioEngine.sliceMethod) : 'No slices found. Check the file or change the Slice method.', n ? 'ok' : 'error');
    } catch (e) {
      console.error(e);
      el.fileInfo.textContent = 'Could not decode this file.';
      setStatus('Could not decode this file. Try WAV or MP3.', 'error');
    }
  }

  function readSettings() {
    const rate = AudioEngine.buffer.sampleRate;
    const bpm = clamp(num(el.bpm.value, 120), 20, 400);
    const barSec = 240 / bpm;
    const maxLength = num(el.maxLength.value, 1);
    const loopStartBars = num(el.loopStart.value, 0);
    const loopLengthBars = num(el.loopLength.value, 0);
    return {
      bpm, barSec, sampleRate: rate,
      name: (el.instrumentName.value.trim() || 'Instrument').slice(0, 48),
      keysPerZone: clamp(num(el.keysPerZone.value, 1), 1, 12),
      velocityLayers: clamp(num(el.velocityLayers.value, 1), 1, 4),
      rootOffset: clamp(num(el.rootOffset.value, 0), -24, 24),
      maxLengthBars: Math.max(0, maxLength),
      normalize: el.normalize.checked,
      declick: el.declick.checked,
      mono: el.channels.value === 'mono',
      loopEnabled: el.loopEnable.checked,
      loopStartBars, loopLengthBars
    };
  }

  function buildZones(s) {
    const rows = AudioEngine.regions.map((r, i) => ({ ...r, midi: state.rowNotes[i] ?? 60 }));
    const zones = [];
    const kpz = s.keysPerZone;
    const barFrames = s.barSec * s.sampleRate;
    for (let i = 0; i < rows.length; i += kpz) {
      const group = rows.slice(i, i + kpz);
      if (!group.length) continue;
      const notes = group.map(r => r.midi).sort((a, b) => a - b);
      const isFirst = i === 0;
      const isLast = i + kpz >= rows.length;
      const low = isFirst ? 0 : notes[0];
      const high = isLast ? 127 : notes[notes.length - 1];
      const root = clamp(notes[0] + s.rootOffset, 0, 127);
      const src = group[0];
      let audio = AudioEngine.extractStereo(src.start, src.end, false);
      let frames = Math.floor(audio.length / 2);
      const maxFrames = s.maxLengthBars > 0 ? Math.round(s.maxLengthBars * barFrames) : frames;
      if (frames > maxFrames) {
        frames = maxFrames;
        audio = audio.slice(0, frames * 2);
      }
      let loopStart = 0, loopEnd = frames;
      if (s.loopEnabled) {
        loopStart = clamp(Math.round(s.loopStartBars * barFrames), 0, Math.max(0, frames - 2));
        loopEnd = s.loopLengthBars > 0
          ? Math.round((s.loopStartBars + s.loopLengthBars) * barFrames)
          : frames;
        loopEnd = clamp(loopEnd, loopStart + 1, frames);
      }
      for (let v = 0; v < s.velocityLayers; v++) {
        const velLow = Math.round(v * 127 / s.velocityLayers);
        const velHigh = v === s.velocityLayers - 1 ? 127 : Math.round((v + 1) * 127 / s.velocityLayers) - 1;
        zones.push({
          root, low, high, velLow, velHigh, frames, audio, src,
          gain: (v + 1) / s.velocityLayers,
          channels: s.mono ? 1 : 2,
          loopStart, loopEnd
        });
      }
    }
    return zones;
  }

  function generate() {
    if (!AudioEngine.buffer || !state.rowNotes.length) return;
    try {
      const s = readSettings();
      const zones = buildZones(s);
      setStatus('Building .dwp…');
      const res = DWP.buildDwp({
        name: s.name, zones, sampleRate: s.sampleRate,
        normalize: s.normalize, declick: s.declick,
        loopEnabled: s.loopEnabled
      });
      const check = DWP.parseDwp(res.bytes);
      const ok = check.magic === 'DwPr' && check.sampleCount === zones.length && check.sizeField === res.size - 48 && check.countField === zones.length;
      state.generated = { ...res, check };
      el.downloadBtn.disabled = false;
      const lo = Math.min(...zones.map(z => z.root)), hi = Math.max(...zones.map(z => z.root));
      el.summary.textContent = `samples: ${zones.length}\nrange: ${DWP.noteName(lo)}–${DWP.noteName(hi)}\nsize: ${fmtSize(res.size)}\nversion: 0x${check.version.toString(16)}\nvalidation: ${ok ? 'OK' : 'CHECK FAILED'}`;
      setStatus(ok ? `Built ${zones.length} samples · ${fmtSize(res.size)} · validation OK` : 'Built, but validation failed.', ok ? 'ok' : 'error');
    } catch (e) {
      console.error(e);
      setStatus('Build failed: ' + e.message, 'error');
    }
  }

  function download() {
    if (!state.generated) return;
    const name = (el.instrumentName.value.trim() || 'Instrument') + '.dwp';
    const blob = new Blob([state.generated.bytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 20000);
    setStatus(`Downloading ${name}…`, 'ok');
  }

  function applyNotes() {
    const notes = state.rowNotes;
    if (!notes.length) return;
    fillNoteSelect(el.lowNote, notes[0]);
    fillNoteSelect(el.highNote, notes[notes.length - 1]);
    const wrap = el.noteTableBody.closest('.table-wrap');
    const scroll = wrap ? wrap.scrollTop : 0;
    renderTable();
    if (wrap) wrap.scrollTop = scroll;
    drawWaveform();
    updatePreview();
  }

  // After a note changes at `index`, every row below follows chromatically
  // and both range selects reflect the new first/last note.
  function remapFrom(index) {
    const notes = state.rowNotes;
    if (!notes.length) return;
    notes[index] = clamp(notes[index] ?? 60, 0, 127);
    for (let j = index + 1; j < notes.length; j++) {
      notes[j] = clamp(notes[j - 1] + 1, 0, 127);
    }
    applyNotes();
    setStatus(`Mapped from ${DWP.noteName(notes[index])} (row ${index + 1}) to ${DWP.noteName(notes[notes.length - 1])}.`, 'ok');
  }

  // Picking a High note pins the top slice there and shifts everything below it.
  function remapFromHigh() {
    const notes = state.rowNotes;
    if (!notes.length) return;
    const high = clamp(num(el.highNote.value, notes[notes.length - 1]), 0, 127);
    for (let j = notes.length - 1; j >= 0; j--) {
      notes[j] = clamp(high - (notes.length - 1 - j), 0, 127);
    }
    applyNotes();
    setStatus(`Mapped ${notes.length} slices ending on ${DWP.noteName(high)}: ${DWP.noteName(notes[0])}–${DWP.noteName(high)}.`, 'ok');
  }

  function drawWaveform() {
    const canvas = el.waveCanvas;
    if (!canvas) return;
    const mono = AudioEngine.mono;
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 640;
    const cssH = canvas.clientHeight || 110;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    if (!mono || !mono.length) {
      ctx.fillStyle = '#6f7580';
      ctx.font = '12px monospace';
      ctx.fillText('Load a chromatic to see its waveform.', 10, cssH / 2 + 4);
      return;
    }
    const mid = cssH / 2;
    const per = mono.length / cssW;
    // waveform peaks
    ctx.fillStyle = 'rgba(233,234,238,0.35)';
    for (let x = 0; x < cssW; x++) {
      const a = Math.floor(x * per), b = Math.min(mono.length, Math.floor((x + 1) * per));
      let mn = 0, mx = 0;
      for (let i = a; i < b; i++) {
        const v = mono[i];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      const y0 = mid - mx * mid * 0.95;
      const y1 = mid - mn * mid * 0.95;
      ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
    }
    // slice lines
    const regions = AudioEngine.regions || [];
    ctx.strokeStyle = '#ff3b5c';
    ctx.fillStyle = 'rgba(255,59,92,0.10)';
    ctx.lineWidth = 1;
    regions.forEach((r, i) => {
      const x = r.start / mono.length * cssW;
      const x2 = r.end / mono.length * cssW;
      if (i % 2 === 0) ctx.fillRect(x, 0, Math.max(1, x2 - x), cssH);
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, cssH);
      ctx.stroke();
    });
    // note labels when there is room
    if (regions.length && state.rowNotes.length) {
      ctx.fillStyle = '#ff8fa3';
      ctx.font = '9px monospace';
      const step = Math.ceil(regions.length / Math.max(1, Math.floor(cssW / 34)));
      regions.forEach((r, i) => {
        if (i % step) return;
        const x = r.start / mono.length * cssW;
        ctx.fillText(DWP.noteName(state.rowNotes[i] ?? 60), x + 3, 10);
      });
    }
  }

  function bindWaveClick() {
    el.waveCanvas.addEventListener('click', e => {
      const mono = AudioEngine.mono;
      if (!mono || !AudioEngine.regions.length) return;
      const rect = el.waveCanvas.getBoundingClientRect();
      const pos = Math.round((e.clientX - rect.left) / rect.width * mono.length);
      let best = -1, dist = Infinity;
      AudioEngine.regions.forEach((r, i) => {
        const d = Math.abs(r.start - pos);
        if (d < dist) { dist = d; best = i; }
      });
      if (best >= 0) {
        const r = AudioEngine.regions[best];
        AudioEngine.play(r.start, r.end, 'r:' + best);
      }
    });
  }

  function bind() {
    el.fileInput.addEventListener('change', e => onFile(e.target.files[0]));
    ['dragenter', 'dragover'].forEach(ev => el.dropZone.addEventListener(ev, e => { e.preventDefault(); el.dropZone.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach(ev => el.dropZone.addEventListener(ev, e => { e.preventDefault(); el.dropZone.classList.remove('drag'); }));
    el.dropZone.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) onFile(f); });
    el.resample.addEventListener('change', () => { if (state.file) onFile(state.file); });
    el.redetectBtn.addEventListener('click', analyzeNow);
    [el.sliceMethod, el.sensitivity].forEach(x => x.addEventListener('change', analyzeNow));
    el.sensitivity.addEventListener('input', () => {
      el.sensitivityOut.textContent = String(Math.round(Number(el.sensitivity.value)));
    });
    bindWaveClick();
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(drawWaveform, 150);
    });
    el.mapBtn.addEventListener('click', mapFromLow);
    el.noteTableBody.addEventListener('change', e => {
      const sel = e.target.closest('select.row-note');
      if (!sel) return;
      const i = Number(sel.dataset.index);
      state.rowNotes[i] = Number(sel.value);
      remapFrom(i);
    });
    el.noteTableBody.addEventListener('click', e => {
      const play = e.target.closest('button.play');
      if (play) {
        const i = Number(play.dataset.index);
        const token = 'r:' + i;
        if (AudioEngine.active === token) { AudioEngine.stopAll(); return; }
        const r = AudioEngine.regions[i];
        if (r) AudioEngine.play(r.start, r.end, token);
        return;
      }
      const tone = e.target.closest('button.tone');
      if (tone) {
        const i = Number(tone.dataset.index);
        const token = 't:' + i;
        if (AudioEngine.active === token) { AudioEngine.stopAll(); return; }
        AudioEngine.playTone(state.rowNotes[i] ?? 60, 0.9, token);
      }
    });
    el.lowNote.addEventListener('change', () => {
      if (!state.rowNotes.length) return;
      state.rowNotes[0] = Number(el.lowNote.value);
      remapFrom(0);
    });
    el.highNote.addEventListener('change', remapFromHigh);
    [el.instrumentName, el.keysPerZone].forEach(x => x.addEventListener('input', updatePreview));
    el.generateBtn.addEventListener('click', generate);
    el.downloadBtn.addEventListener('click', download);
  }

  function init() {
    bind();
    drawWaveform();
    updatePreview();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
