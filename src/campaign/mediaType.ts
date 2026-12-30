// Gate uploads and portable files with the same container signatures.
// Audio and video share MP4 and WebM containers. Decoders validate the tracks.
export function detectMediaType(data: Uint8Array, mime: string) {
  const magic = (start: number, value: string) =>
    Array.from(value).every((ch, i) => data[start + i] === ch.charCodeAt(0));
  if (magic(0, '\xff\xd8\xff')) return 'image/jpeg';
  if (magic(0, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (magic(0, 'RIFF') && magic(8, 'WEBP')) return 'image/webp';
  if (magic(0, 'RIFF') && magic(8, 'WAVE')) return 'audio/wav';
  if (magic(0, 'ID3') || (data[0] === 255 && (data[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (magic(4, 'ftyp')) return mime.startsWith('audio/') ? 'audio/mp4' : 'video/mp4';
  if (magic(0, '\x1a\x45\xdf\xa3')) return mime.startsWith('audio/') ? 'audio/webm' : 'video/webm';
  if (magic(0, 'OggS')) return 'audio/ogg';
  return null;
}
