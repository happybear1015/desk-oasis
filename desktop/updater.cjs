/* 在线升级：多源容灾 + HTTP Range 断点续传 + SHA256 缓存秒装 + 零误退安全拉起安装器 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { app, shell } = require('electron');
const catalog = require('../shared/catalog.cjs');
const { getServerBase } = require('./bridge.cjs');
const { safeExternalUrl } = require('../shared/safe-url.cjs');

/* 安装包只允许来自官方服务器或 GitHub Releases（含加速镜像与 CDN 跳转） */
function isTrustedUrl(downloadUrl) {
  const serverHost = (() => { try { return new URL(getServerBase()).hostname; } catch { return ''; } })();
  return Boolean(safeExternalUrl(downloadUrl, 'download', serverHost ? [serverHost] : []));
}

async function checkUpdate() {
  const current = app.getVersion();
  const res = await fetch(`${getServerBase()}/api/oasis/update/check?version=${encodeURIComponent(current)}`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!String(res.headers.get('content-type') || '').includes('json')) throw new Error('更新服务暂不可用，请稍后再试');
  const data = await res.json();
  if (data.downloadUrl && !isTrustedUrl(data.downloadUrl)) return { ...data, needUpdate: false, forceUpdate: false, currentVersion: current };
  return { ...data, currentVersion: current };
}

let activeController = null;

function cancelDownload() {
  if (activeController) {
    activeController.abort();
    activeController = null;
  }
}

function safeUnlink(filePath) {
  try { fs.rmSync(filePath, { force: true }); } catch {}
}

function closeWriteStream(stream) {
  if (!stream) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    const timer = setTimeout(done, 1500);
    stream.once('close', () => { clearTimeout(timer); done(); });
    try { stream.destroy(); } catch { clearTimeout(timer); done(); }
  });
}

function fileSha256(filePath) {
  return new Promise((resolve) => {
    try {
      if (!fs.existsSync(filePath)) return resolve('');
      const hash = crypto.createHash('sha256');
      const rs = fs.createReadStream(filePath);
      rs.on('data', (chunk) => hash.update(chunk));
      rs.on('end', () => resolve(hash.digest('hex').toLowerCase()));
      rs.on('error', () => resolve(''));
    } catch {
      resolve('');
    }
  });
}

function cleanupStaleTempInstallers(keepSet) {
  try {
    const dir = os.tmpdir();
    for (const name of fs.readdirSync(dir)) {
      if (!/^DeskOasis-Setup-[0-9.]+.*\.(exe|dmg)(\.part)?$/i.test(name)) continue;
      const full = path.join(dir, name);
      if (keepSet.has(full)) continue;
      safeUnlink(full);
    }
  } catch {}
}

function buildCandidates(info) {
  const raw = [];
  const base = getServerBase();
  const ver = String(info.latestVersion || '').replace(/^v/i, '').trim();
  const repo = String(catalog?.brand?.repo || '').trim();
  const urlFileName = (() => {
    try { return decodeURIComponent(path.basename(new URL(info.downloadUrl).pathname)); } catch { return ''; }
  })();
  const assetName = (urlFileName && /\.(exe|dmg)$/i.test(urlFileName))
    ? urlFileName
    : (ver && process.platform === 'win32' ? `DeskOasis-Setup-${ver}.exe` : '');

  if (info.sha256 && assetName && /^DeskOasis-Setup-[0-9.]+\.exe$/i.test(assetName)) {
    raw.push(`${base}/downloads/${assetName}`);
  }
  if (info.downloadUrl) raw.push(info.downloadUrl);

  const ghDirect = /^https:\/\/github\.com\/.+\/releases\/download\//i.test(info.downloadUrl)
    ? info.downloadUrl
    : (repo && ver && assetName ? `https://github.com/${repo}/releases/download/v${ver}/${assetName}` : '');
  if (info.sha256 && ghDirect) {
    raw.push(`https://ghfast.top/${ghDirect}`);
    raw.push(`https://gh-proxy.com/${ghDirect}`);
    raw.push(ghDirect);
  }

  const seen = new Set();
  const out = [];
  for (const u of raw) {
    if (!u || seen.has(u) || !isTrustedUrl(u)) continue;
    seen.add(u);
    out.push(u);
  }
  return out;
}

