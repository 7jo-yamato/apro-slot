"use strict";

const SYMBOL_LABELS = {
  seven: "赤7",
  clock: "紫時計",
  bar: "BAR",
  cherry: "チェリー",
  gear: "歯車",
  replay: "リプレイ",
  bell: "ベル",
  blank: "ブランク",
};

// 参考配列を元にユーザーが調整したAPRO SLOTの現行配列。
// 配列の先頭がリール配列表の1番（下端）、末尾が21番（上端）。
const REEL_LAYOUTS = [
  ["replay", "gear", "bell", "clock", "cherry", "replay", "bell", "clock", "clock", "clock", "replay", "gear", "bell", "bar", "cherry", "replay", "bell", "seven", "gear", "replay", "blank"],
  ["replay", "cherry", "gear", "cherry", "bell", "replay", "clock", "blank", "bell", "replay", "cherry", "bar", "bell", "replay", "seven", "gear", "cherry", "bell", "replay", "cherry", "bell"],
  ["replay", "gear", "bell", "clock", "replay", "bar", "bell", "cherry", "replay", "bell", "gear", "seven", "cherry", "replay", "bell", "gear", "blank", "replay", "bar", "bell", "cherry"],
];

// 設定別の抽選テーブル（65536分の置数）。バーサスリヴァイズの解析値を本機の役へ置き換えた（2026-11-23）。
// 対応：ベルA/B→ベルA/B（3枚掛け）、スイカA+B→歯車、X-BIG→時計BIG、赤7BIG→赤7 BIG。
// チェリーA（順押し・ハサミで右中段リプレイ）は払い出しのみでボーナスと重複しない。
// チェリーB（同・右中段ベル）はボーナス重複の相手になる。
// single はボーナス単独、overlap は小役と重複するボーナス。設定5の赤7単独は解析表が空欄のため合算から逆算。
const SETTING_TABLES = {
  1: { bell: 9148, gear: 1180, cherryA: 550, cherryB: 1166, replay: 8978,
    single: { "big-clock": 43, "big-seven": 19, regular: 45 }, overlap: { "big-clock": 69, "big-seven": 93, regular: 130 } },
  2: { bell: 9216, gear: 1228, cherryA: 550, cherryB: 1136, replay: 8978,
    single: { "big-clock": 44, "big-seven": 20, regular: 50 }, overlap: { "big-clock": 71, "big-seven": 95, regular: 142 } },
  5: { bell: 9470, gear: 1204, cherryA: 550, cherryB: 1234, replay: 8978,
    single: { "big-clock": 45, "big-seven": 20, regular: 53 }, overlap: { "big-clock": 74, "big-seven": 99, regular: 152 } },
  6: { bell: 9606, gear: 1253, cherryA: 551, cherryB: 1205, replay: 8978,
    single: { "big-clock": 47, "big-seven": 21, regular: 57 }, overlap: { "big-clock": 77, "big-seven": 103, regular: 167 } },
};
// 重複ボーナスの相手の割合（ユーザー決定）。チェリーB 7割・リプレイ 3割。
const OVERLAP_CHERRY_SHARE = 0.7;
// p-gabu設定別ベル確率。公表された小数分母を65536分の整数へ丸める。
const BELL_RATES = { 1: [10.9, 20.9], 2: [10.7, 21.2], 5: [10.5, 20.3], 6: [10.2, 20.6] };
const SPECIAL_REPLAY_COUNT = 8; // 通常時3枚掛け1/8192。単独BIGから赤7・時計へ4ずつ振替。

const MAX_SLIP = 4;
const ROLE_LAMP_DURATION_MS = 300; // 小役入賞時の点灯時間（ミリ秒）
const REEL_RPM = 70; //リール回転速度関連，ここいじれば回転速度を早めたり遅めたりできる
const SYMBOL_INTERVAL_MS = 60000 / REEL_RPM / 21;
// 3枚掛けは5ライン、1枚掛けは中段のみ。数値は中央段からの配列オフセット。
const PAYLINES = [[1, 1, 1], [0, 0, 0], [-1, -1, -1], [1, 0, -1], [-1, 0, 1]];
const SMALL_ROLES = ["bell", "replay", "gear", "cherry"];
const PAYOUTS = { 1: { bell: 5, cherry: 2 }, 3: { bell: 8, gear: 15, cherry: 2 } };
// 各行が0〜3消灯の対応役。選ぶときは下のEFFECT_WEIGHTSで重み付けする。
const EFFECT_ROLES = {
  off: [["none","bell","gear"], ["bell","replay"], ["none","replay","gear"], ["none","replay","gear"]],
  on: [["bell","cherry","gear"], ["none","bell","cherry"], ["none","cherry","gear"], ["none","cherry","gear"]],
};
// 演出の振り分け（%）。off＝予告なし、on＝予告あり、それぞれ0・1・2・3消灯。期待度シートと同じ値。
// 3消灯は基本まれにする（2026-11-24ユーザー決定）。重複・CLOCKガセの3消灯はこの表とは別に固定される。
// bonusはボーナス単独と、内部当選中の小役なしゲーム。
const EFFECT_WEIGHTS = {
  none: { off: [97.23, 0, 2, 0.1], on: [0, 0.5, 0.15, 0.02] },
  bell: { off: [85, 8, 0, 0], on: [5, 2, 0, 0] },
  replay: { off: [0, 87, 12, 1], on: [0, 0, 0, 0] },
  cherryA: { off: [0, 0, 0, 0], on: [53, 30, 15, 2] },
  cherryB: { off: [0, 0, 0, 0], on: [50, 30, 20, 0] },
  gear: { off: [59, 0, 20, 3], on: [10, 0, 7, 1] },
  bonus: { off: [31, 15, 15, 7], on: [10, 10, 7, 5] },
};
function effectWeightKey(flag, cherryKind, bonus) {
  if (flag === "cherry") return cherryKind === "A" ? "cherryA" : "cherryB";
  if (flag === "special-replay") return "replay";
  if (SMALL_ROLES.includes(flag)) return flag;
  return bonus ? "bonus" : "none";
}
// CLOCKチャレンジは新ハナビのたまやチャレンジ（通常時）の解析値を基準にする（2026-11-24）。
// https://nana-press.com/kaiseki/machine/134/3871/ 契機別期待度：リプレイ33.4%、チェリーB 47.7%。
// 通常時の重複は必ずチャレンジ経由（ユーザー決定）なので、発生率は解析値より高い。期待度だけ合わせる。
// ガセの発生率は設定ごとの置数から算出し、どの設定でも期待度が目標値になるようにする。チェリーAは契機にしない。
const CLOCK_TARGET_EXPECTATION = { replay: 0.334, cherry: 0.477 };
function clockGaseRate(role, setting = 1) {
  const table = SETTING_TABLES[setting] ?? SETTING_TABLES[1];
  const overlap = BONUS_FLAGS.reduce((sum, type) => {
    const withCherry = Math.round(table.overlap[type] * OVERLAP_CHERRY_SHARE);
    return sum + (role === "cherry" ? withCherry : table.overlap[type] - withCherry);
  }, 0);
  const single = role === "cherry" ? table.cherryB : table.replay;
  const target = CLOCK_TARGET_EXPECTATION[role];
  return target ? overlap * (1 / target - 1) / single : 0;
}
// チャレンジ中の％表示（解析ページの12種類）と、その％で継続できる役。
// 役の対応：風鈴A/B→ベルA/B、氷→歯車。big／regularは内部当選中の小役なし、big+bellはBIG当選中のベル。
// レバーオンで成立役を含む％から均等に選ぶ（各％の選択率は非公開のため）。77%・99%は出た時点で確定、5%・10%・77%はBIG確定。
const CLOCK_PERCENT_TABLE = {
  5: ["none", "big"],
  10: ["none", "replay", "bell-a", "bell-b", "big", "big+bell"],
  20: ["replay", "bell-a", "bell-b", "regular", "big", "big+bell"],
  30: ["none", "replay", "bell-b", "regular", "big", "big+bell"],
  33: ["gear", "cherry", "regular", "big"],
  40: ["bell-a", "bell-b", "regular", "big", "big+bell"],
  50: ["none", "replay", "regular", "big"],
  66: ["gear", "regular", "big"],
  70: ["none", "regular", "big"],
  77: ["big"],
  90: ["none", "regular", "big"],
  99: ["regular", "big"],
};
// そのゲームで満たすべき欄（小役と、内部当選中ならボーナス）。両方の欄に入る％だけを選ぶ。
// 例：REG内部中のリプレイは「replay」と「regular」の両方に入る20・30・50%だけ（10%を出すと「10%で当たればBIG」と矛盾する）。
function clockPercentRoles(flag, bellKind, pendingBonus) {
  const bonus = pendingBonus ? (pendingBonus === "regular" ? "regular" : "big") : null;
  const small = flag === "jac-replay" || flag === "special-replay" ? "replay"
    : flag === "bell" ? (bonus === "big" ? "big+bell" : bellKind === "A" ? "bell-a" : "bell-b")
      : SMALL_ROLES.includes(flag) ? flag : "none";
  if (!bonus) return [small];
  return small === "none" ? [bonus] : [small, bonus];
}
function pickClockPercent(roles, inRt = false, random = Math.random) {
  // 花火GAME相当（RT中）は10%にハズレ、20%にリプレイが入らない。
  const allowed = ([percent, list], need) => need.every((role) => list.includes(role))
    && !(inRt && ((percent === "10" && need.includes("none")) || (percent === "20" && need.includes("replay"))));
  const entries = Object.entries(CLOCK_PERCENT_TABLE);
  let options = entries.filter((entry) => allowed(entry, roles));
  if (!options.length) options = entries.filter((entry) => allowed(entry, roles.slice(-1)));
  const [percent] = options[Math.min(options.length - 1, Math.floor(random() * options.length))] ?? ["50"];
  return Number(percent);
}
function nextClockChallenge(state, { start = false, result = "none", bonus = false, entered = false, inRt = false } = {}) {
  if (state.phase === "success") return { ...state };
  if (state.phase !== "active") return start
    ? { phase: "active", percent: 0, games: 0, reason: "start" }
    : { ...state };
  const games = state.games + 1;
  if (entered || (result === "none" && bonus)) return { phase: "success", percent: 100, games, reason: "bonus" };
  if (result === "none" || (inRt && result === "replay" && !bonus)) {
    return { phase: "failure", percent: 0, games, reason: result === "replay" ? "rt-replay" : "miss" };
  }
  // 次ゲームの％はレバーオンで成立役から選び直す。
  return { phase: "active", percent: state.percent, shownPercent: state.shownPercent ?? state.percent, games, reason: "continue" };
}
const BONUS_RATES = { 1: [292.6, 374.5], 2: [284.9, 341.3], 5: [275.4, 319.7], 6: [264.3, 292.6] };
const BONUS_FLAGS = ["big-seven", "big-clock", "regular"];
const BONUS_NAMES = { "big-seven": "赤7 BIG", "big-clock": "時計 BIG", regular: "REG" };
// 告知ランプ（2026-11-24ユーザー決定）。成立ゲームを除いてcommon G消化でBONUS、type G消化で種別ランプ。
// pendingAgeは成立ゲームを含めた消化数なので、判定は +1 する。
const BONUS_LAMP_GAMES = { common: 4, type: 6 };
const BONUS_RULES = {
  big: { bet: 3, normal: 12, adjusted: 9, limit: 285 },
  regular: { bet: 1, normal: 14, adjusted: 9, limit: 111 },
};
// RT中の置数。バーサスリヴァイズのRT確率を基準にした（2026-11-23）。小役・ボーナスは通常時と共通。
// RT1（VS CHANCE相当）：JACリプレイ 1/3.5（解析は設定1の値のみ公開のため全設定共通）、通常リプレイ 1/3.0〜1/3.4。
// RT2（VS GAME相当）：通常リプレイ1/7.3＋RTリプレイ1/1.7〜1/1.8の合算。残りがハズレになる。
const RT_RULES = {
  games: 20,
  jacCount: 18725,
  replayCounts: {
    RT1: { 1: 21845, 2: 21141, 5: 19859, 6: 19275 },
    RT2: { 1: 47529, 2: 45387, 5: 45387, 6: 45387 },
  },
};

