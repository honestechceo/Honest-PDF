// Connects the editor to the iPhone: Save opens the share sheet, and PDFs sent from other apps open here.
(() => {
  const C = window.Capacitor;
  if (!(C && C.isNativePlatform && C.isNativePlatform() && C.registerPlugin)) return;
  const F = C.registerPlugin("PdfFiles"), A = C.registerPlugin("App");
  const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(",") + 1)); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
  // web/app.js saves through claude.use("downloads") on the web; in the app this stands in for it
  window.claude = { use: async what => what !== "downloads" ? null : {
    save: async ({ filename, data }) => {
      const r = await F.save({ name: filename, data: await b64(data) });
      if (!r.done) throw { code: "declined" };
      return { status: "saved" };
    }
  } };
  window.pdfFiles = F; window.pdfB64 = b64;
  const ready = new Promise(r => window.pdfEditor ? r() : addEventListener("pdf-ready", r, { once: true }));
  let last = "", at = 0;
  const open = async url => {
    if (!url || !url.startsWith("file:") || (url === last && Date.now() - at < 3000)) return;   // a cold start reports the same file twice
    last = url; at = Date.now(); await ready;
    try { const f = await F.read({ url }), s = atob(f.data), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
      document.querySelectorAll("dialog[open]").forEach(d => d.close());
      await window.pdfEditor.open([new File([u], f.name, { type: "application/pdf" })]);
    } catch (e) { console.log("[pdf] open in failed " + (e && e.message)); }
  };
  A.addListener("appUrlOpen", e => open(e.url));
  A.getLaunchUrl().then(r => r && open(r.url)).catch(() => {});
})();
