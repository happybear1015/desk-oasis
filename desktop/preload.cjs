const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, data) => fn(data));

/* 完整 API。dialog 窗口按页面名裁剪，避免任意小窗都能调用解锁 / 删号 / 改安全配置等高权限能力。
   页面名由主进程通过 --oasis-page=xxx 注入，渲染层无法伪造。 */
const api = {
  /* 鱼缸主窗口 */
  setHit: (inside) => ipcRenderer.send('desk:hit', inside),
  openMenu: () => ipcRenderer.send('desk:menu'),
  dragStart: (point) => ipcRenderer.send('desk:drag-start', point),
  dragMove: (point) => ipcRenderer.send('desk:drag-move', point),
  dragEnd: () => ipcRenderer.send('desk:drag-end'),
  reportTankRect: (rect) => ipcRenderer.send('desk:tank-rect', rect),
  toggleFill: () => ipcRenderer.send('desk:toggle-fill'),
  onScreensaver: on('desk:screensaver'),
  startScreensaver: (mode) => ipcRenderer.invoke('desk:start-screensaver', mode),
  exitScreensaver: (opts) => ipcRenderer.send('desk:exit-screensaver', opts),
  lockEngage: (lockEndAt) => ipcRenderer.send('desk:lock-engage', lockEndAt),
  verifyUnlock: (args) => ipcRenderer.invoke('desk:verify-unlock', args),
  lockWindows: () => ipcRenderer.send('desk:lock-windows'),
  onRoam: on('desk:roam'),
  exitRoam: () => ipcRenderer.send('desk:roam-exit'),
  onRoamArm: on('desk:roam-arm'),
  setAutoScreensaver: (on) => ipcRenderer.invoke('desk:set-auto-screensaver', on),
  setScreensaverConfig: (patch) => ipcRenderer.invoke('desk:set-screensaver-config', patch),
  setGrowthConfig: (patch) => ipcRenderer.invoke('desk:set-growth-config', patch),
  recordFeed: () => ipcRenderer.send('desk:record-feed'),
  reportPerf: (stats) => ipcRenderer.send('desk:perf-report', stats),
  setPowerMode: (mode) => ipcRenderer.invoke('desk:set-power-mode', mode),
  setAmbient: (patch) => ipcRenderer.invoke('desk:set-ambient', patch),
  setWorkflowConfig: (patch) => ipcRenderer.invoke('desk:set-workflow-config', patch),
  pomoAction: (action, payload) => ipcRenderer.invoke('desk:pomo-action', action, payload),
  onPomoState: on('desk:pomo-state'),
  setEcoConfig: (patch) => ipcRenderer.invoke('desk:set-eco-config', patch),
  setWeatherMode: (mode) => ipcRenderer.invoke('desk:set-weather-mode', mode),
  claimBottle: () => ipcRenderer.invoke('desk:claim-bottle'),
  saveCapture: (payload) => ipcRenderer.invoke('desk:save-capture', payload),
  triggerCapture: (kind) => ipcRenderer.send('desk:trigger-capture', kind),
  partnerAction: (action, friendId) => ipcRenderer.invoke('desk:partner-action', action, friendId),
  zoomBy: (factor) => ipcRenderer.send('desk:zoom-by', factor),
  onboardDone: () => ipcRenderer.send('desk:onboard-done'),
  getConfig: () => ipcRenderer.invoke('desk:get-config'),
  onConfig: on('desk:config'),
  onAction: on('desk:action'),
  reportState: (patch) => ipcRenderer.send('desk:state', patch),
  sendReply: (friendId, text) => ipcRenderer.send('desk:reply', { friendId, text }),
  sendInteract: (friendId, kind) => ipcRenderer.send('desk:interact', { friendId, kind }),
  peekFriend: (friend) => ipcRenderer.send('desk:peek-friend', friend),
  onFriendEvent: on('desk:friend'),

  /* 小窗通用 */
  closeDialog: () => ipcRenderer.send('desk:close-dialog'),
  quitApp: () => ipcRenderer.send('desk:quit-app'),
  openSite: () => ipcRenderer.send('desk:open-site'),

  /* 配对 / 反馈 */
  getPairInfo: (ip) => ipcRenderer.invoke('desk:pair-info', ip),
  onPhoneCount: on('desk:phone-count'),
  submitFeedback: (payload) => ipcRenderer.invoke('desk:submit-feedback', payload),

  /* 商城与账号 */
  getStore: () => ipcRenderer.invoke('desk:store'),
  onStoreData: on('desk:store-data'),
  onStorePaid: on('desk:store-paid'),
  onStoreTab: on('desk:store-tab'),
  openUpgrade: (skuId) => ipcRenderer.send('desk:open-upgrade', skuId || null),
  getUpgradeTarget: () => ipcRenderer.invoke('desk:upgrade-target'),
  onUpgradeTarget: on('desk:upgrade-target'),
  setUpgradeWidth: (width) => ipcRenderer.send('desk:set-upgrade-width', Number(width)),
  openConsole: (tab) => ipcRenderer.send('desk:open-console', tab || 'look'),
  onConsoleTab: on('desk:console-tab'),
  openPayUrl: (url) => ipcRenderer.invoke('desk:open-pay-url', url),
  applyTheme: (themeId) => ipcRenderer.invoke('desk:store-apply', themeId),
  previewTheme: (themeId) => ipcRenderer.invoke('desk:store-preview', themeId),
  applySkin: (skinId) => ipcRenderer.invoke('desk:store-apply-skin', skinId),
  previewSkin: (skinId) => ipcRenderer.invoke('desk:store-preview-skin', skinId),
  buy: (skuId, opts) => ipcRenderer.invoke('desk:store-buy', skuId, opts),
  redeem: (code) => ipcRenderer.invoke('desk:store-redeem', code),
  updateProfile: (patch) => ipcRenderer.invoke('desk:store-profile', patch),
  setCloud: (on) => ipcRenderer.invoke('desk:store-cloud', on),
  deleteCloudData: () => ipcRenderer.invoke('desk:store-delete'),
  exportRecovery: () => ipcRenderer.invoke('desk:export-recovery'),
  importRecovery: (code) => ipcRenderer.invoke('desk:import-recovery', code),
  friendAction: (action, friendId, accept) => ipcRenderer.invoke('desk:friend-action', action, friendId, accept),

  /* 鱼缸内提醒 / 欢迎起名 / 二级菜单 */
  getNoticeInfo: () => ipcRenderer.invoke('desk:notice-info'),
  onNoticeData: on('desk:notice-data'),
  onNotice: on('desk:notice'),
  onRequests: on('desk:requests'),
  onUpsell: on('desk:upsell'),
  checkNickname: (nickname) => ipcRenderer.invoke('desk:check-nickname', nickname),
  claimNickname: (nickname, breed) => ipcRenderer.invoke('desk:claim-nickname', nickname, breed),
  getMenuState: () => ipcRenderer.invoke('desk:menu-state'),
  onMenuState: on('desk:menu-state'),
  menuExec: (cmd, value) => ipcRenderer.send('desk:menu-exec', cmd, value),
  setMenuSub: (open) => ipcRenderer.send('desk:menu-sub', Boolean(open)),
  setMenuWidth: (width) => ipcRenderer.send('desk:menu-width', Number(width)),

  /* 升级 */
  getUpdateInfo: () => ipcRenderer.invoke('desk:update-info'),
  onUpdateAvailable: on('desk:update-available'),
  onUpdateData: on('desk:update-data'),
  onUpdateProgress: on('desk:update-progress'),
  startUpdate: (opts) => ipcRenderer.invoke('desk:start-update', opts),
  cancelUpdate: () => ipcRenderer.send('desk:cancel-update'),
  skipUpdate: () => ipcRenderer.send('desk:skip-update')
};

