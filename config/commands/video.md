---
description: Create a video with generate_video
agent: build
---

Video request: $ARGUMENTS

Use the native `generate_video` tool. Describe the scene, motion, and any
requested audio in `prompt`. Use `start` and `end` for exact frames and
`references` for guidance. Honor requested `duration` in seconds, `aspect`,
`resolution`, `sound`, and output `path`. Omit `model` unless the user
explicitly requested one.

Wait for the background completion notification without polling. Verify each
actual saved path with `file` and report its absolute path and file size.
If the tool is unavailable or fails, report the issue and stop. Do not
retry automatically or switch backends.
