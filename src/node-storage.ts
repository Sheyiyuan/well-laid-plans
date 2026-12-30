import { constants, mkdirSync, promises as fs, realpathSync } from "node:fs";
import path from "node:path";
import { assertValidStorageKey, type AttachmentStore } from "./core/storage.js";
import { SlateError } from "./core/types.js";

function unsafePath(): never {
  throw new SlateError("Unsafe attachment storage path", 400);
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === "ENOENT";
}

export function createLocalAttachmentStore(uploadDir: string): AttachmentStore {
  mkdirSync(uploadDir, { recursive: true });
  const root = realpathSync(uploadDir);

  function assertInside(target: string): void {
    const rel = path.relative(root, target);
    if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
      unsafePath();
    }
  }

  async function checkRoot(): Promise<void> {
    const stat = await fs.lstat(root);
    if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(root) !== root) {
      unsafePath();
    }
  }

  async function resolveTarget(key: string, create: boolean): Promise<string> {
    assertValidStorageKey(key);
    const target = path.resolve(root, key);
    assertInside(target);
    await checkRoot();

    // Create only one level at a time, after verifying its parent.
    let dir = root;
    for (const segment of key.split("/").slice(0, -1)) {
      dir = path.join(dir, segment);
      if (create) {
        try {
          await fs.mkdir(dir, { mode: 0o700 });
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        }
      }
      const stat = await fs.lstat(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) unsafePath();
      assertInside(await fs.realpath(dir));
    }
    try {
      const stat = await fs.lstat(target);
      if (stat.isSymbolicLink() || !stat.isFile()) unsafePath();
      assertInside(await fs.realpath(target));
    } catch (err) {
      if (!create || !isMissing(err)) throw err;
    }
    return target;
  }

  return {
    driver: "local",
    async put(key, data) {
      const target = await resolveTarget(key, true);
      const temp = path.join(path.dirname(target), `.${crypto.randomUUID()}.tmp`);
      const handle = await fs.open(temp, "wx", 0o600);
      try {
        try {
          await handle.writeFile(data);
        } finally {
          await handle.close();
        }
        await fs.rename(temp, target);
      } catch (err) {
        await fs.unlink(temp).catch(() => {});
        throw err;
      }
    },
    async get(key) {
      try {
        const target = await resolveTarget(key, false);
        const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          if (!(await handle.stat()).isFile()) unsafePath();
          const bytes = await handle.readFile();
          return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        } finally {
          await handle.close();
        }
      } catch (err) {
        if (isMissing(err)) return null;
        throw err;
      }
    },
    async delete(key) {
      try {
        await fs.unlink(await resolveTarget(key, false));
      } catch (err) {
        if (!isMissing(err)) throw err;
      }
    },
    async checkConnection() {
      await checkRoot();
      await fs.access(root, constants.W_OK | constants.R_OK);
    },
  };
}
