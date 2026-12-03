import { gunzipSync } from "node:zlib";
import type { SkillFile } from "./skillHash.js";

/**
 * Fetch a registered skill's files from its contentURI, so a verifier can re-hash them (rule C1).
 * Supported: GitHub tree URLs pinned to a commit, https://github.com/<owner>/<repo>/tree/<commit>[/<path>].
 * The repository tarball for that commit comes from codeload.github.com; only files under <path> are kept.
 */

export interface GithubRef {
  owner: string;
  repo: string;
  commit: string;
  path: string;
}

const TREE_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/tree\/([0-9a-fA-F]{7,40})(?:\/(.*?))?\/?$/;

export function parseGithubTreeUrl(uri: string): GithubRef | null {
  const m = TREE_RE.exec(uri.trim());
  if (!m) return null;
  return { owner: m[1]!, repo: m[2]!, commit: m[3]!, path: decodeURIComponent(m[4] ?? "") };
}

function cString(buf: Uint8Array, start: number, length: number): string {
  let end = start;
  while (end < start + length && buf[end] !== 0) end++;
  return new TextDecoder().decode(buf.subarray(start, end));
}

function parseOctal(buf: Uint8Array, start: number, length: number): number {
  const s = cString(buf, start, length).trim();
  return s ? Number.parseInt(s, 8) : 0;
}

