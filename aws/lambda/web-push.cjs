// Zero-dependency Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID ES256) using Node crypto.
const crypto = require("node:crypto");

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const fromB64u = (str) => Buffer.from(String(str), "base64url");

function generateVapidKeys() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    publicKey: b64u(ecdh.getPublicKey(null, "uncompressed")),
    privateKey: b64u(ecdh.getPrivateKey()),
  };
}

function createVapidAuth(endpoint, publicKey, privateKey, subject = "mailto:alerts@jobs.ypatodkar.com") {
  const pubBuf = fromB64u(publicKey);
  if (pubBuf.length !== 65 || pubBuf[0] !== 0x04) throw new Error("Invalid VAPID public key");
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: b64u(pubBuf.subarray(1, 33)),
    y: b64u(pubBuf.subarray(33, 65)),
    d: privateKey,
  };
  const key = crypto.createPrivateKey({ key: jwk, format: "jwk" });
  const origin = new URL(endpoint).origin;
  const header = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const payload = b64u(JSON.stringify({
    aud: origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: subject,
  }));
  const unsigned = `${header}.${payload}`;
  const sig = crypto.sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return {
    authorization: `vapid t=${unsigned}.${b64u(sig)}, k=${publicKey}`,
  };
}

function hkdf(salt, ikm, info, len) {
  return Buffer.from(crypto.hkdfSync("sha256", ikm, salt, info, len));
}

function encryptPayload(plaintext, p256dhB64, authB64) {
  const uaPublic = fromB64u(p256dhB64);
  const authSecret = fromB64u(authB64);
  if (uaPublic.length !== 65) throw new Error("Invalid subscriber p256dh key");

  const as = crypto.createECDH("prime256v1");
  as.generateKeys();
  const asPublic = as.getPublicKey(null, "uncompressed");
  const sharedSecret = as.computeSecret(uaPublic);

  const salt = crypto.randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = hkdf(authSecret, sharedSecret, keyInfo, 32);

  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);

  const padded = Buffer.concat([Buffer.from(plaintext), Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic]);
  return Buffer.concat([header, ciphertext]);
}

async function sendPush(subscription, payloadObj, env = process.env) {
  const publicKey = (env.VAPID_PUBLIC_KEY || "").trim();
  const privateKey = (env.VAPID_PRIVATE_KEY || "").trim();
  if (!publicKey || !privateKey) return { sent: false, reason: "vapid-unconfigured" };

  const body = encryptPayload(
    Buffer.from(JSON.stringify(payloadObj), "utf8"),
    subscription.p256dh,
    subscription.auth,
  );
  const { authorization } = createVapidAuth(
    subscription.endpoint,
    publicKey,
    privateKey,
    env.VAPID_SUBJECT || "mailto:alerts@jobs.ypatodkar.com",
  );

  const res = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      authorization,
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: "86400",
    },
    body,
    signal: AbortSignal.timeout(10000),
  });
  return { sent: res.ok, status: res.status, gone: res.status === 404 || res.status === 410 };
}

module.exports = { generateVapidKeys, createVapidAuth, encryptPayload, sendPush };
