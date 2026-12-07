import { once } from "node:events";
import { PassThrough, type Readable } from "node:stream";
import { crc32 } from "node:zlib";

/** One member of a stored zip: its path inside, and its bytes, opened only when its turn comes. */
export interface ZipMember {
  name: string;
  open: () => Promise<Readable | Buffer>;
}

// PKWARE APPNOTE 4.3.7, 4.3.9, 4.3.12, 4.3.16.
const LOCAL_SIGNATURE = 0x04034b50;
const DESCRIPTOR_SIGNATURE = 0x08074b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const LOCAL_BYTES = 30;
const DESCRIPTOR_BYTES = 16;
const CENTRAL_BYTES = 46;
const END_BYTES = 22;
const VERSION = 20;
const SIZES_AFTER_AND_UTF8 = 0x0808; // bit 3: CRC and sizes follow the data; bit 11: names are UTF-8
const DOS_DATE_1980_01_01 = 0x21;
/** The plain zip's bounds, without the zip64 records: 4 GiB of offsets and 65 535 members. */
export const ZIP_PLAIN_MAX_BYTES = 0xffff_ffff;
export const ZIP_PLAIN_MAX_MEMBERS = 0xffff;

export class ZipTooLargeError extends Error {}

/** Stream a zip whose members are stored, not compressed, each opened in turn as the reader drains the last.
 *  A member past the plain zip's 4 GiB or 65 535 members ends the stream with ZipTooLargeError.
 */
export function storedZip(members: ZipMember[]): Readable {
  const out = new PassThrough();
  void (async () => {
    if (members.length > ZIP_PLAIN_MAX_MEMBERS) {
      throw new ZipTooLargeError("too many members for a plain zip");
    }
    let offset = 0;
    const write = async (chunk: Buffer): Promise<void> => {
      offset += chunk.length;
      if (offset > ZIP_PLAIN_MAX_BYTES) {
        throw new ZipTooLargeError("past a plain zip's 4 GiB");
      }
      if (!out.write(chunk)) {
        await once(out, "drain");
      }
    };
    const central: Buffer[] = [];
    for (const member of members) {
      const name = Buffer.from(member.name, "utf8");
      const start = offset;
      const local = Buffer.alloc(LOCAL_BYTES);
      local.writeUInt32LE(LOCAL_SIGNATURE, 0);
      local.writeUInt16LE(VERSION, 4);
      local.writeUInt16LE(SIZES_AFTER_AND_UTF8, 6);
      local.writeUInt16LE(DOS_DATE_1980_01_01, 12);
      local.writeUInt16LE(name.length, 26);
      await write(local);
      await write(name);
      let checksum = 0;
      let size = 0;
      const body = await member.open();
      for await (const piece of Buffer.isBuffer(body) ? [body] : body) {
        const bytes = piece as Buffer;
        checksum = crc32(bytes, checksum);
        size += bytes.length;
        await write(bytes);
      }
      const descriptor = Buffer.alloc(DESCRIPTOR_BYTES);
      descriptor.writeUInt32LE(DESCRIPTOR_SIGNATURE, 0);
      descriptor.writeUInt32LE(checksum, 4);
      descriptor.writeUInt32LE(size, 8);
      descriptor.writeUInt32LE(size, 12);
      await write(descriptor);
      const entry = Buffer.alloc(CENTRAL_BYTES);
      entry.writeUInt32LE(CENTRAL_SIGNATURE, 0);
      entry.writeUInt16LE(VERSION, 4);
      entry.writeUInt16LE(VERSION, 6);
      entry.writeUInt16LE(SIZES_AFTER_AND_UTF8, 8);
      entry.writeUInt16LE(DOS_DATE_1980_01_01, 14);
      entry.writeUInt32LE(checksum, 16);
      entry.writeUInt32LE(size, 20);
      entry.writeUInt32LE(size, 24);
      entry.writeUInt16LE(name.length, 28);
      entry.writeUInt32LE(start, 42);
      central.push(entry, name);
    }
    const directory = Buffer.concat(central);
    const directoryAt = offset;
    await write(directory);
    const end = Buffer.alloc(END_BYTES);
    end.writeUInt32LE(END_SIGNATURE, 0);
    end.writeUInt16LE(members.length, 8);
    end.writeUInt16LE(members.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(directoryAt, 16);
    await write(end);
    out.end();
  })().catch((error: unknown) => out.destroy(error instanceof Error ? error : new Error(String(error))));
  return out;
}
