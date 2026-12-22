// Chat messages are plain text. The model is told never to use Markdown; this strips the markers
// it may still produce (bold, italics, inline code, headings), so a guest never sees "**15:00**".
export function plainText(content: string): string {
  return content
    .replace(/\*\*([\s\S]+?)\*\*/g, "$1")
    .replace(/__([\s\S]+?)__/g, "$1")
    .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)/g, "$1$2")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "");
}
