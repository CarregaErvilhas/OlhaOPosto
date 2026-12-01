// @ts-check
// Coordinates typed into the map's place search, read on the device: no
// request leaves the page for them. Plain JavaScript so the page loads it as
// is and the tests import the same file.

const NUM = String.raw`[+-]?\d+(?:[.,]\d+)?`;

/**
 * One DMS or decimal part, e.g. 38°43'12.5"N, N 38 43.2, -9.14 or 38,72.
 * @param {string} s
 * @param {boolean} commaDecimal whether a comma inside a number is a decimal mark
 * @returns {{ value: number, hemi: string | null } | null}
 */
function part(s, commaDecimal) {
  let t = s.trim().toUpperCase();
  let hemi = null;
  const h = t.match(/^([NSEWO])\s*|\s*([NSEWO])$/);
  if (h) {
    hemi = h[1] ?? h[2];
    t = t.replace(/^[NSEWO]\s*|\s*[NSEWO]$/, '');
  }
  if (commaDecimal) t = t.replace(/(\d),(\d)/g, '$1.$2');
  const nums = t.split(/[°º'’′"”″\s]+/).filter(Boolean);
  if (nums.length < 1 || nums.length > 3 || !nums.every((n) => /^[+-]?\d+(\.\d+)?$/.test(n))) return null;
  const [d, m = 0, sec = 0] = nums.map(Number);
  if (m >= 60 || sec >= 60 || (nums.length > 1 && (m < 0 || sec < 0 || !Number.isInteger(d)))) return null;
  const sign = nums[0].startsWith('-') ? -1 : 1;
  return { value: sign * (Math.abs(d) + m / 60 + sec / 3600), hemi };
}

/**
 * Latitude and longitude from what the person typed, or null when it is not
 * a coordinate pair (then it is a place name for the geocoder).
 * Accepts "38.72, -9.14", "38,72 -9,14", "38.72;-9.14",
 * "38°43'12\"N 9°8'24\"W" and "N 38 43.2 W 9 8.4". "O" (oeste) means west.
 * @param {string} input
 * @returns {{ lat: number, lon: number } | null}
 */
export function parseCoords(input) {
  const s = input.trim().replace(/\s+/g, ' ');
  if (!s || /[A-DF-MP-RT-VX-Z]/i.test(s)) return null;
  let pair = null;
  // Decimal commas only when the two numbers are separated otherwise.
  const plain = s.match(new RegExp(`^(${NUM})\\s*[,; ]\\s*(${NUM})$`));
  if (plain) {
    const a = plain[1].replace(',', '.');
    const b = plain[2].replace(',', '.');
    // "38,72 -9,14" reads as two decimal-comma numbers; "38, 72" stays two integers.
    pair = [part(a, false), part(b, false)];
  } else {
    const hemis = s.match(/^([^A-Z]*?[NSEWO])\s*[,;]?\s*([^A-Z]+[NSEWO])$/i) ?? s.match(/^([NSEWO][^A-Z]*?)\s*[,;]?\s*([NSEWO][^A-Z]+)$/i);
    const halves = hemis ? [hemis[1], hemis[2]] : s.split(/\s*[;,]\s*(?=[+-]?\d)/);
    if (halves.length !== 2) return null;
    pair = [part(halves[0], true), part(halves[1], true)];
  }
  if (!pair[0] || !pair[1]) return null;
  let [a, b] = pair;
  // "9°W 38°N": hemisphere letters say which is which.
  if (a.hemi && /[EWO]/.test(a.hemi) && b.hemi && /[NS]/.test(b.hemi)) [a, b] = [b, a];
  if ((a.hemi && !/[NS]/.test(a.hemi)) || (b.hemi && !/[EWO]/.test(b.hemi))) return null;
  const lat = a.hemi === 'S' ? -Math.abs(a.value) : a.value;
  const lon = b.hemi === 'W' || b.hemi === 'O' ? -Math.abs(b.value) : b.value;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}