async function openCandidateStream(url, resumeFrom, signal) {
  const reqCtrl = new AbortController();
  const onAbort = () => reqCtrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  let timedOut = false;
  const connectTimer = setTimeout(() => { timedOut = true; reqCtrl.abort(); }, 15000);
  try {
    const headers = resumeFrom > 0 ? { Range: `bytes=${resumeFrom}-` } : {};
    const res = await fetch(url, { redirect: 'follow', headers, signal: reqCtrl.signal });
    clearTimeout(connectTimer);
    if (res.url && !isTrustedUrl(res.url)) {
      signal?.removeEventListener('abort', onAbort);
      throw new Error('下载地址被重定向到不可信站点');
    }
    if ((res.status === 200 || res.status === 206) && res.body) {
      return {
        res,
        resumed: res.status === 206 && resumeFrom > 0,
        cleanup: () => signal?.removeEventListener('abort', onAbort)
      };
    }
    if (res.status === 416 && resumeFrom > 0) {
      signal?.removeEventListener('abort', onAbort);
      const retryCtrl = new AbortController();
      const onRetryAbort = () => retryCtrl.abort();
      signal?.addEventListener('abort', onRetryAbort, { once: true });
      const retryTimer = setTimeout(() => retryCtrl.abort(), 15000);
      try {
        const fullRes = await fetch(url, { redirect: 'follow', signal: retryCtrl.signal });
        clearTimeout(retryTimer);
        if (fullRes.ok && fullRes.body && (!fullRes.url || isTrustedUrl(fullRes.url))) {
          return { res: fullRes, resumed: false, cleanup: () => signal?.removeEventListener('abort', onRetryAbort) };
        }
      } finally {
        clearTimeout(retryTimer);
      }
    }
    signal?.removeEventListener('abort', onAbort);
    throw new Error(`服务器返回 ${res.status}`);
  } catch (err) {
    clearTimeout(connectTimer);
    signal?.removeEventListener('abort', onAbort);
    if (signal?.aborted) throw new Error('已取消下载');
    throw timedOut ? new Error('连接超时') : err;
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('已取消下载'));
    const onAbort = () => { clearTimeout(t); reject(new Error('已取消下载')); };
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function hasPerMachineInstall(installDir) {
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      ['query', 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/f', 'DeskOasis'],
      { timeout: 3000, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(false);
        const out = String(stdout || '').toLowerCase();
        const normDir = String(installDir || '').toLowerCase();
        resolve(out.includes('/allusers') || (normDir && out.includes(normDir)));
      }
    );
  });
}

async function needsAdminForInstall(installDir) {
  if (await hasPerMachineInstall(installDir)) return true;
  const probe = path.join(installDir, `.oasis-write-${process.pid}.tmp`);
  try {
    fs.writeFileSync(probe, 'ok');
    safeUnlink(probe);
    return false;
  } catch {
    safeUnlink(probe);
    return true;
  }
}

function runElevatedNsis(dest, nsisArgs) {
  return new Promise((resolve) => {
    const psCmd = [
      '$psi = New-Object System.Diagnostics.ProcessStartInfo',
      '$psi.FileName = $env:OASIS_UPD_EXE',
      '$psi.Arguments = $env:OASIS_UPD_ARGS',
      "$psi.Verb = 'runas'",
      '$psi.UseShellExecute = $true',
      'try {',
      '  $p = [System.Diagnostics.Process]::Start($psi)',
      '  if ($p) { exit 0 } else { exit 2 }',
      '} catch [System.ComponentModel.Win32Exception] {',
      '  if ($_.Exception.NativeErrorCode -eq 1223) { exit 74 }',
      '  exit 3',
      '} catch { exit 4 }'
    ].join('; ');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psCmd],
      {
        env: { ...process.env, OASIS_UPD_EXE: dest, OASIS_UPD_ARGS: nsisArgs },
        windowsHide: true,
        timeout: 120000
      },
      (err) => {
        if (!err) return resolve({ ok: true });
        const code = typeof err.code === 'number' ? err.code : -1;
        if (code === 74) return resolve({ ok: false, canceled: true });
        resolve({ ok: false, canceled: false, code });
      }
    );
  });
}

