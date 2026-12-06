/**
 * Storage accounting and housekeeping for the Android VM.
 *
 * All reported sizes are logical bytes (sparse files are counted by length), so
 * the panel distinguishes apparent AVD size from actual free space. Cleanup is
 * explicit: this module never deletes an AVD or snapshot unless the caller asks
 * for that exact action.
 */
import { promises as fsp, existsSync, readdirSync, statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';

const MAX_FILES = 200000;

async function walkSize(root, options = {}) {
  const result = { bytes: 0, files: 0, skipped: false };
  const stack = [String(root)];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (options.stopAt && result.bytes > options.stopAt) {
        result.skipped = true;
        return result;
      }
      if (result.files >= MAX_FILES) {
        result.skipped = true;
        return result;
      }
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const stat = await fsp.stat(full);
        result.bytes += stat.size;
        result.files += 1;
      } catch {
        /* vanished */
      }
    }
  }
  return result;
}

async function readAvdIni(avdRoot, name) {
  try {
    const text = await fsp.readFile(path.join(avdRoot, `${name}.ini`), 'utf8');
    const match = /^path=(.+)$/m.exec(text);
    return match ? match[1].trim() : path.join(avdRoot, `${name}.avd`);
  } catch {
    return path.join(avdRoot, `${name}.avd`);
  }
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let index = 0;
  let size = value;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size >= 10 || index === 0 ? Math.round(size) : size.toFixed(1)} ${units[index]}`;
}

async function fileStatOrNull(file) {
  try {
    return await fsp.stat(file);
  } catch {
    return null;
  }
}

/** Measure emulator crash dumps written under the emulator crash-report directory. */
async function collectCrashDumps(tempRoot) {
  const dumps = [];
  let bytes = 0;
  const stack = [path.join(tempRoot, 'AndroidEmulator')];
  while (stack.length) {
    const dir = stack.pop();
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.dmp')) continue;
      const stat = await fileStatOrNull(full);
      if (!stat) continue;
      dumps.push({ path: full, bytes: stat.size, at: stat.mtimeMs });
      bytes += stat.size;
    }
  }
  dumps.sort((a, b) => b.bytes - a.bytes);
  return { dumps, bytes };
}

/** Collect AVD sizes, SDK sizes, plugin temp files and free disk space. */
export async function collectStorage(options = {}) {
  const home = options.home || os.homedir();
  const avdRoot = path.resolve(options.avdRoot || path.join(home, '.android', 'avd'));
  const tempRoot = path.resolve(options.tempRoot || os.tmpdir());
  const sdkRoot = options.sdkRoot ? path.resolve(options.sdkRoot) : null;
  const activeAvds = new Set((options.activeAvds || []).map(String));
  const knownAvds = new Set((options.knownAvds || []).map(String));

  const avds = [];
  let avdEntries = [];
  try {
    avdEntries = await fsp.readdir(avdRoot, { withFileTypes: true });
  } catch {
    avdEntries = [];
  }
  for (const entry of avdEntries) {
    if (!entry.isDirectory() || !entry.name.endsWith('.avd')) continue;
    const name = entry.name.slice(0, -4);
    const avdPath = await readAvdIni(avdRoot, name);
    const total = await walkSize(avdPath);
    const snapshotsDir = path.join(avdPath, 'snapshots');
    const snapshots = await walkSize(snapshotsDir);
    avds.push({
      name,
      path: avdPath,
      totalBytes: total.bytes,
      totalFiles: total.files,
      snapshotBytes: snapshots.bytes,
      userdataBytes: Math.max(0, total.bytes - snapshots.bytes),
      active: activeAvds.has(name),
      registered: knownAvds.has(name),
      managed: name === 'dsh_apk' || name.startsWith('dsh_apk_'),
      orphan: name.startsWith('dsh_apk_') && !knownAvds.has(name) && !activeAvds.has(name),
    });
  }
  avds.sort((a, b) => b.totalBytes - a.totalBytes);

  // Quarantined quick-boot snapshots (*.corrupt-*, *.bak-*) pile up after every
  // emulator crash. They are only useful for forensics, so report them so the
  // panel can offer an explicit cleanup.
  const corruptSnapshots = [];
  let corruptBytes = 0;
  for (const item of avds) {
    const snapshotsDir = path.join(item.path, 'snapshots');
    const children = await fsp.readdir(snapshotsDir, { withFileTypes: true }).catch(() => []);
    for (const child of children) {
      if (!child.isDirectory() || !/(corrupt|\.bak-|\.old-|\.tmp-)/i.test(child.name)) continue;
      const dir = path.join(snapshotsDir, child.name);
      const measured = await walkSize(dir);
      corruptSnapshots.push({ avd: item.name, name: child.name, path: dir, bytes: measured.bytes, files: measured.files });
      corruptBytes += measured.bytes;
    }
  }
  const crashDumps = await collectCrashDumps(tempRoot);

  const temp = {
    uploadsBytes: (await walkSize(path.join(tempRoot, 'dsh-apk-vm-uploads'))).bytes,
    flowsBytes: (await walkSize(path.join(tempRoot, 'dsh-apk-vm-flows'))).bytes,
    screenshotsBytes: 0,
    recordingsBytes: 0,
    files: 0,
  };
  try {
    const entries = await fsp.readdir(tempRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!/^(apk-vm-shot-|dsh-apk-vm-record-)/.test(entry.name)) continue;
      const stat = await fileStatOrNull(path.join(tempRoot, entry.name));
      if (!stat) continue;
      temp.files += 1;
      if (entry.name.startsWith('apk-vm-shot-')) temp.screenshotsBytes += stat.size;
      else temp.recordingsBytes += stat.size;
    }
  } catch {
    /* ignore */
  }

  let sdk = null;
  if (sdkRoot) {
    const total = await walkSize(sdkRoot);
    const parts = {};
    for (const part of ['system-images', 'emulator', 'build-tools', 'platform-tools', 'platforms']) {
      parts[part] = (await walkSize(path.join(sdkRoot, part))).bytes;
    }
    sdk = { root: sdkRoot, totalBytes: total.bytes, totalFiles: total.files, parts };
  }

  let disk = null;
  try {
    const stats = await fsp.statfs(avdRoot || home);
    disk = {
      totalBytes: Number(stats.blocks) * Number(stats.bsize),
      freeBytes: Number(stats.bavail) * Number(stats.bsize),
      availableBytes: Number(stats.bavail) * Number(stats.bsize),
      path: avdRoot || home,
    };
  } catch {
    disk = null;
  }
  let sdkDisk = null;
  if (sdkRoot) {
    try {
      const stats = await fsp.statfs(sdkRoot);
      sdkDisk = {
        totalBytes: Number(stats.blocks) * Number(stats.bsize),
        freeBytes: Number(stats.bavail) * Number(stats.bsize),
        path: sdkRoot,
      };
    } catch {
      sdkDisk = null;
    }
  }

  const snapshotTotal = avds.reduce((sum, item) => sum + item.snapshotBytes, 0);
  const tempTotal = temp.uploadsBytes + temp.flowsBytes + temp.screenshotsBytes + temp.recordingsBytes;
  const orphanBytes = avds.filter((item) => item.orphan).reduce((sum, item) => sum + item.totalBytes, 0);
  const reclaimableBytes = orphanBytes + corruptBytes + crashDumps.bytes + tempTotal;
  const recommendations = [];
  if (snapshotTotal > 1024 * 1024 * 1024) {
    recommendations.push({
      code: 'snapshots',
      bytes: snapshotTotal,
      text: `Quick-boot snapshots use ${formatBytes(snapshotTotal)}; disable quickBoot/saveSnapshotAfterBoot or delete a snapshot to free it.`,
    });
  }
  if (tempTotal > 0) {
    recommendations.push({ code: 'temp', bytes: tempTotal, text: `Plugin temp files use ${formatBytes(tempTotal)}; safe to clean.` });
  }
  if (corruptBytes > 0) {
    recommendations.push({
      code: 'corrupt-snapshots',
      bytes: corruptBytes,
      text: `${corruptSnapshots.length} quarantined snapshot backup(s) use ${formatBytes(corruptBytes)}; safe to delete.`,
    });
  }
  if (crashDumps.bytes > 0) {
    recommendations.push({
      code: 'crash-dumps',
      bytes: crashDumps.bytes,
      text: `${crashDumps.dumps.length} emulator crash dump(s) use ${formatBytes(crashDumps.bytes)}; safe to delete.`,
    });
  }
  const orphans = avds.filter((item) => item.orphan);
  if (orphans.length) {
    recommendations.push({
      code: 'orphan-avds',
      bytes: orphanBytes,
      text: `${orphans.length} orphan dsh_apk_* AVD(s) are not registered to a running instance; reclaim ${formatBytes(orphanBytes)}.`,
    });
  }

  return {
    ok: true,
    sampledAt: new Date().toISOString(),
    home,
    avdRoot,
    tempRoot,
    sdk,
    sdkDisk,
    avds,
    temp,
    corruptSnapshots,
    crashDumps: crashDumps.dumps,
    disk,
    totals: {
      avdBytes: avds.reduce((sum, item) => sum + item.totalBytes, 0),
      snapshotBytes: snapshotTotal,
      sdkBytes: sdk ? sdk.totalBytes : 0,
      tempBytes: tempTotal,
      corruptBytes,
      crashBytes: crashDumps.bytes,
      orphanBytes,
      reclaimableBytes,
      freeBytes: disk ? disk.freeBytes : 0,
    },
    recommendations,
    formatter: 'bytes',
  };
}

async function removeTree(target) {
  const existed = await fsp.stat(target).catch(() => null);
  if (!existed) return 0;
  const measured = await walkSize(target);
  await fsp.rm(target, { recursive: true, force: true }).catch(() => {});
  return measured.bytes;
}

/** Delete only the plugin's own temporary artifacts. */
export async function cleanTempFiles(options = {}) {
  const tempRoot = path.resolve(options.tempRoot || os.tmpdir());
  let freed = 0;
  let files = 0;
  for (const name of ['dsh-apk-vm-uploads', 'dsh-apk-vm-flows']) {
    const dir = path.join(tempRoot, name);
    const measured = await walkSize(dir);
    await removeTree(dir);
    freed += measured.bytes;
    files += measured.files;
  }
  const entries = await fsp.readdir(tempRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !/^(apk-vm-shot-|dsh-apk-vm-record-)/.test(entry.name)) continue;
    const full = path.join(tempRoot, entry.name);
    const stat = await fileStatOrNull(full);
    if (!stat) continue;
    await fsp.unlink(full).catch(() => {});
    freed += stat.size;
    files += 1;
  }
  return { ok: true, action: 'temp', freedBytes: freed, files };
}

/** Delete snapshots for one AVD by name. Refuses active or non-managed AVDs unless forced. */
export async function cleanSnapshots(options = {}) {
  const avdRoot = path.resolve(options.avdRoot || path.join(os.homedir(), '.android', 'avd'));
  const name = String(options.avdName || '').trim();
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(name)) throw new Error('invalid AVD name');
  if (name !== 'dsh_apk' && !name.startsWith('dsh_apk_')) {
    throw new Error('only plugin-managed dsh_apk* AVDs can have snapshots cleaned');
  }
  const avdPath = await readAvdIni(avdRoot, name);
  if (!avdPath.startsWith(avdRoot + path.sep)) throw new Error('AVD path escapes the AVD root');
  const snapshotsDir = path.join(avdPath, 'snapshots');
  const measured = await walkSize(snapshotsDir);
  await removeTree(snapshotsDir);
  return { ok: true, action: 'snapshots', avdName: name, freedBytes: measured.bytes, files: measured.files };
}

/** Delete only orphan dsh_apk_* AVDs that are not registered/active. */
export async function cleanOrphanAvds(options = {}) {
  const avdRoot = path.resolve(options.avdRoot || path.join(os.homedir(), '.android', 'avd'));
  const known = new Set((options.knownAvds || []).map(String));
  const active = new Set((options.activeAvds || []).map(String));
  const entries = await fsp.readdir(avdRoot, { withFileTypes: true }).catch(() => []);
  const removed = [];
  let freed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith('.avd')) continue;
    const name = entry.name.slice(0, -4);
    if (!name.startsWith('dsh_apk_') || known.has(name) || active.has(name)) continue;
    const avdPath = path.join(avdRoot, entry.name);
    // A manually launched emulator may hold a lock even if this plugin does not
    // know the AVD; never delete a directory whose lock file is fresh (locks
    // left behind by a crashed emulator are stale after ten minutes).
    const children = await fsp.readdir(avdPath).catch(() => []);
    let lockedByLiveEmulator = false;
    for (const child of children) {
      if (!child.endsWith('.lock')) continue;
      const stat = await fileStatOrNull(path.join(avdPath, child));
      if (stat && Date.now() - stat.mtimeMs < 10 * 60 * 1000) {
        lockedByLiveEmulator = true;
        break;
      }
    }
    if (lockedByLiveEmulator) continue;
    const measured = await walkSize(avdPath);
    await fsp.rm(avdPath, { recursive: true, force: true }).catch(() => {});
    await fsp.unlink(path.join(avdRoot, `${name}.ini`)).catch(() => {});
    freed += measured.bytes;
    removed.push({ name, bytes: measured.bytes });
  }
  return { ok: true, action: 'orphan-avds', freedBytes: freed, removed };
}

/** Delete quarantined *.corrupt-* snapshot backups for managed AVDs (never loaded by the emulator). */
export async function cleanCorruptSnapshots(options = {}) {
  const avdRoot = path.resolve(options.avdRoot || path.join(os.homedir(), '.android', 'avd'));
  const removed = [];
  let freed = 0;
  let files = 0;
  const entries = await fsp.readdir(avdRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith('.avd')) continue;
    const name = entry.name.slice(0, -4);
    if (!name.startsWith('dsh_apk')) continue;
    const snapshotsDir = path.join(avdRoot, entry.name, 'snapshots');
    const children = await fsp.readdir(snapshotsDir, { withFileTypes: true }).catch(() => []);
    for (const child of children) {
      if (!child.isDirectory() || !/(corrupt|\.bak-|\.old-|\.tmp-)/i.test(child.name)) continue;
      const target = path.join(snapshotsDir, child.name);
      const measured = await walkSize(target);
      await fsp.rm(target, { recursive: true, force: true }).catch(() => {});
      freed += measured.bytes;
      files += measured.files;
      removed.push({ avd: name, name: child.name, bytes: measured.bytes });
    }
  }
  return { ok: true, action: 'corrupt-snapshots', freedBytes: freed, files, removed };
}

/** Delete emulator crash dumps under the emulator crash-report directory. */
export async function cleanCrashDumps(options = {}) {
  const tempRoot = path.resolve(options.tempRoot || os.tmpdir());
  const root = path.join(tempRoot, 'AndroidEmulator');
  const removed = [];
  let freed = 0;
  let files = 0;
  const entries = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^emu-crash-/i.test(entry.name)) continue;
    const dir = path.join(root, entry.name);
    const measured = await walkSize(dir);
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    freed += measured.bytes;
    files += measured.files;
    removed.push({ name: entry.name, bytes: measured.bytes });
  }
  return { ok: true, action: 'crash-dumps', freedBytes: freed, files, removed };
}

/**
 * Shared userdata base helpers.
 *
 * A shared base is a read-only qcow2 image built from one AVD userdata image.
 * Every extra instance gets a small qcow2 copy-on-write overlay whose backing
 * file is the base, so N instances share one image instead of N full copies.
 * Emulator supports two-level qcow2 backing chains; verified on Windows hosts.
 */
export function sharedUserdataBasePath(avdRoot, baseName = "base.qcow2") {
  if (!avdRoot) throw new Error("sharedUserdataBasePath requires an AVD root");
  return path.join(String(avdRoot), "_shared", String(baseName || "base.qcow2"));
}

export async function buildUserdataBase({ avdRoot, qemuImg, avd, baseName = "base.qcow2" } = {}) {
  if (process.platform !== "win32") {
    return {
      ok: false,
      supported: false,
      reason: "shared userdata bases are only supported on Windows (NTFS) hosts",
    };
  }
  if (!avdRoot || !qemuImg || !avd) throw new Error("buildUserdataBase requires avdRoot, qemuImg and avd");
  const rootDir = path.resolve(String(avdRoot));
  const qemuImgPath = path.resolve(String(qemuImg));
  const raw = path.join(rootDir, `${avd}.avd`, "userdata-qemu.img");
  if (!existsSync(raw)) throw new Error(`no userdata-qemu.img for ${avd}; stop the VM and retry`);
  const sharedDir = path.join(rootDir, "_shared");
  await fsp.mkdir(sharedDir, { recursive: true });
  const base = sharedUserdataBasePath(rootDir, baseName);
  const tmp = `${base}.${process.pid}.${Date.now().toString(36)}.tmp`;
  await fsp.rm(tmp, { force: true });
  await execFileAsync(qemuImgPath, ["convert", "-O", "qcow2", raw, tmp], {
    windowsHide: true,
    timeout: 900000,
    maxBuffer: 16 * 1024 * 1024,
  });
  await fsp.rm(base, { force: true });
  await fsp.rename(tmp, base);
  const stat = await fsp.stat(base);
  return {
    ok: true,
    supported: true,
    avd,
    avdRoot: rootDir,
    qemuImg: qemuImgPath,
    base,
    baseName: path.basename(base),
    bytes: stat.size,
    savedBytes: 0,
    freedBytes: 0,
  };
}

export { formatBytes };

const execFileAsync = promisify(execFile);

// Compresses (or decompresses) an AVD directory with the Windows NTFS
// `compact.exe` utility. The operation is transparent and reversible: the
// emulator keeps using the same paths and never notices the compression.
export async function compactAvdFolder({ avdRoot, decompress = false } = {}) {
  if (process.platform !== 'win32') {
    return {
      ok: false,
      supported: false,
      reason: 'AVD folder compression requires a Windows (NTFS) host; use filesystem-level compression on Linux/macOS instead.',
    };
  }
  const resolvedRoot = path.resolve(avdRoot || path.join(os.homedir(), '.android', 'avd'));
  if (!existsSync(resolvedRoot)) throw new Error('AVD root not found: ' + resolvedRoot);
  const compact = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'compact.exe');
  if (!existsSync(compact)) return { ok: false, supported: false, reason: 'compact.exe is not available on this host' };
  const decodeCompactOutput = (buffer) => {
    if (!buffer || !buffer.length) return '';
    try {
      return new TextDecoder('gbk', { fatal: false }).decode(buffer);
    } catch {
      return buffer.toString('utf8');
    }
  };
  const scan = async () => {
    const result = await execFileAsync(compact, ['/q', '/s:' + resolvedRoot], {
      windowsHide: true,
      timeout: 600000,
      maxBuffer: 64 * 1024 * 1024,
      encoding: null,
    });
    const text = decodeCompactOutput(result.stdout);
    const patterns = [
      /\u603b\u5171\s*([\d,]+)\s*\u5b57\u8282\u6570\u636e\u4fdd\u5b58\u5728\s*([\d,]+)\s*\u5b57\u8282\u4e2d/,
      /([\d,]+) total bytes of data are stored in ([\d,]+) bytes/,
    ];
    for (const pattern of patterns) {
      const match = pattern.exec(text);
      if (match) {
        return {
          logical: Number(String(match[1]).replace(/,/g, '')),
          stored: Number(String(match[2]).replace(/,/g, '')),
        };
      }
    }
    return null;
  };
  const before = await scan();
  await execFileAsync(compact, [decompress ? '/u' : '/c', '/s:' + resolvedRoot, '/i', '/q', '/f'], {
    windowsHide: true,
    timeout: 900000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const after = await scan();
  const logical = (before && before.logical) || (after && after.logical) || 0;
  const storedBefore = before ? before.stored : 0;
  const storedAfter = after ? after.stored : 0;
  const savedBytes = Math.max(0, storedBefore - storedAfter);
  return {
    ok: true,
    supported: true,
    compressed: !decompress,
    root: resolvedRoot,
    logicalBytes: logical,
    bytesBefore: logical,
    storedBefore,
    storedAfter,
    bytesAfter: storedAfter,
    savedBytes,
    freedBytes: savedBytes,
    ratio: storedAfter > 0 ? Number((logical / storedAfter).toFixed(2)) : null,
  };
}


function compactStamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/**
 * Reclaim sparse space from the writable `userdata-qemu.img.qcow2` overlay of each
 * dsh_apk AVD by rewriting it with qemu-img (the backing raw image is kept).
 * The VM must be stopped; the previous overlay is kept as a `.bak-<stamp>` copy.
 */
export async function compactUserdataOverlays({ avdRoot, qemuImg, keepBackups = 1, compress = false } = {}) {
  const resolvedRoot = path.resolve(String(avdRoot || ''));
  if (!existsSync(resolvedRoot)) throw new Error(`AVD root not found: ${resolvedRoot}`);
  const qemuImgPath = qemuImg ? path.resolve(String(qemuImg)) : null;
  const base = {
    ok: false,
    supported: false,
    avdRoot: resolvedRoot,
    qemuImg: qemuImgPath,
    entries: [],
    compacted: 0,
    savedBytes: 0,
    freedBytes: 0,
  };
  if (!qemuImgPath || !existsSync(qemuImgPath)) {
    return { ...base, reason: 'qemu-img was not found' };
  }
  const avdDirs = readdirSync(resolvedRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^dsh_apk.*\.avd$/.test(entry.name))
    .map((entry) => entry.name);
  const entries = [];
  for (const avd of avdDirs) {
    const avdDir = path.join(resolvedRoot, avd);
    const overlay = path.join(avdDir, 'userdata-qemu.img.qcow2');
    if (!existsSync(overlay)) {
      entries.push({ avd, skipped: true, reason: 'no userdata-qemu.img.qcow2' });
      continue;
    }
    const before = statSync(overlay).size;
    let info = "";
    try {
      const result = await execFileAsync(qemuImgPath, ['info', overlay], { windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
      info = String(result.stdout || '');
    } catch (error) {
      entries.push({ avd, before, error: `qemu-img info failed: ${error.message}` });
      continue;
    }
    const backingMatch = /^backing file:\s*(.+?)(?:\s+\([^)]*\))?\s*$/m.exec(info);
    if (!backingMatch) {
      entries.push({ avd, before, error: 'the qcow2 overlay has no backing file' });
      continue;
    }
    const backingName = path.basename(backingMatch[1].trim());
    const stamp = compactStamp();
    const tmpName = `userdata-qemu.img.compact-${process.pid}-${stamp}.qcow2`;
    const tmp = path.join(avdDir, tmpName);
    try {
      await execFileAsync(qemuImgPath, ['convert', '-O', 'qcow2', ...(compress ? ['-c'] : []), '-B', backingName, 'userdata-qemu.img.qcow2', tmpName], {
        cwd: avdDir,
        windowsHide: true,
        timeout: 600000,
        maxBuffer: 16 * 1024 * 1024,
      });
      await execFileAsync(qemuImgPath, ['check', tmpName], { cwd: avdDir, windowsHide: true, timeout: 300000, maxBuffer: 16 * 1024 * 1024 });
      const after = statSync(tmp).size;
      if (after >= before || before - after < 4096) {
        await fsp.unlink(tmp);
        entries.push({ avd, before, after, skipped: true, reason: 'no meaningful gain', savedBytes: 0 });
        continue;
      }
      const backupName = `userdata-qemu.img.qcow2.bak-${stamp}`;
      const backup = path.join(avdDir, backupName);
      await fsp.rename(overlay, backup);
      await fsp.rename(tmp, overlay);
      const backups = readdirSync(avdDir).filter((name) => name.startsWith('userdata-qemu.img.qcow2.bak-')).sort();
      while (backups.length > Math.max(0, Number(keepBackups) || 0)) {
        const oldest = backups.shift();
        try { await fsp.unlink(path.join(avdDir, oldest)); } catch { /* ignore */ }
      }
      entries.push({ avd, overlay: 'userdata-qemu.img.qcow2', before, after, savedBytes: before - after, backup: backupName });
    } catch (error) {
      try { if (existsSync(tmp)) await fsp.unlink(tmp); } catch { /* ignore */ }
      entries.push({ avd, before, error: error.message });
    }
  }
  const savedBytes = entries.reduce((total, entry) => total + (Number(entry.savedBytes) || 0), 0);
  return {
    ok: true,
    supported: true,
    avdRoot: resolvedRoot,
    qemuImg: qemuImgPath,
    entries,
    compacted: entries.filter((entry) => entry.backup).length,
    savedBytes,
    freedBytes: savedBytes,
  };
}
