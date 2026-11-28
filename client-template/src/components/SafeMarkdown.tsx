import {
  parseMarkdownAst,
  type MarkdownBlockNode,
  type MarkdownInlineNode,
} from "@cms/client-sdk";
import Link from "next/link";
import { Fragment, type ReactNode } from "react";

interface SafeMarkdownProps {
  content?: string | null;
  className?: string;
}

function renderInlineNodes(nodes: MarkdownInlineNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case "text":
        return <Fragment key={key}>{node.value}</Fragment>;
      case "code":
        return (
          <code key={key} className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
            {node.value}
          </code>
        );
      case "strong":
        return <strong key={key}>{renderInlineNodes(node.children, key)}</strong>;
      case "em":
        return <em key={key}>{renderInlineNodes(node.children, key)}</em>;
      case "del":
        return <del key={key}>{renderInlineNodes(node.children, key)}</del>;
      case "link":
        if (node.href.startsWith("/")) {
          return (
            <Link key={key} href={node.href}>
              {renderInlineNodes(node.children, key)}
            </Link>
          );
        }
        return (
          <a key={key} href={node.href} target="_blank" rel="noopener noreferrer">
            {renderInlineNodes(node.children, key)}
          </a>
        );
      case "image":
        return (
          <img
            key={key}
            src={node.src}
            alt={node.alt}
            loading="lazy"
            className="rounded-xl max-w-full h-auto"
          />
        );
    }
  });
}

function renderHeading(
  level: 1 | 2 | 3 | 4 | 5 | 6,
  children: ReactNode[],
  key: string,
): ReactNode {
  switch (level) {
    case 1:
      return <h1 key={key}>{children}</h1>;
    case 2:
      return <h2 key={key}>{children}</h2>;
    case 3:
      return <h3 key={key}>{children}</h3>;
    case 4:
      return <h4 key={key}>{children}</h4>;
    case 5:
      return <h5 key={key}>{children}</h5>;
    case 6:
      return <h6 key={key}>{children}</h6>;
  }
}

function renderBlockNode(node: MarkdownBlockNode, index: number): ReactNode {
  const key = `block-${index}`;
  switch (node.type) {
    case "heading":
      return renderHeading(node.level, renderInlineNodes(node.children, key), key);
    case "paragraph":
      return <p key={key}>{renderInlineNodes(node.children, key)}</p>;
    case "code_block":
      return (
        <pre
          key={key}
          className="overflow-x-auto rounded-xl border border-border bg-muted/50 p-4 font-mono text-xs"
        >
          <code>{node.value}</code>
        </pre>
      );
    case "blockquote":
      return (
        <blockquote key={key}>
          <p>{renderInlineNodes(node.children, key)}</p>
        </blockquote>
      );
    case "list":
      if (node.ordered) {
        return (
          <ol key={key}>
            {node.items.map((item, itemIdx) => (
              <li key={`${key}-li-${itemIdx}`}>
                {renderInlineNodes(item, `${key}-li-${itemIdx}`)}
              </li>
            ))}
          </ol>
        );
      }
      return (
        <ul key={key}>
          {node.items.map((item, itemIdx) => (
            <li key={`${key}-li-${itemIdx}`}>
              {renderInlineNodes(item, `${key}-li-${itemIdx}`)}
            </li>
          ))}
        </ul>
      );
    case "hr":
      return <hr key={key} className="my-6 border-border" />;
  }
}

export function SafeMarkdown({ content, className }: SafeMarkdownProps) {
  const blocks = parseMarkdownAst(content);

  return <div className={className}>{blocks.map((block, idx) => renderBlockNode(block, idx))}</div>;
}
