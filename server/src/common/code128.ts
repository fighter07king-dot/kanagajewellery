/**
 * Code 128 barcodes for jewellery tags (readable by any barcode gun and by phone cameras).
 * Uses code set B (letters, digits, punctuation), switching to code set C for runs of 4+ digits so tags like
 * RG00012 stay short enough for a 12 mm tag.
 */
// Bar/space module widths for values 0–106 (106 = stop, 7 elements).
export const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];
const START_B = 104, START_C = 105, CODE_C = 99, CODE_B = 100, STOP = 106;

/** Symbol values (start … data … checksum, stop) for printable ASCII text. */
export function code128Values(text: string): number[] {
  if (!/^[\x20-\x7e]+$/.test(text)) throw new Error('Barcode text must be plain letters and numbers');
  const vals: number[] = [];
  let i = 0;
  const digitsAt = (k: number) => { let n = 0; while (k + n < text.length && /\d/.test(text[k + n])) n++; return n; };
  let set: 'B' | 'C' = digitsAt(0) >= 4 && digitsAt(0) % 2 === 0 ? 'C' : 'B';
  vals.push(set === 'C' ? START_C : START_B);
  while (i < text.length) {
    const run = digitsAt(i);
    if (set === 'B' && run >= 4) {
      // Switch to C for an even number of digits; an odd leftover digit stays in B first.
      if (run % 2 === 1) { vals.push(text.charCodeAt(i) - 32); i++; }
      vals.push(CODE_C); set = 'C';
      continue;
    }
    if (set === 'C') {
      if (run >= 2) { vals.push(Number(text.substr(i, 2))); i += 2; continue; }
      vals.push(CODE_B); set = 'B';
      continue;
    }
    vals.push(text.charCodeAt(i) - 32); i++;
  }
  let sum = vals[0];
  for (let k = 1; k < vals.length; k++) sum += vals[k] * k;
  vals.push(sum % 103, STOP);
  return vals;
}

/** Bars as [startModule, widthModules] plus the total width in modules (quiet zones not included). */
export function code128Bars(text: string): { bars: [number, number][]; modules: number } {
  const bars: [number, number][] = [];
  let x = 0;
  for (const v of code128Values(text)) {
    const p = PATTERNS[v];
    for (let k = 0; k < p.length; k++) {
      const w = Number(p[k]);
      if (k % 2 === 0) bars.push([x, w]);
      x += w;
    }
  }
  return { bars, modules: x };
}
