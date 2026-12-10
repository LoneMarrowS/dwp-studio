(function () {
  'use strict';

  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  function noteName(midi) {
    return NOTE_NAMES[((midi % 12) + 12) % 12] + Math.floor(midi / 12);
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function u32(b, o) {
    return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  }

  function writeU32(b, o, v) {
    b[o] = v & 0xff; b[o + 1] = (v >>> 8) & 0xff;
    b[o + 2] = (v >>> 16) & 0xff; b[o + 3] = (v >>> 24) & 0xff;
  }

  function writeF32(b, o, v) {
    new DataView(b.buffer, b.byteOffset + o, 4).setFloat32(0, v, true);
  }

  function parseBlocks(bytes, start) {
    const out = [];
    let o = start || 0;
    while (o + 12 <= bytes.length) {
      const tag = u32(bytes, o), len = u32(bytes, o + 4), rsv = u32(bytes, o + 8);
      if (o + 12 + len > bytes.length) break;
      out.push({ tag, reserved: rsv, payload: bytes.slice(o + 12, o + 12 + len) });
      o += 12 + len;
    }
    return out;
  }

  function makeBlock(tag, payload) {
    const out = new Uint8Array(12 + payload.length);
    writeU32(out, 0, tag);
    writeU32(out, 4, payload.length);
    writeU32(out, 8, 0);
    out.set(payload, 12);
    return out;
  }

  function latin1(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }

  const TEMPLATE = {
    preamble: b64ToBytes(DWP_TEMPLATE.preamble),
    pre: parseBlocks(b64ToBytes(DWP_TEMPLATE.preBlocks)),
    sample: parseBlocks(b64ToBytes(DWP_TEMPLATE.sampleBlocks)),
    end: b64ToBytes(DWP_TEMPLATE.endBlock)
  };

  function concat(parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  // 0x0205 audio layout, verified against FL-produced instruments:
  // for each channel, 256 frames of zero padding, the channel's frames,
  // then 256 more frames of zero padding; channels follow one another.
  function encodeAudio(zone, sampleRate, opts) {
    const frames = Math.max(1, zone.frames | 0);
    const src = zone.audio;
    const channels = zone.channels === 1 ? 1 : 2;
    const padFrames = 256;
    const padBytes = padFrames * 2;
    const perChannel = padBytes + frames * 2 + padBytes;
    const out = new Uint8Array(channels * perChannel);
    const dv = new DataView(out.buffer);
    const gain = (opts.normalize ? (opts.globalGain || 1) : 1) * (zone.gain ?? 1);
    const fade = opts.declick ? Math.min(frames >> 1, Math.max(1, Math.round(sampleRate * 0.005))) : 0;
    for (let c = 0; c < channels; c++) {
      let o = c * perChannel + padBytes;
      for (let i = 0; i < frames; i++) {
        let g = gain;
        if (fade > 0) {
          if (i < fade) g *= i / fade;
          else if (!opts.loopEnabled && i >= frames - fade) g *= (frames - 1 - i) / fade;
        }
        const raw = channels === 1
          ? ((src[i * 2] || 0) + (src[i * 2 + 1] || 0)) * 0.5
          : (src[i * 2 + c] || 0);
        const v = Math.max(-1, Math.min(1, raw * g));
        dv.setInt16(o, v < 0 ? v * 32768 : v * 32767, true);
        o += 2;
      }
    }
    return { pcm: out, frames, channels };
  }

  function buildDwp(options) {
    const name = (options.name || 'Instrument').replace(/[^\x20-\x7e]/g, '').trim() || 'Instrument';
    const sampleRate = options.sampleRate || 44100;
    const zones = options.zones || [];
    if (!zones.length) throw new Error('No zones');

    // One gain for the whole instrument keeps the relative loudness of the
    // slices intact instead of pumping each note to full scale on its own.
    if (options.normalize) {
      let peak = 0;
      for (const z of zones) {
        const g = z.gain ?? 1;
        for (let i = 0; i < z.frames * 2; i++) {
          const v = Math.abs(z.audio[i] || 0) * g;
          if (v > peak) peak = v;
        }
      }
      options = { ...options, globalGain: peak > 0 ? 0.99 / peak : 1 };
    }

    const pre = [];
    for (const b of TEMPLATE.pre) {
      if (b.tag === 0x66) pre.push(makeBlock(0x66, latin1(name)));
      else if (b.tag === 0x67) pre.push(makeBlock(0x67, latin1(name + '.dwp')));
      else pre.push(makeBlock(b.tag, b.payload));
    }

    const samples = [];
    for (const zone of zones) {
      const enc = encodeAudio(zone, sampleRate, options);
      const sname = `${name}_${noteName(zone.root)}_${zone.velHigh ?? 127}`;
      const spath = `%FLStudioUserData% Mobile\\My Instruments\\${name}\\${sname}.wav`;
      const nested = [];
      for (const b of TEMPLATE.sample) {
        if (b.tag === 0x1f4) {
          const p = b.payload.slice();
          p[0] = zone.root & 0x7f;
          p[1] = zone.low & 0x7f;
          p[2] = zone.high & 0x7f;
          p[3] = zone.velLow ?? 0;
          p[4] = zone.velHigh ?? 127;
          nested.push(makeBlock(0x1f4, p));
        } else if (b.tag === 0x1f5) {
          nested.push(makeBlock(0x1f5, latin1(sname)));
        } else if (b.tag === 0x1f6) {
          nested.push(makeBlock(0x1f6, latin1(spath)));
        } else if (b.tag === 0x1f7) {
          const p = b.payload.slice();
          writeU32(p, 0, enc.frames);
          writeU32(p, 8, enc.channels);
          writeU32(p, 12, enc.channels * 2);
          writeF32(p, 16, sampleRate);
          writeU32(p, 36, 16);
          for (let i = 20; i < 32; i++) p[i] = 0;
          if (options.loopEnabled) {
            const start = Math.min(enc.frames - 1, Math.max(0, zone.loopStart ?? 0));
            const end = Math.min(enc.frames, Math.max(start + 1, zone.loopEnd ?? enc.frames));
            writeU32(p, 20, 2);
            writeU32(p, 24, start);
            writeU32(p, 28, end - 1);
          }
          nested.push(makeBlock(0x1f7, p));
        } else if (b.tag === 0x205) {
          // never in template
        } else if (b.tag === 0x4) {
          nested.push(makeBlock(0x205, enc.pcm));
          nested.push(makeBlock(0x4, new Uint8Array(0)));
        } else {
          nested.push(makeBlock(b.tag, b.payload));
        }
      }
      samples.push(makeBlock(3, concat(nested)));
    }

    const all = concat(pre.concat(samples, [TEMPLATE.end]));
    const total = 0x5a + all.length;
    const file = new Uint8Array(total);
    file.set(TEMPLATE.preamble, 0);
    file.set(all, 0x5a);
    writeU32(file, 40, total - 48);
    writeU32(file, 74, zones.length);
    return { bytes: file, sampleCount: zones.length, size: total };
  }

  function parseDwp(bytes) {
    const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const version = u32(bytes, 4);
    const blocks = parseBlocks(bytes, 0x5a);
    const samples = blocks.filter(b => b.tag === 3);
    const details = samples.map(s => {
      const nested = parseBlocks(s.payload, 0);
      const kr = nested.find(b => b.tag === 0x1f4);
      const nm = nested.find(b => b.tag === 0x1f5);
      const fmt = nested.find(b => b.tag === 0x1f7);
      const au = nested.find(b => b.tag === 0x205);
      return {
        name: nm ? new TextDecoder('latin1').decode(nm.payload) : '',
        root: kr ? kr.payload[0] : null,
        low: kr ? kr.payload[1] : null,
        high: kr ? kr.payload[2] : null,
        frames: fmt ? u32(fmt.payload, 0) : null,
        audioBytes: au ? au.payload.length : 0
      };
    });
    return {
      magic, version, size: bytes.length,
      name: blocks.find(b => b.tag === 0x66) ? new TextDecoder('latin1').decode(blocks.find(b => b.tag === 0x66).payload) : '',
      sizeField: u32(bytes, 40),
      countField: u32(bytes, 74),
      sampleCount: samples.length,
      samples: details
    };
  }

  window.DWP = { buildDwp, parseDwp, noteName, parseBlocks, b64ToBytes };
})();
