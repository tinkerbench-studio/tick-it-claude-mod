---
name: upload-screenshots
description: Upload a ticket's before/after pictures to Tick-it with the mod's upload_pictures tool (without the mod, presign_screenshot_upload and confirm_screenshot) instead of committing them. Use when a UI change needs its pictures, or on /tick-it:upload-screenshots.
argument-hint: <ticket key> <picture folder>
---

Upload the picture files in a folder for a ticket (`$ARGUMENTS`: the ticket key, then the folder; the repository is the `origin` remote's owner/name).

Upload only pictures that differ, or that are of something new. First run the repository's comparison on the before and after pictures, and take what it reports unchanged out of the folder: a required entry it marks `unchanged` needs no upload. Something new has no before: upload it under the required name itself, since an `-after` with no `-before` covers nothing.

With the tick-it mod, call its `mcp__tick-it__upload_pictures` tool (`ticket`, the ticket key; `folder`): it presigns, PUTs and confirms the pictures in the folder, 100 to a call, and answers with how many were uploaded and why each failed one failed, so no upload URL passes through the session. Do not call `presign_screenshot_upload` or `confirm_screenshot` yourself. `/tick-it upload <ticket key> <dir>` is the same upload for a person to type.

Without the mod (the session has no such tool), do these four:

1. `node ${CLAUDE_PLUGIN_ROOT}/scripts/upload-screenshots.mjs plan <dir>` prints the `{ name, type }` of each picture.
2. Call `presign_screenshot_upload` (repository, ticket, `pictures`) once per 100 pictures, `pictures` being up to 100 of those `{ name, type }`. The answer's `pictures` has an entry for each, in the same order, with `url` and `headers`, or `error`: name each refused picture with its `error`. Save the entries that have a `url` as a JSON array in a scratch file (an answer too long to show is saved to a file: take them from it, such as with `jq '[.pictures[] | select(.url)]'`).
3. `node ${CLAUDE_PLUGIN_ROOT}/scripts/upload-screenshots.mjs put <dir> <presigned.json>` PUTs each file and prints `{ "confirm": [{ "name" }] }` for those accepted.
4. Call `confirm_screenshot` (repository, ticket, `names`) once per 100 names printed. The answer's `pictures` has `confirmed` for each, with `error` when it is false: name each of those, and each the PUT refused, with its reason. Only then is a picture confirmed. Never commit the pictures.

Before review, run `node ${CLAUDE_PLUGIN_ROOT}/scripts/ui-evidence-check.mjs <ticket key>`: it fails a UI change (`design.uiPaths` in `.tick-it/config.json`) that commits pictures, and a `<name>-before`/`<name>-after` pair in the pictures folder with identical bytes (the sample does not show the change). It does not ask Tick-it whether pictures were uploaded; `/tick-it done` does.
