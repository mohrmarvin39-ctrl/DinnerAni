const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { spawn } = require('child_process'); const { Worker } = require('worker_threads');
const { pathToFileURL } = require('url'); const unzip = require('extract-zip');
const ffmpeg = require('ffmpeg-static').replace('app.asar', 'app.asar.unpacked');
let win, lib;
const cfg = () => path.join(app.getPath('userData'), 'config.json');
const id = () => crypto.randomUUID();
const abs = p => path.join(lib, p);
const VIDEO = /\.(mkv|mp4|mov|m4v)$/i;
const say = t => win.webContents.send('progress', t);

function setLib(dir) { lib = dir; fs.mkdirSync(abs('media'), { recursive: true }); fs.mkdirSync(abs('images'), { recursive: true }); }
function load() {
  let db = null;
  const f = abs('library.json');
  if (fs.existsSync(f)) db = JSON.parse(fs.readFileSync(f, 'utf8')); // kaputte Datei: Fehler statt Überschreiben
  return { db, base: pathToFileURL(lib).href + '/', folder: lib };
}
const run = args => new Promise(res => {
  let log = ''; const p = spawn(ffmpeg, args);
  p.stderr.on('data', d => log = (log + d).slice(-60000));
  p.on('close', code => res({ code, log })); p.on('error', e => res({ code: 1, log: e.message }));
});
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? walk(path.join(d, e.name)) : VIDEO.test(e.name) && !e.name.startsWith('._') ? [path.join(d, e.name)] : []);

function number(name) { // letzte Zahl im Dateinamen, Kürzel ist egal
  const s = name.replace(/\.\w+$/, '').replace(/\[.*?\]|\(.*?\)/g, ' ')
    .replace(/\d{3,4}p|\d{3,4}x\d{3,4}|[xh]\.?26[45]|\d+.?bit|(?<=\d)v\d/gi, ' ');
  return +(s.match(/\d+/g) || [0]).pop();
}

