// sitemap.xml: the home, help, privacy, terms and group pages, the station, location
// and photo (credit) pages, in both languages. A photo page also names its
// image (Google's image extension). hreflang lives in each page's <head>.
import { esc, groupPath, helpPath, homePath, LANGS, photoPath, privacyPath, rankingPath, SITE, stationPath, termsPath, tripPath, withoutPhotoPath } from './pages.ts';
import { locationPath } from './locations.ts';
import { creditImage, type SitemapPhoto } from './photopage.ts';

type Entry = { id: string; lastmod: string };

export function sitemapXml(stations: Entry[], locations: Entry[] = [], photos: SitemapPhoto[] = []): string {
  const url = (path: string, lastmod?: string | null, image?: string | null) =>
    `<url><loc>${esc(SITE + path)}</loc>${lastmod ? `<lastmod>${esc(lastmod)}</lastmod>` : ''}${
      image ? `<image:image><image:loc>${esc(image)}</image:loc></image:image>` : ''}</url>`;
  const lines = LANGS.flatMap((l) => [
    url(homePath(l)), url(helpPath(l)), url(privacyPath(l)), url(termsPath(l)),
    url(groupPath(l)), url(rankingPath(l)), url(withoutPhotoPath(l)), url(tripPath(l)),
  ]);
  for (const s of stations) for (const l of LANGS) lines.push(url(stationPath(l, s.id), s.lastmod));
  for (const s of locations) for (const l of LANGS) lines.push(url(locationPath(l, s.id), s.lastmod));
  for (const p of photos) for (const l of LANGS) lines.push(url(photoPath(l, p.id), p.approved_at, creditImage(p)));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${lines.join('\n')}\n</urlset>\n`;
}
