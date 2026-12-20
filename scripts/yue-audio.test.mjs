import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = new URL("../distribution/components-src/yue2.json", import.meta.url);
const { files, sets } = JSON.parse(readFileSync(source, "utf8"));
const directory = "https://huggingface.co/Serveurperso/YuE2-GGUF/resolve/e630f2b8f6aedf8254c3186438633c1b5eeaf80a";
const prefix = "yue2-mothersuperior-realaudio-tokenizer-v4-";
const variants = {
  Q8_0: {
    id: "yue2-audio/tokenizer-q8",
    mert: "yue2/mert-q8",
    bytes: 46527328,
    sha256: "ab860529c61bcef0350d5e43d4291835b380e76246c48be4f26fa8839fe31ce5",
  },
  F32: {
    id: "yue2-audio/tokenizer-f32",
    mert: "yue2/mert-f32",
    bytes: 171275040,
    sha256: "5e87c59488704ec538ec443157f65a213176e4bf8b14ba3b119148ae2099ddfd",
  },
};

function checkAudioHeads(components) {
  const entries = Object.entries(components);
  const heads = entries.filter(([id, file]) =>
    id.startsWith("yue2-audio/") || file.part === "audio-tokenizer" || file.path.includes(prefix)
  );
  const precisions = new Set();
  for (const { id, roles } of sets["yue2-cpp"]) {
    const mert = components[roles["transcriber-base"]];
    assert.equal(mert.part, "transcriber-base", id);
    const match = /^MERT-v2-FullSong-(Q8_0|F32)\.gguf$/.exec(mert.path);
    assert.ok(match, id);
    const precision = match[1];
    precisions.add(precision);
    const variant = variants[precision];
    assert.equal(roles["transcriber-base"], variant.mert, id);
    assert.equal(mert.url, `${directory}/${mert.path}`, id);
    assert.equal(roles.companion, "yue2/companion-v9", id);
    assert.equal(components[roles.companion].part, "companion", id);
    for (const role of Object.values(roles)) {
      assert.ok(!heads.some(([headId]) => headId === role), `${id} auto-installs ${role}`);
    }

    const name = `${prefix}${precision}.gguf`;
    const matches = heads.filter(([, file]) => file.path === name);
    assert.equal(matches.length, 1, `Expected one ${precision} head for ${id}`);
    assert.deepEqual(matches[0], [variant.id, {
      label: name,
      kind: "model",
      part: "audio-tokenizer",
      url: `${directory}/${name}`,
      bytes: variant.bytes,
      sha256: variant.sha256,
      path: name,
    }]);
    assert.equal(entries.filter(([, file]) => file.sha256 === variant.sha256).length, 1, name);
  }
  assert.deepEqual(precisions, new Set(Object.keys(variants)));
  assert.equal(heads.length, 2);
}

test("Each YuE2 set has one matching optional audio head for its MERT", () => {
  checkAudioHeads(files);
});

test("YuE2 rejects a head with substituted precision", () => {
  const copy = structuredClone(files);
  copy[variants.Q8_0.id].path = copy[variants.F32.id].path;
  assert.throws(() => checkAudioHeads(copy), /Expected one (Q8_0|F32) head/);
});

test("YuE2 rejects a missing F32 head", () => {
  const copy = structuredClone(files);
  delete copy[variants.F32.id];
  assert.throws(() => checkAudioHeads(copy), /Expected one F32 head/);
});
