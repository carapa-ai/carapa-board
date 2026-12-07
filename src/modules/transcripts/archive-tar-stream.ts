import { once } from 'node:events';
import type { Readable, Writable } from 'node:stream';

/**
 * In-process tar stream handling. The Docker images are Alpine, so `tar` is
 * busybox, which has no GNU-only options (`--delete`, `--no-wildcards`,
 * `--anchored`, `-S`): member filtering and bounded member reads are done here
 * in TypeScript instead, identically on busybox and GNU. Only the portable
 * subset of tar flags is shelled out anywhere else (`-t/-c/-x -z -f - -C -O`
 * and the accepted-but-ignored `--numeric-owner`).
 */

const TAR_BLOCK_SIZE = 512;
/** Cap on the buffered meta members (GNU longname / pax headers) of one file member. */
const TAR_META_BYTES_CAP = 64 * 1024;
/** Typeflags of meta members that rename or describe the following member. */
const TAR_META_TYPEFLAGS = new Set([
  0x4c /* 'L' GNU long name */, 0x4b /* 'K' GNU long link name */,
  0x78 /* 'x' pax per-file extended header */,
  0x67 /* 'g' pax global extended header */,
]);

/** One member of a raw (uncompressed) tar stream. */
interface TarStreamMember {
  /** Effective member name, exactly as `tar -t` prints it. */
  readonly rawName: string;
  readonly typeflag: number;
  readonly size: number;
}

type TarStreamPieceKind = 'header' | 'meta' | 'data' | 'padding' | 'tail';

interface TarStreamHandlers {
  /** Decide whether a file member's framing and data are emitted. */
  keepMember(member: TarStreamMember): boolean;
  /** Emit one piece of the (possibly filtered) tar stream. */
  emit(chunk: Buffer, kind: TarStreamPieceKind): void;
}

function cstring(block: Buffer, start: number, end: number): string {
  const slice = block.subarray(start, end);
  const nul = slice.indexOf(0);
  return slice.toString('utf8', 0, nul >= 0 ? nul : slice.length);
}

/** Declared member size (octal field); refuses the GNU base-256 encoding. */
function tarSize(block: Buffer): number {
  const field = block.subarray(124, 136);
  if (field.length > 0 && (field[0] & 0x80) !== 0) {
    throw new Error('tar header uses an unsupported base-256 size');
  }
  const text = field.toString('ascii').replace(/[\0 ].*$/, '');
  if (!/^[0-7]+$/.test(text)) {
    throw new Error('tar header has an unparseable size field');
  }
  return Number.parseInt(text, 8);
}

function isZeroBlock(block: Buffer): boolean {
  return block.every((byte) => byte === 0);
}

function paddingFor(size: number): number {
  const remainder = size % TAR_BLOCK_SIZE;
  return remainder === 0 ? 0 : TAR_BLOCK_SIZE - remainder;
}

/** `path` record of a pax extended header (`<length> <key>=<value>\n` records). */
function paxPath(data: Buffer): string | null {
  let offset = 0;
  let path: string | null = null;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space < 0) throw new Error('malformed pax header record');
    const length = Number.parseInt(data.toString('ascii', offset, space), 10);
    if (
      !Number.isInteger(length) ||
      length <= 0 ||
      offset + length > data.length
    ) {
      throw new Error('malformed pax header record length');
    }
    const record = data.toString('utf8', space + 1, offset + length);
    const eq = record.indexOf('=');
    if (eq > 0 && record.slice(0, eq) === 'path') {
      path = record.slice(eq + 1).replace(/\n$/, '');
    }
    offset += length;
  }
  return path;
}

/**
 * Drives a raw (uncompressed) tar stream chunk by chunk. Members are offered
 * to {@link TarStreamHandlers.keepMember}; kept members (and their preceding
 * meta members, and the end-of-archive tail) are emitted piece by piece, so a
 * filtered stream stays byte for byte what the input was. Meta members (GNU
 * longname, pax headers) are buffered and emitted only when the file member
 * they describe is kept. Throws on a malformed header (fail closed).
 */
class TarStreamWalker {
  private buf: Buffer = Buffer.alloc(0);
  private phase: 'header' | 'body' | 'end' = 'header';
  private remaining = 0;
  private padRemaining = 0;
  private member: TarStreamMember | null = null;
  private emitMember = false;
  private isMeta = false;
  private metaPieces: Buffer[] = [];
  private metaBytes = 0;
  private metaData: Buffer[] = [];
  private longName: string | null = null;
  private paxPath: string | null = null;
  private globalPaxPath: string | null = null;
  private ended = false;
  private stopped = false;

  constructor(private readonly handlers: TarStreamHandlers) {}

  /** True when the stream ended (or {@link stop} was called) and no more input is needed. */
  get done(): boolean {
    return this.stopped || this.ended;
  }

  /** Stop consuming input (used to abandon a read at a cap). */
  stop(): void {
    this.stopped = true;
  }

  push(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    this.drain();
  }

  /** Validate end of input; throws on a truncated archive. */
  finish(): void {
    this.drain();
    if (this.phase !== 'end') {
      throw new Error('truncated tar stream: missing end-of-archive blocks');
    }
    if (this.metaPieces.length > 0) {
      throw new Error('tar meta member is not followed by a file member');
    }
  }