function spawnDirectNsis(dest, installDir) {
  return new Promise((resolve) => {
    try {
      /* windowsVerbatimArguments: true 确保 NSIS /D= 参数末尾不带引号，兼容含空格与中文目录 */
      const child = spawn(
        dest,
        ['--updated', '--force-run', '/S', `/D=${installDir}`],
        { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }
      );
      let done = false;
      child.once('spawn', () => {
        if (done) return;
        done = true;
        child.unref();
        resolve({ ok: true });
      });
      child.once('error', () => {
        if (done) return;
        done = true;
        resolve({ ok: false });
      });
    } catch {
      resolve({ ok: false });
    }
  });
}

async function launchWindowsInstaller(dest, { onBeforeExit } = {}) {
  /* 开发环境（electron.exe）直接打开安装向导，绝不拿 /D= 覆盖 node_modules\electron */
  if (!app.isPackaged) {
    const openErr = await shell.openPath(dest);
    if (openErr) throw new Error('无法打开安装包');
    return;
  }

  const installDir = path.dirname(process.execPath);
  const nsisArgs = `--updated --force-run /S /D=${installDir}`;
  const requireAdmin = await needsAdminForInstall(installDir);

  if (requireAdmin) {
    /* 先在主程序存活时请求 UAC 授权并确认安装器已启动；用户点“否”时绝不自杀退出软件 */
    const elevated = await runElevatedNsis(dest, nsisArgs);
    if (elevated.ok) {
      try { onBeforeExit?.(); } catch {}
      setTimeout(() => app.exit(0), 120);
      return;
    }
    if (elevated.canceled) {
      throw new Error('已取消管理员授权，未退出软件；再点更新可直接安装');
    }
    /* 提权通道被安全软件拦截时回退打开图形安装向导（由向导接管覆盖与重启，不提前退出主程序） */
    const openErr = await shell.openPath(dest);
    if (!openErr) return;
    throw new Error('安装程序被安全软件拦截，请稍后重试');
  }

  const direct = await spawnDirectNsis(dest, installDir);
  if (direct.ok) {
    try { onBeforeExit?.(); } catch {}
    setTimeout(() => app.exit(0), 120);
    return;
  }

  const openErr = await shell.openPath(dest);
  if (!openErr) return;
  throw new Error('无法启动安装程序，请检查安全软件拦截');
}

