import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Text written by an agent (notes, run steps, report sections). Render Markdown
// without raw HTML, keep only links that stay on http(s)/mailto/anchors, and show
// the GitHub-style tables agents use for results as real tables.
export function safeAgentUrl(url) {
  return /^(https?:|mailto:|#)/i.test(String(url || '')) ? url : '';
}

const REMARK_PLUGINS = [remarkGfm];
const COMPONENTS = {
  table: ({ node: _node, ...props }) => <div className="my-3 overflow-x-auto"><table className="min-w-[320px] border-collapse text-left text-xs" {...props} /></div>,
  th: ({ node: _node, ...props }) => <th className="border-b border-border px-2 py-1 font-semibold text-textMuted" {...props} />,
  td: ({ node: _node, ...props }) => <td className="border-b border-border/60 px-2 py-1 tabular-nums text-text" {...props} />,
};

export default function AgentMarkdown({ children }) {
  return <ReactMarkdown skipHtml urlTransform={safeAgentUrl} remarkPlugins={REMARK_PLUGINS} components={COMPONENTS}>{children}</ReactMarkdown>;
}
