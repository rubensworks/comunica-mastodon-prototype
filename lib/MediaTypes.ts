/**
 * The media types of the file extensions that fediverse servers commonly accept.
 */
export class MediaTypes {
  public static readonly BY_EXTENSION: Record<string, string> = {
    avif: 'image/avif',
    gif: 'image/gif',
    jpeg: 'image/jpeg',
    jpg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    mp4: 'video/mp4',
    webm: 'video/webm',
    m4a: 'audio/mp4',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
  };

  public static fromPath(path: string): string | undefined {
    const match = /\.([a-z0-9]+)(?:[?#].*)?$/iu.exec(path);
    return match ? MediaTypes.BY_EXTENSION[match[1].toLowerCase()] : undefined;
  }

  public static extensions(): string[] {
    return Object.keys(MediaTypes.BY_EXTENSION);
  }
}