// 残りGはレバーオン時の値。ナビは案内のみで停止制御は変更しない。
function jacNavigation(phase, flag, remaining) {
  if (phase !== "RT1" || flag !== "jac-replay") return null;
  return remaining >= 8
    ? { mode: "avoid", arrow: "←"}
    : { mode: "enter", arrow: "→"};
}

// 抽選の並び。戻り値の "big-clock+cherry" などは重複当選、"cherry-a"／"cherry-b" はチェリーの種類。
// ボーナス内部当選中は新たなボーナスを抽選せず、重複区間はその小役だけの当選として扱う。
function lotteryRows(setting, bet, phase, pendingBonus) {
  const table = SETTING_TABLES[setting] ?? SETTING_TABLES[1];
  const rows = [];
  for (const type of BONUS_FLAGS) {
    const special = phase === "normal" && bet === 3 && !pendingBonus && type !== "regular" ? SPECIAL_REPLAY_COUNT / 2 : 0;
    const overlap = table.overlap[type];
    const withCherry = Math.round(overlap * OVERLAP_CHERRY_SHARE);
    rows.push([type, pendingBonus ? 0 : table.single[type] - special]);
    if (special) rows.push([`${type}+special-replay`, special]);
    rows.push([pendingBonus ? "cherry-b" : `${type}+cherry`, withCherry]);
    rows.push([pendingBonus ? "replay" : `${type}+replay`, overlap - withCherry]);
  }
  if (bet === 3) {
    const rates = BELL_RATES[setting] ?? BELL_RATES[1];
    rows.push(["bell-a", Math.round(65536 / rates[0])], ["bell-b", Math.round(65536 / rates[1])]);
  } else rows.push(["bell", table.bell]); // 1枚掛けは別仕様。A/Bに分割しない。
  rows.push(["gear", bet === 3 ? table.gear : 0],
    ["cherry-a", table.cherryA], ["cherry-b", table.cherryB]);
  if (phase === "RT1") rows.push(["jac-replay", RT_RULES.jacCount], ["replay", RT_RULES.replayCounts.RT1[setting]]);
  else if (phase === "RT2") rows.push(["replay", RT_RULES.replayCounts.RT2[setting]]);
  else rows.push(["replay", table.replay]);
  return rows;
}

function drawLottery(value, setting = 1, bet = 3, phase = "normal", pendingBonus = false) {
  let upper = 0;
  for (const [flag, count] of lotteryRows(setting, bet, phase, pendingBonus)) {
    upper += count;
    if (value < upper) return flag;
  }
  return "none";
}

function drawRtFlag(value, bet, phase, setting = 1, pendingBonus = false) {
  return drawLottery(value, setting, bet, phase, pendingBonus);
}

function isJacAvoided(order, leftPress) {
  // 左BAR14番が上段なら中段13番、枠上なら中段12番（0起点12・11）。
  return order.join(",") === "2,1,0" && [11, 12].includes(leftPress);
}

function selectJacStop(reel, press, order = []) {
  const avoided = reel === 0 && isJacAvoided([...order, reel], press);
  const target = avoided ? "bell" : "replay";
  for (let slip = 0; slip <= MAX_SLIP; slip++) {
    const position = (press + slip) % 21;
    if (REEL_LAYOUTS[reel][position] === target) return { position, slip };
  }
  throw new Error("JAC入賞／回避図柄を4コマ以内に中段へ引き込めません");
}

function isSpecialReplayAt(positions) {
  return ["replay", "seven"].includes(REEL_LAYOUTS[0][positions[0]])
    && [1, 2].every((r) => REEL_LAYOUTS[r][positions[r]] === "replay");
}

// ダブルテンパイ形（2026-11-24ユーザー決定）：左は上段BAR・中段ベル・下段歯車（13番中段）、
// 右は中段ベル・下段歯車（右BARは歯車代用）。中段ベルと下段歯車の両方がテンパイする。
// 対応役はベル・歯車だけ。非当選のハズレではこの形を作らず、小役が外れたらボーナス（歯車の取りこぼしは例外として許容）。
const MIDDLE_CHERRY_GEAR_CENTER = 2; // 0起点。中3番中段で下段2番チェリー・中段3番歯車・上段4番チェリー。
const RIGHT_GECHENA_CENTER = 12; // 0起点。右13番中段で下段12番7・中段13番チェリー・上段14番リプレイ。
const LEFT_TRIPLE_CLOCK_CENTER = 8; // 0起点。左9番中段で上段10番・中段9番・下段8番の時計が並ぶ。
function isDoubleTenpaiAt(positions) {
  const at = (reel, offset) => REEL_LAYOUTS[reel][symbolPosition(reel, positions[reel], offset)];
  return at(0, 1) === "bar" && at(0, 0) === "bell" && at(0, -1) === "gear"
    && at(2, 0) === "bell" && ["gear", "bar"].includes(at(2, -1));
}

function selectSpecialReplayStop(reel, press) {
  if (reel === 0) {
    const slip = (17 - press + 21) % 21;
    if (slip <= MAX_SLIP) return { position: 17, slip };
  }
  for (let slip = 0; slip <= MAX_SLIP; slip++) {
    const position = (press + slip) % 21;
    if (REEL_LAYOUTS[reel][position] === "replay") return { position, slip };
  }
  throw new Error("特殊リプレイを4コマ以内に引き込めません");
}

function isJacReplayAt(positions, avoided) {
  return positions.every((position, reel) => REEL_LAYOUTS[reel][position] === (avoided && reel === 0 ? "bell" : "replay"));
}

function nextRtState(rt, jacEntered = false) {
  if (rt.phase === "normal") return { ...rt };
  const games = rt.games + 1;
  if (rt.phase === "RT1" && jacEntered) return { ...rt, phase: "RT2", games: 0, visualGames: rt.bonusStopped ? rt.visualGames : 0 };
  return { ...rt, phase: games >= RT_RULES.games ? "normal" : rt.phase, finishedPhase: games >= RT_RULES.games ? rt.phase : null, games,
    visualGames: rt.bonusStopped ? rt.visualGames : games };
}

function bonusAt(positions, bet, type) {
  const lines = bet === 1 ? [[0, 0, 0]] : PAYLINES;
  const patterns = type === "big-seven" ? [["seven", "seven", "seven"]]
    : type === "big-clock" ? [["clock", "clock", "clock"]]
      : [["bar", "bar", "bar"], ["seven", "seven", "bar"]];
  return lines.some((line) => patterns.some((pattern) => pattern.every((symbol, reel) =>
    REEL_LAYOUTS[reel][symbolPosition(reel, positions[reel], line[reel])] === symbol)));
}

function drawBonusFlag(value, setting = 1) {
  const [big, reg] = BONUS_RATES[setting];
  const bigCount = Math.round(65536 / big);
  if (value < bigCount) return value < Math.floor(bigCount / 2) ? "big-seven" : "big-clock";
  return value < bigCount + Math.round(65536 / reg) ? "regular" : null;
}

function isBigAdjustmentAt(positions) {
  return REEL_LAYOUTS[0][positions[0]] === "seven"
    && [1, 2].every((reel) => ["bell", "gear"].includes(REEL_LAYOUTS[reel][positions[reel]]));
}

function isBonusBell(reel, position) {
  return REEL_LAYOUTS[reel][position] === "bell" || (reel === 0 && [9, 20].includes(position));
}

function bigPayoutFor(positions, adjusted) {
  if (adjusted && isBigAdjustmentAt(positions)) return BONUS_RULES.big.adjusted;
  return positions.every((position, reel) => isBonusBell(reel, position)) ? BONUS_RULES.big.normal : 0;
}

function regularPayoutFor(positions, adjusted) {
  if (adjusted) return positions[0] === 8
    && [1, 2].every((reel) => REEL_LAYOUTS[reel][positions[reel]] === "bell")
    ? BONUS_RULES.regular.adjusted : 0;
  return positions.every((position, reel) => isBonusBell(reel, position)) ? BONUS_RULES.regular.normal : 0;
}

// BIGの9枚役は中段7＋中段ベル／歯車＋中段ベル／歯車（混在可）。
// 通常12枚役は全リールの中段ベル（左10番時計・21番ブランク代用可）。
// REGも通常14枚役は中段ベル（左10番時計・21番ブランク代用可）。
// 逆押し左3連時計ビタ時だけ9枚役。中・右は必ず中段ベルへ。
function selectBonusStop(type, reel, press, order, positions = [0, 0, 0]) {
  const regular = type === "regular";
  if (!regular) {
    if (reel === 0 && press === 17) return { position: 17, slip: 0, adjusted: true };
    // 左停止前は必ず中段ベルへ。後から左7ビタ／通常のどちらにも対応できる。
    // 左7ビタが確定済みなら、中・右は中段歯車でも9枚役にできる。
    const adjustmentKnown = order.includes(0) && positions[0] === 17;
    for (let slip = 0; slip <= MAX_SLIP; slip++) {
      const position = (press + slip) % 21;
      if (isBonusBell(reel, position) || (reel !== 0 && adjustmentKnown && REEL_LAYOUTS[reel][position] === "gear")) {
        return { position, slip, adjusted: false };
      }
    }
    throw new Error("BIGの中段ベルを4コマ以内に引き込めません");
  }
  if (reel === 0 && press === 8 && order.join(",") === "2,1") {
    return { position: 8, slip: 0, adjusted: true };
  }
  for (let slip = 0; slip <= MAX_SLIP; slip += 1) {
    const position = (press + slip) % 21;
    if (isBonusBell(reel, position)) return { position, slip, adjusted: false };
  }
  throw new Error("REGの中段ベルを4コマ以内に引き込めません");
}

function selectGameEffects(flag, options = {}, random = Math.random) {
  const role = SMALL_ROLES.includes(flag) ? flag : "none";
  const candidates = [];
  for (const warning of ["off", "on"]) {
    EFFECT_ROLES[warning].forEach((roles, shoto) => {
      if (roles.includes(role)) candidates.push({ warning, shoto });
    });
  }
  const clockEligible = role === "replay" || role === "cherry";
  // ガセのチャレンジは消灯の振り分けとは無関係に役ごとの確率で決め、選ばれたら3消灯にする。
  const automaticClock = clockEligible && options.clock !== "off" && (options.clockRate ?? 0) > 0
    && random() < options.clockRate;
  const forcedClock = (options.clock === "on" || automaticClock) && clockEligible;
  const base = forcedClock ? candidates.filter((candidate) => candidate.shoto === 3) : candidates;
  const specified = base.filter((candidate) =>
    (!options.warning || options.warning === "auto" || options.warning === candidate.warning)
    && (!options.shoto || options.shoto === "auto" || Number(options.shoto) === candidate.shoto));
  const pool = specified.length ? specified : base;
  // 振り分けの重みで選ぶ。重みがすべて0（デバッグ指定やチャレンジの3消灯固定など）なら均等に選ぶ。
  const weights = pool.map((candidate) => options.weights?.[candidate.warning]?.[candidate.shoto] ?? 1);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let picked = pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
  if (total > 0) {
    let roll = random() * total;
    picked = pool.find((_, index) => (roll -= weights[index]) < 0) ?? pool[pool.length - 1];
  }
  return { ...picked, clock: forcedClock, adjusted: specified.length === 0 };
}

