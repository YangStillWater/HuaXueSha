'use strict';

/* 化学杀 · 网页版在线客户端（无框架、零依赖）支持 2/3 人对局
   状态里的 Hand 只有自己的手牌，对手只有 HandCount。 */

const $ = (id) => document.getElementById(id);

// B 站 Toy / WebView 可能禁用 localStorage（沙盒 iframe 会抛 SecurityError）。
// 用一个兜底存储对象，避免脚本在启动阶段直接崩掉、导致永远停在「未连接」。
const safeStorage = (() => {
  try {
    const k = '__cardgame_test__';
    window.localStorage.setItem(k, '1');
    window.localStorage.removeItem(k);
    return window.localStorage;
  } catch (e) {
    const mem = {};
    return {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null),
      setItem: (k, v) => { mem[k] = String(v); },
      removeItem: (k) => { delete mem[k]; }
    };
  }
})();
const els = {
  status: $('status'), serverUrl: $('serverUrl'), nameInput: $('nameInput'), connectBtn: $('connectBtn'),
  lobby: $('lobby'), rooms: $('rooms'), quickBtn: $('quickBtn'), botBtn: $('botBtn'),
  createCode: $('createCode'), create2Btn: $('create2Btn'), create3Btn: $('create3Btn'), create4Btn: $('create4Btn'),
  roomInput: $('roomInput'), joinBtn: $('joinBtn'),
  waitingBox: $('waitingBox'), waitingCode: $('waitingCode'), waitingInfo: $('waitingInfo'),
  copyBtn2: $('copyBtn2'), cancelBtn: $('cancelBtn'),
  game: $('game'), opponents: $('opponents'), turnBar: $('turnBar'), pendingBar: $('pendingBar'),
  myName: $('myName'), myHearts: $('myHearts'), myBadge: $('myBadge'),
  discardLabel: $('discardLabel'), roomLabel: $('roomLabel'), copyBtn: $('copyBtn'),
  hand: $('hand'), actionBar: $('actionBar'), reactionPanel: $('reactionPanel'), abilityBar: $('abilityBar'),
  skipBtn: $('skipBtn'), log: $('log'), overlay: $('overlay'), overText: $('overText'), againBtn: $('againBtn'),
  quitBtn: $('quitBtn'), confirmQuitBtn: $('confirmQuitBtn'),  myPanel: $('myPanel'), spectateCode: $('spectateCode'), spectateBtn: $('spectateBtn'), spectateMode: $('spectateMode'),
  characterButtons: $('characterButtons'), characterInfo: $('characterInfo'),
  chat: $('chat'), chatWhere: $('chatWhere'), chatLog: $('chatLog'), chatEmoji: $('chatEmoji'),
  chatInput: $('chatInput'), chatSend: $('chatSend'), chatCount: $('chatCount'), chatToggle: $('chatToggle'),
  chatInputRow: $('chatInputRow'), chatModeHint: $('chatModeHint'), modeBtn: $('modeBtn'),
  soundBtn: $('soundBtn'), volSlider: $('volSlider'), playArea: $('playArea'), playStage: $('playStage'),
  playAtk: $('playAtk'), playDef: $('playDef'), playOp: $('playOp'), fxLayer: $('fxLayer'),
  botDifficulty: $('botDifficulty'), bot2Btn: $('bot2Btn'), bot3Btn: $('bot3Btn'),
  orientBtn: $('orientBtn'), app: $('app'), flyLayer: $('flyLayer'),
  sbGames: $('sbGames'), sbWins: $('sbWins'), sbLoss: $('sbLoss'), sbRate: $('sbRate'),
  shGames: $('shGames'), shWins: $('shWins'), shLoss: $('shLoss'), shRate: $('shRate'),
};

let ws = null;
let seat = -1;
let room = null;
let view = null;
let viewAt = 0;
let myName = '';
let connected = false;
let selectedCardId = 0;
let spectating = false;   // 观战模式：座位为 -1，只接收不含手牌的公共视图
let spectateWatch = false; // true = 观战模式（能看到所有人手牌，只能发表情）；false = 聊天模式
let characterOptions = []; // 服务端下发的角色列表
let myCharacter = '';      // 我选择的角色 Id
let substituteMode = null; // 民间科学家替代：{ reactionId, need, selected[] }
// 本局是否由我主动退出（认输）：只有点「退出对局」才会置 true，掉线/挂机不算
let surrendered = false;
// 反应面板显示化学式（默认开）还是中文名
let reactionFormula = safeStorage.getItem('cardgame.reactionFormula') !== 'off';

const CLIENT_ID = (() => {
  let id = safeStorage.getItem('cardgame.clientId');
  if (!id) {
    id = 'c' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    safeStorage.setItem('cardgame.clientId', id);
  }
  return id;
})();

const URL_ROOM = (() => {
  try { return (new URLSearchParams(location.search).get('room') || '').trim().toUpperCase(); }
  catch (e) { return ''; }
})();

// ---------------- 基础 ----------------

// 被第三方静态平台（如 bilibilitoy）托管时，页面不在我们自己的服务器上，
// 默认连回正式服；否则用同源 /ws（本地部署、IP 访问都保持原行为）。
const PUBLIC_WS_URL = 'wss://huaxuesha.com/ws';

function isOwnHost(host) {
  if (!host) return false;
  const h = host.toLowerCase();
  return h === 'huaxuesha.com' || h === 'www.huaxuesha.com'
    || h === 'localhost' || h === '127.0.0.1' || h === '[::1]'
    || /^\d+\.\d+\.\d+\.\d+$/.test(h);      // 纯 IP（局域网 / 直连）
}

function defaultWsUrl() {
  // 自己的域名（同源）用当前域名的 /ws；
  // 第三方静态托管（B站 Toy / 小红书 / 本地 file:// 等）一律连回正式服。
  if ((location.protocol === 'http:' || location.protocol === 'https:') && isOwnHost(location.hostname)) {
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  }
  return PUBLIC_WS_URL;
}

/* https 页面连 ws:// 会被浏览器按「混合内容」直接拦掉（localhost 除外）。
   这种地址可能是用户手填、也可能是排查时被 localStorage 记住的脏值，
   一旦留着，页面就会永久卡在「未连接」且没有任何提示——所以这里直接忽略并回退到默认地址。 */
