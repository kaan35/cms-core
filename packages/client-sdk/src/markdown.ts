const DANGEROUS_CONTAINER_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "svg",
  "math",
  "form",
  "textarea",
  "select",
  "button",
  "template",
  "noscript",
  "applet",
]);

const DANGEROUS_VOID_TAGS = new Set(["embed", "input", "meta", "link", "base"]);

const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "ins",
  "mark",
  "small",
  "sub",
  "sup",
  "code",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "li",
  "a",
  "img",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "span",
  "div",
  "figure",
  "figcaption",
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);
const ALLOWED_LINK_TARGETS = new Set(["_blank", "_self"]);
const DIGITS_ONLY_RE = /^\d+$/;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  tab: "\t",
  newline: "\n",
};

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function decodeHtmlEntities(value: string): string {
  let current = value;
  for (let pass = 0; pass < 5; pass++) {
    const next = current.replace(
      /&(?:#x([0-9a-fA-F]{1,6});?|#([0-9]{1,7});?|([a-zA-Z]+);)/g,
      (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
        if (hex !== undefined) {
          const cp = Number.parseInt(hex, 16);
          if (cp >= 0 && cp <= 0x10ffff) {
            return String.fromCodePoint(cp);
          }
          return match;
        }
        if (dec !== undefined) {
          const cp = Number.parseInt(dec, 10);
          if (cp >= 0 && cp <= 0x10ffff) {
            return String.fromCodePoint(cp);
          }
          return match;
        }
        if (named !== undefined) {
          const replacement = NAMED_ENTITIES[named.toLowerCase()];
          if (replacement !== undefined) {
            return replacement;
          }
        }
        return match;
      },
    );
    if (next === current) {
      break;
    }
    current = next;
  }
  return current;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeAttrValue(value: string): string {
  return escapeHtml(value);
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57);
}

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

function findTagEnd(input: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < input.length; i++) {
    const ch = input[i];
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

function findClosingTagEnd(input: string, tagName: string, searchFrom: number): number {
  const lowerInput = input.toLowerCase();
  const needle = `</${tagName}`;
  let pos = searchFrom;

  while (pos < input.length) {
    const idx = lowerInput.indexOf(needle, pos);
    if (idx === -1) {
      return -1;
    }
    const afterNameIdx = idx + needle.length;
    if (afterNameIdx < input.length) {
      const nextCode = input.charCodeAt(afterNameIdx);
      if (nextCode === 62 || isAsciiWhitespace(nextCode) || nextCode === 47) {
        const gt = input.indexOf(">", afterNameIdx);
        return gt === -1 ? input.length : gt + 1;
      }
    }
    pos = idx + needle.length;
  }

  return -1;
}

function stripDangerousPass(input: string): string {
  let out = "";
  let i = 0;

  while (i < input.length) {
    const lt = input.indexOf("<", i);
    if (lt === -1) {
      out += input.slice(i);
      break;
    }

    out += input.slice(i, lt);

    if (input.startsWith("<!--", lt)) {
      const commentEnd = input.indexOf("-->", lt + 4);
      if (commentEnd === -1) {
        break;
      }
      i = commentEnd + 3;
      continue;
    }

    let nameEnd = lt + 1;
    while (nameEnd < input.length && isTagNameChar(input.charCodeAt(nameEnd))) {
      nameEnd++;
    }

    if (nameEnd > lt + 1) {
      const tagName = input.slice(lt + 1, nameEnd).toLowerCase();
      const boundaryCode = nameEnd < input.length ? input.charCodeAt(nameEnd) : -1;
      const isValidBoundary =
        boundaryCode === -1 ||
        boundaryCode === 62 ||
        boundaryCode === 47 ||
        isAsciiWhitespace(boundaryCode);

      if (isValidBoundary && DANGEROUS_VOID_TAGS.has(tagName)) {
        const gt = findTagEnd(input, nameEnd);
        if (gt === -1) {
          break;
        }
        i = gt + 1;
        continue;
      }

      if (isValidBoundary && DANGEROUS_CONTAINER_TAGS.has(tagName)) {
        const gt = findTagEnd(input, nameEnd);
        if (gt === -1) {
          break;
        }
        const closeEnd = findClosingTagEnd(input, tagName, gt + 1);
        if (closeEnd !== -1) {
          i = closeEnd;
          continue;
        }
        if (input[gt - 1] === "/") {
          i = gt + 1;
          continue;
        }
        break;
      }
    }

    out += "<";
    i = lt + 1;
  }

  return out;
}

function parseAttributes(rawAttrs: string): Map<string, string> {
  const attrs = new Map<string, string>();
  let pos = 0;
  const len = rawAttrs.length;

  while (pos < len) {
    while (pos < len && (isAsciiWhitespace(rawAttrs.charCodeAt(pos)) || rawAttrs[pos] === "/")) {
      pos++;
    }
    if (pos >= len) {
      break;
    }

    const nameStart = pos;
    while (pos < len) {
      const code = rawAttrs.charCodeAt(pos);
      if (isAsciiWhitespace(code) || code === 61 || code === 47 || code === 62) {
        break;
      }
      pos++;
    }

    const attrName = rawAttrs.slice(nameStart, pos).toLowerCase();
    if (!attrName) {
      pos++;
      continue;
    }

    while (pos < len && isAsciiWhitespace(rawAttrs.charCodeAt(pos))) {
      pos++;
    }

    let attrValue = "";
    if (pos < len && rawAttrs[pos] === "=") {
      pos++;
      while (pos < len && isAsciiWhitespace(rawAttrs.charCodeAt(pos))) {
        pos++;
      }

      if (pos < len && (rawAttrs[pos] === '"' || rawAttrs[pos] === "'")) {
        const quote = rawAttrs[pos];
        pos++;
        const valStart = pos;
        while (pos < len && rawAttrs[pos] !== quote) {
          pos++;
        }
        attrValue = rawAttrs.slice(valStart, pos);
        if (pos < len && rawAttrs[pos] === quote) {
          pos++;
        }
      } else {
        const valStart = pos;
        while (pos < len && !isAsciiWhitespace(rawAttrs.charCodeAt(pos))) {
          pos++;
        }
        attrValue = rawAttrs.slice(valStart, pos);
      }
    }

    if (!attrs.has(attrName)) {
      attrs.set(attrName, decodeHtmlEntities(attrValue));
    }
  }

  return attrs;
}

function serializeAllowedAttributes(tagName: string, rawAttrs: Map<string, string>): string {
  const safeAttrs: Array<[string, string]> = [];

  if (tagName === "a") {
    const href = rawAttrs.get("href");
    const hasSafeHref = href !== undefined && isSafeUrl(href);
    if (hasSafeHref) {
      safeAttrs.push(["href", href.trim()]);
    }

    const title = rawAttrs.get("title");
    if (title !== undefined) {
      safeAttrs.push(["title", title]);
    }

    const target = rawAttrs.get("target")?.trim();
    const hasSafeTarget = target !== undefined && ALLOWED_LINK_TARGETS.has(target);
    if (hasSafeTarget) {
      safeAttrs.push(["target", target]);
    }

    if (hasSafeHref || target === "_blank") {
      safeAttrs.push(["rel", "noopener noreferrer"]);
    }
  } else if (tagName === "img") {
    const src = rawAttrs.get("src");
    if (src !== undefined && isSafeUrl(src)) {
      safeAttrs.push(["src", src.trim()]);
    }

    const alt = rawAttrs.get("alt");
    if (alt !== undefined) {
      safeAttrs.push(["alt", alt]);
    }

    const title = rawAttrs.get("title");
    if (title !== undefined) {
      safeAttrs.push(["title", title]);
    }

    const width = rawAttrs.get("width")?.trim();
    if (width !== undefined && DIGITS_ONLY_RE.test(width)) {
      safeAttrs.push(["width", width]);
    }

    const height = rawAttrs.get("height")?.trim();
    if (height !== undefined && DIGITS_ONLY_RE.test(height)) {
      safeAttrs.push(["height", height]);
    }
  } else if (tagName === "th" || tagName === "td") {
    const colspan = rawAttrs.get("colspan")?.trim();
    if (colspan !== undefined && DIGITS_ONLY_RE.test(colspan)) {
      safeAttrs.push(["colspan", colspan]);
    }

    const rowspan = rawAttrs.get("rowspan")?.trim();
    if (rowspan !== undefined && DIGITS_ONLY_RE.test(rowspan)) {
      safeAttrs.push(["rowspan", rowspan]);
    }
  }

  if (safeAttrs.length === 0) {
    return "";
  }

  return safeAttrs.map(([name, val]) => ` ${name}="${escapeAttrValue(val)}"`).join("");
}

/**
 * Validates that a URL is safe for use in `href` or `src` attributes.
 * Blocks control characters, entity-obfuscated schemes, protocol-relative URLs,
 * and all schemes other than `http:`, `https:`, and `mailto:`.
 */
export function isSafeUrl(url?: string | null): boolean {
  if (typeof url !== "string" || url.length === 0) {
    return false;
  }

  if (hasControlChars(url)) {
    return false;
  }

  const decoded = decodeHtmlEntities(url);
  if (hasControlChars(decoded)) {
    return false;
  }

  const trimmed = decoded.trim();
  if (trimmed.length === 0) {
    return false;
  }

  if (
    (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

/**
 * Sanitizes untrusted HTML using a strict fail-closed tag and attribute allowlist.
 * Strips HTML comments, dangerous container elements with their contents,
 * event handlers, inline styles, and unsafe URL schemes.
 */
export function sanitizeHtml(input?: string | null): string {
  if (typeof input !== "string" || input.length === 0) {
    return "";
  }

  let current = input;
  let prev: string;
  do {
    prev = current;
    current = stripDangerousPass(prev);
  } while (current !== prev);

  let out = "";
  let i = 0;

  while (i < current.length) {
    const lt = current.indexOf("<", i);
    if (lt === -1) {
      out += current.slice(i);
      break;
    }

    out += current.slice(i, lt);

    if (lt + 1 >= current.length) {
      out += "&lt;";
      break;
    }

    const nextCode = current.charCodeAt(lt + 1);
    const isTagStart =
      isAsciiLetter(nextCode) || nextCode === 47 || nextCode === 33 || nextCode === 63;

    if (!isTagStart) {
      out += "&lt;";
      i = lt + 1;
      continue;
    }

    const gt = findTagEnd(current, lt + 1);
    if (gt === -1) {
      break;
    }

    const rawInner = current.slice(lt + 1, gt);
    i = gt + 1;

    if (rawInner.startsWith("!") || rawInner.startsWith("?")) {
      continue;
    }

    if (rawInner.startsWith("/")) {
      let end = 1;
      while (end < rawInner.length && isTagNameChar(rawInner.charCodeAt(end))) {
        end++;
      }
      const closeTag = rawInner.slice(1, end).toLowerCase();
      if (ALLOWED_TAGS.has(closeTag) && !VOID_TAGS.has(closeTag)) {
        out += `</${closeTag}>`;
      }
      continue;
    }

    let nameEnd = 0;
    while (nameEnd < rawInner.length && isTagNameChar(rawInner.charCodeAt(nameEnd))) {
      nameEnd++;
    }

    const tagName = rawInner.slice(0, nameEnd).toLowerCase();
    if (!ALLOWED_TAGS.has(tagName)) {
      continue;
    }

    const parsedAttrs = parseAttributes(rawInner.slice(nameEnd));
    const serializedAttrs = serializeAllowedAttributes(tagName, parsedAttrs);
    out += `<${tagName}${serializedAttrs}>`;
  }

  return out;
}

const FENCE_RE = /^\s*```/;
const HEADING_RE = /^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/;
const HR_RE = /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const BLOCKQUOTE_RE = /^>\s?(.*)$/;
const UNORDERED_LIST_RE = /^[-*+]\s+(.+)$/;
const ORDERED_LIST_RE = /^\d+\.\s+(.+)$/;
const HTML_BLOCK_START_RE =
  /^\s*<\/?(?:p|div|h[1-6]|ul|ol|li|blockquote|pre|table|thead|tbody|tfoot|tr|th|td|hr|figure|figcaption)\b/i;

function isBlockStarter(line: string): boolean {
  return (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    BLOCKQUOTE_RE.test(line) ||
    UNORDERED_LIST_RE.test(line) ||
    ORDERED_LIST_RE.test(line) ||
    HTML_BLOCK_START_RE.test(line)
  );
}

function formatEmphasis(text: string): string {
  return text
    .replace(/\*\*([^\s*](?:[^*]*[^\s*])?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^\w])__([^\s_](?:[^_]*[^\s_])?)__(?=$|[^\w])/g, "$1<strong>$2</strong>")
    .replace(/(?<!\*)\*([^\s*](?:[^*]*[^\s*])?)\*(?!\*)/g, "<em>$1</em>")
    .replace(/(^|[^\w])_([^\s_](?:[^_]*[^\s_])?)_(?=$|[^\w])/g, "$1<em>$2</em>")
    .replace(/~~([^\s~](?:[^~]*[^\s~])?)~~/g, "<del>$1</del>");
}

function formatInlineMarkdown(text: string): string {
  const placeholders: string[] = [];
  const createPlaceholder = (html: string): string => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `\uE000${idx}\uE001`;
  };

  let out = text.replace(/`([^`\n]+)`/g, (_match, code: string) =>
    createPlaceholder(`<code>${escapeHtml(code)}</code>`),
  );

  out = out.replace(
    /!\[([^\]]*)\]\(((?:\([^()]*\)|[^()])+)\)/g,
    (_match, alt: string, rawUrl: string) => {
      const trimmedUrl = rawUrl.trim();
      if (isSafeUrl(trimmedUrl)) {
        return createPlaceholder(
          `<img src="${escapeAttrValue(trimmedUrl)}" alt="${escapeAttrValue(alt)}">`,
        );
      }
      return createPlaceholder(escapeHtml(alt));
    },
  );

  out = out.replace(
    /\[([^\]]+)\]\(((?:\([^()]*\)|[^()])+)\)/g,
    (_match, label: string, rawUrl: string) => {
      const trimmedUrl = rawUrl.trim();
      if (isSafeUrl(trimmedUrl)) {
        return createPlaceholder(
          `<a href="${escapeAttrValue(trimmedUrl)}" rel="noopener noreferrer">${formatEmphasis(label)}</a>`,
        );
      }
      return createPlaceholder(escapeHtml(label));
    },
  );

  out = formatEmphasis(out);

  for (let i = placeholders.length - 1; i >= 0; i--) {
    const replacement = placeholders[i];
    if (replacement !== undefined) {
      out = out.replaceAll(`\uE000${i}\uE001`, replacement);
    }
  }

  return out;
}

/**
 * Renders Markdown (or mixed Markdown/HTML) content into safe HTML.
 * Supports headings, paragraphs, emphasis, strikethrough, inline/fenced code,
 * lists, blockquotes, horizontal rules, links, and images while preserving
 * existing block-level HTML and enforcing a final fail-closed `sanitizeHtml` pass.
 */
export function renderMarkdownToSafeHtml(input?: string | null): string {
  if (typeof input !== "string" || input.length === 0) {
    return "";
  }

  const normalized = input.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    if (line.trim().length === 0) {
      i++;
      continue;
    }

    if (FENCE_RE.test(line)) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !FENCE_RE.test(lines[i] ?? "")) {
        codeLines.push(lines[i] ?? "");
        i++;
      }
      if (i < lines.length) {
        i++;
      }
      blocks.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    if (HTML_BLOCK_START_RE.test(line)) {
      blocks.push(line);
      i++;
      continue;
    }

    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]?.length ?? 1;
      const content = headingMatch[2] ?? "";
      blocks.push(`<h${level}>${formatInlineMarkdown(content)}</h${level}>`);
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push("<hr>");
      i++;
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const quoteParagraphs: string[][] = [];
      let currentPara: string[] = [];
      while (i < lines.length) {
        const quoteMatch = BLOCKQUOTE_RE.exec(lines[i] ?? "");
        if (!quoteMatch) {
          break;
        }
        const quoteText = (quoteMatch[1] ?? "").trim();
        if (quoteText.length === 0) {
          if (currentPara.length > 0) {
            quoteParagraphs.push(currentPara);
            currentPara = [];
          }
        } else {
          currentPara.push(quoteText);
        }
        i++;
      }
      if (currentPara.length > 0) {
        quoteParagraphs.push(currentPara);
      }
      const renderedParagraphs = quoteParagraphs
        .map((para) => `<p>${formatInlineMarkdown(para.join("\n"))}</p>`)
        .join("");
      if (renderedParagraphs.length > 0) {
        blocks.push(`<blockquote>${renderedParagraphs}</blockquote>`);
      }
      continue;
    }

    if (UNORDERED_LIST_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const itemMatch = UNORDERED_LIST_RE.exec(lines[i] ?? "");
        if (!itemMatch) {
          break;
        }
        items.push(`<li>${formatInlineMarkdown(itemMatch[1] ?? "")}</li>`);
        i++;
      }
      blocks.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (ORDERED_LIST_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const itemMatch = ORDERED_LIST_RE.exec(lines[i] ?? "");
        if (!itemMatch) {
          break;
        }
        items.push(`<li>${formatInlineMarkdown(itemMatch[1] ?? "")}</li>`);
        i++;
      }
      blocks.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    const paragraphLines: string[] = [];
    while (i < lines.length) {
      const currentLine = lines[i] ?? "";
      if (
        currentLine.trim().length === 0 ||
        (paragraphLines.length > 0 && isBlockStarter(currentLine))
      ) {
        break;
      }
      paragraphLines.push(currentLine);
      i++;
    }
    blocks.push(`<p>${formatInlineMarkdown(paragraphLines.join("\n"))}</p>`);
  }

  return sanitizeHtml(blocks.join("\n"));
}