// 3消灯の法則（2026-11-24ユーザー決定）：ハズレ目＋空回り＝ハズレ、ハズレ目＋小役対応フラッシュ／Vフラッシュ＝ボーナス。
// 歯車は空回り・秒刻み・振り子を均等、CLOCK非当選チェリーはなし・秒刻みを均等。
// ボーナス（小役非成立）はV 10%、残り90%は歯車と同じ秒刻み／振り子で矛盾させる。
// 噛み合いは3消灯で他の役が出さないため、出しただけで確定になるので矛盾用に使わない。
const SHOTO3_FLASH = { gear: ["idle", "tick", "pendulum"], cherry: ["none", "tick"], bonusV: 0.1, bonusDecoy: ["tick", "pendulum"] };
// 0〜2消灯は基本的に出目で察知させる（2026-11-24ユーザー決定）。
// ボーナス（小役非成立）はV 10%、矛盾フラッシュ20%（秒刻み・振り子・噛み合いを均等）、残り70%はフラッシュなし。
const LOW_SHOTO_BONUS_FLASH = { v: 0.1, decoy: 0.2, decoys: ["tick", "pendulum", "mesh"] };
function pickFlash(list, random) {
  return list[Math.min(list.length - 1, Math.floor(random() * list.length))];
}

function selectReelFlash(flag, choice, shoto = 0, clock = false, random = Math.random, bonus = false) {
  if (clock) return "trace";
  // デバッグ指定のVはボーナス内部当選中だけ。針の軌跡はCLOCKチャレンジ専用。
  if (choice === "v") return bonus ? "v" : "none";
  if (choice === "trace") return "none";
  if (choice !== "auto") return choice;
  const role = SMALL_ROLES.includes(flag) ? flag : "none";
  if (shoto === 3) {
    if (role === "none") return bonus && flag !== "jac-replay"
      ? (random() < SHOTO3_FLASH.bonusV ? "v" : pickFlash(SHOTO3_FLASH.bonusDecoy, random)) : "idle";
    if (role === "gear") return pickFlash(SHOTO3_FLASH.gear, random);
    if (role === "cherry") return pickFlash(SHOTO3_FLASH.cherry, random);
  }
  if (role === "none" && bonus && flag !== "jac-replay") {
    const roll = random();
    if (roll < LOW_SHOTO_BONUS_FLASH.v) return "v";
    if (roll < LOW_SHOTO_BONUS_FLASH.v + LOW_SHOTO_BONUS_FLASH.decoy) return pickFlash(LOW_SHOTO_BONUS_FLASH.decoys, random);
    return "none";
  }
  if (flag === "none") return "none";
  if (flag === "replay") return "pendulum";
  if (flag === "bell" || flag === "cherry") return random() < 0.5 ? "tick" : "none";
  if (flag === "gear") return random() < 0.5 ? (shoto === 3 ? "idle" : "mesh") : "none";
  return "none";
}

function payoutFor(role, bet) {
  return PAYOUTS[bet][role] ?? 0;
}

function symbolPosition(reel, center, offset) {
  const length = REEL_LAYOUTS[reel].length;
  return (center + offset + length) % length;
}

function matchesRole(role, reel, center, offset) {
  const position = symbolPosition(reel, center, offset);
  const symbol = REEL_LAYOUTS[reel][position];
  if (role === "bell" && reel === 0 && position === 9) return true;
  if (role === "gear" && reel === 2 && symbol === "bar") return true;
  return symbol === role;
}

function winningRoles(positions, bet = 3) {
  const lines = bet === 1 ? [[0, 0, 0]] : PAYLINES;
  const roles = ["bell", "replay", "gear", "seven", "clock", "bar"].filter((role) =>
    lines.some((line) => line.every((offset, reel) => matchesRole(role, reel, positions[reel], offset))),
  );
  const cherryRows = bet === 1 ? [0] : [1, 0, -1];
  if (cherryRows.some((offset) => matchesRole("cherry", 0, positions[0], offset))) roles.push("cherry");
  return roles;
}

// 合法な最終出目を先に列挙し、先に止まったリールと矛盾する候補を除く。
const STOP_OUTCOMES = new Map();
// チェリーA／Bは、左第一停止（順押し・ハサミ）のとき右中段の図柄で見分けられるようにする。
const CHERRY_RIGHT_MIDDLE = { "cherry-a": "replay", "cherry-b": "bell" };

function stopOutcomes(flag, bet = 3) {
  const cherryRight = CHERRY_RIGHT_MIDDLE[flag] ?? null;
  const role = cherryRight ? "cherry" : ["bell-a", "bell-b"].includes(flag) ? "bell" : SMALL_ROLES.includes(flag) ? flag : "none";
  const entry = flag.startsWith("entry:") ? flag.slice(6) : null;
  const key = `${bet}:${entry ?? (cherryRight ? flag : role)}`;
  if (STOP_OUTCOMES.has(key)) return STOP_OUTCOMES.get(key);
  const outcomes = [];
  for (let left = 0; left < 21; left += 1) {
    for (let middle = 0; middle < 21; middle += 1) {
      for (let right = 0; right < 21; right += 1) {
        const positions = [left, middle, right];
        // 7RRは特殊リプレイ専用。3枚掛けの通常制御では出さない。
        if (bet === 3 && REEL_LAYOUTS[0][left] === "seven" && isSpecialReplayAt(positions)) continue;
        // 通常リプレイは上下段・斜めのみ。1枚掛け・JACは別制御。
        if (bet === 3 && role === "replay" && positions.every((p, r) => REEL_LAYOUTS[r][p] === "replay")) continue;
        // 左3連時計（左9番中段＝8・9・10番が窓内）はボーナス内部中専用のリーチ目（2026-11-25ユーザー決定）。
        // ハズレ・小役では滑らせて必ず避ける。REG消化中のビタは別制御（selectBonusStop）なので影響しない。
        if (!entry && left === LEFT_TRIPLE_CLOCK_CENTER) continue;
        // 中チェ・歯・チェ（中3番中段＝2・3・4番が窓内）は歯車とボーナス内部中専用のリーチ目（2026-11-26ユーザー決定）。
        if (!entry && role !== "gear" && middle === MIDDLE_CHERRY_GEAR_CENTER) continue;
        // ダブルテンパイはベル・歯車・ボーナス専用。非当選のハズレでは作らない。
        if (bet === 3 && !entry && role === "none" && isDoubleTenpaiAt(positions)) continue;
        const wins = winningRoles(positions, bet);
        // 右ゲチェナ（右13番中段＝下段7・中段チェリー・上段リプレイ）（2026-11-26ユーザー決定）
        // ・リプレイ：制限なし（必ずリプレイが揃う）
        // ・チェリー：中リール中段に必ずリプレイ。チェリーの入賞・取りこぼしどちらも可
        // ・ボーナス内部中：中リール中段にリプレイを置かない
        // ・ハズレ・ベル・歯車：止めない
        // よって「ゲチェナ＋リプレイ不揃い＋中中段リプレイ以外＝ボーナス確定」、中中段リプレイならチェリー。
        if (right === RIGHT_GECHENA_CENTER) {
          const middleReplay = REEL_LAYOUTS[1][middle] === "replay";
          if (entry ? middleReplay : role === "cherry" ? !middleReplay : role !== "replay") continue;
        }
        const bonusWins = BONUS_FLAGS.filter((type) => bonusAt(positions, bet, type));
        if (entry) {
          if (wins.every((win) => !SMALL_ROLES.includes(win)) && bonusWins.every((type) => type === entry)) {
            outcomes.push({ positions, win: bonusWins.includes(entry) });
          }
        } else if (wins.every((win) => win === role) && bonusWins.length === 0
          && (!cherryRight || REEL_LAYOUTS[2][right] === cherryRight)) {
          outcomes.push({ positions, win: wins.includes(role) });
        }
      }
    }
  }
  STOP_OUTCOMES.set(key, outcomes);
  return outcomes;
}

const SAFE_COMPLETIONS = new Map();
function canFinishStops(flag, positions, bet = 3) {
  const key = `${bet}:${flag}:${positions.join(",")}`;
  if (SAFE_COMPLETIONS.has(key)) return SAFE_COMPLETIONS.get(key);
  const outcomes = stopOutcomes(flag, bet).filter((outcome) =>
    positions.every((position, reel) => position === null || outcome.positions[reel] === position),
  );
  const remaining = [0, 1, 2].filter((reel) => positions[reel] === null);
  let safe = outcomes.length > 0;
  for (const reel of remaining) {
    for (let press = 0; press < 21 && safe; press += 1) {
      safe = Array.from({ length: MAX_SLIP + 1 }, (_, slip) => (press + slip) % 21).some((position) => {
        if (!outcomes.some((outcome) => outcome.positions[reel] === position)) return false;
        const next = positions.slice();
        next[reel] = position;
        return canFinishStops(flag, next, bet);
      });
    }
  }
  SAFE_COMPLETIONS.set(key, safe);
  return safe;
}

const FIRST_STOPS = new Map();
const PREPARED_FLAGS = new Set();
// 通常遊技の左第一停止だけに適用。内部当選中の小役非成立時は矛盾目を許可する。
const FIRST_LEFT_ROLE_RULES = [
  { id: "bar-above-window", offset: 2, symbol: "bar", roles: ["bell", "gear", "replay"] },
  { id: "seven-middle", offset: 0, symbol: "seven", roles: ["bell", "gear"] },
];
function firstLeftStopAllowed(flag, position) {
  if (flag === "bell-a" || flag === "bell-b") flag = "bell";
  if (flag.startsWith("entry:") || BONUS_FLAGS.includes(flag)) return true;
  return FIRST_LEFT_ROLE_RULES.every((rule) =>
    REEL_LAYOUTS[0][symbolPosition(0, position, rule.offset)] !== rule.symbol || rule.roles.includes(flag));
}

function prepareStopControl(flag, bet = 3) {
  const key = `${bet}:${flag}`;
  if (PREPARED_FLAGS.has(key)) return;
  for (let reel = 0; reel < 3; reel += 1) {
    for (let press = 0; press < 21; press += 1) {
      selectStopPosition(flag, reel, press, [false, false, false], [0, 0, 0], bet);
    }
  }
  PREPARED_FLAGS.add(key);
}

function bellDirectionAt(positions, kind) {
  const lines = kind === "A" ? PAYLINES.slice(3) : PAYLINES.slice(0, 3);
  return lines.some((line) => line.every((offset, reel) => matchesRole("bell", reel, positions[reel], offset)));
}

const BELL_FUTURE_COVERAGE = new Map();
// 次の押し順ごとの取得可能入力数。方向優先で既存の取得性能を落とさないための比較用。
function bellFutureCoverage(fixed) {
  const key = fixed.join(",");
  if (BELL_FUTURE_COVERAGE.has(key)) return BELL_FUTURE_COVERAGE.get(key);
  const remaining = [0, 1, 2].filter((r) => fixed[r] === null);
  const wins = stopOutcomes("bell", 3).filter((o) => o.win && fixed.every((p, r) => p === null || p === o.positions[r]));
  const result = remaining.map((next) => {
    const last = remaining.find((r) => r !== next);
    let count = 0;
    for (let press = 0; press < 21; press++) {
      let best = 0;
      for (let slip = 0; slip <= 4; slip++) {
        const pos = (press + slip) % 21, after = fixed.slice(); after[next] = pos;
        if (!canFinishStops("bell", after, 3)) continue;
        const rows = wins.filter((o) => o.positions[next] === pos);
        if (last === undefined) best = Math.max(best, rows.length ? 1 : 0);
        else {
          let coverage = 0;
          for (let p = 0; p < 21; p++) if (rows.some((o) => (o.positions[last] - p + 21) % 21 <= 4)) coverage++;
          best = Math.max(best, coverage);
        }
      }
      count += best;
    }
    return count;
  });
  BELL_FUTURE_COVERAGE.set(key, result);
  return result;
}

