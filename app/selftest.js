// Only in the build check, never in an app that ships: proves the real app can draw, save and read back a PDF.
addEventListener("pdf-ready", async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  try {
    for (let i = 0; i < 60 && !(document.querySelector(".pg canvas")?.width > 300); i++) await wait(500);
    const c = document.querySelector(".pg canvas"), px = c.getContext("2d").getImageData(c.width / 2, 8, 1, 1).data;
    if (!(px[0] > 200 && px[2] < 140)) throw new Error("the sample page did not draw: " + [...px]);
    console.log("[pdf] page drawn " + c.width + "x" + c.height);
    const bytes = await window.pdfEditor.build(), data = await window.pdfB64(new Blob([bytes]));
    const { url } = await window.pdfFiles.stage({ name: "Self test.pdf", data }), back = await window.pdfFiles.read({ url });
    if (back.data !== data || back.name !== "Self test.pdf") throw new Error("the file changed on the way");
    const locked = await window.pdfFiles.stage({ name: "Locked.pdf", data, password: "test1234" }), lk = atob((await window.pdfFiles.read({ url: locked.url })).data);
    if (!lk.includes("/Encrypt")) throw new Error("the password lock was not added");
    console.log("[pdf] password lock ok");
    const c2 = document.createElement("canvas"); c2.width = 850; c2.height = 1100; const g = c2.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, 850, 1100); g.fillStyle = "#000"; g.font = "40px sans-serif"; g.fillText("Invoice 1042", 80, 120);
    const scanned = await window.pdfScanToPdf([{ data: c2.toDataURL("image/jpeg").split(",")[1], w: 850, h: 1100, lines: [{ t: "Invoice 1042", x: .094, y: .875, w: .3, h: .04 }] }]);
    const sd = await window.pdfjsTest(scanned); if (!sd.includes("Invoice 1042")) throw new Error("scanned text is not searchable: " + sd);
    console.log("[pdf] scan to searchable PDF ok");
    const c3 = document.createElement("canvas"); c3.width = 900; c3.height = 600; const g3 = c3.getContext("2d"); g3.fillStyle = "#fff"; g3.fillRect(0, 0, 900, 600); g3.fillStyle = "#000"; g3.fillRect(0, 0, 450, 600); g3.font = "bold 70px sans-serif"; g3.fillStyle = "#fff"; g3.fillText("HELLO", 60, 320);
    const fx = await window.pdfFiles.fix({ data: c3.toDataURL("image/jpeg", .9).split(",")[1], rot: 90, mode: "gray", corners: [[0, 0], [1, 0], [1, .5], [0, .5]] });
    const im3 = new Image(); im3.src = "data:image/jpeg;base64," + fx.data; await im3.decode(); const c4 = document.createElement("canvas"); c4.width = fx.w; c4.height = fx.h; const g4 = c4.getContext("2d"); g4.drawImage(im3, 0, 0);
    const top = g4.getImageData(fx.w / 2, 4, 1, 1).data, bot = g4.getImageData(fx.w / 2, fx.h - 4, 1, 1).data;
    if (!(fx.w === 600 && Math.abs(fx.h - 450) < 3 && top[0] < 60)) throw new Error("adjust: wrong turn or crop " + fx.w + "x" + fx.h + " top " + top[0] + " bottom " + bot[0]);
    console.log("[pdf] adjust ok " + fx.w + "x" + fx.h + ", words: " + fx.lines.map(l => l.t).join(" "));
    const A = window.Capacitor.registerPlugin("App"); await A.getInfo();
    console.log("[pdf] selftest ok, " + bytes.length + " bytes");
    document.getElementById("save").click(); await wait(600); document.querySelector("#dlg .go").click();   // leaves the share sheet up for the screenshot
  } catch (e) { console.log("[pdf] selftest FAILED " + (e && e.message) + " | " + (e && e.stack)); }
}, { once: true });
