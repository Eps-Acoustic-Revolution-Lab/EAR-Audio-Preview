Omnitone 1.3.0 — first-order ambisonic binaural renderer
=========================================================

`omnitone.min.js` in this directory is the unmodified classic (browser-script)
distribution of Google Omnitone 1.3.0, the last published release of
https://github.com/GoogleChrome/omnitone (Apache-2.0).

Source of this copy
-------------------

Copied byte-for-byte from the PanoPlayer repository
(https://github.com/jinnsjj/pano-player) at commit
18e851a7f7968b00f44baf3fe161b5838879c3e8, path `media/omnitone.min.js`. That
project received the file from the `foa-recon-demo` web player's `vendor`
directory.

Local SHA-256 (whole file, including the licence header):

    c62185a3c24480f72c15558b5b59b90b4a37b8aa58d9df765592d48a17a71246

The file is 46589 bytes. Verification:

    shasum -a 256 third-party/omnitone/omnitone.min.js

Upstream distribution
---------------------

The script is the release build of Omnitone 1.3.0. Its own header carries the
Apache License 2.0 notice; the full licence text is `Apache-2.0.txt` beside it.
Omnitone's copyright is held by Google Inc. (2016).

Embedded HRIR filters
---------------------

The build embeds the two HRIR WAV files used for binaural rendering, Base64
encoded inside the script (the `const L=[...]` data payload near the top). The
DSP and filter data are unchanged; the extension performs no runtime download
and requires no network access for binaural monitoring.

Local compatibility change
--------------------------

One CSP compatibility change was already present in the PanoPlayer copy and is
retained here unchanged: the empty `BufferList` rejection handler is written as
`this._rejectHandler=function(){}` instead of being produced by `new Function`,
which the extension's Content-Security-Policy forbids (`unsafe-eval` is not
allowed). Only that handler differs from the upstream minified build; no DSP
code, channel map or filter coefficient is modified.

Content-Security-Policy compatibility
------------------------------------

This extension already loads webview scripts with
`script-src 'wasm-unsafe-eval' 'nonce-…' blob: ${webview.cspSource}`. The
classic script is injected as a `<script nonce=…>` element from the packaged
`vscode-webview-resource` URI, so it is allowed by that policy without adding
`unsafe-eval`, `unsafe-inline` or any new host message type.

Redistribution
--------------

`LICENSE-pano-player.txt` is the MIT licence of the PanoPlayer project this copy
came from, retained because the vendored file was redistributed as part of that
project. It does not alter the Apache-2.0 terms of Omnitone itself.

Apache-2.0 §4 obligations for redistribution of this file:

1. The licence text is included (`Apache-2.0.txt`).
2. Modified files are identified (see "Local compatibility change" above).
3. All copyright, patent, trademark and attribution notices in the source are
   retained; the minified build keeps its `@license` header.
4. A NOTICE file, if the upstream distribution carried one, is reproduced. The
   upstream Omnitone 1.3.0 distribution ships no separate NOTICE file, and this
   document records that fact together with the provenance and hash above.