function selectStopPosition(flag, reel, pressedPosition, stopped, positions, bet = 3) {
  const bellKind = bet === 3 ? flag === "bell-a" ? "A" : flag === "bell-b" ? "B" : null : null;
  const firstStop = stopped.every((value) => !value);
  const firstKey = `${bet}:${flag}:${reel}:${pressedPosition}`;
  if (firstStop && FIRST_STOPS.has(firstKey)) return FIRST_STOPS.get(firstKey);
  const outcomes = stopOutcomes(flag, bet).filter((outcome) =>
    stopped.every((isStopped, index) => !isStopped || outcome.positions[index] === positions[index]),
  );
  const futureReels = [0, 1, 2].filter((index) => index !== reel && !stopped[index]);
  let best = null;
  let baseline = null;
  const bellChoices = [];
  for (let slip = 0; slip <= MAX_SLIP; slip += 1) {
    const position = (pressedPosition + slip) % 21;
    if (firstStop && reel === 0 && !firstLeftStopAllowed(flag, position)) continue;
    const candidates = outcomes.filter((outcome) => outcome.positions[reel] === position);
    if (candidates.length === 0) continue;
    const fixed = positions.map((value, index) => stopped[index] || index === reel ? (index === reel ? position : value) : null);
    if (!canFinishStops(flag, fixed, bet)) continue;
    // 残りリールの押下位置をできるだけ広くカバーする候補を優先する。
    const coverage = new Set();
    const preferredCoverage = new Set();
    for (const candidate of candidates) {
      if (!candidate.win) continue;
      let keys = [""];
      for (const future of futureReels) {
        keys = keys.flatMap((key) => Array.from({ length: MAX_SLIP + 1 }, (_, step) =>
          `${key},${(candidate.positions[future] - step + 21) % 21}`,
        ));
      }
      keys.forEach((key) => coverage.add(key));
      if (bellKind && bellDirectionAt(candidate.positions, bellKind)) keys.forEach((key) => preferredCoverage.add(key));
    }
    // 取得可能範囲を最優先。同じ取得範囲数ならAは斜め、Bは横を優先する。
    // 方向を厳密に禁止すると取りこぼすため、反対方向へのフォールバックを許す。
    const score = bellKind ? coverage.size * (21 ** futureReels.length + 1) + preferredCoverage.size : coverage.size;
    if (bellKind) {
      const choice = { position, slip, score, coverage: coverage.size, fixed };
      bellChoices.push(choice);
      if (baseline === null || choice.coverage > baseline.coverage) baseline = choice;
    }
    if (best === null || score > best.score) best = { position, slip, score };
  }
  if (bellKind && futureReels.length === 2 && baseline) {
    const minimum = bellFutureCoverage(baseline.fixed);
    best = baseline;
    for (const choice of bellChoices) {
      const future = bellFutureCoverage(choice.fixed);
      if (future.every((count, i) => count >= minimum[i]) && choice.score > best.score) best = choice;
    }
  }
  if (best === null) throw new Error("4コマ以内に合法な停止位置がありません");
  if (firstStop) FIRST_STOPS.set(firstKey, best);
  return best;
}

const reels = [...document.querySelectorAll(".reel")];
const stopButtons = [...document.querySelectorAll(".stop-button")];
const lever = document.querySelector("#lever");
const maxBet = document.querySelector("#maxBet");
const oneBet = document.querySelector("#oneBet");
const cabinet = document.querySelector(".cabinet");
const resultStatus = document.querySelector("#gameResult");
const forcedRole = document.querySelector("#forcedRole");
const slipReadouts = [0, 1, 2].map((reel) => document.querySelector(`#slip${reel}`));
const medalReadouts = Object.fromEntries(["betCount", "totalIn", "totalOut", "netMedals", "lastPayout"].map((id) => [id, document.querySelector(`#${id}`)]));
const gearOption = document.querySelector('#forcedRole option[value="gear"]');
const shotoSelect = document.querySelector("#shotoLevel");
const shotoLamps = [...document.querySelectorAll(".reel-shoto__lamp")];
const flashSelect = document.querySelector("#reelFlash");
const flashPreview = document.querySelector("#flashPreview");
const flashStatus = document.querySelector("#flashStatus");
const warningSelect = document.querySelector("#warningSound");
const soundEnabled = document.querySelector("#soundEnabled");
const clockSelect = document.querySelector("#clockChallenge");
const effectStatus = document.querySelector("#effectStatus");
const clockPanel = document.querySelector("#clockPanel");
const clockPercent = document.querySelector("#clockPercent");
const clockMessage = document.querySelector("#clockMessage");
const clockProgress = document.querySelector("#clockProgress");
const settingSelect = document.querySelector("#setting");
const bonusStatus = document.querySelector("#bonusStatus");
const bonusLamp = document.querySelector("#bonusLamp");
const bonusLamps = [...document.querySelectorAll(".bonus-lamp")];
const flagStatus = document.querySelector("#flagStatus");
const showFlagInput = document.querySelector("#showFlag");
const rtStatus = document.querySelector("#rtStatus");
const rtPanel = document.querySelector("#rtPanel");
const jacNav = document.querySelector("#jacNav");
const jacNavArrow = document.querySelector("#jacNavArrow");
const jacNavTitle = document.querySelector("#jacNavTitle");
const jacNavDetail = document.querySelector("#jacNavDetail");
const rtGear = document.querySelector("#rtGear");
const rtClock = document.querySelector("#rtClock");
const rtHand = document.querySelector("#rtHand");
const rtDebugButtons = ["rt1Preview", "rt2Preview", "rtEnd"].map((id) => document.querySelector(`#${id}`));

// 音量・BGM設定（右パネル「BGM・音量」）。このブラウザの localStorage に保存する。
const SOUND_SETTINGS_KEY = "apro-slot-sound-settings";
const BGM_TRACKS = { RT1: "RT1（歯車）", RT2: "RT2（時計）", "big-seven": "赤7 BIG", "big-clock": "時計 BIG", regular: "REG" };
const soundSettings = {
  bgmEnabled: true,
  bgmVolume: 0.5, // BGM全体（0〜1）
  seVolume: 1, // 効果音全体（0〜1）。各音の基本音量に掛ける
  trackVolume: Object.fromEntries(Object.keys(BGM_TRACKS).map((track) => [track, 1])), // 曲ごとのバランス
};
try {
  const saved = JSON.parse(localStorage.getItem(SOUND_SETTINGS_KEY) ?? "null");
  if (saved) Object.assign(soundSettings, saved, { trackVolume: { ...soundSettings.trackVolume, ...saved.trackVolume } });
} catch {}
function saveSoundSettings() {
  try { localStorage.setItem(SOUND_SETTINGS_KEY, JSON.stringify(soundSettings)); } catch {}
}

// 効果音（自作合成音。差し替えるときは web/public/sounds/ のファイルを置き換えるだけでよい）。
// file:// でも動くよう、fetch ではなく <audio> 要素で再生する。
// pool は同時に重なって鳴りうる数。停止音は素早い連続停止に備えて多めに用意する。
const SE = {
  lever: { src: "./web/public/sounds/lever.wav", volume: 0.8, pool: 2 },
  stop: { src: "./web/public/sounds/stop.wav", volume: 0.9, pool: 4 },
  medal: { src: "./web/public/sounds/medal.wav", volume: 0.7, pool: 4 }, // 1枚ぶんの払い出し音
  replay: { src: "./web/public/sounds/replay.wav", volume: 0.8, pool: 2 },
  gear: { src: "./web/public/sounds/gear.wav", volume: 0.8, pool: 2 }, // 歯車15枚ぶんを通しで収録
  warning: { src: "./web/public/sounds/warning.wav", volume: 0.8, pool: 2 }, // 予告音（レバー音と差し替え）
  // 消灯音（停止音に重ねる）。消灯ごとに一段ずつ低くなる。
  shoto1: { src: "./web/public/sounds/shoto1.wav", volume: 0.8, pool: 2 },
  shoto2: { src: "./web/public/sounds/shoto2.wav", volume: 0.8, pool: 2 },
  shoto3: { src: "./web/public/sounds/shoto3.wav", volume: 0.8, pool: 2 },
  // ボーナス入賞ファンファーレ。それぞれのボーナス中BGMのフレーズを使っている。
  "fanfare-big-seven": { src: "./web/public/sounds/fanfare_big_seven.wav", volume: 0.85, pool: 1 },
  "fanfare-big-clock": { src: "./web/public/sounds/fanfare_big_clock.wav", volume: 0.85, pool: 1 },
  "fanfare-regular": { src: "./web/public/sounds/fanfare_reg.wav", volume: 0.85, pool: 1 },
  bita: { src: "./web/public/sounds/bita.wav", volume: 0.9, pool: 2 }, // ボーナス中のビタ成功（枚数調整）
  "jac-navi": { src: "./web/public/sounds/jac_navi.wav", volume: 0.85, pool: 2 }, // JAC成立ナビ（レバー音と差し替え）
  "jac-in": { src: "./web/public/sounds/jac_in.wav", volume: 0.85, pool: 2 }, // JAC IN（RT2移行）。リプレイ音と差し替え
};
// ファンファーレの長さ。ボーナス中BGMはファンファーレが終わってから始める。
const FANFARE_MS = { "big-seven": 2900, "big-clock": 3000, regular: 2700 };
const PAYOUT_SOUND_DELAY_MS = 120; // 第3停止音と重ならないよう少し遅らせる
const MEDAL_SOUND_GAP_MS = 65; // 払い出し1枚ごとの間隔
let payoutSoundTimers = [];
// 再生のたびに要素を作ると読み込み直しで遅延が出るため、
// あらかじめ読み込んだ要素を順番に使い回す。
const sePools = Object.fromEntries(Object.entries(SE).map(([name, { src, volume, pool }]) => {
  const players = Array.from({ length: pool }, () => {
    const audio = new Audio(src);
    audio.preload = "auto";
    audio.volume = volume;
    audio.load();
    return audio;
  });
  return [name, { players, next: 0 }];
}));

function playSE(name) {
  if (!soundEnabled?.checked) return;
  const entry = sePools[name];
  if (!entry) return;
  const sound = entry.players[entry.next];
  entry.next = (entry.next + 1) % entry.players.length;
  sound.volume = Math.min(1, SE[name].volume * soundSettings.seVolume);
  sound.currentTime = 0;
  sound.play().catch(() => {});
}

function stopPayoutSound() {
  payoutSoundTimers.forEach((timer) => window.clearTimeout(timer));
  payoutSoundTimers = [];
}

// 入賞音。リプレイは専用音、歯車は専用の通し音、それ以外は払い出し枚数ぶん medal を鳴らす。
function playWinSound(role, count) {
  stopPayoutSound();
  const schedule = (fn, delay) => payoutSoundTimers.push(window.setTimeout(fn, delay));
  if (role === "replay" || role === "jac-in") {
    schedule(() => playSE(role), PAYOUT_SOUND_DELAY_MS);
    return;
  }
  if (role === "gear") {
    schedule(() => playSE("gear"), PAYOUT_SOUND_DELAY_MS);
    return;
  }
  for (let i = 0; i < count; i += 1) {
    schedule(() => playSE("medal"), PAYOUT_SOUND_DELAY_MS + i * MEDAL_SOUND_GAP_MS);
  }
}

// レバーONの音。RT1のJAC成立ゲームはナビ音（リリリリン！）、
// 予告音が出るゲームは予告音（チン・チン↑）を、それぞれレバー音の代わりに鳴らす。
function playLeverSound(warning, jacNavi = false) {
  playSE(jacNavi ? "jac-navi" : warning ? "warning" : "lever");
}
let roleLampTimer = null;

