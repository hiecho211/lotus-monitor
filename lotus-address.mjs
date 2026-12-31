// Turns a Lotus address into the "branch root" that identifies its coins on-chain.
// Mirrors the address lookup on explorer.lotus.net.

const IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const PERM = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];

// BLAKE3 for inputs that fit in a single 64-byte block, which is all we need here.
export function blake3Short(input) {
  if (input.length > 64) throw new Error('blake3Short only handles up to 64 bytes');
  const block = new Uint8Array(64);
  block.set(input);
  const view = new DataView(block.buffer);
  let m = Array.from({ length: 16 }, (_, i) => view.getUint32(i * 4, true));
  const v = [...IV, ...IV.slice(0, 4), 0, 0, input.length, 1 | 2 | 8]; // chunk start, chunk end, root
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  const mix = (a, b, c, d, x, y) => {
    v[a] = (v[a] + v[b] + x) | 0; v[d] = rotr(v[d] ^ v[a], 16);
    v[c] = (v[c] + v[d]) | 0;     v[b] = rotr(v[b] ^ v[c], 12);
    v[a] = (v[a] + v[b] + y) | 0; v[d] = rotr(v[d] ^ v[a], 8);
    v[c] = (v[c] + v[d]) | 0;     v[b] = rotr(v[b] ^ v[c], 7);
  };
  for (let round = 0; round < 7; round++) {
    mix(0, 4, 8, 12, m[0], m[1]);   mix(1, 5, 9, 13, m[2], m[3]);
    mix(2, 6, 10, 14, m[4], m[5]);  mix(3, 7, 11, 15, m[6], m[7]);
    mix(0, 5, 10, 15, m[8], m[9]);  mix(1, 6, 11, 12, m[10], m[11]);
    mix(2, 7, 8, 13, m[12], m[13]); mix(3, 4, 9, 14, m[14], m[15]);
    m = PERM.map(p => m[p]);
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, (v[i] ^ v[i + 8]) >>> 0, true);
  return out;
}

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GENERATOR = [656907472481n, 522768456162n, 1044723512260n, 748107326120n, 130178868336n];
const MAINNET_CHECKSUM = 785985390494n;

export function decodeAddress(address) {
  const text = String(address).trim().toLowerCase();
  if (!/^xpi1[a-z0-9]{61}$/.test(text)) throw new Error('That is not a Lotus mainnet address (it should start with xpi1).');
  const digits = [...text.slice(4)].map(c => CHARSET.indexOf(c));
  if (digits.includes(-1)) throw new Error('The address contains an invalid character.');

  let checksum = 1n;
  for (const digit of digits) {
    const top = checksum >> 35n;
    checksum = ((checksum & 34359738367n) << 5n) ^ BigInt(digit);
    for (let i = 0; i < 5; i++) if ((top >> BigInt(i)) & 1n) checksum ^= GENERATOR[i];
  }
  if (checksum !== MAINNET_CHECKSUM) throw new Error('The address checksum is wrong. Check for a typo.');

  let number = 0n;
  for (const digit of digits.slice(1, 53)) number = (number << 5n) | BigInt(digit);
  number >>= 4n;
  const payload = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { payload[i] = Number(number & 255n); number >>= 8n; }
  return { address: text, type: digits[0], payload };
}

export function branchRoot(address) {
  const { type, payload } = decodeAddress(address);
  let hash = payload;
  if (type === 1) {
    const script = new Uint8Array(37);
    script.set([122, 186, 32]);
    script.set(payload, 3);
    script.set([146, 187], 35);
    const domain = new TextEncoder().encode('Lotus/branch\0\0');
    const message = new Uint8Array(domain.length + 1 + script.length);
    message.set(domain);
    message[domain.length] = script.length;
    message.set(script, domain.length + 1);
    hash = blake3Short(message);
  }
  return Buffer.from(hash).reverse().toString('hex');
}