function parsePax(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  const text = new TextDecoder().decode(data);
  let i = 0;
  while (i < text.length) {
    const space = text.indexOf(" ", i);
    if (space === -1) break;
    const len = Number.parseInt(text.slice(i, space), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(space + 1, i + len - 1);
    const eq = record.indexOf("=");
    if (eq !== -1) out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

export interface TarEntry {
  path: string;
  type: "file" | "dir" | "symlink" | "other";
  bytes: Uint8Array;
}

/** Minimal ustar/pax reader (enough for GitHub tarballs). */
export function readTar(tar: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  let paxPath: string | undefined;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const name = cString(header, 0, 100);
    const size = parseOctal(header, 124, 12);
    const typeflag = String.fromCharCode(header[156] ?? 0);
    const prefix = cString(header, 345, 155);
    const dataStart = offset + 512;
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (typeflag === "x") {
      paxPath = parsePax(data).path;
      continue;
    }
    if (typeflag === "g" || typeflag === "L" || typeflag === "K") {
      if (typeflag === "L") paxPath = cString(data, 0, data.length);
      continue;
    }
    const path = paxPath ?? (prefix ? `${prefix}/${name}` : name);
    paxPath = undefined;
    const type =
      typeflag === "0" || typeflag === "\0" || typeflag === "7"
        ? "file"
        : typeflag === "5"
          ? "dir"
          : typeflag === "2" || typeflag === "1"
            ? "symlink"
            : "other";
    entries.push({ path, type, bytes: type === "file" ? new Uint8Array(data) : new Uint8Array() });
  }
  return entries;
}

export class ContentFetchError extends Error {
  override name = "ContentFetchError";
}

/** Extract the skill folder's files from a GitHub tarball (top-level "<repo>-<sha>/" stripped). */
export function skillFilesFromTarball(gz: Uint8Array, path: string): SkillFile[] {
  const entries = readTar(gunzipSync(gz));
  const prefix = path ? `${path.replace(/^\/+|\/+$/g, "")}/` : "";
  const files: SkillFile[] = [];
  for (const e of entries) {
    const rel = e.path.split("/").slice(1).join("/"); // strip "<repo>-<sha>/"
    if (!rel.startsWith(prefix) || rel === prefix) continue;
    const inner = rel.slice(prefix.length);
    if (!inner) continue;
    if (e.type === "symlink") throw new ContentFetchError(`symlink inside the skill: ${inner}`);
    if (e.type === "file") files.push({ path: inner, bytes: e.bytes });
  }
  if (files.length === 0) throw new ContentFetchError(`no files under "${path}" in the tarball`);
  return files;
}

const MAX_TARBALL_BYTES = 50 * 1024 * 1024;
const TOO_LARGE = "repository tarball larger than 50 MB";

/** The body, or null as soon as it passes `cap` bytes (a huge repository is not downloaded to find that out). */
async function readCapped(res: Response, cap: number): Promise<Uint8Array | null> {
  if (Number(res.headers.get("content-length") ?? 0) > cap) {
    await res.body?.cancel();
    return null;
  }
  if (!res.body) {
    const all = new Uint8Array(await res.arrayBuffer());
    return all.length > cap ? null : all;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > cap) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

async function fetchTarballFiles(ref: GithubRef, fetchImpl: typeof fetch, cap: number): Promise<SkillFile[]> {
  const url = `https://codeload.github.com/${ref.owner}/${ref.repo}/tar.gz/${ref.commit}`;
  const res = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new ContentFetchError(`GET ${url} → ${res.status}`);
  const gz = await readCapped(res, cap);
  if (!gz) throw new ContentFetchError(TOO_LARGE);
  return skillFilesFromTarball(gz, ref.path);
}

/**
 * The canonical way to read a registered version's files: GitHub's tarball of the pinned commit (what the content
 * hash is defined over). Strict: no fallback, because the API's copy can differ (export-ignore).
 */
export async function fetchGithubSkill(uri: string, fetchImpl: typeof fetch = fetch): Promise<SkillFile[]> {
  const ref = parseGithubTreeUrl(uri);
  if (!ref) throw new ContentFetchError(`unsupported contentURI (need a GitHub tree URL pinned to a commit): ${uri}`);
  return fetchTarballFiles(ref, fetchImpl, MAX_TARBALL_BYTES);
}

interface TreeEntry {
  path: string;
  type: string;
  mode?: string;
  size?: number;
}
const MAX_API_FILES = 1000;
const MAX_API_BYTES = 20 * 1024 * 1024;

/** Every entry under the folder, through GitHub's API: the recursive tree, or a walk when the tree is truncated. */
async function listFolderViaApi(ref: GithubRef, fetchImpl: typeof fetch, headers: Record<string, string>): Promise<TreeEntry[]> {
  const api = `https://api.github.com/repos/${ref.owner}/${ref.repo}`;
  const dir = ref.path.replace(/^\/+|\/+$/g, "");
  const res = await fetchImpl(`${api}/git/trees/${ref.commit}?recursive=1`, { headers, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new ContentFetchError(`GitHub API ${res.status} listing ${ref.owner}/${ref.repo}`);
  const listing = (await res.json()) as { truncated?: boolean; tree: TreeEntry[] };
  if (!listing.truncated) return listing.tree.filter((e) => !dir || e.path.startsWith(`${dir}/`));
  const out: TreeEntry[] = [];
  const walk = async (d: string, depth: number): Promise<void> => {
    if (depth > 8) throw new ContentFetchError("skill folder nested too deep");
    const r = await fetchImpl(`${api}/contents/${d.split("/").map(encodeURIComponent).join("/")}?ref=${ref.commit}`, { headers, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new ContentFetchError(`GitHub API ${r.status} listing ${d}`);
    for (const e of (await r.json()) as { path: string; type: string; size?: number }[]) {
      if (e.type === "dir") await walk(e.path, depth + 1);
      else out.push({ path: e.path, type: "blob", ...(e.type === "symlink" ? { mode: "120000" } : {}), size: e.size });
      if (out.length > MAX_API_FILES) throw new ContentFetchError(`more than ${MAX_API_FILES} files in the skill folder`);
    }
  };
  await walk(dir, 0);
  return out;
}

/**
 * For the Red-Line Check of any public skill folder: the tarball, or, when the whole repository is too big to
 * download (or too slow), just the folder through GitHub's API. Reports say which (`via`). Never use this for a
 * registered version's content hash: see `fetchGithubSkill`.
 */
export async function fetchGithubSkillFolder(
  uri: string,
  fetchImpl: typeof fetch = fetch,
  opts: { maxTarballBytes?: number; githubToken?: string } = {},
): Promise<{ files: SkillFile[]; via: "tarball" | "api" }> {
  const ref = parseGithubTreeUrl(uri);
  if (!ref) throw new ContentFetchError(`unsupported contentURI (need a GitHub tree URL pinned to a commit): ${uri}`);
  try {
    return { files: await fetchTarballFiles(ref, fetchImpl, opts.maxTarballBytes ?? MAX_TARBALL_BYTES), via: "tarball" };
  } catch (e) {
    const tooBig = e instanceof ContentFetchError && e.message === TOO_LARGE;
    const slow = (e as Error).name === "TimeoutError" || (e as Error).name === "AbortError";
    if (!tooBig && !slow) throw e;
  }
  const headers: Record<string, string> = { accept: "application/vnd.github+json", ...(opts.githubToken ? { authorization: `Bearer ${opts.githubToken}` } : {}) };
  const entries = await listFolderViaApi(ref, fetchImpl, headers);
  const dir = ref.path.replace(/^\/+|\/+$/g, "");
  if (entries.some((e) => e.mode === "120000")) throw new ContentFetchError("symlink inside the skill");
  const blobs = entries.filter((e) => e.type === "blob");
  if (!blobs.length) throw new ContentFetchError(`no files under "${dir}"`);
  if (blobs.length > MAX_API_FILES) throw new ContentFetchError(`more than ${MAX_API_FILES} files in the skill folder`);
  if (blobs.reduce((n, e) => n + (e.size ?? 0), 0) > MAX_API_BYTES) throw new ContentFetchError("skill folder larger than 20 MB");
  const files: SkillFile[] = [];
  for (let i = 0; i < blobs.length; i += 8) {
    const batch = await Promise.all(
      blobs.slice(i, i + 8).map(async (b) => {
        const url = `https://raw.githubusercontent.com/${ref.owner}/${ref.repo}/${ref.commit}/${b.path.split("/").map(encodeURIComponent).join("/")}`;
        const r = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
        if (!r.ok) throw new ContentFetchError(`GET ${url} → ${r.status}`);
        return { path: dir ? b.path.slice(dir.length + 1) : b.path, bytes: new Uint8Array(await r.arrayBuffer()) };
      }),
    );
    files.push(...batch);
  }
  return { files, via: "api" };
}
