// Local Windows paths can come from either the file picker or fs::canonicalize.
export const displayPath = (path: string) => path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
const separator = (path: string) => !path.startsWith("/") && path.includes("\\") ? "\\" : "/";

export function base(path: string) {
  return path.split(separator(path)).filter(Boolean).at(-1) || path;
}

export function join(path: string, name: string) {
  const sep = separator(path);
  return path.endsWith(sep) ? path + name : path + sep + name;
}

export function parent(path: string) {
  const sep = separator(path);
  // A drive, a network share (including WSL), and / are navigation roots.
  const root = path.match(/^(?:[A-Za-z]:[\\/]|[\\/]{2}(?:\?[\\/]UNC[\\/])?[^\\/]+[\\/][^\\/]+[\\/]?|[\\/])/i)?.[0] ?? "";
  const dir = path.endsWith(sep) ? path.slice(0, -1) : path;
  if (dir.length <= root.length) return path;
  return dir.slice(0, Math.max(root.length, dir.lastIndexOf(sep))) || path;
}
