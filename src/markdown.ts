import MarkdownIt from "markdown-it";

const md = new MarkdownIt({ html: false });
const escape = md.utils.escapeHtml;

// Keep navigation out of the app webview. Only explicit clicks open a browser.
md.renderer.rules.link_open = (tokens, i) => {
  const href = String(tokens[i].attrGet("href") ?? "");
  return /^https?:\/\//i.test(href)
    ? `<button type="button" data-url="${escape(href)}" title="${escape(href)}">`
    : `<button type="button" disabled title="${escape(href)}">`;
};
md.renderer.rules.link_close = () => "</button>";
md.renderer.rules.image = (tokens, i) => {
  const token = tokens[i];
  const src = String(token.attrGet("src") ?? "");
  return `<span class="md-image" title="${escape(src)}">[图片 · ${escape(token.content || src)}]</span>`;
};

export function renderMarkdown(source: string) {
  return md.render(source);
}
