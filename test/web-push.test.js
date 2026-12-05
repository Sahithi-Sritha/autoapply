const test = require("node:test");
const assert = require("node:assert/strict");
const { generateVapidKeys, createVapidAuth, encryptPayload } = require("../aws/lambda/web-push.cjs");

test("generateVapidKeys creates valid uncompressed P-256 keypair and VAPID JWT", () => {
  const keys = generateVapidKeys();
  assert.equal(Buffer.from(keys.publicKey, "base64url").length, 65);
  assert.equal(Buffer.from(keys.privateKey, "base64url").length, 32);

  const auth = createVapidAuth("https://fcm.googleapis.com/fcm/send/abc", keys.publicKey, keys.privateKey);
  assert.match(auth.authorization, /^vapid t=[^.]+\.[^.]+\.[^,]+, k=/);
});

test("encryptPayload produces RFC 8291 aes128gcm envelope", () => {
  const subscriber = generateVapidKeys();
  const authSecret = Buffer.alloc(16, 7).toString("base64url");
  const body = encryptPayload(JSON.stringify({ title: "Hello", body: "World" }), subscriber.publicKey, authSecret);
  // 16 salt + 4 rs + 1 idlen + 65 pubkey = 86 byte header + ciphertext + 16 tag
  assert.ok(body.length > 86 + 16);
  assert.equal(body[20], 65);
  assert.equal(body.readUInt32BE(16), 4096);
});
