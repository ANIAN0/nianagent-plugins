import { createHash, randomUUID } from "node:crypto";
import {
  access,
  constants,
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  rename,
  unlink,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export async function saveDownload(body, target, signal, expectedSize, override = false, sha256) {
  const directory = dirname(target);
  const temp = join(directory, ".moon-" + randomUUID() + ".part");
  let file;
  let bytes = 0;
  try {
    signal?.throwIfAborted();
    if (expectedSize !== undefined && (!Number.isSafeInteger(expectedSize) || expectedSize < 0))
      throw new Error("下载文件大小无效。");
    await mkdir(directory, { recursive: true });
    file = await open(temp, "wx", 0o600);
    if (sha256 !== undefined && !/^[a-f0-9]{64}$/i.test(sha256))
      throw new Error("下载文件的 SHA-256 校验值无效。");
    const digest = sha256 && createHash("sha256");
    const count = new Transform({
      transform(chunk, _encoding, done) {
        digest?.update(chunk);
        bytes += chunk.length;
        if (expectedSize !== undefined && bytes > expectedSize)
          return done(new Error("下载内容超过预期大小。"));
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(body), count, file.createWriteStream(), { signal });
    if (expectedSize !== undefined && bytes !== expectedSize)
      throw new Error("下载内容不完整，请重试。");
    signal?.throwIfAborted();
    if (digest && digest.digest("hex") !== sha256.toLowerCase())
      throw new Error("下载内容与远程文件校验值不一致，未写入目标文件。");
    return await publishStagedFile(temp, target, signal, expectedSize, override);
  } finally {
    if (!body.locked) await body.cancel().catch(() => {});
    if (file) {
      await file.close();
      await unlink(temp).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  }
}

// For external downloaders writing to a caller-owned temporary file in the target directory.
// The caller removes the temporary path in finally, including on cancellation.
export async function publishStagedFile(temp, target, signal, expectedSize, override = false) {
  signal?.throwIfAborted();
  const file = await lstat(temp);
  if (!file.isFile() || dirname(temp) !== dirname(target) || temp === target)
    throw new Error("临时下载文件无效。");
  const bytes = file.size;
  if (expectedSize !== undefined && bytes !== expectedSize) throw new Error("下载文件大小不符。");
  signal?.throwIfAborted();
  // Linking publishes the complete file only if the destination is still absent.
  try {
    await link(temp, target);
  } catch (error) {
    if (["ENOTSUP", "EOPNOTSUPP", "EPERM", "ENOSYS", "EINVAL"].includes(error.code)) {
      // FAT and some network drives do not support hard links.
      signal?.throwIfAborted();
      try {
        await copyFile(temp, target, constants.COPYFILE_EXCL);
        return bytes;
      } catch (copyError) {
        if (copyError.code !== "EEXIST") throw copyError;
      }
    } else if (error.code !== "EEXIST") throw error;
    if (override !== true) throw new Error("目标已存在，请更换路径或明确指定 override=true。");
    if (!(await lstat(target)).isFile()) throw new Error("只能覆盖常规文件。");
    await access(target, constants.W_OK);
    signal?.throwIfAborted();
    await rename(temp, target);
  }
  return bytes;
}