function sanitizeWsUrl(raw) {
  const url = (raw || '').trim();
  if (!url) return '';
  if (location.protocol !== 'https:' || !/^ws:\/\//i.test(url)) return url;

  let host = '';
  try { host = new URL(url).hostname; } catch (e) { return ''; }
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return url;

  log('已忽略不安全的 ws:// 地址（' + url + '），改用 ' + defaultWsUrl());
  return '';
}

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

// ---------------- 音效（Web Audio 合成，不需要任何音频文件） ----------------
let audioCtx = null;
let soundOn = safeStorage.getItem('cardgame.sound') !== 'off';

// 音量：0~100，默认 10 —— 即「现有音量」作为最高音量（100）的 10%
let volumePercent = 10;
{
  const saved = Number(safeStorage.getItem('cardgame.volume'));
  if (safeStorage.getItem('cardgame.volume') !== null && Number.isFinite(saved))
    volumePercent = Math.max(0, Math.min(100, Math.round(saved)));
}
let masterGainNode = null;

function unlockAudio() {
  try {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    ensureMasterGain();
  } catch (e) { /* 不支持音频时静默 */ }
}

// 所有音效都汇到这一个 GainNode，滑块只需要改它
function ensureMasterGain() {
  if (!audioCtx) return null;
  if (!masterGainNode) {
    masterGainNode = audioCtx.createGain();
    masterGainNode.gain.value = volumePercent / 100;
    masterGainNode.connect(audioCtx.destination);
  }
  return masterGainNode;
}

function applyVolume(percent) {
  volumePercent = Math.max(0, Math.min(100, Math.round(percent)));
  if (masterGainNode && audioCtx)
    masterGainNode.gain.setValueAtTime(volumePercent / 100, audioCtx.currentTime);
}

function noiseBuffer(seconds) {
  const len = Math.max(1, Math.floor(audioCtx.sampleRate * seconds));
  const buffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

function sfxNoise(opts) {
  if (!soundOn || !audioCtx) return;
  const dur = opts.dur || 0.6;
  const now = audioCtx.currentTime;
  const src = audioCtx.createBufferSource();
  src.buffer = noiseBuffer(dur);
  const filter = audioCtx.createBiquadFilter();
  filter.type = opts.type || 'bandpass';
  filter.frequency.setValueAtTime(opts.freq || 1200, now);
  if (opts.to) filter.frequency.exponentialRampToValueAtTime(opts.to, now + dur);
  filter.Q.value = opts.q == null ? 1 : opts.q;
  const gain = audioCtx.createGain();
  gain.gain.setValueAtTime(opts.gain == null ? 0.25 : opts.gain, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
  src.connect(filter).connect(gain).connect(ensureMasterGain() || audioCtx.destination);
  src.start(now);
  src.stop(now + dur);
}

function sfxTone(opts) {
  if (!soundOn || !audioCtx) return;
  const dur = opts.dur || 0.2;
  const now = audioCtx.currentTime;
  const osc = audioCtx.createOscillator();
  osc.type = opts.type || 'sine';
  osc.frequency.setValueAtTime(opts.freq || 440, now);
  if (opts.to) osc.frequency.exponentialRampToValueAtTime(opts.to, now + dur);
  const gain = audioCtx.createGain();
  gain.gain.setValueAtTime(opts.gain == null ? 0.2 : opts.gain, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
  osc.connect(gain).connect(ensureMasterGain() || audioCtx.destination);
  osc.start(now);
  osc.stop(now + dur);
}

const SFX = {
  hiss: () => sfxNoise({ dur: 1.0, freq: 4200, q: 1.2, gain: 0.22, to: 1800 }),
  drop: () => sfxTone({ freq: 1100, to: 420, dur: 0.16, gain: 0.18 }),
  blueFlame: () => {
    sfxNoise({ dur: 1.2, type: 'lowpass', freq: 900, gain: 0.22, to: 300 });
    sfxTone({ freq: 180, to: 90, dur: 0.9, gain: 0.07 });
  },
  paleFlame: () => sfxNoise({ dur: 1.1, freq: 1400, q: 0.8, gain: 0.2, to: 500 }),
  boom: () => {
    sfxNoise({ dur: 0.55, type: 'lowpass', freq: 1800, gain: 0.55, to: 120 });
    sfxTone({ freq: 90, to: 35, dur: 0.7, gain: 0.4 });
  },
  plop: () => {
    sfxTone({ freq: 420, to: 130, dur: 0.22, gain: 0.22 });
    sfxNoise({ dur: 0.35, type: 'lowpass', freq: 900, gain: 0.12 });
  },
  // 出牌飞出：旋转手里剑「嗖」/ 水平「咻」/ 翻滚「呼呼呼」
  whoosh: () => sfxNoise({ dur: 0.38, freq: 2600, q: 1.1, gain: 0.28, to: 700 }),
  swish: () => sfxNoise({ dur: 0.18, freq: 5200, q: 2.2, gain: 0.22, to: 2600 }),
  wind: () => {
    sfxNoise({ dur: 0.75, type: 'lowpass', freq: 700, gain: 0.16, to: 240 });
    sfxNoise({ dur: 0.6, freq: 1200, q: 0.6, gain: 0.10, to: 400 });
  }
};

// ---------------- 反应特效（纯视觉，约 3 秒，单独计时，不影响出牌/回合时限） ----------------
// 服务端在 react 事件里下发反应 Id（Key），这里按反应映射到特效
const REACTION_FX = {
  R16: 'neutralize',   // 氢离子 + 氢氧根 → 水
  R17: 'blueFlame',    // 氢气×2 + 氧气 + 点燃 → 水×2
  R21: 'paleFlame',    // 氢气 + 氯气 + 点燃 → 氯化氢×2
  R2: 'ironBeaker',    // 铁 + 铁离子 → 亚铁离子×2
  R3: 'ironBeaker',    // 铁 + 铁离子×2 → 亚铁离子×3
  R80: 'copperBeaker', // 铁 + 铜离子 → 亚铁离子 + 铜
  // 生成沉淀的四条反应：胶头滴管滴入烧杯 → 溶液弥散出沉淀
  R18: 'precipitate',
  R19: 'precipitate',
  R20: 'precipitate',
  R28: 'precipitate'
};

// 沉淀特效配色：溶液色 / 沉淀色由反应物决定
const PRECIP_FX = {
  R18: { sol: 'rgba(150, 220, 160, .72)', pre: '#f2f8ec', label: 'Fe²⁺ + OH⁻ → Fe(OH)₂↓（白色带绿的沉淀）' },
  R19: { sol: 'rgba(198, 138, 58, .72)', pre: '#8a4a1f', label: 'Fe³⁺ + OH⁻ → Fe(OH)₃↓（红褐色沉淀）' },
  R20: { sol: 'rgba(80, 150, 240, .72)', pre: '#2f6fd0', label: 'Cu²⁺ + OH⁻ → Cu(OH)₂↓（蓝色沉淀）' },
  R28: { sol: 'rgba(232, 240, 250, .55)', pre: '#ffffff', label: 'Ba²⁺ + SO₄²⁻ → BaSO₄↓（白色沉淀）' }
};

let fxCleanup = null;

function clearFx() {
  if (fxCleanup) { clearTimeout(fxCleanup); fxCleanup = null; }
  if (els.fxLayer) els.fxLayer.innerHTML = '';
  document.body.classList.remove('fxShake');
}

function fxAdd(className, html) {
  const node = document.createElement('div');
  node.className = className;
  if (html) node.innerHTML = html;
  els.fxLayer.appendChild(node);
  return node;
}

function fxGlowReactionPanel() {
  if (!els.reactionPanel) return;
  els.reactionPanel.classList.remove('fxGlow');
  void els.reactionPanel.offsetWidth; // 强制重排以重新触发动画
  els.reactionPanel.classList.add('fxGlow');
}

// kind: neutralize | blueFlame | paleFlame | boom | ironBeaker | copperBeaker | precipitate
// meta: 可选，反应 Id（沉淀特效需要它取配色）
function playFx(kind, meta) {
  if (!els.fxLayer) return;
  unlockAudio();
  clearFx();
  fxGlowReactionPanel();

  if (kind === 'neutralize') {
    // 两张牌相撞 → 嘶 → 落下一滴水
    fxAdd('fxCard left', 'H⁺');
    fxAdd('fxCard right', 'OH⁻');
    SFX.hiss();
    fxAdd('fxDrop', '💧');
    setTimeout(SFX.drop, 1250);
  } else if (kind === 'blueFlame') {
    // 蓝色火焰 → 消失 → 落下一滴水
    fxAdd('fxFlame blue');
    SFX.blueFlame();
    fxAdd('fxDrop', '💧');
    setTimeout(SFX.drop, 1750);
  } else if (kind === 'paleFlame') {
    // 苍白色火焰 → 化作白雾 → 逐渐消失
    fxAdd('fxFlame pale');
    fxAdd('fxMist');
    SFX.paleFlame();
    setTimeout(SFX.hiss, 900);
  } else if (kind === 'boom') {
    // 红色爆炸 → 屏幕抖动（幅度逐渐减弱）
    fxAdd('fxBoom');
    fxAdd('fxBoomEmoji', '💥');
    SFX.boom();
    document.body.classList.add('fxShake');
    setTimeout(() => document.body.classList.remove('fxShake'), 1150);
  } else if (kind === 'ironBeaker') {
    // 银灰色铁块落入黄色溶液 → 铁块消失 → 溶液变绿
    const beaker = fxAdd('fxBeaker');
    beaker.innerHTML = '<div class="fxLiquid"></div><div class="fxBlock"></div>';
    fxAdd('fxCap', 'Fe + Fe³⁺ → Fe²⁺（溶液变绿）');
    SFX.plop();
  } else if (kind === 'copperBeaker') {
    // 银灰色铁块落入蓝色铜离子溶液 → 铁块变棕红色铜 → 溶液渐变为绿色
    const beaker = fxAdd('fxBeaker blueSolution');
    beaker.innerHTML = '<div class="fxLiquid"></div><div class="fxBlock copperize"></div>';
    fxAdd('fxCap', 'Fe + Cu²⁺ → Fe²⁺ + Cu（溶液变绿，析出铜）');
    SFX.plop();
  } else if (kind === 'precipitate') {
    // 胶头滴管伸入烧杯 → 滴下溶液 → 溶液弥散出沉淀 → 沉淀沉降
    const cfg = PRECIP_FX[meta] || { sol: 'rgba(200,220,240,.6)', pre: '#ffffff', label: '' };
    const stage = fxAdd('fxPrecipStage');
    stage.innerHTML =
      '<div class="fxDropper"><span class="bulb"></span><span class="tube"></span><span class="drop"></span></div>' +
      '<div class="fxBeaker precip" style="--sol:' + cfg.sol + ';--pre:' + cfg.pre + '">' +
      '<div class="fxLiquid"></div><div class="fxPrecipLayer"></div><div class="fxSediment"></div></div>';
    if (cfg.label) fxAdd('fxCap', cfg.label);
    SFX.drop();
    setTimeout(SFX.plop, 700);
  }

  fxCleanup = setTimeout(clearFx, 3100);
}

// ---------------- 出牌区（屏幕中间）：打出的牌 + 抵挡牌 ----------------
let lastDefend = null; // { kind, name, formula, at }

function playCardHtml(text, roleLabel, cls) {
  return '<div class="playCard ' + cls + '">' +
    '<div class="pf">' + (text || '?') + '</div>' +
    '<div class="pn">' + roleLabel + '</div></div>';
}

/** 出牌飞出动画：三种随机（旋转手里剑 / 水平平移 / 绕长轴翻滚露出牌背） */
function flyCardIn(text, fromSelf) {
  if (!els.flyLayer) return;
  els.flyLayer.innerHTML = '';

  const variants = ['spin', 'slide', 'roll'];
  const variant = variants[Math.floor(Math.random() * variants.length)];

  const el = document.createElement('div');
  el.className = 'flyCard ' + variant + ' ' + (fromSelf ? 'self' : 'opp');
  el.innerHTML = '<div class="face front">' + (text || '?') + '</div><div class="face back"></div>';
  els.flyLayer.appendChild(el);

  if (variant === 'spin') SFX.whoosh();
  else if (variant === 'slide') SFX.swish();
  else SFX.wind();

  // 飞行途中先藏住落点上的牌，落位后再显示（否则会和飞行牌重叠）
  if (els.playStage) els.playStage.style.visibility = 'hidden';
  setTimeout(() => {
    if (el.parentNode) el.parentNode.removeChild(el);
    if (els.playStage) els.playStage.style.visibility = '';
  }, 640);
}

function renderPlayArea() {
  if (!els.playArea) return;
  const pending = view && view.Pending;

  // 没有任何待结算动作 → 收起并把两个槽位清空（避免残留上一张牌）
  if (!view || view.Over || !pending) {
    els.playArea.hidden = true;
    if (els.playAtk.dataset.sig) { els.playAtk.innerHTML = ''; els.playAtk.dataset.sig = ''; }
    if (els.playDef.dataset.sig) { els.playDef.innerHTML = ''; els.playDef.dataset.sig = ''; }
    return;
  }

  els.playArea.hidden = false;

  // 牌面一律用「化学式」，服务端已随 pending 下发，客户端不再自己维护映射
  const text = pending.Formula || pending.CardName || pending.Kind;
  const atkSig = 'atk:' + pending.CardId + ':' + pending.Kind;
  if (els.playAtk.dataset.sig !== atkSig) {
    els.playAtk.dataset.sig = atkSig;
    els.playAtk.innerHTML = playCardHtml(text, pending.IsAttack ? '进攻' : '效果', 'atk');
    flyCardIn(text, pending.ActorSeat === seat);
  }

  const def = lastDefend && (Date.now() - lastDefend.at) < 3000 ? lastDefend : null;
  const defSig = def ? ('def:' + def.kind + ':' + def.name + ':' + def.at) : 'def:none';
  if (els.playDef.dataset.sig !== defSig) {
    els.playDef.dataset.sig = defSig;
    els.playDef.innerHTML = def
      ? playCardHtml(def.formula || def.name || def.kind, '抵挡', 'def')
      : '';
  }
  els.playOp.textContent = def ? '←' : '＋';
}

function log(text, cls) {
  const div = document.createElement('div');
  if (cls) div.className = cls;
  div.textContent = text;
  els.log.appendChild(div);
  els.log.scrollTop = els.log.scrollHeight;
  while (els.log.childElementCount > 200) els.log.removeChild(els.log.firstChild);
}

function updateStatus() {
  els.status.textContent = connected ? ('已连接 · ' + myName) : '未连接';
  els.status.className = 'status' + (connected ? ' on' : '');
  els.connectBtn.textContent = connected ? '重连' : '连接';
  const hint = $('offlineHint');
  if (hint) hint.hidden = connected;
}

// ---------------- 连接 ----------------

let reconnectTimer = null;
let reconnectAttempts = 0;
let stopReconnect = false;   // 「被顶号」等情况下不再自动重连

function connect() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  stopReconnect = false;

  const url = sanitizeWsUrl(els.serverUrl.value) || defaultWsUrl();
  els.serverUrl.value = url;
  if (ws) { try { ws.close(); } catch (e) { /* ignore */ } }

  log('正在连接 ' + url + ' …');
  try { ws = new WebSocket(url); }
  catch (e) { log('无法创建连接：' + e.message, 'err'); updateStatus(); return; }

  ws.onopen = () => {
    connected = true;
    reconnectAttempts = 0;
    myName = (els.nameInput.value || '').trim() || ('玩家' + Math.floor(Math.random() * 90 + 10));
    els.nameInput.value = myName;
    // 同一个 clientId：若上一局掉线且座位被机器人接管，服务端会自动把座位还给我
    send({ type: 'hello', name: myName, clientId: CLIENT_ID });
    if (URL_ROOM) {
      log('正在加入邀请的房间 ' + URL_ROOM + ' …');
      requireSafetyBeforeStart(() => send({ type: 'join', room: URL_ROOM }));
    }
    updateStatus();
    log('已连接，正在获取房间列表…');
  };
  ws.onclose = () => {
    connected = false;
    updateStatus();
    log('连接已断开', 'err');
    scheduleReconnect();
  };
  ws.onerror = () => log('连接出错：' + url + ' 无法访问（请确认服务器在线、地址与端口正确）', 'err');
  ws.onmessage = (ev) => {
    try { handle(JSON.parse(ev.data)); }
    catch (e) { log('消息解析失败：' + e.message, 'err'); }
  };
  updateStatus();
}

/** 断线自动重连（同一 clientId 会自动回到被机器人接管的座位） */
function scheduleReconnect() {
  if (stopReconnect || reconnectTimer) return;
  if (reconnectAttempts >= 12) {
    log('多次重连失败：请检查网络后点「连接」手动重试', 'err');
    return;
  }
  reconnectAttempts++;
  const delay = Math.min(700 * reconnectAttempts, 5000);
  log('将在 ' + Math.round(delay / 1000) + ' 秒后自动重连（第 ' + reconnectAttempts + ' 次）…');
  reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, delay);
}

function handle(msg) {
  switch (msg.type) {
    case 'welcome':
      myName = msg.name || myName;
      updateStatus();
      break;

    case 'lobby':
      characterOptions = msg.characters || [];
      renderCharacters();
      renderRooms(msg.rooms || []);
      break;

    case 'character_selected':
      myCharacter = msg.character || myCharacter;
      renderCharacters();
      break;

    case 'waiting':
      room = msg.room;
      showPage('play');   // 从邀请链接进来时也直接落到「开始游戏」页
      els.waitingBox.hidden = false;
      els.waitingCode.textContent = room;
      els.waitingInfo.textContent = '（' + msg.players + '/' + msg.max + ' 人，等待其他玩家…）' +
        (myCharacter ? '　你的角色：' + characterName(myCharacter) + '（开局前可改）' : '　记得先点右上角「角色」选好角色');
      showChat('房间 ' + room + ' · 等待开局');
      log('房间已就绪：' + room + '　把邀请链接发给朋友即可加入');
      break;

    case 'matched':
      spectating = false;
      seat = msg.seat;
      room = msg.room;
      view = null;
      selectedCardId = 0;
      currentVsBot = !!msg.vsBot;   // 战绩统计按人机 / 玩家对战分类
      matchRecorded = false;
      resetSurrenderUi();
      setInGame(true);
      els.waitingBox.hidden = true;
      els.lobby.hidden = true;
      els.game.hidden = false;
      els.overlay.hidden = true;
      els.myPanel.hidden = false;
      els.roomLabel.textContent = '房间 ' + room + ' · 座位 ' + (seat + 1);
      els.copyBtn.hidden = false;
      showChat('房间 ' + room + ' · 座位 ' + (seat + 1));
      log('匹配成功：房间 ' + room + '，你坐在 ' + (seat + 1) + ' 号位');
      break;

    case 'reclaimed': {
      // 掉线后重连：服务端把被机器人接管的座位还给了我这个 clientId
      spectating = false;
      seat = msg.seat;
      room = msg.room;
      view = null;
      selectedCardId = 0;
      currentVsBot = !!msg.vsBot;
      matchRecorded = false;
      resetSurrenderUi();
      setInGame(true);
      els.waitingBox.hidden = true;
      els.lobby.hidden = true;
      els.game.hidden = false;
      els.overlay.hidden = true;
      els.myPanel.hidden = false;
      els.roomLabel.textContent = '房间 ' + room + ' · 座位 ' + (seat + 1) + '（已重连）';
      els.copyBtn.hidden = false;
      showChat('房间 ' + room + ' · 座位 ' + (seat + 1) + '（已重连）');
      log('已重新连接，回到房间 ' + room + ' 的 ' + (seat + 1) + ' 号位');
      break;
    }

    case 'spectating':
      spectating = true;
      spectateWatch = msg.mode === 'watch';
      seat = -1;
      room = msg.room;
      view = null;
      selectedCardId = 0;
      resetSurrenderUi();
      setInGame(true);
      els.waitingBox.hidden = true;
      els.lobby.hidden = true;
      els.game.hidden = false;
      els.overlay.hidden = true;
      els.myPanel.hidden = true;
      els.copyBtn.hidden = false;
      els.againBtn.textContent = '返回大厅';
      updateSpectateUi();
      els.roomLabel.textContent = '房间 ' + room + (spectateWatch ? ' · 观战模式' : ' · 观战（聊天模式）');
      log('进入观战：房间 ' + room + (spectateWatch ? '（观战模式：可见所有人手牌，只能发表情）' : '（聊天模式：看不到手牌，可以打字）'));
      break;

    case 'chat':
      appendChat(msg);
      break;

    case 'room_closed':
      log(msg.message || '房间已结束', 'err');
      appendChat({ system: true, text: msg.message || '房间已结束' });
      leaveToLobby();
      break;

    case 'state':
      view = msg.state;
      viewAt = Date.now();
      flushEvents(msg.state ? msg.state.Events : null);
      render();
      recordResultIfNeeded();
      break;

    case 'error':
      log('⚠ ' + msg.message, 'err');
      break;

    case 'opponent_left':
      if (msg.surrendered)
        log('有玩家主动退出对局，判负（其座位由机器人接管，你们继续）');
      else
        log(msg.takenOverByBot
          ? '有玩家掉线，已由机器人接管（对方回来重连后会自动交还）'
          : '有玩家掉线（其回合会因超时自动跳过）', 'err');
      break;

    case 'surrendered':
      // 3~4 人局认输：我已经判负离场，其余玩家继续打这局
      log('你已主动退出本局，判负', 'err');
      leaveToLobby(true);
      break;

    case 'kicked':
      stopReconnect = true;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      log('⚠ ' + (msg.message || '你在别处打开了同一页面，旧连接已断开'), 'err');
      log('提示：同一浏览器只保留最新连接。同机测试请用「两个不同浏览器」，或其中一个用无痕窗口。', 'err');
      break;

    default:
      break;
  }
}

function flushEvents(events) {
  if (!events) return;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e) continue;

    // 出牌区：记录最近一次的抵挡牌（供中间区域显示）
    if (e.Type === 'defend' && e.Key) {
      lastDefend = { kind: e.Key, name: e.Name || '', formula: e.Formula || '', at: Date.now() };
    }

    // 反应特效（约 3 秒，单独计时，不影响出牌/回合时限）
    if (e.Type === 'explosion' || e.Type === 'fluorine_reaction') playFx('boom');
    else if (e.Type === 'react' && e.Key && REACTION_FX[e.Key]) playFx(REACTION_FX[e.Key], e.Key);

    if (!e.Text) continue;
    const cls = e.Type === 'explosion' ? 'boom' : (e.Seat === seat ? 'me' : 'foe');
    log('· ' + e.Text, cls);
  }
}

