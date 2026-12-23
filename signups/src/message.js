// A message the app can check: a compact JWS, ES256 (the backend's docs/EARLY-ACCESS.md, "Delivered by the website").
// The app holds only the public half of the key, so it can read what this website signs and sign nothing itself.

const CURVE = { name: "ECDSA", namedCurve: "P-256" };

const base64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const bytesOf = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

function base64url(bytes) {
  let s = "";
  // in pieces: a long message is more than one call can take
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const part = (value) => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** A new key pair as two lines of base64: { publicKey } (SPKI, 124 characters) and { privateKey } (PKCS #8). */
export async function newKeyPair() {
  const pair = await crypto.subtle.generateKey(CURVE, true, ["sign", "verify"]);
  return {
    publicKey: base64(await crypto.subtle.exportKey("spki", pair.publicKey)),
    privateKey: base64(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
  };
}

/** Sign what is said to the app. `purpose` is "app/places" or "app/sign-ups", `id` the delivery's own ID. */
export async function signedMessage(privateKey, purpose, id, now, people) {
  const key = await crypto.subtle.importKey("pkcs8", bytesOf(privateKey), CURVE, false, ["sign"]);
  const claims = { iss: "thuragirl.com", aud: purpose, iat: Math.floor(now.getTime() / 1000), jti: id };
  const text = `${part({ alg: "ES256", typ: "JWT" })}.${part(people === undefined ? claims : { ...claims, people })}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(text));
  return `${text}.${base64url(new Uint8Array(signature))}`;
}
