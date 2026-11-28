import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSafeUrl, parseMarkdownAst, renderMarkdownToSafeHtml, sanitizeHtml } from "./markdown.js";

describe("isSafeUrl", () => {
  it("allows http, https, mailto, and safe relative URLs", () => {
    assert.equal(isSafeUrl("https://example.com/docs?q=1#top"), true);
    assert.equal(isSafeUrl("http://example.com"), true);
    assert.equal(isSafeUrl("mailto:security@example.com"), true);
    assert.equal(isSafeUrl("/uploads/pic.png"), true);
    assert.equal(isSafeUrl("#heading-1"), true);
    assert.equal(isSafeUrl("./relative/path"), true);
    assert.equal(isSafeUrl("../parent/path"), true);
  });

  it("blocks empty, nullish, and control-character URLs", () => {
    assert.equal(isSafeUrl(null), false);
    assert.equal(isSafeUrl(undefined), false);
    assert.equal(isSafeUrl(""), false);
    assert.equal(isSafeUrl("   "), false);
    assert.equal(isSafeUrl("java\tscript:alert(1)"), false);
    assert.equal(isSafeUrl("java\nscript:alert(1)"), false);
    assert.equal(isSafeUrl("https://example.com/\u0000evil"), false);
    assert.equal(isSafeUrl("https://example.com/\u007f"), false);
  });

  it("blocks dangerous schemes, entity-obfuscated schemes, and protocol-relative URLs", () => {
    assert.equal(isSafeUrl("javascript:alert(1)"), false);
    assert.equal(isSafeUrl("JAVASCRIPT:alert(1)"), false);
    assert.equal(isSafeUrl("&#106;avascript:alert(1)"), false);
    assert.equal(isSafeUrl("&#x6a;avascript:alert(1)"), false);
    assert.equal(isSafeUrl("java&#x09;script:alert(1)"), false);
    assert.equal(isSafeUrl("java&tab;script:alert(1)"), false);
    assert.equal(isSafeUrl("java&newline;script:alert(1)"), false);
    assert.equal(isSafeUrl("javascript&colon;alert(1)"), false);
    assert.equal(isSafeUrl("vbscript:msgbox(1)"), false);
    assert.equal(isSafeUrl("data:text/html,<script>alert(1)</script>"), false);
    assert.equal(isSafeUrl("//evil.com/payload.js"), false);
    assert.equal(isSafeUrl("/\\evil.com/payload.js"), false);
  });
});

