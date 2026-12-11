// The packed form of the pixel rows in art/*.sprites.json, and how to read
// and write it. Used by sprites.ts when painting and by
// scripts/pack-sprites.mjs when converting the files.
//
// A row is one character per pixel: a palette key (a letter) or "." for
// see-through. Packed, it can also be:
//   "23.a48ba23."  a number before a character repeats that character
//   "7(l3kh)l3k"   a number before a group in brackets repeats the group
//   "="            the same as the row above
//   "=12"          the same as row 12 of this frame (the first row is 0)
//   "^"            the same as this row in the frame before
// A plain row is still valid, so rows can be written by hand either way.
// Palette keys must be letters: a digit would read as a repeat count.

/** Write out the repeated groups of one row, then its repeated characters. */
function unpackRow(row: string): string {
  return row
    .replace(/(\d+)\(([^()]*)\)/g, (_, n: string, group: string) => group.repeat(Number(n)))
    .replace(/(\d+)(\D)/g, (_, n: string, c: string) => c.repeat(Number(n)));
}

/**
 * The shortest packed form of a plain row. Works from the end of the row
 * back, keeping the best way to write everything from each position on.
 * Groups are not put inside groups.
 */
function packRow(row: string, groups = true): string {
  const best: string[] = [""];
  best[row.length] = "";
  for (let i = row.length - 1; i >= 0; i--) {
    let pick = row[i] + best[i + 1];
    const offer = (token: string, next: number) => {
      // A longer form must be strictly shorter to win, so ties stay readable.
      if (token.length + best[next].length < pick.length) pick = token + best[next];
    };
    let run = 1;
    while (row[i + run] === row[i]) run++;
    for (let n = 3; n <= run; n++) offer(n + row[i], i + n);
    if (groups) {
      for (let size = 2; i + size * 2 <= row.length; size++) {
        if (size <= run) continue; // one character repeated is a run, not a group
        const unit = row.slice(i, i + size);
        const inner = packRow(unit, false);
        for (let n = 2; row.startsWith(unit, i + size * (n - 1)); n++) offer(`${n}(${inner})`, i + size * n);
      }
    }
    best[i] = pick;
  }
  return best[0];
}

/** Turn packed frames back into plain rows, one character per pixel. */
export function unpackFrames(frames: string[][]): string[][] {
  const out: string[][] = [];
  frames.forEach((frame, f) => {
    const rows: string[] = [];
    frame.forEach((row, y) => {
      let plain: string | undefined;
      if (row === "=") plain = rows[y - 1];
      else if (row[0] === "=") plain = rows[Number(row.slice(1))];
      else if (row === "^") plain = out[f - 1]?.[y];
      else plain = unpackRow(row);
      if (plain === undefined) throw new Error(`frame ${f}, row ${y}: "${row}" points at a row that does not exist`);
      rows.push(plain);
    });
    out.push(rows);
  });
  return out;
}

/** Pack plain frames into the shortest form of each row. */
export function packFrames(frames: string[][]): string[][] {
  return frames.map((frame, f) =>
    frame.map((row, y) => {
      const options = [packRow(row)];
      const earlier = frame.indexOf(row);
      if (y > 0 && frame[y - 1] === row) options.push("=");
      else if (earlier < y) options.push("=" + earlier);
      if (f > 0 && frames[f - 1][y] === row) options.push("^");
      // The first option wins a tie, so a row stays readable where a pointer saves nothing.
      return options.reduce((best, o) => (o.length < best.length ? o : best));
    }),
  );
}
