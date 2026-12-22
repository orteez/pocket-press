/** Browsers offer passkeys on https and localhost only, and never at an IP address (a phone on the dev server, say). */
export const passkeysSupported = (): boolean =>
  typeof PublicKeyCredential !== "undefined" && !/^[\d.]+$|^\[/.test(window.location.hostname)