/* 各小窗最小权限集：未列出的能力在 preload 阶段就不注入，
   即便页面被注入脚本也调不到解锁 / 删号 / 改安全配置 / 安装升级包等高危 IPC。 */
const PAGE_CAPS = {
  desktop: null, // 主窗口（含锁屏镜像）保留全部能力
  store: ['closeDialog', 'openSite', 'getStore', 'onStoreData', 'onStorePaid', 'onStoreTab', 'applyTheme', 'previewTheme', 'applySkin', 'previewSkin', 'buy', 'redeem', 'updateProfile', 'setCloud', 'deleteCloudData', 'exportRecovery', 'importRecovery', 'friendAction', 'peekFriend', 'sendReply', 'sendInteract', 'setAutoScreensaver', 'startScreensaver', 'claimNickname', 'openConsole'],
  upgrade: ['closeDialog', 'getStore', 'onStoreData', 'onStorePaid', 'getUpgradeTarget', 'onUpgradeTarget', 'setUpgradeWidth', 'buy', 'redeem', 'openPayUrl'],
  console: ['closeDialog', 'getMenuState', 'onMenuState', 'menuExec', 'getPairInfo', 'onPhoneCount', 'friendAction', 'partnerAction', 'peekFriend', 'sendReply', 'sendInteract', 'claimNickname', 'redeem', 'updateProfile', 'setCloud', 'deleteCloudData', 'exportRecovery', 'importRecovery', 'setAutoScreensaver', 'setScreensaverConfig', 'setGrowthConfig', 'setPowerMode', 'setAmbient', 'setWorkflowConfig', 'pomoAction', 'onPomoState', 'setEcoConfig', 'setWeatherMode', 'claimBottle', 'triggerCapture', 'submitFeedback', 'openUpgrade', 'onConsoleTab'],
  menu: ['closeDialog', 'getMenuState', 'onMenuState', 'menuExec', 'openConsole'],
  pair: ['closeDialog', 'getPairInfo', 'onPhoneCount'],
  feedback: ['closeDialog', 'getStore', 'onStoreData', 'submitFeedback'],
  update: ['closeDialog', 'quitApp', 'getUpdateInfo', 'onUpdateData', 'onUpdateProgress', 'startUpdate', 'cancelUpdate', 'skipUpdate'],
  welcome: ['closeDialog', 'checkNickname', 'claimNickname'],
  notify: ['closeDialog', 'getNoticeInfo', 'onNoticeData', 'friendAction']
};

const pageArg = process.argv.find((a) => a.startsWith('--oasis-page='));
const page = pageArg ? pageArg.slice('--oasis-page='.length) : 'desktop';
const caps = PAGE_CAPS[page];
if (caps) {
  for (const key of Object.keys(api)) if (!caps.includes(key)) delete api[key];
}

contextBridge.exposeInMainWorld('desk', api);
