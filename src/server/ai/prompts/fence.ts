// The fencing every prompt uses for untrusted data: one tag per piece of data,
// with `<` and `>` escaped inside so the data can't close or open a tag.

export function fence(tag: string, content: string): string {
  return `<${tag}>\n${content}\n</${tag}>`;
}

/** Only `<` and `>` can close a fence, so only they are escaped. */
export function escape(text: string): string {
  return text.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
