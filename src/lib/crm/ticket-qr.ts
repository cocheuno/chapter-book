import qrcode from "qrcode-generator";

export type QrCode = { path: string; size: number };

/** The dark squares as one SVG path, one unit a square. The page adds the white border scanners need. */
export function qrPath(text: string): QrCode {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  let path = "";
  for (let row = 0; row < size; row++) {
    let run = 0;
    for (let col = 0; col <= size; col++) {
      if (col < size && code.isDark(row, col)) {
        run += 1;
      } else if (run > 0) {
        path += `M${col - run} ${row}h${run}v1h-${run}z`;
        run = 0;
      }
    }
  }
  return { path, size };
}
