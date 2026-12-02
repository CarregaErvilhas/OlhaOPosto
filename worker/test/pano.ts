// A Panoramax stand-in for the galleries (src/galleries.ts): upload sets,
// files, pictures, sequences, deletes and the reports list, as far as the
// Worker uses them. Same rules as the server: a file already in the same set
// is a 409 with existing_item, the same file in another set a plain 409.
export interface FakePicture {
  id: string;
  set: string;
  name: string;
  lat: number;
  lon: number;
  takenAt: string;
  semantics: { key: string; value: string }[];
  visibility: string | null;
  bytes: string;
}

export interface FakePanoramax {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  calls: { method: string; path: string; search: string; body?: string }[];
  sets: Map<string, { title: string; visibility: string; files: string[]; completed: number; deleted: boolean }>;
  pictures: Map<string, FakePicture>;
  // Answer this status instead, for requests the predicate picks.
  fail: (method: string, path: string) => number | null;
  // Other hosts (Turnstile, the Cloudflare purge): their calls are recorded
  // as the full URL, and they answer {} unless this says otherwise.
  other: (url: string, init?: RequestInit) => Response | null;
  reports: { picture_id: string; status: string; issue: string }[];
  hd: (pictureId: string) => Uint8Array | null;
}

const key = (b: Uint8Array) => Array.from(b).join(',');

export function fakePanoramax(base = 'https://pano.test'): FakePanoramax {
  let n = 0;
  const p: FakePanoramax = {
    calls: [], sets: new Map(), pictures: new Map(), reports: [],
    fail: () => null,
    other: () => null,
    hd: () => null,
    async fetch(url: string, init?: RequestInit) {
      const method = init?.method ?? 'GET';
      const u = new URL(url);
      if (u.origin !== new URL(base).origin) {
        p.calls.push({ method, path: url, search: '', body: typeof init?.body === 'string' ? init.body : undefined });
        return p.other(url, init) ?? new Response('{}');
      }
      const path = u.pathname;
      p.calls.push({ method, path, search: u.search, body: typeof init?.body === 'string' ? init.body : undefined });
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      const failed = p.fail(method, path);
      if (failed) return json({ message: 'no' }, failed);
      let m: RegExpMatchArray | null;
      if (method === 'POST' && path === '/api/upload_sets') {
        const body = JSON.parse(String(init?.body));
        const id = `set-${++n}`;
        p.sets.set(id, { title: body.title, visibility: body.visibility, files: [], completed: 0, deleted: false });
        return json({ id });
      }
      if ((m = path.match(/^\/api\/upload_sets\/([^/]+)\/files$/))) {
        const s = p.sets.get(m[1]);
        if (!s || s.deleted) return json({ message: 'no set' }, 404);
        if (method === 'GET') {
          return json({ files: s.files.map((id) => ({ file_name: p.pictures.get(id)?.name, picture_id: id })).filter((f) => f.file_name) });
        }
        const form = init?.body as FormData;
        const file = form.get('file') as File;
        const bytes = key(new Uint8Array(await file.arrayBuffer()));
        const same = [...p.pictures.values()].find((x) => x.bytes === bytes);
        if (same && same.set === m[1]) return json({ message: 'dup', existing_item: { id: same.id } }, 409);
        if (same) return json({ message: 'dup elsewhere' }, 409);
        const wanted = form.get('picture_id');
        if (wanted && p.pictures.has(String(wanted))) return json({ message: 'id taken' }, 409);
        const id = wanted ? String(wanted) : `pic-${++n}`;
        p.pictures.set(id, {
          id, set: m[1], name: file.name, bytes, visibility: null,
          lat: Number(form.get('override_latitude')), lon: Number(form.get('override_longitude')),
          takenAt: String(form.get('override_capture_time')),
          semantics: JSON.parse(await (form.get('semantics') as Blob).text()),
        });
        s.files.push(id);
        return json({ picture_id: id });
      }
      if ((m = path.match(/^\/api\/upload_sets\/([^/]+)\/complete$/))) {
        const s = p.sets.get(m[1]);
        if (!s || s.deleted) return json({ message: 'no set' }, 404);
        s.completed++;
        return json({ id: m[1] });
      }
      if ((m = path.match(/^\/api\/upload_sets\/([^/]+)$/))) {
        const s = p.sets.get(m[1]);
        if (!s || s.deleted) return json({ message: 'no set' }, 404);
        if (method === 'DELETE') {
          // As the server: the pictures whose upload set this is (a picture
          // sent again with the same id into another set is not one of them).
          s.deleted = true;
          for (const [id, pic] of p.pictures) if (pic.set === m[1]) p.pictures.delete(id);
          return new Response(null, { status: 204 });
        }
        if (method === 'PATCH') {
          s.visibility = JSON.parse(String(init?.body)).visibility ?? s.visibility;
          return json({ id: m[1] });
        }
      }
      if ((m = path.match(/^\/api\/pictures\/([^/]+)\/hd\.jpg$/))) {
        const b = p.hd(m[1]);
        return b ? new Response(b) : json({ message: 'no' }, 404);
      }
      if ((m = path.match(/^\/api\/pictures\/([^/]+)$/))) {
        const pic = p.pictures.get(m[1]);
        if (!pic) return json({ message: 'no' }, 404);
        if (method === 'PATCH') {
          const body = JSON.parse(String(init?.body));
          if (body.visibility) pic.visibility = body.visibility;
          for (const t of body.semantics ?? []) {
            pic.semantics = pic.semantics.filter((x) => !(x.key === t.key && x.value === t.value));
            if (t.action !== 'delete') pic.semantics.push({ key: t.key, value: t.value });
          }
        }
        return json({ id: pic.id, collection: `seq-${pic.set}` });
      }
      if ((m = path.match(/^\/api\/collections\/([^/]+)\/items\/([^/]+)$/)) && method === 'DELETE') {
        if (!p.pictures.delete(m[2])) return json({ message: 'no' }, 404);
        return new Response(null, { status: 204 });
      }
      if (path === '/api/search') {
        // Status polling before publishing a direct upload's main photo
        // (src/publish.ts): the fake is always ready, `fail` simulates a
        // picture that is still processing.
        const ids = (u.searchParams.get('ids') ?? '').split(',').filter(Boolean);
        return json({ features: ids.map((id) => ({ properties: { id, 'geovisio:status': 'ready' } })) });
      }
      if (path === '/api/users/me/reports') return json({ reports: p.reports });
      return json({});
    },
  };
  return p;
}

// What the tests read most: "METHOD /path" of each Panoramax call.
export const callList = (p: FakePanoramax) => p.calls.filter((c) => c.path.startsWith('/')).map((c) => `${c.method} ${c.path}`);
