// The `pictures` bucket as R2 behaves: head() answers the etag of what is
// there, and a put() that onlyIf refuses writes nothing and answers null.
import { createHash } from 'node:crypto';

export type OnlyIf = { etagMatches?: string; etagDoesNotMatch?: string };
export const etagOf = (b: Uint8Array) => createHash('md5').update(b).digest('hex');
export const refused = (there: Uint8Array | undefined, onlyIf?: OnlyIf) =>
  (onlyIf?.etagDoesNotMatch === '*' && there !== undefined)
  || (onlyIf?.etagMatches !== undefined && (!there || etagOf(there) !== onlyIf.etagMatches));

export const bucket = (files: Map<string, Uint8Array>, hooks: { before?: (key: string) => void; after?: (key: string) => void } = {}) => ({
  async head(k: string) { const b = files.get(k); return b ? { etag: etagOf(b) } : null; },
  async put(k: string, v: Uint8Array, o?: { onlyIf?: OnlyIf }) {
    hooks.before?.(k);
    if (refused(files.get(k), o?.onlyIf)) return null;
    files.set(k, v);
    hooks.after?.(k);
    return {};
  },
  async delete(keys: string | string[]) { for (const k of [keys].flat()) files.delete(k); },
});
