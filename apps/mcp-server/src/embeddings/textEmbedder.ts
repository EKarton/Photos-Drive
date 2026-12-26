/** Converts a natural-language query into a normalized embedding vector. */
export interface TextEmbedder {
  embedText(text: string): Promise<number[]>;
}
