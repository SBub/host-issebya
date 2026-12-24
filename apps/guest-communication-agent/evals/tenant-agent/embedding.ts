import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { EMBEDDING_MODEL, type EmbeddingResult, embedText } from "@/tenant-agent/embeddings";

const DIMENSIONS = 1536;

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "can",
  "do",
  "does",
  "for",
  "from",
  "how",
  "i",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "our",
  "the",
  "there",
  "this",
  "to",
  "we",
  "what",
  "when",
  "where",
  "which",
  "who",
  "will",
  "with",
  "you",
  "your",
  "o",
  "os",
  "as",
  "um",
  "uma",
  "de",
  "do",
  "da",
  "dos",
  "das",
  "e",
  "em",
  "no",
  "na",
  "nos",
  "nas",
  "para",
  "por",
  "com",
  "que",
  "qual",
  "se",
  "ao",
  "é",
]);

const EMBEDDING_CACHE_DIR = path.join(import.meta.dirname, "..", ".cache", "embeddings");

function normalise(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

// Feature hashing of keywords, L2-normalised: the cosine of two vectors is their keyword overlap,
// so the fixture store's similarity search works offline without a model.
export function keywordEmbedding(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  const tokens = normalise(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));
  for (const token of tokens) {
    vector[fnv1a(token) % DIMENSIONS] += 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm === 0 ? vector : vector.map((value) => value / norm);
}

export async function keywordEmbedText(value: string): Promise<EmbeddingResult> {
  return {
    embedding: keywordEmbedding(value),
    model: "eval/keyword",
    inputTokens: null,
    costUsd: 0,
  };
}

interface CachedEmbedOptions {
  cacheDir?: string;
  embed?: (value: string) => Promise<EmbeddingResult>;
}

// The real embedding model with a disk cache keyed by content: a second run embeds nothing.
export function createCachedEmbedText({
  cacheDir = EMBEDDING_CACHE_DIR,
  embed = embedText,
}: CachedEmbedOptions = {}): (value: string) => Promise<EmbeddingResult> {
  // Concurrent case runs share one request per key, so a cold cache pays once per text.
  const inFlight = new Map<string, Promise<EmbeddingResult>>();

  async function readOrEmbed(value: string, file: string): Promise<EmbeddingResult> {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a sha256 name in the cache dir
      const cached = JSON.parse(await readFile(file, "utf8")) as { embedding?: unknown };
      if (Array.isArray(cached.embedding) && cached.embedding.length === DIMENSIONS) {
        return cacheHit(cached.embedding as number[]);
      }
    } catch {
      // A missing or corrupt cache file is a miss and gets overwritten.
    }
    const result = await embed(value);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the cache dir of this module
    await mkdir(cacheDir, { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a sha256 name in the cache dir
    await writeFile(file, JSON.stringify({ embedding: result.embedding }));
    return result;
  }

  return async function cachedEmbedText(value: string): Promise<EmbeddingResult> {
    const key = createHash("sha256").update(`${EMBEDDING_MODEL}\n${value}`).digest("hex");
    const pending = inFlight.get(key);
    if (pending) {
      return cacheHit((await pending).embedding);
    }
    const request = readOrEmbed(value, path.join(cacheDir, `${key}.json`)).finally(() => {
      inFlight.delete(key);
    });
    inFlight.set(key, request);
    return request;
  };
}

function cacheHit(embedding: number[]): EmbeddingResult {
  return { embedding, model: EMBEDDING_MODEL, inputTokens: 0, costUsd: 0 };
}