// ---------------- 横屏 / 竖屏切换（手机玩家用，随时可切） ----------------
let landscapeMode = safeStorage.getItem('cardgame.landscape') === 'on';

// 整页旋转 90° 后，#app 的滚动轴在屏幕上是「横向」的；Android 各浏览器普遍不会把
// 竖向手势路由给它（表现就是内容能溢出但划不动）。所以这里自己接管：
// 把手指的横向位移（dx）映射成 scrollTop，用户把手机横过来后照常上下滑即可。
// 灵敏度：LAND_GAIN 倍增益 + 抬手惯性 ——「划一下」即可从顶端滑到底端。
const LAND_GAIN = 4;
let landDrag = null;
let landMomentum = null;

function stopLandMomentum() {
  if (landMomentum) { cancelAnimationFrame(landMomentum); landMomentum = null; }
}

function startLandMomentum(scroller, velocity) {   // velocity: 像素/毫秒（已含增益）
  let v = velocity;
  let last = performance.now();
  const step = (now) => {
    const dt = Math.min(64, now - last);
    last = now;
    scroller.scrollTop += v * dt;
    v *= Math.pow(0.90, dt / 16.7);               // 每帧衰减，逐渐停下
    if (Math.abs(v) > 0.03) {
      landMomentum = requestAnimationFrame(step);
    } else {
      landMomentum = null;
    }
  };
  landMomentum = requestAnimationFrame(step);
}

function landscapeRotating() {
  return landscapeMode && window.matchMedia && window.matchMedia('(orientation: portrait)').matches;
}

function scrollerAt(target) {
  if (!target || !target.closest) return els.app;
  if (target.closest('#chat')) return null;      // 聊天栏自己处理
  if (target.closest('#log')) return els.log;    // 日志区单独滚
  return els.app;
}

document.addEventListener('touchstart', (e) => {
  if (!landscapeRotating() || e.touches.length !== 1 || !els.app) { landDrag = null; return; }
  const scroller = scrollerAt(e.target);
  if (!scroller) { landDrag = null; return; }
  stopLandMomentum();
  landDrag = {
    x: e.touches[0].clientX, scroller: scroller, top: scroller.scrollTop,
    active: false, lastScaled: 0, lastT: performance.now(), v: 0
  };
}, { passive: true });

document.addEventListener('touchmove', (e) => {
  if (!landDrag || e.touches.length !== 1) return;
  const dx = e.touches[0].clientX - landDrag.x;

  // 位移小于 8px 当作点击，别拦掉出牌 / 按钮的 tap
  if (!landDrag.active) {
    if (Math.abs(dx) < 8) return;
    landDrag.active = true;
  }

  const scaled = dx * LAND_GAIN;
  const now = performance.now();
  const dt = now - landDrag.lastT;
  if (dt > 0) landDrag.v = (scaled - landDrag.lastScaled) / dt;   // 记录速度，抬手后用
  landDrag.lastScaled = scaled;
  landDrag.lastT = now;

  landDrag.scroller.scrollTop = landDrag.top + scaled;
  if (e.cancelable) e.preventDefault();
}, { passive: false });

document.addEventListener('touchend', () => {
  if (landDrag && landDrag.active && Math.abs(landDrag.v) > 0.15) {
    startLandMomentum(landDrag.scroller, landDrag.v);
  }
  landDrag = null;
}, { passive: true });
document.addEventListener('touchcancel', () => { landDrag = null; }, { passive: true });

