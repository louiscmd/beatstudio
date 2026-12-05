# Claude Beat Studio

A browser studio for Louis's beats. Every instrument is stored as real notes and rebuilt live in the browser with the Web Audio API. You can see where each part plays, edit notes by hand, try sounds on a keyboard and ask Claude to change the arrangement.

Beats inside: **Starlight** (124 BPM) · **Beat 4** (128 BPM) · **Beat 2** (113 BPM) · **Beat 1 slowed** (124 BPM).

## What it does

- **Timeline:** numbered bars and sections you can select, loop, rename and resize. Colored lanes per instrument with ↑ enters · ↗ builds · ↓ exits · ↘ fades.
- **Notes & keys:** each lane's notes with their names (F3, A♭4…). Drag to move or change pitch. Drag the end to change length. Double-click to add. Delete removes. A playable keyboard uses the lane's own sound (computer keys A W S E D F…). Select one note and tap a key to change it. Rec writes taps into the beat while it plays.
- **Claude panel:** ask for changes in plain words. Claude stays inside the selected section. Each change gets a card with where it happens, why and how it should feel, and one undo reverts the whole reply.
- **Library:** preview every sound, swap a lane's sound while keeping its notes, add or remove lanes, mute and solo.
- **A/B original:** compare with the original MP3 renders.
- **Export:** whole beat, a section, one instrument, or every instrument as stems (WAV, 44.1 kHz 16-bit).
- **Undo and redo** for every edit. Edits save automatically.

## Deploy on Vercel

1. In Vercel choose **Add New → Project** and import `louiscmd/beatstudio`.
2. Framework preset **Other**. No build command and no output directory are needed.
3. Under **Environment Variables** add:
   - `ANTHROPIC_API_KEY`: an API key from console.anthropic.com. API use is billed to that account.
   - `STUDIO_PASSWORD`: any password. The Claude panel asks for it once per browser so strangers can't use your key.
   - `ANTHROPIC_MODEL` (optional): defaults to `claude-sonnet-5-5`.
4. Deploy. Every push to `main` deploys again.

Without the two variables the studio still works. Only the Claude panel stays off.

## Run it locally

- With Claude: `npx vercel dev` (needs the Vercel CLI and the variables above in `.env.local`).
- Without Claude: any static server, for example `npx serve .`

## Files

| Path | What it is |
| --- | --- |
| `index.html`, `style.css` | The page and its dark theme |
| `js/dsp.js` | The instruments, synthesized note by note (piano, electric piano, pads, 808s, guitars, drums, FX) |
| `js/engine.js` | Audio engine: scheduling, per-lane filters and automation, reverbs, master, offline export |
| `js/app.js` | State, undo and redo, transport, top bar, export |
| `js/timeline.js` | Sections, ruler, lanes, arrows, playhead |
| `js/notes.js` | Piano roll, drum grid and playable keyboard |
| `js/library.js` | Instrument library and the lane details popover |
| `js/claude.js` | The Claude producer: project overview, editing tools, chat |
| `js/store.js` | Saving (claude.ai account storage or this browser) |
| `api/claude.js` | Vercel function that forwards Claude requests with the API key |
| `projects/*.json` | The four beats as lanes, notes, sections and automation |
| `audio/*.mp3` | The original renders for A/B |
| `clips/` | One audio clip used by Beat 1 (reverse swell) |

## Where edits are saved

- **On claude.ai** (the artifact version) edits and the chat save to your Claude account.
- **On Vercel** they save in the browser you use, so another browser or device starts from the original. Export to keep a version.

The studio rebuilds each beat from its notes. Every section measured within about 1 dB of the original MP3s but the audio is not bit-identical.
