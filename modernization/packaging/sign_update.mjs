#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Sign the final, byte-for-byte GitHub release assets. Never put the private key in the repo.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const publicFile = join(root, "../desktop/src-tauri/update-key.pub");
const privateFile = join(homedir(), ".config/neuralchroma/update-signing-key.pem");
const rawKey = key => Buffer.from(key.export({ format: "jwk" }).x, "base64url").toString("base64");
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--init") {
  if (existsSync(publicFile) || existsSync(privateFile)) throw Error("Refusing to overwrite an existing update key.");
  mkdirSync(dirname(privateFile), { recursive: true, mode: 0o700 });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileSync(privateFile, privateKey.export({ format: "pem", type: "pkcs8" }), { flag: "wx", mode: 0o600 });
  writeFileSync(publicFile, rawKey(publicKey) + "\n", { flag: "wx" });
  console.log("Created update key. Back up securely:", privateFile);
  process.exit(0);
}

if (!args.length) throw Error("Pass one or more final release files.");
const key = createPrivateKey(process.env.NEURALCHROMA_UPDATE_KEY || readFileSync(privateFile));
if (key.asymmetricKeyType !== "ed25519" || rawKey(createPublicKey(key)) !== readFileSync(publicFile, "utf8").trim()) {
  throw Error("Signing key does not match the one embedded in NeuralChroma.");
}
const { version } = JSON.parse(readFileSync(join(root, "../desktop/src-tauri/tauri.conf.json"), "utf8"));
if (process.env.RELEASE_TAG && process.env.RELEASE_TAG !== "v" + version) throw Error("Release tag and app version differ.");
const files = [
  `NeuralChroma-${version}-macos-arm64.tar.gz`,
  `NeuralChroma_${version}_amd64.AppImage`,
  `NeuralChroma_${version}_x64-setup.exe`,
  `NeuralChroma_${version}_x64_en-US.msi`,
];
for (const path of args) {
  const name = basename(path);
  if (!files.includes(name)) throw Error("Unexpected package name or version: " + name);
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    size += chunk.length;
    hash.update(chunk);
  }
  if (!size || size > 1024 ** 3) throw Error("Invalid package size: " + name);
  const sha256 = hash.digest("hex");
  const message = Buffer.from(`NeuralChroma update v1\n${name}\n${size}\n${sha256}\n`);
  const signature = sign(null, message, key).toString("base64");
  writeFileSync(path + ".update.json", JSON.stringify({ size, sha256, signature }) + "\n");
  console.log("Signed", name);
}
