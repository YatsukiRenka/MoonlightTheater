function ipv4Octets(hostname) {
  const parts = hostname.split('.');
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part))) return null;
  const octets = parts.map(Number);
  return octets.every(octet => octet <= 255) ? octets : null;
}

function privateIPv4(hostname) {
  const octets = ipv4Octets(hostname);
  if (!octets) return false;
  const [first, second] = octets;
  return first === 0 || first === 10 || first === 127
    || (first === 100 && second >= 64 && second <= 127)
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168);
}

function ipv6Words(hostname) {
  if (!hostname.startsWith('[') || !hostname.endsWith(']')) return null;
  const address = hostname.slice(1, -1).toLowerCase();
  const halves = address.split('::');
  if (halves.length > 2) return null;

  function groups(part, allowIPv4Tail) {
    if (!part) return [];
    const values = part.split(':');
    const tail = values.at(-1);
    if (tail.includes('.')) {
      if (!allowIPv4Tail) return null;
      const octets = ipv4Octets(tail);
      if (!octets) return null;
      values.splice(-1, 1, ((octets[0] << 8) | octets[1]).toString(16),
        ((octets[2] << 8) | octets[3]).toString(16));
    }
    if (values.some(value => !/^[0-9a-f]{1,4}$/.test(value))) return null;
    return values.map(value => Number.parseInt(value, 16));
  }

  const left = groups(halves[0], halves.length === 1);
  const right = halves.length === 2 ? groups(halves[1], true) : [];
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  return [...left, ...Array(missing).fill(0), ...right];
}

function privateIPv6(hostname) {
  const words = ipv6Words(hostname);
  if (!words) return false;
  if (words.every(word => word === 0) || words.slice(0, 7).every(word => word === 0) && words[7] === 1) return true;
  if ((words[0] & 0xfe00) === 0xfc00 || (words[0] & 0xffc0) === 0xfe80) return true;

  const ipv4Mapped = words.slice(0, 5).every(word => word === 0) && words[5] === 0xffff;
  const ipv4Compatible = words.slice(0, 6).every(word => word === 0);
  const nat64 = words[0] === 0x0064 && words[1] === 0xff9b && words.slice(2, 6).every(word => word === 0);
  const sixToFour = words[0] === 0x2002;
  if (!ipv4Mapped && !ipv4Compatible && !nat64 && !sixToFour) return false;

  const offset = sixToFour ? 1 : 6;
  const first = words[offset] >> 8;
  const second = words[offset] & 0xff;
  const third = words[offset + 1] >> 8;
  const fourth = words[offset + 1] & 0xff;
  return privateIPv4(`${first}.${second}.${third}.${fourth}`);
}

export function isPrivateImageDestination(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[')) return privateIPv6(host);
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
    || host.endsWith('.localdomain') || host.endsWith('.lan')
    || host.endsWith('.internal') || host.endsWith('.home.arpa') || !host.includes('.')) return true;
  return privateIPv4(host);
}

function parseAbsoluteURL(value) {
  if (typeof value !== 'string' || !value || value !== value.trim() || /[\x00-\x20\x7f]/.test(value)) return null;
  try { return new URL(value); } catch { return null; }
}

export function safeExternalLink(value) {
  const url = parseAbsoluteURL(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password || isPrivateImageDestination(url.hostname)) return null;
  return url;
}

export function safeReturnedImageURL(value, {origin, providerOrigin} = {}) {
  const url = parseAbsoluteURL(value);
  if (!url || url.username || url.password || url.hash || url.origin === origin || url.hostname === '[::1]') return null;
  const configuredProvider = parseAbsoluteURL(providerOrigin);
  const validProvider = configuredProvider && !configuredProvider.username && !configuredProvider.password && !configuredProvider.hash;
  const isConfiguredPrivateOrigin = validProvider && configuredProvider.protocol === 'https:'
    && configuredProvider.origin === url.origin
    && isPrivateImageDestination(url.hostname);
  const isConfiguredHttpLoopbackOrigin = validProvider && configuredProvider.protocol === 'http:'
    && configuredProvider.origin === url.origin
    && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol === 'https:' && (!isPrivateImageDestination(url.hostname) || isConfiguredPrivateOrigin)) return url;
  if (url.protocol === 'http:' && isConfiguredHttpLoopbackOrigin) return url;
  return null;
}