function applyOrientation() {
  document.body.classList.toggle('landscape', landscapeMode);
  if (els.orientBtn) {
    els.orientBtn.textContent = landscapeMode ? '🔄 切换竖屏' : '🔄 切换横屏';
    els.orientBtn.title = landscapeMode
      ? '当前是横屏（页面已旋转 90°）——把手机横过来看，点此切回竖屏'
      : '点此进入横屏：页面会旋转 90°，把手机横过来即可';
  }
}

// ---------------- 战绩统计（只存在本机浏览器） ----------------
const STATS_KEY = 'cardgame.stats';
let stats = { bot: { games: 0, wins: 0 }, human: { games: 0, wins: 0 } };
let currentVsBot = false;   // 当前这一局是不是人机对战
let matchRecorded = false;  // 本局是否已经记过战绩

function loadStats() {
  try {
    const raw = JSON.parse(safeStorage.getItem(STATS_KEY) || 'null');
    if (raw && raw.bot && raw.human) stats = raw;
  } catch (e) { /* 数据损坏就重置 */ }
}

function saveStats() {
  try { safeStorage.setItem(STATS_KEY, JSON.stringify(stats)); } catch (e) { /* 忽略 */ }
}

function statsRate(wins, games) {
  return games > 0 ? (Math.round((wins / games) * 1000) / 10 + '%') : '—';
}

function renderStats() {
  if (!els.sbGames) return;
  const b = stats.bot, h = stats.human;
  els.sbGames.textContent = b.games;
  els.sbWins.textContent = b.wins;
  els.sbLoss.textContent = b.games - b.wins;
  els.sbRate.textContent = statsRate(b.wins, b.games);
  els.shGames.textContent = h.games;
  els.shWins.textContent = h.wins;
  els.shLoss.textContent = h.games - h.wins;
  els.shRate.textContent = statsRate(h.wins, h.games);
}

function botDifficulty() {
  return (els.botDifficulty && els.botDifficulty.value) || 'easy';
}

/** 我是否获胜（身份局按阵营，其余按胜者座位）。 */
function didIWin() {
  if (!view || !view.Over || spectating) return false;
  if (surrendered) return false;   // 主动退出一律判负
  if (view.IdentitiesEnabled && view.WinnerCamp) {
    const myIdentity = view.Players[seat] ? view.Players[seat].Identity : '';
    const campOf = (id) => (id === 'HeadTeacher' || id === 'GoodStudent') ? 'Good'
      : (id === 'Troublemaker' ? 'Bad' : '');
    // 墙头草独自存活是一个独立的胜利条件
    if (view.WinnerCamp === 'FenceSitter') return myIdentity === 'FenceSitter';
    return campOf(myIdentity) === view.WinnerCamp;
  }
  return view.WinnerSeat === seat;
}

/** 对局结束时记一次战绩（每局只记一次）。 */
function recordResultIfNeeded() {
  if (!view || !view.Over || matchRecorded || spectating || seat < 0) return;
  matchRecorded = true;

  const bucket = currentVsBot ? stats.bot : stats.human;
  bucket.games++;
  if (didIWin()) bucket.wins++;
  saveStats();
  renderStats();
}

// ---------------- 房间列表 ----------------

function renderRooms(rooms) {
  els.rooms.innerHTML = '';
  if (!rooms.length) {
    els.rooms.innerHTML = '<div class="muted">当前没有房间：点上面的「快速匹配」「房间模式」或「人机对战」开一局</div>';
    return;
  }

  rooms.forEach((r) => {
    const item = document.createElement('div');
    item.className = 'roomItem';

    const left = document.createElement('span');
    left.innerHTML = '房间 <span class="code">' + r.id + '</span> · ' + (r.players + r.bots) + '/' + (r.max || 2) + ' 人' +
      (r.bots ? '（含机器人）' : '') + (r.spectators ? '（观战 ' + r.spectators + ' 人）' : '');

    const right = document.createElement('span');
    right.className = 'muted';
    right.textContent = r.started ? (r.over ? '已结束' : '对战中') : '等待中';

    item.appendChild(left);
    item.appendChild(right);

    if (room && r.id === room) {
      const mine = document.createElement('span');
      mine.className = 'muted';
      mine.textContent = '我的房间';
      item.appendChild(mine);
    } else if (!r.started) {
      const btn = document.createElement('button');
      btn.textContent = '加入';
      btn.onclick = () => requireSafetyBeforeStart(() => send({ type: 'join', room: r.id }));
      item.appendChild(btn);
    }

    // 观战：设置房间码的房间要从列表里选不到，必须输入房间码才能观战
    if (!(room && r.id === room)) {
      const watch = document.createElement('button');
      watch.textContent = '观战';
      if (r.code) {
        watch.disabled = true;
        watch.title = '该房间设置了房间码，请输入房间码观战';
      } else {
        watch.onclick = () => send({ type: 'spectate', room: r.id, fromList: true, mode: els.spectateMode.value });
      }
      item.appendChild(watch);
    }

    els.rooms.appendChild(item);
  });
}

// 角色名（用于提示文案）
function characterName(id) {
  const found = characterOptions.find((c) => c.id === id);
  return found ? found.name : id;
}

// 角色选择（等待房间与大厅都可见）
function renderCharacters() {
  if (!els.characterButtons) return;
  els.characterButtons.innerHTML = '';

  characterOptions.forEach((c) => {
    const b = document.createElement('button');
    b.textContent = c.name + '（' + c.hp + ' 血）';
    if (c.id === myCharacter) b.className = 'primary';
    b.title = c.skill;
    b.onclick = () => {
      send({ type: 'select_character', character: c.id });
      myCharacter = c.id;
      renderCharacters();   // 选中后下面会显示技能，看完点「确定」收起
    };
    els.characterButtons.appendChild(b);
  });

  const chosen = characterOptions.find((c) => c.id === myCharacter);
  const label = $('charLabel');
  if (label) label.textContent = '🎭 角色：' + (chosen ? chosen.name : '随机');
  els.characterInfo.textContent = (chosen ? ('技能：' + chosen.skill) : '未选择时开局随机分配') +
    '　（3 人及以下的对局中所有角色都是 5 点血量）';
}

// ---------------- 辅助 ----------------

function hearts(hp, max) {
  let html = '';
  for (let i = 0; i < max; i++)
    html += i < hp ? '♥' : '<span class="off">♥</span>';
  return html + ' <span class="muted">' + hp + '/' + max + '</span>';
}

function remaining() {
  if (!view) return 0;
  return Math.max(0, (view.TurnDeadline - view.Now) - (Date.now() - viewAt) / 1000);
}

function pendingRemaining() {
  if (!view || !view.Pending) return 0;
  return Math.max(0, (view.Pending.Deadline - view.Now) - (Date.now() - viewAt) / 1000);
}

function isMyTurn() { return !!view && view.TurnSeat === seat && !view.Over; }
function others() { return view ? view.Players.filter((p) => p.Seat !== seat) : []; }
function aliveOthers() { return others().filter((p) => !p.Eliminated); }

// 这张手牌能否防御当前待结算的攻击（抵挡量由服务端按攻击类型算好，前端不重复规则）
function canDefend(card) {
  if (!view || !view.Pending || !view.Pending.IsAttack) return false;
  if (view.Pending.TargetSeat !== seat) return false;
  return (card.BlockAgainstPending || 0) > 0;
}

// 反制「碳酸根打断回血」的酸（碳酸不行）
const HEAL_COUNTER_ACIDS = ['HydrogenIon', 'HydrogenChloride', 'SulfuricAcid', 'NitricAcid', 'NitrousAcid', 'SulfurousAcid'];
function isHealCounterAcid(kind) { return HEAL_COUNTER_ACIDS.indexOf(kind) >= 0; }

// 这张手牌能否用氢气反制当前待结算的动作
function canCounter(card) {
  if (!view || !view.Pending) return false;
  const pending = view.Pending;

  // 回血被打断时，回血者本人可以用氢离子 / 酸反制
  if (pending.ActorSeat === seat)
    return !!pending.HealBlocked && isHealCounterAcid(card.Kind);

  // 碳酸根 / 碳酸氢根：打断对手的亚铁离子 / 铜离子回血
  if ((card.Kind === 'CarbonateIon' || card.Kind === 'BicarbonateIon') &&
    !pending.IsAttack && (pending.Kind === 'FerrousIon' || pending.Kind === 'CopperIon') &&
    !pending.HealBlocked) return true;

  // 氢气：引爆氯气 / 引爆氟气 / 打断氧气回血
  if (card.IsHydrogenGas) {
    if (pending.IsAttack) return pending.Kind === 'Chlorine' || pending.Kind === 'Fluorine';
    return pending.Kind === 'Oxygen';
  }

  // 酶：抵消有机物（乙醇 / 乙醚）
  if (card.Kind === 'Enzyme') return pending.Kind === 'Ethanol' || pending.Kind === 'Ether';
  // 加热 / 高温 / 点燃：把乙醇挥发掉
  if ((card.Kind === 'Heating' || card.Kind === 'HighTemperature' || card.Kind === 'Ignition') &&
    !pending.IsAttack && pending.Kind === 'Ethanol') return true;
  // 加热 / 高温：把对手刚打出的酶变性，酶立即进弃牌区
  if ((card.Kind === 'Heating' || card.Kind === 'HighTemperature') &&
    !pending.IsAttack && pending.Kind === 'Enzyme') return true;
  // 氧气：抵消乙醚
  if (card.Kind === 'Oxygen') return !pending.IsAttack && pending.Kind === 'Ether';
  // 次氯酸根 / 硝酸根：破坏对手用亚铁离子回血
  if (card.Kind === 'Hypochlorite') return !pending.IsAttack && pending.Kind === 'FerrousIon';
  if (card.Kind === 'NitrateIon') return !pending.IsAttack && pending.Kind === 'FerrousIon';
  // 一氧化氮：阻止对手用氧气回血（无需点燃）
  if (card.Kind === 'NitricOxide') return !pending.IsAttack && pending.Kind === 'Oxygen';
  return false;
}

function needTargetPick() { return aliveOthers().length > 1; }

// ---------------- 渲染 ----------------

