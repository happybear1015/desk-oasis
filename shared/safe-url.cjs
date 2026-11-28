/* 外链安全白名单（CJS 版，供 Electron 主进程使用），规则与 src/shared/safe-url.js 保持一致。 */

const HOST_RULES = {
  payment: [
    /^([a-z0-9-]+\.)*alipay\.com$/i,
    /^([a-z0-9-]+\.)*alipaydev\.com$/i
  ],
  download: [
    /^([a-z0-9-]+\.)*github\.com$/i,
    /^([a-z0-9-]+\.)*githubusercontent\.com$/i,
    /^ghfast\.top$/i,
    /^gh-proxy\.com$/i
  ]
};

function safeExternalUrl(value, kind = 'payment', extraHosts = []) {
  try {
    const url = new URL(String(value || '').trim());
    if (url.protocol !== 'https:') return '';
    const host = url.hostname;
    const rules = HOST_RULES[kind] || HOST_RULES.payment;
    const extra = extraHosts.some((h) => String(h).toLowerCase() === host.toLowerCase());
    if (extra || rules.some((re) => re.test(host))) return url.href;
    return '';
  } catch {
    return '';
  }
}

module.exports = { safeExternalUrl };