export type MarkdownInlineNode =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "strong"; children: MarkdownInlineNode[] }
  | { type: "em"; children: MarkdownInlineNode[] }
  | { type: "del"; children: MarkdownInlineNode[] }
  | { type: "link"; href: string; children: MarkdownInlineNode[] }
  | { type: "image"; src: string; alt: string };

export type MarkdownBlockNode =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: MarkdownInlineNode[] }
  | { type: "paragraph"; children: MarkdownInlineNode[] }
  | { type: "code_block"; language?: string; value: string }
  | { type: "blockquote"; children: MarkdownInlineNode[] }
  | { type: "list"; ordered: boolean; items: MarkdownInlineNode[][] }
  | { type: "hr" };

const FENCE_LANG_RE = /^\s*```([^\s`]*)/;
const WORD_CHAR_RE = /\w/;
const WHITESPACE_CHAR_RE = /\s/;
const MAX_INLINE_DEPTH = 8;

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && WORD_CHAR_RE.test(ch);
}

function isWhitespaceChar(ch: string | undefined): boolean {
  return ch !== undefined && WHITESPACE_CHAR_RE.test(ch);
}

function isAstBlockStarter(line: string): boolean {
  return (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    BLOCKQUOTE_RE.test(line) ||
    UNORDERED_LIST_RE.test(line) ||
    ORDERED_LIST_RE.test(line)
  );
}