function render() {
  updateStatus();
  if (!view || !view.Players) return;

  const me = spectating ? null : view.Players[seat];
  if (!spectating && !me) return;

  const defending = !spectating && !!view.Pending && view.Pending.IsAttack && view.Pending.TargetSeat === seat;
  const countering = !spectating && !!view.Pending &&
    (view.Pending.ActorSeat !== seat || !!view.Pending.HealBlocked);
  const myTurn = !spectating && isMyTurn();
  els.myPanel.hidden = spectating;

  // 对手
  els.opponents.innerHTML = '';
  others().forEach((p) => {
    const el = document.createElement('div');
    el.className = 'oppCard' + (view.TurnSeat === p.Seat ? ' turn' : '') + (p.Eliminated ? ' out' : '');
    const backs = (spectateWatch && p.Hand && p.Hand.length)
      ? '<span class="muted" style="text-align:right">' + p.Hand.map((c) => (c.Formula || c.Name)).join('　') +
        '（' + p.Hand.length + ' 张）</span>'
      : '<span class="backCards">' + '<span class="backCard"></span>'.repeat(Math.max(0, p.HandCount)) + '</span>';
    el.innerHTML =
      '<div class="oppHead"><b>' + p.Name + '</b>' + backs + '</div>' +
      '<div class="hearts">' + hearts(p.HP, p.MaxHP) + '</div>' +
      '<div class="row">' + (p.Drunk ? '<span class="badge">醉酒</span>' : '') +
      (p.Character ? '<span class="badge">' + p.Character + '</span>' : '') +
      (p.CysticFibrosis ? '<span class="badge out">囊性纤维化</span>' : '') +
      (p.SkipTurns > 0 ? '<span class="badge">乙醚 ×' + p.SkipTurns + '</span>' : '') +
      (p.IdentityKnown && p.Identity ? '<span class="badge">' + identityName(p.Identity) + '</span>' : '') +
      (p.Eliminated ? '<span class="badge out">已出局</span>' : '') +
      (p.Connected === false ? '<span class="badge out">掉线</span>' : '') + '</div>';
    els.opponents.appendChild(el);
  });

  // 我的信息（观战时整块玩家面板隐藏）
  if (!spectating) {
    els.myName.textContent = me.Name + '（我）';
    els.myHearts.innerHTML = hearts(me.HP, me.MaxHP);
    const identityBadge = (me.IdentityKnown && me.Identity)
      ? '<span class="badge">身份：' + identityName(me.Identity) + '</span>' : '';
    const characterBadge = me.Character ? '<span class="badge">' + me.Character + '</span>' : '';
    els.myBadge.innerHTML = characterBadge + identityBadge +
      (me.CysticFibrosis ? '<span class="badge out">囊性纤维化：每回合扣 1 血</span>' : '') +
      (me.SkipTurns > 0 ? '<span class="badge">乙醚：还要跳过 ' + me.SkipTurns + ' 回合</span>' : '') +
      (me.Drunk ? '<span class="badge">醉酒：跳过下回合</span>' : '');
    els.myBadge.title = me.CharacterNote || '';
    els.discardLabel.textContent = '弃牌区：' + view.DiscardCount;
  }

  // 回合条
  if (view.Over) {
    els.turnBar.className = '';
    els.turnBar.textContent = '对局结束';
  } else if (myTurn) {
    els.turnBar.className = 'mine';
    els.turnBar.innerHTML = '你的回合　<span class="timer">' + Math.ceil(remaining()) +
      's</span>　本回合剩余：攻击牌 <b>' + (view.AttacksLeft || 0) + '/' + (view.AttacksPerTurnLimit || 3) +
      '</b>　反应 <b>' + (view.ReactionsLeft || 0) + '/' + (view.ReactionsPerTurnLimit || 5) + '</b>（反应不消耗回合）';
  } else {
    const cur = view.Players[view.TurnSeat];
    els.turnBar.className = '';
    els.turnBar.innerHTML = (cur ? cur.Name : '对手') + ' 的回合　<span class="timer">' +
      Math.ceil(remaining()) + 's</span>';
  }

  // 待结算条
  renderPending(defending);

  // 手牌与操作（观战者没有手牌，只旁观）
  if (!spectating) {
    els.hand.innerHTML = '';
    me.Hand.forEach((card) => {
      let actionable = false;
      if (!view.Over) {
        if (substituteMode) actionable = true; // 替代选牌期间所有手牌都可点
        else if (defending) actionable = canDefend(card);
        else if (countering) actionable = canCounter(card);
        else if (myTurn && !view.Pending) actionable = true;
      }
      els.hand.appendChild(cardEl(card, actionable, defending || countering));
    });
    if (!me.Hand.length)
      els.hand.innerHTML = '<div class="muted" style="align-self:center">手牌已出完</div>';

    // 反应与技能：可用性由服务端算好（客户端不重复规则）
    renderReactions(view.Reactions || [], view.Over);
    renderAbilities(view.Abilities || [], view.Over);

    // 跳过按钮：自己回合＝结束回合；对手动作待结算且我有资格响应＝放弃响应（立即结算）
    const canGiveUp = !!view.Pending && view.Pending.ActorSeat !== seat &&
      (!view.Pending.IsAttack || view.Pending.TargetSeat === seat);
    els.skipBtn.disabled = view.Over || (!myTurn && !canGiveUp);
    els.skipBtn.textContent = canGiveUp ? '放弃响应（立即结算）' : '结束回合';
    els.skipBtn.className = canGiveUp ? 'danger' : 'warn';
  }

  renderActionBar(me, defending, countering, myTurn);
  renderPlayArea();
  renderOverlay();
}

function renderPending(defending) {
  const pending = view.Pending;
  if (!pending) {
    els.pendingBar.hidden = true;
    return;
  }

  els.pendingBar.hidden = false;
  const actor = view.Players[pending.ActorSeat];
  const target = view.Players[pending.TargetSeat];
  const actorName = actor ? actor.Name : '对手';

  if (pending.IsAttack) {
    els.pendingBar.className = '';
    let hint;
    if (defending) {
      hint = '点手牌里的防御牌抵消，或点「放弃响应」立即结算';
      if (pending.Kind === 'Chlorine') hint += '（水稀释 1、氧气完全抵消、氢氧根抵挡 1；硫酸挡不了）';
      else if (pending.Kind === 'HydroxideIon') hint += '（用氢离子中和，氢氧根挡不了）';
      else if (pending.Kind === 'SulfuricAcid') hint += '（硫酸挡不了硫酸，需 2 张氢氧根）';
      else if (pending.Kind === 'HydrogenIon') hint += '（氢氧根可中和，硫酸无效）';
      else if (pending.Kind === 'CarbonMonoxide') hint += '（氧气完全防御；氧化铜+加热 / 铁的氧化物+高温 可还原掉）';
    }
    else hint = '等待对手响应…';
    if (!defending && pending.Kind === 'Chlorine' && canCounterAny()) hint = '你可以点氢气引爆（双方各受 3 点伤害）';
    if (!defending && pending.Kind === 'Fluorine' && canCounterAny()) hint = '你可以点氢气引爆（双方各受 5 点伤害）';

    els.pendingBar.innerHTML =
      '<span>' + actorName + ' 对 ' + (target ? target.Name : '?') + ' 打出 <b>' + pending.CardName +
      '</b>：剩余 <b>' + pending.PendingDamage + '</b> 点伤害</span>' +
      '<span class="timer">' + Math.ceil(pendingRemaining()) + 's</span><span>' + hint + '</span>';
  } else {
    els.pendingBar.className = 'heal';
    const hand = (view.Players[seat] && view.Players[seat].Hand) || [];
    const hasIgnition = hand.some((c) => c.Kind === 'Ignition');
    let hint;
    if (pending.Kind === 'Ethanol')
      hint = canCounterAny() ? '你可以点酶抵消，或点「加热 / 高温 / 点燃」把乙醇挥发掉，或点「放弃响应」' : '没有酶 / 加热 / 高温 / 点燃就挡不住了，可点「放弃响应」立即结算…';
    else if (pending.Kind === 'Ether')
      hint = canCounterAny() ? '你可以点酶抵消它的效果，或点「放弃响应」' : '没有酶就挡不住了，可点「放弃响应」立即结算…';
    else if (pending.Kind === 'Enzyme')
      hint = canCounterAny() ? '对手用酶抵消了有机物：点「加热 / 高温」烧掉这张酶，乙醇 / 乙醚会重新生效' : '等待结算，或点「放弃响应」立即结算…';
    else if (pending.Kind === 'FerrousIon' || pending.Kind === 'CopperIon') {
      if (pending.HealBlocked)
        hint = pending.ActorSeat === seat
          ? '你的回血被碳酸根 / 碳酸氢根打断了：可以点氢离子 / 除碳酸外的酸反制，否则到点回血失败'
          : '回血已被打断，等待对方是否用酸反制…';
      else if (pending.Kind === 'FerrousIon')
        hint = canCounterAny() ? '你可以点碳酸根 / 碳酸氢根打断回血（也可以用次氯酸根 / 硝酸根，对方反而扣 1 血）' : '等待结算，或点「放弃响应」立即结算…';
      else
        hint = canCounterAny() ? '你可以点碳酸根 / 碳酸氢根打断这次回血' : '等待结算，或点「放弃响应」立即结算…';
    }
    else
      hint = canCounterAny()
        ? (hasIgnition
          ? '你可以点氢气 + 点燃打断（生成水置入弃牌区），或点「放弃响应」'
          : '打断对手回血还需要额外消耗 1 张点燃（你手上没有）')
        : '等待结算，或点「放弃响应」立即结算…';
    if (pending.Kind === 'Enzyme') {
      els.pendingBar.innerHTML =
        '<span>' + actorName + ' 用 <b>酶</b> 抵消了有机物（酶还在其手上）</span>' +
        '<span class="timer">' + Math.ceil(pendingRemaining()) + 's</span><span>' + hint + '</span>';
      return;
    }

    const actionText = pending.Kind === 'Oxygen' ? ' 正用 '
      : pending.Kind === 'FerrousIon' ? ' 正用 '
        : pending.Kind === 'CopperIon' ? ' 正用 '
        : ' 对 ' + ((view.Players[pending.TargetSeat] || {}).Name || '对手') + ' 打出 ';
    const suffix = pending.Kind === 'Oxygen' || pending.Kind === 'FerrousIon' || pending.Kind === 'CopperIon' ? ' 回血' : '';
    els.pendingBar.innerHTML =
      '<span>' + actorName + actionText + '<b>' + pending.CardName + '</b>' + suffix + '</span>' +
      '<span class="timer">' + Math.ceil(pendingRemaining()) + 's</span><span>' + hint + '</span>';
  }
}

function canCounterAny() {
  if (!view || !view.Players[seat]) return false;
  return view.Players[seat].Hand.some((c) => canCounter(c));
}