async function prepare(src, show) {
  const eid = id(), dir = `media/${show}`; fs.mkdirSync(abs(dir), { recursive: true });
  const { log } = await run(['-hide_banner', '-i', src]);
  const streams = [...log.matchAll(/Stream #0:(\d+)(?:\[\w+\])?(?:\((\w+)\))?.*?: (Video|Audio|Subtitle): (\w+)/g)]
    .map(m => ({ i: m[1], lang: m[2] || '', type: m[3], codec: m[4] }));
  const audios = streams.filter(s => s.type === 'Audio');
  const audio = audios.find(s => /ger|deu/.test(s.lang)) || audios.find(s => s.lang === 'jpn') || audios[0];
  let file = `${dir}/${eid}.mp4`;
  const args = ['-y', '-i', src, '-map', '0:V:0'];
  if (audio) args.push('-map', `0:${audio.i}`, '-c:a', /aac|mp3|flac|opus/.test(audio.codec) ? 'copy' : 'aac');
  args.push('-c:v', 'copy');
  if (streams.some(s => s.codec === 'hevc')) args.push('-tag:v', 'hvc1');
  args.push('-strict', '-2', '-movflags', '+faststart', abs(file));
  if ((await run(args)).code !== 0) { // Notfall: Original behalten
    fs.rmSync(abs(file), { force: true }); file = `${dir}/${eid}${path.extname(src)}`;
    await fs.promises.copyFile(src, abs(file));
  }
  const subs = [];
  for (const s of streams.filter(s => s.type === 'Subtitle' && /ass|ssa|subrip|srt|mov_text|webvtt/.test(s.codec))) {
    const out = `${dir}/${eid}_${s.i}.vtt`;
    if ((await run(['-y', '-i', src, '-map', `0:${s.i}`, abs(out)])).code === 0) subs.push({ file: out, lang: s.lang || 'sub' });
  }
  const n = number(path.basename(src));
  return { id: eid, number: n, title: n ? `Folge ${n}` : path.parse(src).name, original: path.basename(src), file, subs };
}

app.whenReady().then(() => {
  let dir; try { dir = JSON.parse(fs.readFileSync(cfg())).lib; } catch {}
  if (dir && !fs.existsSync(dir)) { dialog.showErrorBox('Bibliothek nicht gefunden', `${dir}\nIst die Festplatte angeschlossen bzw. iCloud geladen?`); return app.quit(); }
  setLib(dir || path.join(app.getPath('userData'), 'library'));
  ipcMain.handle('load', load);
  ipcMain.handle('save', (_, db) => { fs.writeFileSync(abs('library.tmp'), JSON.stringify(db)); fs.renameSync(abs('library.tmp'), abs('library.json')); });
  ipcMain.handle('pick', async () => (await dialog.showOpenDialog(win, { properties: ['openFile','multiSelections'], filters: [{ name: 'Videos & Archive', extensions: ['rar','zip','mkv','mp4','mov','m4v'] }] })).filePaths);
  ipcMain.handle('image', async () => {
    const [f] = (await dialog.showOpenDialog(win, { filters: [{ name: 'Bilder', extensions: ['jpg','jpeg','png','webp'] }] })).filePaths;
    if (!f) return null;
    const rel = `images/${id()}${path.extname(f)}`; fs.copyFileSync(f, abs(rel)); return rel;
  });
  ipcMain.handle('import', async (_, files, show, password) => {
    const episodes = [], errors = [];
    for (const f of files) {
      const tmp = abs(`tmp-${id()}`);
      try {
        let videos = [f];
        if (/\.(rar|zip)$/i.test(f)) {
          fs.mkdirSync(tmp); say(`Entpacke ${path.basename(f)} …`);
          if (/zip$/i.test(f)) await unzip(f, { dir: tmp });
          else await new Promise((ok, no) => { const w = new Worker(path.join(__dirname, 'unrar.js'), { workerData: { file: f, dir: tmp, password } }); w.on('message', ok); w.on('error', no); w.on('exit', () => no(new Error('Entpacken abgebrochen'))); });
          videos = walk(tmp);
          if (!videos.length) throw new Error('Keine Videos gefunden');
        } else if (!VIDEO.test(f)) throw new Error('Dateityp nicht unterstützt');
        for (const [i, v] of videos.entries()) { say(`Bereite Video ${i + 1} von ${videos.length} vor …`); episodes.push(await prepare(v, show)); }
      } catch (e) { errors.push(`${path.basename(f)}: ${e.message}`); }
      finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    return { episodes, errors };
  });
  ipcMain.handle('audio', async (_, show) => {
    const { filePaths } = await dialog.showOpenDialog(win, { properties: ['openFile','multiSelections'], filters: [{ name: 'Audio', extensions: ['mp3','wav'] }] });
    const dubs = []; fs.mkdirSync(abs(`media/${show}`), { recursive: true });
    for (const f of filePaths) { // als m4a, damit das Spulen genau ist
      say(`Bereite ${path.basename(f)} vor …`);
      const dubId = id(), file = `media/${show}/dub_${dubId}.m4a`;
      if ((await run(['-y', '-i', f, '-vn', '-c:a', 'aac', '-b:a', '192k', abs(file)])).code === 0) dubs.push({ id: dubId, name: path.parse(f).name, file, offset: 0 });
    }
    return dubs;
  });
  ipcMain.handle('remove', (_, files) => files.forEach(f => fs.rmSync(abs(f), { force: true })));
  ipcMain.handle('convert', async (_, file) => {
    const out = file.replace(/\.\w+$/, '') + '_h264.mp4'; say('Wandle Video um, das dauert ein paar Minuten …');
    const r = await run(['-y', '-i', abs(file), '-c:v', 'h264_videotoolbox', '-b:v', '6M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', abs(out)]);
    if (r.code !== 0) return null;
    fs.rmSync(abs(file)); return out;
  });
  ipcMain.handle('folder', async () => {
    const [d] = (await dialog.showOpenDialog(win, { properties: ['openDirectory','createDirectory'] })).filePaths;
    if (!d) return false;
    const target = path.join(d, 'DinnersAnime');
    if (!fs.existsSync(path.join(target, 'library.json'))) { say('Kopiere Bibliothek …'); await fs.promises.cp(lib, target, { recursive: true }); }
    setLib(target); fs.writeFileSync(cfg(), JSON.stringify({ lib: target })); return true;
  });
  win = new BrowserWindow({ width: 1300, height: 850, titleBarStyle: 'hiddenInset', backgroundColor: '#0b1622', webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  win.loadFile('index.html');
});
app.on('window-all-closed', () => app.quit());
