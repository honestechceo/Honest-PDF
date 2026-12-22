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
        el("h2", { id: "proH", tabindex: "-1", autofocus: "" }, "Honest PDF Pro"),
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
  try { F.addListener("scanProgress", e => say(e.done < e.total ? "Reading page " + (e.done + 1) + " of " + e.total + "…" : "Making your PDF…", 60000)); } catch {}
  function scanHelp() {
    let n = 0; try { n = +localStorage.getItem("pdf-scanhelp") || 0; } catch {}
    if (n >= 2) return Promise.resolve();
    try { localStorage.setItem("pdf-scanhelp", String(n + 1)); } catch {}
    return new Promise(done => {
      const d = el("dialog", { "aria-labelledby": "shH" });
      d.append(el("h2", { id: "shH", tabindex: "-1", autofocus: "" }, "How scanning works"),
        el("ol", { style: "margin:0 0 6px;padding-left:22px;line-height:1.6" },
          el("li", {}, "Hold your phone over the page. It takes the picture by itself, and keeps taking more while a page is in view."),
          el("li", {}, "Scan more pages if you need to."),
          el("li", {}, "Tap the blue ✓ at the top right as soon as you have your pages.")),
        el("p", {}, "Got an extra copy? Tap the little page picture at the bottom left to delete it before you tap ✓. The ✕ at the top left throws the whole scan away."),
        el("div", { class: "acts" }, el("button", { class: "go", onclick: () => d.close() }, "Got it")));
      d.onclose = () => { d.remove(); done(); };
      document.body.append(d); d.showModal();
    });
  }
  const gone = () => say("Scan thrown away. Next time, tap the blue ✓ at the top right to keep it.", 6000);
  async function scan() {
    if (!await needPro()) return;
    await scanHelp();
    let r; try { r = await F.scan(); } catch (e) { return say(String(e?.message || "").includes("can't scan") ? "This device can’t scan documents." : "The scan didn’t work. Try again.", 5000); }
    if (!r.pages?.length) return gone();
    say("Making your PDF…", 60000);
    try {
      const d = new Date(), name = "Scan " + d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(":", ".") + ".pdf";
      await window.pdfEditor.open([new File([await scanToPdf(r.pages)], name, { type: "application/pdf" })], "new", { scan: true });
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
  window.pdfApp = { idleRow: () => idleRow(), pageButtons: (...a) => pageButtons(...a), saveExtra: () => {
    const ck = el("input", { type: "checkbox", id: "lockOn" }), pw = el("input", { type: "password", id: "lockPw", autocomplete: "new-password", "aria-label": "Password", placeholder: "Password" }), wrap = el("div", { hidden: "" }, pw);
    pw.style.marginTop = "8px";
    ck.onchange = async () => { if (ck.checked && !await needPro()) ck.checked = false; wrap.hidden = !ck.checked; if (ck.checked) pw.focus(); };
    return { el: el("div", {}, el("label", { class: "ck" }, ck, el("span", {}, "Lock with a password" + (pro ? "" : " (Pro)"))), wrap),
      get: () => ck.checked && pw.value ? { password: pw.value } : {} };
  } };

  /* ---------- Adjust a page after it's scanned: corners, turn, color ---------- */
  const css = document.createElement("style");
  css.textContent = `#adjD{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}#adjD h2:focus{outline:none}#adjD canvas{pointer-events:none}#adjD .stage>svg *{pointer-events:none!important}
#adjD{width:100vw;max-width:none;height:100%;max-height:none;margin:0;padding:env(safe-area-inset-top,0px) 0 env(safe-area-inset-bottom,0px);border-radius:0;background:#16191e;color:#f1f2f3;color-scheme:dark}
#adjD[open]{display:grid;grid-template-rows:auto minmax(0,1fr) auto}
#adjD .top{display:flex;align-items:center;gap:6px;padding:6px 8px}#adjD .top h2{flex:1;margin:0;font-size:18px;text-align:center}
#adjD .stage{position:relative;display:grid;place-items:center;padding:28px;overflow:hidden;touch-action:none}
#adjD canvas{max-width:100%;max-height:100%;display:block;box-shadow:0 4px 20px #0008}
#adjD .stage>svg{position:absolute;overflow:visible;pointer-events:none}#adjD .stage>svg circle{pointer-events:all;cursor:grab;touch-action:none}
#adjD .row{justify-content:center;padding:8px;gap:6px;flex-wrap:wrap}#adjD .row button{flex-direction:column;gap:2px;font-size:13px;height:56px;color:#f1f2f3}
#adjD .row button:hover{background:#ffffff14}#adjD .row button[aria-pressed=true]{background:#ffd84a;color:#101418;font-weight:700}#adjD .go{background:#ffd84a;color:#101418}`;
  document.head.append(css);
  const MODES = { color: "none", gray: "grayscale(1) contrast(1.05)", bw: "grayscale(1) contrast(1.7) brightness(1.08)" };
  const FULL = () => [[0, 0], [1, 0], [1, 1], [0, 1]];
  const ico = d => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("class", "i"); s.innerHTML = d; return s; };
  function adjust(img) {                     // img: { data, w, h } -> resolves { data, w, h, lines } or null
    return new Promise(done => {
      const st = { rot: 0, mode: "color", c: FULL() }, d = el("dialog", { id: "adjD", "aria-labelledby": "adjH" }), cv = el("canvas", { "aria-label": "Page" }), stage = el("div", { class: "stage" }, cv);
      const NS = "http://www.w3.org/2000/svg", sv = document.createElementNS(NS, "svg"), poly = document.createElementNS(NS, "polygon"); poly.setAttribute("fill", "none"); poly.setAttribute("stroke", "#ffd84a"); poly.setAttribute("stroke-width", "2"); sv.append(poly);
      const dots = [0, 1, 2, 3].map(i => { const c = document.createElementNS(NS, "circle"); c.setAttribute("r", "13"); c.setAttribute("fill", "#ffd84a"); c.setAttribute("stroke", "#101418"); c.setAttribute("stroke-width", "2"); c.dataset.i = i; sv.append(c); return c; });
      stage.append(sv);
      const pic = new Image(); pic.src = "data:image/jpeg;base64," + img.data;
      const draw = () => {
        const t = st.rot % 180, W = t ? img.h : img.w, H = t ? img.w : img.h, k = Math.min(1, 1400 / Math.max(W, H));
        cv.width = Math.round(W * k); cv.height = Math.round(H * k); const g = cv.getContext("2d");
        g.translate(cv.width / 2, cv.height / 2); g.rotate(st.rot * Math.PI / 180); const iw = img.w * k, ih = img.h * k; g.drawImage(pic, -iw / 2, -ih / 2, iw, ih);
        cv.style.filter = MODES[st.mode]; requestAnimationFrame(frame);
      };
      const frame = () => {
        const a = cv.getBoundingClientRect(), b = stage.getBoundingClientRect();
        Object.assign(sv.style, { left: a.left - b.left + "px", top: a.top - b.top + "px", width: a.width + "px", height: a.height + "px" });
        const P = st.c.map(([x, y]) => [x * a.width, y * a.height]); poly.setAttribute("points", P.map(q => q.join(",")).join(" "));
        dots.forEach((c, i) => { c.setAttribute("cx", P[i][0]); c.setAttribute("cy", P[i][1]); });
        bar(); 
      };
      let drag = null;
      stage.addEventListener("pointerdown", e => {
        const a = cv.getBoundingClientRect(); let best = -1, bd = 56;
        st.c.forEach(([x, y], i) => { const d = Math.hypot(a.left + x * a.width - e.clientX, a.top + y * a.height - e.clientY); if (d < bd) { bd = d; best = i; } });
        if (best < 0) return; e.preventDefault(); drag = best; stage.setPointerCapture(e.pointerId);
        dots[best].setAttribute("r", "18");
      });
      stage.addEventListener("pointermove", e => { if (drag == null) return; const a = cv.getBoundingClientRect(); st.c[drag] = [Math.min(1, Math.max(0, (e.clientX - a.left) / a.width)), Math.min(1, Math.max(0, (e.clientY - a.top) / a.height))]; frame(); });
      const up = () => { if (drag != null) dots[drag].setAttribute("r", "13"); drag = null; };
      stage.addEventListener("pointerup", up); stage.addEventListener("pointercancel", up);
      stage.addEventListener("contextmenu", e => e.preventDefault());
      const ro2 = new ResizeObserver(frame); ro2.observe(stage);
      const tools = el("div", { class: "row" }), B = (label, d0, f, on) => { const b = el("button", { "aria-pressed": String(!!on), onclick: f }); b.append(ico(d0), label); return b; };
      function bar() {
        const full = JSON.stringify(st.c) === JSON.stringify(FULL());
        tools.replaceChildren(
          B("Turn", '<path d="M19 12a7 7 0 1 1-2-5l2 2M19 4v5h-5"/>', () => { st.rot = (st.rot + 90) % 360; st.c = FULL(); draw(); }),
          B("Edges", '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/>', () => { st.c = full ? [[.06, .06], [.94, .06], [.94, .94], [.06, .94]] : FULL(); frame(); }, !full),
          B("Color", '<circle cx="12" cy="12" r="8"/>', () => { st.mode = "color"; draw(); }, st.mode === "color"),
          B("Gray", '<circle cx="12" cy="12" r="8" fill="currentColor" opacity=".45"/>', () => { st.mode = "gray"; draw(); }, st.mode === "gray"),
          B("B&W", '<path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/><circle cx="12" cy="12" r="8"/>', () => { st.mode = "bw"; draw(); }, st.mode === "bw"));
      }
      const close = v => { ro2.disconnect(); d.close(); d.remove(); done(v); };
      const use = el("button", { class: "go" }, "Done");
      use.onclick = async () => {
        use.disabled = true; use.textContent = "Working…";
        try { close(await F.fix({ data: img.data, rot: st.rot, mode: st.mode, corners: JSON.stringify(st.c) === JSON.stringify(FULL()) ? [] : st.c })); }
        catch (e) { say("That page couldn’t be adjusted.", 5000); use.disabled = false; use.textContent = "Done"; }
      };
      d.append(el("div", { class: "top" }, el("button", { onclick: () => close(null) }, "Cancel"), el("h2", { id: "adjH", tabindex: "-1", autofocus: "" }, "Adjust page"), use), stage, tools);
      d.addEventListener("cancel", e => { e.preventDefault(); close(null); });
      document.body.append(d); d.showModal(); bar();
      pic.decode().then(draw, () => { say("That page couldn’t be loaded."); close(null); });
    });
  }
  async function adjustPage(p) {
    if (!await needPro()) return;
    say("Getting the page ready…", 20000);
    let img; try { img = await window.pdfEditor.pageImage(p.id); } catch { return say("That page couldn’t be loaded.", 5000); }
    document.getElementById("toast").hidden = true;
    const out = await adjust(img); if (!out) return;
    try { await window.pdfEditor.replacePage(p.id, await scanToPdf([out])); say(img.objs ? "Page adjusted. Check that anything you added is still in the right spot." : "Page adjusted. Undo puts it back.", 5000); }
    catch (e) { console.log("[pdf] adjust failed " + (e && e.stack)); say("That page couldn’t be adjusted.", 5000); }
  }
  window.pdfAdjustTest = adjust;
  async function morePages() {           // scan more pages onto the end of this document
    if (!await needPro()) return;
    await scanHelp();
    let r; try { r = await F.scan(); } catch { return say("The scan didn’t work. Try again.", 5000); }
    if (!r.pages?.length) return gone();
    try { await window.pdfEditor.open([new File([await scanToPdf(r.pages)], "Scan.pdf", { type: "application/pdf" })], "add"); say(r.pages.length === 1 ? "Page added." : r.pages.length + " pages added."); }
    catch { say("Those pages couldn’t be added.", 5000); }
  }
  // right under the toolbar hint, while looking at a scan: the things people want next
  const idleRow = () => {
    const st = window.pdfEditor?.state?.(); if (!st?.scan) return null;
    const B2 = (label, d0, f, cls) => { const b = el("button", { class: cls || "line", onclick: f }); b.append(ico(d0), label); return b; };
    const row = el("div", { class: "row", style: "flex-wrap:wrap;overflow:visible;gap:6px", "data-hint": "Your scan is ready. Tap Save to keep a copy, or:" },
      B2("Adjust", '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/>', () => { const id = window.pdfEditor.currentPage(); if (id) adjustPage({ id }); }),
      B2("Scan more", '<path d="M12 5v14M5 12h14"/>', morePages),
      B2("Delete", '<path d="M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13"/>', () => window.pdfEditor.deleteDoc(), "line bad"));
    return row;
  };
  const pageButtons = (sel, B) => [B("Adjust", '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M9 12h6M12 9v6"/>', () => { document.getElementById("pgD").close(); adjustPage(sel[0]); }, sel.length !== 1)];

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