async function downloadAndInstall(info, onProgress, { silent = false, onBeforeExit = null } = {}) {
  if (!info?.downloadUrl || !isTrustedUrl(info.downloadUrl)) throw new Error('更新地址无效');
  const expectedSha = String(info.sha256 || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expectedSha)) throw new Error('安装包校验信息缺失');

  cancelDownload();
  const controller = new AbortController();
  activeController = controller;

  const rawExt = (() => {
    try { return path.extname(new URL(info.downloadUrl).pathname) || (process.platform === 'darwin' ? '.dmg' : '.exe'); } catch { return process.platform === 'darwin' ? '.dmg' : '.exe'; }
  })();
  const verTag = String(info.latestVersion || Date.now()).replace(/[^0-9a-zA-Z._-]/g, '');
  const dest = path.join(os.tmpdir(), `DeskOasis-Setup-${verTag}${rawExt}`);
  const partPath = `${dest}.part`;

  cleanupStaleTempInstallers(new Set([dest, partPath]));

  try {
    /* 1. 若本地临时目录已有校验通过的同版本完整安装包，直接秒级拉起安装，免去重复下载 129MB */
    if (fs.existsSync(dest)) {
      const cachedSha = await fileSha256(dest);
      if (cachedSha === expectedSha) {
        const sz = (() => { try { return fs.statSync(dest).size; } catch { return Number(info.size) || 0; } })();
        onProgress?.({ received: sz, total: sz, pct: 100 });
      } else {
        safeUnlink(dest);
      }
    }

    /* 2. 流式断点续传下载（支持最多 6 次弱网断流自动续传与多线路无缝切换） */
    if (!fs.existsSync(dest)) {
      const candidates = buildCandidates(info);
      if (!candidates.length) throw new Error('无可用更新线路');

      const maxAttempts = Math.max(5, candidates.length * 2);
      let downloadedOk = false;
      let lastErr = null;

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (controller.signal.aborted) throw new Error('已取消下载');
        const url = candidates[attempt % candidates.length];
        let existing = 0;
        try {
          if (fs.existsSync(partPath)) {
            existing = fs.statSync(partPath).size;
            if (info.size && existing >= Number(info.size)) {
              const partSha = await fileSha256(partPath);
              if (partSha === expectedSha) {
                downloadedOk = true;
                break;
              }
              await closeWriteStream(null);
              safeUnlink(partPath);
              existing = 0;
            }
          }
        } catch {
          existing = 0;
        }

        let file = null;
        let cleanup = null;
        try {
          const dl = await openCandidateStream(url, existing, controller.signal);
          cleanup = dl.cleanup;
          const res = dl.res;
          const baseOffset = dl.resumed ? existing : 0;
          const contentLen = Number(res.headers.get('content-length') || 0);
          const total = contentLen > 0 ? (baseOffset + contentLen) : (Number(info.size) || 0);

          file = fs.createWriteStream(partPath, { flags: dl.resumed ? 'a' : 'w' });
          let streamErr = null;
          file.on('error', (e) => { streamErr = e; });

          let received = baseOffset;
          if (received > 0 && total > 0) {
            onProgress?.({ received, total, pct: Math.min(99, Math.round((received / total) * 100)) });
          }

          const reader = res.body.getReader();
          while (true) {
            if (controller.signal.aborted) throw new Error('已取消下载');
            if (streamErr) throw streamErr;
            let chunkTimeout;
            const { done, value } = await Promise.race([
              reader.read(),
              new Promise((_, reject) => { chunkTimeout = setTimeout(() => reject(new Error('下载流超时')), 25000); })
            ]).finally(() => clearTimeout(chunkTimeout));
            if (done) break;
            const chunk = Buffer.from(value);
            if (!file.write(chunk)) {
              await new Promise((resolve, reject) => {
                file.once('drain', resolve);
                file.once('error', reject);
              });
            }
            received += chunk.length;
            onProgress?.({ received, total, pct: total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0 });
          }

          await new Promise((resolve, reject) => {
            file.once('finish', resolve);
            file.once('error', reject);
            file.end();
          });
          await closeWriteStream(file);
          file = null;
          if (cleanup) { cleanup(); cleanup = null; }

          if (total > 0 && received < total) {
            throw new Error('下载连接中断，正在断点续传');
          }
          downloadedOk = true;
          break;
        } catch (err) {
          await closeWriteStream(file);
          if (cleanup) { try { cleanup(); } catch {} }
          if (controller.signal.aborted) throw new Error('已取消下载');
          lastErr = err;
          if (attempt + 1 < maxAttempts) {
            await sleep(Math.min(3000, 700 * (attempt + 1)), controller.signal);
          }
        }
      }

      if (!downloadedOk) {
        throw new Error(lastErr?.message || '网络不稳定，已保存下载进度，点重试可继续');
      }

      const actualSha = await fileSha256(partPath);
      if (actualSha !== expectedSha) {
        safeUnlink(partPath);
        throw new Error('安装包校验失败，请重试');
      }

      safeUnlink(dest);
      try {
        fs.renameSync(partPath, dest);
      } catch {
        fs.copyFileSync(partPath, dest);
        safeUnlink(partPath);
      }
      const finalSize = (() => { try { return fs.statSync(dest).size; } catch { return Number(info.size) || 0; } })();
      onProgress?.({ received: finalSize, total: finalSize, pct: 100 });
    }

    /* 3. 按平台安全拉起安装程序 */
    if (process.platform === 'win32') {
      await launchWindowsInstaller(dest, { silent, onBeforeExit });
    } else if (process.platform === 'darwin') {
      const openErr = await shell.openPath(dest);
      if (openErr) throw new Error('无法打开安装包');
      try { onBeforeExit?.(); } catch {}
      setTimeout(() => app.quit(), 800);
    } else {
      const args = silent ? ['/S'] : [];
      const child = spawn(dest, args, { detached: true, stdio: 'ignore' });
      await new Promise((resolve, reject) => {
        child.once('spawn', () => { child.unref(); resolve(); });
        child.once('error', reject);
      });
      try { onBeforeExit?.(); } catch {}
      setTimeout(() => app.quit(), 600);
    }
    return dest;
  } finally {
    if (activeController === controller) activeController = null;
  }
}

module.exports = { checkUpdate, downloadAndInstall, cancelDownload };
