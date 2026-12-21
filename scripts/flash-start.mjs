const title = 'ACE Music V1 Flash';
const training = 'guides/en/creating-music.md#hot-step-flash-lora';
const guide = 'guides/en/creating-music.md#ace-music-v1-flash';

export function renderFlashStart(source, name, repo, escape) {
  const lines = source.split(/\r?\n/);
  const start = lines.indexOf(`### ${title}`);
  const invalid = () => new Error(`Check Flash instructions and guide links in ${name}`);
  if (start === -1 || start !== lines.lastIndexOf(`### ${title}`)) throw invalid();

  const section = lines.slice(start + 1).join('\n').split(/^ {0,3}#{1,6}(?:[ \t]|$)/m, 1)[0];
  const html = [`<h3 id="flash-start">${title}</h3>`];
  const expected = [training, guide];
  function inline(text) {
    return escape(text).replace(/\*\*(.+?)\*\*|(!?)\[([^\[\]\n]+)\]\(([^)\n]+)\)/g,
      (_, bold, image, label, path) => {
        if (bold) return `<strong>${bold}</strong>`;
        if (image || !label.trim() || path !== expected.shift()) throw invalid();
        return `<a href="${escape(repo)}/blob/main/${path}">${label}</a>`;
      });
  }

  for (const block of section.trim().split(/\n(?:[ \t]*\n)+/)) {
    if (block.startsWith('- ')) {
      const items = block.split(/^- /m).slice(1);
      html.push('<ul>', ...items.map(item => `  <li>${inline(item.trim())}</li>`), '</ul>');
      if (!expected.length) throw invalid();
    } else {
      html.push(`<p>${inline(block)}</p>`);
      if (!expected.length) return html.join('\n    ');
    }
  }
  throw invalid();
}