function cardEl(card, actionable, highlight) {
  const el = document.createElement('div');
  el.className = 'card ' + card.Kind +
    (actionable ? ' actionable' : ' disabled') +
    (highlight && (canDefend(card) || canCounter(card)) ? ' defendHint' : '') +
    (selectedCardId === card.Id ? ' selected' : '') +
    (substituteMode && substituteMode.selected.indexOf(card.Id) >= 0 ? ' selected' : '');

  const stats = [];
  if (card.Damage) stats.push('伤害 ' + card.Damage);
  if (card.Defense) stats.push('可挡 ' + card.Defense);
  if (card.Kind === 'HydrogenIon') stats.push('可中和氢氧根');
  if (card.Kind === 'HydroxideIon') stats.push('挡不了氢氧根');
  if (card.Kind === 'SulfuricAcid') stats.push('挡不了硫酸/氯气/氢离子');
  if (card.Heal) stats.push('回血 ' + card.Heal);
  if (card.ChlorineDilution) stats.push('稀释氯气 ' + card.ChlorineDilution);
  if (card.NegatesChlorine) stats.push('抵消氯气');
  if (card.CausesDrunk) stats.push('让对方醉酒');
  if (card.IsHydrogenGas) stats.push('可引爆氯气/打断回血');
  if (card.UsesLeft >= 0) stats.push('可用 ' + card.UsesLeft + ' 次');
  if (card.SkipTurns > 0) stats.push('跳过 ' + card.SkipTurns + ' 回合');
  if (card.Kind === 'Enzyme') stats.push('抵消有机物');
  if (card.IsReagent) stats.push('试剂');
  if (card.TurnsLeft >= 0) stats.push(card.Kind === 'FerrousCarbonate'
    ? ('还剩 ' + card.TurnsLeft + ' 回合转化')
    : ('还剩 ' + card.TurnsLeft + ' 回合氧化'));

  el.title = card.Note || '';

  el.innerHTML =
    '<div class="formula">' + (card.Formula || card.Name) + '</div>' +
    '<div class="cname">' + card.Name + '</div>' +
    '<div class="stats">' + stats.join(' · ') + '</div>';

  if (actionable) el.onclick = () => onCardClick(card);
  return el;
}

function onCardClick(card) {
  if (!view || view.Over) return;

  // 民间科学家替代：点手牌切换选中（最多选 need 张）
  if (substituteMode) {
    const index = substituteMode.selected.indexOf(card.Id);
    if (index >= 0)
      substituteMode.selected.splice(index, 1);
    else if (substituteMode.selected.length < substituteMode.need)
      substituteMode.selected.push(card.Id);
    render();
    return;
  }

  // 防御 / 反制：点击立即生效
  if (canDefend(card)) { send({ type: 'action', kind: 'defend', cardId: card.Id }); return; }
  if (canCounter(card)) { send({ type: 'action', kind: 'counter', cardId: card.Id }); return; }

  // 自己的回合：选中卡牌 → 下方出现可选动作
  selectedCardId = selectedCardId === card.Id ? 0 : card.Id;
  render();
}

function renderActionBar(me, defending, countering, myTurn) {
  els.actionBar.innerHTML = '';

  // 民间科学家替代：选牌 → 确认 / 取消
  if (substituteMode) {
    const info = document.createElement('span');
    info.className = 'muted';
    info.textContent = '🔬 选择要弃掉的手牌（已选 ' + substituteMode.selected.length + '/' +
      substituteMode.need + '，点手牌切换）';
    els.actionBar.appendChild(info);

    const confirm = document.createElement('button');
    confirm.className = 'primary';
    confirm.textContent = '确认替代并反应';
    confirm.disabled = substituteMode.selected.length !== substituteMode.need;
    confirm.onclick = () => {
      const reactionId = substituteMode.reactionId;
      const ids = substituteMode.selected.slice();
      substituteMode = null;
      send({ type: 'action', kind: 'react', reactionId: reactionId, substituteCardIds: ids });
    };
    els.actionBar.appendChild(confirm);

    const cancel = document.createElement('button');
    cancel.textContent = '取消替代';
    cancel.onclick = () => { substituteMode = null; render(); };
    els.actionBar.appendChild(cancel);
    return;
  }

  if (!me || view.Over) return;

  // 致命一击自救：舍 1 张回血牌挡下这次伤害（血量变 1，每局限 1 次）
  if (view.Pending && view.Pending.IsAttack && view.Pending.TargetSeat === seat &&
      !me.LastStandUsed && me.HP - view.Pending.PendingDamage <= 0) {
    const healers = (me.Hand || []).filter((c) => c.Heal > 0);
    if (healers.length) {
      const info = document.createElement('span');
      info.className = 'muted';
      info.textContent = '💀 这次攻击致命！可以舍 1 张回血牌挡下（血量变 1，每局限一次）：';
      els.actionBar.appendChild(info);
      healers.forEach((c) => {
        const b = document.createElement('button');
        b.className = 'danger';
        b.textContent = '用 ' + c.Name + ' 拼死抵挡';
        b.onclick = () => send({ type: 'action', kind: 'laststand', cardId: c.Id });
        els.actionBar.appendChild(b);
      });
      return;
    }
  }

  if (defending || countering) {
    els.actionBar.innerHTML = '<span class="muted">点高亮的防御/氢气牌即可响应</span>';
    return;
  }
  if (!myTurn || view.Pending) return;

  const card = me.Hand.find((c) => c.Id === selectedCardId);
  if (!card) {
    els.actionBar.innerHTML = '<span class="muted">点一张手牌查看可用操作</span>';
    return;
  }

  const targets = aliveOthers();
  const addBtn = (label, cls, onClick) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.onclick = () => { selectedCardId = 0; onClick(); };
    els.actionBar.appendChild(b);
  };

  if (card.Kind === 'Water' || card.Kind === 'Oxygen') {
    addBtn('打出 ' + card.Name + '（回血 ' + card.Heal + '）', 'primary',
      () => send({ type: 'action', kind: 'playheal', cardId: card.Id }));
    return;
  }

  if (card.CanAttack || card.CausesDrunk || card.SkipTurns > 0) {
    if (!targets.length) { els.actionBar.innerHTML = '<span class="muted">没有可攻击的对手</span>'; return; }
    if (targets.length === 1) {
      const label = card.CausesDrunk ? ('让 ' + targets[0].Name + ' 醉酒')
        : card.SkipTurns > 0 ? ('让 ' + targets[0].Name + ' 跳过 ' + card.SkipTurns + ' 回合（可被氧气抵消）')
          : ('对 ' + targets[0].Name + ' 使用 ' + card.Name);
      addBtn(label, 'primary',
        () => send({ type: 'action', kind: 'attack', cardId: card.Id, target: targets[0].Seat }));
    } else {
      const label = document.createElement('span');
      label.className = 'muted';
      label.textContent = '选择目标：';
      els.actionBar.appendChild(label);
      targets.forEach((t) => addBtn(t.Name + '（' + t.HP + '♥）', 'primary',
        () => send({ type: 'action', kind: 'attack', cardId: card.Id, target: t.Seat })));
    }
    addBtn('取消', '', () => { });
    return;
  }

  if (card.IsReagent) {
    els.actionBar.innerHTML = '<span class="muted">' + (card.Note || '试剂：只能在反应中被消耗') + '</span>';
    return;
  }

  if (card.IsHydrogenGas) {
    els.actionBar.innerHTML = '<span class="muted">氢气不主动出牌：用于引爆对手的氯气、配合点燃打断对手回血，或与氧气在手牌中生成水</span>';
    return;
  }

  els.actionBar.innerHTML = '<span class="muted">' + (card.Note || '这张牌暂时不能出') + '</span>';
}

// ---------------- 反应 / 技能面板 ----------------

// 「条件不足的反应」面板是否展开：跨渲染保留，避免每次状态刷新又缩回去
let reactionDetailsOpen = false;

function renderReactions(reactions, over) {
  els.reactionPanel.innerHTML = '';
  if (over || !reactions.length) return;
  const ready = reactions.filter((r) => r.Available);
  const blocked = reactions.filter((r) => !r.Available);

  ready.forEach((r) => {
    // 伤害型反应（硝酸根 + 加热 这类「打出即攻击」）需要先选一个对手
    if (r.Damage > 0) {
      const label = document.createElement('span');
      label.className = 'muted';
      label.textContent = '⚗ ' + reactionLabel(r) + '　选择目标：';
      els.reactionPanel.appendChild(label);
      others().forEach((p) => {
        if (p.Eliminated) return;
        const tb = document.createElement('button');
        tb.className = 'primary';
        tb.textContent = p.Name;
        tb.onclick = () => send({ type: 'action', kind: 'react', reactionId: r.Id, target: p.Seat });
        els.reactionPanel.appendChild(tb);
      });
      return;
    }

    const b = document.createElement('button');
    b.className = 'primary';
    b.textContent = '⚗ ' + reactionLabel(r);
    b.title = '消耗：' + r.Cost + '　产出：' + r.Result;
    b.onclick = () => send({ type: 'action', kind: 'react', reactionId: r.Id });
    els.reactionPanel.appendChild(b);
  });

  // 民间科学家：条件不足的反应改由玩家自己挑要弃的牌
  blocked.forEach((r) => {
    if (!r.SubstituteCost) return;
    const b = document.createElement('button');
    b.className = 'warn';
    b.textContent = '⚗ 选牌替代（需弃 ' + r.SubstituteCost + ' 张）：' + reactionLabel(r);
    b.onclick = () => {
      const hand = (view.Players[seat] || {}).Hand || [];
      if (hand.length < r.SubstituteCost) { log('手牌不够，无法替代', 'err'); return; }
      substituteMode = { reactionId: r.Id, need: r.SubstituteCost, selected: [] };
      render();
    };
    els.reactionPanel.appendChild(b);
  });

  if (!blocked.length) return;

  const details = document.createElement('details');
  details.style.width = '100%';
  details.open = reactionDetailsOpen;                 // 保持展开/收起状态
  details.ontoggle = () => { reactionDetailsOpen = details.open; };
  details.innerHTML =
    '<summary class="muted" style="cursor:pointer">条件不足的反应 ' + blocked.length + ' 种（点开查看缺什么）</summary>' +
    '<div class="muted" style="line-height:1.8;margin-top:6px;text-align:left">' +
    blocked.map((r) => '· ' + reactionLabel(r) + '　<span class="warnText">' + (r.Hint || '条件不足') + '</span>').join('<br>') +
    '</div>';
  els.reactionPanel.appendChild(details);
}

/** 反应按钮显示的名字：默认化学式，没给化学式（或无化学式的特殊牌）就用中文名 */
function reactionLabel(r) {
  return reactionFormula && r.FormulaName ? r.FormulaName : r.Name;
}

function applyReactionFormulaUi() {
  els.reactionPanel.classList.toggle('formulaMode', reactionFormula);
  const on = $('reactionFormulaOn');
  const off = $('reactionFormulaOff');
  if (on) on.classList.toggle('active', reactionFormula);
  if (off) off.classList.toggle('active', !reactionFormula);
}

function identityName(id) {
  switch (id) {
    case 'HeadTeacher': return '班主任 🎓';
    case 'Troublemaker': return '捣蛋鬼 😈';
    case 'GoodStudent': return '好学生 📚';
    case 'FenceSitter': return '墙头草 🌾';
    default: return id || '';
  }
}

