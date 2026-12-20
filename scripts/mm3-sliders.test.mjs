import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const catalog = new URL("../config/adapter-catalog.json", import.meta.url);
const { adapters } = JSON.parse(readFileSync(catalog, "utf8"));
const byId = new Map(adapters.map(adapter => [adapter.id, adapter]));
const locales = ["de", "en", "hu", "ja", "ko", "pt", "ru", "sl", "zh"];
const page = "https://huggingface.co/ntc-ai/minimax-music3-particle-sliders";
const directory = `${page}/resolve/eca0b88d45794153dddbf365d54be51321d879bf/comfyui/uni16-fresh-selected-v2`;
const variants = [
  ["acoustic-folk", 2000, "23557ed8a730841a804d1167021fdd8432c0cef153266d7d92aa99654776197e"],
  ["afrobeats", 1000, "09f51044b88e9d280fd73b4b1fc806cbc5fece95916df2f3d7348fbc58e2f1a5"],
  ["country", 1000, "1ddfe8b5576810d3ad780e1c47c2ce9f18738c01f12461f35212ed121bee9760"],
  ["disco-funk", 2000, "8bc6e7ee21b03b36b86b52fe3457adefd72653db1d092dc5d1fce30deac12500"],
  ["female", 1000, "38dbd81350f2e5e80aa94a84f2277a854d084c6917d109f537a889c51df35ce2"],
  ["hiphop", 3000, "521e8c3aa14fa0fffd0096e09919ec672840101b68f2f8b7688495de11eccd21"],
  ["house", 1000, "6e3557f8edfb6b7a50ddc3e48ad04afbc0759fd30a79e1b94acc9316d62083c3"],
  ["indie-rock", 1000, "19dbee250ba2d091aab804827bc6b3798e65be15436699547b7efc0fa9b573f9"],
  ["kpop", 2000, "79a9284c1fb1a2577112e40c487c5682285ea7a51dffe5c4a08a4aa7ffcabef3"],
  ["lofi", 3000, "5c2bb2055e123ab9965721a758cd9ac4eb3c87cdc67bdd0aa1b36e580efd400c"],
  ["male", 3400, "5a37c07e8b9a971030472a74080217647d4f9bb04deead00bf347054bbd950da"],
  ["metal", 2000, "0103010df4a30fe5a57100cbd1182f14c933592846b01e062846d948710de2ca"],
  ["pop-punk", 3400, "25cc0bc576451d5e26852012917ec24d5caf918c6730dc7ab3fc4d1a34439173"],
  ["pop", 2000, "ffcf13f84b00e2a275c80bddf4f6b529cac9282bfe9da71a765e9942b06fba13"],
  ["reggaeton", 1000, "fd77e40849c66fe8bed44566d51ffdb5eeb05e2480f0e2e7f5bb9c319e7d9956"],
  ["rnb", 3400, "1b55bf94345cc1af2037b006ce198d2cee3df182453706c64e0069893fb8fc75"],
];

test("MiniMax Music 3 sliders have unique IDs and stay separate from YuE2", () => {
  assert.equal(byId.size, adapters.length);
  const sliders = adapters.filter(adapter =>
    adapter.id.startsWith("mm3-slider-") ||
    (adapter.engine === "minimaxmusic-cpp" && adapter.kind === "slider" && adapter.author === "ntc-ai") ||
    adapter.page === page || adapter.files.some(file => file.url.startsWith(`${page}/`))
  );
  assert.deepEqual(sliders.map(adapter => adapter.id).sort(),
    variants.map(([slug]) => `mm3-slider-${slug}`).sort());
});

for (const [slug, step, sha256] of variants) {
  test(`MiniMax Music 3: ${slug} step ${step}`, () => {
    const slider = byId.get(`mm3-slider-${slug}`);
    const yue2 = byId.get(`yue2-slider-${slug}`);
    assert.equal(yue2.engine, "yue2-cpp");
    assert.deepEqual(yue2.scales, { ar: 1 });
    assert.equal(slider.engine, "minimaxmusic-cpp");
    assert.equal(slider.kind, "slider");
    assert.equal(slider.author, "ntc-ai");
    assert.equal(slider.page, page);
    assert.deepEqual(slider.scales, { lm: 1 });
    assert.deepEqual(slider.range, [0, 1]);
    for (const key of ["trigger", "model", "license", "likes"]) {
      assert.ok(!Object.hasOwn(slider, key), key);
    }
    assert.deepEqual(slider.name, yue2.name);
    for (const key of ["name", "description"]) {
      assert.deepEqual(Object.keys(slider[key]).sort(), locales);
      for (const locale of locales) {
        assert.match(slider[key][locale], /\S/, `${key}.${locale}`);
      }
    }
    const file = `${slug}_step${step}_comfyui.safetensors`;
    assert.deepEqual(slider.files, [{
      url: `${directory}/${file}`,
      file,
      bytes: 15388872,
      sha256,
    }]);
  });
}

const styles = [
  {
    id: "mm3-fiona-ck500",
    repo: "terminusresearch/minimax-music3-lm-lora-fiona-crapple",
    revision: "3e983f6746ad05fa50cc62fd2d7440383967631e",
    path: "checkpoint-500/pytorch_lora_weights.safetensors",
    bytes: 349243216,
    sha256: "b605577c94b30949853b26a4841968d88d43197ac2780d99098cc4078c6471da",
    settings: { trigger: "fiona crapple", scales: { lm: 0.5 } },
    namePattern: /Fiona Crapple.*LM.*500/,
    advice: [/fiona crapple/, /0[.,]5/],
  },
  {
    id: "mm3-turbo-8step",
    repo: "guillaume127/MiniMax-Music-3-Turbo-FP8",
    revision: "609cdaa15520b9cef4e4ee9189792f17262b38d8",
    path: "minimax_music3_turbo_lora_8step.safetensors",
    bytes: 188810064,
    sha256: "9722bb8da08da3912a2b6b8fdb173b9d7d4ce01a68818114a8218cfe25d8545a",
    settings: { scales: { dit: 1 } },
    namePattern: /Turbo.*(?:DiT.*8|8.*DiT)/,
    advice: [/DiT/, /\b8\b/, /\b1\b/],
  },
];

test("MiniMax Music 3 has exactly two non-slider cards", () => {
  const cards = adapters.filter(adapter =>
    adapter.engine === "minimaxmusic-cpp" && adapter.kind !== "slider"
  );
  assert.deepEqual(cards.map(card => card.id).sort(), styles.map(style => style.id).sort());
});

for (const { id, repo, revision, path, bytes, sha256, settings, namePattern, advice } of styles) {
  test(`MiniMax Music 3: ${id}`, () => {
    const { name, description, ...card } = byId.get(id);
    const page = `https://huggingface.co/${repo}`;
    assert.deepEqual(card, {
      id,
      engine: "minimaxmusic-cpp",
      kind: "style",
      author: repo.split("/")[0],
      page,
      ...settings,
      files: [{
        url: `${page}/resolve/${revision}/${path}`,
        file: path.split("/").at(-1),
        bytes,
        sha256,
      }],
    });
    const copies = adapters.flatMap(adapter => adapter.files).filter(file => file.sha256 === sha256);
    assert.equal(copies.length, 1, sha256);
    assert.deepEqual(Object.keys(name).sort(), locales);
    assert.deepEqual(Object.keys(description).sort(), locales);
    for (const locale of locales) {
      assert.match(name[locale], namePattern, `name.${locale}`);
      for (const pattern of advice) {
        assert.match(description[locale], pattern, `description.${locale}`);
      }
    }
  });
}
