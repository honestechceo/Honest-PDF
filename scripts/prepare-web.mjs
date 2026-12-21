// web/ is the editor. This copies it to www/ and adds Capacitor's bridge app/native.js and app/live.js (updates without App Store review) for the iPhone app.
import { cp, rm, copyFile, readFile, writeFile } from 'node:fs/promises';
await rm('www', { recursive: true, force: true });
await cp('web', 'www', { recursive: true });
await copyFile('node_modules/@capacitor/core/dist/capacitor.js', 'www/capacitor.js');
await copyFile('app/native.js', 'www/native.js');
await copyFile('app/live.js', 'www/live.js');
const test = process.env.SELFTEST === '1'; if (test) await copyFile('app/selftest.js', 'www/selftest.js');
const html = await readFile('www/index.html', 'utf8'), at = '<script type="module" src="app.js">';
if (!html.includes('<head>') || !html.includes(at)) throw new Error('web/index.html needs <head> and the app.js script');
await writeFile('www/index.html', html
  .replace('<head>', '<head><script>addEventListener("error",e=>console.log("[page] "+(e.message||(e.target&&(e.target.src||e.target.href)))+" "+(e.filename||"")+":"+(e.lineno||"")),true);addEventListener("unhandledrejection",e=>console.log("[page] promise: "+((e.reason&&(e.reason.stack||e.reason.message))||e.reason)))</script><script src="capacitor.js"></script>')
  .replace(at, '<script src="native.js"></script><script src="live.js"></script>' + (test ? '<script src="selftest.js"></script>' : '') + at));
console.log('www/ is ready' + (test ? ' with the self-test' : ''));