function renderAbilities(abilities, over) {
  els.abilityBar.innerHTML = '';
  if (over || !abilities.length) return;

  abilities.forEach((a) => {
    // 需要选目标的技能（查验身份 / 让对手患囊性纤维化）
    if (a.Id === 'peek' || a.Id === 'cystic_fibrosis') {
      const head = a.Id === 'peek' ? '🔍 查验身份' : '🧬 让对手患囊性纤维化（消耗 3 张氯离子）';
      const label = document.createElement('span');
      label.className = 'muted';
      label.textContent = a.Available ? (head + '，选择目标：') : (head + '（' + (a.Hint || '暂不可用') + '）');
      els.abilityBar.appendChild(label);

      if (a.Available) {
        others().forEach((p) => {
          if (p.Eliminated) return;
          const b = document.createElement('button');
          b.className = 'primary';
          b.textContent = p.Name;
          b.onclick = () => send({ type: 'action', kind: 'ability', abilityId: a.Id, target: p.Seat });
          els.abilityBar.appendChild(b);
        });
      }
      return;
    }

    const b = document.createElement('button');
    b.textContent = '⚡ ' + a.Name;
    if (a.Available) {
      b.className = 'primary';
      b.onclick = () => send({ type: 'action', kind: 'ability', abilityId: a.Id });
    } else {
      b.disabled = true;
      b.title = a.Hint || '暂不可用';
    }
    els.abilityBar.appendChild(b);
  });
}

function renderOverlay() {
  els.againBtn.textContent = (spectating || surrendered) ? '返回大厅' : '再来一局';

  if (!view.Over) {
    els.overlay.hidden = true;
    return;
  }

  els.overlay.hidden = false;

  // 身份局：按阵营显示结果，并公开所有人身份
  if (view.IdentitiesEnabled && view.WinnerCamp) {
    const campText = view.WinnerCamp === 'Good' ? '🎓 好人阵营获胜！'
      : view.WinnerCamp === 'Bad' ? '😈 坏人阵营获胜！'
        : view.WinnerCamp === 'FenceSitter' ? '🌾 其他玩家全部出局，墙头草独自存活，获胜！'
          : '⚖ 平局（班主任存活满 ' + (view.TurnCount || 50) + ' 回合）';
    const myIdentity = view.Players[seat] ? view.Players[seat].Identity : '';
    const campOf = (id) => (id === 'HeadTeacher' || id === 'GoodStudent') ? 'Good'
      : (id === 'Troublemaker' ? 'Bad' : '');
    // 主动认输的一律算输，哪怕最后赢的是自己这边
    const win = !spectating && !surrendered && (view.WinnerCamp === 'FenceSitter'
      ? myIdentity === 'FenceSitter'
      : campOf(myIdentity) === view.WinnerCamp);
    const roles = view.Players.map((p) => p.Name + '：' + identityName(p.Identity)).join('　');

    els.overText.innerHTML = campText +
      '<div class="muted" style="font-size:14px;margin-top:10px">' +
      (spectating ? '' : (surrendered ? '你已主动退出本局，判负　' : (win ? '你在获胜阵营　' : '你不在获胜阵营　'))) + roles + '</div>';
    els.overText.style.color = win ? 'var(--gold)' : 'var(--red)';
    return;
  }

  if (spectating) {
    const winner = view.Players.find((p) => p.Seat === view.WinnerSeat);
    els.overText.textContent = winner ? ('🏆 ' + winner.Name + ' 获胜') : '平局';
    els.overText.style.color = 'var(--gold)';
    return;
  }

  // 主动认输：不管最后谁赢，本局都判我输
  if (surrendered) {
    els.overText.innerHTML = '🙌 你已认输（判负）' +
      '<div class="muted" style="font-size:14px;margin-top:10px">你主动退出了本局</div>';
    els.overText.style.color = 'var(--red)';
    return;
  }

  const win = view.WinnerSeat === seat;
  if (view.WinnerSeat < 0) els.overText.textContent = '平局';
  else els.overText.textContent = win ? '🎉 你赢了！' : '💧 你输了…';
  els.overText.style.color = win ? 'var(--gold)' : 'var(--red)';
}

function updateTimers() {
  if (!view || view.Over || els.game.hidden) return;
  const turnTimer = els.turnBar.querySelector('.timer');
  if (turnTimer) turnTimer.textContent = Math.ceil(remaining()) + 's';
  const pendingTimer = els.pendingBar.querySelector('.timer');
  if (pendingTimer && view.Pending) pendingTimer.textContent = Math.ceil(pendingRemaining()) + 's';
}

// ---------------- 聊天 ----------------

const CHAT_MAX = 50; // 与服务端 Chat.MaxLength 保持一致
const CHAT_EMOJIS = ['😀', '😂', '😅', '😭', '😡', '😱', '🤔', '👍', '👎', '🎉', '💧', '🔥', '❤️', '💀'];

function showChat(where) {
  els.chat.hidden = false;
  els.chatWhere.textContent = where || '';
}

function hideChat() {
  els.chat.hidden = true;
  els.chatLog.innerHTML = '';
  els.chatInput.value = '';
  updateChatCount();
}

function appendChat(msg) {
  const div = document.createElement('div');
  if (msg.system) div.className = 'sys';
  else if (msg.spectator) div.className = 'spec';
  else if (!spectating && msg.seat === seat) div.className = 'me';

  const who = msg.system ? '' : ((msg.name || '玩家') + (msg.spectator ? '（观战）' : '') + '：');
  div.textContent = who + (msg.text || '');
  els.chatLog.appendChild(div);
  els.chatLog.scrollTop = els.chatLog.scrollHeight;
  while (els.chatLog.childElementCount > 200) els.chatLog.removeChild(els.chatLog.firstChild);

  if (els.chat.classList.contains('collapsed'))
    els.chatToggle.textContent = '展开 •';
}

function countChars(text) { return Array.from(text || '').length; }

function updateChatCount() {
  els.chatCount.textContent = countChars(els.chatInput.value) + '/' + CHAT_MAX;
}

function submitChat() {
  const text = (els.chatInput.value || '').replace(/\s+/g, ' ').trim();
  if (!text) return;
  if (countChars(text) > CHAT_MAX) {
    log('消息不能超过 ' + CHAT_MAX + ' 个字', 'err');
    return;
  }
  send({ type: 'chat', text });
  els.chatInput.value = '';
  updateChatCount();
}

// 退出房间/观战，回到大厅（聊天栏一并收起）
function leaveToLobby(skipSend) {
  if (!skipSend) send({ type: 'leave' });
  view = null; room = null; seat = -1; selectedCardId = 0; spectating = false;
  spectateWatch = false;
  substituteMode = null;
  updateSpectateUi();
  setInGame(false);
  els.overlay.hidden = true;
  els.game.hidden = true;
  els.lobby.hidden = false;
  els.myPanel.hidden = false;
  els.waitingBox.hidden = true;
  els.againBtn.textContent = '再来一局';
  resetSurrenderUi();
  hideChat();
  showPage('play');
}

/** 新一局开始时把「已认输」状态与退出按钮恢复原样 */
function resetSurrenderUi() {
  surrendered = false;
  if (els.quitBtn) {
    els.quitBtn.disabled = false;
    els.quitBtn.textContent = '⏏ 退出对局';
  }
}

// 观战模式相关的界面状态：聊天模式可打字，观战模式只能发表情
function updateSpectateUi() {
  els.modeBtn.hidden = !spectating;
  els.modeBtn.textContent = spectateWatch ? '👁 观战模式（看牌·只能发表情）' : '💬 聊天模式（看不到牌）';
  els.chatInputRow.hidden = spectating && spectateWatch;
  els.chatModeHint.hidden = !(spectating && spectateWatch);
  if (spectating) {
    showChat('房间 ' + room + (spectateWatch ? ' · 观战模式' : ' · 聊天模式'));
    els.chatWhere.textContent = spectateWatch ? '房间 ' + room + ' · 只能发表情' : '房间 ' + room + ' · 聊天模式';
  }
}

// ---------------- 主界面：三页切换 / 弹窗 / 设置 ----------------

/** 三个页面：主界面 / 开始游戏 / 赞赏（对局页 #game 不在此列，仍由服务端消息切换） */
const PAGE_IDS = { home: 'pageHome', play: 'pagePlay', reward: 'pageReward' };
let currentPage = '';

function pageFromHash() {
  const name = (location.hash || '').replace(/^#\/?/, '').trim().toLowerCase();
  return PAGE_IDS[name] ? name : 'home';
}

function showPage(name, opts) {
  if (!PAGE_IDS[name]) name = 'home';
  currentPage = name;
  Object.keys(PAGE_IDS).forEach((p) => {
    const el = $(PAGE_IDS[p]);
    if (el) el.hidden = p !== name;
  });
  const want = '#/' + name;
  if (!(opts && opts.silent) && location.hash !== want) {
    try { history.pushState(null, '', want); } catch (e) { location.hash = want; }
  }
  window.scrollTo(0, 0);
}

/** 对局中给 body 加 in-game，顶栏据此收起「返回主界面」入口 */
function setInGame(inGame) {
  document.body.classList.toggle('in-game', !!inGame);
}

// ---- 弹窗 ----
function syncModalState() {
  const anyOpen = !!document.querySelector('.modal:not([hidden])');
  document.body.classList.toggle('modal-open', anyOpen);
}

function openModal(id) {
  const m = $(id);
  if (!m) return;
  m.hidden = false;
  syncModalState();
}

function closeModal(id) {
  const m = $(id);
  if (m) m.hidden = true;
  syncModalState();
}

function closeAllModals() {
  document.querySelectorAll('.modal').forEach((m) => { m.hidden = true; });
  syncModalState();
}

// ---- 难度：隐藏的 select 是唯一数据源，所有难度按钮与它同步 ----
const DIFF_DESC = {
  easy: '简单：机器人出牌比较随意，适合先熟悉卡牌与反应。',
  normal: '普通：机器人会判断威胁、留一点防御牌，先手概率 50%。',
  hard: '困难：机器人更会算牌、卡节奏，先手概率 25%，摸牌也更狠。',
};
const DIFF_VALUES = ['easy', 'normal', 'hard'];

function setDifficulty(value) {
  const sel = els.botDifficulty;
  if (!sel) return;
  const v = DIFF_VALUES.indexOf(value) >= 0 ? value : 'normal';
  sel.value = v;
  document.querySelectorAll('.diffBtn').forEach((b) => {
    b.classList.toggle('active', b.dataset.value === v);
  });
  const desc = $('diffDesc');
  if (desc) desc.textContent = DIFF_DESC[v] || '';
  try { safeStorage.setItem('cardgame.difficulty', v); } catch (e) { /* 忽略 */ }
}

// ---- 观战模式：明牌 / 聊天（隐藏的 select 同步给协议层） ----
function setSpectateMode(mode) {
  const sel = els.spectateMode;
  if (!sel) return;
  const v = mode === 'watch' ? 'watch' : 'chat';
  sel.value = v;
  document.querySelectorAll('.specBtn').forEach((b) => {
    b.classList.toggle('active', b.dataset.spec === v);
  });
}

// ---- 绑定：页面入口 ----
$('menuPlay').onclick = () => showPage('play');
$('menuChar').onclick = () => openModal('charModal');
$('menuSound').onclick = () => openModal('soundModal');
$('menuDiff').onclick = () => openModal('diffModal');
$('menuStats').onclick = () => openModal('statsModal');
$('menuReward').onclick = () => showPage('reward');
$('brandHome').onclick = () => showPage('home');
$('charOpenBtn').onclick = () => openModal('charModal');
$('settingsBtn').onclick = () => openModal('settingsModal');
$('openSettingsBtn').onclick = () => openModal('settingsModal');

document.querySelectorAll('[data-back]').forEach((b) => {
  b.onclick = () => showPage(b.dataset.back || 'home');
});

document.querySelectorAll('.diffBtn').forEach((b) => {
  b.onclick = () => setDifficulty(b.dataset.value);
});

document.querySelectorAll('.specBtn').forEach((b) => {
  b.onclick = () => setSpectateMode(b.dataset.spec);
});

els.botDifficulty.onchange = () => setDifficulty(els.botDifficulty.value);
els.spectateMode.onchange = () => setSpectateMode(els.spectateMode.value);

// ---- 弹窗关闭 ----
document.querySelectorAll('.modal').forEach((m) => {
  m.addEventListener('click', (e) => { if (e.target === m) closeModal(m.id); });
});
document.querySelectorAll('[data-close]').forEach((b) => {
  b.onclick = () => closeModal(b.dataset.close);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeAllModals();
});

// 连接设置：恢复默认地址并重连
$('resetServerBtn').onclick = () => {
  try { safeStorage.removeItem('cardgame.server'); } catch (e) { /* 忽略 */ }
  els.serverUrl.value = defaultWsUrl();
  connect();
  closeModal('settingsModal');
};

// 设置：反应界面显示化学式 / 中文名字
$('reactionFormulaOn').onclick = () => {
  reactionFormula = true;
  safeStorage.setItem('cardgame.reactionFormula', 'on');
  applyReactionFormulaUi();
  if (view) render();
};
$('reactionFormulaOff').onclick = () => {
  reactionFormula = false;
  safeStorage.setItem('cardgame.reactionFormula', 'off');
  applyReactionFormulaUi();
  if (view) render();
};
applyReactionFormulaUi();

// 浏览器前进/后退与手动改 hash 都能切页
window.addEventListener('popstate', () => showPage(pageFromHash(), { silent: true }));
window.addEventListener('hashchange', () => showPage(pageFromHash(), { silent: true }));

setDifficulty(safeStorage.getItem('cardgame.difficulty') || 'normal');
setSpectateMode('chat');
showPage(pageFromHash(), { silent: true });

// ---------------- 按钮 ----------------

function copyInvite() {
  if (!room) { log('当前没有房间', 'err'); return; }
  const link = location.origin + '/?room=' + encodeURIComponent(room);
  const ok = () => log('邀请链接已复制，发给朋友即可加入房间 ' + room + '：' + link);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(link).then(ok).catch(() => prompt('复制这个链接发给朋友：', link));
  } else {
    prompt('复制这个链接发给朋友：', link);
  }
}