function syncSideLampMode() {
  // 液晶は成立レバー時に停止し、RTランプとBGMは当該ゲームの第3停止まで継続。
  const waitingForThirdStop = game.rt.lampStopPending && game.phase === "spinning" && !game.bonus;
  const mode = waitingForThirdStop ? "rt-loop" : game.pendingBonus || game.rt.bonusStopped ? "off"
    : cabinet.classList.contains("is-bonus") ? "rainbow"
      : game.rt.phase !== "normal" ? "rt-loop"
        : SMALL_ROLES.includes(cabinet.dataset.lampRole) ? "role" : "off";
  cabinet.dataset.sideLampMode = mode;
}

function setRoleLamp(role) {
  window.clearTimeout(roleLampTimer);
  roleLampTimer = null;
  if (game.pendingBonus || game.rt.bonusStopped || game.rt.phase !== "normal" || cabinet.classList.contains("is-bonus")) {
    cabinet.dataset.lampRole = "none";
    syncSideLampMode();
    return;
  }
  cabinet.dataset.lampRole = role;
  syncSideLampMode();
  if (!SMALL_ROLES.includes(role)) return;
  roleLampTimer = window.setTimeout(() => {
    cabinet.dataset.lampRole = "none";
    syncSideLampMode();
    roleLampTimer = null;
  }, ROLE_LAMP_DURATION_MS);
}
const reelStrips = reels.map((reel, reelIndex) => {
  const strip = document.createElement("div");
  strip.className = "reel-strip";
  // 周回の継ぎ目と上下のはみ出し用に4コマを追加する。
  for (let row = 0; row < 25; row += 1) {
    const symbol = REEL_LAYOUTS[reelIndex][(22 - row + 21) % 21];
    const cell = document.createElement("span");
    cell.className = "reel-symbol";
    const image = document.createElement("img");
    image.className = "symbol-image";
    const filename = symbol === "blank" ? "symbol-blank-light-outline.png" : `symbol-${symbol}.png`;
    image.src = `./web/public/symbols/${filename}`;
    image.alt = SYMBOL_LABELS[symbol];
    image.draggable = false;
    cell.append(image);
    strip.append(cell);
  }
  reel.replaceChildren(strip);
  return strip;
});

// 区画番号は上段0・1・2、中段3・4・5、下段6・7・8。
const FLASH_PATTERNS = {
  tick: { name: "秒刻み", stepMs: 100, frames: [[0,3,6], [1,4,7], [2,5,8], []] },
  pendulum: { name: "振り子", stepMs: 100, frames: [[0,3,6], [1,4,7], [2,5,8], [1,4,7], [0,3,6], []] },
  mesh: { name: "噛み合い", stepMs: 120, frames: [[0,3,6,2,5,8], [3,4,5], [1,4,7], [4], []] },
  idle: { name: "空回り", stepMs: 90, frames: [[0], [1], [2], [5], [8], []] },
  trace: { name: "針の軌跡", stepMs: 100, frames: [[1], [2], [5], [8], [7], [6], [3], [0], [1], []] },
  v: { name: "Vフラッシュ", stepMs: 120, frames: [[0,2], [3,5], [7], [0,2,3,5,7], [0,2,3,5,7], [0,2,3,5,7], []] },
};
const flashCells = Array(9);
reels.forEach((reel, reelIndex) => {
  const overlay = document.createElement("div");
  overlay.className = "reel-flash-overlay";
  overlay.setAttribute("aria-hidden", "true");
  for (let row = 0; row < 3; row += 1) {
    const cell = document.createElement("span");
    cell.className = "reel-flash-cell";
    flashCells[row * 3 + reelIndex] = cell;
    overlay.append(cell);
  }
  reel.append(overlay);
});
let flashTimers = [];

function clearReelFlash() {
  flashTimers.forEach((timer) => window.clearTimeout(timer));
  flashTimers = [];
  flashCells.forEach((cell) => cell.classList.remove("is-lit"));
  reels.forEach((reel) => reel.classList.remove("is-flashing"));
  flashStatus.textContent = "フラッシュなし";
}

function playReelFlash(name) {
  clearReelFlash();
  const pattern = FLASH_PATTERNS[name];
  if (!pattern) return;
  flashStatus.textContent = pattern.name;
  reels.forEach((reel) => reel.classList.add("is-flashing"));
  pattern.frames.forEach((frame, index) => {
    const show = () => flashCells.forEach((cell, position) => cell.classList.toggle("is-lit", frame.includes(position)));
    if (index === 0) show();
    else flashTimers.push(window.setTimeout(show, index * pattern.stepMs));
  });
  flashTimers.push(window.setTimeout(clearReelFlash, pattern.frames.length * pattern.stepMs));
}

const game = {
  clockChallenge: { phase: "idle", percent: 0, games: 0, reason: "" },
  rt: { phase: "normal", games: 0, visualGames: 0, bonusStopped: false },
  rtAtStart: "normal",
  jacAvoided: false,
  leftPress: null,
  pendingBonus: null,
  pendingAge: 0,
  bonus: null,
  lastBonus: null,
  stopOrder: [],
  adjustment: false,
  controlFlag: "none",
  cherryKind: null, // 成立したチェリーの種類（"A"：払い出しのみ／"B"：ボーナス重複あり）
  bellKind: null, // 3枚掛け専用。揃った方向に関係なく成立した内部種別を保持する。
  phase: "idle",
  number: 0,
  flag: "none",
  lotteryValue: 0,
  stopPositions: [0, 0, 0],
  stopped: [true, true, true],
  spinTimers: [null, null, null],
  // 各値は現在中央段にあるコマ位置（0 = 配列表の1番）。
  cursors: [0, 0, 0],
  result: "none",
  slips: [null, null, null],
  motion: [null, null, null],
  bet: 0,
  replay: false,
  totalIn: 0,
  totalOut: 0,
  lastPayout: 0,
  shotoTarget: 0,
  shotoShown: 0,
  flashChoice: "auto",
  effects: null,
  plannedFlash: "none",
};

function random16Bit() {
  const value = new Uint16Array(1);
  crypto.getRandomValues(value);
  return value[0];
}

function drawFlag(lotteryValue, bet = 3) {
  return drawLottery(lotteryValue, Number(settingSelect?.value) || 1, bet, game.rt.phase, Boolean(game.pendingBonus));
}

function selectPresentation() {
  return { spinInterval: SYMBOL_INTERVAL_MS, name: "standard" };
}

function drawReel(reelIndex, position) {
  const phase = ((position % 21) + 21) % 21;
  reelStrips[reelIndex].style.transform = `translate3d(0, ${-(21 - phase) * 100 / 25}%, 0)`;
}

function setStopEnabled(reelIndex, enabled) {
  const button = stopButtons[reelIndex];
  button.disabled = !enabled;
  button.classList.toggle("is-lit", enabled);
  button.classList.toggle("is-off", !enabled);
  button.setAttribute("aria-pressed", enabled ? "false" : "true");
}

function startReelAnimation(reelIndex, interval) {
  reels[reelIndex].classList.add("is-spinning");
  setStopEnabled(reelIndex, true);
  game.motion[reelIndex] = { start: game.cursors[reelIndex], shown: game.cursors[reelIndex], time: performance.now(), interval, target: null, duration: 0 };
  game.spinTimers[reelIndex] = window.requestAnimationFrame((time) => animateReel(reelIndex, time));
}

function reelPositionAt(reelIndex, time) {
  const motion = game.motion[reelIndex];
  if (motion.target !== null) {
    const progress = motion.duration === 0 ? 1 : Math.min(1, Math.max(0, time - motion.time) / motion.duration);
    // 開始時は通常回転と同じ速度、終了時は速度0。逆方向へは動かさない。
    const eased = progress + progress * progress - progress * progress * progress;
    return motion.start + (motion.target - motion.start) * eased;
  }
  return motion.start + Math.max(0, time - motion.time) / motion.interval;
}

function animateReel(reelIndex, time) {
  const motion = game.motion[reelIndex];
  const position = reelPositionAt(reelIndex, time);
  if (motion.target !== null && position >= motion.target) {
    finishReelStop(reelIndex);
    return;
  }
  game.cursors[reelIndex] = Math.floor(position) % 21;
  motion.shown = position;
  drawReel(reelIndex, position);
  game.spinTimers[reelIndex] = window.requestAnimationFrame((nextTime) => animateReel(reelIndex, nextTime));
}

