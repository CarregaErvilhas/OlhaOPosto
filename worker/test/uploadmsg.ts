// The messages and settings the upload page hands to upload.js, read from its
// HTML by the exact text around them.
const OPEN = '<script type="application/json" id="upload-msg">';

export function uploadMsgText(html: string): string {
  const from = html.indexOf(OPEN);
  const to = html.indexOf('</script>', from);
  if (from < 0 || to < 0) throw new Error('no #upload-msg');
  return html.slice(from + OPEN.length, to);
}

export const uploadMsg = (html: string) => JSON.parse(uploadMsgText(html));
