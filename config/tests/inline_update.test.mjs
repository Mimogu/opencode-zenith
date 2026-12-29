import { test, expect } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const contrib = fileURLToPath(new URL("../../contrib/inline-slash/", import.meta.url));
const updaterSource = readFileSync(join(contrib, "opencode-inline-update"), "utf8");
const launcherValidationLine = updaterSource.split("\n").findIndex(line => line.includes('[[ $previous == "$opt"/opencode-inline-')) + 1;
expect(launcherValidationLine).toBeGreaterThan(0);

function failedUpdate(notifierExit, invalidLauncher = false) {
  const home = mkdtempSync(join(tmpdir(), "zenith-inline-update-"));
  try {
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    mkdirSync(join(home, ".local/lib/opencode-inline"), { recursive: true });
    for (const file of ["opencode-inline-update", "assets/notify-failure"]) {
      const source = join(contrib, file);
      const dest = file === "opencode-inline-update"
        ? join(home, ".local/bin/opencode-inline-update")
        : join(home, ".local/lib/opencode-inline/notify-failure");
      try {
        copyFileSync(source, dest);
        chmodSync(dest, 0o700);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    const desktop = join(home, "desktop");
    const versionFile = join(home, "opencode-cli.version");
    writeFileSync(versionFile, "2.6.7\n");
    const notify = join(home, "notify-send");
    const version = invalidLauncher ? "opencode-rune 2.6.7 (stable)" : "unexpected-version";
    writeFileSync(desktop, `#!/bin/sh\nprintf '${version}\\n'\n`, { mode: 0o700 });
    writeFileSync(notify, "#!/bin/sh\nprintf '%s\\n' \"$*\" > \"$HOME/notified\"\nexit \"${NOTIFY_EXIT:-0}\"\n", { mode: 0o700 });
    const launcher = join(home, ".local/bin/opencode-desktop");
    const target = invalidLauncher ? "/unexpected" : join(home, ".local/opt/opencode-inline-2.6.7/bin/opencode-desktop");
    symlinkSync(target, launcher);
    const result = spawnSync("bwrap", [
      "--unshare-all", "--die-with-parent", "--ro-bind", "/usr", "/usr", "--ro-bind", "/etc", "/etc",
      "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib", "/lib64",
      "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
      "--ro-bind", desktop, "/usr/bin/opencode-desktop", "--ro-bind", notify, "/usr/bin/notify-send",
      "--ro-bind", versionFile, "/usr/share/opencode/opencode-cli.version",
      "--bind", home, home, "--setenv", "HOME", home, "--setenv", "PATH", "/usr/bin:/bin",
      "--setenv", "NOTIFY_EXIT", String(notifierExit), join(home, ".local/bin/opencode-inline-update"),
    ], { encoding: "utf8", timeout: 30_000 });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    const expectedLine = invalidLauncher ? launcherValidationLine : "\\d+";
    expect(result.stderr).toMatch(new RegExp(`inline update failed at line ${expectedLine} \\(exit 1\\)`));
    expect(readFileSync(join(home, "notified"), "utf8")).toContain("OpenCode Desktop update failed");
    expect(readlinkSync(launcher)).toBe(target);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test("updater logs and notifies a failure without replacing its launcher", () => failedUpdate(0));
test("a failed notification preserves the updater failure", () => failedUpdate(1));
test("an invalid launcher path also logs and notifies", () => failedUpdate(0, true));
