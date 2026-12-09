import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

/** Build a known HEAD and unstaged change only inside the throwaway E2E workspace. */
export async function prepareReviewGit(workspace) {
  const git = (...args) =>
    promisify(execFile)("git", args, {
      cwd: workspace,
      timeout: 5000,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: join(workspace, "unused-gitconfig"),
      },
    });
  await mkdir(join(workspace, "docs"), { recursive: true });
  const file = join(workspace, "docs", "notes.txt");
  await writeFile(file, "Prior fixture marker\n");
  await git("init", "-q", "-b", "review-fixture");
  await git("add", "--", "docs/notes.txt");
  await git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-qm",
    "Review fixture",
  );
  const { stdout } = await git("rev-parse", "HEAD");
  await writeFile(file, "Heading\nVisible fixture line two\nVisible fixture line three\nEnd");
  return stdout.trim();
}
