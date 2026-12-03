import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ContentFetchError, fetchGithubSkill, fetchGithubSkillFolder, parseGithubTreeUrl, skillFilesFromTarball } from "../src/content.js";
import { hashSkillDir } from "../src/skillDir.js";
import { hashSkillFiles } from "../src/skillHash.js";

describe("parseGithubTreeUrl", () => {
  it("accepts commit-pinned tree URLs only", () => {
    expect(parseGithubTreeUrl("https://github.com/acme/skills/tree/0123abc/skills/demo")).toEqual({
      owner: "acme",
      repo: "skills",
      commit: "0123abc",
      path: "skills/demo",
    });
    expect(parseGithubTreeUrl("https://github.com/acme/skills/tree/0123abcd")?.path).toBe("");
    expect(parseGithubTreeUrl("https://github.com/acme/skills/tree/main/skills/demo")).toBeNull(); // branch, not a commit
    expect(parseGithubTreeUrl("https://gitlab.com/acme/skills/tree/0123abc")).toBeNull();
  });
});

// GitHub's codeload tarballs are `git archive` output, so build one the same way.
describe("skillFilesFromTarball (git archive, like GitHub)", () => {
  let repo: string;
  let gz: Uint8Array;
  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), "cs-repo-"));
    const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "pipe" });
    git("init", "-q");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "test");
    await mkdir(join(repo, "skills", "demo", "scripts"), { recursive: true });
    await writeFile(join(repo, "README.md"), "outside the skill");
    await writeFile(join(repo, "skills", "demo", "SKILL.md"), "# demo\n");
    await writeFile(join(repo, "skills", "demo", "scripts", "run.mjs"), "console.log(1)\n");
    const long = "a".repeat(120); // forces a pax path header
    await writeFile(join(repo, "skills", "demo", `${long}.md`), "long name");
    git("add", "-A");
    git("commit", "-q", "-m", "init");
    const sha = git("rev-parse", "HEAD").toString().trim();
    const out = join(repo, "archive.tar.gz");
    execFileSync("git", ["-C", repo, "archive", "--format=tar.gz", `--prefix=skills-${sha}/`, "-o", out, "HEAD"]);
    gz = new Uint8Array(await readFile(out));
  });
  afterAll(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("extracts exactly the skill folder and hashes like the local directory", async () => {
    const files = skillFilesFromTarball(gz, "skills/demo");
    expect(files.map((f) => f.path).sort()).toEqual([`${"a".repeat(120)}.md`, "SKILL.md", "scripts/run.mjs"].sort());
    expect(hashSkillFiles(files).contentHash).toBe((await hashSkillDir(join(repo, "skills", "demo"))).contentHash);
  });

  it("fails clearly when the path does not exist", () => {
    expect(() => skillFilesFromTarball(gz, "skills/nope")).toThrow(ContentFetchError);
  });

  it("fetchGithubSkill downloads from codeload for the pinned commit", async () => {
    const seen: string[] = [];
    const fakeFetch = (async (url: string) => {
      seen.push(url);
      return new Response(gz);
    }) as unknown as typeof fetch;
    const files = await fetchGithubSkill("https://github.com/acme/skills/tree/0123abcd/skills/demo", fakeFetch);
    expect(seen).toEqual(["https://codeload.github.com/acme/skills/tar.gz/0123abcd"]);
    expect(files).toHaveLength(3);
  });

  // A fake GitHub: codeload serves the tarball; the API and raw serve the same folder file by file.
  const URI = "https://github.com/acme/skills/tree/0123abcd/skills/demo";
  const fakeGithub = (opts: { truncated?: boolean; symlink?: boolean } = {}) => {
    const seen: string[] = [];
    const inFolder = () => skillFilesFromTarball(gz, "skills/demo").map((f) => ({ path: `skills/demo/${f.path}`, bytes: f.bytes }));
    const impl = (async (url: string) => {
      seen.push(url);
      if (url.startsWith("https://codeload.github.com/")) return new Response(gz);
      if (url.includes("/git/trees/")) {
        const tree = [{ path: "README.md", type: "blob", size: 17 }, { path: "skills", type: "tree" }, ...inFolder().map((f) => ({ path: f.path, type: "blob", size: f.bytes.length }))];
        if (opts.symlink) tree.push({ path: "skills/demo/link", type: "blob", mode: "120000", size: 4 } as never);
        return Response.json({ truncated: opts.truncated ?? false, tree });
      }
      if (url.includes("/contents/")) {
        const dir = decodeURIComponent(url.split("/contents/")[1]!.split("?")[0]!);
        const kids = new Map<string, string>();
        for (const f of inFolder()) {
          if (!f.path.startsWith(`${dir}/`)) continue;
          const rest = f.path.slice(dir.length + 1);
          kids.set(rest.includes("/") ? `${dir}/${rest.split("/")[0]}` : f.path, rest.includes("/") ? "dir" : "file");
        }
        return Response.json([...kids].map(([path, type]) => ({ path, type, size: 1 })));
      }
      if (url.startsWith("https://raw.githubusercontent.com/acme/skills/0123abcd/")) {
        const path = decodeURIComponent(url.slice("https://raw.githubusercontent.com/acme/skills/0123abcd/".length));
        const f = inFolder().find((x) => x.path === path);
        return f ? new Response(f.bytes) : new Response("nope", { status: 404 });
      }
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;
    return { impl, seen };
  };

  it("fetchGithubSkillFolder: the tarball when it fits, the same files through the API when it does not", async () => {
    const small = await fetchGithubSkillFolder(URI, fakeGithub().impl);
    expect(small.via).toBe("tarball");
    const gh = fakeGithub();
    const big = await fetchGithubSkillFolder(URI, gh.impl, { maxTarballBytes: 16 });
    expect(big.via).toBe("api");
    expect(gh.seen.some((u) => u.includes("/git/trees/0123abcd?recursive=1"))).toBe(true);
    expect(hashSkillFiles(big.files).contentHash).toBe(hashSkillFiles(small.files).contentHash);
  });

  it("fetchGithubSkillFolder walks just the folder when the repository's tree is truncated, and refuses symlinks", async () => {
    const small = await fetchGithubSkillFolder(URI, fakeGithub().impl);
    const walked = await fetchGithubSkillFolder(URI, fakeGithub({ truncated: true }).impl, { maxTarballBytes: 16 });
    expect(walked.via).toBe("api");
    expect(hashSkillFiles(walked.files).contentHash).toBe(hashSkillFiles(small.files).contentHash);
    await expect(fetchGithubSkillFolder(URI, fakeGithub({ symlink: true }).impl, { maxTarballBytes: 16 })).rejects.toThrow(/symlink/);
  });

  it("fetchGithubSkill stays strict: a tarball over the cap is an error, never an API copy", async () => {
    const huge = (async () => new Response(gz, { headers: { "content-length": String(60 * 1024 * 1024) } })) as unknown as typeof fetch;
    await expect(fetchGithubSkill(URI, huge)).rejects.toThrow(/larger than 50 MB/);
  });
});
