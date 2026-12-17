// index.js — @local/dsh-fs-read-guard: the read fence bound to the real DSH packages.
// The logic lives in fence.js (testable with a fake base); this file only supplies the
// two shared utilities the fence reuses rather than re-creates (ADR-0128 §3):
//   SandboxedFileSystem — the backend the fence extends (its six mutations are untouched)
//   FsError               — the typed error the refusal carries (FS_PERMISSION_DENIED)
// Each is a peerDependency in package.json: dsh resolves them for a linked plugin
// from the running installation.
import { SandboxedFileSystem } from '@deepseek-ai/dsh-fs-sandbox';
import { FsError } from '@deepseek-ai/dsh-fs';
import { createFence } from './fence.js';

/** `ReadFencedFileSystem`: registers as `ctx.fs` in place of the base fs-sandbox row. */
export const ReadFencedFileSystem = createFence({ SandboxedFileSystem, FsError });

export default ReadFencedFileSystem;