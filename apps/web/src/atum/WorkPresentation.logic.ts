export type WorkFileKind = "document" | "image" | "sheet" | "file";

const KIND_BY_EXTENSION: Record<string, WorkFileKind> = {
  md: "document",
  markdown: "document",
  txt: "document",
  doc: "document",
  docx: "document",
  rtf: "document",
  pdf: "document",
  pages: "document",
  html: "document",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  svg: "image",
  heic: "image",
  csv: "sheet",
  tsv: "sheet",
  xls: "sheet",
  xlsx: "sheet",
  numbers: "sheet",
};

export function workFileKind(path: string): WorkFileKind {
  const name = path.split(/[/\\]/).at(-1) ?? path;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? (KIND_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? "file") : "file";
}