function toHeadingLevel(len: number): 1 | 2 | 3 | 4 | 5 | 6 {
  if (len <= 1) return 1;
  if (len === 2) return 2;
  if (len === 3) return 3;
  if (len === 4) return 4;
  if (len === 5) return 5;
  return 6;
}

function pushTextNode(nodes: MarkdownInlineNode[], value: string): void {
  if (value.length === 0) {
    return;
  }
  const prev = nodes[nodes.length - 1];
  if (prev !== undefined && prev.type === "text") {
    prev.value += value;
  } else {
    nodes.push({ type: "text", value });
  }
}

function appendInlineNodes(target: MarkdownInlineNode[], source: MarkdownInlineNode[]): void {
  for (const node of source) {
    if (node.type === "text") {
      pushTextNode(target, node.value);
    } else {
      target.push(node);
    }
  }
}

function findClosingBracket(text: string, openBracketIdx: number): number {
  let depth = 0;
  for (let i = openBracketIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function parseParenthesizedUrl(
  text: string,
  openParenIdx: number,
): { url: string; endIdx: number } | null {
  if (text[openParenIdx] !== "(") {
    return null;
  }
  let depth = 1;
  for (let i = openParenIdx + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") {
      return null;
    }
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) {
        return { url: text.slice(openParenIdx + 1, i), endIdx: i + 1 };
      }
    }
  }
  return null;
}

