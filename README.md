# DWP Studio

Turn a chromatic recording into a DirectWave instrument (`.dwp`) for FL Studio Mobile - on **Android** and **iPhone**, and in FL Studio on PC.

## Use it

Open the site on your phone or PC:

**https://lonemarrows.github.io/dwp-studio/**

1. Load a chromatic WAV (or MP3/MP4/OGG/M4A). Files with Slicex markers are sliced from them; unsliced files are auto-sliced at note starts (adjust Sensitivity if needed).
2. Check the waveform: each red line is a slice. Listen to a slice with the play button, and correct any wrong note in the table.
3. Set the instrument name and options, press **Build .dwp**, then **Download**.
4. In FL Studio Mobile: **My Instruments** -> import the `.dwp`.
   - iPhone: the file lands in **Files -> Downloads**; share it to FL Studio Mobile, or move it into its folder and reload the app.
   - Android: open the downloaded `.dwp` from Files, or import it from FL Studio Mobile.

Everything runs in the browser - no uploads, no server.

## Repo layout

- `index.html`, `styles.css`, `ui.js` - the interface
- `audio.js` - decoding, cue/marker reading, onset auto-slicing
- `dwp.js` - the `.dwp` encoder (block format, 0x0205 audio)
- `template.js` - the binary template the encoder builds from

## License

MIT