function startGame() {
  if (game.phase !== "ready") return;
  stopBgmPreview(); // 試聴はレバーを引いたら止める
  if (game.clockChallenge.phase === "failure" || game.bonus) clearClockChallenge();
  else if (game.clockChallenge.phase === "active") {
    if (game.clockChallenge.reason === "start") game.clockChallenge.reason = "revealed";
    game.clockChallenge.shownPercent = game.clockChallenge.percent;
  }

  game.phase = "spinning";
  game.number += 1;
  game.lotteryValue = random16Bit();
  game.rtAtStart = game.rt.phase;
  if (game.rt.phase === "normal") game.rt.finishedPhase = null;
  game.leftPress = null;
  game.jacAvoided = false;
  const heldBonus = Boolean(game.pendingBonus); // このゲーム以前から持ち越している内部当選
  // 抽選結果を「成立役」「重複相手」「チェリーの種類」に分ける。
  const [drawnFlag, drawnOverlap] = drawFlag(game.lotteryValue, game.bet).split("+");
  let overlap = drawnOverlap;
  game.cherryKind = drawnFlag === "cherry-a" ? "A" : drawnFlag === "cherry-b" ? "B" : null;
  game.bellKind = game.bet === 3 ? drawnFlag === "bell-a" ? "A" : drawnFlag === "bell-b" ? "B" : null : null;
  game.flag = game.cherryKind ? "cherry" : game.bellKind ? "bell" : drawnFlag;
  // デバッグ指定は次の1ゲームで消費する。成立後の停止制御は通常と共通。
  const forced = forcedRole.value;
  const forcedCherry = forced === "cherry-a" ? "A" : forced === "cherry-b" || forced === "cherry" ? "B" : null;
  const forcedBell = forced === "bell-a" ? "A" : forced === "bell-b" ? "B" : null;
  if (!game.bonus && (SMALL_ROLES.includes(forced) || forced === "none" || forcedCherry || forcedBell)) {
    game.flag = forcedBell ? "bell" : forcedCherry ? "cherry" : game.bet === 1 && forced === "gear" ? "none" : forced;
    game.cherryKind = forcedCherry;
    game.bellKind = game.bet === 3 ? forcedBell : null;
    overlap = undefined;
  }
  if (!game.bonus && game.rt.phase === "RT1" && forced === "jac-replay") game.flag = "jac-replay";
  if (!game.bonus && !game.pendingBonus) {
    const [forcedBonus, forcedOverlap] = forced.split("+");
    if (BONUS_FLAGS.includes(forcedBonus) && (forcedOverlap !== "special-replay" || (game.bet === 3 && game.rt.phase === "normal"))) {
      game.flag = forcedBonus;
      overlap = forcedOverlap;
    }
    if (BONUS_FLAGS.includes(game.flag)) {
      game.pendingBonus = game.flag;
      game.pendingAge = 0;
      if (game.rt.phase !== "normal") {
        game.rt.bonusStopped = true;
        game.rt.stoppedPhase = game.rt.phase;
        game.rt.lampStopPending = true;
      }
      if (overlap === "replay" || overlap === "cherry" || (overlap === "special-replay" && game.bet === 3 && game.rt.phase === "normal")) game.flag = overlap;
      if (overlap === "cherry") game.cherryKind = "B"; // 重複するのはチェリーBだけ
    }
  }
  forcedRole.value = "random";
  if (game.bonus) game.flag = "none";
  if (game.bonus || game.flag !== "cherry") game.cherryKind = null;
  if (game.bonus || game.flag !== "bell") game.bellKind = null;
  game.controlFlag = game.pendingBonus && !SMALL_ROLES.includes(game.flag)
    && game.flag !== "jac-replay" && game.flag !== "special-replay" ? `entry:${game.pendingBonus}`
    : game.flag === "cherry" ? (game.cherryKind === "A" ? "cherry-a" : "cherry-b")
      : game.bellKind ? (game.bellKind === "A" ? "bell-a" : "bell-b") : game.flag;
  // チャレンジ継続中は、成立役で継続できる％をレバーオンで表示する。
  if (game.clockChallenge.phase === "active" && game.clockChallenge.reason !== "start") {
    const shown = pickClockPercent(clockPercentRoles(game.flag, game.bellKind, game.pendingBonus), game.rt.phase !== "normal");
    game.clockChallenge.percent = shown;
    game.clockChallenge.shownPercent = shown;
  }
  game.stopOrder = [];
  game.adjustment = false;
  game.replay = false;
  game.lastPayout = 0;
  updateMedalDisplay();
  game.stopped = [false, false, false];
  game.result = "none";
  clearReelFlash();
  game.flashChoice = flashSelect.value;
  flashSelect.value = "auto";
  setRoleLamp("none");
  renderClockChallenge();
  game.effects = selectGameEffects(game.flag === "special-replay" ? "replay" : game.flag, { warning: warningSelect.value, shoto: shotoSelect.value, clock: clockSelect.value,
    weights: EFFECT_WEIGHTS[effectWeightKey(game.flag, game.cherryKind, Boolean(game.pendingBonus))],
    // ガセは通常時・非重複のリプレイ／チェリーBだけ。内部当選の持ち越し中は出さない。
    clockRate: game.rt.phase !== "normal" || heldBonus || overlap ? 0
      : game.flag === "replay" ? clockGaseRate("replay", Number(settingSelect?.value) || 1)
        : game.flag === "cherry" && game.cherryKind === "B" ? clockGaseRate("cherry", Number(settingSelect?.value) || 1) : 0 });
  // 通常時のチェリー／リプレイ重複は必ずCLOCKチャレンジを経由させる（2026-11-24ユーザー決定）。
  // 3消灯で合法なのはチェリーが予告あり、リプレイが予告なしなので、それぞれに固定する。
  if (((overlap === "cherry" && game.flag === "cherry") || (overlap === "replay" && game.flag === "replay"))
    && game.rt.phase === "normal" && !game.bonus) {
    game.effects = { warning: overlap === "cherry" ? "on" : "off", shoto: 3, clock: true, adjusted: false };
  }
  if (game.flag === "jac-replay") game.effects = { warning: "off", shoto: 0, clock: false };
  game.shotoTarget = game.effects.shoto;
  if (game.bonus) {
    game.effects = { warning: "off", shoto: 0, clock: false };
    game.shotoTarget = 0;
  }
  game.plannedFlash = selectReelFlash(game.flag === "special-replay" ? "replay" : game.flag, game.flashChoice, game.shotoTarget, game.effects.clock,
    Math.random, Boolean(game.pendingBonus));
  if (game.pendingBonus && game.flashChoice === "v") game.plannedFlash = "v";
  if (game.bonus) game.plannedFlash = "none";
  // 予告の有無が決まった直後、停止制御の重い準備より先に鳴らしてレバー操作とのズレをなくす。
  playLeverSound(game.effects.warning === "on", Boolean(jacNavigation(game.rtAtStart, game.flag, RT_RULES.games - game.rt.games)));
  // 初回の列挙・探索を回転中の停止入力から切り離す。
  if (!game.bonus && game.flag !== "jac-replay" && game.flag !== "special-replay") {
    prepareStopControl(game.controlFlag, game.bet);
    // チェリーで左以外を先に止めた場合は右中段の区別をしないので、その制御も先に用意する。
    if (CHERRY_RIGHT_MIDDLE[game.controlFlag]) prepareStopControl("cherry", game.bet);
  }
  effectStatus.textContent = `予告音${game.effects.warning === "on" ? "あり" : "なし"}・${game.shotoTarget}消灯${game.effects.adjusted ? "（指定を法則に合わせて調整）" : ""}`;
  game.flagText = describeFlag(heldBonus, overlap);
  renderFlagStatus();
  warningSelect.value = "auto";
  shotoSelect.value = "auto";
  clockSelect.value = "auto";
  game.shotoShown = 0;
  shotoLamps.forEach((lamp) => lamp.classList.remove("is-shoto"));
  game.slips = [null, null, null];
  slipReadouts.forEach((readout) => { readout.textContent = "—"; });
  resultStatus.textContent = "回転中";
  if (game.flag === "jac-replay") {
    const nav = jacNavigation(game.rtAtStart, game.flag, RT_RULES.games - game.rt.games);
    if (nav) resultStatus.textContent = `${nav.title}：${nav.detail}`;
  }
  renderRt();
  syncRtMusic();

  const presentation = selectPresentation(game.flag);
  cabinet.dataset.presentation = presentation.name;
  updateBetControls();
  reels.forEach((_, reelIndex) => startReelAnimation(reelIndex, presentation.spinInterval));
}

// デバッグ用：そのゲームの成立役を文章にする。表示はデバッグ欄のチェックで切り替える。
function describeFlag(heldBonus, overlap) {
  if (game.bonus) return `${BONUS_NAMES[game.bonus.type]}消化中`;
  const small = game.flag === "bell" ? `ベル${game.bellKind ?? ""}`
    : game.flag === "cherry" ? `チェリー${game.cherryKind ?? ""}`
      : game.flag === "replay" ? "リプレイ" : game.flag === "gear" ? "歯車"
        : game.flag === "jac-replay" ? "JACリプレイ" : game.flag === "special-replay" ? "特殊リプレイ" : "ハズレ";
  let text = small;
  if (game.pendingBonus) {
    const name = BONUS_NAMES[game.pendingBonus];
    text = heldBonus ? `${small}（${name}内部当選中・成立後${game.pendingAge}G）`
      : overlap ? `${small}＋${name}（重複・今回成立）` : `${name}単独（今回成立）`;
  }
  if (game.effects?.clock && !game.pendingBonus) text += "・CLOCKガセ";
  return `${text}（抽選値 ${game.lotteryValue}）`;
}

function renderFlagStatus() {
  if (!flagStatus) return;
  flagStatus.textContent = showFlagInput?.checked ? `成立役：${game.flagText ?? "—"}` : "成立役：（非表示）";
}
showFlagInput?.addEventListener("change", renderFlagStatus);

function stopReel(reelIndex) {
  if (game.phase !== "spinning" || game.stopped[reelIndex]) return;

  const position = game.motion[reelIndex].shown;
  // 中央へ到達しつつある図柄を押下コマとし、残りの端数も前向きに送る。
  const pressedStep = Math.ceil(position);
  const pressedPosition = pressedStep % 21;
  if (reelIndex === 0) game.leftPress = pressedPosition;
  // チェリーA／Bの右中段の区別は左第一停止（順押し・ハサミ）のときだけ。左以外から止めたら通常のチェリー制御へ。
  if (game.stopOrder.length === 0 && reelIndex !== 0 && CHERRY_RIGHT_MIDDLE[game.controlFlag]) game.controlFlag = "cherry";
  const stop = game.bonus
    ? selectBonusStop(game.bonus.type, reelIndex, pressedPosition, game.stopOrder, game.stopPositions)
    : game.flag === "special-replay" ? selectSpecialReplayStop(reelIndex, pressedPosition)
    : game.flag === "jac-replay" ? selectJacStop(reelIndex, pressedPosition, game.stopOrder)
      : selectStopPosition(game.controlFlag, reelIndex, pressedPosition, game.stopped, game.stopPositions, game.bet);
  if (game.bonus && reelIndex === 0) game.adjustment = stop.adjusted;
  game.stopOrder.push(reelIndex);
  if (game.flag === "jac-replay") game.jacAvoided = isJacAvoided(game.stopOrder, game.leftPress);
  // 計算でフレームが止まった時間を回転の移動量へ加えない。
  const now = performance.now();
  game.motion.forEach((motion, index) => {
    if (index !== reelIndex && !game.stopped[index]) {
      motion.start = motion.shown;
      motion.time = now;
    }
  });
  game.stopped[reelIndex] = true;
  game.stopPositions[reelIndex] = stop.position;
  game.slips[reelIndex] = stop.slip;
  setStopEnabled(reelIndex, false);
  const motion = game.motion[reelIndex];
  motion.start = position;
  motion.time = now;
  motion.target = pressedStep + stop.slip;
  motion.duration = (motion.target - position) * motion.interval;
  if (game.motion[reelIndex].target === position) {
    finishReelStop(reelIndex);
  }
}

function finishReelStop(reelIndex) {
  window.cancelAnimationFrame(game.spinTimers[reelIndex]);
  game.spinTimers[reelIndex] = null;
  reels[reelIndex].classList.remove("is-spinning");
  game.cursors[reelIndex] = game.stopPositions[reelIndex];
  game.motion[reelIndex].shown = game.stopPositions[reelIndex];
  drawReel(reelIndex, game.cursors[reelIndex]);
  slipReadouts[reelIndex].textContent = `${game.slips[reelIndex]}コマ`;
  playSE("stop");
  // ビタが決まった左リールが止まった瞬間に鳴らし、何をしたかをすぐ伝える。
  if (game.bonus && reelIndex === 0 && game.adjustment) playSE("bita");
  // 止めたリールから消灯する（目標消灯数に達するまで）。
  if (game.shotoShown < game.shotoTarget) {
    shotoLamps[reelIndex]?.classList.add("is-shoto");
    game.shotoShown += 1;
    playSE(`shoto${game.shotoShown}`);
  }
  if (game.stopped.every(Boolean) && game.spinTimers.every((timer) => timer === null)) {
    if (game.rt.lampStopPending) {
      game.rt.lampStopPending = false;
      syncSideLampMode();
      syncRtMusic(); // 3本とも止まったこの瞬間にBGMを止める
    }
    if (game.bonus) {
      settleBonusGame();
      return;
    }
    const wins = winningRoles(game.stopPositions, game.bet);
    if (game.flag === "special-replay" && !isSpecialReplayAt(game.stopPositions)) throw new Error("特殊リプレイの停止形が不正です");
    if (game.flag === "jac-replay" && !isJacReplayAt(game.stopPositions, game.jacAvoided)) throw new Error("JACの入賞／回避停止形が不正です");
    // JAC入賞はRRR、回避はベルRR。両方とも再遊技で、側段チェリー等は別途払い出さない。
    game.result = ["jac-replay", "special-replay"].includes(game.flag) ? "replay" : wins.find((role) => SMALL_ROLES.includes(role)) ?? "none";
    cabinet.dataset.result = game.result;
    setRoleLamp(game.result);
    // 取りこぼした非ボーナスゲームはハズレと同じフラッシュ（3消灯は空回り、0〜2消灯はなし）へ差し替え、
    // 「小役フラッシュ＋ハズレ目＝ボーナス」を守る。CLOCKチャレンジの針の軌跡はそのまま。
    if (game.result === "none" && !game.pendingBonus && game.flashChoice === "auto" && game.plannedFlash !== "trace") {
      game.plannedFlash = game.shotoTarget === 3 ? "idle" : "none";
    }
    playReelFlash(game.plannedFlash);
    game.lastPayout = payoutFor(game.result, game.bet);
    // JAC IN（回避失敗・RT2へ）だけ専用音。回避成功は通常のリプレイ音。
    playWinSound(game.flag === "jac-replay" && !game.jacAvoided ? "jac-in" : game.result, game.lastPayout);
    game.totalOut += game.lastPayout;
    game.replay = game.result === "replay";
    resultStatus.textContent = game.result === "none" ? "入賞なし" : `${SYMBOL_LABELS[game.result]}入賞${game.lastPayout ? `・${game.lastPayout}枚` : ""}`;
    if (game.bellKind) resultStatus.textContent += `（成立ベル${game.bellKind}）`;
    if (game.flag === "special-replay") resultStatus.textContent = "特殊リプレイ・BIG確定！（再遊技）";
    game.phase = game.replay ? "ready" : "idle";
    const bonusEntered = Boolean(game.pendingBonus && !SMALL_ROLES.includes(game.flag)
      && game.flag !== "jac-replay" && game.flag !== "special-replay" && bonusAt(game.stopPositions, game.bet, game.pendingBonus));
    game.clockChallenge = nextClockChallenge(game.clockChallenge, {
      start: game.effects.clock,
      result: game.result,
      bonus: Boolean(game.pendingBonus),
      entered: bonusEntered,
      inRt: game.rtAtStart !== "normal",
    });
    renderClockChallenge();
    if (game.rtAtStart !== "normal") {
      const jacEntered = game.flag === "jac-replay" && game.replay && !game.jacAvoided;
      const previous = game.rt.phase;
      game.rt = nextRtState(game.rt, jacEntered);
      if (game.flag === "jac-replay" && game.replay) resultStatus.textContent = game.jacAvoided
        ? `JAC IN回避成功${game.rt.phase === "RT1" ? "・RT1継続" : ""}（再遊技）` : "JAC IN・RT2へ（再遊技）";
      if (previous !== "normal" && game.rt.phase === "normal") {
        resultStatus.textContent += "・RT終了";
        // ボーナス成立で既にBGMが止まっているときは、終了曲で察知を邪魔しない。
        if (!game.rt.bonusStopped && !bonusEntered) playRtEndMusic();
      }
    }
    if (bonusEntered) {
      enterBonus(game.pendingBonus);
    } else if (game.pendingBonus) {
      game.pendingAge += 1;
    }
    updateMedalDisplay();
    updateBetControls();
  }
}

