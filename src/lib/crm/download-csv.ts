export function downloadCsv(file: { csv: string; filename: string }) {
  const blob = new Blob([file.csv], { type: "text/csv" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = file.filename;
  link.click();
  const href = link.href;
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
