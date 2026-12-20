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
    const A = window.Capacitor.registerPlugin("App"); await A.getInfo();
    console.log("[pdf] selftest ok, " + bytes.length + " bytes");
    document.getElementById("save").click(); await wait(600); document.querySelector("#dlg .go").click();   // leaves the share sheet up for the screenshot
  } catch (e) { console.log("[pdf] selftest FAILED " + (e && (e.stack || e.message))); }
}, { once: true });
