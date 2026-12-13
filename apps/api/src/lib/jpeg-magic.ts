/** JPEG の先頭 3 バイト(ff d8 ff)があるか。 */
export function hasJpegMagic(buffer: Buffer): boolean {
  return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}