describe("sanitizeHtml", () => {
  it("returns empty string for null, undefined, or empty input", () => {
    assert.equal(sanitizeHtml(null), "");
    assert.equal(sanitizeHtml(undefined), "");
    assert.equal(sanitizeHtml(""), "");
  });

  it("preserves safe formatting HTML, links, images, and tables", () => {
    const input =
      '<h1>Title</h1><p>Hello <strong>world</strong> and <em>friends</em>.</p><ul><li>One</li><li>Two</li></ul><blockquote>Quote</blockquote><a href="https://example.com" target="_blank" title="Site">Visit</a><img src="/uploads/pic.png" alt="ok" width="320" height="200"><table><tr><td colspan="2" rowspan="1">Cell</td></tr></table><br><hr>';
    const output = sanitizeHtml(input);

    assert.equal(
      output,
      '<h1>Title</h1><p>Hello <strong>world</strong> and <em>friends</em>.</p><ul><li>One</li><li>Two</li></ul><blockquote>Quote</blockquote><a href="https://example.com" title="Site" target="_blank" rel="noopener noreferrer">Visit</a><img src="/uploads/pic.png" alt="ok" width="320" height="200"><table><tr><td colspan="2" rowspan="1">Cell</td></tr></table><br><hr>',
    );
  });

  it("forces rel=noopener noreferrer on links with href even without target", () => {
    const output = sanitizeHtml('<a href="https://example.com" rel="opener">Link</a>');
    assert.equal(output, '<a href="https://example.com" rel="noopener noreferrer">Link</a>');
  });

  it("strips dangerous container tags and their inner contents including nested payloads", () => {
    assert.equal(sanitizeHtml("<p>Safe</p><script>alert(1)</script>"), "<p>Safe</p>");
    assert.equal(sanitizeHtml("<scr<script>ipt>alert(1)</script>"), "");
    assert.equal(sanitizeHtml("<scr<script></script>ipt>alert(1)</script>"), "");
    assert.equal(sanitizeHtml("<style>body{display:none}</style><p>Ok</p>"), "<p>Ok</p>");
    assert.equal(
      sanitizeHtml('<iframe src="https://evil.com">fallback</iframe><p>Ok</p>'),
      "<p>Ok</p>",
    );
    assert.equal(sanitizeHtml("<svg onload=alert(1)><circle /></svg><p>Ok</p>"), "<p>Ok</p>");
    assert.equal(sanitizeHtml('<object data="evil.swf">bad</object><p>Ok</p>'), "<p>Ok</p>");
    assert.equal(
      sanitizeHtml(
        '<form action="https://evil.com"><input type="text"><button>Go</button></form><p>Ok</p>',
      ),
      "<p>Ok</p>",
    );
    assert.equal(sanitizeHtml("<!-- secret comment --><p>Visible</p>"), "<p>Visible</p>");
  });

  it("strips event handlers, style attributes, and disallowed attributes", () => {
    assert.equal(
      sanitizeHtml('<img src="https://example.com/a.png" onerror="alert(1)" style="display:none">'),
      '<img src="https://example.com/a.png">',
    );
    assert.equal(
      sanitizeHtml('<a href="https://example.com" onclick=alert(1) target="_top">Click</a>'),
      '<a href="https://example.com" rel="noopener noreferrer">Click</a>',
    );
    assert.equal(
      sanitizeHtml('<p onclick="alert(1)" style="color:red" class="x">Text</p>'),
      "<p>Text</p>",
    );
    assert.equal(
      sanitizeHtml('<img src="/pic.png" width="100px" height="200">'),
      '<img src="/pic.png" height="200">',
    );
  });

  it("blocks unsafe URL schemes in href and src attributes", () => {
    assert.equal(sanitizeHtml('<a href="javascript:alert(1)">Bad</a>'), "<a>Bad</a>");
    assert.equal(sanitizeHtml('<a href="JAVASCRIPT:alert(1)">Bad</a>'), "<a>Bad</a>");
    assert.equal(sanitizeHtml('<a href="&#106;avascript:alert(1)">Bad</a>'), "<a>Bad</a>");
    assert.equal(sanitizeHtml('<a href="&#x6a;avascript:alert(1)">Bad</a>'), "<a>Bad</a>");
    assert.equal(sanitizeHtml('<a href="java&#x09;script:alert(1)">Bad</a>'), "<a>Bad</a>");
    assert.equal(sanitizeHtml('<a href="vbscript:msgbox(1)">Bad</a>'), "<a>Bad</a>");
    assert.equal(sanitizeHtml('<a href="//evil.com">Bad</a>'), "<a>Bad</a>");
    assert.equal(
      sanitizeHtml('<img src="data:text/html,<script>alert(1)</script>" alt="x">'),
      '<img alt="x">',
    );
  });

  it("strips unknown tags while preserving safe inner text", () => {
    assert.equal(
      sanitizeHtml("<custom-widget data-x=1>Hello <b>World</b></custom-widget>"),
      "Hello <b>World</b>",
    );
  });
});

