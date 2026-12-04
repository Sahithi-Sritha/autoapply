// A minimal PDF writer for the tailored resumes.
//
// The repo's server side stays dependency-free (no npm packages at the root, the
// Lambda ships only what its runtime has), so instead of pulling in a PDF library
// the tailored resume is rendered here: plain text laid out on A4 pages in one
// standard font. It is deliberately plain — a resume's content is what matters —
// and it is enough for the ATS form upload, which reads the file's text.
//
// Only what the tailored text needs: headings (lines the marker kept), wrapped
// paragraphs, page breaks. Latin-1 only, like the base-14 fonts allow; characters
// outside it are transliterated down so nothing is dropped.

const PAGE_W = 595.28, PAGE_H = 841.89;          // A4, points
const MARGIN = 54;                                // 0.75 inch
const FONT_MAIN = "F1", FONT_BOLD = "F2";
const SIZE_BODY = 9.5, SIZE_HEAD = 11, LEAD = 13;

// WinAnsi (the base-14 fonts' encoding) has no glyphs for these; fold them down
// instead of emitting a byte the viewer renders wrong.
const FOLD = { "\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-", "\u2022": "-", "\u2026": "...", "\u00a0": " ", "\u200b": "", "\u2019\u2019": "''" };

function fold(text) {
  let out = "";
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    if (ch in FOLD) out += FOLD[ch];
    else if (code === 10 || code === 13) out += ch;
    else if (code < 32) out += " ";
    else if (code <= 255) out += ch;
    else if (LatinFold[ch]) out += LatinFold[ch];
    else out += "?";
  }
  return out;
}

// A few common Unicode letters down to their Latin-1 look-alikes.
const LatinFold = { "\u0101": "a", "\u0100": "A", "\u0113": "e", "\u012b": "i", "\u014d": "o", "\u016b": "u", "\u0101": "a", "\u1e83": "w", "\u1e81": "W", "\u1e6b": "t", "\u1e0d": "d", "\u1e63": "s", "\u1e63": "s", "\u1e63": "s", "\u1e45": "n", "\u1e5b": "r", "\u1e37": "l", "\u1e43": "m", "\u1e25": "h", "\u00a0": " " };

// Rough Helvetica widths (per 1000 units) are unnecessary — the layout wraps on an
// average character width, which is stable enough for plain text and keeps this file
// small. 0.52 em average for Helvetica mixed case.
const AVG = 0.5 * SIZE_BODY;

function wrap(text, maxWidth, size) {
  const perLine = Math.max(20, Math.floor(maxWidth / (0.5 * size)));
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    if (!raw.trim()) { out.push(""); continue; }
    const isHeading = /^#{1,3}\s/.test(raw) || /:$/.test(raw.trim()) && raw.trim().length < 60;
    const limit = isHeading ? Math.floor(perLine * SIZE_HEAD / size) : perLine;
    let line = "";
    for (const word of raw.split(/\s+/)) {
      if (!line) { line = word; continue; }
      if ((line + " " + word).length <= limit) line += " " + word;
      else { out.push(line); line = word; }
    }
    if (line) out.push(line);
  }
  return out;
}

function esc(s) {
  return s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/**
 * Render tailored resume text to a PDF Buffer. Headings: markdown-style `#`/`##`
 * lines and short "Something:" lines render bold; everything else is body text.
 */
function renderPdf(text) {
  const lines = wrap(fold(text), PAGE_W - 2 * MARGIN, SIZE_BODY);
  const pages = [];
  let content = [];
  let y = PAGE_H - MARGIN;

  const push = (line) => content.push(line);
  const newPage = () => { pages.push(content); content = []; y = PAGE_H - MARGIN; };

  for (const raw of lines) {
    const isHeading = /^#{1,3}\s/.test(raw) || (/^[^a-z]*[A-Z][^a-z]*:$/.test(raw.trim()) && raw.trim().length < 60);
    const size = isHeading ? SIZE_HEAD : SIZE_BODY;
    const font = isHeading ? FONT_BOLD : FONT_MAIN;
    if (y - LEAD < MARGIN) newPage();
    if (isHeading) {
      if (content.length) { y -= 6; }            // a little air before headings
      if (y - LEAD < MARGIN) newPage();
    }
    const clean = raw.replace(/^#{1,3}\s/, "");
    push(`BT /${font} ${size} Tf ${MARGIN} ${y.toFixed(1)} Td (${esc(clean)}) Tj ET`);
    y -= size === SIZE_HEAD ? LEAD + 2 : LEAD;
  }
  pages.push(content);

  // Assemble the PDF objects.
  const objects = [];
  const addObj = (body) => { objects.push(body); return objects.length; };
  const fontMain = addObj(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>`);
  const fontBold = addObj(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>`);
  const pageObjIds = [];
  const contentIds = [];
  for (const page of pages) {
    const stream = page.join("\n");
    contentIds.push(addObj(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`));
    pageObjIds.push(null); // filled after the page objects exist
  }
  // Pages reference Contents and each other through the tree, so create page objects
  // now that content object numbers are known.
  const pagesId = objects.length + pageObjIds.length + 1; // +1 for the page-tree object added after
  const pageIds = [];
  pageObjIds.forEach((_, i) => {
    const id = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /${FONT_MAIN} ${fontMain} 0 R /${FONT_BOLD} ${fontBold} 0 R >> >> ` +
      `/Contents ${contentIds[i]} 0 R >>`);
    pageIds.push(id);
  });
  const kids = pageIds.map((id) => `${id} 0 R`).join(" ");
  const treeId = addObj(`<< /Type /Pages /Kids [${kids}] /Count ${pageIds.length} >>`);
  const catalogId = addObj(`<< /Type /Catalog /Pages ${treeId} 0 R >>`);

  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

module.exports = { renderPdf };