function findClosingDelimiter(
  text: string,
  start: number,
  delim: string,
  wordBoundary: boolean,
): number {
  const delimChar = delim[0];
  let searchPos = start;

  while (searchPos < text.length) {
    const idx = text.indexOf(delim, searchPos);
    if (idx === -1) {
      return -1;
    }

    if (idx === start || isWhitespaceChar(text[idx - 1])) {
      searchPos = idx + 1;
      continue;
    }

    if (
      delim.length === 1 &&
      delimChar !== undefined &&
      (text[idx + 1] === delimChar || text[idx - 1] === delimChar)
    ) {
      searchPos = idx + 2;
      continue;
    }

    if (wordBoundary && isWordChar(text[idx + delim.length])) {
      searchPos = idx + 1;
      continue;
    }

    return idx;
  }

  return -1;
}

function parseInlineMarkdown(text: string, depth = 0, allowLinks = true): MarkdownInlineNode[] {
  if (text.length === 0) {
    return [];
  }
  if (depth > MAX_INLINE_DEPTH) {
    return [{ type: "text", value: text }];
  }

  const nodes: MarkdownInlineNode[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (ch === "`") {
      const closeIdx = text.indexOf("`", i + 1);
      if (closeIdx > i + 1) {
        const codeContent = text.slice(i + 1, closeIdx);
        if (!codeContent.includes("\n")) {
          nodes.push({ type: "code", value: codeContent });
          i = closeIdx + 1;
          continue;
        }
      }
    }

    if (ch === "!" && text[i + 1] === "[") {
      const closeBracket = findClosingBracket(text, i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const parsed = parseParenthesizedUrl(text, closeBracket + 1);
        if (parsed !== null) {
          const alt = text.slice(i + 2, closeBracket);
          const trimmedUrl = parsed.url.trim();
          if (isSafeUrl(trimmedUrl)) {
            nodes.push({ type: "image", src: trimmedUrl, alt });
          } else {
            pushTextNode(nodes, alt);
          }
          i = parsed.endIdx;
          continue;
        }
      }
    }

    if (ch === "[") {
      const closeBracket = findClosingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const parsed = parseParenthesizedUrl(text, closeBracket + 1);
        if (parsed !== null) {
          const label = text.slice(i + 1, closeBracket);
          const trimmedUrl = parsed.url.trim();
          if (label.length > 0) {
            if (allowLinks && isSafeUrl(trimmedUrl)) {
              nodes.push({
                type: "link",
                href: trimmedUrl,
                children: parseInlineMarkdown(label, depth + 1, false),
              });
            } else {
              appendInlineNodes(nodes, parseInlineMarkdown(label, depth + 1, allowLinks));
            }
            i = parsed.endIdx;
            continue;
          }
        }
      }
    }

    if (text.startsWith("**", i)) {
      const nextCh = text[i + 2];
      if (nextCh !== undefined && !isWhitespaceChar(nextCh) && nextCh !== "*") {
        const closeIdx = findClosingDelimiter(text, i + 2, "**", false);
        if (closeIdx !== -1) {
          nodes.push({
            type: "strong",
            children: parseInlineMarkdown(text.slice(i + 2, closeIdx), depth + 1, allowLinks),
          });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    if (text.startsWith("__", i) && !isWordChar(text[i - 1])) {
      const nextCh = text[i + 2];
      if (nextCh !== undefined && !isWhitespaceChar(nextCh) && nextCh !== "_") {
        const closeIdx = findClosingDelimiter(text, i + 2, "__", true);
        if (closeIdx !== -1) {
          nodes.push({
            type: "strong",
            children: parseInlineMarkdown(text.slice(i + 2, closeIdx), depth + 1, allowLinks),
          });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    if (text.startsWith("~~", i)) {
      const nextCh = text[i + 2];
      if (nextCh !== undefined && !isWhitespaceChar(nextCh) && nextCh !== "~") {
        const closeIdx = findClosingDelimiter(text, i + 2, "~~", false);
        if (closeIdx !== -1) {
          nodes.push({
            type: "del",
            children: parseInlineMarkdown(text.slice(i + 2, closeIdx), depth + 1, allowLinks),
          });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    if (ch === "*" && text[i + 1] !== "*") {
      const nextCh = text[i + 1];
      if (nextCh !== undefined && !isWhitespaceChar(nextCh)) {
        const closeIdx = findClosingDelimiter(text, i + 1, "*", false);
        if (closeIdx !== -1) {
          nodes.push({
            type: "em",
            children: parseInlineMarkdown(text.slice(i + 1, closeIdx), depth + 1, allowLinks),
          });
          i = closeIdx + 1;
          continue;
        }
      }
    }

    if (ch === "_" && text[i + 1] !== "_" && !isWordChar(text[i - 1])) {
      const nextCh = text[i + 1];
      if (nextCh !== undefined && !isWhitespaceChar(nextCh)) {
        const closeIdx = findClosingDelimiter(text, i + 1, "_", true);
        if (closeIdx !== -1) {
          nodes.push({
            type: "em",
            children: parseInlineMarkdown(text.slice(i + 1, closeIdx), depth + 1, allowLinks),
          });
          i = closeIdx + 1;
          continue;
        }
      }
    }

    pushTextNode(nodes, ch ?? "");
    i++;
  }

  return nodes;
}

/**
 * Parses Markdown content into a typed, safe Abstract Syntax Tree (AST) suitable
 * for rendering directly as React JSX without `dangerouslySetInnerHTML`.
 * Raw HTML stays literal text, and unsafe URLs never emit `link` or `image` nodes.
 */
export function parseMarkdownAst(input?: string | null): MarkdownBlockNode[] {
  if (typeof input !== "string" || input.length === 0) {
    return [];
  }

  const normalized = input.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const blocks: MarkdownBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    if (line.trim().length === 0) {
      i++;
      continue;
    }

    if (FENCE_RE.test(line)) {
      const langMatch = FENCE_LANG_RE.exec(line);
      const language = langMatch?.[1]?.trim() ?? "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !FENCE_RE.test(lines[i] ?? "")) {
        codeLines.push(lines[i] ?? "");
        i++;
      }
      if (i < lines.length) {
        i++;
      }
      if (language.length > 0) {
        blocks.push({ type: "code_block", language, value: codeLines.join("\n") });
      } else {
        blocks.push({ type: "code_block", value: codeLines.join("\n") });
      }
      continue;
    }

    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = toHeadingLevel(headingMatch[1]?.length ?? 1);
      const content = headingMatch[2] ?? "";
      blocks.push({
        type: "heading",
        level,
        children: parseInlineMarkdown(content),
      });
      i++;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const quoteMatch = BLOCKQUOTE_RE.exec(lines[i] ?? "");
        if (!quoteMatch) {
          break;
        }
        const quoteText = (quoteMatch[1] ?? "").trim();
        if (quoteText.length > 0) {
          quoteLines.push(quoteText);
        }
        i++;
      }
      if (quoteLines.length > 0) {
        blocks.push({
          type: "blockquote",
          children: parseInlineMarkdown(quoteLines.join("\n")),
        });
      }
      continue;
    }

    if (UNORDERED_LIST_RE.test(line)) {
      const items: MarkdownInlineNode[][] = [];
      while (i < lines.length) {
        const itemMatch = UNORDERED_LIST_RE.exec(lines[i] ?? "");
        if (!itemMatch) {
          break;
        }
        items.push(parseInlineMarkdown(itemMatch[1] ?? ""));
        i++;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    if (ORDERED_LIST_RE.test(line)) {
      const items: MarkdownInlineNode[][] = [];
      while (i < lines.length) {
        const itemMatch = ORDERED_LIST_RE.exec(lines[i] ?? "");
        if (!itemMatch) {
          break;
        }
        items.push(parseInlineMarkdown(itemMatch[1] ?? ""));
        i++;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    const paragraphLines: string[] = [];
    while (i < lines.length) {
      const currentLine = lines[i] ?? "";
      if (
        currentLine.trim().length === 0 ||
        (paragraphLines.length > 0 && isAstBlockStarter(currentLine))
      ) {
        break;
      }
      paragraphLines.push(currentLine);
      i++;
    }
    blocks.push({
      type: "paragraph",
      children: parseInlineMarkdown(paragraphLines.join("\n")),
    });
  }

  return blocks;
}