  private drain(): void {
    if (this.stopped) return;
    for (;;) {
      if (this.phase === 'end') {
        if (this.buf.length > 0) {
          const tail = this.buf;
          this.buf = Buffer.alloc(0);
          this.handlers.emit(tail, 'tail');
        }
        return;
      }
      if (this.phase === 'header') {
        if (this.buf.length < TAR_BLOCK_SIZE) return;
        const block = this.buf.subarray(0, TAR_BLOCK_SIZE);
        this.buf = this.buf.subarray(TAR_BLOCK_SIZE);
        if (isZeroBlock(block)) {
          this.phase = 'end';
          this.ended = true;
          this.handlers.emit(block, 'tail');
          continue;
        }
        const name = cstring(block, 0, 100);
        const prefix = cstring(block, 345, 500);
        const size = tarSize(block);
        const typeflag = block[156];
        if (TAR_META_TYPEFLAGS.has(typeflag)) {
          const metaFootprint = size + TAR_BLOCK_SIZE + paddingFor(size);
          if (this.metaBytes + metaFootprint > TAR_META_BYTES_CAP) {
            throw new Error('tar meta members exceed the buffer cap');
          }
          this.metaBytes += metaFootprint;
          this.member = { rawName: '', typeflag, size };
          this.isMeta = true;
          this.emitMember = true;
          this.metaPieces.push(block);
          this.metaData = [];
        } else {
          const rawName =
            this.paxPath ??
            this.globalPaxPath ??
            this.longName ??
            (prefix ? `${prefix}/${name}` : name);
          this.longName = null;
          this.paxPath = null;
          this.member = { rawName, typeflag, size };
          this.isMeta = false;
          this.emitMember = this.handlers.keepMember(this.member);
          if (this.emitMember) {
            for (const piece of this.metaPieces)
              this.handlers.emit(piece, 'meta');
            this.handlers.emit(block, 'header');
          }
          this.metaPieces = [];
          this.metaBytes = 0;
        }
        this.remaining = size;
        this.padRemaining = paddingFor(size);
        this.phase = 'body';
        continue;
      }
      // 'body': data then padding of the current member.
      if (this.remaining > 0) {
        const n = Math.min(this.buf.length, this.remaining);
        if (n === 0) return;
        const piece = this.buf.subarray(0, n);
        this.buf = this.buf.subarray(n);
        this.remaining -= n;
        if (this.isMeta) {
          this.metaPieces.push(piece);
          this.metaData.push(piece);
        } else if (this.emitMember) {
          this.handlers.emit(piece, 'data');
        }
        continue;
      }
      if (this.padRemaining > 0) {
        const n = Math.min(this.buf.length, this.padRemaining);
        if (n === 0) return;
        const piece = this.buf.subarray(0, n);
        this.buf = this.buf.subarray(n);
        this.padRemaining -= n;
        if (this.isMeta) this.metaPieces.push(piece);
        else if (this.emitMember) this.handlers.emit(piece, 'padding');
        continue;
      }
      if (this.isMeta) this.applyMeta();
      this.phase = 'header';
    }
  }

  /** Apply a completed meta member's name override to the next file member. */
  private applyMeta(): void {
    const data = Buffer.concat(this.metaData);
    this.metaData = [];
    const typeflag = this.member!.typeflag;
    if (typeflag === 0x4c) {
      this.longName = cstring(data, 0, data.length);
    } else if (typeflag === 0x78) {
      this.paxPath = paxPath(data);
    } else if (typeflag === 0x67) {
      this.globalPaxPath = paxPath(data) ?? this.globalPaxPath;
    }
    // 'K' (GNU long link name) carries no member name.
  }
}

/**
 * Copy a raw tar stream from `input` to `output`, dropping the members whose
 * effective `tar -t` name is in `drop`, byte for byte. Backpressure is honored
 * by waiting for the output's `drain` before consuming more input. Rejects on
 * a malformed or truncated stream; the caller closes `output` on success.
 */
export async function filterTarStream(
  input: Readable,
  output: Writable,
  drop: ReadonlySet<string>,
): Promise<void> {
  let drainNeeded = false;
  const walker = new TarStreamWalker({
    keepMember: (member) => !drop.has(member.rawName),
    emit: (chunk) => {
      if (!output.write(chunk)) drainNeeded = true;
    },
  });
  for await (const chunk of input) {
    walker.push(chunk as Buffer);
    if (drainNeeded) {
      drainNeeded = false;
      await once(output, 'drain');
    }
  }
  walker.finish();
}

/** Result of {@link readTarMemberHeadFromStream}. */
export interface TarMemberHead {
  /** The member's first bytes, at most `maxBytes`. */
  readonly data: Buffer;
  /** Whether the member holds more than `maxBytes` (the read stopped at the cap). */
  readonly truncated: boolean;
}

/**
 * Read at most `maxBytes` of the content of every member whose effective
 * `tar -t` name equals `rawName` (matched literally, never as a glob) from a raw
 * tar stream. Resolves with `truncated` when the member exceeds the cap and
 * abandons the rest of the stream; rejects when the stream is malformed or
 * holds no such member.
 */
export async function readTarMemberHeadFromStream(
  input: Readable,
  rawName: string,
  maxBytes: number,
): Promise<TarMemberHead> {
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  let found = false;
  const walker = new TarStreamWalker({
    keepMember: (member) => {
      if (member.rawName === rawName) {
        found = true;
        return true;
      }
      return false;
    },
    emit: (chunk, kind) => {
      if (kind !== 'data' || truncated) return;
      if (size + chunk.length > maxBytes) {
        chunks.push(chunk.subarray(0, maxBytes - size));
        size = maxBytes;
        truncated = true;
        walker.stop();
      } else {
        chunks.push(chunk);
        size += chunk.length;
      }
    },
  });
  for await (const chunk of input) {
    walker.push(chunk as Buffer);
    if (walker.done) break;
  }
  if (!walker.done) walker.finish();
  if (!found) {
    throw new Error(`tar member not found in archive: ${rawName}`);
  }
  return { data: Buffer.concat(chunks), truncated };
}
