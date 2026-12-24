import { styleText } from "node:util";

import type { ServiceColor } from "./services";

export type LinePrefixer = { push(chunk: string): void; flush(): void };

/**
 * Buffers partial chunks so only whole lines are written, each as `${prefix} ${line}`. Lines of
 * different services therefore never interleave mid-line in the combined stream.
 */
export function createLinePrefixer(prefix: string, write: (line: string) => void): LinePrefixer {
  let buffer = "";
  return {
    push(chunk) {
      buffer += chunk;
      const parts = buffer.split(/\r?\n/);
      buffer = parts.pop() ?? "";
      for (const line of parts) write(`${prefix} ${line}`);
    },
    flush() {
      if (buffer !== "") write(`${prefix} ${buffer}`);
      buffer = "";
    },
  };
}

/** `[name]` padded to `width` characters of name, colored (styleText honours NO_COLOR and non-TTY). */
export function colorPrefix(name: string, color: ServiceColor, width: number): string {
  return styleText(color, `[${name}]${" ".repeat(Math.max(0, width - name.length))}`);
}
