/** Host and path of a saved URL. The URL parser would lowercase and escape `{{NAME}}`, so those URLs are cut as text. */
export function urlLabel(url: string): string {
  if (url.startsWith('/') || url.includes('{{')) {
    return url.replace(/^[a-z][a-z\d+.-]*:\/\//i, '').replace(/[?#].*$/s, '');
  }
  try {
    const { host, pathname } = new URL(url);
    return host + pathname;
  } catch {
    return url;
  }
}