function updateBetControls() {
  lever.disabled = game.phase !== "ready";
  maxBet.disabled = game.phase === "spinning" || game.replay || (game.phase === "ready" && (game.bonus || game.bet === 3));
  oneBet.disabled = game.phase !== "idle";
  forcedRole.disabled = game.phase === "spinning" || Boolean(game.bonus) || Boolean(game.pendingBonus);
  if (settingSelect) settingSelect.disabled = game.phase !== "idle" || Boolean(game.bonus) || Boolean(game.pendingBonus);
  if (game.bonus) oneBet.disabled = true;
  flashSelect.disabled = game.phase === "spinning";
  flashPreview.disabled = game.phase === "spinning";
  warningSelect.disabled = game.phase === "spinning";
  shotoSelect.disabled = game.phase === "spinning";
  clockSelect.disabled = game.phase === "spinning";
  gearOption.disabled = game.bet === 1;
  for (const type of ["big-seven", "big-clock"]) {
    const option = document.querySelector(`#forcedRole option[value="${type}+special-replay"]`);
    if (option) option.disabled = game.bet !== 3 || game.rt.phase !== "normal";
  }
  for (const kind of ["a", "b"]) {
    const option = document.querySelector(`#forcedRole option[value="bell-${kind}"]`);
    if (option) option.disabled = game.bet === 1;
  }
  rtDebugButtons.forEach((button) => { if (button) button.disabled = game.phase !== "idle" || Boolean(game.bonus) || Boolean(game.pendingBonus); });
  renderBgmPreview();
}

function updateMedalDisplay() {
  renderRt();
  syncRtMusic();
  if (bonusStatus) bonusStatus.textContent = game.bonus
    ? `${BONUS_NAMES[game.bonus.type]} ${game.bonus.games}G／払出${game.bonus.paid}枚／獲得${game.bonus.paid - game.bonus.spent}枚／調整${game.bonus.adjustments}回`
    : game.lastBonus ? `前回 ${BONUS_NAMES[game.lastBonus.type]} ${game.lastBonus.paid - game.lastBonus.spent}枚獲得` : "通常遊技";
  const lampCommon = Boolean(game.pendingBonus) && game.pendingAge >= BONUS_LAMP_GAMES.common + 1;
  const lampType = Boolean(game.pendingBonus) && game.pendingAge >= BONUS_LAMP_GAMES.type + 1;
  if (bonusLamp) bonusLamp.hidden = !lampCommon;
  bonusLamps.forEach((lamp) => lamp.classList.toggle("is-lit",
    lamp.dataset.lamp === "bonus" ? lampCommon : lampType && lamp.dataset.lamp === game.pendingBonus));
  medalReadouts.betCount.textContent = `${game.bet}枚${game.replay ? "（再遊技）" : ""}`;
  medalReadouts.totalIn.textContent = `${game.totalIn}枚`;
  medalReadouts.totalOut.textContent = `${game.totalOut}枚`;
  const net = game.totalOut - game.totalIn;
  medalReadouts.netMedals.textContent = `${net > 0 ? "+" : ""}${net}枚`;
  medalReadouts.lastPayout.textContent = `${game.lastPayout}枚`;
}

function placeBet(bet) {
  ensureRtAudio(); // ユーザー操作の中で音声を準備し、RT突入時にすぐ鳴らせるようにする
  if (game.phase === "spinning" || game.replay) return;
  if (game.bonus) bet = BONUS_RULES[game.bonus.type === "regular" ? "regular" : "big"].bet;
  const paidBet = game.phase === "ready" ? game.bet : 0;
  if (bet <= paidBet) return;
  game.totalIn += bet - paidBet;
  if (game.bonus) game.bonus.spent += bet - paidBet;
  game.bet = bet;
  game.phase = "ready";
  if (bet === 1 && forcedRole.value === "gear") forcedRole.value = "random";
  updateMedalDisplay();
  updateBetControls();
}

function enterBonus(type) {
  if (game.clockChallenge.phase === "active") {
    game.clockChallenge = nextClockChallenge(game.clockChallenge, { bonus: true, entered: true });
  }
  game.rt = { phase: "normal", games: 0, visualGames: 0, bonusStopped: false };
  game.bonus = { type, paid: 0, spent: 0, games: 0, adjustments: 0 };
  playSE(`fanfare-${type}`);
  game.bgmStartAt = performance.now() + FANFARE_MS[type];
  game.pendingBonus = null;
  game.pendingAge = 0;
  game.replay = false;
  game.phase = "idle";
  setBonusActive(true);
  renderClockChallenge();
  resultStatus.textContent = `${BONUS_NAMES[type]}入賞！ MAX BETで消化開始`;
}

function settleBonusGame() {
  const bonus = game.bonus;
  const rules = BONUS_RULES[bonus.type === "regular" ? "regular" : "big"];
  // 押下時のビタ成功と実際の停止図柄を両方確認する。
  if (bonus.type !== "regular") game.adjustment = game.adjustment && isBigAdjustmentAt(game.stopPositions);
  game.lastPayout = bonus.type === "regular"
    ? regularPayoutFor(game.stopPositions, game.adjustment)
    : bigPayoutFor(game.stopPositions, game.adjustment);
  if (game.lastPayout === 0) throw new Error("ボーナスの払出図柄が揃っていません");
  playWinSound("bonus-pay", game.lastPayout);
  bonus.paid += game.lastPayout;
  bonus.games += 1;
  if (game.adjustment) bonus.adjustments += 1;
  game.totalOut += game.lastPayout;
  game.replay = false;
  game.phase = "idle";
  game.result = game.adjustment ? "adjustment" : "bonus-pay";
  resultStatus.textContent = `${game.adjustment ? "ビタ成功・枚数調整" : "通常役"} ${game.lastPayout}枚`;
  if (bonus.paid > rules.limit) {
    game.lastBonus = { ...bonus };
    game.bonus = null;
    setBonusActive(false);
    if (bonus.type !== "regular") {
      game.rt = { phase: "RT1", games: 0, visualGames: 0, bonusStopped: false };
    }
    resultStatus.textContent = `${BONUS_NAMES[bonus.type]}終了・${bonus.paid - bonus.spent}枚獲得`;
    if (bonus.type !== "regular") resultStatus.textContent += "・RT1開始";
  }
  updateMedalDisplay();
  updateBetControls();
}

// RT・ボーナス中のBGM（自作曲）。RT1=歯車、RT2=時計、7 BIG=激しめ、時計BIG=中間、REG=優しめ。
// <audio loop> は曲の頭に戻るとき一瞬無音が入るため、Web Audio API で継ぎ目なくループさせる。
// file:// では fetch できないので、曲データは rt-bgm-data.js（scripts/embed_bgm.mjs で生成）から読む。
// ボーナス成立（TIME STOP）では成立レバーの瞬間に打ち切る。RT終了時は打ち切って終了曲を鳴らす。
const rtEndSound = new Audio("./web/public/sounds/rt_end.wav");
rtEndSound.preload = "auto";
rtEndSound.volume = 0.7;
// preview は右パネルの試聴中の曲。ゲーム側でBGMが必要になったら試聴は終わる。
const rtMusic = { mode: null, token: 0, context: null, gain: null, buffers: {}, decoding: null, source: null, trackGain: null, preview: null };

function base64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

// 曲のデコードには少し時間がかかるので、最初のBET操作で先に準備しておく。
function ensureRtAudio() {
  if (rtMusic.context) return rtMusic.context;
  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext || !window.APRO_BGM_DATA) return null;
  const context = new AudioContext();
  rtMusic.context = context;
  rtMusic.gain = context.createGain();
  rtMusic.gain.gain.value = soundSettings.bgmVolume;
  rtMusic.gain.connect(context.destination);
  rtMusic.decoding = Promise.all(Object.entries(window.APRO_BGM_DATA).map(([phase, base64]) =>
    new Promise((resolve, reject) => context.decodeAudioData(base64ToArrayBuffer(base64), resolve, reject))
      .then((buffer) => { rtMusic.buffers[phase] = buffer; })))
    .catch((error) => console.warn("RT BGMを読み込めませんでした", error));
  return context;
}

function stopRtMusic() {
  rtMusic.token += 1; // デコード待ちの再生予約も無効にする
  if (rtMusic.source) {
    try { rtMusic.source.stop(); } catch {}
    rtMusic.source.disconnect();
    rtMusic.source = null;
  }
  rtMusic.trackGain?.disconnect();
  rtMusic.trackGain = null;
  rtMusic.mode = null;
}

function startRtMusic(mode, { immediate = false } = {}) {
  const context = ensureRtAudio();
  if (!context) return;
  rtMusic.mode = mode;
  const token = ++rtMusic.token;
  const begin = () => {
    const buffer = rtMusic.buffers[mode];
    if (token !== rtMusic.token || !buffer) return;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    // 曲ごとの音量 → BGM全体の音量 → スピーカー
    const trackGain = context.createGain();
    trackGain.gain.value = soundSettings.trackVolume[mode] ?? 1;
    source.connect(trackGain);
    trackGain.connect(rtMusic.gain);
    rtMusic.trackGain = trackGain;
    // ボーナス入賞直後はファンファーレが終わるまで待ってから鳴らす（試聴はすぐ）。
    const delay = immediate ? 0 : Math.max(0, ((game.bgmStartAt ?? 0) - performance.now()) / 1000);
    source.start(context.currentTime + delay);
    rtMusic.source = source;
  };
  if (context.state === "suspended") context.resume().catch(() => {});
  if (rtMusic.buffers[mode]) begin();
  else rtMusic.decoding?.then(begin);
}

// ボーナス中はその種別の曲、RT中はその段階の曲。BIG終了→RT1など、状態が変われば曲も切り替わる。
function currentBgmMode() {
  if (!soundEnabled?.checked || !soundSettings.bgmEnabled) return null;
  if (game.bonus) return game.bonus.type;
  // RT中のボーナス成立ゲームは、サイドランプと同じく第3停止まで曲を鳴らし続ける。
  if (game.rt.bonusStopped && game.rt.lampStopPending && game.phase === "spinning") {
    return game.rt.stoppedPhase ?? game.rt.phase;
  }
  return !game.rt.bonusStopped && game.rt.phase !== "normal" ? game.rt.phase : null;
}