describe("renderMarkdownToSafeHtml", () => {
  it("returns empty string for null, undefined, or empty input", () => {
    assert.equal(renderMarkdownToSafeHtml(null), "");
    assert.equal(renderMarkdownToSafeHtml(undefined), "");
    assert.equal(renderMarkdownToSafeHtml(""), "");
  });

  it("renders headings, paragraphs, bold, italic, and strikethrough", () => {
    const input =
      "## Section Title\r\n\r\nEnter your narrative text here with **bold** or *italic* styling.";
    assert.equal(
      renderMarkdownToSafeHtml(input),
      "<h2>Section Title</h2>\n<p>Enter your narrative text here with <strong>bold</strong> or <em>italic</em> styling.</p>",
    );

    assert.equal(
      renderMarkdownToSafeHtml("Use __strong__, _emphasis_, ~~old~~, and snake_case_var."),
      "<p>Use <strong>strong</strong>, <em>emphasis</em>, <del>old</del>, and snake_case_var.</p>",
    );
  });

  it("renders unordered lists, ordered lists, blockquotes, and horizontal rules", () => {
    assert.equal(renderMarkdownToSafeHtml("- a\n- b"), "<ul><li>a</li><li>b</li></ul>");
    assert.equal(renderMarkdownToSafeHtml("1. one\n2. two"), "<ol><li>one</li><li>two</li></ol>");
    assert.equal(
      renderMarkdownToSafeHtml("> quote line 1\n> quote line 2"),
      "<blockquote><p>quote line 1\nquote line 2</p></blockquote>",
    );
    assert.equal(renderMarkdownToSafeHtml("---"), "<hr>");
  });

  it("renders fenced code blocks and inline code while escaping HTML tags", () => {
    const fenced = "```html\n<script>alert(1)</script>\n```";
    assert.equal(
      renderMarkdownToSafeHtml(fenced),
      "<pre><code>&lt;script&gt;alert(1)&lt;/script&gt;</code></pre>",
    );

    assert.equal(
      renderMarkdownToSafeHtml("Run `const x = **not_bold** && <script>` safely."),
      "<p>Run <code>const x = **not_bold** &amp;&amp; &lt;script&gt;</code> safely.</p>",
    );
  });

  it("renders safe links and images with rel=noopener noreferrer", () => {
    assert.equal(
      renderMarkdownToSafeHtml("Visit [Docs](https://example.com/my_docs) and ![Logo](/img/a.png)"),
      '<p>Visit <a href="https://example.com/my_docs" rel="noopener noreferrer">Docs</a> and <img src="/img/a.png" alt="Logo"></p>',
    );
  });

  it("preserves existing safe raw HTML blocks while stripping dangerous payloads", () => {
    const input =
      '<p>Hello <strong>world</strong></p><script>alert(1)</script>\n<img src="/ok.png" onerror="alert(1)">';
    const output = renderMarkdownToSafeHtml(input);
    assert.equal(output.includes("<p>Hello <strong>world</strong></p>"), true);
    assert.equal(output.includes("<script"), false);
    assert.equal(output.includes("onerror"), false);
    assert.equal(output.includes('src="/ok.png"'), true);
  });

  it("neutralizes adversarial Markdown XSS payloads", () => {
    assert.equal(renderMarkdownToSafeHtml("[click](javascript:alert(1))"), "<p>click</p>");
    assert.equal(renderMarkdownToSafeHtml("![x](javascript:alert(1))"), "<p>x</p>");

    const boldImg = renderMarkdownToSafeHtml("**<img src=x onerror=alert(1)>**");
    assert.equal(boldImg.includes("onerror"), false);
    assert.equal(boldImg.includes("alert(1)"), false);

    assert.equal(renderMarkdownToSafeHtml("# <script>alert(1)</script>Title"), "<h1>Title</h1>");
  });
});

