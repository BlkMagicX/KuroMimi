// Each chunk can be encoded independently. Keep the legacy wire shape for small files.
const CHUNK = 768 * 1024;
export type PublicationFile = string | { upload: string };

function encode(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reader.onabort = () => reject(new Error('文件读取失败。'));
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.readAsDataURL(blob);
  });
}

export async function readDocument(file: Blob): Promise<string> {
  if (file.size > 128 * 1024 * 1024) throw Error('主线正文超过 128 MiB。');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parts: string[] = [];
  for (let offset = 0; offset < file.size; offset += CHUNK) {
    const bytes = await file.slice(offset, offset + CHUNK).arrayBuffer();
    parts.push(decoder.decode(bytes, { stream: true }));
  }
  parts.push(decoder.decode());
  return parts.join('').replace(/\r\n?/g, '\n');
}

export async function uploadPublication(
  file: Blob,
  send: (content: string) => Promise<{ upload: string; offset: number }>,
): Promise<PublicationFile> {
  if (file.size <= CHUNK) return encode(file);
  if (file.size > 4 * 1024 ** 3) throw Error('附件超过 4 GiB。');
  let upload = '';
  for (let offset = 0; offset < file.size; offset += CHUNK) {
    const part = file.slice(offset, offset + CHUNK);
    const data = await encode(part);
    const result = await send(JSON.stringify({ upload, size: file.size, offset, data }));
    if (!result?.upload || (upload && result.upload !== upload) || result.offset !== offset + part.size)
      throw Error('上传位置已变化，请重新选择文件。');
    upload = result.upload;
  }
  return { upload };
}
