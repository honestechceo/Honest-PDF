// Connects the editor to the iPhone: Save opens the share sheet, PDFs sent from other apps open here,
// and Honest PDF Pro (scanning, password lock) is unlocked through Apple.
(() => {
  const C = window.Capacitor;
  if (!(C && C.isNativePlatform && C.isNativePlatform() && C.registerPlugin)) return;
  const F = C.registerPlugin("PdfFiles"), A = C.registerPlugin("App"), P = C.registerPlugin("ProStore");
  const PRO = "com.honestech.pdfeditor.pro";
  const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(",") + 1)); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
  const say = (m, ms) => window.pdfEditor?.toast(m, ms);
  // web/app.js saves through claude.use("downloads") on the web; in the app this stands in for it
  window.claude = { use: async what => what !== "downloads" ? null : {
    save: async ({ filename, data, password }) => {
      const r = await F.save({ name: filename, data: await b64(data), password: password || "" });
      if (!r.done) throw { code: "declined" };
      return { status: "saved" };
    }
  } };
  window.pdfFiles = F; window.pdfB64 = b64;
  const ready = new Promise(r => window.pdfEditor ? r() : addEventListener("pdf-ready", r, { once: true }));

  /* ---------- Pro ---------- */
  let pro = false; try { pro = localStorage.getItem("pdf-pro") === "1"; } catch {}
  const setPro = on => { pro = on; try { on ? localStorage.setItem("pdf-pro", "1") : localStorage.removeItem("pdf-pro"); } catch {} };
  P.owned().then(r => setPro((r.ids || []).includes(PRO))).catch(() => {});      // a refund turns it off again
  P.addListener("bought", e => { if (e.id === PRO) { setPro(true); say("Pro is unlocked. Thank you!"); } });
  const el = (tag, at = {}, ...kids) => { const e = document.createElement(tag); for (const k in at) k.startsWith("on") ? e.addEventListener(k.slice(2), at[k]) : e.setAttribute(k, at[k]); e.append(...kids); return e; };
  let sheet;
  function needPro() {
    return new Promise(done => {
      if (pro) return done(true);
      sheet?.remove();
      const buy = el("button", { class: "go" }, "Unlock for …"), price = { set textContent(v) { buy.textContent = "Unlock for " + v; } }, d = sheet = el("dialog", { "aria-labelledby": "proH" });
      buy.disabled = true;
      P.products({ ids: [PRO] }).then(r => {
        const p = (r.products || [])[0];
        if (p) { price.textContent = p.price; buy.disabled = false; } else buy.replaceChildren(r.off ? "Purchases are turned off on this device" : "Not available yet");
      }).catch(() => buy.replaceChildren("Couldn’t reach the App Store"));
      const close = ok => { d.close(); d.remove(); done(ok); };
      buy.onclick = async () => {
        buy.disabled = true;
        try {
          const r = await P.buy({ id: PRO });
          if (r.result === "bought") { setPro(true); say("Pro is unlocked. Thank you!"); return close(true); }
          if (r.result === "pending") { say("Waiting for approval. Pro turns on as soon as it’s approved.", 6000); return close(false); }
        } catch (e) { say("The purchase didn’t go through. You weren’t charged.", 6000); }
        buy.disabled = false;
      };
      d.append(
        el("h2", { id: "proH" }, "Honest PDF Pro"),
        el("p", {}, "One payment, yours for good. No subscription, and everything you can do now stays free."),
        el("ul", { style: "margin:0 0 6px;padding-left:20px;line-height:1.7" },
          el("li", {}, "Scan paper into a PDF with your camera, with edges straightened"),
          el("li", {}, "Scanned words become text you can search, copy and edit"),
          el("li", {}, "Lock a PDF with a password when you save")),
        el("div", { class: "acts" },
          el("button", { class: "line", onclick: () => close(false) }, "Not now"),
          el("button", { class: "line", onclick: async () => {
            try { const r = await P.restore(); if ((r.ids || []).includes(PRO)) { setPro(true); say("Pro is restored."); return close(true); } say("No Pro purchase found on this Apple account.", 5000); }
            catch { say("Couldn’t reach the App Store. Try again in a moment.", 5000); }
          } }, "Restore purchase"),
          buy));
      d.onclose = () => { if (d.isConnected) { d.remove(); done(false); } };
      document.body.append(d); d.showModal();
    });
  }

  /* ---------- scanning ---------- */
  async function scanToPdf(pages) {
    const L = window.PDFLib, d = await L.PDFDocument.create(), font = await d.embedFont(L.StandardFonts.Helvetica), ok = new Set(font.getCharacterSet());
    for (const p of pages) {
      const W = 612, H = Math.round(W * p.h / p.w), pg = d.addPage([W, H]);
      pg.drawImage(await d.embedJpg(p.data), { x: 0, y: 0, width: W, height: H });
      for (const l of p.lines || []) {
        const t = [...String(l.t)].filter(c => ok.has(c.codePointAt(0))).join("").trim(); if (!t) continue;
        const size = Math.max(2, l.h * H * .8), tw = font.widthOfTextAtSize(t, size); if (!tw) continue;
        // invisible text over the picture: it can be searched, copied and edited, but isn't drawn
        pg.pushOperators(L.pushGraphicsState(), L.setTextRenderingMode(L.TextRenderingMode.Invisible), L.setCharacterSqueeze(Math.min(400, Math.max(20, l.w * W / tw * 100))));
        pg.drawText(t, { x: l.x * W, y: l.y * H + l.h * H * .22, size, font });
        pg.pushOperators(L.popGraphicsState());
      }
    }
    return d.save();
  }
  window.pdfScanToPdf = scanToPdf;
  async function scan() {
    if (!await needPro()) return;
    let r; try { r = await F.scan(); } catch (e) { return say(String(e?.message || "").includes("can't scan") ? "This device can’t scan documents." : "The scan didn’t work. Try again.", 5000); }
    if (!r.pages?.length) return;
    say("Making your PDF…", 60000);
    try {
      const d = new Date(), name = "Scan " + d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(":", ".") + ".pdf";
      await window.pdfEditor.open([new File([await scanToPdf(r.pages)], name, { type: "application/pdf" })]);
    } catch (e) { console.log("[pdf] scan failed " + (e && e.stack)); say("The scan couldn’t be turned into a PDF.", 5000); }
  }
  ready.then(() => {
    const t = document.getElementById("tools");
    const b = el("button", { id: "t-scan", "aria-pressed": "false", onclick: scan });
    b.innerHTML = '<svg class="i" viewBox="0 0 24 24"><path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M4 12h16"/></svg>';
    b.append("Scan"); t.prepend(b);
    const hb = document.getElementById("homeB"); if (hb) hb.prepend(el("button", { class: "line", id: "homeScan", onclick: () => { document.getElementById("homeD").close(); scan(); } }, "Scan paper"));
  });
  // a password field in the Save dialog (Pro)
  window.pdfApp = { saveExtra: () => {
    const ck = el("input", { type: "checkbox", id: "lockOn" }), pw = el("input", { type: "password", id: "lockPw", autocomplete: "new-password", "aria-label": "Password", placeholder: "Password" }), wrap = el("div", { hidden: "" }, pw);
    pw.style.marginTop = "8px";
    ck.onchange = async () => { if (ck.checked && !await needPro()) ck.checked = false; wrap.hidden = !ck.checked; if (ck.checked) pw.focus(); };
    return { el: el("div", {}, el("label", { class: "ck" }, ck, el("span", {}, "Lock with a password" + (pro ? "" : " (Pro)"))), wrap),
      get: () => ck.checked && pw.value ? { password: pw.value } : {} };
  } };

  /* ---------- PDFs sent from other apps ---------- */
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
