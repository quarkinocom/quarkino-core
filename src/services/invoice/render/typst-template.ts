import type { RenderModel } from "./render-model.js";

/**
 * The invoice page, as Typst source (T62.5, #316).
 *
 * Every dynamic value is emitted as a Typst STRING LITERAL through
 * `typstString` — never interpolated into markup — so a buyer named
 * `#import` or `*bold*` is four characters on a page, not code. The
 * compiler additionally runs with `--root` at the render's own scratch
 * directory (typst.ts), so even an escape bug cannot read a file.
 *
 * Layout choices that carry acceptance criteria:
 *  - the line table uses `table.header(...)`, which repeats on every page,
 *    and the totals block sits AFTER the table — so a 60-line invoice paginates
 *    with headers on each page and totals exactly once (AC 6);
 *  - direction and language come from the model (`dir: rtl`, `lang: "fa"` on
 *    a Persian render), which is what engages Typst's own BiDi and shaping —
 *    the property the T62.5a spike measured token-for-token against Chromium;
 *  - the font stack is the vendored Naskh behind the compiler's embedded
 *    Libertinus, both pinned (AC 1).
 */

/** A Typst string literal: quotes and backslashes escaped, controls stripped. */
export function typstString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (cp < 0x20 || cp === 0x7f) out += `\\u{${cp.toString(16)}}`;
    else out += ch;
  }
  return out + '"';
}

const s = typstString;

function block(lines: readonly (string | null | false)[]): string {
  return lines.filter((line): line is string => typeof line === "string").join("\n");
}

/** The complete `main.typ` for one render. */
export function typstSource(model: RenderModel, logoFile: string | null): string {
  const dir = model.rtl ? "rtl" : "ltr";
  const startAlign = model.rtl ? "right" : "left";
  const endAlign = model.rtl ? "left" : "right";

  const header = block([
    "#grid(columns: (1fr, auto), align: (x, y) => if x == 0 { " +
      startAlign +
      " } else { " +
      endAlign +
      " },",
    "  [",
    logoFile
      ? `    #image(${s(logoFile)}, height: 1.4cm)`
      : `    #text(size: 16pt, weight: "bold")[#${s(model.brandName)}]`,
    "  ],",
    "  [",
    `    #text(size: 20pt, weight: "bold")[#${s(model.title)}]`,
    `    #linebreak()`,
    `    #text(size: 11pt)[#${s(model.documentNumber)}]`,
    ...model.dateRows.map(
      (row) => `    #linebreak()\n    #text(size: 9pt)[#${s(row.label)}#h(0.5em)#${s(row.value)}]`,
    ),
    "  ],",
    ")",
    logoFile ? `#text(size: 12pt, weight: "bold")[#${s(model.brandName)}]` : null,
    model.amendsLine ? `#text(size: 10pt, style: "italic")[#${s(model.amendsLine)}]` : null,
    model.reasonLine ? `#text(size: 9pt)[#${s(model.reasonLine)}]` : null,
  ]);

  const party = (party: { heading: string; lines: string[] }) =>
    block([
      "  [",
      `    #text(size: 9pt, weight: "bold", fill: rgb(90, 90, 90))[#${s(party.heading)}]`,
      ...party.lines.map((line) => `    #linebreak()\n    #${s(line)}`),
      "  ],",
    ]);

  const lineRows = model.lines
    .map((line) =>
      [
        `  [#${s(line.index)}],`,
        `  [#${s(line.title)}${line.reference ? `#linebreak()#text(size: 8pt, fill: rgb(120, 120, 120))[#${s(line.reference)}]` : ""}],`,
        `  [#${s(line.quantity)}],`,
        `  [#${s(line.unitPrice)}],`,
        `  [#${s(line.total)}],`,
      ].join("\n"),
    )
    .join("\n");

  const totalRows = model.totals
    .map((row) =>
      row.strong
        ? `  table.cell(stroke: (top: 0.8pt))[#text(weight: "bold")[#${s(row.label)}]], table.cell(stroke: (top: 0.8pt))[#text(weight: "bold")[#${s(row.value)}]],`
        : `  [#${s(row.label)}], [#${s(row.value)}],`,
    )
    .join("\n");

  return block([
    `#set page(paper: "a4", margin: (x: 1.6cm, top: 1.8cm, bottom: 2.2cm), footer: context [`,
    `  #set text(size: 8pt, fill: rgb(120, 120, 120))`,
    `  #grid(columns: (1fr, auto),`,
    `    [#${s(model.integrityLine)}],`,
    `    [#${s(model.pageParts.before)}#counter(page).display(${s(model.digitPattern)})#${s(model.pageParts.between)}#numbering(${s(model.digitPattern)}, counter(page).final().first())#${s(model.pageParts.after)}],`,
    `  )`,
    `])`,
    `#set text(font: ("Libertinus Serif", "Noto Naskh Arabic"), size: 10pt, lang: ${s(model.lang)}, dir: ${dir})`,
    header,
    `#v(1.2em)`,
    `#grid(columns: (1fr, 1fr), gutter: 1.5em,`,
    party(model.seller),
    party(model.buyer),
    `)`,
    `#v(1.5em)`,
    `#table(`,
    `  columns: (auto, 1fr, auto, auto, auto),`,
    `  align: (x, y) => if x == 1 { ${startAlign} } else { ${endAlign} },`,
    `  stroke: (x, y) => (bottom: 0.4pt + rgb(210, 210, 210)),`,
    `  table.header(`,
    `    [], [#text(weight: "bold")[#${s(model.columns.item)}]], [#text(weight: "bold")[#${s(model.columns.quantity)}]], [#text(weight: "bold")[#${s(model.columns.unitPrice)}]], [#text(weight: "bold")[#${s(model.columns.total)}]],`,
    `  ),`,
    lineRows,
    `)`,
    `#v(1em)`,
    `#align(${endAlign})[`,
    `  #table(columns: (auto, auto), align: ${endAlign}, stroke: none, column-gutter: 2em,`,
    totalRows,
    `  )`,
    `]`,
    ...model.taxNotes.map(
      (note, index) =>
        `#v(${index === 0 ? "0.8em" : "0.3em"})\n#text(size: 9pt, style: "italic")[#${s(note)}]`,
    ),
    model.paymentReferenceLine
      ? `#v(0.4em)\n#text(size: 9pt)[#${s(model.paymentReferenceLine)}]`
      : null,
  ]);
}