function requireSafetyBeforeStart(action) {
  if (!window.HuaxueshaSafety || typeof window.HuaxueshaSafety.requireGame !== 'function') {
    if (els.status) els.status.textContent = '安全提示未加载，本局未开始。请刷新页面后重试。';
    return false;
  }
  return window.HuaxueshaSafety.requireGame(action);
}

els.connectBtn.onclick = connect;
els.quickBtn.onclick = () => requireSafetyBeforeStart(() => send({ type: 'quick', character: myCharacter }));
els.botBtn.onclick = () => requireSafetyBeforeStart(() => send({ type: 'create_bot', players: 2, difficulty: botDifficulty(), character: myCharacter }));
els.bot2Btn.onclick = () => requireSafetyBeforeStart(() => send({ type: 'create_bot', players: 3, difficulty: botDifficulty(), character: myCharacter }));
els.bot3Btn.onclick = () => requireSafetyBeforeStart(() => send({ type: 'create_bot', players: 4, difficulty: botDifficulty(), character: myCharacter }));
els.create2Btn.onclick = () => requireSafetyBeforeStart(() => send({ type: 'create', room: (els.createCode.value || '').trim().toUpperCase(), players: 2, character: myCharacter }));
els.create3Btn.onclick = () => requireSafetyBeforeStart(() => send({ type: 'create', room: (els.createCode.value || '').trim().toUpperCase(), players: 3, character: myCharacter }));
els.create4Btn.onclick = () => requireSafetyBeforeStart(() => send({ type: 'create', room: (els.createCode.value || '').trim().toUpperCase(), players: 4, character: myCharacter }));
els.joinBtn.onclick = () => {
  const code = (els.roomInput.value || '').trim().toUpperCase();
  if (code) requireSafetyBeforeStart(() => send({ type: 'join', room: code, character: myCharacter }));
};
els.copyBtn.onclick = copyInvite;
els.copyBtn2.onclick = copyInvite;
els.cancelBtn.onclick = () => {
  leaveToLobby();
  log('已退出房间');
};
// 反应与技能按钮由 renderReactions / renderAbilities 动态生成（服务端下发可用性）
els.skipBtn.onclick = () => send({ type: 'action', kind: 'skip' });
// 退出对局：只有玩家亲自点按钮才会认输（挂机/掉线由服务端交给机器人，不算退出）
els.quitBtn.onclick = () => {
  if (!view || view.Over || spectating) return;
  openModal('quitModal');
};
els.confirmQuitBtn.onclick = () => {
  closeModal('quitModal');
  if (surrendered) return;
  surrendered = true;
  els.quitBtn.disabled = true;
  els.quitBtn.textContent = '退出中…';
  send({ type: 'action', kind: 'surrender' });
};
els.againBtn.onclick = () => {
  const wasSurrendered = surrendered;
  const wasSpectating = spectating;
  leaveToLobby();
  if (!wasSpectating && !wasSurrendered) {
    requireSafetyBeforeStart(() => send({ type: 'quick' }));
  }
};

// 聊天栏
els.chatSend.onclick = submitChat;
els.chatInput.oninput = updateChatCount;
els.chatInput.onkeydown = (e) => {
  if (e.key === 'Enter') { e.preventDefault(); submitChat(); }
};
els.chatToggle.onclick = () => {
  const collapsed = els.chat.classList.toggle('collapsed');
  els.chatToggle.textContent = collapsed ? '展开' : '收起';
};

// 观战入口：凭房间码观战（列表里的「观战」按钮走同一个协议，但带 fromList 标记）
els.spectateBtn.onclick = () => {
  const code = (els.spectateCode.value || '').trim().toUpperCase();
  if (!code) { log('请输入房间码，或从下面的房间列表点「观战」', 'err'); return; }
  send({ type: 'spectate', room: code, mode: els.spectateMode.value });
};
els.spectateCode.onkeydown = (e) => { if (e.key === 'Enter') els.spectateBtn.click(); };

// 观战者在对局中切换「聊天模式 / 观战模式」
els.modeBtn.onclick = () => {
  send({ type: 'spectate_mode', mode: spectateWatch ? 'chat' : 'watch' });
};

CHAT_EMOJIS.forEach((emoji) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = emoji;
  b.title = '发送表情 ' + emoji;
  b.onclick = () => send({ type: 'chat', text: emoji });
  els.chatEmoji.appendChild(b);
});
updateChatCount();

els.nameInput.value = safeStorage.getItem('cardgame.name') || '';
els.nameInput.onchange = () => {
  const name = els.nameInput.value.trim();
  safeStorage.setItem('cardgame.name', name);
  // 昵称改了要重新告诉服务端；对局中不允许改名（会影响其他人的界面）
  if (name && connected && !room) send({ type: 'hello', name, clientId: CLIENT_ID });
};
// 第三方平台（B站 Toy / 小红书）没有同源服务端，固定用正式服，不受旧缓存设置影响
const canSaveServer = (location.protocol === 'http:' || location.protocol === 'https:') && isOwnHost(location.hostname);
const savedWsUrl = canSaveServer ? sanitizeWsUrl(safeStorage.getItem('cardgame.server')) : '';
if (canSaveServer && !savedWsUrl) safeStorage.removeItem('cardgame.server'); // 清掉被忽略的脏地址，免得每次刷新都提示
els.serverUrl.value = savedWsUrl || defaultWsUrl();
els.serverUrl.onchange = () => safeStorage.setItem('cardgame.server', els.serverUrl.value.trim());

// 音效开关：顶栏小喇叭与弹窗里的按钮、音量标签共用一处状态
function syncSoundUi() {
  if (els.soundBtn) {
    els.soundBtn.textContent = soundOn ? '🔊 音效：开' : '🔇 音效：关';
    els.soundBtn.classList.toggle('off', !soundOn);
  }
  const quick = $('quickSoundBtn');
  if (quick) {
    quick.textContent = soundOn ? '🔊' : '🔇';
    quick.title = soundOn ? '音效已开（点击关闭）' : '音效已关（点击打开）';
  }
  const label = $('volLabel');
  if (label) label.textContent = volumePercent + '%';
}

els.soundBtn.onclick = () => {
  soundOn = !soundOn;
  safeStorage.setItem('cardgame.sound', soundOn ? 'on' : 'off');
  syncSoundUi();
  if (soundOn) { unlockAudio(); SFX.drop(); }
};
$('quickSoundBtn').onclick = () => els.soundBtn.click();
$('soundTestBtn').onclick = () => {
  unlockAudio();
  applyVolume(volumePercent);
  SFX.drop();
};
syncSoundUi();

// 音量滑块：0~100，默认 10（现有音量 = 最高音量的 10%）
if (els.volSlider) {
  els.volSlider.value = String(volumePercent);
  els.volSlider.title = '音量：' + volumePercent + '%';
  els.volSlider.oninput = () => {
    applyVolume(Number(els.volSlider.value));
    els.volSlider.title = '音量：' + volumePercent + '%';
    syncSoundUi();
  };
  els.volSlider.onchange = () => {
    safeStorage.setItem('cardgame.volume', String(volumePercent));
    if (soundOn) { unlockAudio(); applyVolume(volumePercent); SFX.drop(); }
  };
}
// 浏览器要求先有用户手势才允许播放声音：首次点击/按键时解锁音频
document.addEventListener('pointerdown', unlockAudio, { once: true });
document.addEventListener('keydown', unlockAudio, { once: true });

loadStats();
renderStats();

els.orientBtn.onclick = () => {
  landscapeMode = !landscapeMode;
  safeStorage.setItem('cardgame.landscape', landscapeMode ? 'on' : 'off');
  applyOrientation();
  if (view) render();   // 立即按新布局重排一次
};
applyOrientation();

setInterval(updateTimers, 250);
updateStatus();

// 不管页面是 https / http 还是 file://（B站 Toy 的 WebView），都自动连一次：
// 自有域名同源 /ws；第三方静态托管 / file:// 连回 wss://huaxuesha.com/ws
try { connect(); } catch (e) { log('连接失败：' + e.message, 'err'); }