function syncRtMusic() {
  const mode = currentBgmMode();
  if (rtMusic.preview) {
    // 通常時は試聴を続ける。音がオフになるか、ゲーム側でBGMが必要になったら試聴を終える。
    if (mode === null && soundEnabled?.checked && soundSettings.bgmEnabled) return;
    rtMusic.preview = null;
    stopRtMusic();
    renderBgmPreview();
  }
  if (!mode) {
    if (rtMusic.mode) stopRtMusic();
    return;
  }
  if (rtMusic.mode === mode) return;
  // RT1→RT2など状態が変わったときだけ曲を切り替える。
  stopRtMusic();
  startRtMusic(mode);
}

function playRtEndMusic() {
  stopRtMusic();
  if (!soundEnabled?.checked || !soundSettings.bgmEnabled) return;
  rtEndSound.volume = Math.min(1, soundSettings.bgmVolume * 1.4); // BGM音量50のとき0.7
  rtEndSound.currentTime = 0;
  rtEndSound.play().catch(() => {});
}

function clearClockChallenge() {
  game.clockChallenge = { phase: "idle", percent: 0, games: 0, reason: "" };
  renderClockChallenge();
}

function renderClockChallenge() {
  const challenge = game.clockChallenge;
  const intro = challenge.phase === "active" && challenge.reason === "start";
  const shownPercent = challenge.phase === "active" ? (challenge.shownPercent ?? challenge.percent) : challenge.percent;
  clockPanel.hidden = challenge.phase === "idle";
  clockPanel.dataset.state = challenge.phase;
  clockPanel.classList.toggle("is-intro", intro);
  clockPanel.classList.toggle("is-evaluating", challenge.phase === "active" && game.phase === "spinning");
  if (clockPercent) { clockPercent.hidden = intro; clockPercent.textContent = intro ? "" : `${shownPercent}%`; }
  if (clockProgress) {
    clockProgress.style.width = `${shownPercent}%`;
    clockProgress.setAttribute("aria-valuenow", String(shownPercent));
  }
  if (clockMessage) clockMessage.textContent = intro ? "" : challenge.phase === "success" ? "BONUS CONFIRMED"
    : challenge.phase === "failure" ? "CHALLENGE END"
      : game.phase === "spinning" ? "停止して判定" : challenge.reason === "start" ? "NEXT GAME" : "継続・NEXT GAME";
  renderRt();
}

function renderRt() {
  syncSideLampMode();
  renderJacNavigation();
  const rt = game.rt;
  const active = rt.phase !== "normal";
  const mode = rt.bonusStopped ? (rt.stoppedPhase ?? rt.phase) : active ? rt.phase : rt.finishedPhase;
  const text = rt.bonusStopped ? "TIME STOP・ボーナス成立" : active ? `${rt.phase} 残り${RT_RULES.games - rt.games}G` : rt.finishedPhase ? `${rt.finishedPhase} 終了` : "通常遊技";
  if (rtStatus) rtStatus.textContent = text;
  if (rtPanel) {
    rtPanel.hidden = game.clockChallenge.phase !== "idle" || (!active && !rt.bonusStopped && !rt.finishedPhase);
    rtPanel.dataset.mode = mode ?? "normal";
    rtPanel.classList.toggle("is-time-stop", rt.bonusStopped);
  }
  if (rtGear) { rtGear.hidden = game.clockChallenge.phase !== "idle" || mode !== "RT1"; rtGear.style.transform = `rotate(${rt.visualGames * 18}deg)`; }
  if (rtClock) rtClock.hidden = game.clockChallenge.phase !== "idle" || mode !== "RT2";
  if (rtHand) rtHand.style.transform = `rotate(${rt.visualGames * 18}deg)`;
}

function renderJacNavigation() {
  if (!jacNav) return;
  const nav = game.phase === "spinning" && !game.bonus
    ? jacNavigation(game.rtAtStart, game.flag, RT_RULES.games - game.rt.games) : null;
  jacNav.hidden = !nav;
  if (!nav) return;
  jacNav.dataset.mode = nav.mode;
  if (jacNavArrow) jacNavArrow.textContent = nav.arrow;
  if (jacNavTitle) jacNavTitle.textContent = nav.title;
  if (jacNavDetail) jacNavDetail.textContent = nav.detail;
}

function setDebugRt(phase) {
  if (game.phase !== "idle" || game.bonus || game.pendingBonus) return;
  game.rt = { phase, games: 0, visualGames: 0, bonusStopped: false };
  updateMedalDisplay(); updateBetControls();
}
rtDebugButtons.forEach((button, index) => button?.addEventListener("click", () => setDebugRt(["RT1", "RT2", "normal"][index])));
soundEnabled?.addEventListener("change", () => { syncRtMusic(); renderBgmPreview(); });

// ===== 右パネル「BGM・音量」=====
const bgmEnabledInput = document.querySelector("#bgmEnabled");
const bgmVolumeInput = document.querySelector("#bgmVolume");
const bgmVolumeValue = document.querySelector("#bgmVolumeValue");
const seVolumeInput = document.querySelector("#seVolume");
const seVolumeValue = document.querySelector("#seVolumeValue");
const trackVolumesBox = document.querySelector("#trackVolumes");
const bgmPreviewSelect = document.querySelector("#bgmPreview");
const bgmPreviewButton = document.querySelector("#bgmPreviewButton");

function renderBgmPreview() {
  if (!bgmPreviewButton) return;
  bgmPreviewButton.textContent = rtMusic.preview ? "停止" : "再生";
  bgmPreviewButton.disabled = !rtMusic.preview && (currentBgmMode() !== null || game.phase === "spinning"
    || !soundEnabled?.checked || !soundSettings.bgmEnabled);
}

function stopBgmPreview() {
  if (!rtMusic.preview) return;
  rtMusic.preview = null;
  stopRtMusic();
  renderBgmPreview();
}

function startBgmPreview(track) {
  ensureRtAudio();
  stopRtMusic();
  rtMusic.preview = track;
  startRtMusic(track, { immediate: true });
  renderBgmPreview();
}

function bindVolume(input, output, read, write) {
  if (!input) return;
  input.value = String(Math.round(read() * 100));
  if (output) output.textContent = input.value;
  input.addEventListener("input", () => {
    write(Number(input.value) / 100);
    if (output) output.textContent = input.value;
    saveSoundSettings();
  });
}

if (bgmEnabledInput) {
  bgmEnabledInput.checked = soundSettings.bgmEnabled;
  bgmEnabledInput.addEventListener("change", () => {
    soundSettings.bgmEnabled = bgmEnabledInput.checked;
    saveSoundSettings();
    syncRtMusic();
    renderBgmPreview();
  });
}
bindVolume(bgmVolumeInput, bgmVolumeValue, () => soundSettings.bgmVolume, (value) => {
  soundSettings.bgmVolume = value;
  if (rtMusic.gain) rtMusic.gain.gain.value = value; // 再生中の曲にもすぐ反映
});
bindVolume(seVolumeInput, seVolumeValue, () => soundSettings.seVolume, (value) => { soundSettings.seVolume = value; });
for (const [track, name] of Object.entries(BGM_TRACKS)) {
  if (trackVolumesBox) {
    const row = document.createElement("label");
    row.className = "volume-row";
    const label = document.createElement("span");
    label.textContent = name;
    const input = document.createElement("input");
    Object.assign(input, { type: "range", min: "0", max: "150", step: "5" });
    const output = document.createElement("output");
    row.append(label, input, output);
    trackVolumesBox.append(row);
    bindVolume(input, output, () => soundSettings.trackVolume[track], (value) => {
      soundSettings.trackVolume[track] = value;
      if (rtMusic.mode === track && rtMusic.trackGain) rtMusic.trackGain.gain.value = value;
    });
  }
  bgmPreviewSelect?.append(new Option(name, track));
}
bgmPreviewSelect?.addEventListener("change", () => { if (rtMusic.preview) startBgmPreview(bgmPreviewSelect.value); });
bgmPreviewButton?.addEventListener("click", () => {
  if (rtMusic.preview) stopBgmPreview();
  else if (!bgmPreviewButton.disabled) startBgmPreview(bgmPreviewSelect.value);
});
for (let mark = 0; mark < RT_RULES.games; mark++) {
  if (rtGear) {
    const tooth = document.createElement("span"); tooth.className = "rt-tooth";
    // 20枚目のピンクの歯を開始時の12時方向に置く。
    tooth.style.transform = `rotate(${(mark + 1) * 18}deg)`;
    if (mark === 19) tooth.classList.add("is-last");
    rtGear.append(tooth);
  }
  if (rtClock) {
    const tick = document.createElement("span"); tick.className = "rt-clock-tick";
    tick.style.transform = `rotate(${mark * 18}deg)`; rtClock.append(tick);
  }
}

maxBet.addEventListener("click", () => placeBet(3));
oneBet.addEventListener("click", () => placeBet(1));
flashPreview.addEventListener("click", () => {
  if (game.phase === "spinning") return;
  playReelFlash(flashSelect.value === "auto" ? "tick" : flashSelect.value);
});
lever.addEventListener("click", startGame);
updateBetControls();
updateMedalDisplay();
setRoleLamp("none");
stopButtons.forEach((button, reelIndex) => {
  button.addEventListener("pointerdown", (event) => {
    if (event.button === 0) stopReel(reelIndex);
  });
  // キーボード操作によるボタンの起動にも対応する。
  button.addEventListener("click", (event) => {
    if (event.detail === 0) stopReel(reelIndex);
  });
});
reels.forEach((_, reelIndex) => drawReel(reelIndex, game.cursors[reelIndex]));

function setBonusActive(isActive) {
  cabinet.classList.toggle("is-bonus", isActive);
  cabinet.dataset.bonusState = isActive ? "active" : "off";
  syncSideLampMode();
}

window.setBonusActive = setBonusActive;

// 筐体ボタンと同じ停止経路を使う。入力欄・ブラウザのショートカットは奪わない。
const STOP_KEY_REELS = new Map([["ArrowLeft", 0], ["ArrowDown", 1], ["ArrowRight", 2]]);
function handleReelStopKeydown(event) {
  const reelIndex = STOP_KEY_REELS.get(event.key);
  if (reelIndex === undefined || event.defaultPrevented || event.isComposing
    || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  if (event.target?.isContentEditable
    || event.target?.closest?.("input, textarea, select, [role='textbox'], [role='slider'], [role='combobox']")) return;
  if (game.phase !== "spinning") return;
  event.preventDefault(); // 回転中は矢印キーによるページスクロールを防ぐ（長押し中も含む）。
  if (event.repeat) return;
  stopReel(reelIndex);
}
document.addEventListener("keydown", handleReelStopKeydown);

function handleBetLeverKeydown(event) {
  if (event.key !== " " || event.defaultPrevented || event.isComposing
    || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  if (event.target?.isContentEditable
    || event.target?.closest?.("input, textarea, select, [role='textbox'], [role='slider'], [role='combobox']")) return;
  event.preventDefault(); // スクロールと、フォーカス中のボタンの二重起動を防ぐ。
  if (event.repeat || game.phase === "spinning") return;
  const maxBetCount = game.bonus ? BONUS_RULES[game.bonus.type === "regular" ? "regular" : "big"].bet : 3;
  if (game.phase === "ready" && (game.replay || game.bet >= maxBetCount)) startGame();
  else placeBet(3); // REG中の1枚掛け等も既存のMAX BET処理へ任せる。
}
document.addEventListener("keydown", handleBetLeverKeydown);

document.addEventListener("keydown", (event) => {
  if (event.key.toLowerCase() !== "b" || event.repeat) return;
  setBonusActive(!cabinet.classList.contains("is-bonus"));
});