describe("parseMarkdownAst", () => {
  it("returns empty array for null, undefined, or empty input", () => {
    assert.deepEqual(parseMarkdownAst(null), []);
    assert.deepEqual(parseMarkdownAst(undefined), []);
    assert.deepEqual(parseMarkdownAst(""), []);
    assert.deepEqual(parseMarkdownAst("   \n\n  "), []);
  });

  it("parses headings and paragraphs with bold and italic inline nodes", () => {
    const input =
      "## Section Title\n\nEnter your narrative text here with **bold** or *italic* styling.";
    assert.deepEqual(parseMarkdownAst(input), [
      {
        type: "heading",
        level: 2,
        children: [{ type: "text", value: "Section Title" }],
      },
      {
        type: "paragraph",
        children: [
          { type: "text", value: "Enter your narrative text here with " },
          { type: "strong", children: [{ type: "text", value: "bold" }] },
          { type: "text", value: " or " },
          { type: "em", children: [{ type: "text", value: "italic" }] },
          { type: "text", value: " styling." },
        ],
      },
    ]);
  });

  it("supports underscore emphasis, strikethrough, and preserves snake_case identifiers", () => {
    assert.deepEqual(parseMarkdownAst("Use __strong__, _emphasis_, ~~old~~, and snake_case_var."), [
      {
        type: "paragraph",
        children: [
          { type: "text", value: "Use " },
          { type: "strong", children: [{ type: "text", value: "strong" }] },
          { type: "text", value: ", " },
          { type: "em", children: [{ type: "text", value: "emphasis" }] },
          { type: "text", value: ", " },
          { type: "del", children: [{ type: "text", value: "old" }] },
          { type: "text", value: ", and snake_case_var." },
        ],
      },
    ]);
  });

  it("parses lists, blockquotes, horizontal rules, fenced code blocks, and inline code", () => {
    const input = [
      "- alpha",
      "- **beta**",
      "",
      "1. first",
      "2. second",
      "",
      "> quoted line 1",
      "> quoted line 2",
      "",
      "---",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "Run `const y = **not_bold**` safely.",
    ].join("\n");

    assert.deepEqual(parseMarkdownAst(input), [
      {
        type: "list",
        ordered: false,
        items: [
          [{ type: "text", value: "alpha" }],
          [{ type: "strong", children: [{ type: "text", value: "beta" }] }],
        ],
      },
      {
        type: "list",
        ordered: true,
        items: [[{ type: "text", value: "first" }], [{ type: "text", value: "second" }]],
      },
      {
        type: "blockquote",
        children: [{ type: "text", value: "quoted line 1\nquoted line 2" }],
      },
      { type: "hr" },
      {
        type: "code_block",
        language: "ts",
        value: "const x = 1;",
      },
      {
        type: "paragraph",
        children: [
          { type: "text", value: "Run " },
          { type: "code", value: "const y = **not_bold**" },
          { type: "text", value: " safely." },
        ],
      },
    ]);
  });

  it("parses safe internal and external links and images", () => {
    const input =
      "Visit [Docs](/docs) or [**Site**](https://example.com/guide) and ![Logo](/img/logo.png) ![Banner](https://example.com/b.png)";
    assert.deepEqual(parseMarkdownAst(input), [
      {
        type: "paragraph",
        children: [
          { type: "text", value: "Visit " },
          {
            type: "link",
            href: "/docs",
            children: [{ type: "text", value: "Docs" }],
          },
          { type: "text", value: " or " },
          {
            type: "link",
            href: "https://example.com/guide",
            children: [{ type: "strong", children: [{ type: "text", value: "Site" }] }],
          },
          { type: "text", value: " and " },
          { type: "image", src: "/img/logo.png", alt: "Logo" },
          { type: "text", value: " " },
          { type: "image", src: "https://example.com/b.png", alt: "Banner" },
        ],
      },
    ]);
  });

  it("never emits link or image AST nodes for unsafe URLs", () => {
    assert.deepEqual(parseMarkdownAst("[bad](javascript:alert(1))"), [
      {
        type: "paragraph",
        children: [{ type: "text", value: "bad" }],
      },
    ]);

    assert.deepEqual(parseMarkdownAst("[**bad**](javascript:alert(1))"), [
      {
        type: "paragraph",
        children: [{ type: "strong", children: [{ type: "text", value: "bad" }] }],
      },
    ]);

    assert.deepEqual(parseMarkdownAst("![bad](data:text/html,x)"), [
      {
        type: "paragraph",
        children: [{ type: "text", value: "bad" }],
      },
    ]);

    assert.deepEqual(parseMarkdownAst("![bad](javascript:alert(1))"), [
      {
        type: "paragraph",
        children: [{ type: "text", value: "bad" }],
      },
    ]);
  });

  it("keeps raw HTML such as script tags as literal text nodes", () => {
    assert.deepEqual(parseMarkdownAst("<script>alert(1)</script>"), [
      {
        type: "paragraph",
        children: [{ type: "text", value: "<script>alert(1)</script>" }],
      },
    ]);
  });
});
