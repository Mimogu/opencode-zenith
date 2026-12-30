# Inline slash suggestions (optional Linux desktop patch)

This patch targets OpenCode Desktop `v2.6.7` (applies cleanly to `v2.7.0`;
UI rebuild pending live GitHub fetch of `anomalyco/rune`). It opens command suggestions
after whitespace, filters at the caret, and inserts inline picks without
running desktop actions or replacing the rest of the draft. Zenith's standard
installer does not change your desktop binary.

Apply `assets/inline-slash.patch` with `git apply` from the root of the
matching `anomalyco/opencode` checkout. Build from `packages/desktop` using
the locked Cargo command and version variables in `assets/build.sh`.
The upstream desktop license is in `LICENSE.desktop`.

The included updater is for **existing per-user patched installations**.
It expects the Arch package layout (`/usr/bin/opencode-desktop` and
`/usr/share/opencode/opencode-cli.version`), a symlink at
`~/.local/bin/opencode-desktop` targeting
`~/.local/opt/opencode-inline-VERSION/bin/opencode-desktop`, and the
matching `fixture.json` in that version's root. It does not upgrade packages.

The script belongs in `~/.local/bin`, the contents of `assets/` in
`~/.local/lib/opencode-inline/`, and the two units in `~/.config/systemd/user/`.
Review the scripts before enabling the timer: when the packaged version
changes, the updater downloads the matching GitHub tag and builds its code.
It needs Git, Rust and desktop build dependencies, Bubblewrap, Xvfb, Xauth,
Python 3 and a working graphics adapter at `/dev/dri/renderD128`. If
`notify-send` is available, updater failures also produce a desktop alert;
failure details remain in the journal.

Run `opencode-inline-update --verify` to check the current patched app.
The timer checks every six hours. On patch, build or UI verification failure
the previous launcher remains in place. Inspect the user journal for
`opencode-inline-update.service` and disable the timer with
`systemctl --user disable --now opencode-inline-update.timer` if needed.
