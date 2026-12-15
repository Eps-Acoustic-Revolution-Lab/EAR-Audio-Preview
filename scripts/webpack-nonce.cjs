"use strict";

if (typeof document !== "undefined") {
  const current = document.currentScript;
  const nonce =
    (current && (current.nonce || current.getAttribute("nonce"))) ||
    (function findNonce() {
      const el = document.querySelector("script[nonce]");
      return el ? el.nonce || el.getAttribute("nonce") || "" : "";
    })();
  if (nonce) {
    __webpack_nonce__ = nonce;
  }
}
