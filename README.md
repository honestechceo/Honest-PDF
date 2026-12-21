# Honest PDF

A free PDF editor for iPhone and iPad, with a one-time Pro unlock (`com.honestech.pdfeditor.pro`: scanning, searchable scans, password lock). No accounts, ads or tracking; files stay on the device.

- `web/` is the editor: `index.html` (screen), `app.js` (everything it does), `lib/` (pdf.js draws pages, pdf-lib writes files).
- `app/native.js` connects it to iOS: Save opens the share sheet, and PDFs from other apps open here. `plugins/pdffiles` is the small iOS plugin behind it.
- `app/selftest.js` is only added to check builds. It draws, saves and re-reads a PDF in a simulated iPhone.
- Live updates: every push to `main` that changes `web/` or `app/` is also published as a GitHub release (`live-update.yml`). Installed copies download it and switch over at the next start, without App Store review. Changes to `plugins/`, `ci/` or the app version need a new App Store build; phones on an older build ignore updates not made for them.
- Every push to `main` that changes the app uploads a build to TestFlight once the Apple secrets are in. Raise `APP_VERSION` in `.github/workflows/ios.yml` for a new App Store version.

## One-time setup

1. Settings > Secrets and variables > Actions: add `APPLE_TEAM_ID`, `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_P8`, the same values as the 10mm repo.
2. Run the iPhone app workflow once. It registers the app ID `com.honestech.pdfeditor`, then stops at the upload because the app isn't in App Store Connect yet.
3. App Store Connect > Apps > + > New App: iOS, name "Honest PDF", that bundle ID, SKU `honest-pdf-001`.
4. Run the workflow again. The build shows up in TestFlight a few minutes after it uploads.

## Licenses

pdf.js (Apache 2.0), pdf-lib (MIT), and the pdf.js image decoders OpenJPEG (BSD) and PDFium JBIG2 (BSD). Texts are in `licenses/`.
