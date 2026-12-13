export { displayName, type FileKind, fileKind } from "@myrel/client";

/** The base64 payload of a `data:` URL, as FileReader.readAsDataURL gives it. */
export function dataUrlBase64(dataUrl: string) {
  const comma = dataUrl.indexOf(",");
  return comma < 0 ? "" : dataUrl.slice(comma + 1);
}

/** Bytes of a base64 string (Hermes has atob; RN's Blob has no arrayBuffer). */
export function base64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
